/**
 * Local engine process entry.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { LocalEngine } from "./engine.ts";

const socketPath = process.env.TFO_ENGINE_SOCKET ?? "/tmp/tfo-local-engine.sock";
const engine = new LocalEngine(socketPath);
engine
  .listen()
  .then(() => {
    process.send?.({ ready: true, socketPath });
    if (!process.send) console.log(`local-engine ready on ${socketPath}`);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

const shutdown = () => {
  engine.close().finally(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
