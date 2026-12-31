/**
 * Local Host gateway -> local engine IPC client.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { connect, type Socket } from "node:net";
import { JsonFrameParser, encodeJsonFrame } from "../../local-engine/src/protocol.ts";

export class EngineClient {
  private socket?: Socket;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  private nextId = 1;

  async connect(socketPath: string): Promise<void> {
    const socket = await new Promise<Socket>((resolve, reject) => {
      const s = connect(socketPath);
      s.once("connect", () => resolve(s));
      s.once("error", reject);
    });
    this.socket = socket;
    const parser = new JsonFrameParser();
    socket.on("data", (chunk) => {
      try {
        for (const raw of parser.push(chunk)) {
          const msg = raw as { id?: number; ok?: boolean; result?: unknown; error?: { code?: string; message?: string } };
          if (typeof msg.id !== "number") continue;
          const p = this.pending.get(msg.id);
          if (!p) continue;
          this.pending.delete(msg.id);
          if (msg.ok) p.resolve(msg.result);
          else p.reject(Object.assign(new Error(msg.error?.message ?? "Engine error"), { code: msg.error?.code ?? "E_ENGINE" }));
        }
      } catch {
        // protocol error; close
      }
    });
    socket.on("close", () => {
      for (const [, p] of this.pending) p.reject(new Error("Local engine connection closed"));
      this.pending.clear();
    });
  }

  request<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.socket) return Promise.reject(new Error("Local engine not connected"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.socket!.write(encodeJsonFrame({ id, method, params }));
    });
  }

  close(): void {
    this.socket?.end();
    this.socket?.destroy();
  }
}
