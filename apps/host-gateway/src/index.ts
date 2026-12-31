/**
 * Host gateway entry.
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createHostGateway } from "./app.ts";

const root = resolve(process.cwd());
const localRoot = process.env.TFO_LOCAL_ROOT ?? join(homedir(), ".local", "share", "thefreeoffice");
const gateway = createHostGateway({
  host: "127.0.0.1",
  port: Number(process.env.HOST_PORT ?? 0),
  uiDir: process.env.TFO_UI_DIR ?? join(root, "apps/ui-desktop/dist"),
  mobileUiDir: process.env.TFO_MOBILE_UI_DIR ?? join(root, "apps/ui-mobile/dist"),
  localRoot,
  engineSocket: process.env.TFO_ENGINE_SOCKET
});

gateway
  .listen()
  .then(({ bootstrapUrl, url }) => {
    console.log(`TheFreeOffice Host gateway listening on ${url}`);
    console.log(`  local files: ${localRoot}`);
    console.log(`  open UI once with one-time bootstrap URL:`);
    console.log(`  ${bootstrapUrl}`);
    console.log(`  mobile UI: ${url}/m/`);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

const shutdown = () => {
  gateway
    .close()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
