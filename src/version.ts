// The package version, read from package.json on first use (never at import time).

import { readFileSync } from "node:fs";

let cached: string | undefined;

export function packageVersion(): string {
  // Read as a file, not through createRequire: the modules kb loads import no module loader (B-316).
  cached ??= (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  return cached;
}
