# Binary Frame IDL

Binary wire layouts (View API tiles, local engine/Host binary frames, PDF worker
binary payloads where used) are specified here with a versioned IDL and golden
vectors.

- `view-frame-v0.md` — View API v0 binary frame (draft, implemented): 20-byte
  little-endian header (magic `TFO0` = `0x304f4654`, u8 version `0`, u8 type
  `1` = tile PNG, u16 flags, u64 seq, u32 payload length) followed by a PNG
  payload. Server→client only; client binary frames return
  `E_UNEXPECTED_BINARY`; decoder errors `E_FRAME_TOO_SHORT`, `E_FRAME_MAGIC`,
  `E_FRAME_VERSION`, `E_FRAME_LENGTH`; max payload `max_frame_bytes`
  (default 8 MiB). Canonical encoder/decoder lives in
  `packages/core/src/protocol.ts` (`encodeFrame`/`decodeFrame`); tests in
  `packages/core/test/core.test.ts` and `conformance/view-api-v0.cases.json`.
  Standalone golden-vector fixture files and an executable runner are planned;
  the test vector is documented in the IDL.

Rules: every binary protocol has magic/version/type/flags/sequence/length,
endianness defined, max frame size, unknown type handling, and a version-bump
policy; shared codec tests are required before a protocol is `stable`.
