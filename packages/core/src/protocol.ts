/**
 * View API v0 protocol envelope, capabilities and binary frame codec.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

export const PROTOCOL = { name: "tfo-view", major: 0, minor: 1, version: "0", subprotocol: "tfo-view.v0" } as const;

export interface Capabilities {
  tile_sizes: number[];
  compression: string[];
  command_extensions: boolean;
  a11y: boolean;
  replay: boolean;
  max_frame_bytes: number;
  heartbeat_ms: number;
  /** Optional page-format model capability version; 1 means structured page setup and section commands are supported. */
  page_format?: number;
  /** Optional semantic find/replace capability version; 1 means doc.find/doc.replace are supported (including case/whole-word/regex). */
  find_replace?: number;
  [key: string]: unknown;
}

export const SERVER_CAPABILITIES: Capabilities = {
  tile_sizes: [256, 512],
  compression: ["png"],
  command_extensions: true,
  a11y: true,
  replay: true,
  max_frame_bytes: 8 * 1024 * 1024,
  heartbeat_ms: 15000,
  page_format: 1,
  find_replace: 1
};

export interface CapabilityNegotiationResult {
  capabilities: Capabilities;
  warnings: string[];
}

/** Unknown capabilities are ignored and downgraded, never fatal. */
export function negotiateCapabilities(offered: Partial<Capabilities> | undefined, supported: Capabilities): CapabilityNegotiationResult {
  const warnings: string[] = [];
  const result: Capabilities = { ...supported };
  if (!offered) return { capabilities: result, warnings };
  const tileSizes = Array.isArray(offered.tile_sizes)
    ? offered.tile_sizes.filter((n) => supported.tile_sizes.includes(n))
    : supported.tile_sizes;
  if (tileSizes.length === 0) {
    warnings.push("tile_sizes not supported; using server defaults");
    result.tile_sizes = [...supported.tile_sizes];
  } else {
    result.tile_sizes = tileSizes;
  }
  const compression = Array.isArray(offered.compression)
    ? offered.compression.filter((c) => supported.compression.includes(c))
    : supported.compression;
  if (compression.length === 0) {
    warnings.push("compression not supported; using server defaults");
    result.compression = [...supported.compression];
  } else {
    result.compression = compression;
  }
  if (offered.command_extensions === false) result.command_extensions = false;
  if (offered.a11y === false) result.a11y = false;
  if (offered.max_frame_bytes && Number.isFinite(offered.max_frame_bytes)) {
    result.max_frame_bytes = Math.min(supported.max_frame_bytes, Math.max(4096, Math.trunc(offered.max_frame_bytes)));
  }
  if (typeof supported.page_format === "number") {
    if (offered.page_format === undefined) {
      result.page_format = supported.page_format;
    } else if (typeof offered.page_format === "number" && Number.isFinite(offered.page_format) && offered.page_format >= 1) {
      result.page_format = Math.min(supported.page_format, Math.trunc(offered.page_format));
    } else {
      warnings.push("page_format not supported; using server defaults");
      result.page_format = supported.page_format;
    }
  }
  if (typeof supported.find_replace === "number") {
    if (offered.find_replace === undefined) {
      result.find_replace = supported.find_replace;
    } else if (typeof offered.find_replace === "number" && Number.isFinite(offered.find_replace) && offered.find_replace >= 1) {
      result.find_replace = Math.min(supported.find_replace, Math.trunc(offered.find_replace));
    } else {
      warnings.push("find_replace not supported; using server defaults");
      result.find_replace = supported.find_replace;
    }
  }
  return { capabilities: result, warnings };
}

export const FRAME_MAGIC = 0x304f4654; // "TFO0" little-endian
export const FRAME_VERSION = 0;
export const FRAME_HEADER_BYTES = 20;
export const FRAME_TYPE_TILE_PNG = 1;

export interface DecodedFrame {
  type: number;
  flags: number;
  seq: number;
  payload: Uint8Array;
}

