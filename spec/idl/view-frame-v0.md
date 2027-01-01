# View API v0 Binary Frame IDL

Status: draft · Version: 0 (frame version `FRAME_VERSION = 0`) · Protocol: `tfo-view@0`
Visibility: public (documented wire format for `/view` WebSocket clients)
License: spec CC BY-SA 4.0; implementation LGPL-3.0-or-later.

This document is the normative binary framing IDL for the View API v0
WebSocket (`spec/view-api-v0.md`). It specifies the server→client binary tile
frame used on the `tfo-view.v0` subprotocol. JSON messages and their schemas
remain defined in `spec/view-api-v0.md` and `spec/schema/view/v0/*.json`; the
AsyncAPI discovery document is `spec/asyncapi/view-v0.yaml`.

Canonical codec and constants live in `packages/core/src/protocol.ts`:
`FRAME_MAGIC` / `FRAME_VERSION` / `FRAME_HEADER_BYTES` /
`FRAME_TYPE_TILE_PNG` (lines 78–81), `encodeFrame` (lines 90–101),
`decodeFrame` (lines 103–116), and `makeTilePng` (lines 119–178).

## 1. Scope and direction

- **Server → client only in v0.** Binary frames carry tile payloads requested by
  `tile.get`. The server first sends the binary frame, then sends the JSON
  `tile.data` descriptor for the same tile:
  - embedded server: `apps/server/src/view-ws.ts` `case "tile.get"` (lines
    356–370; `encodeFrame(FRAME_TYPE_TILE_PNG, png, { seq: rt.session.lastSeq() })`
    at line 360).
  - Host local gateway: `apps/host-gateway/src/app.ts` `case "tile.get"`
    (lines 406–411; frame at line 409, with `seq: rev`).
- **Client → server binary frames are unsupported in v0.** Both the embedded
  server (`apps/server/src/view-ws.ts` lines 277–280) and the Host gateway
  (`apps/host-gateway/src/app.ts` lines 271–274) reply with a JSON `error`
  message containing code `E_UNEXPECTED_BINARY` and keep the connection open.
  Clients MUST NOT rely on sending binary frames; all control traffic is JSON
  text frames (`spec/view-api-v0.md` §2).

## 2. Frame layout

All multi-byte integer fields are **little-endian**. The header is fixed at
20 bytes (`FRAME_HEADER_BYTES = 20`), followed by the payload.

| Offset | Size | Type | Field | v0 definition |
| --- | --- | --- | --- | --- |
| 0 | 4 | `u32` LE | `magic` | `0x304f4654`; wire bytes `54 46 4f 30` = ASCII `TFO0` |
| 4 | 1 | `u8` | `version` | `0` (`FRAME_VERSION`) |
| 5 | 1 | `u8` | `type` | `1` = tile PNG (`FRAME_TYPE_TILE_PNG`); `0` reserved for JSON control (not emitted as binary); other values reserved |
| 6 | 2 | `u16` LE | `flags` | Bit 0 (`0x0001`) is the intended keyframe flag. Current v0 emitters leave `flags = 0`; decoders return the raw value and MUST ignore undefined flag bits. |
| 8 | 8 | `u64` LE | `seq` | Sender-assigned sequence number (`encodeFrame` defaults to `0`). The server currently uses the document event sequence for `tile.get`; the Host gateway uses the current `rev`. |
| 16 | 4 | `u32` LE | `payload_length` | Number of payload bytes `N`; payload occupies bytes `20 .. 20+N-1` |
| 20 | `N` | bytes | `payload` | Opaque payload selected by `type`; for type `1`, a PNG image (see §3) |

There is no checksum, padding or alignment; frames are byte-exact.

### 2.1 Length and transport limits

- `payload_length` MUST NOT exceed the negotiated `max_frame_bytes` capability
  (server default `8388608` = 8 MiB from `SERVER_CAPABILITIES` in
  `packages/core/src/protocol.ts` lines 21–30; client offers are clamped in
  `negotiateCapabilities` lines 62–64 to at least `4096` and at most the server
  value).
- The reference decoder `decodeFrame(bytes, maxFrameBytes = SERVER_CAPABILITIES.max_frame_bytes)`
  rejects when `payload_length > maxFrameBytes` or when
  `20 + payload_length > bytes.byteLength` (see §5).
- Both WebSocket servers additionally set `ws` `maxPayload` to
  `SERVER_CAPABILITIES.max_frame_bytes` (8 MiB total WebSocket message,
  including the 20-byte header) (`apps/server/src/view-ws.ts` lines 231–232;
  `apps/host-gateway/src/app.ts` lines 256–257). Transport-level `maxPayload`
  therefore limits the total frame on the wire; the codec limit applies to
  `payload_length`, so the effective payload over these WebSocket endpoints is
  at most `max_frame_bytes - 20` bytes.
- The reference decoder extracts exactly `payload[20 .. 20 + payload_length)` and
  ignores any trailing bytes beyond that slice. Senders SHOULD NOT emit trailing
  bytes; receivers SHOULD reject malformed lengths where appropriate.
- `seq` is carried as a `u64`, but the shared JavaScript decoder converts it
  with `Number(getBigUint64(8, true))`; values above `Number.MAX_SAFE_INTEGER`
  lose precision in that implementation. v0 senders stay well below that range.

## 3. Payload type 1: tile PNG

- `type = 1` (`FRAME_TYPE_TILE_PNG`) carries a PNG image as the frame payload.
- The payload starts with the 8-byte PNG signature
  `89 50 4E 47 0D 0A 1A 0A` (`packages/core/test/core.test.ts` verifies this for
  `makeTilePng(3)`). Clients should validate PNG structure before decoding.
