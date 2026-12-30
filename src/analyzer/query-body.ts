// The never list over the script of a literal `javascript:` value in a query (FIX-113). Pure: no I/O.
//
// B-018 (rules/query-script.ts, and the text scan in fallback.ts) refuses a `javascript:` value
// of a query unless it is one call of an allow-listed read-only helper: EXEC-QUERY-SCRIPT, tier X,
// which `--allow` unlocks off a protected profile. The instance runs the value's script when the
// query runs, so a never-list write in it is the script's own. Wherever B-018 refuses a string,
// every script of a `javascript:` in it whose text the analyzer knows (encoded-query.ts
// `queryBodies`) is judged here as code of the script:
//   - parsed as the analyzer parses a script (ES2022, a top-level `return` allowed), the never rule
//     judges it as a script with no wrapper around it (its top-level names the global object's, as
//     with `--raw`), with the rest of the script's text (`aroundText`) and the `--file` texts as its
//     own strings for the names it checks script-wide, and by WRITE-UNRESOLVED-TABLE (FIX-159): a
//     write or a drop on a table the script computes, refused whatever the flags outside a story frame
//     (`A4S.params` holds no run's parameters there), the frame's row inside one (FIX-154, the lead's
//     call of 06:49, 2026-12-17); its literal write targets join the script's, which `before()` checks (B-034);
//     EXEC-UNMODELED's never-list half judges it so too (FIX-152): a value's script with a form of the class
//     whose text, the script's around it and the `--file` texts can name a never-list target is refused under
//     that row (its X is B-018's, EXEC-QUERY-SCRIPT, here);
//   - a script that does not parse, where the instance may run it (encoded-query.ts `runs`: a
//     value's start, a part after `@` or `,` where the operator has such parts or is not known, a
//     place in no value B-018's parser reads) and no text built at run time goes on with it, is
//     code the never list cannot exclude: an ANALYZER-INTERNAL that no flag lowers (`resolve:
//     "none"`, the form of B-259's scan failure), on every profile; so are, wherever they stand, a
//     string with more `javascript:` values than B-018 judges, the scripts past this module's
//     bounds, a string whose parts B-018 stopped following in order and a value it stopped
//     following past its depth (review rounds 1 and 2; their own fix and `next`, round 3), a
//     failure of the parser other than a syntax error, or of the walk, on one (review round 1),
//     and, on the text scan, a `javascript:` outside a string literal it reads (rounds 2 and 3).
//   - what else it does takes the tier and the needs of the same code in the script (FIX-266): the write rules, the
//     tier X rules of rules/dangerous.ts and, for a bulk write's filter, the knowledge's unknown fields. B-018's
//     `--allow` lifts only that the query runs a script. A value's script inside a value's script is found
//     by the rules that find the script's own (QueryBodyOptions.rules) and judged so too, to a depth and a
//     count; past them it is refused.
// One allow-listed helper call is not read. Each finding stands at the string in the script, with
// the value's script shown. FIX-208: META-HIDDEN-CHAR reads every such script, a blank one too, its
// string's escapes decoded, with the script's own rules (rules/hidden.ts `valueScriptFinding`): a
// character of the set anywhere in it, and a code point above U+FFFF the engine reads otherwise by
// where it stands, are refused at the string, also where the string spells them as escapes. One that
// holds a hidden character is no allow-listed call (encoded-query.ts). An HTML-like comment the
// engine reads otherwise is refused there too, and, in a script whose string literal holds a line
// continuation, every value's script the never list reads (the lead's call of 01:10, 2026-12-17).
// Beside FIX-156 both reach every text the never list reads by name at a condition with text built
// at run time, and every known part of a value's script after such text (`hiddenIn`).

import { parse as acornParse, type AnyNode, type Comment, type Options } from "../../vendor/acorn/acorn.mjs";
import { childrenOf } from "./ast.js";
import {
  isCallMatcher,
  isClassMatcher,
  isPreferenceMatcher,
  isPropertyMatcher,
  isRecordMatcher,
  isNamespaceMatcher,
  isTableMatcher,
  neverCallHit,
  neverClassWordHit,
  neverKnowledgePlace,
  neverNamespaceHit,
  neverNamesIn,
  neverRecordKeys,
  neverRecordMentions,
  neverRecordTablesNamedIn,
  neverRows,
  type NeverHit,
  type NeverMatcher,
  type NeverPlace,
} from "../never/index.js";
import { countAround, lookupGlobal, methodsNamed } from "./api.js";
import { keywordMatches, queryScriptVerdict, MAX_QUERY_SCRIPTS, type QueryBody, type QueryPiece } from "./encoded-query.js";
import type { QueryGrowth, QueryScriptOptions } from "./rules/query-script.js";
import { PARSE_ECMA_VERSION } from "./parse.js";
import { neverTextHits, type NeverTextHit } from "./never-text.js";
import type { PolicyFinding } from "./policy/prerun.js";
import { DANGEROUS_RULES, dangerousRule } from "./rules/dangerous.js";
import { HIDDEN_CHAR_RULE, lineContinuationFinding, valueScriptFinding } from "./rules/hidden.js";
import { kbRule, type AnalyzerKnowledge } from "./rules/kb.js";
import {
  DATA_OWNERS,
  DATA_ROOT_NAMES,
  NEVER_FIX,
  NO_DATA_TRUST,
  RECORD_CLASS_NAMES,
  neverRule,
  type DataTrust,
  type NeverFieldsSink,
  type ValueScriptWrites,
} from "./rules/never.js";
import { runsCode } from "./params-trust.js";
import { mergeTargets, targetsRule, type TargetsSink } from "./rules/targets.js";
import { knowledgeHooks, type KnowledgeHooks } from "./rules/records.js";
import { UNRESOLVED_TABLE_RULE, unresolvedTableRules } from "./rules/unresolved-table.js";
import { unmodeledRule, type UnmodeledReader } from "./rules/unmodeled.js";
import { WRITE_TIER_RULES, writeRule } from "./rules/write.js";
import { createSource } from "./source.js";
import type { AnalyzeOptions, Confidence, Finding, Position, WriteTargets } from "./types.js";
import { readsLikely, walk, type WalkRule } from "./walk.js";

/** The rule of a script the never list cannot read (fallback.ts's ANALYZER_INTERNAL; that module imports this one). */
const ANALYZER_INTERNAL = "ANALYZER-INTERNAL";

/**
 * The rules of tier W and X a value's script is judged by as the script itself is (FIX-266), and the
 * warning that its writes record no rollback: `--allow EXEC-QUERY-SCRIPT` lifts only that the query
 * runs a script. CALL-SCRIPT-INCLUDE (tier R) stays out: B-018's finding already names the call.
 */
const OWN_NEEDS: ReadonlySet<string> = new Set([...WRITE_TIER_RULES.map((r) => r.id), ...DANGEROUS_RULES.filter((r) => r.tier === "X").map((r) => r.id)]);

/** What counts whatever its tier: an unresolved write, and a script in the value's script's own strings that cannot be read. */
const KEPT_RULES: ReadonlySet<string> = new Set([UNRESOLVED_TABLE_RULE, ANALYZER_INTERNAL, HIDDEN_CHAR_RULE]);

/** The findings of an unknown field that make a bulk write on the same record WRITE-UNVERIFIED-FILTER (policy/prerun.ts). */
const UNKNOWN_FIELD_RULES: ReadonlySet<string> = new Set(["KB-UNKNOWN-FIELD", "KB-FIELD-ON-CHILD"]);
const BULK_RULES: ReadonlySet<string> = new Set(["WRITE-BULK", "WRITE-UNFILTERED-BULK"]);

/**
 * What tells two findings of values' scripts apart: one of a rule on a line, for a refusal of a
 * script the never list cannot read once for each fix (`next` reads it), and for a write once for
 * each table and record, as each table needs its own approval (FIX-266).
 */
export function bodyFindingKey(finding: Finding): string {
  const { rule, line, fix, never, table, tables, binding } = finding as PolicyFinding;
  if (rule === ANALYZER_INTERNAL) return `${rule}@${line}@${fix}`;
  if (never || (table === undefined && tables === undefined && binding === undefined)) return `${rule}@${line}`;
  return `${rule}@${line}@${JSON.stringify([table ?? null, tables ?? null, binding ?? null])}`;
}

/** The most scripts of `javascript:` values the never list reads in one script; past it the script is refused. */
export const MAX_QUERY_BODIES = 64;

/** The most characters of such scripts it reads in one script, each counted once; past it the script is refused. */
export const MAX_QUERY_BODY_TEXT = 65_536;

/** The fix of a script the never list cannot read; `next` (verdict.ts) knows the finding by it. */
export const QUERY_BODY_FIX =
  "Write the javascript: value as one call of an allow-listed read-only helper with literal arguments, or compute the value in the script.";

/** The fix of such a script in no value the query parser reads, as prose or markup (review round 2); `next` knows it too. */
export const QUERY_TEXT_FIX =
  "If the string is not a query (a message, markup), reword it so that it does not hold javascript:; in a query, start a term's value with the javascript: of one allow-listed helper call.";

