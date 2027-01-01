# AsyncAPI Contracts

WebSocket and event-stream protocols (View API, Host events/sync notifications,
engine IPC events, extension notifications where applicable) get **AsyncAPI 3**
channel/message documents here, with payloads referencing the JSON Schema files
in `spec/schema/`. Linked from `spec/protocols/catalog.json`.

Status:

- `view-v0.yaml` — View API v0 (`tfo-view@0`, `/view`, subprotocol
  `tfo-view.v0`) AsyncAPI 3.0.0 discovery document, draft. Covers handshake,
  attach/sync, view lifecycle, input/ack, tile frames (referencing
  `../idl/view-frame-v0.md`), cursor/save/heartbeat, commit/event messages and
  error envelope, plus current server vs Host gateway differences.
- Other event streams (Host sync/events, engine IPC events, extension
  notifications) remain planned.

AsyncAPI documents are documentation/discovery; the authoritative payload
schemas remain `spec/schema/`, the binary frame IDL remains `spec/idl/`, and the
executable evidence remains the Node test suite/conformance cases. The `/view`
`a11y` message stream is unimplemented (capability negotiated only); an
executable schema/AsyncAPI conformance runner and shared binary golden-vector
runner remain planned.