- Current v0 server and Host implementations generate the payload with
  `makeTilePng(rev, width = 64, height = 64)`: a deterministic 64×64, 8-bit
  truecolor (RGB) PNG whose background is tinted from `rev` and which draws a
  fixed 4-pixel border stripe, with filter byte `0` per row and zlib stored
  deflate blocks (`packages/core/src/protocol.ts` lines 119–178). This
  synthetic tile is a placeholder; the frame format is intended to remain
  unchanged when real rendered tiles replace it.
- The accompanying JSON `tile.data` message reports `rev`, `seq`,
  `compression: "png"`, `width` and `height` (currently `64`/`64`) and may
  include `request_id` (`apps/server/src/view-ws.ts` lines 361–370;
  `apps/host-gateway/src/app.ts` lines 410–411). The binary frame itself has no
  `request_id`; correlation is by the ordering (binary frame followed by
  `tile.data`) and by `seq`/`rev` values.

## 4. Unknown and future types

- `type = 0` is reserved for JSON control and is not a valid binary frame type
  in v0. `type = 1` is the only defined binary payload.
- Other `type` values are reserved for forward-compatible extension. The
  reference decoder returns `type` without rejecting unknown values; current
  `ViewApiClient` (`packages/core/src/view-client.ts` lines 191–200) decodes any
  valid binary frame and emits a `tile` event without branching on `type`. New
  emitters MUST NOT reuse `type = 1` for non-PNG payloads. Receivers MUST NOT
  crash on unknown `type`/unknown `flags` bits; consumers that do not implement
  an unknown payload type should ignore the frame and continue processing JSON
  messages.
- Future payload types require no header layout change as long as they reuse the
  20-byte header and negotiated `max_frame_bytes`; document them here and in
  `spec/asyncapi/view-v0.yaml` before use.

## 5. Decoder errors and compatibility

The canonical `decodeFrame` checks in this order and throws plain `Error`
instances whose messages are the codes below (not JSON wire messages):

| Order | Code | Condition |
| --- | --- | --- |
| 1 | `E_FRAME_TOO_SHORT` | `bytes.byteLength < 20` |
| 2 | `E_FRAME_MAGIC` | bytes 0–3 (LE `u32`) != `0x304f4654` (`TFO0`) |
| 3 | `E_FRAME_VERSION` | byte 4 != `0` |
| 4 | `E_FRAME_LENGTH` | `payload_length > maxFrameBytes` or `20 + payload_length > bytes.byteLength` |

The decoder does not validate `type` or `flags` and does not require exact
equality between frame size and `20 + payload_length`.

`ViewApiClient.handleMessage` (`packages/core/src/view-client.ts` lines 191–200)
maps any `decodeFrame` failure to a client-side `error` event with
`{ code: "E_FRAME_INVALID", message: String(err) }` (line 197). Malformed JSON
text frames produce a client-side `error` event with code `E_INVALID_JSON`
(lines 202–206).
These client event codes are not server `error` messages; server/host wire
errors use `spec/schema/view/v0/error.schema.json`.

Versioning policy:

- The 20-byte header, field offsets, field widths, little-endian encoding and
  magic/version semantics are frozen for frame version `0`.
- Any incompatible change to the header layout, multi-byte interpretation, or
  existing field meaning MUST increment `FRAME_VERSION` (and, for a new
  incompatible wire format, define a new magic/IDL document). A receiver seeing
  an unknown version rejects with `E_FRAME_VERSION`.
- Additive changes such as new `flags` bits or new `type` values are allowed
  within version `0` subject to §4. Protocol-level capability or message changes
  follow `tfo-view` v0 minor-version policy in `spec/view-api-v0.md`.

## 6. Codec API, tests and golden vector

Exports from `packages/core/src/protocol.ts`:

```ts
const FRAME_MAGIC = 0x304f4654;
const FRAME_VERSION = 0;
const FRAME_HEADER_BYTES = 20;
const FRAME_TYPE_TILE_PNG = 1;

interface DecodedFrame {
  type: number;
  flags: number;
  seq: number;
  payload: Uint8Array;
}

function encodeFrame(
  type: number,
  payload: Uint8Array,
  opts?: { flags?: number; seq?: number }
): Uint8Array;

function decodeFrame(bytes: Uint8Array, maxFrameBytes?: number): DecodedFrame;
```

`encodeFrame` builds a fresh buffer of `20 + payload.length` bytes, writes the
header little-endian, defaults `flags = 0` and `seq = 0`, and does not enforce
`type` or `maxFrameBytes`; callers are responsible for valid types and limits.

Golden vector used by the codec test in `packages/core/test/core.test.ts`
(lines 154–172; frame assertions at 161–168): `encodeFrame(1, [1, 2, 3, 4, 5],
{ seq: 7 })` (flags default 0) produces the 25-byte frame:

```text
54 46 4f 30  00  01  00 00  07 00 00 00 00 00 00 00  05 00 00 00  01 02 03 04 05
|  magic     |ver|typ|flags  | seq (u64 LE)            | len (u32)   | payload
```

(`magic` bytes are ASCII `TFO0`; `decodeFrame` returns `{ type: 1, flags: 0,
seq: 7, payload: [1,2,3,4,5] }`.) The conformance suite lists
`binary.frame-header-20-bytes`, `tile.png-magic` and
`binary.client-frame-rejected` in `conformance/view-api-v0.cases.json`.

Standalone golden-vector fixture files and an executable schema/frame runner
remain planned/unimplemented; the current evidence is the shared core test
above. Any change to the binary codec MUST update this IDL, the core tests and
the conformance case evidence together.