/** The fix of a `javascript:` the text scan cannot read, as in a comment or an E4X literal (review rounds 2 and 3); `next` knows it too. */
export const QUERY_SCAN_FIX =
  "Remove javascript: from comments, regular expressions, templates and other text the scan cannot read as a string literal (an E4X literal), or write the script so that it parses.";

/** The fix of a value B-018 stopped following, past its depth or its alternatives (review round 3); `next` knows it too. */
export const QUERY_UNFOLLOWED_FIX = "Build the query's value with fewer nested calls, variables, parts or alternatives, so the analyzer can follow it.";

/** How the fix of a write in a `javascript:` value's script after the global object may have changed starts (FIX-265). */
const VALUE_GLOBALS_FIX_START = "Leave the global object and the platform's globals as they are";

/**
 * The fix of a write in a `javascript:` value's script after the script, or another value's script
 * of it, may have changed the global object (FIX-265), with where it changes it first; `next`
 * knows the finding by {@link isValueGlobalsFix} and repeats it.
 */
export const valueGlobalsFix = (where: string): string =>
  `${VALUE_GLOBALS_FIX_START} (${where}): write no member of them, assign no name the script does not declare and hand none on, or make the write in the script itself rather than in a javascript: value's script.`;

/** True for the fix of such a write (FIX-265). */
export const isValueGlobalsFix = (fix: string | undefined): boolean => fix?.startsWith(VALUE_GLOBALS_FIX_START) === true;

/** The effects of a write a value's script may make (FIX-265): a record's, a query's, a drop's, a property's, a preference's, an update set's, an attachment's, a job run's, a flow's. */
const WRITE_EFFECTS: ReadonlySet<string> = new Set([
  "WRITE-DML",
  "WRITE-BULK",
  "WRITE-SCHEMA",
  "WRITE-PROPERTY",
  "WRITE-PREFERENCE",
  "WRITE-UPDATESET",
  "WRITE-UPDATESET-ADD",
  "EXEC-ASYNC-JOB",
  "SIDE-ATTACHMENT",
  "SIDE-FLOW",
]);

const writeNames = new Map<string, boolean>();
/** A name of a write method or a writing global, or one that runs code from a string, which may write anything (FIX-265). */
const isWriteName = (name: string): boolean => {
  let known = writeNames.get(name);
  if (known === undefined) {
    known =
      methodsNamed(name).some((entry) => entry.dml || WRITE_EFFECTS.has(entry.rule ?? "")) ||
      lookupGlobal(name).some((entry) => WRITE_EFFECTS.has(entry.rule ?? "")) ||
      runsCode(name);
    writeNames.set(name, known);
  }
  return known;
};

/**
 * True when a value's script may write (FIX-265), as the analyzer reads its names whatever they
 * stand for: it names a write method or a writing global anywhere (as a variable, a member or a
 * key, by a string too), or calls a member by a name computed at run time.
 */
function mayWrite(program: AnyNode): boolean {
  const stack: AnyNode[] = [program];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === "Identifier" && isWriteName(node.name)) return true;
    if (node.type === "MemberExpression" && node.computed) {
      const key = node.property;
      if (key.type === "Literal" && typeof key.value === "string" && isWriteName(key.value)) return true;
    }
    if (node.type === "Property" && node.key.type === "Literal" && typeof node.key.value === "string" && isWriteName(node.key.value)) return true;
    const callee = node.type === "CallExpression" ? node.callee : node.type === "TaggedTemplateExpression" ? node.tag : undefined;
    let at = callee;
    while (at && (at.type === "ChainExpression" || at.type === "ParenthesizedExpression")) at = at.expression;
    if (at?.type === "MemberExpression" && at.computed && at.property.type !== "Literal") return true;
    for (const child of childrenOf(node)) stack.push(child.node);
  }
  return false;
}

/** The name a value's script read whole holds in place of each text built at run time (round 13b), with the text's number and a `_`: one it does not declare. */
const RUNTIME_NAME = "__a4sRunTimeText";
const RUNTIME_NAMES = new RegExp(`(${RUNTIME_NAME}\\d+_)`);

/**
 * The fix of a value's script with text built at run time whose known text can name a never-list
 * target (FIX-156); `next` knows the finding by it.
 */
export const QUERY_RUNTIME_FIX =
  "Build the javascript: value's script from literals alone, or compute the value in the script, so the never list can read the script whole.";

/** The characters of a table's name, and of a property's or a preference's, which may hold `.` and `-` too. */
const TABLE_CHAR = /[A-Za-z0-9_]/;
const PROPERTY_CHAR = /[A-Za-z0-9_.-]/;
/** The characters of a name in code: a global's, a method's. */
const WORD_CHAR = /[A-Za-z0-9_$]/;
const WORD = /[A-Za-z_$][\w$]*/g;

/** A run of name characters that a known part of a script ends or starts with, and whether text built at run time stands before or after it. */
interface NameRun {
  readonly text: string;
  readonly before: boolean;
  readonly after: boolean;
}

/**
 * The run of `char` a text starts with, and the one it ends with, read a character at a time from
 * its edge: linear in the run, where a pattern that ends with `$` tries every start (review round 4).
 */
const headRun = (text: string, char: RegExp): string => {
  let i = 0;
  while (i < text.length && char.test(text.charAt(i))) i++;
  return text.slice(0, i);
};
const tailRun = (text: string, char: RegExp): string => {
  let i = text.length;
  while (i > 0 && char.test(text.charAt(i - 1))) i--;
  return text.slice(i);
};

/**
 * The runs of name characters each known part of a script has next to its text built at run time
 * (FIX-156), by a part's text: `head` its first, `tail` its last, in small letters (the characters
 * are ASCII, so a run keeps its length).
 */
function runsAround(pieces: readonly QueryPiece[], head: (text: string) => string, tail: (text: string) => string): NameRun[] {
  const out: NameRun[] = [];
  pieces.forEach((piece, i) => {
    if (!("text" in piece)) return;
    const before = pieces[i - 1] !== undefined && "hole" in pieces[i - 1]!;
    const after = pieces[i + 1] !== undefined && "hole" in pieces[i + 1]!;
    const first = before ? head(piece.text) : "";
    const last = after ? tail(piece.text) : "";
    if (first !== "" && first.length === piece.text.length) out.push({ text: first, before: true, after });
    else {
      if (first !== "") out.push({ text: first, before: true, after: false });
      if (last !== "") out.push({ text: last, before: false, after: true });
    }
  });
  return out;
}

/**
 * Whether a name that a run spells with text built at run time beside it (`before`, `after`) may
 * be `stem` (`exact`), start with it (`prefix`: a pattern with a trailing `*`) or hold it
 * (`contains`: a class word), where the run supplies at least one of the stem's characters: text
 * built at run time alone names nothing the script spells (spelled.ts).
 */
function spellsAround(run: NameRun, stem: string, mode: "exact" | "prefix" | "contains"): boolean {
  const r = run.text;
  const n = r.length;
  const m = stem.length;
  // The stem placed at `o` relative to the run's first character; past 0 only a class word fits (contains).
  const last = mode === "contains" ? n - 1 : Math.min(0, n - 1);
  for (let o = -(m - 1); o <= last; o++) {
    if ((o < 0 && !run.before) || (o + m > n && !run.after)) continue;
    if (mode === "exact" && o + m < n) continue;
    let fits = true;
    for (let j = Math.max(0, o); j < Math.min(n, o + m); j++) {
      if (r.charCodeAt(j) !== stem.charCodeAt(j - o)) {
        fits = false;
        break;
      }
    }
    if (fits) return true;
  }
  return false;
}

/**
 * The names a script writes or declares as a variable, in any function (FIX-156): in a value's
 * script, which runs with no wrapper around it, a top-level one is the global object's, so a data
 * root, a data owner or a record class written there is replaced for the script around it, where
 * the never rule reads it as the platform's (a name declared in a function is counted too).
 */
function writtenNames(program: AnyNode): Set<string> {
  const out = new Set<string>();
  const target = (node: AnyNode | null | undefined): void => {
    if (!node) return;
    if (node.type === "Identifier") out.add(node.name);
    else if (node.type === "ObjectPattern") for (const p of node.properties) target(p.type === "RestElement" ? p.argument : p.value);
    else if (node.type === "ArrayPattern") for (const e of node.elements) target(e);
    else if (node.type === "AssignmentPattern") target(node.left);
    else if (node.type === "RestElement") target(node.argument);
    else if (node.type === "ParenthesizedExpression") target(node.expression);
  };
  const stack: AnyNode[] = [program];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === "AssignmentExpression") target(node.left);
    else if (node.type === "UpdateExpression") target(node.argument);
    else if (node.type === "VariableDeclarator") target(node.id);
    else if ((node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && node.id) target(node.id);
    else if ((node.type === "ForInStatement" || node.type === "ForOfStatement") && node.left.type !== "VariableDeclaration") target(node.left);
    for (const child of childrenOf(node)) stack.push(child.node);
  }
  return out;
}

