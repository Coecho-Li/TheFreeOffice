/**
 * Length-prefixed JSON frames over Unix domain socket for private Host<->local LOK IPC.
 * Public Web UI never speaks this protocol; it goes through the Host View API gateway.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
export function encodeJsonFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length, 0);
  return Buffer.concat([header, body]);
}

export class JsonFrameParser {
  private buffer: Buffer = Buffer.alloc(0);
  private maxBytes: number;
  constructor(maxBytes = 16 * 1024 * 1024) {
    this.maxBytes = maxBytes;
  }
  push(chunk: Buffer): unknown[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const out: unknown[] = [];
    while (this.buffer.length >= 4) {
      const len = this.buffer.readUInt32BE(0);
      if (len > this.maxBytes) throw new Error("E_FRAME_TOO_LARGE");
      if (this.buffer.length < 4 + len) break;
      const body = this.buffer.subarray(4, 4 + len).toString("utf8");
      this.buffer = this.buffer.subarray(4 + len);
      out.push(JSON.parse(body));
    }
    return out;
  }
}
