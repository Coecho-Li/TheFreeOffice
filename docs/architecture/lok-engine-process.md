# LOK Engine Process Model

Status: proposed. Related: [engine-adapter.md](engine-adapter.md),
[lok build matrix in fonts-build-ci.md](fonts-build-ci.md), 0047, 0039.

## Goals

- One broken or hostile document must not take down the server or client Host.
- LibreOfficeKit runs headless (svp) for server rendering and as an independent
  local process/service for offline clients.
- The engine is replaceable behind the `EnginePort` adapter; WSD/Host contain no
  LibreOffice headers or UI toolkit.

## Server topology (WSD / ForKit / Kit)

```
browser / desktop web view
        │ HTTPS + WSS View API v0
        ▼
WSD (session/routing/auth/ticket/rev/log/save callbacks)
        │ internal IPC (private, authenticated, versioned)
        ▼
ForKit supervisor (prewarm pool, spawn, recycle, limits)
        │ per-document process
        ▼
Kit A (LOK + svp, multi-view)   Kit B ...   PDF surgery worker (separate)
        │
        └─ storage adapter / object store / save callback
```

- **Document-level Kit**: one Kit process per open document. Multiple user views
  live inside that Kit via LOK views, serialized through the adapter's single
  authoritative input queue.
- **ForKit** (or a supervisor daemon in the same native server component) owns
  process lifecycle: prewarm N idle Kits, assign on open, recycle after save/
  close/timeout, kill on breach, respawn on crash.
- **No direct network access** from Kit: no outbound network namespace, no
  macros, non-root user, read-only rootfs inside container, writable temp dir
  only, CPU/memory/file-descriptor/process limits, seccomp/AppArmor where
  available. Fonts and resources are mounted read-only from pinned packages.
- **Save ownership**: WSD coordinates save requests; Kit writes to a temp file
  through the storage adapter or returns bytes/streams; WSD performs CAS/etag
  update and persists snapshot metadata atomically. Kit never writes arbitrary
  server paths.
- **Crash recovery**: WSD detects Kit exit; marks views disconnected, retains
  last authoritative snapshot + journal per 0036, and either restarts from the
  last save/autosave or reports `E_ENGINE_CRASHED` with resync flow. Dirty
  documents trigger periodic/checkpoint autosave to a crash-safe area.
- **Idle/eviction**: configurable idle timeout and max Kits per host; in-memory
  runtime eviction must flush or preserve dirty state; no unsaved data silently
  lost.

## Local engine topology (Linux / Windows / Android)

- One local engine process/service is started by the native Host (Qt/Kotlin) and
  communicates over the private IPC in [host-engine-ipc.md](host-engine-ipc.md).
- The local engine links LOK dynamically; Host and Web UI never link LOK.
- Web UI → Host loopback gateway (`/host` + local View API v0) → Host main
  process → local engine. The Web UI never talks directly to the engine.
- File access: Host opens the file/SAF/DocumentRef through FAL and passes a
  capability handle/token to the local engine; the engine cannot read arbitrary
  paths. On save, the engine writes to a Host-provided temp/target capability;
  Android SAF uses a cached copy + atomic write-back (see
  [storage-and-sync.md](storage-and-sync.md)).
- The local engine has no server collaboration logic and no network access; it
  only provides viewing/editing/rendering/printing/export and local document
  features (comments/tracked changes).
- Host owns lifecycle: foreground service on Android (with notification where
  required), clean shutdown on idle/logout, crash detection and restart/resync
  with unsaved-change recovery.

## Transport and protocol boundary

- WSD ↔ ForKit/Kit internal protocol: private, versioned, request/response +
  event streams, binary tiles, cancellation, flow control. It is not public
  View API but should reuse the same revision/event model to avoid translation
  bugs.
- Host ↔ local engine IPC: see [host-engine-ipc.md](host-engine-ipc.md). It
  reuses frame ideas from View API but adds capability negotiation and OS peer
  checks.
- Both adapters implement the same `EnginePort`/`EngineSession`/`EngineView`
  contract so `packages/core` and tests are transport-agnostic.

## Security and resource limits

- Run as unprivileged user; drop capabilities; read-only code; private temp dir.
- Memory/CPU/process ceilings per Kit; supervisor enforces timeouts and kills
  runaway processes. Document limits (size, tiles, open views) are explicit.
- Paste/embedded objects/macros: macro execution disabled; external links not
  fetched from the engine; uploads validated before load; conversions isolated.
- Secrets and user credentials never enter Kit; only document bytes and storage
  capability handles.
- Native crash reports must not include document content by default; audit logs
  exclude content/passwords/tokens (0049).

## Build and release

- LibreOffice core is built in GitHub CI (see 0031/0037/0047; tmpCI matrix for
  standard LOK + headless options). Native host builds (Qt6/Android/Windows)
  also happen in CI, with pinned toolchains/dependencies.
- Keep patches minimal and tracked in the capability registry: upstream (U) →
  adapter (A) → maintained patch (P) → change route (R), per 0047; large or
  layout/undo/a11y patches require an explicit architecture decision and spike.
- Artifacts are versioned and cached for CI; local developers download built
  artifacts rather than compiling LibreOffice locally.
- Real LOK build yields a smoke-testable `lok-local` and server Kit binary; the
  fake engine remains available for fast tests.

## Acceptance

- Server test: open two documents → two separate Kit processes; kill one Kit →
  other document unaffected; reopen recovers last snapshot; no network from Kit
  namespace.
- Local test (Linux first, then Android/Windows): edit offline, save to native
  format through Host capability, kill engine → Host shows recovery and can
  resync/restore last autosave.
- CI compiles/pins LOK and native hosts; package job includes MPL/LGPL notices,
  source offer and relinking instructions (0040).