export function encodeFrame(type: number, payload: Uint8Array, opts: { flags?: number; seq?: number } = {}): Uint8Array {
  const out = new Uint8Array(FRAME_HEADER_BYTES + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, FRAME_MAGIC, true);
  view.setUint8(4, FRAME_VERSION);
  view.setUint8(5, type);
  view.setUint16(6, opts.flags ?? 0, true);
  view.setBigUint64(8, BigInt(opts.seq ?? 0), true);
  view.setUint32(16, payload.length, true);
  out.set(payload, FRAME_HEADER_BYTES);
  return out;
}

export function decodeFrame(bytes: Uint8Array, maxFrameBytes = SERVER_CAPABILITIES.max_frame_bytes): DecodedFrame {
  if (bytes.byteLength < FRAME_HEADER_BYTES) throw new Error("E_FRAME_TOO_SHORT");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== FRAME_MAGIC) throw new Error("E_FRAME_MAGIC");
  const version = view.getUint8(4);
  if (version !== FRAME_VERSION) throw new Error("E_FRAME_VERSION");
  const type = view.getUint8(5);
  const flags = view.getUint16(6, true);
  const seq = Number(view.getBigUint64(8, true));
  const len = view.getUint32(16, true);
  if (len > maxFrameBytes || FRAME_HEADER_BYTES + len > bytes.byteLength) throw new Error("E_FRAME_LENGTH");
  return { type, flags, seq, payload: bytes.subarray(FRAME_HEADER_BYTES, FRAME_HEADER_BYTES + len) };
}

/** Minimal deterministic PNG (solid background + rev stripe) used for v0 tile payloads. */
export function makeTilePng(rev: number, width = 64, height = 64): Uint8Array {
  // 1x1 palette-style truecolor image is scaled by UI; keeps frames tiny and deterministic.
  const w = Math.max(1, Math.min(width, 512));
  const h = Math.max(1, Math.min(height, 512));
  const raw: number[] = [];
  const r = 240 - (rev % 7) * 8;
  const g = 244;
  const b = 248;
  for (let y = 0; y < h; y++) {
    raw.push(0);
    for (let x = 0; x < w; x++) {
      const stripe = x < 4 || y < 4 || x >= w - 4 || y >= h - 4;
      raw.push(stripe ? 70 : r, stripe ? 90 : g, stripe ? 120 : b);
    }
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Uint8Array): number => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const concat = (...arrs: Uint8Array[]): Uint8Array => {
    const total = arrs.reduce((a, b) => a + b.length, 0);
    const out = new Uint8Array(total);
    let at = 0;
    for (const a of arrs) {
      out.set(a, at);
      at += a.length;
    }
    return out;
  };
  const u32 = (n: number): Uint8Array => {
    const a = new Uint8Array(4);
    new DataView(a.buffer).setUint32(0, n, false);
    return a;
  };
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const t = new TextEncoder().encode(type);
    const body = concat(t, data);
    return concat(u32(data.length), body, u32(crc32(body)));
  };
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, w, false);
  hv.setUint32(4, h, false);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const zlibPayload = concat(new Uint8Array([0x78, 0x01]), new Uint8Array(deflateStored(raw)), new Uint8Array([0, 0, 0, 0]));
  return concat(
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlibPayload),
    chunk("IEND", new Uint8Array())
  );
}

function deflateStored(data: number[]): number[] {
  const out: number[] = [];
  const max = 65535;
  for (let i = 0; i < data.length; i += max) {
    const part = data.slice(i, i + max);
    const last = i + max >= data.length ? 1 : 0;
    out.push(last, part.length & 0xff, (part.length >> 8) & 0xff, ~part.length & 0xff, (~part.length >> 8) & 0xff);
    out.push(...part);
  }
  // Adler-32
  let a = 1;
  let b = 0;
  for (const byte of data) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  const adler = ((b << 16) | a) >>> 0;
  out.push((adler >>> 24) & 0xff, (adler >>> 16) & 0xff, (adler >>> 8) & 0xff, adler & 0xff);
  return out;
}
