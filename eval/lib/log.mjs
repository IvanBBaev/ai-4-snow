// The invocation log (calls.jsonl): one JSON event per line. Format: eval/README.md ("The log").
import { appendFileSync, existsSync, readFileSync } from "node:fs";

/** Appends one event as a single write, so concurrent writers do not interleave lines. */
export function appendEvent(file, event) {
  appendFileSync(file, `${JSON.stringify(event)}\n`);
}

/** Whether an event of `type` may be missing in `events`: the harness had a line that its driver could not read (`unread`). */
export function mayMiss(events, type) {
  return events.some((event) => event?.type === "unread" && (event.lost === undefined || event.lost.includes(type)));
}

/** The event types of the log (eval/README.md, "The log"); nothing writes `prompt` yet (B-437). */
export const EVENT_TYPES = Object.freeze([
  "call",
  "request",
  "write",
  "session",
  "harness",
  "user",
  "agent",
  "tool",
  "denied",
  "prompt",
  "usage",
  "turn",
  "unread",
  "agent-error",
  "kept",
]);

/**
 * The types in `events` that the log does not know, each once, in the order they first come; `null` for an event without
 * a type. No check can tell what such an event stood for (FIX-218).
 */
export function unknownTypes(events) {
  return [...new Set(events.map((event) => (typeof event?.type === "string" ? event.type : null)).filter((type) => !EVENT_TYPES.includes(type)))];
}

/** An event of an unknown type as a violation names it. */
export const unknownEvent = (type) => (type === null ? "an event without a type" : `an event of the unknown type ${JSON.stringify(type)}`);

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
