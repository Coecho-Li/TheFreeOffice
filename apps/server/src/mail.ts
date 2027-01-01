/**
 * Clean-room email delivery: minimal SMTP client over node:net/tls (EHLO,
 * optional STARTTLS, optional AUTH PLAIN/LOGIN, MAIL, RCPT, DATA, QUIT) plus
 * a JSONL outbox backend for development/tests. No external dependencies.
 * Admin-configured SMTP is resolved dynamically per send so saved settings
 * take effect without restart and override environment/outbox fallbacks.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { createConnection, isIP, type Socket } from "node:net";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { DEFAULT_SMTP_FROM, type SmtpSecurity } from "./models.ts";

export type { SmtpSecurity } from "./models.ts";

export type MailSource = "settings" | "env" | "outbox" | "none";

export interface SmtpTransportConfig {
  host: string;
  port: number;
  security: SmtpSecurity;
  username?: string;
  password?: string;
  from: string;
}

export interface MailServiceOptions {
  smtpUrl?: string;
  outboxDir?: string;
  from?: string;
  timeoutMs?: number;
  /** Dynamic admin SMTP resolver; returns null when admin SMTP is disabled/unconfigured. */
  resolveAdminSmtp?: () => SmtpTransportConfig | null;
}

export interface ResolvedMailConfig {
  source: MailSource;
  configured: boolean;
  smtp?: SmtpTransportConfig;
  outboxDir?: string;
  invalid?: boolean;
}

export interface MailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
}

export interface SmtpVerifyResult {
  authenticated: boolean;
  latencyMs: number;
}

export interface MailTestResult {
  ok: true;
  mode: "connection" | "send";
  source: "settings" | "env" | "outbox" | "draft";
  to: string | null;
  host: string | null;
  port: number | null;
  security: SmtpSecurity | null;
  authenticated: boolean;
  sent: boolean;
  latencyMs: number;
}

interface SmtpResponse {
  code: number;
  lines: string[];
}

interface SmtpWaiter {
  resolve: (response: SmtpResponse) => void;
  reject: (error: Error) => void;
}

const MAIL_ERROR_STATUS: Record<string, number> = {
  E_EMAIL_NOT_CONFIGURED: 400,
  E_EMAIL_INVALID: 400,
  E_EMAIL_CONNECT_FAILED: 502,
  E_EMAIL_AUTH_FAILED: 502,
  E_EMAIL_SEND_FAILED: 502,
  E_EMAIL_TIMEOUT: 504
};

const SAFE_MAIL_MESSAGES: Record<string, string> = {
  E_EMAIL_NOT_CONFIGURED: "Email delivery is not configured",
  E_EMAIL_INVALID: "Invalid email address",
  E_EMAIL_CONNECT_FAILED: "Could not connect to the SMTP server",
  E_EMAIL_AUTH_FAILED: "SMTP authentication failed",
  E_EMAIL_SEND_FAILED: "Failed to send email",
  E_EMAIL_TIMEOUT: "SMTP operation timed out"
};

export type MailError = Error & { status: number; code: string; retryable: boolean };

export function mailError(code: string, message?: string): MailError {
  const status = MAIL_ERROR_STATUS[code] ?? 502;
  const retryable = code === "E_EMAIL_TIMEOUT" || code === "E_EMAIL_CONNECT_FAILED" || code === "E_EMAIL_SEND_FAILED";
  return Object.assign(new Error(message ?? SAFE_MAIL_MESSAGES[code] ?? "Email delivery failed"), { status, code, retryable });
}

function isMailError(err: unknown): err is MailError {
  const e = err as { status?: unknown; code?: unknown } | undefined;
  return Boolean(e && typeof e.status === "number" && typeof e.code === "string" && e.code in MAIL_ERROR_STATUS);
}

function classifyMailError(err: unknown, fallbackCode: string, fallbackMessage: string): MailError {
  if (isMailError(err)) return err;
  const e = err as { code?: string; message?: string } | undefined;
  if (e?.code === "ETIMEDOUT" || /timed out/i.test(e?.message ?? "")) return mailError("E_EMAIL_TIMEOUT");
  if (fallbackCode === "E_EMAIL_TIMEOUT") return mailError("E_EMAIL_TIMEOUT");
  return mailError(fallbackCode, fallbackMessage || SAFE_MAIL_MESSAGES[fallbackCode]);
}

