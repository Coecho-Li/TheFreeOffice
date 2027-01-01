/**
 * Local engine service (stand-in for the headless LibreOfficeKit process).
 * Implements the same document semantics as the server through DocSession and
 * atomically saves local files. The LOK adapter boundary is `LocalEngine.request`.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { createServer, type Server } from "node:net";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, extname } from "node:path";
import { createHash } from "node:crypto";
import {
  aiIdentityUsername,
  createDocData,
  DocSession,
  docHash,
  exportStandardDocument,
  formatFromExtension,
  importDocumentFile,
  resolveStandardPersistenceFormat,
  standardFormatMime,
  TfoError,
  validateInputCommand,
  type DocData,
  type DocKind,
  type InputCommand,
  type StandardFormat,
  type StoredSnapshot
} from "@tfo/core";
import { encodeJsonFrame, JsonFrameParser } from "./protocol.ts";

interface LocalDoc {
  docId: string;
  path: string;
  session: DocSession;
  dirty: boolean;
  savedHash: string;
}

interface FileEnvelope {
  format: "tfo-doc-v1";
  kind: DocKind;
  title: string;
  data: DocData;
}

async function loadFile(path: string, title?: string, kind?: DocKind): Promise<{ data: DocData; rev: number }> {
  if (existsSync(path)) {
    const bytes = readFileSync(path);
    const ext = extname(path).toLowerCase();
    const standardFormat = formatFromExtension(path);
    const legacyTarget = !standardFormat && ext !== ".doc" && ext !== ".xls" && ext !== ".ppt";
    if (legacyTarget) {
      let parsedEnvelope = false;
      try {
        const parsed = JSON.parse(bytes.toString("utf8")) as Partial<FileEnvelope>;
        if (parsed.format === "tfo-doc-v1" && parsed.data) return { data: parsed.data, rev: 0 };
        parsedEnvelope = true;
      } catch {
        // Not a JSON envelope; legacy .tfo is rejected below, other unknown files fall back to plain text.
      }
      if (ext === ".tfo") {
        throw new TfoError(
          "E_FORMAT_UNSUPPORTED",
          parsedEnvelope
            ? "Legacy .tfo file is not a valid tfo-doc-v1 envelope"
            : "Legacy .tfo file is unreadable or not a valid tfo-doc-v1 envelope"
        );
      }
    }
    if (standardFormat || ext === ".doc" || ext === ".xls" || ext === ".ppt") {
      const imported = await importDocumentFile(path.replace(/^.*[\\/]/, ""), new Uint8Array(bytes));
      return { data: imported, rev: 0 };
    }
    const text = bytes.toString("utf8");
    if (kind === "calc") {
      const data = createDocData("calc", title ?? "Sheet");
      return { data, rev: 0 };
    }
    if (kind === "impress") {
      const data = createDocData("impress", title ?? "Presentation");
      return { data, rev: 0 };
    }
    if (kind === "pdf") {
      const data = createDocData("pdf", title ?? "PDF");
      data.pdf!.pages[0]!.text = text;
      return { data, rev: 0 };
    }
    const data = createDocData("writer", title ?? "Document");
    data.writer!.blocks[0]!.text = title ?? "Document";
    data.writer!.blocks[1]!.text = text;
    return { data, rev: 0 };
  }
  return { data: createDocData(kind ?? "writer", title ?? "Untitled"), rev: 0 };
}

interface PersistedDocument {
  format: StandardFormat;
  mime: string;
  bytes: Uint8Array;
}

function persistDoc(path: string, data: DocData): PersistedDocument {
  const format = resolveStandardPersistenceFormat(data.kind, path);
  const bytes = exportStandardDocument(data, format);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, Buffer.from(bytes));
    renameSync(tmp, path);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* noop */
    }
    throw err;
  }
  return { format, mime: standardFormatMime(format), bytes };
}

export class LocalEngine {
  private docs = new Map<string, LocalDoc>();
  private server?: Server;
  constructor(private socketPath: string) {}

