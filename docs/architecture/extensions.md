# Extension Host Architecture

Status: MVP contract in `packages/extensions` is a test harness; production
adapter still to be built. Related: 0044, ADR-A107.

## Model

- v1 only supports **offline installation, default-disabled, explicit grants**.
  No marketplace, online install, arbitrary UI injection, storage providers,
  native code or content-write hooks.
- Package format `.tfoext` (zip) with normalized manifest (`manifest.json`),
  module/Wasm hashes, declared permissions/scopes, extension points, entry
  points, resource limits. Installer must reject zip traversal, symlinks, zip
  bombs, oversized modules (>32MB), duplicate entries and hash mismatches.
- Signing: open formats Ed25519/minisign (optional OpenPGP); verify package
  signature/hash at install and before activation; server defaults to rejecting
  unsigned packages, admin explicit allow requires warning/audit. Key rotation/
  source-change reconfirmation UI required.
- Runtime: separate worker/process with Wasm only. Desktop/server use Wasmtime
  (Apache-2.0 WITH LLVM-exception); Android uses WasmEdge if Wasmtime misses
  APK/runtime budget; same ABI. **No WASI** file/network/env/process access.
  Outer OS sandbox: seccomp/Landlock, Windows AppContainer+Job Object, Android
  separate process, server network namespace with no network. Server isolates
  per "extension × user".
- All resource access goes through host **broker**: FAL files, HTTP proxy with
  SSRF/IDN/DNS-rebinding/redirect validation and exact-origin scope, document
  handles, secrets injected without exposing plaintext, declarative UI.
  Worker ↔ supervisor JSON-RPC 2.0 over stdio with length-prefixed frames.
- Every RPC checks capability + scope + params + size + rate in the broker,
  not only at install time. Denial returns structured
  `E_EXT_PERMISSION_DENIED` / `E_EXT_SCOPE_DENIED`; no silent downgrade. Host
  commits document/storage changes transactionally on behalf of extension.
- Audit log is host-owned/not writable by extension; records actor, extension
  ID/version/hash, capability, resource, allow/deny, correlation ID; excludes
  document content and secrets.

## Manifest/permission allowlist

- Allowed v1 capabilities: `doc.read`, `doc.write`, `files.read`, `files.write`,
  `net.outbound` (exact origins), `clipboard`, `ai.provider`, `secret.use`,
  `ui.command`, `ui.sidebar`, `ui.settings`, `http.route` (server),
  `events.subscribe` (server), `user.read` (server).
- Forbidden v1: `process.exec`, `native.load`, `net.listen`, raw filesystem,
  arbitrary HTML/script UI, `system.admin`.
- Extension points v1: client commands/menu, declarative sidebar, AI provider,
  import/export; server namespaced HTTP routes, read-only event hooks,
  declarative settings.
- Limits: 128MiB memory, command CPU 2s (import/export 30s), module 32MB,
  concurrency 2, fuel/epoch/watchdog, lazy restart with backoff, suspend after
  3 crashes in window.

## Current MVP (`packages/extensions`)

Implemented:
- `manifest.ts`: manifest validation rejects forbidden capabilities,
  wildcard/scoped origin invalid values, path traversal, bad entry points;
  capability/scope checks.
- `broker.ts`: installs disabled by default; explicit grants; scoped origin
  check; audit allow/deny; signature/hash checks hooks; crash counter suspends
  after 3 crashes.
- `wasm-worker.ts`: Node `worker_threads` + `WebAssembly` runs a scalar `run()`
  module (test returns 42); tests cover the above.

Gaps to production:
- `worker_threads`/native `WebAssembly` is **not** Wasmtime/WasmEdge and has no
  real host ABI/RPC, fuel/epoch, memory limit, concurrent-2 enforcement or OS
  sandbox. It must be replaced by a native runtime adapter; keep the Node worker
  only as a CI test double with no production entry.
- `broker.checkPermission()` is not yet on the actual worker RPC execution path;
  wire every RPC through broker checks and transactional host commit.
- `install()` trusts a caller-provided `signatureVerified` boolean; implement
  real Ed25519/minisign parsing/verification and `.tfoext` zip extraction
  validation (currently manifest validation does not unpack zip/symlink checks).
- No reference extensions or malicious negative-test extensions; no SDK/docs,
  server routes/hooks/settings runtime, per-user server isolation, secret
  injection, rate/size limits, uninstall/upgrade rollback/data policy, trust UI.
- No fuzz/negative matrix in CI (symlink/traversal/zip bomb/bad hash/unsigned/
  scope escape/SSRF/DNS rebinding/redirect/fuel exhausted/watchdog).

## Acceptance

- Native Wasm runtime adapter passes the same ABI conformance tests on desktop/
  server; Android adapter passes if used.
- Installer rejects all malicious package fixtures and verifies signatures/
  hashes; unsigned server package rejected by default with audit.
- Broker integration tests: each permission allowed only within scope/params;
  denial structured/audited; writes committed only by host; secrets never
  exposed; network SSRF/redirect/DNS rebinding blocked.
- Resource-limit tests: memory/CPU/timeout/concurrency/fuel/watchdog/3-crash
  suspend; OS sandbox verification in CI (Linux seccomp/Landlock at minimum).
- Reference extensions `doc-stats`, `openai-compatible-provider`,
  `server-webhook` plus malicious fixtures built/tested in CI.
