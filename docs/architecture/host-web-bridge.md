# Host ↔ Web Bridge and Loopback Gateway

Status: proposed hardening/expansion of the MVP gateway. Related: 0039, 0049,
P32, F3, F4, F8.

## Boundary

Web UI assets are bundled with the desktop/Android client and run in Qt
WebEngine/Android WebView. They never access the OS, filesystem, credentials or
LOK directly. They talk to the native Host through:

1. **Local loopback HTTP/WS gateway** (`127.0.0.1` / `::1` only) serving the
   bundled single responsive UI at `/app/` (legacy `/m` paths redirect to
   `/`), a typed `/host` API, and a
   local View API v0 WebSocket with identical semantics to the service.
2. **Host bridge (`PlatformPort`)**: in Qt, a QWebChannel/typed message bridge,
   or strictly equivalent typed RPC over the loopback with the same request
   schema; in Android, a `JavascriptInterface`/WebView bridge with the same
   `PlatformPort` contract. Capability detection picks the available bridge; no
   arbitrary host object methods are exposed.

The browser (non-client) uses the same Web UI but with a limited `PlatformPort`
(file picker/upload/download only); it has no local engine and must not imply
desktop capabilities.

## Gateway authentication and security

Current MVP already has the right shape: one-time bootstrap token in the
launch URL → exchange for an `HttpOnly; SameSite=Strict` host session cookie,
CSRF token for mutations, strict Origin check, loopback-only binding. Harden
and document it:

- Bind only loopback; reject requests whose `Host`/`Origin` are not the exact
  loopback authority. Do not trust forwarded headers.
- Bootstrap token: high entropy, single-use, short TTL, cleared from URL before
  navigation if possible (launch page/interstitial + history.replaceState), never
  logged. Reuse returns 401.
- Cookie: `HttpOnly`, `SameSite=Strict`, `Path=/`, Secure when feasible/behind
  loopback TLS; `__Host-` prefix if usable. Host CSRF synchronizer token required
  on all mutating `/host` and local-View HTTP calls; WS uses one-time ticket +
  Origin.
- CSP for local UI: `default-src 'self'`, scripts only from bundled self/hash,
  no inline/eval/CDN, `connect-src 'self' ws://127.0.0.1:<port>` scoped, no
  remote fonts/images. Deny framing by default; if embedded, exact allowlist.
- Web UI assets are versioned/hashed and served from bundled files; no remote
  fetch required for offline editing. `Cache-Control` immutable for hashed
  assets.
- Local file access: only through Host-issued opaque `DocumentRef`/FAL handles.
  Browser never sends raw absolute paths for local mode. Path traversal,
  symlink escape (`realpath` containment), and special files are rejected.
- `/host` API is local-only and never exposed to WAN; the desktop client's
  connection to a remote Server is made by Host (or via Host proxy per P42) so
  server tokens/secrets do not live in the WebView.

## `PlatformPort` / `/host` API minimum

Define TypeScript interfaces in shared core/platform package; Qt/Kotlin Hosts
implement the same operations. All responses use structured `TfoError` codes.

| Group | Operations | Notes |
| --- | --- | --- |
| App/host | `host.me` (mode, csrf, platform, app/engine versions), `host.shutdown`/lifecycle, `host.capabilities` (bridge/tile/a11y/WebView) | Used for UI feature gating; version/capability probe |
| Files (FAL) | `list`, `stat`, `open` (returns DocumentRef + local View ticket), `create`, `save`, `saveAs`, `copy`, `move`, `delete`, `recent`, `pick/open dialog`, `watch` | Paths from OS picker converted to `DocumentRef`; no raw path from web |
| Export/print/share | `export` (format), `print`, `share` (Android), `openWith`, `reveal` | Streamed or Host-handled; size/type limits |
| Local View | `/view` WS View API v0, local tickets from `host.files.open/create` | Same control/binary protocol as service; `welcome.capabilities.local=true` |
| WebDAV sync | `sync.status`, `sync.configure`, `sync.trigger`, `sync.conflicts`, `sync.resolve(conflictId, action)`, events | Credentials handled by Host/keychain; web only sees account labels/status |
| Credentials/Server | `server.login`/`logout`/`status`, credential storage in Keychain/Keystore, OIDC via Host/system browser | Never expose raw long-lived tokens to web; memory bearer for service only if server embed mode requires it |
| Input/platform | clipboard read/write (MIME), keyboard height/insets events, virtual keyboard, safe area, theme/contrast/reduced-motion preference | `visualViewport` + Host keyboard height fallback (F8) |
| Notifications | permission request, local notification, focus/file association events | No telemetry |
| Extensions | local install/enable/disable/permission grant/audit list | Offline side-load only; Host broker enforces |

The reference gateway currently implements local create with kind-default
standard extensions (`.docx`/`.xlsx`/`.pptx`/`.pdf`), standard/text import,
atomic standard-format save with `format`/`mime` metadata and read-only legacy
`.tfo` open (save/create/import reject `.tfo`). Native Hosts must preserve the
same behavior behind `PlatformPort`/`DocumentRef` handles instead of raw paths.

## Local View API gateway

- Reuse the View API v0 session manager from shared server code or a shared
  implementation; the MVP `apps/host-gateway/src/app.ts` duplicates portions and
  must converge on one protocol implementation to prevent drift.
- One-time local ticket bound to the `DocumentRef`/engine session and permission;
  ticket consumed in `hello`, Origin checked against the loopback app origin.
- WebSocket binary tiles, revisions and command ack semantics identical to
  service. `welcome.capabilities.local = true` and snapshot sourced from the
  local engine.
- On engine crash/restart, gateway closes views with a clear error, Host triggers
  recovery, UI shows recovery/restore state instead of silently dropping edits.

## Platform Host responsibilities (outside Web)

- **Qt 6 Linux/Windows Host**: QWebEngine, window/menus, file dialogs/associations,
  FAL, local engine process manager, WebDAV client sync, keychain/credential
  storage, print, notifications, single-instance/window coordination, updates
  only if chosen (no telemetry). Build/package in CI (`.deb`, MSI/zip).
- **Android Kotlin Host**: system WebView (runtime baseline enforced), SAF
  DocumentRef + cached copy/atomic write-back, local engine service + foreground
  lifecycle, Binder/local IPC, Keystore, share/print/notifications, keyboard
  insets, process death recovery. APK built in CI; F-Droid metadata later.
- Both implement `PlatformPort` and expose the same capabilities; differences
  are OS integration only, not document/editor permissions.

## Current gaps

- `apps/host-gateway/src/app.ts` is a Node reference gateway, not a Qt/Kotlin
  Host; it imports `apps/server/src/utils.ts` across app boundaries.
- No `PlatformPort` abstraction or typed bridge yet; `/host/files` uses raw
  relative paths under `localRoot`; no symlink containment/realpath check.
- Host gateway local View API duplicates (rather than shares) View API logic.
- Engine socket in `/tmp` and single-connection client; see
  [host-engine-ipc.md](host-engine-ipc.md).
- No Qt/Android projects exist yet in repo; they must be added as native app
  directories with CI workflows.

## Acceptance

- Bootstrap single-use/cookie/CSRF/Origin/CSP/loopback tests for gateway.
- Symlink/traversal/raw-path tests for FAL; no file outside granted roots.
- Offline test: no network access → open/edit/save local doc works in packaged
  Linux and Android builds; Web UI assets load entirely from local bundle.
- Local and service View API run the same conformance suite.
- WebView below baseline shows blocking update page; Safari shows unsupported
  page; virtual keyboard/insets tested on device.
