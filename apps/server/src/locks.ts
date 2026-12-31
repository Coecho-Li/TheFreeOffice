/**
 * Unified Lock Manager for editing sessions, WebDAV LOCK tokens and WOPI locks.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";

export type LockScope = "exclusive" | "shared";

export interface LockRecord {
  lockId: string;
  resourceKey: string;
  owner: string;
  ownerKind: "webdav" | "wopi" | "session";
  scope: LockScope;
  expiresAt: number;
  depth?: "0" | "infinity";
}

export class LockManager {
  private locks = new Map<string, LockRecord>();
  constructor(private maxTtlMs = 30 * 60 * 1000) {}

  private sweep(now = Date.now()): void {
    for (const [k, l] of this.locks) if (l.expiresAt <= now) this.locks.delete(k);
  }

  acquire(resourceKey: string, owner: string, ownerKind: LockRecord["ownerKind"], ttlMs = 5 * 60 * 1000, scope: LockScope = "exclusive", depth: "0" | "infinity" = "infinity"): LockRecord {
    this.sweep();
    const existing = this.locks.get(resourceKey);
    if (existing && existing.owner !== owner) {
      throw Object.assign(new Error("Resource is locked"), { status: 423, code: "E_LOCKED" });
    }
    const ttl = Math.min(Math.max(ttlMs, 1000), this.maxTtlMs);
    const rec: LockRecord = {
      lockId: `urn:uuid:${randomUUID()}`,
      resourceKey,
      owner,
      ownerKind,
      scope,
      expiresAt: Date.now() + ttl,
      depth
    };
    this.locks.set(resourceKey, rec);
    return rec;
  }

  refresh(resourceKey: string, lockId: string, ttlMs = 5 * 60 * 1000): LockRecord | undefined {
    this.sweep();
    const existing = this.locks.get(resourceKey);
    if (!existing || existing.lockId !== lockId) return undefined;
    existing.expiresAt = Date.now() + Math.min(Math.max(ttlMs, 1000), this.maxTtlMs);
    return existing;
  }

  release(resourceKey: string, lockId: string): boolean {
    this.sweep();
    const existing = this.locks.get(resourceKey);
    if (!existing || existing.lockId !== lockId) return false;
    this.locks.delete(resourceKey);
    return true;
  }

  get(resourceKey: string): LockRecord | undefined {
    this.sweep();
    return this.locks.get(resourceKey);
  }

  isLockedByOther(resourceKey: string, owner?: string): boolean {
    const l = this.get(resourceKey);
    return Boolean(l && l.owner !== owner);
  }
}
