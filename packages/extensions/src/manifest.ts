/**
 * Extension manifest validation and .tfoext package checks (0044).
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

export const FORBIDDEN_CAPABILITIES = ["process.exec", "native.load", "net.listen", "system.admin", "fs.raw"] as const;
export const ALLOWED_CAPABILITIES = [
  "doc.read",
  "doc.write",
  "files.read",
  "files.write",
  "net.outbound",
  "clipboard",
  "ai.provider",
  "secret.use",
  "ui.command",
  "ui.sidebar",
  "ui.settings",
  "http.route",
  "events.subscribe",
  "user.read"
] as const;

export interface ExtensionPermission {
  cap: string;
  scope?: string;
}

export interface ExtensionManifest {
  schema: number;
  id: string;
  version: string;
  api: string;
  runtime: string;
  entry: { module: string; sha256: string };
  license: string;
  publisher?: { name?: string; key?: string };
  contributes?: { point: string; id: string; view?: string; route?: string }[];
  permissions: ExtensionPermission[];
}

export interface ManifestIssue {
  path: string;
  message: string;
}

export function validateManifest(raw: unknown): ManifestIssue[] {
  const issues: ManifestIssue[] = [];
  if (!raw || typeof raw !== "object") return [{ path: "", message: "manifest must be a JSON object" }];
  const m = raw as Partial<ExtensionManifest>;
  if (m.schema !== 1) issues.push({ path: "schema", message: "schema must be 1" });
  if (typeof m.id !== "string" || !/^[a-z0-9]+(\.[a-z0-9-]+)+$/.test(m.id)) issues.push({ path: "id", message: "id must be reverse-DNS lowercase" });
  if (typeof m.version !== "string" || !/^\d+\.\d+\.\d+/.test(m.version)) issues.push({ path: "version", message: "semver required" });
  if (typeof m.api !== "string" || !m.api.startsWith("^1")) issues.push({ path: "api", message: "api ^1.x required" });
  if (m.runtime !== "wasm-hostabi-1") issues.push({ path: "runtime", message: "runtime must be wasm-hostabi-1" });
  if (!m.entry?.module || !/^[a-zA-Z0-9_./-]+\.wasm$/.test(m.entry.module) || m.entry.module.includes("..")) {
    issues.push({ path: "entry.module", message: "safe relative .wasm module path required" });
  }
  if (!m.entry?.sha256 || !/^[a-f0-9]{64}$/i.test(m.entry.sha256)) issues.push({ path: "entry.sha256", message: "64-char sha256 required" });
  if (!m.license) issues.push({ path: "license", message: "SPDX license required" });
  if (!Array.isArray(m.permissions)) {
    issues.push({ path: "permissions", message: "permissions array required" });
  } else {
    const seen = new Set<string>();
    for (const [i, p] of m.permissions.entries()) {
      if (!p || typeof p.cap !== "string") {
        issues.push({ path: `permissions[${i}]`, message: "cap required" });
        continue;
      }
      if ((FORBIDDEN_CAPABILITIES as readonly string[]).includes(p.cap)) issues.push({ path: `permissions[${i}].cap`, message: `forbidden capability: ${p.cap}` });
      else if (!(ALLOWED_CAPABILITIES as readonly string[]).includes(p.cap)) issues.push({ path: `permissions[${i}].cap`, message: `unknown capability: ${p.cap}` });
      if (seen.has(p.cap)) issues.push({ path: `permissions[${i}].cap`, message: `duplicate capability: ${p.cap}` });
      seen.add(p.cap);
      if (p.cap === "net.outbound") {
        try {
          const u = new URL(p.scope ?? "");
          if (!/^https?:$/.test(u.protocol) || u.hostname.includes("*")) throw new Error("bad");
        } catch {
          issues.push({ path: `permissions[${i}].scope`, message: "net.outbound requires exact origin (no wildcard)" });
        }
      }
      if ((p.cap === "files.read" || p.cap === "files.write") && (!p.scope || p.scope.includes("..") || p.scope === "*")) {
        issues.push({ path: `permissions[${i}].scope`, message: "files capability requires restricted scope/glob" });
      }
    }
  }
  if (Array.isArray(m.contributes)) {
    for (const [i, c] of m.contributes.entries()) {
      if (c.point === "http.route" && !String(c.route ?? "").startsWith("/ext/")) issues.push({ path: `contributes[${i}].route`, message: "server route must be under /ext/<id>/" });
    }
  }
  return issues;
}

/** Reject path traversal and symlink-ish entries before unpacking .tfoext zip. */
export function validatePackageEntries(entries: { name: string; isSymlink?: boolean }[]): ManifestIssue[] {
  const issues: ManifestIssue[] = [];
  for (const e of entries) {
    const n = e.name.replace(/\\/g, "/");
    if (n.startsWith("/") || n.split("/").some((p) => p === ".." || p === "" || p === ".")) {
      const normalize = n.split("/").filter((p) => p && p !== "." && p !== "..");
      if (n.startsWith("/") || n.includes("..")) issues.push({ path: e.name, message: "path traversal entry rejected" });
      void normalize;
    }
    if (e.isSymlink) issues.push({ path: e.name, message: "symlink entry rejected" });
  }
  return issues;
}
