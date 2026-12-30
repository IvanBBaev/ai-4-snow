// META-HIDDEN-CHAR (B-021, FIX-067; OD-42 U3, I3-SEC-07): bidi controls and invisible characters
// anywhere in a script, comments, literals and names included, make the code a person reads differ
// from the code that runs (Trojan Source, CVE-2021-42574), so the script is refused. The set is
// untrusted.ts's, the one the output escapes. A text scan of the source, plus the U+FEFF that
// source.ts drops from the start (`leadingMark`): the reader already removed the file's own
// byte-order mark, so one still there is sent. It judges a script that does not parse as well;
// index.ts adds it after the fail-closed analysis, so neither a parse error nor an analyzer failure
// skips it. A certain block with `resolve: "fix"`: no --force, comment or flag lowers it, on any
// profile. Bounded: the first MAX_HIDDEN_LINES lines that hold one get a finding each, and one more
// finding covers the rest. Pure: no I/O.
//
// FIX-208: the instance's engine (Rhino, from 1.7.15 on) reads a code point above U+FFFF otherwise than
// it shows in two places, so the rule refuses such a code point there too, though it shows as a glyph
// of its own (the output does not escape it):
// - In code and in comments, where its lexer tests a format character and a space separator on a code
//   point's low 16 bits: one whose low 16 bits are in the set or a space separator (untrusted.ts's
//   `codeAlias`). Code is all but a string literal and a template's text, as the parse reads the
//   script; a regular expression literal and a template's substitutions are code. A comment of either
//   kind counts wherever such a code point stands in it: between a block comment's `*` and `/` it ends
//   the comment for the engine, not for the analyzer, so code the analyzer reads as a comment runs. A
//   string literal's text and an untagged template's text keep it: the engine reads them without the
//   format test and no such code point makes a quote. A string's escape it reads with the test, so it
//   drops such a code point there and the rule refuses it (right after the escape's backslash, before
//   a digit of `\u`, `\u{…}` or `\x`, after an octal escape's digit or a line continuation): before a
//   quote, that leaves the quote escaped, so the engine's string runs on past where the analyzer ends
//   it, and text the analyzer reads as the next string literal runs as code.
// - In a tagged template's text, String.raw's included: the tag gets the raw strings in 16-bit units,
//   each code point above U+FFFF cut to its low 16 bits, so any BMP text can be spelled there by
//   characters the analyzer reads otherwise. Every one is refused; the cooked text of an untagged
//   template is exact.
// In a script that does not parse, the text scan cannot tell code from a string or a template's text as
// the engine does, so such an alias is refused wherever it stands, and every other code point above
// U+FFFF wherever a backtick before it may have opened a template. The script of a `javascript:` value,
// which the instance runs when a query runs, gets the script's own rules, its string's escapes decoded
// (`valueScriptFinding`, which query-body.ts calls where the analyzer reads such a script): the set's
// characters anywhere in it, and these code points by where they stand. Every one counts when that
// reading fails.
//
// FIX-208 too, the lead's call of 01:10, 2026-12-17: where the engine reads as code what the
// analyzer reads as a comment or as text, though no code point hides it.
// - An HTML-like comment (`commentSplits`): the engine takes `-->` as a comment to the line's end only
//   where nothing but white space stands before it since the last line break between tokens (a
//   comment's own line breaks do not count), and `<!--` wherever it stands in code. Where the script
//   parses, acorn reads `-->` as such a comment after any line break since the last token, a block
//   comment's too, so the two differ where a comment stands before it on its line: the engine reads
//   `--` and `>` and runs the rest of the line. Where the script does not parse, the text scan reads
//   neither as a comment, so they differ at a `<!--` in its code, and at a `-->` in its code with only
//   white space and comment text before it on its line, where what the scan reads after it, a comment
//   or a template it opens, may hide code that runs. The same in a `javascript:` value's script.
// - A string literal's line continuation (`lineContinuationFindings`, FIX-262): the engine may keep its
//   line break in the string's value, as older versions of its language did, where the analyzer drops
//   it, so a filter, a window, a name or a value broken by one may read otherwise than it shows. Every
//   string literal counts, a `javascript:` value's script's own too, and in a script that does not
//   parse every backslash before a line break, as the scan may take a string for something else. The script of such a value that the
//   never list reads in a script that holds one is refused at the value (`lineContinuationFinding`,
//   which query-body.ts gives it). Not observed on an instance: failing closed until Q-017 observes it.

import { codeAlias, codePointLabel, hiddenCharacters, isHidden, supplementaryCharacters, type HiddenCharacter } from "../../untrusted.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import { maskSource } from "../fallback.js";
import { holdsLineContinuation } from "../query-body.js";
import { createSource, type Source } from "../source.js";
import type { ParsedScript } from "./trailer.js";

