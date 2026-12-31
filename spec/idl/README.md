# Binary Frame IDL

Binary wire layouts (View API tiles, local engine/Host binary frames, PDF worker
binary payloads where used) are specified here with a versioned IDL and golden
vectors.

- `view-frame-v0.md` — View API v0 binary frame header (magic `TFO0`, u8
  version, u8 type, u16 flags, u64 LE seq, u32 LE payload length, payload).
  Canonical encoder/decoder lives in `packages/core/src/protocol.ts`; tests in
  `packages/core/test/core.test.ts` and `conformance/` must share golden vectors.

Rules: every binary protocol has magic/version/type/flags/sequence/length,
endianness defined, max frame size, unknown type handling, and a version-bump
policy; shared codec tests are required before a protocol is `stable`.
