/**
 * Clean-room ZIP archive writer/reader for OOXML and ODF packages.
 * Writes standard uncompressed (STORE) ZIP files and reads both STORE and
 * DEFLATE entries using the platform DecompressionStream API.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TfoError } from "./types.ts";

export interface ZipEntryInput {
  name: string;
  data: Uint8Array | string;
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear());
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | (Math.floor(date.getSeconds() / 2) & 0x1f);
  const day = ((year - 1980) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
  return { time, date: day };
}

/** Create a ZIP archive with UTF-8 entry names. Entries are stored (method 0). */
export function createZip(entries: ZipEntryInput[], now = new Date()): Uint8Array {
  const { time, date } = dosDateTime(now);
  const prepared = entries.map((entry) => {
    const nameBytes = encoder.encode(entry.name);
    const data = typeof entry.data === "string" ? encoder.encode(entry.data) : entry.data;
    return { nameBytes, data, crc: crc32(data), offset: 0 };
  });
  let localSize = 0;
  for (const p of prepared) localSize += 30 + p.nameBytes.length + p.data.length;
  let centralSize = 0;
  for (const p of prepared) centralSize += 46 + p.nameBytes.length;
  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);
  let pos = 0;

  for (const p of prepared) {
    p.offset = pos;
    view.setUint32(pos, 0x04034b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 0x0800, true); // UTF-8 names
    view.setUint16(pos + 8, 0, true); // STORE
    view.setUint16(pos + 10, time, true);
    view.setUint16(pos + 12, date, true);
    view.setUint32(pos + 14, p.crc, true);
    view.setUint32(pos + 18, p.data.length, true);
    view.setUint32(pos + 22, p.data.length, true);
    view.setUint16(pos + 26, p.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true);
    pos += 30;
    out.set(p.nameBytes, pos);
    pos += p.nameBytes.length;
    out.set(p.data, pos);
    pos += p.data.length;
  }

  const centralOffset = pos;
  for (const p of prepared) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 4, 20, true);
    view.setUint16(pos + 6, 20, true);
    view.setUint16(pos + 8, 0x0800, true);
    view.setUint16(pos + 10, 0, true);
    view.setUint16(pos + 12, time, true);
    view.setUint16(pos + 14, date, true);
    view.setUint32(pos + 16, p.crc, true);
    view.setUint32(pos + 20, p.data.length, true);
    view.setUint32(pos + 24, p.data.length, true);
    view.setUint16(pos + 28, p.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true);
    view.setUint16(pos + 32, 0, true);
    view.setUint16(pos + 34, 0, true);
    view.setUint16(pos + 36, 0, true);
    view.setUint32(pos + 38, 0, true);
    view.setUint32(pos + 42, p.offset, true);
    pos += 46;
    out.set(p.nameBytes, pos);
    pos += p.nameBytes.length;
  }

  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, pos - centralOffset, true);
  view.setUint32(pos + 16, centralOffset, true);
  view.setUint16(pos + 20, 0, true);
  return out;
}

const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 192 * 1024 * 1024;
const MAX_ENTRIES = 4096;

type DecompressCtor = new (format: string) => TransformStream<Uint8Array, Uint8Array>;

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const ctor = (globalThis as unknown as { DecompressionStream?: DecompressCtor }).DecompressionStream;
  if (!ctor) throw new TfoError("E_UNSUPPORTED_COMPRESSION", "DEFLATE decompression is not available in this runtime");
  const input = new Uint8Array(compressed.byteLength);
  input.set(compressed);
  const stream = new Blob([input]).stream().pipeThrough(new ctor("deflate-raw"));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

/** Parse a ZIP archive (STORE and DEFLATE entries). Size limits guard against zip bombs. */
export async function readZip(input: Uint8Array | ArrayBuffer): Promise<Map<string, ZipEntry>> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 22) throw new TfoError("E_INVALID_ARCHIVE", "File is not a valid ZIP archive");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minPos = Math.max(0, bytes.length - 65557);
  let eocd = -1;
  for (let pos = bytes.length - 22; pos >= minPos; pos--) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      eocd = pos;
      break;
    }
  }
  if (eocd < 0) throw new TfoError("E_INVALID_ARCHIVE", "ZIP end-of-central-directory record not found");
  const entryCount = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (entryCount > MAX_ENTRIES) throw new TfoError("E_IMPORT_TOO_LARGE", "Archive contains too many entries");
  if (centralOffset + centralSize > bytes.length) throw new TfoError("E_INVALID_ARCHIVE", "Invalid ZIP central directory");

  const entries = new Map<string, ZipEntry>();
  let total = 0;
  let pos = centralOffset;
  for (let index = 0; index < entryCount; index++) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) {
      throw new TfoError("E_INVALID_ARCHIVE", "Invalid ZIP central directory entry");
    }
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const crc = view.getUint32(pos + 16, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if (flags & 0x0001) throw new TfoError("E_INVALID_ARCHIVE", "Encrypted ZIP entries are not supported");
    if (uncompSize > MAX_ENTRY_BYTES) throw new TfoError("E_IMPORT_TOO_LARGE", `Archive entry too large: ${name}`);
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new TfoError("E_INVALID_ARCHIVE", `Invalid local header for ${name}`);
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > bytes.length) throw new TfoError("E_INVALID_ARCHIVE", `Truncated entry ${name}`);
    const compressed = bytes.subarray(dataStart, dataEnd);
    let data: Uint8Array<ArrayBuffer>;
    if (method === 0) {
      data = new Uint8Array(compressed.byteLength);
      data.set(compressed);
    } else if (method === 8) {
      data = await inflateRaw(compressed);
    } else {
      throw new TfoError("E_UNSUPPORTED_COMPRESSION", `Unsupported ZIP compression method ${method} for ${name}`);
    }
    if (data.length > MAX_ENTRY_BYTES) throw new TfoError("E_IMPORT_TOO_LARGE", `Archive entry too large: ${name}`);
    if (uncompSize !== data.length) throw new TfoError("E_INVALID_ARCHIVE", `Entry size mismatch for ${name}`);
    if (crc32(data) !== crc) throw new TfoError("E_INVALID_ARCHIVE", `CRC mismatch for ${name}`);
    total += data.length;
    if (total > MAX_TOTAL_BYTES) throw new TfoError("E_IMPORT_TOO_LARGE", "Archive expands beyond size limit");
    entries.set(name, { name, data });
  }
  return entries;
}

export function zipText(entries: Map<string, ZipEntry>, name: string): string | undefined {
  const entry = entries.get(name);
  return entry ? decoder.decode(entry.data) : undefined;
}

export function zipBytes(entries: Map<string, ZipEntry>, name: string): Uint8Array | undefined {
  return entries.get(name)?.data;
}

/** Normalize a package path (POSIX style, resolves `.` and `..` segments). */
export function normalizeArchivePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

export function resolveRelationshipTarget(sourcePart: string, target: string): string {
  if (target.startsWith("/")) return normalizeArchivePath(target.slice(1));
  const base = sourcePart.split("/").slice(0, -1);
  return normalizeArchivePath([...base, target].join("/"));
}
