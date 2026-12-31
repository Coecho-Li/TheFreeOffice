/**
 * Wasm-in-worker execution adapter: no WASI imports, worker thread isolation,
 * memory limit and timeout. Actual Wasmtime/WasmEdge embedding is an adapter
 * decision; Node WebAssembly is used for the portable worker MVP.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Worker } from "node:worker_threads";
import { LIMITS } from "./broker.ts";

export interface WasmRunOptions {
  timeoutMs?: number;
  memoryMiB?: number;
}

/** Execute a WASI-free wasm module in an isolated worker and call its exported `run` (scalar i32 result). */
export async function runWasmInWorker(wasmBytes: Uint8Array, opts: WasmRunOptions = {}): Promise<number> {
  const timeoutMs = Math.min(opts.timeoutMs ?? LIMITS.commandCpuMs, LIMITS.importExportTimeoutMs);
  const memoryMiB = Math.min(opts.memoryMiB ?? LIMITS.memoryMiB, LIMITS.memoryMiB);
  const workerCode = `
    const { parentPort, workerData } = require('node:worker_threads');
    (async () => {
      try {
        const bytes = Buffer.from(workerData.wasm, 'base64');
        const { instance } = await WebAssembly.instantiate(bytes, {});
        const run = instance.exports.run;
        if (typeof run !== 'function') throw new Error('missing exported run');
        const result = run();
        parentPort.postMessage({ ok: true, result: typeof result === 'bigint' ? Number(result) : result });
      } catch (e) {
        parentPort.postMessage({ ok: false, error: e.message });
      }
    })();
  `;
  return await new Promise<number>((resolve, reject) => {
    const worker = new Worker(workerCode, {
      eval: true,
      workerData: { wasm: Buffer.from(wasmBytes).toString("base64") },
      resourceLimits: { maxOldGenerationSizeMb: memoryMiB }
    });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error("E_EXT_TIMEOUT"));
    }, timeoutMs);
    worker.once("message", (msg: { ok: boolean; result?: number; error?: string }) => {
      clearTimeout(timer);
      worker.terminate();
      if (msg.ok) resolve(Number(msg.result ?? 0));
      else reject(new Error(msg.error ?? "wasm error"));
    });
    worker.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}
