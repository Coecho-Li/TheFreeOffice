/**
 * Extension manifest, broker permission checks, audit and wasm worker tests.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  ExtensionBroker,
  ExtensionError,
  MemoryAuditSink,
  runWasmInWorker,
  validateManifest,
  validatePackageEntries,
  LIMITS,
  type ExtensionManifest
} from "../src/index.ts";

const wasm = Buffer.from(
  "0061736d010000000105016000017f030201000707010372756e00000a06010400412a0b",
  "hex"
);
const sha = createHash("sha256").update(wasm).digest("hex");

function manifest(overrides: Partial<ExtensionManifest> = {}): ExtensionManifest {
  return {
    schema: 1,
    id: "org.example.hello",
    version: "1.0.0",
    api: "^1.0.0",
    runtime: "wasm-hostabi-1",
    entry: { module: "dist/hello.wasm", sha256: sha },
    license: "MIT",
    permissions: [{ cap: "net.outbound", scope: "https://api.example.com" }, { cap: "files.read", scope: "docs/*.txt" }],
    ...overrides
  };
}

test("manifest validation rejects forbidden caps, wildcards, traversal and bad entry", () => {
  assert.equal(validateManifest(manifest()).length, 0);
  const bad = validateManifest({
    ...manifest(),
    schema: 2,
    id: "NotReverseDNS",
    runtime: "native",
    entry: { module: "../escape.wasm", sha256: "zzz" },
    permissions: [{ cap: "process.exec" }, { cap: "net.outbound", scope: "https://*.example.com" }, { cap: "files.write", scope: "*" }]
  });
  const paths = bad.map((i) => i.path);
  assert.ok(paths.includes("schema"));
  assert.ok(paths.includes("id"));
  assert.ok(paths.includes("runtime"));
  assert.ok(paths.includes("entry.module"));
  assert.ok(paths.some((p) => p.startsWith("permissions[")));
  assert.ok(validatePackageEntries([{ name: "../evil" }, { name: "ok.txt", isSymlink: true }]).length === 2);
});

test("broker installs disabled by default, requires explicit grants and enforces scoped permissions", () => {
  const audit = new MemoryAuditSink();
  const broker = new ExtensionBroker(audit);
  const rec = broker.install(manifest(), wasm);
  assert.equal(rec.status, "disabled");
  assert.throws(() => broker.checkPermission(rec.manifest.id, "net.outbound", "https://api.example.com/x"), ExtensionError);

  assert.throws(() => broker.enable(rec.manifest.id, ["process.exec"]), /undeclared/);
  broker.enable(rec.manifest.id, ["net.outbound", "files.read"]);
  broker.checkPermission(rec.manifest.id, "net.outbound", "https://api.example.com/data");
  broker.checkPermission(rec.manifest.id, "files.read", "docs/a.txt");

  assert.throws(() => broker.checkPermission(rec.manifest.id, "net.outbound", "https://evil.example.com/"), /outside declared scope/);
  assert.throws(() => broker.checkPermission(rec.manifest.id, "files.read", "docs/../secret.txt"), /outside declared scope/);
  assert.throws(() => broker.checkPermission(rec.manifest.id, "doc.read", "x"), /not granted/);

  const denials = audit.events.filter((e) => !e.allowed);
  assert.ok(denials.length >= 4);
  assert.ok(audit.events.some((e) => e.allowed && e.capability === "net.outbound"));
});

test("server extensions require verified signature and hash must match", () => {
  const broker = new ExtensionBroker(new MemoryAuditSink(), { requireSignatureForServer: true });
  const serverManifest = manifest({ permissions: [{ cap: "http.route" }] });
  assert.throws(() => broker.install(serverManifest, wasm), /verified signature/);
  broker.install(serverManifest, wasm, true);
  const badHash = manifest({ entry: { module: "dist/hello.wasm", sha256: "0".repeat(64) } });
  assert.throws(() => broker.install(badHash, wasm), /hash does not match/);
});

test("three crashes in window suspend the extension", () => {
  const broker = new ExtensionBroker(new MemoryAuditSink());
  const rec = broker.install(manifest());
  broker.enable(rec.manifest.id, ["net.outbound"]);
  broker.recordCrash(rec.manifest.id);
  broker.recordCrash(rec.manifest.id);
  assert.equal(broker.get(rec.manifest.id)!.status, "enabled");
  broker.recordCrash(rec.manifest.id);
  assert.equal(broker.get(rec.manifest.id)!.status, "suspended");
  assert.throws(() => broker.checkPermission(rec.manifest.id, "net.outbound", "https://api.example.com/"), /not enabled/);
  assert.equal(LIMITS.crashesBeforeSuspend, 3);
});

test("Wasm module executes in isolated worker and returns scalar result", async () => {
  const result = await runWasmInWorker(wasm, { timeoutMs: 2000 });
  assert.equal(result, 42);
});
