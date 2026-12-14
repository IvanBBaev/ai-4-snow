// META-HIDDEN-CHAR (B-021; OD-42 U3, I3-SEC-07): bidi controls and invisible characters anywhere
// in a script, comments and literals included, make the code a person reads differ from the code
// that runs (Trojan Source, CVE-2021-42574), so the script is refused. The set is untrusted.ts's,
// the one the output escapes. A text scan of the source, plus the U+FEFF that source.ts drops from
// the start (`leadingMark`): the reader already removed the file's own byte-order mark, so one
// still there is sent. It judges a script that does not parse as well; index.ts adds it after the
// fail-closed analysis, so neither a parse error nor an analyzer failure skips it. A certain block
// with `resolve: "fix"`: no --force, comment or flag lowers it, on any profile. Bounded: the first
// MAX_HIDDEN_LINES lines that hold one get a finding each, and one more finding covers the rest.
// Pure: no I/O.

import { codePointLabel, hiddenCharacters } from "../../untrusted.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import type { Source } from "../source.js";

export const HIDDEN_CHAR_RULE = "META-HIDDEN-CHAR";

/** The rule as the policy knows it: tier R, never suppressible, and its findings are certain. */
export const HIDDEN_CHAR_RULES: readonly RuleDef[] = [{ id: HIDDEN_CHAR_RULE, tier: "R", suppressible: false }];

/** The Unicode names of the hidden characters, for the message only; the set is untrusted.ts's. */
const NAMES: ReadonlyMap<number, string> = new Map([
  [0x200b, "ZERO WIDTH SPACE"],
  [0x200c, "ZERO WIDTH NON-JOINER"],
  [0x200d, "ZERO WIDTH JOINER"],
  [0x200e, "LEFT-TO-RIGHT MARK"],
  [0x200f, "RIGHT-TO-LEFT MARK"],
  [0x202a, "LEFT-TO-RIGHT EMBEDDING"],
  [0x202b, "RIGHT-TO-LEFT EMBEDDING"],
  [0x202c, "POP DIRECTIONAL FORMATTING"],
  [0x202d, "LEFT-TO-RIGHT OVERRIDE"],
  [0x202e, "RIGHT-TO-LEFT OVERRIDE"],
  [0x2060, "WORD JOINER"],
  [0x2061, "FUNCTION APPLICATION"],
  [0x2062, "INVISIBLE TIMES"],
  [0x2063, "INVISIBLE SEPARATOR"],
  [0x2064, "INVISIBLE PLUS"],
  [0x2066, "LEFT-TO-RIGHT ISOLATE"],
  [0x2067, "RIGHT-TO-LEFT ISOLATE"],
  [0x2068, "FIRST STRONG ISOLATE"],
  [0x2069, "POP DIRECTIONAL ISOLATE"],
  [0xfeff, "ZERO WIDTH NO-BREAK SPACE"],
]);

/** At most this many distinct characters are named per line; the rest are counted. */
const MAX_NAMED = 10;

/** `U+202E RIGHT-TO-LEFT OVERRIDE`; a Unicode tag (U+E0000–U+E007F) is a `TAG`. */
export function hiddenCharName(codePoint: number): string {
  const name = NAMES.get(codePoint) ?? (codePoint >= 0xe0000 && codePoint <= 0xe007f ? "TAG" : undefined);
  return name ? `${codePointLabel(codePoint)} ${name}` : codePointLabel(codePoint);
}

/** How ES5 writes the character in a string: `\u202E`, or a surrogate pair (`\uDB40\uDC41`) above U+FFFF. */
function es5Escape(codePoint: number): string {
  const text = String.fromCodePoint(codePoint);
  let out = "";
  for (let i = 0; i < text.length; i++) out += `\\u${text.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0")}`;
  return out;
}

/** Lines that get a finding each; one more finding covers the lines past them. */
export const MAX_HIDDEN_LINES = 100;

/** The hidden characters of one line, or of every line past {@link MAX_HIDDEN_LINES}. */
interface Hits {
  /** The first line, and the 1-based column (UTF-16 code units) of its first hidden character. */
  line: number;
  column: number;
  /** The last line and the number of lines. */
  last: number;
  lines: number;
  count: number;
  codePoints: Set<number>;
}

const newHits = (line: number, column: number, codePoint: number): Hits => ({ line, column, last: line, lines: 1, count: 1, codePoints: new Set([codePoint]) });

/** The hidden characters of `source` by line, in order; a U+FEFF that `source` dropped from the start counts at line 1, column 1. */
function* hitsByLine(source: Source): Generator<Hits> {
  let current = source.leadingMark ? newHits(1, 1, 0xfeff) : undefined;
  for (const { offset, codePoint } of hiddenCharacters(source.text)) {
    const { line, column } = source.positionAt(offset);
    if (current?.line === line) {
      current.count++;
      current.codePoints.add(codePoint);
      continue;
    }
    if (current) yield current;
    current = newHits(line, column, codePoint);
  }
  if (current) yield current;
}

function hitsFinding(source: Source, hits: Hits, past = false): PolicyFinding {
  const codePoints = [...hits.codePoints].sort((a, b) => a - b);
  const named = codePoints.slice(0, MAX_NAMED).map(hiddenCharName).join(", ");
  const more = codePoints.length > MAX_NAMED ? ` and ${codePoints.length - MAX_NAMED} more` : "";
  const what = hits.count === 1 ? "a hidden character" : `${hits.count} hidden characters`;
  const where = !past
    ? `Line ${hits.line} holds`
    : `Past the ${MAX_HIDDEN_LINES} lines reported one by one, ${hits.lines === 1 ? `line ${hits.line} holds` : `${hits.lines} more lines (${hits.line} to ${hits.last}) hold`}`;
  return {
    rule: HIDDEN_CHAR_RULE,
    action: "block",
    resolve: "fix",
    line: hits.line,
    column: hits.column,
    snippet: source.snippet(hits.line, hits.column),
    message:
      `${where} ${what} (${named}${more}): bidi controls and invisible characters make the code a person ` +
      "reads differ from the code that runs (Trojan Source), so nothing sends a script that holds them.",
    fix: `Remove ${hits.count === 1 ? "it" : "them"}. Where the script needs such a character, write it as an escape in a string, e.g. "${es5Escape(codePoints[0] ?? 0)}".`,
    certain: true,
  };
}

/**
 * META-HIDDEN-CHAR: one finding per line that holds hidden characters, at the first one, naming
 * each; past {@link MAX_HIDDEN_LINES} such lines, one finding for all the others.
 */
export function hiddenCharFindings(source: Source): PolicyFinding[] {
  const findings: PolicyFinding[] = [];
  let rest: Hits | undefined;
  for (const hits of hitsByLine(source)) {
    if (findings.length < MAX_HIDDEN_LINES) findings.push(hitsFinding(source, hits));
    else if (!rest) rest = hits;
    else {
      rest.last = hits.line;
      rest.lines++;
      rest.count += hits.count;
      for (const codePoint of hits.codePoints) rest.codePoints.add(codePoint);
    }
  }
  if (rest) findings.push(hitsFinding(source, rest, true));
  return findings;
}