/** Whether one of `runs` may spell a name a never-list pattern takes (a trailing `*`: a prefix). */
const spellsPattern = (runs: readonly NameRun[], pattern: string): boolean =>
  runs.some((run) => (pattern.endsWith("*") ? spellsAround(run, pattern.slice(0, -1), "prefix") : spellsAround(run, pattern, "exact")));

/** The parser's error for a script nested deeper than the stack allows (acorn's `catchStackOverflow`): no syntax error. */
const STACK_SPACE = /^Not enough stack space to parse input\b/;

const SHOWN = 80;

/** A script as a message shows it: on one line, at most {@link SHOWN} characters. */
const shown = (body: string): string => {
  const flat = body.replace(/\s+/g, " ").trim();
  return `\`javascript:${flat.length > SHOWN ? `${flat.slice(0, SHOWN - 1)}…` : flat}\``;
};

/** A line's excerpt (a finding's snippet, secrets masked) in a message, cut as `shown` cuts a script (FIX-265). */
const excerpt = (snippet: string): string => {
  const flat = snippet.replace(/\s+/g, " ").trim();
  return `\`${flat.length > SHOWN ? `${flat.slice(0, SHOWN - 1)}…` : flat}\``;
};

const errorMessage = (error: unknown): string => {
  try {
    return error instanceof Error ? `${error.name}: ${error.message.replace(/ \(\d+:\d+\)$/, "")}` : String(error);
  } catch {
    return "unknown error";
  }
};

const PARSE: Options = {
  ecmaVersion: PARSE_ECMA_VERSION,
  sourceType: "script",
  locations: true,
  allowReturnOutsideFunction: true,
  allowHashBang: false,
  allowAwaitOutsideFunction: false,
  allowImportExportEverywhere: false,
  allowSuperOutsideMethod: false,
};

/**
 * Where a text does not parse as a script (FIX-156 review round 10's finding 2): `undefined` where it parses, `end` where
 * the parser stops only at its end (text after it, built at run time, may complete it), else `within`.
 */
export function parseStop(body: string): "end" | "within" | undefined {
  try {
    acornParse(body, PARSE);
    return undefined;
  } catch (error) {
    const at = (error as { pos?: unknown }).pos;
    return error instanceof SyntaxError && typeof at === "number" && at >= body.trimEnd().length ? "end" : "within";
  }
}

/**
 * The text of the script around its `javascript:` values, whose names count as each value's
 * script's own strings: the script's text with every string that holds a `javascript:` left out
 * (`spans`: such a string's place in the text, and the texts it may give), and the text such a
 * string gives before its first `javascript:`. A value's script is judged by its own positions,
 * not again as a string of the script.
 */
export function aroundText(text: string, spans: ReadonlyArray<{ start: number; end: number; texts: readonly string[] }>): string {
  const out: string[] = [];
  let at = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.start > at) out.push(text.slice(at, span.start), " ");
    at = Math.max(at, span.end);
    for (const value of span.texts) {
      const first = keywordMatches(value)[0];
      out.push(" ", first ? value.slice(0, first.start) : value, " ");
    }
  }
  out.push(text.slice(at));
  return out.join("");
}

/** How deep the scripts of `javascript:` values in such scripts are read for what they replace; past it they count as replacing all (FIX-156). */
const MAX_VALUE_SCRIPT_DEPTH = 4;

const REPLACES_ALL: ValueScriptWrites = Object.freeze({ replaced: true, recordClassWritten: true });

/**
 * The ways a value's script is read whole with a name for each text built at run time (FIX-266), the first
 * that parses counts: the name as the text stands, so that it is part of the name or the string it
 * continues; a digit where it continues a number; the name set apart; and the name on its own line, so
 * that a statement may end before it. Where no known text opens the script (`split`, see loneNames), its texts
 * may not be one script, and only the first two are read.
 */
function wholeReadings(pieces: readonly QueryPiece[], split: boolean): string[] {
  const join = (put: (name: string, i: number) => string): string =>
    pieces.map((piece, i) => ("text" in piece ? piece.text : put(`${RUNTIME_NAME}${i}_`, i))).join("");
  const continuesNumber = (i: number): boolean => {
    const before = pieces[i - 1];
    return before !== undefined && "text" in before && /(?:^|[^\w$.])\d[\w.]*$/.test(before.text.slice(-SHOWN));
  };
  const apart = split ? [] : [join((name) => ` ${name} `), join((name) => `\n${name}\n`)];
  return [...new Set([join((name) => name), join((name, i) => (continuesNumber(i) ? "1" : name)), ...apart])];
}

/**
 * Makes each string of a program that holds text built at run time (RUNTIME_NAME) the join it is: its known
 * texts and the names (FIX-266), so that a table, a key, a member's name or a nested value it gives is
 * not read as known. A key it names is a computed one.
 */
function splitRuntimeTexts(program: AnyNode): void {
  type Raw = Record<string, unknown> & { type: string };
  const isNode = (value: unknown): value is Raw => typeof value === "object" && value !== null && typeof (value as Raw).type === "string";
  const at = (node: Raw): Pick<Raw, string> => ({ start: node["start"], end: node["end"], loc: node["loc"] });
  const literal = (node: Raw, value: string): Raw => ({ ...at(node), type: "Literal", value, raw: JSON.stringify(value) });
  const name = (node: Raw, value: string): Raw => ({ ...at(node), type: "Identifier", name: value });
  const replaced = (node: Raw, parent: Raw, key: string): Raw => {
    if (node.type === "Literal" && typeof node["value"] === "string" && node["value"].includes(RUNTIME_NAME)) {
      if (typeof parent["directive"] === "string") return node;
      if (key === "key") parent["computed"] = true;
      // Texts and names by turns; the first text stays, empty too, so that the join is one of strings.
      const [first = "", ...rest] = node["value"].split(RUNTIME_NAMES);
      let out = literal(node, first);
      rest.forEach((part, i) => {
        if (part !== "") out = { ...at(node), type: "BinaryExpression", operator: "+", left: out, right: i % 2 === 0 ? name(node, part) : literal(node, part) };
      });
      return out;
    }
    if (node.type === "Identifier" && key === "key" && parent["shorthand"] !== true && String(node["name"]).includes(RUNTIME_NAME)) parent["computed"] = true;
    // A tagged template's too (`String.raw`), whose tag reads the text as written: `raw` keeps it.
    if (node.type === "TemplateLiteral") {
      const quasis: Raw[] = [];
      const expressions: unknown[] = [];
      (node["quasis"] as Raw[]).forEach((quasi, i) => {
        const text = quasi["value"] as { raw: string; cooked?: string | null };
        const raw = text.raw.split(RUNTIME_NAMES);
        (text.cooked ?? text.raw).split(RUNTIME_NAMES).forEach((part, k) => {
          if (k % 2 === 1) expressions.push(name(quasi, part));
          else quasis.push({ ...at(quasi), type: "TemplateElement", tail: false, value: { raw: raw[k] ?? part, cooked: part } });
        });
        const next = (node["expressions"] as unknown[])[i];
        if (next !== undefined) expressions.push(next);
      });
      quasis.at(-1)!["tail"] = true;
      return { ...node, quasis, expressions };
    }
    return node;
  };
  const stack: Raw[] = [program as unknown as Raw];
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (const [key, value] of Object.entries(node)) {
      if (Array.isArray(value)) {
        value.forEach((item: unknown, i) => {
          if (isNode(item)) stack.push((value[i] = replaced(item, node, key)));
        });
      } else if (isNode(value)) stack.push((node[key] = replaced(value, node, key)) as Raw);
    }
  }
}

/** A name whose call needs a flag (OWN_NEEDS), or that may write (FIX-266). */
const needsFlag = (name: string): boolean =>
  isWriteName(name) || name === "Packages" || [...methodsNamed(name), ...lookupGlobal(name)].some((entry) => OWN_NEEDS.has(entry.rule ?? ""));

/**
 * Whether the known text of a value's script that does not parse whole may write, or run what needs a flag
 * (FIX-266): it names such a call, or a member whose name text built at run time is part of. A call of a
 * computed member, of `constructor`, or a name written with an escape may be any such call.
 */
const mayNeedFlag = (pieces: readonly QueryPiece[]): boolean =>
  pieces.some(
    (piece, i) =>
      "text" in piece &&
      ((piece.text.match(WORD) ?? []).some((word) => word === "constructor" || needsFlag(word)) ||
        /\]\s*\(|\\[ux0-7]/.test(piece.text) ||
        (pieces[i + 1] !== undefined && /\.\s*[\w$]*$/.test(piece.text.slice(-SHOWN)))),
  );

