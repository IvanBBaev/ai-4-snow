// What `history show` and `history list` print of the journal, masked when it is printed (FIX-119), and the same
// reading of a line's free text for the journal on disk (maskStored, FIX-272). Pure: no I/O; printing leaves the
// journal on disk as it is.
//
// A line is masked when it is written (src/history.ts maskLine, B-276), by the rules of that day. A line
// older than that masking, one an older masking wrote, what readers show of an oversized line, and a line
// somebody edited can hold a secret the current rules find. So every string of an entry goes through the
// current masking on its way out, as a page of the knowledge does. A line the CLI writes now prints as it
// is stored. A value whose name an older masking took along has no name left in the file, and can show.

import { isSecretName, MARKER, maskContacts, maskLogLine, maskPersonText, maskScript, SCRIPT_NOTE } from "./mask/index.js";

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
function shownScript(line: Record<string, unknown>, script: string, persons: boolean): string {
  const judged = line.scriptMasked === true && typeof line.maskVersion === "number" && line.maskVersion >= OUTLINED_SINCE;
  const secrets = maskScript(script, judged).value;
  return persons ? maskContacts(secrets) : secrets;
}

/** A fingerprint as the journal writes it (src/keys.ts keyedFingerprint), or as a layout before the key id wrote it (a bare run), in the members that hold one: eight digits and a long run read as a vendor's token. */
const FINGERPRINT = /^([0-9a-f]{8}:)?[0-9a-f]{64}$/;
const FINGERPRINTS = new Set(["scriptHmac", "inputHmac", "hmac"]);

/**
 * The members the CLI writes in a fixed form, never as free text: an id, a time, a version, a name the CLI
 * or the instance gives, a code, a rule's name, a fingerprint. They keep the log-line reading; every other string
 * of a line is a person's free text, read as FIX-157 reads a reason (FIX-212), wherever it stands.
 */
const FIXED_FORM = new Set([
  "v",
  "kind",
  "id",
  "at",
  "command",
  "instance",
  "host",
  "user",
  "cliVersion",
  "dataClass",
  "role",
  "authId",
  "nonceTag",
  "historyId",
  "rollbackContext",
  "reversible",
  "rollbackUntil",
  "rollbackUntilSource",
  "historyExpires",
  "historyExpiresSource",
  "t0",
  "t1",
  "instanceId",
  "decision",
  "engine",
  "action",
  "rule",
  "store",
  "from",
  "to",
  "why",
  "ran",
  "cancel",
  "version",
  "name",
  "step",
  "generated",
  "story",
]);

/** True for a value a secret-named member hides: null, booleans and empty values say nothing. */
function holdsValue(value: unknown): boolean {
  if (value === null || value === undefined || typeof value === "boolean" || value === "") return false;
  return typeof value !== "object" || Object.keys(value).length > 0;
}

/**
 * One string member of a line, as `history show` prints it (FIX-212): a `script` as code, a fingerprint as
 * written, a member the CLI writes in a fixed form as a log line, and every other member as a person's free text
 * (FIX-157). Only the script's reading looks at `line` and `persons` (shownScript, B-292). Pure and linear; it masks
 * to itself (its output, read again as the line would be after the script is masked, is unchanged), which
 * src/history.ts's scrub relies on.
 */
export function shownText(name: string, value: string, line: Record<string, unknown>, persons = true): string {
  if (name === "script") return shownScript(line, value, persons);
  if (FINGERPRINTS.has(name) && FINGERPRINT.test(value)) return value;
  if (FIXED_FORM.has(name)) return maskLogLine(value).value;
  return maskPersonText(value).value;
}

/**
 * A copy of an entry (or a list of them) with its secrets masked by the current rules: every string by its
 * member (shownText: a `script` as code, a fixed-form member as a log line, any other as a person's free text),
 * each member's name as a log line, and the whole value of a member whose name names a secret. A fingerprint the
 * journal wrote stays, as do the order of the members and, under any other name, numbers, booleans and null.
 * `persons`, the default: the class in force masks what identifies a person, so a script shows no e-mail address,
 * whatever class its line was written under (B-292); a script that shows otherwise than it was kept has its note.
 */