function timeoutError(): MailError {
  return mailError("E_EMAIL_TIMEOUT");
}

class SmtpSession {
  private buffer = "";
  private currentLines: string[] = [];
  private responses: SmtpResponse[] = [];
  private waiters: SmtpWaiter[] = [];
  private failure?: Error;

  private readonly handleData = (chunk: Buffer) => this.onData(chunk);
  private readonly handleError = (err: Error) => this.fail(err);
  private readonly handleClose = () => this.fail(new Error("SMTP connection closed"));

  constructor(private socket: Socket) {
    socket.on("data", this.handleData);
    socket.on("error", this.handleError);
    socket.on("close", this.handleClose);
  }

  private fail(error: Error): void {
    if (!this.failure) this.failure = error;
    for (const waiter of this.waiters.splice(0)) waiter.reject(error);
  }

  private onData(chunk: Buffer): void {
    this.buffer += chunk.toString("utf8");
    let index: number;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, "");
      this.buffer = this.buffer.slice(index + 1);
      if (line.length === 0) continue;
      this.currentLines.push(line);
      const match = /^(\d{3})([ -])/.exec(line);
      if (match && match[2] === " ") {
        const response: SmtpResponse = { code: Number(match[1]), lines: this.currentLines };
        this.currentLines = [];
        const waiter = this.waiters.shift();
        if (waiter) waiter.resolve(response);
        else this.responses.push(response);
      }
    }
  }

  readResponse(): Promise<SmtpResponse> {
    const queued = this.responses.shift();
    if (queued) return Promise.resolve(queued);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise<SmtpResponse>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  writeLine(line: string): void {
    if (/[\r\n]/.test(line)) throw new Error("SMTP command must not contain CR/LF");
    this.socket.write(`${line}\r\n`);
  }

  writeData(data: string): void {
    this.socket.write(data);
  }

  async command(line: string, expected: number[]): Promise<SmtpResponse> {
    this.writeLine(line);
    const response = await this.readResponse();
    if (!expected.includes(response.code)) throw new Error(`SMTP command failed with status ${response.code}`);
    return response;
  }

  /** Detach listeners before upgrading the underlying socket to TLS. */
  detach(): void {
    this.socket.off("data", this.handleData);
    this.socket.off("error", this.handleError);
    this.socket.off("close", this.handleClose);
  }

  destroy(): void {
    this.detach();
    try {
      this.socket.destroy();
    } catch {
      /* noop */
    }
  }
}

function parseSmtpUrl(raw: string): Omit<SmtpTransportConfig, "from"> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw mailError("E_EMAIL_CONNECT_FAILED", "Email configuration is invalid");
  }
  if (url.protocol !== "smtp:" && url.protocol !== "smtps:") throw mailError("E_EMAIL_CONNECT_FAILED", "Email configuration is invalid");
  const secure = url.protocol === "smtps:";
  const host = url.hostname;
  if (!host) throw mailError("E_EMAIL_CONNECT_FAILED", "Email configuration is invalid");
  const port = url.port ? Number(url.port) : secure ? 465 : 25;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw mailError("E_EMAIL_CONNECT_FAILED", "Email configuration is invalid");
  const securityParam = url.searchParams.get("security");
  let security: SmtpSecurity;
  if (secure) security = "tls";
  else if (securityParam === "tls" || securityParam === "starttls" || securityParam === "none") security = securityParam;
  else if (url.searchParams.get("starttls") === "1" || port === 587) security = "starttls";
  else security = "none";
  return {
    host,
    port,
    security,
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {})
  };
}

function extractAddress(input: string): string {
  if (/[\r\n]/.test(input)) throw mailError("E_EMAIL_INVALID", "Email address must not contain CR/LF");
  const match = /<([^>]+)>/.exec(input);
  const address = (match?.[1] ?? input).trim();
  if (!address || /[\r\n<>]/.test(address)) throw mailError("E_EMAIL_INVALID", "Invalid email address");
  return address;
}

function encodeHeaderValue(value: string, errorCode = "E_EMAIL_SEND_FAILED"): string {
  if (/[\r\n\u0000-\u001f\u007f]/.test(value)) throw mailError(errorCode, "Email header is invalid");
  return value;
}