/**
 * What the scripts of `javascript:` values (`bodies`, the texts after the keyword) may replace
 * (FIX-156): each is parsed as the never list reads it and walked by the never rule, which reads
 * what it writes as it reads a script's own (never.ts `trustOf`: a data function or root, a data
 * owner's member, a record class, and what the scripts of its own values write). Such a script
 * runs when its query runs, before the rest of the script, so the whole script trusts what it
 * replaces no longer. One allow-listed helper call replaces nothing, nor does text that does not
 * parse: where the instance may run it as a script, the never list refuses it (`judge`). A failure
 * of the parser or of the walk, or a script past the bounds, may replace anything.
 */
export function valueScriptsReplace(bodies: readonly string[], depth = 0): ValueScriptWrites {
  const list = [...new Set(bodies)].filter((body) => body.trim() !== "" && !queryScriptVerdict(body).ok);
  if (list.length === 0) return { replaced: false, recordClassWritten: false };
  if (depth > MAX_VALUE_SCRIPT_DEPTH || list.length > MAX_QUERY_BODIES || list.reduce((n, body) => n + body.length, 0) > MAX_QUERY_BODY_TEXT)
    return REPLACES_ALL;
  let replaced = false;
  let recordClassWritten = false;
  for (const body of list) {
    let program;
    try {
      program = acornParse(body, PARSE);
    } catch (error) {
      if (error instanceof SyntaxError && !STACK_SPACE.test(error.message)) continue;
      return REPLACES_ALL;
    }
    try {
      const own: NeverFieldsSink = {};
      walk(program, [neverRule({ raw: true, valueScripts: (inner) => valueScriptsReplace(inner, depth + 1) }, own)], { source: createSource(body), raw: true });
      const trust = own.ownTrust?.();
      if (!trust) return REPLACES_ALL;
      replaced ||= !trust.calls || !trust.json;
      recordClassWritten ||= !trust.records;
      // A data root, a data owner or a record class written by its bare name: the global's, here.
      const names = writtenNames(program);
      if ([...names].some((name) => DATA_ROOT_NAMES.has(name) || DATA_OWNERS.has(name))) replaced = true;
      if ([...names].some((name) => RECORD_CLASS_NAMES.has(name))) recordClassWritten = true;
    } catch {
      return REPLACES_ALL;
    }
  }
  return { replaced, recordClassWritten };
}

/** What a value's script tells the rule and the judge that read its own strings (FIX-266). */
export interface NestedReading {
  /** How deep the scripts its strings hold are: 1 for those in a value's script of the script. */
  readonly depth: number;
  /** The text around the value's script, and the words of the whole script: a script inside it may name them too. */
  readonly script?: string;
  readonly words?: ReadonlySet<string>;
  /** The text test's hits of that text, worked out once. */
  readonly hits: () => readonly NeverTextHit[];
  /** What the whole script may still read of such scripts, at any depth: each reading counts. */
  readonly budget: { reads: number; text: number };
  /** What those scripts may do, which the value's script does by running their query (FIX-265). */
  readonly effects: { writes: boolean; changesGlobals: boolean };
}

/** The rules that read a script's strings for `javascript:` values (rules/query-script.ts, which imports this module). */
export interface ValueRules {
  readonly values: (config: QueryScriptOptions) => WalkRule;
  readonly growth: (growth: QueryGrowth, reader: UnmodeledReader) => WalkRule;
}

export interface QueryBodyOptions {
  /** How a value's script's own strings are read: as the script's are (FIX-266). */
  rules: ValueRules;
  /** Set where the values are a value's script's own. */
  nested?: NestedReading;
  /** The text of the script around the strings (see {@link aroundText}): its names count as each value's script's own strings. */
  script?: string;
  /** The words the whole script spells (`api.ts` `textWords`, `programWords`): each value's script names them too (FIX-111's GlideUser, FIX-063's classes). */
  words?: ReadonlySet<string>;
  /** The `--file` texts by parameter (FIX-064). */
  files?: Readonly<Record<string, string>>;
  /** The script runs in a story frame: WRITE-UNRESOLVED-TABLE is a row of the never list there (B-036); outside one it holds. */
  frame?: boolean;
  /** The run is `--raw`'s: no wrapper's `before()` reads the sys_ids a value's script holds (FIX-273), which the never list then refuses. */
  raw?: boolean;
  /** The run records a rollback: WRITE-NO-ROLLBACK does not warn of a value's script either (FIX-266). */
  rollback?: boolean;
  /** Why the knowledge could not be read, as in the script's own code tables (B-259). */
  unread?: AnalyzeOptions["unread"];
  /** The confidence of every finding: `medium` on the text scan, which cannot see the text around a string. */
  confidence?: Confidence;
  /** The run's knowledge: the instance's table hierarchy, for the MFA row's tables (FIX-287). */
  knowledge?: AnalyzerKnowledge;
  /**
   * What the script around the values lets the never rule trust (never.ts `NeverFieldsSink.dataTrust`,
   * the text scan's own): a value's script trusts a data function, `JSON.parse` or a record's type
   * only where that script does (FIX-110). Absent, nothing is trusted.
   */
  trust?: () => DataTrust;
  /**
   * FIX-208: the line of the script's first string literal that holds a line continuation ({@link holdsLineContinuation}):
   * every value's script the never list reads is then refused (rules/hidden.ts `lineContinuationFinding`).
   */
  continued?: number;
}

/**
 * FIX-208, the lead's call of 01:10, 2026-12-17: whether a string literal as written (`raw`) holds a line continuation, a
 * backslash before a line break, whose line break the instance's engine may keep in the value where the analyzer drops it.
 */
export function holdsLineContinuation(raw: string): boolean {
  for (let i = raw.indexOf("\\"); i !== -1 && i < raw.length - 1; i = raw.indexOf("\\", i + 2)) {
    const next = raw.charCodeAt(i + 1);
    if (next === 0x0a || next === 0x0d || next === 0x2028 || next === 0x2029) return true;
  }
  return false;
}

/**
 * A value's script's findings that count: the never list's, WRITE-UNRESOLVED-TABLE's, those of tier W
 * and X with what they need, and the refusals of a script in its own strings that cannot be read
 * (FIX-266). A record's key is kept only where a bulk write on it
 * has a field the knowledge cannot verify, which the policy joins by it, and names the script
 * (`script`), as the keys of two scripts, and of the script around them, may be the same.
 */
function ownFindings(found: readonly Finding[], script: number, lone: ReadonlySet<string>): Finding[] {
  const all = (found as readonly PolicyFinding[]).filter((f) => f.rule !== "EXEC-JAVA" || !lone.has(`${f.line}:${f.column}`));
  const bulk = new Set(all.filter((f) => BULK_RULES.has(f.rule)).map((f) => f.binding));
  const unverified = new Set(all.filter((f) => UNKNOWN_FIELD_RULES.has(f.rule) && f.binding !== undefined && bulk.has(f.binding)).map((f) => f.binding));
  const out: PolicyFinding[] = [];
  for (const { binding, ...finding } of all) {
    const joined = binding !== undefined && unverified.has(binding);
    if (finding.never === true || KEPT_RULES.has(finding.rule) || OWN_NEEDS.has(finding.rule) || (joined && UNKNOWN_FIELD_RULES.has(finding.rule)))
      out.push(joined ? { ...finding, binding: `value${script}:${binding}` } : finding);
  }
  return out;
}

/**
 * Where the script's last statement is a name alone: it runs nothing, and nothing in the script comes
 * after it. `java` there is most often a word of a text the script joins (`java` before `script:`),
 * not a use of a Java class. `split`: the script may start in the middle of such a text, so the name may
 * follow a query's field too (`sys_id=java` before `script:`).
 */
function loneNames(program: { body: readonly AnyNode[] }, split: boolean): Set<string> {
  let last: AnyNode | undefined = program.body.at(-1);
  while (last?.type === "LabeledStatement") last = last.body;
  let value = last?.type === "ExpressionStatement" ? last.expression : undefined;
  if (split && value?.type === "AssignmentExpression") value = value.right;
  return new Set(value?.type === "Identifier" && value.name === "java" ? [`${value.loc!.start.line}:${value.loc!.start.column + 1}`] : []);
}

/** A member of a value's script whose name text built at run time is, or is part of (FIX-266): it may be any method, as `gr[m]()` in the script. */
function runtimeMemberRule(): WalkRule {
  return {
    name: "runtime-member",
    enter: {
      MemberExpression(node, ctx) {
        if (node.computed || node.property.type !== "Identifier" || !node.property.name.includes(RUNTIME_NAME)) return;
        ctx.report({
          rule: "EXEC-DYNAMIC-MEMBER",
          action: "block",
          resolve: "approve",
          line: node.loc!.start.line,
          column: node.loc!.start.column + 1,
          snippet: "",
          message: "it reads a member whose name is built at run time, so the analyzer cannot tell which method it calls.",
          unlock: "--allow EXEC-DYNAMIC-MEMBER",
          confidence: "medium",
        });
      },
    },
  };
}

/** Where a string stands in the script. */
export interface QuerySite extends Position {
  snippet: string;
}

/**
 * What the never list found in one script: its findings (positions in the script's own text) and
 * literal write targets, or why it could not read it (`failed`: not a syntax error, a failure of
 * the parser or of the walk, refused wherever the script stands).
 */
