/**
 * Server entry point.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig();
const app = createApp(config);
app
  .listen()
  .then(({ url }) => {
    console.log(`TheFreeOffice server listening on ${url}`);
    console.log(`  data dir: ${config.dataDir}`);
    console.log(`  UI dir: ${config.uiDir ?? "(not built / static disabled)"}`);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

const shutdown = () => {
  app
    .close()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