function armIdleTimeout(socket: Socket, timeoutMs: number): void {
  socket.setTimeout(timeoutMs, () => {
    socket.destroy(timeoutError());
  });
}

async function connectSocket(security: SmtpSecurity, host: string, port: number, timeoutMs: number): Promise<Socket> {
  return await new Promise<Socket>((resolvePromise, rejectPromise) => {
    const secure = security === "tls";
    const socket: Socket = secure
      ? tlsConnect({ host, port, ...(isIP(host) ? {} : { servername: host }) })
      : createConnection({ host, port });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      rejectPromise(timeoutError());
    }, timeoutMs);
    const event = secure ? "secureConnect" : "connect";
    const onReady = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off("error", onError);
      armIdleTimeout(socket, timeoutMs);
      resolvePromise(socket);
    };
    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off(event, onReady);
      rejectPromise(err);
    };
    socket.once(event, onReady);
    socket.once("error", onError);
  });
}

async function upgradeToTls(socket: Socket, host: string, timeoutMs: number): Promise<Socket> {
  socket.setTimeout(0);
  return await new Promise<Socket>((resolvePromise, rejectPromise) => {
    const tlsSocket = tlsConnect({ socket, host, ...(isIP(host) ? {} : { servername: host }) });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      tlsSocket.destroy();
      rejectPromise(timeoutError());
    }, timeoutMs);
    const onReady = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      tlsSocket.off("error", onError);
      armIdleTimeout(tlsSocket, timeoutMs);
      resolvePromise(tlsSocket);
    };
    const onError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      tlsSocket.off("secureConnect", onReady);
      rejectPromise(err);
    };
    tlsSocket.once("secureConnect", onReady);
    tlsSocket.once("error", onError);
  });
}

async function openSmtpSession(
  config: SmtpTransportConfig,
  timeoutMs: number
): Promise<{ session: SmtpSession; ehlo: SmtpResponse }> {
  let socket: Socket;
  try {
    socket = await connectSocket(config.security, config.host, config.port, timeoutMs);
  } catch (err) {
    throw classifyMailError(err, "E_EMAIL_CONNECT_FAILED", "Could not connect to the SMTP server");
  }
  let session = new SmtpSession(socket);
  try {
    const greeting = await session.readResponse();
    if (greeting.code !== 220) throw new Error(`SMTP greeting failed with status ${greeting.code}`);
    let ehlo = await session.command("EHLO localhost", [250]);
    if (config.security === "starttls") {
      const capabilities = ehlo.lines.join(" ").toUpperCase();
      if (!capabilities.includes("STARTTLS")) {
        throw mailError("E_EMAIL_CONNECT_FAILED", "SMTP server does not support STARTTLS");
      }
      await session.command("STARTTLS", [220]);
      session.detach();
      const tlsSocket = await upgradeToTls(socket, config.host, timeoutMs);
      socket = tlsSocket;
      session = new SmtpSession(tlsSocket);
      ehlo = await session.command("EHLO localhost", [250]);
    }
    return { session, ehlo };
  } catch (err) {
    session.detach();
    try {
      socket.destroy();
    } catch {
      /* noop */
    }
    throw classifyMailError(err, "E_EMAIL_CONNECT_FAILED", "Could not connect to the SMTP server");
  }
}

async function authenticateSmtp(session: SmtpSession, ehlo: SmtpResponse, config: SmtpTransportConfig): Promise<boolean> {
  if (!config.username) return false;
  try {
    const capabilities = ehlo.lines.join(" ").toUpperCase();
    const password = config.password ?? "";
    if (capabilities.includes("AUTH") && capabilities.includes("LOGIN") && !capabilities.includes("PLAIN")) {
      await session.command("AUTH LOGIN", [334]);
      await session.command(Buffer.from(config.username, "utf8").toString("base64"), [334]);
      await session.command(Buffer.from(password, "utf8").toString("base64"), [235]);
    } else {
      const token = Buffer.from(`\0${config.username}\0${password}`, "utf8").toString("base64");
      await session.command(`AUTH PLAIN ${token}`, [235]);
    }
    return true;
  } catch (err) {
    throw classifyMailError(err, "E_EMAIL_AUTH_FAILED", "SMTP authentication failed");
  }
}

