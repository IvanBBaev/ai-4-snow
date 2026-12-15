// META-TRAILER-FORGED (B-020; OD-42 U3, OD-44, I3-SEC-05): a line that imitates the attribution
// trailer the CLI adds to every script it posts (`// ai-4-snow <version> <command> <id> …`, B-257)
// is refused. In the instance's execution history such a line could pass for the CLI's own and
// come before it; readers find the real one by the tag of the run's nonce (protocol.ts's
// `findTrailer`), and this rule keeps the look-alike out of the script in the first place.
//
// It fires on:
// - a comment with a line whose text, past spaces and comment marks (`*`, `/`), starts with the
//   name `ai-4-snow`;
// - a string or template literal holding a line that starts with `//` or `/*` and then the name:
//   in its value, or in its text as written (a line continuation, a template's line);
// - any line of the script's text that starts, past spaces, with a `*`, or a `/` followed (past
//   spaces) by `/` or `*`, and then, past more marks and spaces, the name, whatever a lexer makes
//   of it: a line of code (a division and then a regular expression, with a blank between the two
//   slashes), or a comment's line that the fallback masker misses. One slash and the name (a
//   regular expression or a path that starts with it) passes.
// The name matches in any case, with any dash or spacing between its parts, after NFKC. The
// characters a viewer may draw as nothing or as a blank are read both ways, removed and as a
// space: format and default-ignorable characters (a zero-width space, a variation selector, a
// Hangul filler, U+034F) and the control characters other than tab, VT and FF (spacing, as
// everywhere in the name) and the line breaks. Blank glyphs (U+2800) and look-alike letters,
// digits or slashes are not matched (SECURITY.md). A comment that names ai-4-snow later in the
// line passes, and so do the suppression comments (`ai4snow-disable-…`).
// A script that does not parse is judged by the comments, strings and templates the fallback
// masker finds, as above (the first opened block comment that never closes runs to the end of the
// text, so the comments the masker finds after it are part of its text; a template is read by its
// own parts, never the templates nested in its holes), by every line as above, and, failing
// closed, by every `//` or `/*` followed by the name, wherever it stands. Each character is read a
// bounded number of times, parsed or not. index.ts adds it after the fail-closed analysis, as it
// does META-HIDDEN-CHAR, so neither a parse error nor an analyzer failure skips it. A certain
// block with `resolve: "fix"`: no --force, comment or flag lowers it, on any profile. Bounded: the
// first MAX_TRAILER_LINES lines that hold one get a finding each, and one more finding covers the
// rest. It judges the script's text only: a `--file`'s content reaches this rule with B-249.
// Pure: no I/O.

import type { Comment, Program } from "../../../vendor/acorn/acorn.mjs";
import { maskSource } from "../fallback.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import type { Source } from "../source.js";

export const TRAILER_RULE = "META-TRAILER-FORGED";

/** The rule as the policy knows it: tier R, never suppressible, and its findings are certain. */
export const TRAILER_RULES: readonly RuleDef[] = [{ id: TRAILER_RULE, tier: "R", suppressible: false }];

/** Lines that get a finding each; one more finding covers the lines past them. */
export const MAX_TRAILER_LINES = 100;

/** Between the parts of the name: a dash of any kind (or a minus sign), with spaces or none, or spaces alone. */
const GAP = String.raw`(?:\s*[\p{Pd}\u2212]\s*|\s+)`;
/** The name as a look-alike may write it: `ai-4-snow`, `AI - 4 - SNOW`, `ai–4–snow`; never `ai4snow`. */
const NAME = String.raw`ai${GAP}4${GAP}snow`;
/** A line of a comment's text that starts with the name, past spaces and comment marks. */
const COMMENT_LINE = new RegExp(String.raw`^[\s*/]*${NAME}`, "iu");
/** A line of a literal that starts with a comment opener and then the name. */
const LITERAL_LINE = new RegExp(String.raw`^\s*\/[/*][\s*/]*${NAME}`, "iu");
/**
 * Any line that starts, past spaces, with a `*`, or a `/` followed (past spaces) by `/` or `*`, and then, past more
 * marks and spaces, the name. One slash and the name (a regular expression or a path that starts with it) does not
 * read like `//`.
 */
const MARKED_LINE = new RegExp(String.raw`^\s*(?:\*|\/\s*[/*])[\s*/]*${NAME}`, "iu");
/**
 * The text of a script that does not parse: the name right after a comment opener, past spaces and comment marks,
 * anywhere (after `//`, on the same line). The lookahead goes first, so the lookbehind runs only where the name
 * starts: a long run of slashes or spaces costs one pass, not one per character.
 */