  async listen(): Promise<void> {
    if (existsSync(this.socketPath)) {
      try {
        unlinkSync(this.socketPath);
      } catch {
        /* noop */
      }
    }
    mkdirSync(dirname(this.socketPath), { recursive: true });
    const server = createServer((socket) => {
      const parser = new JsonFrameParser();
      socket.on("data", (chunk) => {
        try {
          for (const raw of parser.push(chunk)) {
            const req = raw as { id?: string; method?: string; params?: Record<string, unknown> };
            this.handle(req)
              .then((result) => socket.write(encodeJsonFrame({ id: req.id, ok: true, result })))
              .catch((err) => {
                const e = err as { code?: string; message?: string };
                socket.write(encodeJsonFrame({ id: req.id, ok: false, error: { code: e.code ?? "E_ENGINE", message: e.message ?? String(err) } }));
              });
          }
        } catch (err) {
          socket.write(encodeJsonFrame({ id: null, ok: false, error: { code: "E_FRAME", message: String(err) } }));
          socket.destroy();
        }
      });
      socket.on("error", () => undefined);
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.socketPath, () => resolve());
    });
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => this.server?.close(() => resolve()) ?? resolve());
    if (existsSync(this.socketPath)) {
      try {
        unlinkSync(this.socketPath);
      } catch {
        /* noop */
      }
    }
  }

  private async doc(docId: string, path?: string): Promise<LocalDoc> {
    let d = this.docs.get(docId);
    if (!d) {
      if (!path) throw new TfoError("E_DOC_NOT_FOUND", "Local document not opened");
      const loaded = await loadFile(path);
      const session = new DocSession(loaded.data, loaded.rev);
      d = { docId, path, session, dirty: false, savedHash: existsSync(path) ? docHash(session.doc) : "" };
      this.docs.set(docId, d);
    }
    return d;
  }

  async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    return this.handle({ method, params });
  }

  private async handle(req: { id?: string; method?: string; params?: Record<string, unknown> }): Promise<unknown> {
    const method = req.method ?? "";
    const p = req.params ?? {};
    switch (method) {
      case "ping":
        return { pong: true, engine: "tfo-local-engine", lok_adapter: "mock-2026" };
      case "open": {
        const path = String(p.path ?? "");
        if (!path) throw new TfoError("E_INVALID_PAYLOAD", "path required");
        const docId = String(p.docId ?? `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
        const loaded = await loadFile(path, typeof p.title === "string" ? p.title : undefined, p.kind as DocKind | undefined);
        const session = new DocSession(loaded.data, 0);
        const d: LocalDoc = { docId, path, session, dirty: false, savedHash: existsSync(path) ? docHash(session.doc) : "" };
        this.docs.set(docId, d);
        return { docId, rev: session.rev, snapshot: session.currentSnapshot(), path, kind: loaded.data.kind, title: loaded.data.title };
      }
      case "attach": {
        const d = await this.doc(String(p.docId ?? ""));
        return { docId: d.docId, rev: d.session.rev, snapshot: d.session.currentSnapshot(), path: d.path, kind: d.session.doc.kind, title: d.session.doc.title };
      }
      case "snapshot": {
        const d = await this.doc(String(p.docId ?? ""));
        return { rev: d.session.rev, snapshot: d.session.currentSnapshot(), seq: d.session.lastSeq(), dirty: d.dirty };
      }
      case "command": {
        const d = await this.doc(String(p.docId ?? ""));
        const cmd = validateInputCommand({ view_id: p.view_id, txn_id: p.txn_id, seq: p.seq, kind: p.kind, payload: p.payload, attribution: p.attribution }) as InputCommand;
        const username = typeof p.username === "string" && p.username ? p.username : "local-user";
        const author = cmd.attribution === "ai" ? aiIdentityUsername(username) : undefined;
        const result = d.session.applyTransaction("local-user", cmd.view_id, cmd, Date.now(), author);
        if (result.event) d.dirty = true;
        return { ack: result.ack, event: result.event ?? null, duplicate: Boolean(result.duplicate) };
      }
      case "save": {
        const d = await this.doc(String(p.docId ?? ""));
        const snap = d.session.currentSnapshot();
        const persisted = persistDoc(d.path, snap.data);
        d.dirty = false;
        d.savedHash = docHash(snap.data);
        const etag = `"sha256-${createHash("sha256").update(JSON.stringify(snap.data)).digest("hex").slice(0, 24)}"`;
        return { status: "saved", rev: snap.rev, etag, path: d.path, format: persisted.format, mime: persisted.mime };
      }
      case "close": {
        const docId = String(p.docId ?? "");
        const d = this.docs.get(docId);
        if (d && d.dirty) {
          // Do not lose user data on close; save latest snapshot in the file's format.
          const snap = d.session.currentSnapshot();
          persistDoc(d.path, snap.data);
        }
        this.docs.delete(docId);
        return { closed: true };
      }
      default:
        throw new TfoError("E_ENGINE_METHOD", `Unknown engine method: ${method}`);
    }
  }
}
