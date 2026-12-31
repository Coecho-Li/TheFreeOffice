# View API v0 Internals and Gaps

Status: implementation guidance for 0043. The public baseline is
`spec/view-api-v0.md`; machine-readable cases are in
`conformance/view-api-v0.cases.json`. This document records the intended
internal semantics, the current MVP deviations and the schema/work needed before
v0 is frozen.

## Scope and invariants

- Public endpoint: HTTPS/WSS `/view` with subprotocol `tfo-view.v0`; one WSS can
  multiplex multiple documents and multiple views for one authenticated user
  (0043).
- Control messages are JSON text frames; server→client binary frames carry tile
  payloads. Client binary frames are rejected with `E_UNEXPECTED_BINARY`.
- Authentication: one-time high-entropy ticket issued over authenticated HTTPS
  (or Host-local loopback API), passed in the first `hello` frame, never in the
  URL, single-use, bound to account + document + permission + origin (+
  connector instance/WOPI reference in embedded mode).
- A single authoritative event stream per document: monotonic `seq`, document
  `rev` with `parent_rev`/hash; clients compare rev to detect staleness.
- Input is semantic (`text.insert`, `text.delete`, `format.block`, `calc.set`,
  `slide.update`, `doc.setTitle`, `undo`, `redo`); no raw keystrokes or pixels
  from clients. Server re-checks current permission on every command; result is
  min(ticket permission, current authoritative permission).
- Per-user undo/redo; duplicate `(view_id, txn_id)` returns the original ack
  with `duplicate: true` and does not advance rev.
- Revision history/snapshot cache per 0036: cached `rev N-1` (default last 20,
  at least 24h, configurable); read-only cache for disconnected cloud editing.

## Frame and control schemas

The current `spec/view-api-v0.md` is a readable summary, not a complete schema.
Before freeze, add under `spec/schema/` and `spec/idl/`:

- `view-v0.schema.json` (or per-message schema files) for hello/welcome, attach,
  sync, view create/close, input.command, ack, rev.committed, tiles.invalidated,
  tile.get, tile.data, cursor.update/updated, save.request/status, permission.changed,
  session.closed, resync_required, replay.complete, ping/pong, error.
- Binary frame IDL matching current `packages/core/src/protocol.ts`:
  magic `TFO0`, version u8, type u8, flags u16, seq u64 little-endian, payload
  length u32, payload. (Mixed older 16/32-bit writes were fixed; keep tests.)
- Capability rules: server mandatory fields (`a11y: true`, compression `["png"]`,
  replay) must not be downgraded by an offer; unknown fields ignored; version
  mismatch yields `E_PROTOCOL_VERSION`.
- Error catalog and validation rules (payload shape, limits, rate-limit and
  retry_after, backpressure/slow-consumer policy).
- A11y message schemas (see [accessibility.md](accessibility.md)).

## Snapshot, replay and resync

- On `doc.attach`, server returns rev, permission/readonly, snapshot (or
  snapshot reference/cache key) and local flag. For large real documents the
  snapshot must be a reference/cache + initial tile set, not a giant inline JSON
  on every attach; keep inline snapshot support for fake/reference engine and
  small documents.
- Replay buffer: keep last N events (v0 default 500) per document. `hello.last_event_seq`
  plus `unacked` txn ids lets the server replay missing `rev.committed` events
  and re-ack unacked transactions. If the buffer does not cover the client's
  sequence, send `resync_required`; client calls `doc.sync` for a full authoritative
  snapshot. End replay with `replay.complete`.
- `unacked` is currently parsed but ignored on the server; implement dedupe/replay.
- `replaySince` currently treats negative/future sequences as resync (fixed);
  keep tests for buffer overflow, future seq and negative seq.

## Tiles and revision invalidation

- `tile.get` must resolve document/sheet/page, rect, zoom/dpr and tile size,
  return binary PNG frame(s) plus `tile.data` metadata keyed by request/rev.
- Current `makeTilePng()` is a deterministic synthetic 64×64 placeholder; it
  must be replaced by engine tiles from `EngineView.renderTile`. Tests may keep
  synthetic PNG plumbing.
- `ViewApiClient.getTile()` must correlate binary `"tile"` events with
  `tile.data` metadata by request/seq/rev; currently it returns metadata without
  payload. Fix with a pending map and timeout.
- `tiles.invalidated` rectangles/pages come from changed regions; the UI
  invalidates only affected cached tiles.

## Per-user undo/redo

- Current `DocSession` applies an inverse patch to the current document. In real
  LOK there is one undo stack per Kit; exposing it globally would let one user
  undo another's work. Implement ADR-A103: per-user transaction journal +
  compensating semantic transaction with revalidation. See
  [decisions.md](decisions.md) and `EnginePort.applyCommand`.
- `E_NOTHING_TO_UNDO`/`E_NOTHING_TO_REDO` when a user's stack is empty or target
  no longer exists; never silently corrupt state.

## Client and server fixes required

| File | Issue | Fix |
| --- | --- | --- |
| `packages/core/src/protocol.ts` | `negotiateCapabilities` allows `a11y: false` downgrade; spec says mandatory | Enforce mandatory fields or update spec consistently (decision: mandatory; update code/tests) |
| `apps/server/src/view-ws.ts` | Single ticket binds one doc; multiplexing unknown docs not supported | Allow ticket scope / per-doc attach tickets and multiple active docs per connection as 0043 requires; keep permission per doc |
| `apps/server/src/view-ws.ts` | `tile.get` ignores rect/zoom/sheet and always placeholder | Delegate to engine renderTile |
| `apps/server/src/view-ws.ts` | Runtime state in memory only; dirty flag unused | Persist/autosave/recover; tie to storage adapter |
| `packages/core/src/view-client.ts` | Tile payload missing; reconnect/backoff/replay/resync incomplete | Add pending tile map, reconnect state machine, unacked resend, resync on `resync_required`, handle `replay.complete` |
| `packages/editor/src/hooks.ts` | Self-edit detection compares author to `"__self__"`, server sends userId | Track own user id/txn ids or echo client_id; avoid redundant doc.sync |
| `packages/editor/src/EditorWorkspace.tsx` | Optimistic apply has no rollback; `replaceText` uses two txns; IME proxy commits during composition | Use single atomic txn for replace; rollback on rejected ack/conflict; submit on compositionend only |
| `packages/core/src/a11y.ts` | Mirror built from synthetic `DocData` | Drive from engine a11y stream/snapshot |

## Conformance suite

Replace the case list-only approach with an executable runner:

- Each case has an ID, setup, message trace/golden events (NDJSON), assertions
  and evidence binding (test ID) executed in CI.
- Run the same suite against a deterministic fake engine on server and Host
  gateway, then against real LOK in CI when available.
- Include: handshake/subprotocol/Origin/ticket single-use/expiry/mismatch,
  capability negotiation/mandatory fields, multi-view/multi-doc, txn idempotency,
  permission revocation mid-session, per-user undo interleaving, viewer rejection,
  tile binary header/payload/PNG magic, replay/overflow/resync, save CAS/conflict,
  rate limit/backpressure, binary client frame rejection, fuzz unknown/malformed
  messages, IME order, viewer→editor upgrade, WS ticket reuse/revoke disconnect.
- `capabilities.json` must only reference real test IDs that exist and run.

## Freeze criteria

1. JSON schemas + binary IDL checked into `spec/`; validator tests in core.
2. Executable conformance suite passes against fake adapter (server + Host) in CI.
3. Real LOK spike demonstrates single-document local + service multi-view local
   loop with tile/rev/save/per-user undo strategy.
4. Breaking changes require explicit review/user confirmation (0043).
