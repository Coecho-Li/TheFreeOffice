/**
 * Extension broker: install disabled by default, explicit grant, per-RPC
 * capability/scope checks, structured denials and append-only host audit.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { createHash, verify as cryptoVerify } from "node:crypto";
import { validateManifest, type ExtensionManifest } from "./manifest.ts";

export interface ExtensionRecord {
  manifest: ExtensionManifest;
  status: "disabled" | "enabled" | "suspended";
  granted: string[];
  installedAt: number;
  crashTimes: number[];
  wasm?: Buffer;
}

export interface AuditSink {
  append(ev: { ts: number; actor: string; extension_id: string; version: string; hash: string; capability?: string; resource?: string; allowed: boolean; reason?: string; correlation_id?: string }): void;
}

export class MemoryAuditSink implements AuditSink {
  events: Parameters<AuditSink["append"]>[0][] = [];
  append(ev: Parameters<AuditSink["append"]>[0]): void {
    this.events.push(ev);
  }
}

export class ExtensionError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const LIMITS = {
  memoryMiB: 128,
  commandCpuMs: 2000,
  importExportTimeoutMs: 30000,
  moduleBytes: 32 * 1024 * 1024,
  concurrency: 2,
  crashesBeforeSuspend: 3,
  crashWindowMs: 5 * 60 * 1000
};

export class ExtensionBroker {
  private records = new Map<string, ExtensionRecord>();
  constructor(private audit: AuditSink, private opts: { requireSignatureForServer?: boolean } = { requireSignatureForServer: true }) {}

  install(manifestRaw: unknown, wasmBytes?: Buffer, signatureVerified = false): ExtensionRecord {
    const issues = validateManifest(manifestRaw);
    if (issues.length > 0) throw new ExtensionError("E_EXT_MANIFEST_INVALID", issues.map((i) => `${i.path}: ${i.message}`).join("; "));
    const manifest = manifestRaw as ExtensionManifest;
    if (manifest.entry.sha256 && wasmBytes) {
      const actual = createHash("sha256").update(wasmBytes).digest("hex");
      if (actual !== manifest.entry.sha256.toLowerCase()) throw new ExtensionError("E_EXT_HASH_MISMATCH", "Module hash does not match manifest");
      if (wasmBytes.length > LIMITS.moduleBytes) throw new ExtensionError("E_EXT_RESOURCE_LIMIT", "Module exceeds 32MiB");
    }
    if (this.opts.requireSignatureForServer && manifest.permissions.some((p) => p.cap === "http.route") && !signatureVerified) {
      throw new ExtensionError("E_EXT_SIGNATURE_REQUIRED", "Server extensions require a verified signature");
    }
    const record: ExtensionRecord = { manifest, status: "disabled", granted: [], installedAt: Date.now(), crashTimes: [], wasm: wasmBytes };
    this.records.set(manifest.id, record);
    this.audit.append({ ts: Date.now(), actor: "local-user", extension_id: manifest.id, version: manifest.version, hash: manifest.entry.sha256, allowed: true, reason: "installed_disabled" });
    return record;
  }

  enable(id: string, grantedCaps: string[]): void {
    const rec = this.require(id);
    const declared = new Set(rec.manifest.permissions.map((p) => p.cap));
    for (const cap of grantedCaps) {
      if (!declared.has(cap)) throw new ExtensionError("E_EXT_PERMISSION_DENIED", `Cannot grant undeclared capability: ${cap}`);
    }
    rec.granted = [...new Set(grantedCaps)];
    rec.status = "enabled";
    this.audit.append({ ts: Date.now(), actor: "local-user", extension_id: id, version: rec.manifest.version, hash: rec.manifest.entry.sha256, allowed: true, reason: "enabled", resource: rec.granted.join(",") });
  }

  disable(id: string): void {
    const rec = this.require(id);
    rec.status = "disabled";
    rec.granted = [];
  }

  uninstall(id: string): void {
    this.require(id);
    this.records.delete(id);
  }

  get(id: string): ExtensionRecord | undefined {
    return this.records.get(id);
  }

  list(): ExtensionRecord[] {
    return [...this.records.values()];
  }

  checkPermission(id: string, cap: string, resource?: string, correlationId?: string): void {
    const rec = this.require(id);
    const deny = (code: string, reason: string) => {
      this.audit.append({ ts: Date.now(), actor: "local-user", extension_id: id, version: rec.manifest.version, hash: rec.manifest.entry.sha256, capability: cap, resource, allowed: false, reason, correlation_id: correlationId });
      throw new ExtensionError(code, reason);
    };
    if (rec.status !== "enabled") deny("E_EXT_DISABLED", "Extension is not enabled");
    const permission = rec.manifest.permissions.find((p) => p.cap === cap);
    if (!permission || !rec.granted.includes(cap)) deny("E_EXT_PERMISSION_DENIED", `Capability not granted: ${cap}`);
    if (cap === "net.outbound" && permission?.scope) {
      let allowedOrigin = "";
      let requestedOrigin = "";
      try {
        allowedOrigin = new URL(permission.scope).origin;
        requestedOrigin = new URL(resource ?? "").origin;
      } catch {
        deny("E_EXT_SCOPE_DENIED", "Invalid outbound origin");
      }
      if (allowedOrigin !== requestedOrigin) deny("E_EXT_SCOPE_DENIED", `Origin outside declared scope: ${requestedOrigin}`);
    }
    if ((cap === "files.read" || cap === "files.write") && permission?.scope) {
      if (!resource || resource.includes("..") || !matchesGlob(permission.scope, resource)) deny("E_EXT_SCOPE_DENIED", "Path outside declared scope");
    }
    if (cap === "http.route" && resource && !resource.startsWith(`/ext/${id}/`)) deny("E_EXT_SCOPE_DENIED", "Route outside /ext/<id>/ namespace");
    this.audit.append({ ts: Date.now(), actor: "local-user", extension_id: id, version: rec.manifest.version, hash: rec.manifest.entry.sha256, capability: cap, resource, allowed: true, correlation_id: correlationId });
  }

  recordCrash(id: string): void {
    const rec = this.require(id);
    const now = Date.now();
    rec.crashTimes = [...rec.crashTimes.filter((t) => now - t < LIMITS.crashWindowMs), now];
    if (rec.crashTimes.length >= LIMITS.crashesBeforeSuspend) rec.status = "suspended";
  }

  private require(id: string): ExtensionRecord {
    const rec = this.records.get(id);
    if (!rec) throw new ExtensionError("E_EXT_NOT_FOUND", `Extension not installed: ${id}`);
    return rec;
  }
}

function matchesGlob(pattern: string, value: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`).test(value);
}

/** Open-format Ed25519 detached signature verification (minisign/Ed25519). */
export function verifyDetachedEd25519(data: Buffer, signature: Buffer, publicKeyPem: string): boolean {
  try {
    return cryptoVerify(null, data, publicKeyPem, signature);
  } catch {
    return false;
  }
}