type Judged = (
  | {
      findings: Finding[];
      targets?: WriteTargets;
      /** FIX-265: the script may write; it may change the global object, first where `changesAt` says (its own line). */
      writes: boolean;
      changesGlobals: boolean;
      changesAt?: Position & { snippet: string };
    }
  | { unread: string; failed: boolean; cut?: true }
) & {
  /** FIX-208: META-HIDDEN-CHAR's finding for the script (`valueScriptFinding`), at its own line 1. */
  hidden?: Finding;
};

export interface QueryBodyJudge {
  /** The never list's findings for the scripts of one string at `site`; undefined bodies: more values than B-018 judges. */
  judge(bodies: readonly QueryBody[] | undefined, site: QuerySite): Finding[];
  /** The refusal of a `javascript:` whose script the text scan cannot read (`what`: the text it shows). */
  unread(site: QuerySite, what: string): Finding;
  /** The refusal of a string whose parts B-018 stopped following (`what`: where it stopped, a sentence's start). */
  unfollowed(site: QuerySite, what: string): Finding;
  /**
   * The never list over a value's script that text built at run time is part of (FIX-156):
   * `pieces` from the script's start to where it ends, known texts and text built at run time (a
   * hole's `texts`, which it may hold, count as known). Each known part after text built at run
   * time is judged as code where it parses; and each never-list target the known text names as a
   * whole word, or, with `spelled`, spells with the text built at run time next to it, is a
   * refusal no flag lowers, as that text may complete a write on it when the query runs the script.
   * A known part, and a text it reads by name, is read once a judge: one refusal refuses the whole
   * script (review round 4). Each text gets META-HIDDEN-CHAR's reading too, and a line continuation
   * in the script's strings refuses them (FIX-208).
   */
  runtime(pieces: readonly QueryPiece[], site: QuerySite, spelled: boolean): Finding[];
  /**
   * The never list over the known texts of a query's condition that holds text built at run time
   * (FIX-156 review round 1): each target they name as a whole word, in any order and whatever
   * B-018's bounds, is a refusal no flag lowers, as that text may hold a `javascript:` value whose
   * script they are part of. `groups` hold the texts; a group, and a text, is read once a judge, at
   * the first condition that holds it: one refusal refuses the whole script (review round 4). Each
   * text gets META-HIDDEN-CHAR's reading too, and a line continuation in the script's strings refuses
   * them (FIX-208). With `continued`, the texts are what the script goes on with after a value's
   * script that runs to its string's end (its step 6, value-growth.ts), at that string.
   */
  names(groups: ReadonlyArray<readonly string[]>, site: QuerySite, continued?: boolean): Finding[];
  /** The literal write targets of the scripts judged so far. */
  readonly targets: WriteTargets | undefined;
}

