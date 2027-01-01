/**
 * Minimal clean-room WebAuthn helpers: CBOR decoding, authenticator data and
 * attestation parsing, COSE EC2/RSA public keys (ES256/RS256) and assertion
 * signature verification. Attestation format support is limited to "none".
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";

export class CborError extends Error {}

export function b64urlEncode(data: Buffer | Uint8Array): string {
  return Buffer.from(data).toString("base64url");
}

export function b64urlDecode(input: string): Buffer {
  const value = input.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new CborError("Invalid base64url value");
  return Buffer.from(value, "base64url");
}

export function decodeCbor(data: Buffer, startOffset = 0): { value: unknown; offset: number } {
  const first = data[startOffset];
  if (first === undefined) throw new CborError("Unexpected end of CBOR data");
  const major = first >> 5;
  const additional = first & 0x1f;
  let offset = startOffset + 1;
  let length: number;
  if (additional < 24) {
    length = additional;
  } else if (additional === 24) {
    if (offset + 1 > data.length) throw new CborError("Truncated CBOR length");
    length = data[offset]!;
    offset += 1;
  } else if (additional === 25) {
    if (offset + 2 > data.length) throw new CborError("Truncated CBOR length");
    length = data.readUInt16BE(offset);
    offset += 2;
  } else if (additional === 26) {
    if (offset + 4 > data.length) throw new CborError("Truncated CBOR length");
    length = data.readUInt32BE(offset);
    offset += 4;
  } else if (additional === 27) {
    if (offset + 8 > data.length) throw new CborError("Truncated CBOR length");
    const big = data.readBigUInt64BE(offset);
    offset += 8;
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new CborError("CBOR length too large");
    length = Number(big);
  } else {
    throw new CborError("Indefinite or reserved CBOR length not supported");
  }

  switch (major) {
    case 0:
      return { value: length, offset };
    case 1:
      return { value: -1 - length, offset };
    case 2: {
      if (offset + length > data.length) throw new CborError("Truncated CBOR byte string");
      const bytes = Buffer.from(data.subarray(offset, offset + length));
      return { value: bytes, offset: offset + length };
    }
    case 3: {
      if (offset + length > data.length) throw new CborError("Truncated CBOR text string");
      const text = data.subarray(offset, offset + length).toString("utf8");
      return { value: text, offset: offset + length };
    }
    case 4: {
      const items: unknown[] = [];
      for (let i = 0; i < length; i++) {
        const item = decodeCbor(data, offset);
        items.push(item.value);
        offset = item.offset;
      }
      return { value: items, offset };
    }
    case 5: {
      const map = new Map<unknown, unknown>();
      for (let i = 0; i < length; i++) {
        const key = decodeCbor(data, offset);
        offset = key.offset;
        const value = decodeCbor(data, offset);
        offset = value.offset;
        map.set(key.value, value.value);
      }
      return { value: map, offset };
    }
    case 6: {
      // Tagged item: decode and ignore the tag wrapper.
      const inner = decodeCbor(data, offset);
      return { value: inner.value, offset: inner.offset };
    }
    case 7: {
      if (additional === 20) return { value: false, offset };
      if (additional === 21) return { value: true, offset };
      if (additional === 22) return { value: null, offset };
      if (additional === 23) return { value: undefined, offset };
      if (additional === 24) {
        if (offset + 1 > data.length) throw new CborError("Truncated CBOR simple value");
        return { value: data[offset], offset: offset + 1 };
      }
      throw new CborError("Unsupported CBOR simple value");
    }
    default:
      throw new CborError("Unsupported CBOR major type");
  }
}

export interface ClientData {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin?: boolean;
  raw: Buffer;
}

export function parseClientDataJSON(input: string | Buffer): ClientData {
  const raw = typeof input === "string" ? b64urlDecode(input) : Buffer.from(input);
  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(raw.toString("utf8")) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not object");
    parsed = value as Record<string, unknown>;
  } catch {
    throw new CborError("Invalid clientDataJSON");
  }
  if (typeof parsed.type !== "string" || typeof parsed.challenge !== "string" || typeof parsed.origin !== "string") {
    throw new CborError("clientDataJSON missing required fields");
  }
  return {
    type: parsed.type,
    challenge: parsed.challenge,
    origin: parsed.origin,
    ...(typeof parsed.crossOrigin === "boolean" ? { crossOrigin: parsed.crossOrigin } : {}),
    raw
  };
}

export interface ParsedAuthenticatorData {
  rpIdHash: Buffer;
  flags: { up: boolean; uv: boolean; at: boolean; ed: boolean; raw: number };
  signCount: number;
  credentialId?: Buffer;
  credentialPublicKeyCose?: Buffer;
}

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_AT = 0x40;
const FLAG_ED = 0x80;

export function parseAuthenticatorData(data: Buffer): ParsedAuthenticatorData {
  if (data.length < 37) throw new CborError("Authenticator data too short");
  const rpIdHash = Buffer.from(data.subarray(0, 32));
  const rawFlags = data[32]!;
  const signCount = data.readUInt32BE(33);
  const flags = {
    up: Boolean(rawFlags & FLAG_UP),
    uv: Boolean(rawFlags & FLAG_UV),
    at: Boolean(rawFlags & FLAG_AT),
    ed: Boolean(rawFlags & FLAG_ED),
    raw: rawFlags
  };
  let offset = 37;
  let credentialId: Buffer | undefined;
  let credentialPublicKeyCose: Buffer | undefined;
  if (flags.at) {
    if (offset + 18 > data.length) throw new CborError("Truncated attested credential data");
    offset += 16; // AAGUID
    const credentialIdLength = data.readUInt16BE(offset);
    offset += 2;
    if (offset + credentialIdLength > data.length) throw new CborError("Truncated credential id");
    credentialId = Buffer.from(data.subarray(offset, offset + credentialIdLength));
    offset += credentialIdLength;
    const cborStart = offset;
    const decoded = decodeCbor(data, offset);
    offset = decoded.offset;
    credentialPublicKeyCose = Buffer.from(data.subarray(cborStart, offset));
  }
  return {
    rpIdHash,
    flags,
    signCount,
    ...(credentialId ? { credentialId } : {}),
    ...(credentialPublicKeyCose ? { credentialPublicKeyCose } : {})
  };
}

export interface ParsedAttestationObject {
  fmt: string;
  attStmt: Map<unknown, unknown>;
  authData: Buffer;
}

export function parseAttestationObject(bytes: Buffer): ParsedAttestationObject {
  const decoded = decodeCbor(bytes, 0);
  if (!(decoded.value instanceof Map)) throw new CborError("attestationObject must be a CBOR map");
  const map = decoded.value as Map<unknown, unknown>;
  const fmt = map.get("fmt");
  const attStmt = map.get("attStmt");
  const authData = map.get("authData");
  if (typeof fmt !== "string" || !(attStmt instanceof Map) || !Buffer.isBuffer(authData)) {
    throw new CborError("attestationObject missing fmt/attStmt/authData");
  }
  return { fmt, attStmt, authData };
}

export interface ParsedCoseKey {
  alg: number;
  key: KeyObject;
  kty: "EC" | "RSA";
}

export function parseCosePublicKey(coseBytes: Buffer): ParsedCoseKey {
  const decoded = decodeCbor(coseBytes, 0);
  if (!(decoded.value instanceof Map)) throw new CborError("COSE key must be a CBOR map");
  const map = decoded.value as Map<unknown, unknown>;
  const kty = map.get(1);
  const alg = map.get(3);
  if (kty === 2 && alg === -7) {
    const crv = map.get(-1);
    const x = map.get(-2);
    const y = map.get(-3);
    if (crv !== 1 || !Buffer.isBuffer(x) || !Buffer.isBuffer(y)) throw new CborError("Invalid EC2 COSE key");
    const jwk = { kty: "EC", crv: "P-256", x: b64urlEncode(x), y: b64urlEncode(y) };
    const key = createPublicKey({ key: jwk as never, format: "jwk" });
    return { alg: -7, key, kty: "EC" };
  }
  if (kty === 3 && alg === -257) {
    const n = map.get(-1);
    const e = map.get(-2);
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e)) throw new CborError("Invalid RSA COSE key");
    const jwk = { kty: "RSA", n: b64urlEncode(n), e: b64urlEncode(e) };
    const key = createPublicKey({ key: jwk as never, format: "jwk" });
    return { alg: -257, key, kty: "RSA" };
  }
  throw new CborError("Unsupported COSE key type or algorithm");
}

export function verifyAssertionSignature(alg: number, key: KeyObject, data: Buffer, signature: Buffer): boolean {
  try {
    if (alg === -7) return verify("sha256", data, key, signature);
    if (alg === -257) return verify("RSA-SHA256", data, key, signature);
    return false;
  } catch {
    return false;
  }
}

export function sha256(data: Buffer | Uint8Array | string): Buffer {
  return createHash("sha256").update(data).digest();
}