export function maskShown(value: unknown, persons = true, depth = 0, name = "", line: Record<string, unknown> = {}): unknown {
  if (typeof value === "string") return name === "" ? maskLogLine(value).value : shownText(name, value, line, persons);
  if (value === null || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return MARKER;
  // A string in a list is read by the member the list stands in.
  if (Array.isArray(value)) return value.map((item) => maskShown(item, persons, depth + 1, name, line));
  const record = value as Record<string, unknown>;
  // fromEntries defines own properties, so a "__proto__" member stays a plain one.
  return Object.fromEntries(
    Object.entries(record).flatMap(([key, item]): Array<[string, unknown]> => {
      if (key === "script" && typeof item === "string") {
        const shown = shownScript(record, item, persons);
        return [[key, shown], ...(shown !== item && record.scriptNote === undefined ? ([["scriptNote", SCRIPT_NOTE]] as Array<[string, unknown]>) : [])];
      }
      return [[maskLogLine(key).value, isSecretName(key) && holdsValue(item) ? MARKER : maskShown(item, persons, depth + 1, key, record)]];
    }),
  );
}

/**
 * FIX-272: an entry's free text as `history show` prints it, for the journal on disk (src/history.ts's write and
 * sweep), so the file holds what the view prints: every string at any depth by its member (shownText), and the whole
 * value of a member whose name names a secret, as maskShown reads them. A string under a name the CLI writes in a fixed
 * form (FIXED_FORM, at any depth) and a fingerprint keep their text, as do the members' names and order: readers read
 * them back, no CLI writes free text there, and the current masking leaves every value the CLI writes there as it is.
 * A value more than MAX_DEPTH levels deep becomes the marker when it holds any text. The top-level members `skip` names are the caller's (the script).
 * The same object when nothing changes, so a line without such text stays byte for byte.
 */
export function maskStored(line: Record<string, unknown>, skip: readonly string[] = []): Record<string, unknown> {
  return storedRecord(line, 0, new Set(skip));
}

/** True when `value` holds a string or a member's name anywhere; read without recursion, as it can be nested deep. */
function holdsText(value: unknown): boolean {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const item = stack.pop();
    if (typeof item === "string") return true;
    if (item === null || typeof item !== "object") continue;
    if (!Array.isArray(item)) {
      if (Object.keys(item).length > 0) return true;
      continue;
    }
    for (const child of item) stack.push(child);
  }
  return false;
}

function storedRecord(record: Record<string, unknown>, depth: number, skip?: ReadonlySet<string>): Record<string, unknown> {
  let next: Record<string, unknown> | undefined;
  for (const [key, item] of Object.entries(record)) {
    if (skip?.has(key)) continue;
    const stored = isSecretName(key) && !FIXED_FORM.has(key) && holdsValue(item) ? MARKER : storedValue(item, key, record, depth + 1);
    if (stored === item) continue;
    next ??= { ...record };
    // An own data property, so a "__proto__" member stays a plain one.
    Object.defineProperty(next, key, { value: stored, enumerable: true, writable: true, configurable: true });
  }
  return next ?? record;
}

function storedValue(value: unknown, name: string, record: Record<string, unknown>, depth: number): unknown {
  if (typeof value === "string") {
    if (FIXED_FORM.has(name) || (FINGERPRINTS.has(name) && FINGERPRINT.test(value))) return value;
    return shownText(name, value, record);
  }
  if (value === null || typeof value !== "object") return value;
  // Deeper than MAX_DEPTH, which the view prints masked whole: so is it stored, when it holds any text to mask.
  if (depth >= MAX_DEPTH) return holdsText(value) ? MARKER : value;
  // A string in a list is read by the member the list stands in.
  if (Array.isArray(value)) {
    const items = value.map((item) => storedValue(item, name, record, depth + 1));
    return items.some((item, index) => item !== value[index]) ? items : value;
  }
  return storedRecord(value as Record<string, unknown>, depth);
}
