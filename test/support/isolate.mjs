// Preloaded through no-network.mjs by `npm test` and `npm run check` (B-256): a test never sees
// the developer's own ai-4-snow folders or XDG settings, and never writes into the real home.
// Every AI4SNOW_* and XDG_* variable, LOCALAPPDATA and APPDATA are removed, and HOME (USERPROFILE
// on Windows) points at a temporary folder that is removed on exit. Tests that need a folder pass
// their own AI4SNOW_HOME (test/support/cli.mjs testEnv). Two variables stay (B-504):
// AI4SNOW_DENYLIST, the path of the identifier gate's hashed list outside the repository, and
// AI4SNOW_DENYLIST_REQUIRED; test/identifier-gate.test.js and the fixture guard read them, the CLI
// never does.
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const CLEARED = /^(AI4SNOW_|XDG_)/;
const KEPT = new Set(["AI4SNOW_DENYLIST", "AI4SNOW_DENYLIST_REQUIRED"]);
for (const name of Object.keys(process.env)) {
  if ((CLEARED.test(name) && !KEPT.has(name)) || name === "LOCALAPPDATA" || name === "APPDATA") delete process.env[name];
}
const home = mkdtempSync(path.join(os.tmpdir(), "ai4snow-test-home-"));
process.env.HOME = home;
if (process.platform === "win32") process.env.USERPROFILE = home;
process.on("exit", () => rmSync(home, { recursive: true, force: true }));

/** Read by test/env-isolation.test.js: the preload ran in this process. */
globalThis[Symbol.for("ai-4-snow.test-isolation")] = { home };