export function queryBodyJudge(options: QueryBodyOptions): QueryBodyJudge {
  const judged = new Map<string, Judged>();
  let text = 0;
  const sink: TargetsSink = {};
  /** What the script around the values lets the never rule trust: nothing where no walk read it. */
  const trust = (): DataTrust => (options.trust ?? (() => NO_DATA_TRUST))();
  /**
   * Where the names the never list reads in known text are read: a story frame's rows, and the instance's table hierarchy
   * as the run's knowledge holds it, as the never rule reads a value's script (FIX-287 beside FIX-156).
   */
  let placeRead: NeverPlace | undefined;
  const namesPlace = (): NeverPlace => (placeRead ??= { ...(options.frame ? { frame: true } : {}), ...neverKnowledgePlace(options.knowledge?.schema) });
  /**
   * FIX-273 beside FIX-156 (round 13b): the sys_ids of known texts of a value's script that text built at run time
   * continues go to `before()` with the targets; on a `--raw` run, which posts none, the first refuses the script, once a
   * judge, under each row of a control's named records.
   */
  let rawKeysRefused = false;
  const keysIn = (texts: readonly string[], site: QuerySite, out: Finding[]): void => {
    const keys = neverRecordKeys(texts);
    if (keys.length === 0) return;
    if (options.raw !== true) {
      sink.targets = mergeTargets(sink.targets, { tables: [], properties: [], recordKeys: keys });
      return;
    }
    if (rawKeysRefused) return;
    rawKeysRefused = true;
    const rules = new Set<string>();
    for (const row of neverRows(namesPlace())) {
      if (!row.match.some(isRecordMatcher) || rules.has(row.rule)) continue;
      rules.add(row.rule);
      out.push({
        rule: row.rule,
        action: "block",
        resolve: "none",
        line: site.line,
        column: site.column,
        snippet: site.snippet,
        message:
          `The script of a javascript: value here holds text built at run time, and its known text holds a sys_id (${keys[0]}), on a --raw run, ` +
          "which posts no before() to read which record it is: that text may complete a write that chooses a control's named record by it, so no flag sends the script.",
        fix: QUERY_RUNTIME_FIX,
        never: true,
        ...(options.confidence ? { confidence: options.confidence } : {}),
      });
    }
  };
  /**
   * FIX-265: the values' scripts judged so far that may change the global object (the line of their
   * string, and their first change's excerpt), and those that may write (the line of their string),
   * by their text. Each holds another, whichever comes first, as the instance runs them when it runs
   * their queries, in an order the analyzer does not follow; a script judged again (another string,
   * another site) is no other script.
   */
  const changing = new Map<string, { line: number; excerpt: string }>();
  const writing = new Map<string, number>();
  const another = <T>(scripts: ReadonlyMap<string, T>, body: string): T | undefined => {
    for (const [text, value] of scripts) if (text !== body) return value;
    return undefined;
  };
  /**
   * FIX-265 beside FIX-156, whose readings judge a value's script at more sites: the writers' scripts a changer's has
   * held, by the two texts, so that a changer judged again after it held a writer holds it no second time (each pair
   * holds once, whichever comes first).
   */
  const heldPairs = new Set<string>();
  const firstOther = (scripts: ReadonlyMap<string, unknown>, body: string): string | undefined => {
    for (const text of scripts.keys()) if (text !== body) return text;
    return undefined;
  };
  /**
   * The refusal of a write in a value's script where the script, or another value's script of it,
   * may have changed the global object (FIX-265): FIX-159's write on a table the analyzer cannot
   * resolve, held whatever the flags, and the frame's row in a story frame. `where` names the change.
   */
  const globalsHold = (message: string, where: string): Finding => ({
    rule: UNRESOLVED_TABLE_RULE,
    action: "block",
    resolve: options.frame ? "approve" : "none",
    line: 1,
    column: 0,
    snippet: "",
    message,
    fix: options.frame ? NEVER_FIX : valueGlobalsFix(where),
    ...(options.frame ? { unlock: `--allow ${UNRESOLVED_TABLE_RULE}` } : {}),
  });
  /** What the never list has read by name, and the known parts it has read as code, each once (review round 4). */
  const groupsRead = new WeakSet<readonly string[]>();
  const namesRead = new Set<string>();
  const partsRead = new Map<string, boolean>();
  /**
   * The known parts read as code, and their characters, against the never list's bound; the values' scripts read whole, against
   * one of the same size (FIX-266), so that a value's whole reading takes none of its parts'; whether either stopped (finding 3).
   */
  const partsJudged = { reads: 0, text: 0 };
  const wholesJudged = { reads: 0, text: 0 };
  let partsCut = false;
  /**
   * FIX-208 beside FIX-156: each text the never list reads by name or as a value's known part gets
   * META-HIDDEN-CHAR's reading too, as the text scan reads a script (the wider reading), once, and in
   * a script whose string literal holds a line continuation they are refused, once.
   */
  const groupsChecked = new WeakSet<readonly string[]>();
  const hiddenChecked = new Set<string>();
  const hiddenFound = new Set<string>();
  let continuationRefused = false;
  const hiddenIn = (groups: ReadonlyArray<readonly string[]>, site: QuerySite, out: Finding[]): void => {
    if (options.continued !== undefined && !continuationRefused) {
      continuationRefused = true;
      out.push({ ...lineContinuationFinding(options.continued), line: site.line, column: site.column, snippet: site.snippet });
    }
    for (const group of groups) {
      if (groupsChecked.has(group)) continue;
      groupsChecked.add(group);
      for (const t of group) {
        if (hiddenChecked.has(t)) continue;
        hiddenChecked.add(t);
        const { hidden } = hiddenOf(t);
        if (!hidden) continue;
        hiddenFound.add(t);
        out.push({ ...hidden, line: site.line, column: site.column, snippet: site.snippet });
      }
    }
  };
  /** The texts of `groups` not read by name yet, which are read now. */
  const unread = (groups: ReadonlyArray<readonly string[]>): string[] => {
    const out: string[] = [];
    for (const group of groups) {
      if (groupsRead.has(group)) continue;
      groupsRead.add(group);
      for (const t of group) {
        if (namesRead.has(t)) continue;
        namesRead.add(t);
        out.push(t);
      }
    }
    return out;
  };
  /** A part's first and last run of `char`, in small letters, worked out once a text. */
  const edgeRuns = (char: RegExp): [(t: string) => string, (t: string) => string] => {
    const heads = new Map<string, string>();
    const tails = new Map<string, string>();
    const cached = (memo: Map<string, string>, t: string, run: (t: string, char: RegExp) => string): string => {
      let out = memo.get(t);
      if (out === undefined) memo.set(t, (out = run(t, char).toLowerCase()));
      return out;
    };
    return [(t) => cached(heads, t, headRun), (t) => cached(tails, t, tailRun)];
  };
  const tableRuns = edgeRuns(TABLE_CHAR);
  const propertyRuns = edgeRuns(PROPERTY_CHAR);
  const codeRuns = edgeRuns(WORD_CHAR);
  /** The runs not read yet, by their kind, their text and the sides text built at run time stands on, which are read now. */
  const runsRead = new Map<string, Set<string>>();
  const freshRuns = (kind: string, runs: readonly NameRun[]): NameRun[] =>
    runs.filter((run) => {
      const key = `${kind}${run.before ? "<" : ""}${run.after ? ">" : ""}`;
      let seen = runsRead.get(key);
      if (!seen) runsRead.set(key, (seen = new Set()));
      if (seen.has(run.text)) return false;
      seen.add(run.text);
      return true;
    });

  /** FIX-208: META-HIDDEN-CHAR over the script, parsed (from `createSource(body).text`) or, without `program`, as the text scan reads it. */
  const hiddenOf = (body: string, program?: ReturnType<typeof acornParse>, comments: Comment[] = []): Pick<Judged, "hidden"> => {
    const finding = valueScriptFinding(body, program ? { program, comments } : undefined);
    return finding ? { hidden: finding } : {};
  };

  /**
   * The text test's hits of the script around the values and of the --file texts, which every script the judge reads
   * would read again: worked out once (FIX-156 review round 12's finding 3).
   */
  let aroundHitsRead: readonly NeverTextHit[] | undefined;
  const aroundHits = (): readonly NeverTextHit[] =>
    (aroundHitsRead ??= options.nested
      ? [...options.nested.hits(), ...neverTextHits(options.script !== undefined ? [options.script] : [])]
      : neverTextHits([...Object.values(options.files ?? {}), ...(options.script !== undefined ? [options.script] : [])]));
  /** The text around a value's script: of the script that holds it, and of those around that one. */
  const around = [options.nested?.script, options.script].filter((part) => part !== undefined).join("\n");
  const aroundOption = options.script !== undefined || options.nested?.script !== undefined ? { around } : {};

  const hooks: KnowledgeHooks = {
    ...(options.knowledge ? knowledgeHooks(options.knowledge) : {}),
    ...(options.unread ? { hasScriptField: () => options.unread! } : {}),
  };
  /** How many scripts were read: it tells the records of one from another's. */
  let reads = 0;
  /** What the scripts inside the values' scripts may read in all (FIX-266): one count for the whole script. */
  const budget = options.nested?.budget ?? { reads: 0, text: 0 };
  /** Whether one more script inside a value's script is within the bound; it counts then. */
  const withinBudget = (length: number): boolean => {
    if (options.nested!.depth > MAX_VALUE_SCRIPT_DEPTH || budget.reads >= MAX_QUERY_BODIES || budget.text + length > MAX_QUERY_BODY_TEXT) return false;
    budget.reads++;
    budget.text += length;
    return true;
  };
  /** What a script inside a value's script does, that value's script does (FIX-265). */
  const passOn = (result: Extract<Judged, { findings: Finding[] }>): void => {
    if (!options.nested) return;
    options.nested.effects.writes ||= result.writes;
    options.nested.effects.changesGlobals ||= result.changesGlobals;
  };

  /** `bound`: where a script that parses is read only while it holds (the known parts of `runtime`); past it, unread and `cut`. `split`: see loneNames. */
  const read = (body: string, bound?: () => boolean, split = false): Judged => {
    // The script as the analyzer reads a script's text (a leading U+FEFF and CRLF normalized), so that the positions
    // of its program are those META-HIDDEN-CHAR reads (FIX-208).
    const source = createSource(body);
    let program;
    const comments: Comment[] = [];
    try {
      program = acornParse(source.text, { ...PARSE, onComment: comments });
      if (options.words) countAround(program, options.words);
    } catch (error) {
      // A syntax error is text the instance's engine may still read (Rhino's syntax is not
      // ES2022's); any other error, as a stack overflow on deep nesting, which the parser reports
      // as a syntax error of its own, is the never list's failure (review round 1).
      if (error instanceof SyntaxError && !STACK_SPACE.test(error.message))
        return { unread: `it does not parse (${errorMessage(error)})`, failed: false, ...hiddenOf(body) };
      return { unread: `the parser failed on it (${errorMessage(error)})`, failed: true, ...hiddenOf(body) };
    }
    if (bound && !bound()) return { unread: "past the never list's bound", failed: true, cut: true };
    const hidden = hiddenOf(body, program, comments);
    try {
      if (body.includes(RUNTIME_NAME)) splitRuntimeTexts(program);
      const own: TargetsSink = {};
      const nested: NestedReading = {
        depth: (options.nested?.depth ?? 0) + 1,
        ...(aroundOption.around !== undefined ? { script: aroundOption.around } : {}),
        ...(options.words ? { words: options.words } : {}),
        hits: aroundHits,
        budget,
        effects: { writes: false, changesGlobals: false },
      };
      /** The rules that read the script's own strings, as the script's are read (FIX-266): what they trust, and what they leave. */
      const valueRules = (
        trusted: () => DataTrust,
        targets: TargetsSink,
        runtime?: { values?: true },
      ): { values: WalkRule; reader: UnmodeledReader; growth: WalkRule } => {
        const growth: QueryGrowth = {};
        const reader: UnmodeledReader = {};
        const values = options.rules.values({
          ...(options.files ? { files: options.files } : {}),
          ...(options.frame ? { frame: true } : {}),
          ...(options.knowledge ? { knowledge: options.knowledge } : {}),
          ...(options.raw ? { raw: true } : {}),
          ...(options.rollback ? { rollback: true } : {}),
          ...(options.unread ? { unread: options.unread } : {}),
          ...(runtime ? { runtime } : {}),
          targets,
          trust: trusted,
          growth,
          nested,
        });
        return { values, reader, growth: options.rules.growth(growth, reader) };
      };
      const inner: TargetsSink = {};
      const runtime: { values?: true } = {};
      const strings = valueRules(() => own.dataTrust?.() ?? NO_DATA_TRUST, inner, runtime);
      const neverOptions = {
        ...(options.files ? { files: options.files } : {}),
        ...aroundOption,
        ...(options.knowledge ? { knowledge: options.knowledge } : {}),
        ...(options.frame ? { frame: true } : {}),
        raw: true,
        // It runs inside the run, after the wrapper's before() when there is one (FIX-273).
        before: options.raw !== true,
        trust,
        valueScripts: (bodies: readonly string[]) => valueScriptsReplace(bodies, 1),
      };
      const rules = [
        // No wrapper's function is around the value's script: its top-level names are the global object's, as with --raw.
        // The never rule leaves in `own` the fields it counts as set, which targetsRule, after it, reads (FIX-062).
        neverRule(neverOptions, own),
        strings.values,
        targetsRule(own, options.knowledge),
        // A write or a drop on a table the value's script computes is FIX-159's, refused whatever the flags: `--allow
        // EXEC-QUERY-SCRIPT` lifts B-018's finding only (FIX-154). With no wrapper around it, no `A4S.params` names one.
        ...unresolvedTableRules({ raw: true, ...(options.frame ? { frame: true } : {}) }),
        // A form of the class in it, and its text, the script's around it and the --file texts, naming a target (FIX-152).
        unmodeledRule({
          raw: true,
          ...(options.files ? { files: options.files } : {}),
          ...aroundOption,
          aroundHits,
          reader: strings.reader,
        }),
        strings.growth,
        // Its writes need what the same writes in the script need, whatever lets the query run it (FIX-266).
        writeRule({ ...(options.rollback ? { rollback: true } : {}), ...hooks }),
        dangerousRule(hooks.hasScriptField ? { hasScriptField: hooks.hasScriptField } : {}),
        ...(options.knowledge ? [readsLikely(kbRule(options.knowledge, { raw: true, write: true }))] : []),
        ...(body.includes(RUNTIME_NAME) ? [runtimeMemberRule()] : []),
      ];
      const findings = ownFindings(walk(program, rules, { source, raw: true }).findings, reads++, loneNames(program, split));
      let targets = mergeTargets(own.targets, inner.targets);
      // Text built at run time in one of its own values may replace any of its code (index.ts reads the script again so).
      if (runtime.values) {
        const again: TargetsSink = {};
        const distrusted = valueRules(() => NO_DATA_TRUST, again);
        const more = walk(
          program,
          [
            neverRule({ ...neverOptions, distrust: true }),
            distrusted.values,
            unmodeledRule({ raw: true, ...(options.files ? { files: options.files } : {}), reader: distrusted.reader, readerOnly: true }),
            distrusted.growth,
          ],
          { source, raw: true },
        ).findings;
        findings.push(...more.filter((f) => f.never === true).map(({ ...finding }: PolicyFinding) => (delete finding.binding, finding)));
        targets = mergeTargets(targets, again.targets);
      }
      // FIX-265: what the script may write, and whether it may itself change the global object, which another such script reads.
      const valueTrust = own.dataTrust?.() ?? NO_DATA_TRUST;
      const changesGlobals = (trust().globals && !valueTrust.globals) || nested.effects.changesGlobals;
      const facts = {
        writes: mayWrite(program) || nested.effects.writes,
        changesGlobals,
        ...(changesGlobals && valueTrust.globalsAt ? { changesAt: valueTrust.globalsAt } : {}),
      };
      return targets ? { findings, targets, ...facts, ...hidden } : { findings, ...facts, ...hidden };
    } catch (error) {
      return { unread: `the never list failed on it (${errorMessage(error)}; a bug in ai-4-snow)`, failed: true, ...hidden };
    }
  };

  const refusal = (site: QuerySite, message: string, fix = QUERY_BODY_FIX): Finding => ({
    rule: ANALYZER_INTERNAL,
    action: "block",
    resolve: "none",
    line: site.line,
    column: site.column,
    snippet: site.snippet,
    message,
    fix,
    ...(options.confidence ? { confidence: options.confidence } : {}),
  });

  /** The refusal of a script inside a value's script past the bound (FIX-266). */
  const nestedRefusal = (site: QuerySite, body: string): Finding =>
    refusal(
      site,
      `The script of the javascript: value ${shown(body)} inside a javascript: value's script is past what the never list reads of such scripts ` +
        `(${MAX_QUERY_BODIES} readings of ${MAX_QUERY_BODY_TEXT} characters in all, ${MAX_VALUE_SCRIPT_DEPTH} deep), so it cannot tell what it writes, and no flag sends the script.`,
    );

  return {
    judge(bodies, site) {
      if (bodies === undefined) {
        return [
          refusal(
            site,
            `A string holds more than ${MAX_QUERY_SCRIPTS} javascript: values, so the never list does not read the scripts the instance runs when a query runs them, and no flag sends the script.`,
          ),
        ];
      }
      const out: Finding[] = [];
      // Certain, whatever the never list makes of the script: the string's place in the script.
      const atSite = (hidden: Finding): Finding => ({ ...hidden, line: site.line, column: site.column, snippet: site.snippet });
      for (const { body, runs, open, unparsed } of bodies) {
        if (body.trim() === "" || queryScriptVerdict(body).ok) {
          // The never list does not read it. FIX-208: a blank script may still hold a U+FEFF, which META-HIDDEN-CHAR
          // refuses as in any script; an allow-listed call holds no hidden character (encoded-query.ts), and a line
          // break kept inside one makes the same call, a call that fails, or a call by the tail of its name.
          const { hidden } = hiddenOf(body);
          if (hidden) out.push(atSite(hidden));
          continue;
        }
        // FIX-208: the engine may keep a string's line continuation as a line break the analyzer drops.
        if (options.continued !== undefined && runs) out.push(atSite(lineContinuationFinding(options.continued)));
        let result = judged.get(body);
        if (!result) {
          if (options.nested ? !withinBudget(body.length) : judged.size >= MAX_QUERY_BODIES || text + body.length > MAX_QUERY_BODY_TEXT) {
            if (options.nested) {
              out.push(nestedRefusal(site, body));
              break;
            }
            out.push(
              refusal(
                site,
                `The script holds more javascript: values in strings than the never list reads (${MAX_QUERY_BODIES} scripts of ${MAX_QUERY_BODY_TEXT} characters in all), ` +
                  `so it cannot tell what ${shown(body)} writes when a query runs it, and no flag sends the script.`,
              ),
            );
            break;
          }
          text += body.length;
          result = read(body);
          judged.set(body, result);
          if ("targets" in result) sink.targets = mergeTargets(sink.targets, result.targets);
        }
        if (result.hidden) out.push(atSite(result.hidden));
        if ("unread" in result) {
          // Text that does not parse runs nothing where B-018's model runs no script (mid-value),
          // and text built at run time may complete an open one; a failure is refused anywhere.
          if (unparsed && (result.failed || (runs && !open))) {
            out.push(
              refusal(
                site,
                `The script of ${shown(body)}, where the query parser reads no value (a term it cannot read, a related query, ORDERBY, or text that is no query), ` +
                  `cannot be read by the never list: ${result.unread}. If the string reaches a query, the instance may run it, so no flag sends the script.`,
                QUERY_TEXT_FIX,
              ),
            );
          } else if (result.failed || (runs && !open)) {
            out.push(
              refusal(
                site,
                `The script of the javascript: value ${shown(body)} cannot be read by the never list: ${result.unread}. ` +
                  (runs ? "The instance runs it when the query runs, so no flag sends the script." : "No flag sends the script."),
              ),
            );
          }
          continue;
        }
        passOn(result);
        const held: Finding[] = [];
        // FIX-265: where the script, or another value's script of it, may have changed the global object first, named
        // by its line. What the value's own script does to it stays its own walk's, as a script's own does (FIX-154).
        const trusted = trust();
        const changer = trusted.globals ? another(changing, body) : undefined;
        const writer = another(writing, body);
        const ownChange = result.changesAt ? excerpt(result.changesAt.snippet) : shown(body);
        if (result.writes && (!trusted.globals || changer)) {
          // Who changes it first, and where: the script around it (its line and excerpt), or another value's script (its string's line).
          const [who, where] = changer
            ? [
                `the javascript: value's script at line ${changer.line} (${changer.excerpt})`,
                `the javascript: value's script at line ${changer.line} changes them: ${changer.excerpt}`,
              ]
            : trusted.globalsAt
              ? [
                  `the script around it, at line ${trusted.globalsAt.line} (${excerpt(trusted.globalsAt.snippet)}),`,
                  `the script changes them first at line ${trusted.globalsAt.line}: ${excerpt(trusted.globalsAt.snippet)}`,
                ]
              : ["the script around it, which the analyzer did not read,", "the analyzer did not read the script around it"];
          if (changer) heldPairs.add(`${firstOther(changing, body)}\0${body}`);
          held.push(
            globalsHold(
              `it writes, and ${who} may change the global object or a platform global before the query runs, ` +
                "so a name it reads may stand for another, and the analyzer cannot tell which table its write changes.",
              where,
            ),
          );
        } else if (result.changesGlobals && writer !== undefined && !heldPairs.has(`${body}\0${firstOther(writing, body)}`)) {
          held.push(
            globalsHold(
              `it may change the global object or a platform global (${ownChange}), which the javascript: value's script at line ${writer} reads before it writes, ` +
                "so the analyzer cannot tell which table that write changes.",
              `this javascript: value's script changes them: ${ownChange}`,
            ),
          );
        }
        if (result.changesGlobals && !changing.has(body)) changing.set(body, { line: site.line, excerpt: ownChange });
        if (result.writes && !writing.has(body)) writing.set(body, site.line);
        for (const finding of [...result.findings, ...held]) {
          out.push({
            ...finding,
            line: site.line,
            column: site.column,
            snippet: site.snippet,
            message: `In the script of the javascript: value ${shown(body)}, which the instance runs when the query runs: ${finding.message}`,
            ...(options.confidence ? { confidence: options.confidence } : {}),
          });
        }
      }
      return out;
    },
    unread(site, what) {
      return refusal(
        site,
        `${what} is outside a string literal the text scan reads (in a comment, a regular expression, a template, an E4X literal, a literal it misread), so the never list cannot read the script it may hold, and no flag sends the script.`,
        QUERY_SCAN_FIX,
      );
    },
    unfollowed(site, what) {
      return refusal(
        site,
        `${what}, so the never list cannot read the scripts of its javascript: values whole, and no flag sends the script.`,
        QUERY_UNFOLLOWED_FIX,
      );
    },
    runtime(pieces, site, spelled) {
      const out: Finding[] = [];
      // No known text opens the script: the strings only may join to a `javascript:`, so their texts may stand before it (loneNames).
      const mayStartWithin = !spelled || (pieces[0] !== undefined && !("text" in pieces[0]));
      const groups = pieces.map((piece) => ("text" in piece ? [piece.text] : (piece.texts ?? [])));
      hiddenIn(groups, site, out);
      const texts = unread(groups);
      let body: string | undefined;
      const shownBody = (): string => shown((body ??= pieces.map((piece) => ("text" in piece ? piece.text : "…")).join("")));
      // The known parts after text built at run time, read as code where they parse, each once, within the never list's
      // bound of the scripts it reads: past it the script is refused unread (FIX-156 review round 12's finding 3).
      // Gives whether it was read: false where it does not parse.
      const readPart = (text: string, where: () => string, judgedSoFar = partsJudged): boolean => {
        if (partsRead.has(text)) return partsRead.get(text)!;
        if (partsCut) return true;
        partsRead.set(text, true);
        if (text.trim() === "") return true;
        const result = read(
          text,
          () => {
            if (options.nested) return withinBudget(text.length);
            if (judgedSoFar.reads >= MAX_QUERY_BODIES || judgedSoFar.text + text.length > MAX_QUERY_BODY_TEXT) return false;
            judgedSoFar.reads++;
            judgedSoFar.text += text.length;
            return true;
          },
          mayStartWithin,
        );
        if ("cut" in result) {
          partsCut = true;
          if (options.nested) {
            out.push(nestedRefusal(site, text));
            return true;
          }
          out.push(
            refusal(
              site,
              `The script holds more known parts of javascript: values' scripts after text built at run time than the never list reads (${MAX_QUERY_BODIES} parts that parse, ` +
                `of ${MAX_QUERY_BODY_TEXT} characters in all), so it cannot tell what they write when a query runs them, and no flag sends the script.`,
              QUERY_UNFOLLOWED_FIX,
            ),
          );
          return true;
        }
        // FIX-208: what META-HIDDEN-CHAR finds in the part as parsed, where the wider reading found nothing.
        if (result.hidden && !hiddenFound.has(text)) out.push({ ...result.hidden, line: site.line, column: site.column, snippet: site.snippet });
        if ("unread" in result) {
          if (result.failed) {
            out.push(
              refusal(
                site,
                `The known part ${shown(text)} of a javascript: value's script cannot be read by the never list: ${result.unread}. No flag sends the script.`,
              ),
            );
          }
          partsRead.set(text, result.failed);
          return result.failed;
        }
        passOn(result);
        if (result.targets) sink.targets = mergeTargets(sink.targets, result.targets);
        for (const finding of result.findings) {
          out.push({
            ...finding,
            line: site.line,
            column: site.column,
            snippet: site.snippet,
            message: `${where()}: ${finding.message}`,
            ...(options.confidence ? { confidence: options.confidence } : {}),
          });
        }
        return true;
      };
      pieces.forEach((piece, i) => {
        if (!("text" in piece) || i === 0) return;
        readPart(
          piece.text,
          () => `In the known part ${shown(piece.text)} of the script of the javascript: value ${shownBody()}, after text built at run time`,
        );
      });
      // FIX-273 beside FIX-156 (round 13b, the lane lead's call of 11:16, 2026-12-18): the value's script is read whole too,
      // each text built at run time in it as one name the script does not declare, by the never rule as it reads a script's
      // own code, so what the known parts alone hide where they do not parse counts: a record a filter chooses by a part of
      // a key, a sys_id `before()` reads, a write of a table the script computes (FIX-159). Within a bound of its own; its
      // findings come after the targets the known text names, which give the fix of a value built at run time.
      const wholeFrom = out.length;
      if (pieces.some((piece) => !("text" in piece))) {
        const where = (): string =>
          `In the script of the javascript: value ${shownBody()}, read whole with each text built at run time in it as a name it does not declare`;
        // FIX-266: where no reading parses, the text built at run time may complete a script whose known text writes.
        if (!wholeReadings(pieces, mayStartWithin).some((whole) => readPart(whole, where, wholesJudged)) && !mayStartWithin && mayNeedFlag(pieces)) {
          out.push(
            refusal(
              site,
              `The script of the javascript: value ${shownBody()} holds text built at run time and does not parse without it, and its known text may write or run code, ` +
                "so the analyzer cannot tell what it does when a query runs it, and no flag sends the script.",
              QUERY_RUNTIME_FIX,
            ),
          );
        }
      }
      const wholeFindings = out.splice(wholeFrom);
      // And the sys_ids its known text holds, by one of which that text may complete a write that chooses a control's named
      // record: they go to before(), which reads which records they are, as FIX-273 hands a script's own (none on a --raw
      // run, which posts no before(), so that refuses the script).
      keysIn(texts, site, out);
      // The targets the known text names, or spells with the text built at run time beside it.
      const place = namesPlace();
      const hits = namedHits(texts, place);
      if (spelled) {
        const tables = freshRuns("table", runsAround(pieces, ...tableRuns));
        const properties = freshRuns("property", runsAround(pieces, ...propertyRuns));
        const code = freshRuns("code", runsAround(pieces, ...codeRuns));
        // A call's class, or a method of every receiver's (`*.setcurrentapplication*`).
        const callSpelled = (call: string): boolean => {
          const dot = call.lastIndexOf(".");
          const cls = call.slice(0, dot);
          return cls === "*" ? spellsPattern(code, call.slice(dot + 1)) : spellsPattern(code, cls);
        };
        for (const row of neverRows(place)) {
          for (const matcher of row.match) {
            const pattern = isTableMatcher(matcher)
              ? matcher.tables.find((p) => spellsPattern(tables, p))
              : isPropertyMatcher(matcher)
                ? matcher.properties.find((p) => spellsPattern(properties, p))
                : isPreferenceMatcher(matcher)
                  ? matcher.preferences.find((p) => spellsPattern(properties, p))
                  : isCallMatcher(matcher)
                    ? matcher.calls.find(callSpelled)
                    : isClassMatcher(matcher)
                      ? matcher.classWords.find((word) => code.some((run) => spellsAround(run, word, "contains")))
                      : isRecordMatcher(matcher)
                        ? matcher.recordTables.find((p) => spellsPattern(tables, p))
                        : isNamespaceMatcher(matcher)
                          ? matcher.namespaces.find((p) => spellsPattern(code, p))
                          : undefined;
            if (pattern !== undefined) hits.push({ row, matcher, pattern });
          }
        }
      }
      const rules = new Set<string>();
      for (const hit of hits) {
        if (rules.has(hit.row.rule)) continue;
        rules.add(hit.row.rule);
        out.push({
          rule: hit.row.rule,
          action: "block",
          resolve: "none",
          line: site.line,
          column: site.column,
          snippet: site.snippet,
          message:
            `The script of the javascript: value ${shownBody()} holds text built at run time, and its known text names \`${hit.pattern}\` (${hit.row.rule}): ` +
            "the text built at run time may complete a write of the never list on it when the query runs the script, so no flag sends the script.",
          fix: QUERY_RUNTIME_FIX,
          never: true,
          ...(options.confidence ? { confidence: options.confidence } : {}),
        });
      }
      out.push(...wholeFindings);
      return out;
    },
    names(groups, site, continued = false) {
      const out: Finding[] = [];
      hiddenIn(groups, site, out);
      const rules = new Set<string>();
      const texts = unread(groups);
      // What a value's script goes on into (step 6): its sys_ids too (round 13b).
      if (continued) keysIn(texts, site, out);
      for (const hit of namedHits(texts, namesPlace())) {
        if (rules.has(hit.row.rule)) continue;
        rules.add(hit.row.rule);
        out.push({
          rule: hit.row.rule,
          action: "block",
          resolve: "none",
          line: site.line,
          column: site.column,
          snippet: site.snippet,
          message: continued
            ? `The script of a javascript: value here runs to the end of its string, and the script goes on with it into what it appends or joins to it ` +
              `(a variable it grows, a member it appends to, a list it joins), whose known text names \`${hit.pattern}\` (${hit.row.rule}): ` +
              "that text may complete a write of the never list in the value's script when the query runs it, so no flag sends the script."
            : `A query's condition holds text built at run time, which may hold a javascript: value, and its known text names \`${hit.pattern}\` (${hit.row.rule}): ` +
              "the text built at run time may make that text a write of the never list when the query runs it, so no flag sends the script.",
          fix: QUERY_RUNTIME_FIX,
          never: true,
          ...(options.confidence ? { confidence: options.confidence } : {}),
        });
      }
      return out;
    },
    get targets() {
      return sink.targets;
    },
  };
}

/** The never-list targets that known texts name as whole words: tables, properties, preferences, a class's calls, a method of every receiver, a class word (FIX-156); in a story frame the frame's calls too (B-947). */
function namedHits(texts: readonly string[], place: NeverPlace): Array<NeverHit<NeverMatcher>> {
  const named = neverNamesIn(texts, place);
  const hits: Array<NeverHit<NeverMatcher>> = [
    ...named.tables,
    ...named.properties,
    ...named.preferences,
    ...named.calls,
    // A table of a control's named records, and such a record's name (FIX-273 beside FIX-156): text built at run time
    // may complete a write that chooses one of those records by a key it holds then.
    ...neverRecordTablesNamedIn(texts, place),
    ...neverRecordMentions(texts, place),
  ];
  for (const word of new Set(texts.flatMap((text) => text.match(WORD) ?? []))) {
    const call = neverCallHit(undefined, word, place);
    if (call) hits.push(call);
    const cls = neverClassWordHit(word, place);
    if (cls) hits.push(cls);
    const namespace = neverNamespaceHit(word, place);
    if (namespace) hits.push(namespace);
  }
  return hits;
}