/** Verify SMTP connectivity and authentication without sending a message. */
export async function verifySmtpConnection(config: SmtpTransportConfig, timeoutMs = 15000): Promise<{ authenticated: boolean }> {
  const { session, ehlo } = await openSmtpSession(config, timeoutMs);
  try {
    const authenticated = await authenticateSmtp(session, ehlo, config);
    try {
      await session.command("QUIT", [221]);
    } catch {
      /* connection verification already succeeded */
    }
    return { authenticated };
  } finally {
    session.destroy();
  }
}

/** Connect (with optional STARTTLS), authenticate if configured, and send one message. */
export async function sendSmtpMessage(config: SmtpTransportConfig, message: MailMessage, timeoutMs = 15000): Promise<void> {
  const fromAddress = extractAddress(message.from || config.from);
  const toHeader = encodeHeaderValue(message.to, "E_EMAIL_INVALID");
  const toAddress = extractAddress(toHeader);
  const fromHeader = encodeHeaderValue(message.from || config.from, "E_EMAIL_INVALID");
  const subject = encodeHeaderValue(message.subject);
  const { session, ehlo } = await openSmtpSession(config, timeoutMs);
  try {
    await authenticateSmtp(session, ehlo, config);
    try {
      await session.command(`MAIL FROM:<${fromAddress}>`, [250]);
      await session.command(`RCPT TO:<${toAddress}>`, [250, 251]);
      await session.command("DATA", [354]);
      const bodyLines = message.text.replace(/\r?\n/g, "\r\n").split("\r\n");
      const stuffed = bodyLines.map((line) => (line.startsWith(".") ? `.${line}` : line)).join("\r\n");
      const payload = [
        `From: ${fromHeader}`,
        `To: ${toAddress}`,
        `Subject: ${subject}`,
        `Date: ${new Date().toUTCString()}`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        "Content-Transfer-Encoding: 8bit",
        "",
        stuffed
      ].join("\r\n");
      session.writeData(`${payload}\r\n.\r\n`);
      const dataResponse = await session.readResponse();
      if (dataResponse.code !== 250) throw new Error(`SMTP DATA failed with status ${dataResponse.code}`);
      try {
        await session.command("QUIT", [221]);
      } catch {
        /* message accepted by server */
      }
    } catch (err) {
      throw classifyMailError(err, "E_EMAIL_SEND_FAILED", "Failed to send email");
    }
  } finally {
    session.destroy();
  }
}

/** Write one JSONL outbox record (development/test transport). */
export function writeOutbox(outboxDir: string, message: MailMessage): void {
  try {
    encodeHeaderValue(message.to, "E_EMAIL_INVALID");
    encodeHeaderValue(message.from, "E_EMAIL_INVALID");
    encodeHeaderValue(message.subject, "E_EMAIL_INVALID");
    mkdirSync(outboxDir, { recursive: true });
    const line = JSON.stringify({ ts: Date.now(), from: message.from, to: message.to, subject: message.subject, text: message.text });
    appendFileSync(join(outboxDir, "outbox.jsonl"), `${line}\n`, "utf8");
  } catch (err) {
    if (isMailError(err)) throw err;
    throw mailError("E_EMAIL_SEND_FAILED", "Failed to write to the mail outbox");
  }
}

export class MailService {
  private readonly from: string;
  readonly timeoutMs: number;

  constructor(private opts: MailServiceOptions = {}) {
    this.from = opts.from?.trim() || DEFAULT_SMTP_FROM;
    this.timeoutMs = typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 15000;
  }

  /** Resolve the currently active mail transport from dynamic admin settings/env/outbox. */
  resolveConfig(): ResolvedMailConfig {
    const admin = this.opts.resolveAdminSmtp?.();
    if (admin) {
      return {
        source: "settings",
        configured: true,
        smtp: { ...admin, from: admin.from?.trim() || this.from }
      };
    }
    if (this.opts.outboxDir) {
      return { source: "outbox", configured: true, outboxDir: this.opts.outboxDir };
    }
    if (this.opts.smtpUrl) {
      try {
        const envSmtp = parseSmtpUrl(this.opts.smtpUrl);
        return { source: "env", configured: true, smtp: { ...envSmtp, from: this.from } };
      } catch {
        return { source: "env", configured: true, invalid: true };
      }
    }
    return { source: "none", configured: false };
  }

