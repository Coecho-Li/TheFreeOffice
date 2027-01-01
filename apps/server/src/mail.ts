/**
 * Clean-room email delivery: minimal SMTP client over node:net/tls (EHLO,
 * optional AUTH PLAIN/LOGIN, MAIL, RCPT, DATA, QUIT) plus a JSONL outbox
 * backend for development/tests. No external dependencies.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";

export interface MailServiceOptions {
  smtpUrl?: string;
  outboxDir?: string;
  from?: string;
}

interface SmtpResponse {
  code: number;
  lines: string[];
}

interface SmtpWaiter {
  resolve: (response: SmtpResponse) => void;
  reject: (error: Error) => void;
}

class SmtpSession {
  private buffer = "";
  private currentLines: string[] = [];
  private responses: SmtpResponse[] = [];
  private waiters: SmtpWaiter[] = [];
  private failure?: Error;

  constructor(private socket: Socket) {
    socket.on("data", (chunk: Buffer) => this.onData(chunk));
    socket.on("error", (err: Error) => this.fail(err));
    socket.on("close", () => this.fail(new Error("SMTP connection closed")));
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

  destroy(): void {
    try {
      this.socket.destroy();
    } catch {
      /* noop */
    }
  }
}

function parseSmtpUrl(raw: string): { secure: boolean; host: string; port: number; user?: string; pass?: string } {
  const url = new URL(raw);
  if (url.protocol !== "smtp:" && url.protocol !== "smtps:") throw new Error("TFO_SMTP_URL must use smtp:// or smtps://");
  const secure = url.protocol === "smtps:";
  const host = url.hostname;
  if (!host) throw new Error("TFO_SMTP_URL is missing host");
  const port = url.port ? Number(url.port) : secure ? 465 : 25;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error("TFO_SMTP_URL has invalid port");
  return {
    secure,
    host,
    port,
    ...(url.username ? { user: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { pass: decodeURIComponent(url.password) } : {})
  };
}

function extractAddress(input: string): string {
  const match = /<([^>]+)>/.exec(input);
  const address = (match?.[1] ?? input).trim();
  if (!address || /[\r\n<>]/.test(address)) throw new Error("Invalid email address header");
  return address;
}

function encodeHeaderValue(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error("Email header must not contain CR/LF");
  return value;
}

async function connectSocket(secure: boolean, host: string, port: number): Promise<Socket> {
  return await new Promise<Socket>((resolvePromise, rejectPromise) => {
    const socket: Socket = secure ? tlsConnect({ host, port, servername: host }) : createConnection({ host, port });
    socket.setTimeout(15000, () => {
      socket.destroy(new Error("SMTP connection timed out"));
    });
    const event = secure ? "secureConnect" : "connect";
    const onReady = () => {
      socket.off("error", onError);
      resolvePromise(socket);
    };
    const onError = (err: Error) => {
      socket.off(event, onReady);
      rejectPromise(err);
    };
    socket.once(event, onReady);
    socket.once("error", onError);
  });
}

async function sendSmtp(opts: { smtpUrl: string; from: string; to: string; subject: string; text: string }): Promise<void> {
  const parsed = parseSmtpUrl(opts.smtpUrl);
  const fromAddress = extractAddress(opts.from);
  const toAddress = extractAddress(opts.to);
  const subject = encodeHeaderValue(opts.subject);
  const socket = await connectSocket(parsed.secure, parsed.host, parsed.port);
  const session = new SmtpSession(socket);
  try {
    const greeting = await session.readResponse();
    if (greeting.code !== 220) throw new Error(`SMTP greeting failed with status ${greeting.code}`);
    const ehlo = await session.command("EHLO localhost", [250]);
    if (parsed.user) {
      const capabilities = ehlo.lines.join(" ").toUpperCase();
      const pass = parsed.pass ?? "";
      if (capabilities.includes("AUTH") && capabilities.includes("LOGIN") && !capabilities.includes("PLAIN")) {
        await session.command("AUTH LOGIN", [334]);
        await session.command(Buffer.from(parsed.user, "utf8").toString("base64"), [334]);
        await session.command(Buffer.from(pass, "utf8").toString("base64"), [235]);
      } else {
        const token = Buffer.from(`\0${parsed.user}\0${pass}`, "utf8").toString("base64");
        await session.command(`AUTH PLAIN ${token}`, [235]);
      }
    }
    await session.command(`MAIL FROM:<${fromAddress}>`, [250]);
    await session.command(`RCPT TO:<${toAddress}>`, [250, 251]);
    await session.command("DATA", [354]);
    const bodyLines = opts.text.replace(/\r?\n/g, "\r\n").split("\r\n");
    const stuffed = bodyLines.map((line) => (line.startsWith(".") ? `.${line}` : line)).join("\r\n");
    const message = [
      `From: ${encodeHeaderValue(opts.from)}`,
      `To: ${toAddress}`,
      `Subject: ${subject}`,
      `Date: ${new Date().toUTCString()}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      stuffed
    ].join("\r\n");
    session.writeData(`${message}\r\n.\r\n`);
    const dataResponse = await session.readResponse();
    if (dataResponse.code !== 250) throw new Error(`SMTP DATA failed with status ${dataResponse.code}`);
    await session.command("QUIT", [221]);
  } finally {
    session.destroy();
  }
}

export class MailService {
  private readonly from: string;

  constructor(private opts: MailServiceOptions = {}) {
    this.from = opts.from?.trim() || "TheFreeOffice <no-reply@localhost>";
  }

  get configured(): boolean {
    return Boolean(this.opts.smtpUrl || this.opts.outboxDir);
  }

  async send(to: string, subject: string, text: string): Promise<void> {
    if (!this.configured) {
      throw Object.assign(new Error("Email delivery is not configured"), { status: 400, code: "E_EMAIL_NOT_CONFIGURED" });
    }
    encodeHeaderValue(to);
    if (/[\r\n]/.test(to)) throw new Error("Recipient address must not contain CR/LF");
    if (this.opts.outboxDir) {
      mkdirSync(this.opts.outboxDir, { recursive: true });
      const line = JSON.stringify({ ts: Date.now(), from: this.from, to, subject, text });
      appendFileSync(join(this.opts.outboxDir, "outbox.jsonl"), `${line}\n`, "utf8");
      return;
    }
    if (this.opts.smtpUrl) {
      await sendSmtp({ smtpUrl: this.opts.smtpUrl, from: this.from, to, subject, text });
    }
  }
}