const OPENED_NAME = new RegExp(String.raw`(?=ai)(?<=\/\/(?:[^\S\r\n\u2028\u2029]|[*/])*|\/\*[\s*/]*)${NAME}`, "giu");
/** A text that its {@link readings} leave as it is, line by line: ASCII without control characters other than spacing. */
const PLAIN = /^[\t-\r -~]*$/;
/** The name in such a text, or parts of it on two lines. */
const PLAIN_NAME = /ai[\s-]+4[\s-]+snow/i;
/** The line breaks acorn counts, as source.ts does. */
const LINE_BREAK = /\r\n?|[\n\u2028\u2029]/;

/**
 * What a viewer may draw as nothing or as a blank: format characters (`\p{Cf}`), default-ignorable ones (U+034F, the
 * variation selectors, the Hangul fillers, Khmer's and Mongolian's), and the control characters other than tab, VT
 * and FF, which are spacing, and the line breaks.
 */
const HIDDEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u0000-\u0008\u000e-\u001f\u007f-\u009f]+/gu;

/**
 * The text as a person may read it, after NFKC: with the hidden characters drawn as nothing, and drawn as a blank. A
 * Hangul filler between `ai`, `4` and `snow` reads as a space; a zero-width space inside `ai` reads as nothing.
 */
function readings(text: string): [string, string] {
  const normal = text.normalize("NFKC");
  return [normal.replace(HIDDEN, ""), normal.replace(HIDDEN, " ")];
}

/** Whether `line`, read either way, matches `pattern`. */
const reads = (pattern: RegExp, line: string): boolean => readings(line).some((reading) => pattern.test(reading));

/** A script that parsed: its program and comments. */
export interface ParsedScript {
  program: Program;
  comments: readonly Comment[];
}

type Kind = "comment" | "string" | "line";
interface Hit {
  column: number;
  kind: Kind;
}

/**
 * META-TRAILER-FORGED: one finding per line that holds a look-alike of the attribution trailer;
 * past {@link MAX_TRAILER_LINES} such lines, one finding for all the others. `parsed` is the
 * script's program and comments; without it the script did not parse, and its text is judged.
 */
export function trailerFindings(source: Source, parsed?: ParsedScript): PolicyFinding[] {
  const hits = new Map<number, Hit>();
  const add = (line: number, column: number, kind: Kind): void => {
    if (!hits.has(line)) hits.set(line, { column, kind });
  };
  /** A comment's text, from just past its opener at `start`: each line that starts with the name, past spaces and comment marks. */
  const comment = (start: number, text: string): void => {
    const at = source.positionAt(start);
    text.split(LINE_BREAK).forEach((line, i) => {
      if (reads(COMMENT_LINE, line)) add(at.line + i, i ? 1 : at.column, "comment");
    });
  };
  /**
   * A literal at `start`: its text as written, given as pieces each with its own offset, puts a line into the posted
   * script (a template's line, a line continuation); its values hold one an escape spells (`\n`, `\u002f`), reported
   * where the literal starts.
   */
  const literal = (start: number, written: ReadonlyArray<readonly [from: number, raw: string]>, values: readonly (string | null | undefined)[]): void => {
    let found = false;
    for (const [from, raw] of written) {
      const at = source.positionAt(from);
      raw.split(LINE_BREAK).forEach((line, i) => {
        if (!reads(LITERAL_LINE, line)) return;
        found = true;
        add(at.line + i, i ? 1 : at.column, "string");
      });
    }
    if (found || !values.some((value) => value?.split(LINE_BREAK).some((line) => reads(LITERAL_LINE, line)))) return;
    const at = source.positionAt(start);
    add(at.line, at.column, "string");
  };
  const text = source.text;
  if (parsed && PLAIN.test(text) && !PLAIN_NAME.test(text)) {
    // The text holds the name nowhere, so no comment and no line does; a literal's value may only
    // by an escape or a line continuation, which have a backslash.
    if (!text.includes("\\")) return [];
    for (const found of literalsOf(parsed.program)) if (found.raw.includes("\\")) literal(found.start, [], [found.value]);
  } else if (parsed) {
    for (const found of parsed.comments) comment(found.start, found.value);
    for (const found of literalsOf(parsed.program)) literal(found.start, [[found.start, found.raw]], [found.value]);
  } else {
    // What the fallback masker finds, judged as above. It ends a block comment without `*/` at its line break, and
    // reports every later `/*` as one more such comment; here the first runs to the end of the text, so a continuation
    // line (` * ai-4-snow …`) is judged as comment text, and the comments after it, part of that text, are not judged
    // again: each character once.
    const { comments, strings, templates } = maskSource(text);
    for (const found of comments) {
      if (found.block && !found.closed) {
        comment(found.start, text.slice(found.start + 2));
        break;
      }
      comment(found.start, text.slice(found.start + 2, found.block ? found.end - 2 : found.end));
    }
    for (const found of strings) literal(found.start, [[found.start, text.slice(found.start, found.end)]], [found.value]);
    // A template by its own literal parts, each from the mark before it (the backtick, a hole's `}`) to the one after
    // it (`${`, the closing backtick): never its holes, which hold the templates nested in it, so text nested deep is
    // read once, not once per level.
    for (const found of templates) {
      const marks = [found.start, ...found.holes.flatMap((hole) => [hole.start, hole.end]), found.end];
      const parts: Array<[number, string]> = [];
      for (let i = 0; i < marks.length; i += 2) parts.push([marks[i]!, text.slice(marks[i], marks[i + 1])]);
      literal(found.start, parts, found.quasis);
    }
    // Failing closed: the name right after a comment opener anywhere, in a string or a regular expression as well.
    for (const readable of readings(text)) {
      let line = 1;
      let from = 0;
      for (const match of readable.matchAll(OPENED_NAME)) {
        const index = match.index ?? 0;
        line += countBreaks(readable.slice(from, index));
        from = index;
        add(line, 1, "comment");
      }
    }
  }
  // Whatever a lexer makes of it, parsed or not: a line that starts like a comment line and then the name.
  text.split(LINE_BREAK).forEach((line, i) => {
    if (reads(MARKED_LINE, line)) add(i + 1, line.length - line.trimStart().length + 1, "line");
  });
  const lines = [...hits.keys()].sort((a, b) => a - b);
  const findings = lines.slice(0, MAX_TRAILER_LINES).map((line) => lookAlike(source, line, hits.get(line)!));
  const rest = lines.slice(MAX_TRAILER_LINES);
  if (rest.length) findings.push(lookAlike(source, rest[0]!, { column: 1, kind: "comment" }, rest));
  return findings;
}