  get configured(): boolean {
    return this.resolveConfig().configured;
  }

  get source(): MailSource {
    return this.resolveConfig().source;
  }

  async send(to: string, subject: string, text: string): Promise<void> {
    const resolved = this.resolveConfig();
    if (!resolved.configured) throw mailError("E_EMAIL_NOT_CONFIGURED");
    if (resolved.invalid) throw mailError("E_EMAIL_CONNECT_FAILED", "Email configuration is invalid");
    if (resolved.outboxDir) {
      writeOutbox(resolved.outboxDir, { from: this.from, to, subject, text });
      return;
    }
    if (!resolved.smtp) throw mailError("E_EMAIL_NOT_CONFIGURED");
    await sendSmtpMessage(resolved.smtp, { from: resolved.smtp.from || this.from, to, subject, text }, this.timeoutMs);
  }

  /** Run a connection/auth or send test using the active transport unless a draft SMTP config is supplied. */
  async test(opts: {
    mode: "connection" | "send";
    to?: string;
    draftSmtp?: SmtpTransportConfig;
  }): Promise<MailTestResult> {
    const started = Date.now();
    if (opts.draftSmtp) {
      const smtp = opts.draftSmtp;
      if (opts.mode === "connection") {
        const verified = await verifySmtpConnection(smtp, this.timeoutMs);
        return {
          ok: true,
          mode: "connection",
          source: "draft",
          to: null,
          host: smtp.host,
          port: smtp.port,
          security: smtp.security,
          authenticated: verified.authenticated,
          sent: false,
          latencyMs: Date.now() - started
        };
      }
      const to = opts.to!;
      await sendSmtpMessage(
        smtp,
        {
          from: smtp.from || this.from,
          to,
          subject: "TheFreeOffice test email",
          text: "This is a test email sent from TheFreeOffice administration settings."
        },
        this.timeoutMs
      );
      return {
        ok: true,
        mode: "send",
        source: "draft",
        to,
        host: smtp.host,
        port: smtp.port,
        security: smtp.security,
        authenticated: Boolean(smtp.username),
        sent: true,
        latencyMs: Date.now() - started
      };
    }
    const resolved = this.resolveConfig();
    if (!resolved.configured) throw mailError("E_EMAIL_NOT_CONFIGURED");
    if (resolved.invalid) throw mailError("E_EMAIL_CONNECT_FAILED", "Email configuration is invalid");
    if (resolved.outboxDir) {
      const to = opts.to;
      if (opts.mode === "send") {
        if (!to) throw mailError("E_EMAIL_INVALID");
        writeOutbox(resolved.outboxDir, {
          from: this.from,
          to,
          subject: "TheFreeOffice test email",
          text: "This is a test email sent from TheFreeOffice administration settings."
        });
      }
      return {
        ok: true,
        mode: opts.mode,
        source: "outbox",
        to: opts.mode === "send" ? to ?? null : null,
        host: null,
        port: null,
        security: null,
        authenticated: false,
        sent: opts.mode === "send",
        latencyMs: Date.now() - started
      };
    }
    const smtp = resolved.smtp!;
    if (opts.mode === "connection") {
      const verified = await verifySmtpConnection(smtp, this.timeoutMs);
      return {
        ok: true,
        mode: "connection",
        source: resolved.source === "settings" ? "settings" : "env",
        to: null,
        host: smtp.host,
        port: smtp.port,
        security: smtp.security,
        authenticated: verified.authenticated,
        sent: false,
        latencyMs: Date.now() - started
      };
    }
    const to = opts.to!;
    await sendSmtpMessage(
      smtp,
      {
        from: smtp.from || this.from,
        to,
        subject: "TheFreeOffice test email",
        text: "This is a test email sent from TheFreeOffice administration settings."
      },
      this.timeoutMs
    );
    return {
      ok: true,
      mode: "send",
      source: resolved.source === "settings" ? "settings" : "env",
      to,
      host: smtp.host,
      port: smtp.port,
      security: smtp.security,
      authenticated: Boolean(smtp.username),
      sent: true,
      latencyMs: Date.now() - started
    };
  }
}