export const HIDDEN_CHAR_RULE = "META-HIDDEN-CHAR";

/** The rule as the policy knows it: tier R, never suppressible, and its findings are certain. */
export const HIDDEN_CHAR_RULES: readonly RuleDef[] = [{ id: HIDDEN_CHAR_RULE, tier: "R", suppressible: false }];

/** The Unicode names of the hidden characters, for the message only; the set is untrusted.ts's. */
const NAMES: ReadonlyMap<number, string> = new Map([
  [0x00ad, "SOFT HYPHEN"],
  [0x034f, "COMBINING GRAPHEME JOINER"],
  [0x061c, "ARABIC LETTER MARK"],
  [0x115f, "HANGUL CHOSEONG FILLER"],
  [0x1160, "HANGUL JUNGSEONG FILLER"],
  [0x180b, "MONGOLIAN FREE VARIATION SELECTOR ONE"],
  [0x180c, "MONGOLIAN FREE VARIATION SELECTOR TWO"],
  [0x180d, "MONGOLIAN FREE VARIATION SELECTOR THREE"],
  [0x180e, "MONGOLIAN VOWEL SEPARATOR"],
  [0x180f, "MONGOLIAN FREE VARIATION SELECTOR FOUR"],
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
  [0x17b4, "KHMER VOWEL INHERENT AQ"],
  [0x17b5, "KHMER VOWEL INHERENT AA"],
  [0x2066, "LEFT-TO-RIGHT ISOLATE"],
  [0x2067, "RIGHT-TO-LEFT ISOLATE"],
  [0x2068, "FIRST STRONG ISOLATE"],
  [0x2069, "POP DIRECTIONAL ISOLATE"],
  [0x206a, "INHIBIT SYMMETRIC SWAPPING"],
  [0x206b, "ACTIVATE SYMMETRIC SWAPPING"],
  [0x206c, "INHIBIT ARABIC FORM SHAPING"],
  [0x206d, "ACTIVATE ARABIC FORM SHAPING"],
  [0x206e, "NATIONAL DIGIT SHAPES"],
  [0x206f, "NOMINAL DIGIT SHAPES"],
  [0x3164, "HANGUL FILLER"],
  [0xfff9, "INTERLINEAR ANNOTATION ANCHOR"],
  [0xfffa, "INTERLINEAR ANNOTATION SEPARATOR"],
  [0xfffb, "INTERLINEAR ANNOTATION TERMINATOR"],
  [0xfeff, "ZERO WIDTH NO-BREAK SPACE"],
  [0xffa0, "HALFWIDTH HANGUL FILLER"],
]);

/** At most this many distinct characters are named per line; the rest are counted. */
const MAX_NAMED = 10;

/** The name in a range of the set: a Unicode tag is a `TAG`; the variation selectors are numbered 1 to 256, as Unicode names them. */
function rangeName(codePoint: number): string | undefined {
  if (codePoint >= 0xfe00 && codePoint <= 0xfe0f) return `VARIATION SELECTOR-${codePoint - 0xfe00 + 1}`;
  if (codePoint >= 0xe0100 && codePoint <= 0xe01ef) return `VARIATION SELECTOR-${codePoint - 0xe0100 + 17}`;
  if (codePoint >= 0xe0000 && codePoint <= 0xe007f) return "TAG";
  return "FORMAT OR DEFAULT-IGNORABLE CHARACTER";
}

/** `U+202E RIGHT-TO-LEFT OVERRIDE`; a Unicode tag (U+E0000–U+E007F) is a `TAG`, U+FE0F `VARIATION SELECTOR-16`. */
export function hiddenCharName(codePoint: number): string {
  const name = NAMES.get(codePoint) ?? rangeName(codePoint);
  return name ? `${codePointLabel(codePoint)} ${name}` : codePointLabel(codePoint);
}

/** The space separators' Unicode names (FIX-208), for the message only. */
const SPACE_NAMES: ReadonlyMap<number, string> = new Map([
  [0x0020, "SPACE"],
  [0x00a0, "NO-BREAK SPACE"],
  [0x1680, "OGHAM SPACE MARK"],
  [0x2000, "EN QUAD"],
  [0x2001, "EM QUAD"],
  [0x2002, "EN SPACE"],
  [0x2003, "EM SPACE"],
  [0x2004, "THREE-PER-EM SPACE"],
  [0x2005, "FOUR-PER-EM SPACE"],
  [0x2006, "SIX-PER-EM SPACE"],
  [0x2007, "FIGURE SPACE"],
  [0x2008, "PUNCTUATION SPACE"],
  [0x2009, "THIN SPACE"],
  [0x200a, "HAIR SPACE"],
  [0x202f, "NARROW NO-BREAK SPACE"],
  [0x205f, "MEDIUM MATHEMATICAL SPACE"],
  [0x3000, "IDEOGRAPHIC SPACE"],
]);

