// canon.v1: the canonical JSON that every signed or hashed story object goes through (B-902; OD-53 I4-U9,
// OD-41 D1), and H(type, x), the domain-separated hash over it. A leaf: it imports nothing of the CLI,
// the story or the knowledge.
//
// canon.v1 is RFC 8785 (JCS) restricted to what the story needs:
//   - no whitespace; object keys sorted by UTF-16 code unit; strings as JSON.stringify writes them;
//   - numbers only as integers within ±(2^53 − 1); anything else (a fraction, an exponent, -0, 2^53,
//     NaN, Infinity) is refused: a decimal travels as a canonical string (B-909);
//   - only null, booleans, strings, numbers, arrays and plain objects; `undefined`, bigint, functions,
//     symbols, Date, Map, Buffer and cycles are refused (nothing is dropped silently).
//
// H(type, x) = SHA-256, as 64 lower-case hex characters, of the UTF-8 bytes of
//   "ai4snow/" + name + "/v1" + "\n" + canon(x)
// where `type` is the bare name ("card", "frame", "insert-id", "journal-line") or the full domain
// ("ai4snow/insert-id/v1"; the same domain). A signature (B-913) signs the same bytes (`signedText`),
// so one object never verifies as another type. Several inputs travel as an array: the insert id is
// H("insert-id", [storyUid, table, ref]).
//
// Known-answer vectors: test/canon.test.js.

import { createHash } from "node:crypto";
import { InputError } from "./errors.js";

/** The largest integer canon.v1 writes. */
export const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const MAX_DEPTH = 64;
const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const FULL = /^ai4snow\/([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\/v1$/;

export type Canonical = null | boolean | number | string | readonly Canonical[] | { readonly [key: string]: Canonical };

const quote = "Quote a decimal or a larger integer as a canonical string.";

function write(value: unknown, depth: number, path: string): string {
  if (depth > MAX_DEPTH) throw new InputError(`canon: nesting deeper than ${MAX_DEPTH} at ${path}`);
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return JSON.stringify(value);
    case "number":
      if (!Number.isSafeInteger(value) || Object.is(value, -0))
        throw new InputError(`canon: ${Object.is(value, -0) ? "-0" : String(value)} at ${path} is not an integer within ±(2^53 − 1)`, quote);
      return String(value);
    case "object":
      break;
    default:
      throw new InputError(`canon: a ${typeof value} at ${path} cannot be written`);
  }
  if (Array.isArray(value)) return `[${value.map((item, i) => write(item, depth + 1, `${path}[${i}]`)).join(",")}]`;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new InputError(`canon: a non-plain object at ${path} cannot be written`);
  const record = value as Record<string, unknown>;
  const parts = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${write(record[key], depth + 1, `${path}.${key}`)}`);
  return `{${parts.join(",")}}`;
}

/** The canonical JSON text of `value`; throws `InputError` for anything canon.v1 refuses. */
export function canon(value: unknown): string {
  return write(value, 0, "$");
}

/** The domain of a type: `ai4snow/<name>/v1`; a bare name and the full domain give the same one. */
export function domain(type: string): string {
  const name = NAME.test(type) ? type : FULL.exec(type)?.[1];
  if (!name) throw new InputError(`canon: "${type}" is not a type name (lower-case words joined by "-") or an ai4snow/<name>/v1 domain`);
  return `ai4snow/${name}/v1`;
}

/** The text that H hashes and a signature signs: the domain, a newline, canon(x). */
export function signedText(type: string, x: unknown): string {
  return `${domain(type)}\n${canon(x)}`;
}

/** H(type, x): the domain-separated SHA-256 of canon(x), 64 lower-case hex characters. */
export function H(type: string, x: unknown): string {
  return createHash("sha256").update(signedText(type, x), "utf8").digest("hex");
}
