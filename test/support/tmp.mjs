// Temporary folders that are removed when the test file finishes.
import { after } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const created = [];
const closers = [];

export function tempDir(prefix = "ai4snow-") {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  created.push(dir);
  return dir;
}

/** Runs `close` before the folders are removed: an open file (index.db of a Schema) cannot be removed on Windows. */
export function closeBeforeCleanup(close) {
  closers.push(close);
}

after(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
