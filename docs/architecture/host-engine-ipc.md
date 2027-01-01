# Host ↔ Local Engine IPC v0

Status: proposed private protocol for phase 1. Public clients never speak this
protocol; they use View API v0 against the Host loopback gateway. See
[host-web-bridge.md](host-web-bridge.md).

## Why a separate protocol

The current `apps/local-engine/src/protocol.ts` is length-prefixed JSON with a
`ping/open/attach/snapshot/command/save/close` string switch and a single
connection. It has no versioning/capability negotiation, cancellation, binary
tile frames, peer authentication, multi-view support, or crash/reconnect model.
It now persists standard/text/PDF formats by extension and treats legacy `.tfo`
JSON envelopes as read-only migration input, but the surrounding IPC/runtime
still remains a demo harness.

## Transport abstraction

| Platform | Transport | Peer authentication |
| --- | --- | --- |
| Linux | Unix domain socket in user runtime dir (`$XDG_RUNTIME_DIR/tfo/…`, mode 0600, unpredictable name) | filesystem permissions + random connection token in hello + peer uid check |
| Windows | Named pipe (`\\.\pipe\tfo-engine-<user-sid>-<nonce>`) | pipe ACL for current user + connection token |
| Android | Binder/AIDL service or local socket via `LocalSocket`/abstract namespace as decided in Host spike | app sandbox + signature-level service permission or token |

Host starts the engine and passes the endpoint/token via a private env/pipe, or
connects to a service it owns. No TCP listener on localhost is required (and
none should be exposed on non-loopback interfaces).

## Framing

- Transport: length-prefixed frames: 4-byte little-endian length + 1-byte kind
  (`0` = UTF-8 JSON control, `1` = binary payload) + payload. Max frame size
  negotiated; reject oversized frames and close with a structured error.
- Binary payloads carry a small header (magic `TFOE`, version, type, request id,
  sequence, flags, payload length) followed by tile/PNG or file bytes; exact
  layout is frozen alongside the View API binary frame in `spec/`.
- One connection can multiplex multiple documents/views. Requests carry
  `request_id`; responses match it; events are pushed with monotonically
  increasing sequence numbers per document.

## Handshake

```json
{
  "type": "engine.hello",
  "protocol": { "name": "tfo-engine-ipc", "major": 0, "minor": 0 },
  "connection_token": "<opaque>",
  "host": { "app": "TheFreeOffice", "version": "0.1.0", "platform": "linux" },
  "capabilities": { "formats": ["odf", "ooxml", "pdf"], "tile_sizes": [256, 512], "a11y": true }
}
```

Engine replies `engine.welcome` with its version, capabilities and limits, or
`engine.error` + close. Unsupported major version is rejected explicitly (no
best-effort downgrade). Optional features are negotiated as intersection with
mandatory invariants (native format safety, a11y when offered).

## Messages (v0 minimum)

| Direction | Message | Notes |
| --- | --- | --- |
| H→E | `doc.open` | Storage capability handle/token + desired mode + format hints; reply `doc.opened` with document id, engine rev, snapshot metadata |
| H→E | `doc.close` | Release document/resources |
| H→E | `view.create` / `view.close` | User id/permission label for local single-user context, viewport |
| H→E | `command.submit` | `request_id`, `view_id`, `txn_id`, `seq`, semantic command payload; reply `command.ack` with ok/rejected + rev + changed ranges |
| H→E | `tile.get` | rect/viewport/zoom/scale/sheet; response binary tile frame(s) + metadata |
| H→E | `a11y.query` | Snapshot/delta/range query keyed by rev/node id |
| H→E | `save` / `export` | Target storage capability or byte stream; atomic write contract |
| H→E | `cancel` | Cancel an in-flight request by `request_id` |
| E→H | `rev.committed` | Authority transaction event (rev, parent, changed ranges, author/view) |
| E→H | `tiles.invalidated` | Rectangles/pages |
| E→H | `engine.status` | Loaded/busy/saving/error, resource warnings |
| E→H | `engine.error` | Structured code/message/retryable |
| E→H | `doc.closed` / `engine.shutdown` | Lifecycle |

All commands are idempotent per `(view_id, txn_id)` and serialized per document
in the engine. Local offline mode is single-user but must still expose stable
view/rev semantics so the same Web UI code works against service and local View
API.

## Reliability and flow control

- Per-request timeouts; `cancel` for tile/query operations; bounded queues with
  backpressure (`engine.busy`/retryable errors) rather than unbounded buffering.
- Engine crash/EOF: Host rejects pending requests with a structured error,
  restarts the engine with backoff, reopens/recovery flow from last known
  storage/autosave, and marks views disconnected. No silent data loss.
- On reconnect, Host re-negotiates capabilities and requests a fresh snapshot;
  local mode may perform a full resync rather than a complex replay buffer.
- Files are never passed as raw arbitrary paths. Host issues an opaque storage
  capability (`open-for-read`/`open-for-write`/`temp-sibling`) scoped to the
  document; engine returns saved bytes/metadata or writes through it.

## Current code to replace

- `apps/local-engine/src/protocol.ts`: replace newline JSON with framed v0
  handshake/cancel/events.
- `apps/local-engine/src/engine.ts`: `handle()` switch → `EnginePort` server
  implementation; standard-format persistence exists for standard extensions,
  but legacy `.tfo` read compatibility and raw-path storage handling must be
  replaced by capability handles/native LOK save.
- `apps/host-gateway/src/engine-client.ts`: single connection/pending map →
  multiplexed client with reconnect, typed errors, timeouts and binary frames;
  socket path must be in user runtime dir with 0600 permissions.
- `apps/host-gateway/src/app.ts`: bootstrap/loopback gateway remains but uses
  the new client; avoid cross-app imports of `apps/server/src/utils.ts`.

## Acceptance

- Framed IPC conformance test: handshake/version mismatch, oversized frame,
  unknown message, cancellation, multiple docs/views on one connection, binary
  tile round-trip.
- Crash test: kill engine process mid-request → Host returns error, restarts,
  recovers document state; no pending promise hangs.
- Path/permission test: non-owner peer cannot connect; engine cannot read or
  write outside granted capability; demo JSON save path removed.