/** FIX-208: `U+1200B as U+200B ZERO WIDTH SPACE`, a code point and the character the engine reads it as in code. */
function codeAliasName(codePoint: number): string {
  const low = codePoint & 0xffff;
  const as = codeAlias(codePoint) === "format" ? hiddenCharName(low) : `${codePointLabel(low)} ${SPACE_NAMES.get(low) ?? "SPACE SEPARATOR"}`;
  return `${codePointLabel(codePoint)} as ${as}`;
}

/** FIX-208: `U+1F600 as U+F600 in a template's raw text`, a code point and what a tag gets for it. */
function rawName(codePoint: number): string {
  return `${codePointLabel(codePoint)} as ${codePointLabel(codePoint & 0xffff)} in a template's raw text`;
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

/**
 * FIX-208: a span of a parsed script's text that is no code: a string literal, a template's text (`tagged` where a
 * tag gets it), or a line or a block comment.
 */
interface Span {
  start: number;
  end: number;
  kind: "string" | "template" | "tagged" | "line" | "block";
}

/** The span that holds each ascending offset, among `spans`, apart from one another; undefined for code. */
function spanOf(spans: readonly Span[]): (offset: number) => Span | undefined {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  let at = 0;
  return (offset) => {
    while (at < sorted.length && sorted[at]!.end <= offset) at++;
    const span = sorted[at];
    return span && span.start <= offset ? span : undefined;
  };
}

/** A parsed script's spans: its string literals, templates' texts and comments as acorn reads them. */
function parsedSpans({ program, comments }: ParsedScript): Span[] {
  const spans: Span[] = comments.map((comment) => ({ start: comment.start, end: comment.end, kind: comment.type === "Block" ? "block" : "line" }));
  // With a stack rather than recursion: no script nests deep enough to overflow it.
  const stack: unknown[] = [program];
  const add = (node: unknown, kind: Span["kind"]): void => {
    const { start, end } = node as { start?: unknown; end?: unknown };
    if (typeof start === "number" && typeof end === "number") spans.push({ start, end, kind });
  };
  while (stack.length) {
    const node = stack.pop();
    if (Array.isArray(node)) {
      for (const child of node) stack.push(child);
      continue;
    }
    const item = node as { type?: unknown; value?: unknown; tag?: unknown; quasi?: { quasis?: unknown; expressions?: unknown } } | null;
    if (!item || typeof item !== "object" || typeof item.type !== "string") continue;
    if (item.type === "TaggedTemplateExpression") {
      // The tag gets this template's text as raw strings; its tag and substitutions are read as any other node.
      const quasis = item.quasi?.quasis;
      for (const element of Array.isArray(quasis) ? quasis : []) add(element, "tagged");
      stack.push(item.tag, item.quasi?.expressions);
      continue;
    }
    if (item.type === "Literal" && typeof item.value === "string") add(item, "string");
    else if (item.type === "TemplateElement") add(item, "template");
    else {
      for (const key in item) {
        const value = (item as Record<string, unknown>)[key];
        if (key !== "loc" && value && typeof value === "object") stack.push(value);
      }
    }
  }
  return spans;
}

/** FIX-208: what the engine's lexer may drop where it tests a format character: a code point of the set, or one above U+FFFF whose low 16 bits are in it. */
const droppable = (codePoint: number): boolean => isHidden(codePoint) || codeAlias(codePoint) === "format";

const width = (codePoint: number): number => (codePoint > 0xffff ? 2 : 1);
const LINE_BREAK = /[\n\r\u2028\u2029]/;
const HEX = /[0-9a-fA-F]/;
const OCTAL = /[0-7]/;

/**
 * FIX-208: the offsets in a string literal of the code points the engine's lexer drops inside an escape. It reads a
 * string's own text without the format test, but each character of an escape with it, so it drops one there: after
 * the escape's backslash, where one before a quote leaves the quote escaped and the engine's string runs on past the
 * analyzer's; before each digit of `\u`, `\u{…}` and `\x`, and between `u` and `{`; after each octal digit, where the
 * lexer reads one more character; after a line continuation's line break.
 */
function droppedIn(text: string, { start, end }: Span): Set<number> {
  const dropped = new Set<number>();
  const at = (offset: number): number | undefined => (offset < end ? text.codePointAt(offset) : undefined);
  /** Past the droppable code points from `offset`, each noted. */
  const skip = (offset: number): number => {
    for (let codePoint = at(offset); codePoint !== undefined && droppable(codePoint); codePoint = at(offset)) {
      dropped.add(offset);
      offset += width(codePoint);
    }
    return offset;
  };
  const is = (pattern: RegExp, offset: number): boolean => offset < end && pattern.test(text[offset]!);
  for (let i = start; i < end;) {
    if (text[i] !== "\\") {
      i += width(text.codePointAt(i) ?? 0);
      continue;
    }
    i = skip(i + 1);
    const escape = text[i];
    if (escape === undefined || i >= end) break;
    if (LINE_BREAK.test(escape)) i = skip(i + 1);
    else if (escape === "u" && text[i + 1] === "{") {
      i = skip(i + 2);
      while (is(HEX, i)) i = skip(i + 1);
    } else if (escape === "u" || escape === "x") {
      const digits = escape === "u" ? 4 : 2;
      i = skip(i + 1);
      for (let n = 0; n < digits && is(HEX, i); n++) i = n < digits - 1 ? skip(i + 1) : i + 1;
    } else if (OCTAL.test(escape)) {
      i = skip(i + 1);
      if (is(OCTAL, i)) {
        i = skip(i + 1);
        if (escape <= "3" && is(OCTAL, i)) i = skip(i + 1);
      }
    } else i += width(text.codePointAt(i) ?? 0);
  }
  return dropped;
}

/** FIX-208: why the rule refuses a code point above U+FFFF outside the set: the engine reads it in code by its low 16 bits (`alias`), or a tag gets it cut to them (`raw`). */
type Reading = "alias" | "raw";
interface Read extends HiddenCharacter {
  reading: Reading;
}

/**
 * FIX-208: the code points above U+FFFF of `text` outside the set that the engine reads otherwise than they show,
 * in order, and how. `parsed` is the script's program and comments: an alias counts in code and in a comment, and in
 * a string literal inside an escape ({@link droppedIn}); every such code point counts in a tagged template's text.
 * Without it the script did not parse, and the text scan cannot tell code from a string or a template's text as the
 * engine does: an alias counts wherever it stands, and every other one after the text's first backtick, where a
 * template may hold it. Every one counts when the parsed reading fails.
 */
function readOtherwise(text: string, parsed?: ParsedScript): Read[] {
  const all = [...supplementaryCharacters(text)];
  const backtick = text.indexOf("`");
  const isAlias = (c: HiddenCharacter): boolean => codeAlias(c.codePoint) !== undefined;
  if (all.length === 0 || (backtick === -1 && !all.some(isAlias))) return [];
  // The generator's objects are this call's own: each gets its reading in place.
  const as = (c: HiddenCharacter, reading: Reading): Read => {
    (c as Read).reading = reading;
    return c as Read;
  };
  if (!parsed) return all.flatMap((c) => (isAlias(c) ? [as(c, "alias")] : backtick !== -1 && c.offset > backtick ? [as(c, "raw")] : []));
  try {
    const spanAt = spanOf(parsedSpans(parsed));
    // The string literal the last alias in one stood in, and what the lexer may drop there: each is read once.
    let last: Span | undefined;
    let dropped = new Set<number>();
    const out: Read[] = [];
    for (const c of all) {
      const span = spanAt(c.offset);
      if (span?.kind === "tagged") out.push(as(c, "raw"));
      else if (!isAlias(c) || span?.kind === "template") continue;
      else if (span?.kind !== "string") out.push(as(c, "alias"));
      else {
        if (span !== last) dropped = droppedIn(text, (last = span));
        if (dropped.has(c.offset)) out.push(as(c, "alias"));
      }
    }
    return out;
  } catch {
    return all.map((c) => as(c, isAlias(c) ? "alias" : "raw"));
  }
}

/** The hidden characters of one line, or of every line past {@link MAX_HIDDEN_LINES}. */
interface Hits {
  /** The first line, and the 1-based column (UTF-16 code units) of its first hidden character. */
  line: number;
  column: number;
  /** The last line and the number of lines. */
  last: number;
  lines: number;
  count: number;
  /** Each distinct one, and for one outside the set, how the engine reads it otherwise than it shows (FIX-208). */
  codePoints: Map<number, Reading | undefined>;
}

const newHits = (line: number, column: number, codePoint: number, reading?: Reading): Hits => ({
  line,
  column,
  last: line,
  lines: 1,
  count: 1,
  codePoints: new Map([[codePoint, reading]]),
});

/** Adds the hits of `other` to `into` (a line past the bound, or a line of a value's script). */
function merge(into: Hits, other: Hits): void {
  into.last = other.line;
  into.lines++;
  into.count += other.count;
  for (const [codePoint, reading] of other.codePoints) if (!into.codePoints.has(codePoint)) into.codePoints.set(codePoint, reading);
}

/** The hidden characters of `text` and the code points above U+FFFF the engine reads otherwise, in order. */
function* inOrder(text: string, read: readonly Read[]): Generator<HiddenCharacter & { reading?: Reading }> {
  let next = 0;
  for (const hidden of hiddenCharacters(text)) {
    while (next < read.length && read[next]!.offset < hidden.offset) yield read[next++]!;
    yield hidden;
  }
  while (next < read.length) yield read[next++]!;
}

/** The hidden characters of `source` by line, in order; a U+FEFF that `source` dropped from the start counts at line 1, column 1. */
function* hitsByLine(source: Source, parsed: ParsedScript | undefined): Generator<Hits> {
  let current = source.leadingMark ? newHits(1, 1, 0xfeff) : undefined;
  for (const { offset, codePoint, reading } of inOrder(source.text, readOtherwise(source.text, parsed))) {
    const { line, column } = source.positionAt(offset);
    if (current?.line === line) {
      current.count++;
      if (!current.codePoints.has(codePoint)) current.codePoints.set(codePoint, reading);
      continue;
    }
    if (current) yield current;
    current = newHits(line, column, codePoint, reading);
  }
  if (current) yield current;
}

const WHY =
  "bidi controls and invisible characters make the code a person reads differ from the code that runs (Trojan Source), so nothing sends a script that holds them.";
const ALIAS_WHY =
  " In code, in a comment and in a string's escape the instance's script engine tests a character above U+FFFF by its low " +
  "16 bits: one named here as another shows as a glyph of its own but may run as that other there, dropped like a format " +
  "character (between a block comment's `*` and `/`, that ends the comment; after a string's backslash, that escapes a " +
  "quote) or read as white space between tokens.";
const RAW_WHY =
  " A tagged template's tag, String.raw too, gets the template's text from the engine as raw strings in 16-bit units: " +
  "a character above U+FFFF there reaches it as the one named after it, its low 16 bits.";
const VALUE_WHY = " The string's escapes count there as the characters they spell: the instance runs the script they decode to.";
const SCAN_WHY =
  " The script does not parse, so the analyzer cannot tell its code from its strings and templates as the engine does: " +
  "it refuses such a character wherever it stands, or, for one that is no alias, wherever a template may hold it.";

/** Where a finding stands and what it covers: a line, the lines past the bound, or a value's script. */
type Where = { line: true } | { past: true } | { value: true };

function hitsFinding(source: Source | undefined, hits: Hits, where: Where, scanned: boolean): PolicyFinding {
  const codePoints = [...hits.codePoints.keys()].sort((a, b) => a - b);
  const name = (codePoint: number): string => {
    const reading = hits.codePoints.get(codePoint);
    return reading === "alias" ? codeAliasName(codePoint) : reading === "raw" ? rawName(codePoint) : hiddenCharName(codePoint);
  };
  const named = codePoints.slice(0, MAX_NAMED).map(name).join(", ");
  const more = codePoints.length > MAX_NAMED ? ` and ${codePoints.length - MAX_NAMED} more` : "";
  const what = hits.count === 1 ? "a hidden character" : `${hits.count} hidden characters`;
  const subject =
    "value" in where
      ? "The script of a javascript: value, which the instance runs when the query runs, holds"
      : "line" in where
        ? `Line ${hits.line} holds`
        : `Past the ${MAX_HIDDEN_LINES} lines reported one by one, ${hits.lines === 1 ? `line ${hits.line} holds` : `${hits.lines} more lines (${hits.line} to ${hits.last}) hold`}`;
  const readings = new Set([...hits.codePoints.values()].filter((reading) => reading !== undefined));
  const why = `${WHY}${readings.has("alias") ? ALIAS_WHY : ""}${readings.has("raw") ? RAW_WHY : ""}${scanned && readings.size ? SCAN_WHY : ""}${"value" in where ? VALUE_WHY : ""}`;
  const them = hits.count === 1 ? "it" : "them";
  const hidden = codePoints.find((codePoint) => hits.codePoints.get(codePoint) === undefined);
  const escape = es5Escape(hidden ?? codePoints[0] ?? 0);
  const fix =
    "value" in where
      ? `Remove ${them} from the value's script. Where it needs such a character, build it there at run time, or write its escape so that the value itself holds the backslash, e.g. "${escape.replace(/\\/g, "\\\\")}" in a string literal.`
      : hidden !== undefined
        ? `Remove ${them}. Where the script needs such a character, write it as an escape in a string, e.g. "${escape}".`
        : scanned
          ? `Remove ${them}, or write such a character as an escape in a string, e.g. "${escape}"; once the script parses, a string or an untagged template may hold it as it is.`
          : readings.has("raw")
            ? `Remove ${them} from the tagged template's text: a string or an untagged template keeps such a character exact, and an escape in the template, e.g. "${escape}", reaches the tag as written.`
            : `Remove ${them} from the code and the comments. A string or an untagged template may hold such a character as it is ` +
              `(not inside a string's escape), or write it as an escape in a string, e.g. "${escape}".`;
  return {
    rule: HIDDEN_CHAR_RULE,
    action: "block",
    resolve: "fix",
    line: hits.line,
    column: hits.column,
    snippet: source ? source.snippet(hits.line, hits.column) : "",
    message: `${subject} ${what} (${named}${more}): ${why}`,
    fix,
    certain: true,
  };
}

/**
 * META-HIDDEN-CHAR: one finding per line that holds hidden characters, at the first one, naming
 * each; past {@link MAX_HIDDEN_LINES} such lines, one finding for all the others. `parsed` is the
 * script's program and comments; without it the script did not parse, and the text scan's reading
 * holds (FIX-208).
 */
export function hiddenCharFindings(source: Source, parsed?: ParsedScript): PolicyFinding[] {
  const findings: PolicyFinding[] = [];
  let rest: Hits | undefined;
  for (const hits of hitsByLine(source, parsed)) {
    if (findings.length < MAX_HIDDEN_LINES) findings.push(hitsFinding(source, hits, { line: true }, !parsed));
    else if (!rest) rest = hits;
    else merge(rest, hits);
  }
  if (rest) findings.push(hitsFinding(source, rest, { past: true }, !parsed));
  return findings;
}

// --- FIX-208, the lead's call of 01:10, 2026-12-17: an HTML-like comment the engine reads otherwise ---------

/** An HTML-like comment marker the engine reads otherwise than the analyzer, where it stands. */
interface Split {
  offset: number;
  marker: "-->" | "<!--";
}

const isLineTerminator = (code: number): boolean => code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029;
/** White space as the engine's lexer and acorn read it outside a line terminator (Unicode `Zs`, U+FEFF and the ASCII ones). */
const WHITE_SPACE = /[\t\v\f \u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\ufeff]/;

/**
 * The HTML-like comment markers of `text` that the engine reads otherwise than the analyzer, in order. `parsed`: a
 * `-->` that acorn reads as a comment, after a line break since the last token, with anything but white space before
 * it on its line (a comment ending there), where the engine reads `--` and `>`. Without it the script did not parse,
 * and the text scan reads neither marker as a comment (fallback.ts's masker): a `<!--` in the scan's code, which the
 * engine reads as a comment to the line's end, and a `-->` in it with only white space and comment text before it on
 * its line, failing closed. Every marker counts when the masker fails.
 */
function commentSplits(text: string, parsed?: ParsedScript): Split[] {
  if (!text.includes("-->") && !text.includes("<!--")) return [];
  const splits: Split[] = [];
  if (parsed) {
    // acorn's `-->` comment runs to its line's end, so there is one a line at most: each line's text is read once.
    for (const comment of parsed.comments) {
      if (comment.type !== "Line" || !text.startsWith("-->", comment.start)) continue;
      let at = comment.start;
      while (at > 0 && !isLineTerminator(text.charCodeAt(at - 1))) at--;
      for (; at < comment.start; at++) {
        if (WHITE_SPACE.test(text[at]!)) continue;
        splits.push({ offset: comment.start, marker: "-->" });
        break;
      }
    }
    return splits;
  }
  let masked: string;
  try {
    masked = maskSource(text).text;
  } catch {
    for (const match of text.matchAll(/-->|<!--/g)) splits.push({ offset: match.index, marker: match[0] as Split["marker"] });
    return splits;
  }
  // Nothing but white space since the line's start in the masked text, where comments and literals' text are blanks.
  let clean = true;
  for (let i = 0; i < masked.length; i++) {
    const code = masked.charCodeAt(i);
    if (isLineTerminator(code)) {
      clean = true;
      continue;
    }
    if (code === 0x3c && masked.startsWith("<!--", i)) splits.push({ offset: i, marker: "<!--" });
    else if (code === 0x2d && clean && masked.startsWith("-->", i)) splits.push({ offset: i, marker: "-->" });
    if (!WHITE_SPACE.test(masked[i]!)) clean = false;
  }
  return splits;
}

const SPLIT_WHY =
  " The instance's script engine takes `-->` as a comment to the line's end only where nothing but white space stands before " +
  "it since the last line break between tokens, a comment's own line breaks not counting, and `<!--` wherever it stands in code.";

/** How a marker is read otherwise, for a line (`source`), the lines past the bound (`past`), or a value's script. */
function splitFinding(source: Source | undefined, line: number, column: number, marker: Split["marker"], scanned: boolean, past?: string): PolicyFinding {
  const subject = past ?? (source ? `Line ${line} holds` : "The script of a javascript: value, which the instance runs when the query runs, holds");
  const what =
    marker === "<!--"
      ? "`<!--` in code, in a script that does not parse: the engine reads it as a comment to the line's end, but the text scan reads the rest of the line as code, so a comment or a template it opens there may hide code that runs."
      : scanned
        ? "`-->` in code with only white space and comment text before it on its line, in a script that does not parse: the text scan reads `--`, `>` and the rest of the line as code where the engine may read a comment to the line's end, so a comment or a template the scan opens there may hide code that runs."
        : "`-->` after a comment on its line: the analyzer reads the rest of the line as a comment, as the language's web-compatibility syntax has it after a line break, but the engine reads `--` and `>` there and runs the rest of the line.";
  return {
    rule: HIDDEN_CHAR_RULE,
    action: "block",
    resolve: "fix",
    line,
    column,
    snippet: source ? source.snippet(line, column) : "",
    message: `${subject} ${what}${SPLIT_WHY}`,
    // Where the script does not parse, a `-->` after white space only is what is refused: only removing it helps there.
    fix:
      marker === "-->" && !scanned
        ? "Put the `-->` on a line of its own after white space only, or remove it; for a decrement compared with `>`, write `n-- > m`."
        : `Remove the \`${marker}\`, or write the comment with \`//\`.`,
    certain: true,
  };
}

/**
 * FIX-208: META-HIDDEN-CHAR's findings for the HTML-like comment markers of `source` the engine reads otherwise than
 * the analyzer ({@link commentSplits}): one per line, at its first, and past {@link MAX_HIDDEN_LINES} such lines one for
 * the rest. `parsed` as for {@link hiddenCharFindings}.
 */
export function commentSplitFindings(source: Source, parsed?: ParsedScript): PolicyFinding[] {
  const findings: PolicyFinding[] = [];
  let lastLine = 0;
  let rest: { line: number; column: number; last: number; lines: number; marker: Split["marker"] } | undefined;
  for (const { offset, marker } of commentSplits(source.text, parsed)) {
    const { line, column } = source.positionAt(offset);
    if (line === lastLine) continue;
    lastLine = line;
    if (findings.length < MAX_HIDDEN_LINES) findings.push(splitFinding(source, line, column, marker, !parsed));
    else if (!rest) rest = { line, column, last: line, lines: 1, marker };
    else {
      rest.last = line;
      rest.lines++;
    }
  }
  if (rest) {
    const where =
      rest.lines === 1 ? `line ${rest.line} holds` : `${rest.lines} more lines (${rest.line} to ${rest.last}) hold such a marker; line ${rest.line} holds`;
    findings.push(splitFinding(source, rest.line, rest.column, rest.marker, !parsed, `Past the ${MAX_HIDDEN_LINES} lines reported one by one, ${where}`));
  }
  return findings;
}

const CONTINUATION_FIX = 'Remove the line continuation: write the line break as an escape ("\\n"), or join the string\'s lines.';
const CONTINUATION_WHY =
  "the instance's script engine may keep a line continuation's line break in the string's value, as older versions of its language did, " +
  "where the analyzer drops it, so a filter, a query's window, a name or a value broken by one may read otherwise than it shows.";
/** A backslash before a line break, anywhere: without one no string literal holds a line continuation. */
const CONTINUATION = /\\[\n\r\u2028\u2029]/;

/** A line continuation: where it is reported, and whether it is known to stand in a string literal. */
interface Continued {
  offset: number;
  known: boolean;
}

/**
 * FIX-262: the line continuations of `text`, in order: at the start of each string literal that holds one. `parsed` as
 * for {@link hiddenCharFindings}. Without it the text scan may take a string for something else (a slash or an XML
 * literal it misreads), so there every other backslash before a line break counts too, where it stands.
 */
function continuedStrings(text: string, parsed?: ParsedScript): Continued[] {
  if (!CONTINUATION.test(text)) return [];
  let strings: Array<{ start: number; end: number }> = [];
  let scanned = !parsed;
  try {
    strings = parsed ? parsedSpans(parsed).filter((span) => span.kind === "string") : maskSource(text).strings;
  } catch {
    scanned = true; // The spans cannot be read: every backslash before a line break counts.
  }
  strings = strings.filter(({ start, end }) => holdsLineContinuation(text.slice(start, end)));
  const found = strings.map(({ start }) => ({ offset: start, known: true }));
  if (scanned) {
    let next = 0;
    const ordered = [...strings].sort((a, b) => a.start - b.start);
    for (const { index } of text.matchAll(new RegExp(CONTINUATION, "g"))) {
      while (next < ordered.length && ordered[next]!.end <= index) next++;
      if (!(next < ordered.length && ordered[next]!.start <= index)) found.push({ offset: index, known: false });
    }
  }
  return found.sort((a, b) => a.offset - b.offset);
}

/** `starts` and `holds`: the words before a known string literal, and before a backslash that may stand in one. */
const continuationFinding = (known: boolean, starts: string, holds: string, line: number, column: number, snippet: string): PolicyFinding => ({
  rule: HIDDEN_CHAR_RULE,
  action: "block",
  resolve: "fix",
  line,
  column,
  snippet,
  message: known
    ? `${starts} a string literal with a line continuation (a backslash before a line break): ${CONTINUATION_WHY}`
    : `${holds} a backslash before a line break, which may be a string literal's line continuation, as the script does not parse: ${CONTINUATION_WHY}`,
  fix: CONTINUATION_FIX,
  certain: true,
});

/**
 * FIX-262: META-HIDDEN-CHAR's findings for the line continuations of `source` ({@link continuedStrings}), on both
 * paths: one per line one is reported on, at its first, and past {@link MAX_HIDDEN_LINES} such lines one for the rest.
 * `parsed` as for {@link hiddenCharFindings}. A `--file` parameter's text is data, not the script's: it is not read here.
 */
export function lineContinuationFindings(source: Source, parsed?: ParsedScript): PolicyFinding[] {
  const sites: Array<{ line: number; column: number; known: boolean }> = [];
  for (const { offset, known } of continuedStrings(source.text, parsed)) {
    const { line, column } = source.positionAt(offset);
    if (line !== sites.at(-1)?.line) sites.push({ line, column, known });
  }
  const findings = sites
    .slice(0, MAX_HIDDEN_LINES)
    .map(({ line, column, known }) => continuationFinding(known, `Line ${line} starts`, `Line ${line} holds`, line, column, source.snippet(line, column)));
  const rest = sites.slice(MAX_HIDDEN_LINES);
  if (rest.length) {
    const { line, column } = rest[0]!;
    const known = rest.every((site) => site.known);
    const past = `Past the ${MAX_HIDDEN_LINES} lines reported one by one,`;
    const where = rest.length === 1 ? `${past} line ${line}` : `${past} ${rest.length} more lines (${line} to ${rest.at(-1)!.line}) each`;
    const verbs = rest.length === 1 ? ["starts", "holds"] : ["start", "hold"];
    findings.push(continuationFinding(known, `${where} ${verbs[0]}`, `${where} ${verbs[1]}`, line, column, source.snippet(line, column)));
  }
  return findings;
}

/**
 * FIX-208, the lead's call of 01:10, 2026-12-17: META-HIDDEN-CHAR's refusal of a `javascript:` value's script the
 * never list reads, in a script whose string literal on `line` holds a line continuation (query-body.ts puts it at the
 * value's string). The engine may keep the continuation's line break in the string's value, as older versions of its
 * language did, where the analyzer drops it; not observed on an instance, so it fails closed until Q-017 observes it.
 */
export function lineContinuationFinding(line: number): PolicyFinding {
  return {
    rule: HIDDEN_CHAR_RULE,
    action: "block",
    resolve: "fix",
    line: 0,
    column: 0,
    snippet: "",
    message:
      `The script of a javascript: value, which the instance runs when the query runs, is read in a script whose string literal on line ${line} ` +
      "holds a line continuation: the instance's script engine may keep a line continuation's line break in the string's value, as older " +
      "versions of its language did, where the analyzer drops it, so the script it runs may not be the one the analyzer reads " +
      "(a line comment there may end at that line break, and the code after it run).",
    fix: CONTINUATION_FIX,
    certain: true,
  };
}

/**
 * FIX-208: META-HIDDEN-CHAR over the script of a `javascript:` value, which the instance runs when a query runs
 * (query-body.ts, wherever the analyzer reads such a script), with the script's own rules: its string's escapes
 * decoded, a character of the set anywhere in it, and a code point above U+FFFF by where it stands, in one finding,
 * which query-body.ts puts at the string; undefined for none. So the escaped spelling that passes in the script's text
 * does not pass in a value's script, which holds the character itself. Without one, an HTML-like comment marker the
 * engine reads otherwise ({@link commentSplits}), then a string literal of its own that holds a line continuation
 * (FIX-262). `parsed` is the program and comments of `createSource(body).text`,
 * the value's script as the analyzer reads a script; without it, it did not parse.
 */
export function valueScriptFinding(body: string, parsed?: ParsedScript): PolicyFinding | undefined {
  const source = createSource(body);
  let all: Hits | undefined;
  for (const hits of hitsByLine(source, parsed)) {
    if (!all) all = hits;
    else merge(all, hits);
  }
  if (all) return hitsFinding(undefined, all, { value: true }, !parsed);
  // An HTML-like comment marker the engine reads otherwise (the lead's call of 01:10), once the characters are judged.
  const [split] = commentSplits(source.text, parsed);
  if (split) return splitFinding(undefined, 0, 0, split.marker, !parsed);
  const [continued] = continuedStrings(source.text, parsed);
  if (!continued) return undefined;
  const holds = "The script of a javascript: value, which the instance runs when the query runs, holds";
  return continuationFinding(continued.known, holds, holds, 0, 0, "");
}