function countBreaks(text: string): number {
  return text.split(LINE_BREAK).length - 1;
}

/** A string literal or a template's text: where it starts, its value and its text as written. */
interface LiteralText {
  start: number;
  value?: string | null | undefined;
  raw: string;
}

/** Every string literal and template part of `program`, with a stack rather than recursion: no script nests deep enough to overflow it. */
function* literalsOf(program: Program): Generator<LiteralText> {
  const stack: unknown[] = [program];
  while (stack.length) {
    const node = stack.pop();
    if (Array.isArray(node)) {
      for (const child of node) stack.push(child);
      continue;
    }
    const item = node as { type?: unknown; start?: unknown; value?: unknown; raw?: unknown } | null;
    if (!item || typeof item !== "object" || typeof item.type !== "string") continue;
    const start = typeof item.start === "number" ? item.start : 0;
    if (item.type === "Literal" && typeof item.value === "string") yield { start, value: item.value, raw: typeof item.raw === "string" ? item.raw : "" };
    if (item.type === "TemplateElement") {
      const { cooked, raw } = item.value as { cooked?: string | null; raw: string };
      yield { start, value: cooked, raw };
    }
    for (const key in item) {
      const value = (item as Record<string, unknown>)[key];
      if (key !== "loc" && value && typeof value === "object") stack.push(value);
    }
  }
}

const WHY =
  "imitates the attribution trailer the CLI adds as the last line of every script it posts (`// ai-4-snow …`): in the " +
  "instance's execution history it could pass for the CLI's own line, so nothing sends a script that holds one.";

function lookAlike(source: Source, line: number, hit: Hit, rest?: readonly number[]): PolicyFinding {
  const what = hit.kind === "comment" ? "This comment" : hit.kind === "string" ? "A line of this string" : "This line";
  const message = rest
    ? `Past the ${MAX_TRAILER_LINES} lines reported one by one, ${rest.length === 1 ? `line ${line} holds` : `${rest.length} more lines (${line} to ${rest.at(-1)}) hold`} a comment, a string's line or code that ${WHY}`
    : `${what} ${WHY}`;
  return {
    rule: TRAILER_RULE,
    action: "block",
    resolve: "fix",
    line,
    column: hit.column,
    snippet: source.snippet(line, hit.column),
    message,
    fix: "Remove it, or reword it so that it does not start with ai-4-snow. The CLI adds the real trailer itself, tagged with the run's nonce.",
    certain: true,
  };
}
