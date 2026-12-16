// What `history show` and `history list` print of the journal, masked when it is printed (FIX-119).
// Pure: no I/O, and the journal on disk keeps the line as it is.
//
// A line is masked when it is written (src/history.ts maskLine, B-276), by the rules of that day. A line
// older than that masking, one an older masking wrote, what readers show of an oversized line, and a line
// somebody edited can hold a secret the current rules find. So every string of an entry goes through the
// current masking on its way out, as a page of the knowledge does. A line the CLI writes now prints as it
// is stored. A value whose name an older masking took along has no name left in the file, and can show.

import { isSecretName, MARKER, maskLogLine, maskPersonText, maskScript } from "./mask/index.js";

/** Deeper values are replaced whole (fail closed) rather than walked; nothing that deep is printed (src/output.ts HISTORY_CUTS). */
const MAX_DEPTH = 64;

/** The masking version since which a script that does not parse is cut to its outline when it is written (FIX-118). */
const OUTLINED_SINCE = 8;

/**
 * A line's script, read as code. Its markers can leave code that no longer parses, which says nothing
 * about the script as it was sent, so one written by a masking that judged that itself is not cut to
 * its outline here (src/mask/text.ts maskScript). Every other one is read as a script never masked: an older
 * masking (a line without `maskVersion`) can have left a value in a script that did not parse.
 */
function shownScript(line: Record<string, unknown>, script: string): string {
  const judged = line.scriptMasked === true && typeof line.maskVersion === "number" && line.maskVersion >= OUTLINED_SINCE;
  return maskScript(script, judged).value;
}

/** A fingerprint as the journal writes it (src/keys.ts keyedFingerprint), in the members that hold one: eight digits and a long run read as a vendor's token. */
const FINGERPRINT = /^[0-9a-f]{8}:[0-9a-f]{64}$/;
const FINGERPRINTS = new Set(["scriptHmac", "inputHmac", "hmac"]);

/** The members that hold a person's free text, read as the journal writes them (src/history.ts maskLine, FIX-157), wherever they stand: a line an older version wrote can have them elsewhere. */
const PERSON_TEXT = new Set(["reason", "ticket", "ticketWaiver"]);

/** True for a value a secret-named member hides: null, booleans and empty values say nothing. */
function holdsValue(value: unknown): boolean {
  if (value === null || value === undefined || typeof value === "boolean" || value === "") return false;
  return typeof value !== "object" || Object.keys(value).length > 0;
}

/**
 * A copy of an entry (or a list of them) with its secrets masked by the current rules: a `script` as code, a
 * reason, a ticket and a waiver as a person's free text (FIX-157), every other string and each member's name
 * as a log line, and the whole value of a member whose name names a secret. A fingerprint the journal wrote
 * stays, as do the order of the members and, under any other name, numbers, booleans and null.
 */
export function maskShown(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return maskLogLine(value).value;
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return MARKER;
  if (Array.isArray(value)) return value.map((item) => maskShown(item, depth + 1));
  const record = value as Record<string, unknown>;
  // fromEntries defines own properties, so a "__proto__" member stays a plain one.
  return Object.fromEntries(
    Object.entries(record).map(([name, item]) => {
      if (name === "script" && typeof item === "string") return [name, shownScript(record, item)];
      if (FINGERPRINTS.has(name) && typeof item === "string" && FINGERPRINT.test(item)) return [name, item];
      if (PERSON_TEXT.has(name) && typeof item === "string") return [name, maskPersonText(item).value];
      return [maskLogLine(name).value, isSecretName(name) && holdsValue(item) ? MARKER : maskShown(item, depth + 1)];
    }),
  );
}
