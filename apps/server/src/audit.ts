/**
 * Append-only JSONL audit log. Never records document contents, passwords or full tokens.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { appendFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";

export interface AuditEvent {
  ts: number;
  action: string;
  actor?: string;
  target?: string;
  outcome: "allow" | "deny" | "info";
  reason?: string;
  correlation_id?: string;
  ip?: string;
  metadata?: Record<string, string | number | boolean>;
}

export class AuditLog {
  readonly file: string;
  constructor(dir: string) {
    this.file = join(dir, "audit.jsonl");
    mkdirSync(dirname(this.file), { recursive: true });
  }
  append(ev: Omit<AuditEvent, "ts"> & { ts?: number }): void {
    const line = JSON.stringify({ ts: ev.ts ?? Date.now(), ...ev });
    appendFileSync(this.file, line + "\n");
  }
  readAll(limit = 500): AuditEvent[] {
    if (!existsSync(this.file)) return [];
    const lines = readFileSync(this.file, "utf8").trim().split("\n").filter(Boolean);
    return lines.slice(-limit).map((l) => JSON.parse(l) as AuditEvent);
  }
}
