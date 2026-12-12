// The invocation log (calls.jsonl): one JSON event per line. Format: eval/README.md ("The log").
import { appendFileSync, existsSync, readFileSync } from "node:fs";

/** Appends one event as a single write, so concurrent writers do not interleave lines. */
export function appendEvent(file, event) {
  appendFileSync(file, `${JSON.stringify(event)}\n`);
}

/** Every event of a log, in file order. A missing log has none. */
export function readLog(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .map((line, i) => [line.trim(), i + 1])
    .filter(([line]) => line)
    .map(([line, n]) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new Error(`${file}:${n}: not a JSON event`);
      }
    });
}
