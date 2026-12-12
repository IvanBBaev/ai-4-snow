// The package version, read from package.json on first use (never at import time).

import { createRequire } from "node:module";

let cached: string | undefined;

export function packageVersion(): string {
  cached ??= (createRequire(import.meta.url)("../package.json") as { version: string }).version;
  return cached;
}
