/**
 * Clean-room RFC 6238 TOTP (SHA1, 6 digits, 30s), RFC 4648 base32 and
 * AES-256-GCM secret encryption using Node built-in crypto only.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(data: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of data) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31] ?? "";
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31] ?? "";
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error("Invalid base32 secret");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(bytes = 20): string {
  return base32Encode(randomBytes(bytes));
}

export function hotp(secretBase32: string, counter: number, digits = 6): string {
  const key = base32Decode(secretBase32);
  const buf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  buf.writeUInt32BE(high >>> 0, 0);
  buf.writeUInt32BE(low, 4);
  const mac = createHmac("sha1", key).update(buf).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  const mod = 10 ** digits;
  return String(binary % mod).padStart(digits, "0");
}

export function totpAt(secretBase32: string, timestamp = Date.now(), periodSeconds = 30): string {
  const counter = Math.floor(timestamp / 1000 / periodSeconds);
  return hotp(secretBase32, counter, 6);
}

/** Verify a 6-digit code with +/- 1 step tolerance. */
export function verifyTotp(secretBase32: string, code: string, timestamp = Date.now(), window = 1, periodSeconds = 30): boolean {
  const normalized = code.trim();
  if (!/^\d{6}$/.test(normalized)) return false;
  const counter = Math.floor(timestamp / 1000 / periodSeconds);
  let ok = false;
  for (let offset = -window; offset <= window; offset++) {
    const candidate = hotp(secretBase32, counter + offset, 6);
    const a = Buffer.from(candidate);
    const b = Buffer.from(normalized);
    if (a.length === b.length && timingSafeEqual(a, b)) ok = true;
  }
  return ok;
}

export function buildOtpauthUrl(secretBase32: string, accountName: string, issuer = "TheFreeOffice"): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}`;
  const params = new URLSearchParams({
    secret: secretBase32,
    issuer,
    algorithm: "SHA1",
    digits: "6",
    period: "30"
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export function deriveAppKey(secretMaterial: string, context: string): Buffer {
  return createHash("sha256").update(`${context}:${secretMaterial}`).digest();
}

export function encryptSecret(secret: string, secretMaterial: string, context: string): string {
  const key = deriveAppKey(secretMaterial, context);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

export function decryptSecret(payload: string, secretMaterial: string, context: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("Unsupported encrypted secret format");
  const iv = Buffer.from(parts[1]!, "base64url");
  const tag = Buffer.from(parts[2]!, "base64url");
  const data = Buffer.from(parts[3]!, "base64url");
  const key = deriveAppKey(secretMaterial, context);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

export function encryptTotpSecret(secret: string, secretMaterial: string): string {
  return encryptSecret(secret, secretMaterial, "tfo-totp-v1");
}

export function decryptTotpSecret(payload: string, secretMaterial: string): string {
  return decryptSecret(payload, secretMaterial, "tfo-totp-v1");
}
