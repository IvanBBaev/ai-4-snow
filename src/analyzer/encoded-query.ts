// Parser for ServiceNow encoded queries (`active=true^priority<=2^ORstate=1^NQ…`), and the judge
// of their `javascript:` values (B-018, at the end of this file).
// Pure: no I/O. Every position is a UTF-16 offset into the query string, [start, end),
// so a caller can add the offset of the string literal that holds the query.

import { parse as acornParse, type AnyNode, type Program } from "../../vendor/acorn/acorn.mjs";
import { ENCODED_QUERY_OPERATORS, FIELD_VALUE_OPERATORS } from "../mask/query-operators.js";
import { codeAlias, hiddenCharacters, supplementaryCharacters } from "../untrusted.js";
import queryScriptData from "./data/query-script.json" with { type: "json" };

export { ENCODED_QUERY_OPERATORS, FIELD_VALUE_OPERATORS };

export type FieldRole = "condition" | "value" | "orderBy" | "groupBy";

export interface FieldRef {
  /** The field as written, including any dot-walk (`caller_id.name`). */
  name: string;
  /** `name` split on dots: the first element is on the queried table. */
  path: string[];
  role: FieldRole;
  start: number;
  end: number;
}

export type TermKind = "condition" | "text" | "related";

export interface QueryTerm {
  kind: TermKind;
  /** True when joined to the previous term with `^OR`. */
  or: boolean;
  start: number;
  end: number;
  field?: FieldRef;
  operator?: string;
  /** The value with `^^` unescaped. */
  value?: string;
  valueStart?: number;
  valueEnd?: number;
  /** The value contains `javascript:`: it is evaluated on the instance; {@link queryScripts} judges it. */
  script: boolean;
  /** For field-comparison operators (`SAMEAS`, `GT_FIELD`, `MORETHAN`, …): the other field. */
  valueField?: FieldRef;
}

export interface QueryGroup {
  start: number;
  end: number;
  terms: QueryTerm[];
}

export interface OrderTerm {
  field: FieldRef;
  descending: boolean;
  start: number;
  end: number;
}

export type QueryErrorCode =
  "dangling-or" | "empty-query" | "missing-field" | "invalid-field" | "unknown-operator" | "double-equals" | "logical-operator" | "unclosed-related";

export interface QueryError {
  code: QueryErrorCode;
  message: string;
  start: number;
  end: number;
}

export interface EncodedQuery {
  /** Groups joined by `^NQ` (an OR of whole queries). */
  groups: QueryGroup[];
  orderBy: OrderTerm[];
  groupBy: FieldRef[];
  /** Every field reference in source order: conditions, compared fields, ORDERBY, GROUPBY. */
  fields: FieldRef[];
  /**
   * The field of a condition, an ORDERBY or a GROUPBY written with a character outside [a-z0-9_.]
   * (a label, `Assignment group`, or capitals, `Priority`): no field has such a name, so the term
   * is a certain miss and no parse error (FIX-034).
   */
  labels: FieldRef[];
  errors: QueryError[];
}

const OPERATORS_LONGEST_FIRST = [...ENCODED_QUERY_OPERATORS].sort((a, b) => b.length - a.length);

const FIELD = /^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/;
const FIELD_RUN = /^[a-z0-9_.]*/;
const TEXT_QUERY = /^(?:123TEXTQUERY321|IR_AND_OR_QUERY|IR_OR_QUERY)/;

type Separator = "start" | "and" | "or" | "nq";
type Report = (code: QueryErrorCode, message: string, start: number, end: number) => void;

interface Segment {
  sep: Separator;
  /** Raw span in the query, without the separator. */
  start: number;
  end: number;
  /** Text with `^^` unescaped. */
  text: string;
}

function split(query: string): Segment[] {
  const segments: Segment[] = [];
  let sep: Separator = "start";
  let start = 0;
  let text = "";
  let i = 0;
  while (i < query.length) {
    const ch = query.charAt(i);
    if (ch !== "^") {
      text += ch;
      i += 1;
      continue;
    }
    if (query.charAt(i + 1) === "^") {
      text += "^";
      i += 2;
      continue;
    }
    segments.push({ sep, start, end: i, text });
    if (query.startsWith("^NQ", i)) {
      sep = "nq";
      i += 3;
    } else if (query.startsWith("^OR", i) && !query.startsWith("^ORDERBY", i)) {
      sep = "or";
      i += 3;
    } else {
      sep = "and";
      i += 1;
    }
    start = i;
    text = "";
  }
  segments.push({ sep, start, end: query.length, text });
  return segments;
}

function fieldRef(name: string, start: number, role: FieldRole): FieldRef {
  return { name, path: name.split("."), role, start, end: start + name.length };
}

/** Text that no field name can be: a label or capitals (FIX-034). */
const LABEL = /[^a-z0-9_.]/;

/**
 * The field of a condition written as a label: the text before the condition's first operator,
 * when it has a character outside [a-z0-9_.]; undefined when no operator follows such text.
 * `afterField`: the text starts with a field name and no operator follows it, so an operator of
 * letters right after a capital is part of a word (`IN` in `DOES NOT CONTAIN`), an operator the
 * parser does not know, and not the condition's.
 */
function labelOf(text: string, afterField = false): string | undefined {
  for (let at = 1; at < text.length; at++) {
    const glued = afterField && /[A-Z]/.test(text.charAt(at - 1));
    if (!OPERATORS_LONGEST_FIRST.some((o) => text.startsWith(o, at) && !(glued && /^[A-Z]/.test(o)))) continue;
    const name = text.slice(0, at).trimEnd();
    return LABEL.test(name) ? name : undefined;
  }
  return undefined;
}

export function parseEncodedQuery(query: string): EncodedQuery {
  const result: EncodedQuery = { groups: [], orderBy: [], groupBy: [], fields: [], labels: [], errors: [] };
  const report: Report = (code, message, start, end) => {
    result.errors.push({ code, message, start, end });
  };
  if (query.length === 0) return result;

  let group: QueryGroup = { start: 0, end: query.length, terms: [] };
  result.groups.push(group);
  let related: QueryTerm | undefined;
  let groupHasContent = false;
  const closeGroup = (end: number): void => {
    group.end = end;
    if (!groupHasContent && result.groups.length > 1) {
      report("empty-query", "^NQ is followed by an empty query", group.start - 3, group.start);
    }
  };

  for (const seg of split(query)) {
    const text = seg.text;
    if (related) {
      related.end = seg.end;
      if (text === "ENDRLQUERY") related = undefined;
      continue;
    }
    if (seg.sep === "nq") {
      closeGroup(seg.start - 3);
      group = { start: seg.start, end: query.length, terms: [] };
      result.groups.push(group);
      groupHasContent = false;
    }
    if (text !== "") groupHasContent = true;
    if (text === "") {
      if (seg.sep === "or") report("dangling-or", "^OR is not followed by a condition", seg.start - 3, seg.start);
      continue;
    }
    if (text === "EQ") continue;

    if (text.startsWith("ORDERBY") || text.startsWith("GROUPBY")) {
      parseOrdering(seg, result, report);
      continue;
    }

    const isOr = seg.sep === "or";
    if (isOr && group.terms.length === 0) {
      report("dangling-or", "^OR has no condition before it to combine with", seg.start - 3, seg.start);
    }

    if (text.startsWith("RLQUERY")) {
      related = { kind: "related", or: isOr, start: seg.start, end: seg.end, script: false };
      group.terms.push(related);
      continue;
    }

    const textQuery = TEXT_QUERY.exec(text);
    if (textQuery) {
      group.terms.push(parseTextQuery(seg, isOr, textQuery[0].length));
      continue;
    }

    group.terms.push(parseCondition(query, seg, isOr, result, report));
  }

  closeGroup(query.length);
  if (related) {
    report("unclosed-related", "RLQUERY has no matching ^ENDRLQUERY", related.start, related.end);
  }
  return result;
}

function parseOrdering(seg: Segment, result: EncodedQuery, report: Report): void {
  const text = seg.text;
  const keyword = text.startsWith("ORDERBYDESC") ? "ORDERBYDESC" : text.slice(0, 7);
  const name = text.slice(keyword.length);
  const isGroupBy = keyword === "GROUPBY";
  if (!FIELD.test(name)) {
    if (LABEL.test(name)) result.labels.push(fieldRef(name, seg.start + keyword.length, isGroupBy ? "groupBy" : "orderBy"));
    else report("invalid-field", `${keyword} needs a field name, got "${name}"`, seg.start, seg.end);
    return;
  }
  const ref = fieldRef(name, seg.start + keyword.length, isGroupBy ? "groupBy" : "orderBy");
  result.fields.push(ref);
  if (isGroupBy) result.groupBy.push(ref);
  else result.orderBy.push({ field: ref, descending: keyword === "ORDERBYDESC", start: seg.start, end: seg.end });
}

// Full-text search (`123TEXTQUERY321=email`): no field to check.
function parseTextQuery(seg: Segment, isOr: boolean, head: number): QueryTerm {
  const term: QueryTerm = { kind: "text", or: isOr, start: seg.start, end: seg.end, script: false };
  const op = OPERATORS_LONGEST_FIRST.find((o) => seg.text.startsWith(o, head));
  if (op) {
    term.operator = op;
    term.value = seg.text.slice(head + op.length);
    term.valueStart = seg.start + head + op.length;
    term.valueEnd = seg.end;
  }
  return term;
}

function parseCondition(query: string, seg: Segment, isOr: boolean, result: EncodedQuery, report: Report): QueryTerm {
  const text = seg.text;
  const term: QueryTerm = { kind: "condition", or: isOr, start: seg.start, end: seg.end, script: false };
  // A field written as a label is no parse error but a label (FIX-034).
  const label = (afterField = false): boolean => {
    const written = labelOf(text, afterField);
    if (written !== undefined) result.labels.push(fieldRef(written, seg.start, "condition"));
    return written !== undefined;
  };
  const name = FIELD_RUN.exec(text)?.[0] ?? "";
  if (name === "") {
    if (!label()) report("missing-field", `condition "${text}" does not start with a field name`, seg.start, seg.end);
    return term;
  }
  if (!FIELD.test(name)) {
    if (!label()) report("invalid-field", `"${name}" is not a valid field or dot-walk`, seg.start, seg.start + name.length);
    return term;
  }

  // The field and operator never contain `^`, so offsets in `text` equal raw offsets up to the value.
  const opStart = name.length;
  const op = OPERATORS_LONGEST_FIRST.find((o) => text.startsWith(o, opStart));
  // A label that starts in lower case (`assignment group=x`, `u_Priority=1`): its start is no field.
  if (!op && label(true)) return term;
  term.field = fieldRef(name, seg.start, "condition");
  result.fields.push(term.field);
  if (!op) {
    const rest = text.slice(opStart);
    const word = /^(?:[A-Z_ ]+|[^A-Za-z0-9]+)/.exec(rest)?.[0] ?? rest.slice(0, 1);
    const shown = word === "" ? "nothing" : `"${word.trim()}"`;
    report("unknown-operator", `unknown operator ${shown} after field "${name}"`, seg.start + opStart, seg.start + opStart + Math.max(word.length, 1));
    return term;
  }
  const valueOffset = opStart + op.length;
  const value = text.slice(valueOffset);
  term.operator = op;
  term.value = value;
  term.valueStart = seg.start + valueOffset;
  term.valueEnd = seg.end;
  term.script = /javascript:/i.test(value);
  if (term.script) return term;

  if ((op === "=" || op === "!=") && value.startsWith("=")) {
    report("double-equals", `"${op}=" is not an operator; use "${op}"`, seg.start + opStart, seg.start + valueOffset + 1);
  }
  const raw = query.slice(seg.start, seg.end);
  for (const m of raw.matchAll(/&&|\|\|/g)) {
    const at = seg.start + m.index;
    report("logical-operator", `"${m[0]}" does not combine conditions; use "^" (AND) or "^OR"`, at, at + 2);
  }
  if (FIELD_VALUE_OPERATORS.has(op)) {
    const other = value.split("@")[0] ?? "";
    if (FIELD.test(other)) {
      term.valueField = fieldRef(other, seg.start + valueOffset, "value");
      result.fields.push(term.valueField);
    }
  }
  return term;
}

// ---------------------------------------------------------------------------------------
// `javascript:` values (B-018; OD-22 Q2, OD-68 E8-Q2)
//
// The platform runs a value that starts with `javascript:` as server-side code when the query
// runs, so a script that only reads can write through one. A value passes only as one call of a
// helper of query-script.json with literal arguments; anything else is EXEC-QUERY-SCRIPT
// (rules/query-script.ts). The judge fails closed on what it does not understand:
//   - `javascript:` is found as Java's case-insensitive comparison may read it: in any letter
//     case, with ſ for s and ı or İ for i, and with white space, control or format characters
//     inside it or before its colon (`keywordMatches`);
//   - every term of every `^`, `^OR` and `^NQ` group is judged. In a value each `javascript:`
//     must start the value, or a part after `@` for BETWEEN, ON and the other `@` operators, or
//     after `,` for IN and NOT IN; one anywhere else in a query (a field, ORDERBY, a related query,
//     a term that does not parse) fails;
//   - a script runs to the end of its value, or to the next `@` for the `@` operators, so whatever
//     follows the call is part of it. It must parse with acorn as ES5 into exactly one call, with
//     nothing after it (not even `;`), of a plain dotted name written without escapes, with literal
//     arguments, no comment and no line break;
//   - a string built at run time is judged by its known parts in order (`sequenceProblem`): read in
//     order across the text built at run time between them, which may be empty, hold any text or
//     hold the known texts it carries, the parts fail where they supply at least MIN_KEYWORD_PART
//     characters of one `javascript:`, or where that text could go on with a script a part opens.
//     A `^` ends a term only when a known character other than `^` follows it, as `^^` is an
//     escaped caret.
// None of this is observed on an instance yet (B-137).

export type QueryHelperKind = "date" | "user";
export type QueryHelperArg = "number" | "string";

/** An allow-listed helper of query-script.json. */
export interface QueryHelper {
  /** The dotted name, written exactly so: `gs.daysAgoStart`, `getMyGroups`. */
  readonly name: string;
  readonly kind: QueryHelperKind;
  /** The kind of each argument, in order. */
  readonly args: readonly QueryHelperArg[];
  /** How many of the last arguments may be left out. */
  readonly optionalArgs: number;
  readonly source: string;
  readonly verified: boolean;
}

export interface QueryScriptData {
  readonly version: number;
  readonly helpers: readonly QueryHelper[];
}

const DATA_KEYS: ReadonlySet<string> = new Set(["$comment", "version", "helpers"]);
const HELPER_KEYS: ReadonlySet<string> = new Set(["name", "kind", "args", "optionalArgs", "source", "verified"]);
const HELPER_KINDS: ReadonlySet<string> = new Set<QueryHelperKind>(["date", "user"]);
const ARG_KINDS: ReadonlySet<string> = new Set<QueryHelperArg>(["number", "string"]);
const DOTTED_NAME = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

function dataError(what: string): never {
  throw new Error(`query-script.json: ${what}`);
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads and validates the allow-list (query-script.json): a key, kind or value it does not know throws. */
export function parseQueryScriptData(raw: unknown): QueryScriptData {
  if (!isRecord(raw)) dataError("not an object");
  for (const key of Object.keys(raw)) if (!DATA_KEYS.has(key)) dataError(`unknown key "${key}"`);
  if (raw.version !== 1) dataError(`unknown version ${JSON.stringify(raw.version)}`);
  if (!Array.isArray(raw.helpers) || raw.helpers.length === 0) dataError("helpers is not a non-empty list");
  const names = new Set<string>();
  const helpers = raw.helpers.map((entry: unknown, i: number): QueryHelper => {
    const at = `helpers[${i}]`;
    if (!isRecord(entry)) dataError(`${at} is not an object`);
    for (const key of Object.keys(entry)) if (!HELPER_KEYS.has(key)) dataError(`${at}: unknown key "${key}"`);
    const { name, kind, args, source, verified } = entry;
    const optionalArgs = entry.optionalArgs ?? 0;
    if (typeof name !== "string" || !DOTTED_NAME.test(name)) dataError(`${at}: the name is not a dotted name`);
    if (names.has(name)) dataError(`${at}: ${name} is listed twice`);
    names.add(name);
    if (typeof kind !== "string" || !HELPER_KINDS.has(kind)) dataError(`${at}: unknown kind ${JSON.stringify(kind)}`);
    if (!Array.isArray(args) || !args.every((arg): arg is QueryHelperArg => typeof arg === "string" && ARG_KINDS.has(arg))) {
      dataError(`${at}: args holds an unknown argument kind`);
    }
    if (typeof optionalArgs !== "number" || !Number.isInteger(optionalArgs) || optionalArgs < 0 || optionalArgs > args.length) {
      dataError(`${at}: optionalArgs is not a count of its last arguments`);
    }
    if (typeof source !== "string" || source.trim() === "") dataError(`${at}: no source`);
    if (typeof verified !== "boolean") dataError(`${at}: verified is not true or false`);
    return Object.freeze({ name, kind: kind as QueryHelperKind, args: Object.freeze([...args]), optionalArgs, source, verified });
  });
  return Object.freeze({ version: 1, helpers: Object.freeze(helpers) });
}

/** The allow-list the judge uses. */
export const QUERY_SCRIPT_DATA: QueryScriptData = parseQueryScriptData(queryScriptData);

const helperMaps = new WeakMap<QueryScriptData, ReadonlyMap<string, QueryHelper>>();

function helpersOf(data: QueryScriptData): ReadonlyMap<string, QueryHelper> {
  let helpers = helperMaps.get(data);
  if (!helpers) helperMaps.set(data, (helpers = new Map(data.helpers.map((helper) => [helper.name, helper]))));
  return helpers;
}

/** The longest script judged: every allow-listed call is much shorter. */
export const MAX_QUERY_SCRIPT_LENGTH = 256;

/** The most `javascript:` values judged in one string: one more does not pass. */
export const MAX_QUERY_SCRIPTS = 64;

const KEYWORD = "javascript:";
const LINE_BREAK = /[\n\r\u2028\u2029]/;

/** White space, control and format characters: inside `javascript:` or before its colon they still spell it (fail closed). */
const GAP = /^[\s\p{Cc}\p{Cf}]$/u;

/** The code units of the gap character that starts at `index`, or 0. */
function gapAt(text: string, index: number): number {
  const codePoint = text.codePointAt(index);
  if (codePoint === undefined) return 0;
  const char = String.fromCodePoint(codePoint);
  return GAP.test(char) ? char.length : 0;
}

/** The code units of the gap character that ends just before `end`, or 0. */
function gapBefore(text: string, end: number): number {
  if (end <= 0) return 0;
  const low = text.charCodeAt(end - 1);
  if (end >= 2 && low >= 0xdc00 && low <= 0xdfff) {
    const pair = gapAt(text, end - 2);
    if (pair === 2) return 2;
  }
  return gapAt(text, end - 1) === 1 ? 1 : 0;
}

/** A letter as Java's case-insensitive comparison reads it: ſ is s, ı and İ are i, and the letter case does not count. */
function folded(char: string): string {
  if (char === "\u017f") return "s";
  if (char === "\u0131" || char === "\u0130") return "i";
  const lower = char.toLowerCase();
  return lower.length === 1 ? lower : char;
}

/** Where a `javascript:` sits in a text: from its `j` to just past its colon. */
export interface KeywordMatch {
  readonly start: number;
  readonly end: number;
}

/**
 * Every `javascript:` of `text`: in any letter case, with ſ, ı or İ (see {@link folded}), and with
 * white space, control or format characters inside it or before its colon. Linear in the text.
 */
export function keywordMatches(text: string): KeywordMatch[] {
  const out: KeywordMatch[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code !== 0x6a && code !== 0x4a) continue;
    let k = i + 1;
    let matched = true;
    for (let w = 1; w < KEYWORD.length && matched; w++) {
      for (let gap = gapAt(text, k); gap > 0; gap = gapAt(text, k)) k += gap;
      matched = k < text.length && folded(text.charAt(k)) === KEYWORD.charAt(w);
      k++;
    }
    if (matched) out.push({ start: i, end: k });
  }
  return out;
}

/** True when `text` holds a `javascript:` as {@link keywordMatches} finds it. */
export const hasKeyword = (text: string): boolean => /j/i.test(text) && keywordMatches(text).length > 0;

/** True when only white space comes before the first `javascript:` of `text`. */
function startsWithKeyword(text: string): boolean {
  const first = keywordMatches(text)[0];
  return first !== undefined && text.slice(0, first.start).trim() === "";
}

/**
 * The fewest characters of one `javascript:` that known text must supply, read in order across
 * text built at run time, for the parts to fail ({@link keywordAcross}; at one part's edge,
 * {@link endsWithKeywordStart} and {@link startsWithKeywordEnd}). Where the text built at run time
 * must carry more, the keyword is built at run time, which B-953 covers. Fewer would make ordinary
 * queries fail (`'PRJ' + n`, `h + ':00'`).
 */
export const MIN_KEYWORD_PART = 6;

/**
 * True when `text`, before its trailing gap characters, ends with a proper prefix of `javascript:`
 * of at least `min` of its characters (`javasc` … `javascript`, gaps allowed inside): text after
 * it could complete the keyword.
 */
export function endsWithKeywordStart(text: string, min = MIN_KEYWORD_PART): boolean {
  let end = text.length;
  let tail = "";
  while (end > 0 && tail.length < KEYWORD.length - 1) {
    const gap = gapBefore(text, end);
    if (gap > 0) {
      end -= gap;
      continue;
    }
    tail = folded(text.charAt(end - 1)) + tail;
    end--;
  }
  for (let n = Math.min(tail.length, KEYWORD.length - 1); n >= Math.max(min, 1); n--) if (tail.endsWith(KEYWORD.slice(0, n))) return true;
  return false;
}

/**
 * True when `text`, after its leading gap characters, starts with a proper suffix of `javascript:`
 * of at least `min` of its characters (`cript:` … `avascript:`, gaps allowed inside): text before
 * it could complete the keyword.
 */
export function startsWithKeywordEnd(text: string, min = MIN_KEYWORD_PART): boolean {
  let k = 0;
  let head = "";
  while (k < text.length && head.length < KEYWORD.length - 1) {
    const gap = gapAt(text, k);
    if (gap > 0) {
      k += gap;
      continue;
    }
    head += folded(text.charAt(k));
    k++;
  }
  for (let n = 1; n <= KEYWORD.length - Math.max(min, 1); n++) if (head.startsWith(KEYWORD.slice(n))) return true;
  return false;
}

/**
 * How many characters of `javascript:` are matched at the end of `text`, read on from `state` of them
 * matched before it, as {@link keywordMatches} reads them (folded, gaps inside it): the keyword's
 * length once it is spelled (FIX-156 review round 13's finding 2, the keyword across parts).
 */
export function keywordState(state: number, text: string): number {
  let matched = state;
  for (let i = 0; i < text.length && matched < KEYWORD.length;) {
    const gap = matched > 0 ? gapAt(text, i) : 0;
    if (gap > 0) {
      i += gap;
      continue;
    }
    const char = folded(text.charAt(i));
    matched = char === KEYWORD.charAt(matched) ? matched + 1 : char === KEYWORD.charAt(0) ? 1 : 0;
    i++;
  }
  return matched;
}

/** The texts of a script that may spell `javascript:` across parts, read in any order (see {@link keywordChains}). */
export interface KeywordChains {
  /** The counts of the keyword's characters matched after which the texts may complete it. */
  readonly completing: ReadonlySet<number>;
  /** The texts that may complete it after a count the texts reach. */
  readonly ends: ReadonlySet<string>;
}

/**
 * Whether `texts`, joined in any order and number, may spell `javascript:` across two or more of
 * them, however few of its characters each holds (FIX-156 review round 13's finding 2): an automaton
 * over the keyword's characters, linear in the texts, where a text may end with a start of the
 * keyword, lie inside it, or start with its end. Undefined where they cannot.
 */
export function keywordChains(texts: Iterable<string>): KeywordChains | undefined {
  const distinct = [...new Set(texts)].filter((text) => text !== "");
  const reached = new Set<number>();
  for (const text of distinct) {
    const state = keywordState(0, text);
    if (state > 0 && state < KEYWORD.length) reached.add(state);
  }
  if (reached.size === 0) return undefined;
  const ends = new Set<string>();
  const next = new Map<number, Set<number>>();
  const done = new Set<number>();
  const left = [...reached];
  while (left.length > 0) {
    const state = left.pop()!;
    const out = new Set<number>();
    next.set(state, out);
    for (const text of distinct) {
      const after = keywordState(state, text);
      if (after === KEYWORD.length) {
        ends.add(text);
        done.add(state);
      } else if (after > 0) {
        out.add(after);
        if (!reached.has(after)) {
          reached.add(after);
          left.push(after);
        }
      }
    }
  }
  if (ends.size === 0) return undefined;
  const completing = new Set(done);
  for (let changed = true; changed;) {
    changed = false;
    for (const [state, out] of next) {
      if (completing.has(state) || ![...out].some((after) => completing.has(after))) continue;
      completing.add(state);
      changed = true;
    }
  }
  return { completing, ends };
}

/**
 * The text after the end of `javascript:` that `text` starts with, the longest such end (gaps inside
 * it, as {@link startsWithKeywordEnd} reads them); undefined where it starts with none.
 */
export function afterKeywordEnd(text: string): string | undefined {
  for (let from = 1; from < KEYWORD.length; from++) {
    let k = 0;
    let w = from;
    while (w < KEYWORD.length) {
      for (let gap = gapAt(text, k); gap > 0; gap = gapAt(text, k)) k += gap;
      if (k >= text.length || folded(text.charAt(k)) !== KEYWORD.charAt(w)) break;
      k++;
      w++;
    }
    if (w === KEYWORD.length) return text.slice(k);
  }
  return undefined;
}

/**
 * True when `text` without its gap characters is a piece of `javascript:` of at least `min` of its
 * characters (`avascr`, `script`): text built at run time on both sides could complete the keyword.
 */
export function isKeywordPiece(text: string, min = MIN_KEYWORD_PART): boolean {
  const piece = keywordLetters(text);
  return piece.length >= Math.max(min, 1) && piece.length <= KEYWORD.length && KEYWORD.includes(piece);
}

/** The letters of `text` as {@link keywordMatches} reads them: folded, without gap characters. */
function keywordLetters(text: string): string {
  let out = "";
  for (let k = 0; k < text.length;) {
    const gap = gapAt(text, k);
    if (gap > 0) {
      k += gap;
      continue;
    }
    out += folded(text.charAt(k));
    k++;
  }
  return out;
}

/** Operators whose value has `@`-separated parts: a script there ends at the next `@`. */
export const AT_OPERATORS: ReadonlySet<string> = new Set([
  "BETWEEN",
  "ON",
  "NOTON",
  "DATEPART",
  "RELATIVEGT",
  "RELATIVELT",
  "RELATIVEGE",
  "RELATIVELE",
  "RELATIVEEE",
  ...FIELD_VALUE_OPERATORS,
]);

/** Operators whose value is a `,`-separated list. */
export const LIST_OPERATORS: ReadonlySet<string> = new Set(["IN", "NOT IN"]);

const isAtOperator = (operator: string | undefined): boolean => operator !== undefined && AT_OPERATORS.has(operator.trim().toUpperCase());
const isListOperator = (operator: string | undefined): boolean => operator !== undefined && LIST_OPERATORS.has(operator.trim().toUpperCase());

export type QueryScriptVerdict = { ok: true; helper: QueryHelper } | { ok: false; reason: string };

const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;

/**
 * FIX-208: a character of META-HIDDEN-CHAR's set, or a code point above U+FFFF that the instance's engine may read by
 * its low 16 bits as one or as white space (untrusted.ts).
 */
function holdsHidden(script: string): boolean {
  if (!hiddenCharacters(script).next().done) return true;
  for (const c of supplementaryCharacters(script)) if (codeAlias(c.codePoint) !== undefined) return true;
  return false;
}

/**
 * Judges the script of one `javascript:` value, the text after the prefix: it passes only as exactly
 * one call of an allow-listed helper, by its exact name, with literal arguments of the helper's kinds,
 * and nothing after the call, not even `;`. Nor may it hold a hidden character (FIX-208): the never
 * list reads a script that does not pass, and META-HIDDEN-CHAR with it (query-body.ts).
 */
export function queryScriptVerdict(script: string, data: QueryScriptData = QUERY_SCRIPT_DATA): QueryScriptVerdict {
  const fail = (reason: string): QueryScriptVerdict => ({ ok: false, reason });
  if (script.trim() === "") return fail("the script is empty");
  if (script.length > MAX_QUERY_SCRIPT_LENGTH) return fail(`the script is longer than ${MAX_QUERY_SCRIPT_LENGTH} characters`);
  if (LINE_BREAK.test(script)) return fail("the script has a line break");
  if (holdsHidden(script)) return fail("the script holds a hidden character, or one above U+FFFF that the instance's engine may read as one");
  let comments = 0;
  let program: Program;
  try {
    program = acornParse(script, {
      ecmaVersion: 5,
      sourceType: "script",
      allowHashBang: false,
      onComment: () => {
        comments += 1;
      },
    });
  } catch {
    return fail("the script does not parse as ES5");
  }
  if (comments > 0) return fail("the script has a comment");
  if (program.body.length !== 1) return fail(program.body.length === 0 ? "the script is empty" : "the script has more than one statement");
  const statement = program.body[0]!;
  const call = statement.type === "ExpressionStatement" ? statement.expression : undefined;
  if (call?.type !== "CallExpression") {
    return fail(call?.type === "SequenceExpression" ? "the script is a sequence of expressions, not one call" : "the script is not one call");
  }
  const first = script.length - script.trimStart().length;
  const last = script.trimEnd().length;
  if (call.start !== first || call.end !== last || statement.end !== last) return fail("the script has more than the call (a ; or text after it)");
  const name = calleeName(call.callee, script);
  if (name === undefined) return fail("the script does not call a function by a plain dotted name");
  const helper = helpersOf(data).get(name);
  if (!helper) return fail(`${name} is not an allow-listed helper`);
  const most = helper.args.length;
  const least = most - helper.optionalArgs;
  const given = call.arguments.length;
  if (given < least || given > most) return fail(`${name} takes ${least === most ? count(most, "argument") : `${least} to ${most} arguments`}`);
  for (const [i, arg] of call.arguments.entries()) {
    const kind = helper.args[i]!;
    if (!isLiteralOf(arg, kind)) return fail(`argument ${i + 1} of ${name} is not a ${kind} literal`);
  }
  return { ok: true, helper };
}

/** The dotted name a callee spells (`gs.daysAgoStart`), each part written without escapes; undefined for anything else. */
function calleeName(node: AnyNode, text: string): string | undefined {
  const plain = (id: AnyNode): string | undefined => (id.type === "Identifier" && text.slice(id.start, id.end) === id.name ? id.name : undefined);
  if (node.type === "Identifier") return plain(node);
  if (node.type !== "MemberExpression" || node.computed || node.optional) return undefined;
  const object = calleeName(node.object, text);
  const property = plain(node.property);
  return object === undefined || property === undefined ? undefined : `${object}.${property}`;
}

function isLiteralOf(arg: AnyNode, kind: QueryHelperArg): boolean {
  if (kind === "string") return arg.type === "Literal" && typeof arg.value === "string";
  const number = arg.type === "UnaryExpression" && arg.operator === "-" ? arg.argument : arg;
  return number.type === "Literal" && typeof number.value === "number";
}

/** One `javascript:` of a query or a value: its script, and why it does not pass (absent when it passes). */
export interface QueryScript {
  /** The text after `javascript:` up to its end (the end of its value, or the next `@` of an `@` operator's value), cut after one character more than {@link MAX_QUERY_SCRIPT_LENGTH}. */
  readonly script: string;
  readonly problem?: string;
  /** For a problem at the edge of text built at run time: the known text there, shown instead of a script. */
  readonly text?: string;
  /**
   * How text built at run time makes it fail: `split`, a known part next to it carries part of
   * `javascript:`; `open`, it may go on with the part's last script. None: the script itself.
   */
  readonly kind?: "split" | "open";
}

/** The text from `start` to the first of `stops` (none: to the end), looked for within the longest script judged and one character more. */
function scriptAt(text: string, start: number, stops: string): string {
  const window = text.slice(start, start + MAX_QUERY_SCRIPT_LENGTH + 1);
  let end = window.length;
  for (const stop of stops) {
    const at = window.indexOf(stop);
    if (at !== -1 && at < end) end = at;
  }
  return window.slice(0, end);
}

/** True when only white space lies between `index` and the start of `text`, or one of `separators` before it. */
function startsPart(text: string, index: number, separators: string): boolean {
  let k = index - 1;
  while (k >= 0 && /\s/.test(text.charAt(k))) k--;
  return k < 0 || (separators !== "" && separators.includes(text.charAt(k)));
}

const TOO_MANY: QueryScript = Object.freeze({ script: "", problem: `the string holds more than ${MAX_QUERY_SCRIPTS} javascript: values` });

/**
 * Every `javascript:` of one value (of `addQuery(field, op, value)`, or of a term), judged. It must
 * start the value, or a part after `@` for an `@` operator (BETWEEN, ON, …) or after `,` for IN and
 * NOT IN; its script, to the end of the value or the next `@` of an `@` operator's value, must pass
 * {@link queryScriptVerdict}. A value with a line break does not pass. Without a known `operator`
 * the value has no parts.
 */
export function valueScripts(value: string, operator?: string): QueryScript[] {
  const matches = keywordMatches(value);
  if (matches.length === 0) return [];
  const at = isAtOperator(operator);
  const separators = at ? "@" : isListOperator(operator) ? "," : "";
  const broken = LINE_BREAK.test(value);
  const out: QueryScript[] = [];
  for (const match of matches) {
    if (out.length === MAX_QUERY_SCRIPTS) {
      out.push(TOO_MANY);
      break;
    }
    const script = scriptAt(value, match.end, at ? "@" : "");
    let problem: string | undefined;
    if (broken) problem = "the value has a line break";
    else if (!startsPart(value, match.start, separators)) {
      problem = separators ? `javascript: does not start the value or a part of it after ${separators}` : "javascript: does not start the value";
    } else {
      const verdict = queryScriptVerdict(script);
      if (!verdict.ok) problem = verdict.reason;
    }
    out.push(problem === undefined ? { script } : { script, problem });
  }
  return out;
}

/**
 * Every `javascript:` of an encoded query, judged: those in the value of a term of any group as
 * {@link valueScripts} says for the term's operator; one anywhere else (a field, ORDERBY, a related
 * query, a term that does not parse) does not pass.
 */
export function queryScripts(query: string): QueryScript[] {
  const matches = keywordMatches(query);
  if (matches.length === 0) return [];
  const out: QueryScript[] = [];
  const spans: Array<readonly [number, number]> = [];
  terms: for (const group of parseEncodedQuery(query).groups) {
    for (const term of group.terms) {
      if (term.value === undefined || term.valueStart === undefined || term.valueEnd === undefined || !hasKeyword(term.value)) continue;
      spans.push([term.valueStart, term.valueEnd]);
      out.push(...valueScripts(term.value, term.operator));
      if (out.length > MAX_QUERY_SCRIPTS) break terms;
    }
  }
  // Values come in source order, so one pass matches every `javascript:` to the value it is in.
  let next = 0;
  for (const match of matches) {
    if (out.length > MAX_QUERY_SCRIPTS) break;
    while (next < spans.length && spans[next]![1] <= match.start) next++;
    const span = spans[next];
    if (span && match.start >= span[0]) continue;
    out.push({
      script: scriptAt(query, match.end, "^"),
      problem: "javascript: is not in the value of a condition (it is in a field, an ORDERBY, a related query or a term that does not parse)",
    });
  }
  return out.length > MAX_QUERY_SCRIPTS ? [...out.slice(0, MAX_QUERY_SCRIPTS), TOO_MANY] : out;
}

/** How a string reaches a query: as a whole encoded query, as one value, or either, when the analyzer cannot tell. */
export type QueryRole = "query" | "value" | "either";

/**
 * The script of one `javascript:` of a string, whole, as the never list reads it (FIX-113): the
 * text after the keyword to where B-018 ends it (the end of its value, the next `@` of an `@`
 * operator's value, or, for one in no value of a query, the next `^`), never cut.
 */
export interface QueryBody {
  readonly body: string;
  /**
   * The instance may run it as a script: it starts a value, or a part after `@` or `,` for an
   * operator with such parts or one the analyzer cannot tell, or it stands in no value B-018's
   * parser reads (FIX-113 review round 1).
   */
  readonly runs: boolean;
  /** Text built at run time after the string may go on with it (a `follower` was given, and the script does not end inside the string). */
  readonly open: boolean;
  /** It stands in no value B-018's parser reads: a related query, `ORDERBY`, a term it cannot read, as prose or markup (review round 2). */
  readonly unparsed?: true;
}

/**
 * The script of a `javascript:` in no value, as a term's value is read (review round 2): a `^^` is a
 * caret inside the term, and a single `^` ends it, unless it is the text's last character and
 * text built at run time follows (`follower`), which may make it half of a `^^`.
 */
function termScript(text: string, from: number, follower: boolean): { body: string; closed: boolean } {
  const parts: string[] = [];
  let at = from;
  for (let caret = text.indexOf("^", at); caret !== -1; caret = text.indexOf("^", at)) {
    parts.push(text.slice(at, caret));
    if (text.charAt(caret + 1) !== "^") return { body: parts.join(""), closed: !(follower && caret === text.length - 1) };
    parts.push("^");
    at = caret + 2;
  }
  parts.push(text.slice(at));
  return { body: parts.join(""), closed: false };
}

/**
 * The scripts of every `javascript:` of `text` in its role (FIX-113): as an encoded query, its
 * values per term and operator (`^^` unescaped, as {@link queryScripts} reads them), and a
 * `javascript:` in no value its parser reads (a related query, `ORDERBY`, a term it cannot read)
 * both to the next `^` and as a term's value is read ({@link termScript}); as a value, for `operator` (undefined: none, so the value has no parts); a
 * string whose role is not known, both. Where the operator is not known (`null`: a call names one
 * the analyzer cannot read; and a string whose role is not known), a `,` or an `@` may start a
 * part, and a script runs to the value's end or to the next `@`: both are read (review round 1).
 * `follower`: text built at run time comes after `text`. Undefined past {@link MAX_QUERY_SCRIPTS}
 * values.
 */
export function queryBodies(text: string, role: QueryRole, operator?: string | null, follower?: "any" | "term"): QueryBody[] | undefined {
  const matches = keywordMatches(text);
  if (matches.length > MAX_QUERY_SCRIPTS) return undefined;
  const out: QueryBody[] = [];
  if (matches.length === 0) return out;
  if (role !== "value") {
    const terms = parseEncodedQuery(text)
      .groups.flatMap((group) => group.terms)
      .filter((term) => term.value !== undefined && term.valueStart !== undefined && term.valueEnd !== undefined && hasKeyword(term.value));
    // Values come in source order, as in queryScripts.
    let next = 0;
    for (const match of matches) {
      while (next < terms.length && terms[next]!.valueEnd! <= match.start) next++;
      const term = terms[next];
      if (term && match.start >= term.valueStart!) continue;
      // B-018 cannot tell whether the instance runs it: it may (review round 1), to the next `^` as
      // written, and as a term's value is read, through escaped carets (review round 2).
      const end = text.indexOf("^", match.end);
      const raw = text.slice(match.end, end === -1 ? text.length : end);
      out.push({ body: raw, runs: true, open: follower !== undefined && end === -1, unparsed: true });
      const read = termScript(text, match.end, follower !== undefined);
      if (read.body !== raw) out.push({ body: read.body, runs: true, open: follower !== undefined && !read.closed, unparsed: true });
    }
    for (const term of terms) {
      const value = term.value!;
      const at = isAtOperator(term.operator);
      const separators = at ? "@" : isListOperator(term.operator) ? "," : "";
      // A keyword holds no `^`, so the value's keywords are the raw ones in its span, in order.
      const raw = matches.filter((match) => match.start >= term.valueStart! && match.start < term.valueEnd!);
      keywordMatches(value).forEach((match, i) => {
        const stop = at ? value.indexOf("@", match.end) : -1;
        const closed = raw[i] !== undefined && follower !== undefined && scriptClosed(text, raw[i], "query", undefined, follower);
        out.push({
          body: value.slice(match.end, stop === -1 ? value.length : stop),
          runs: startsPart(value, match.start, separators),
          open: follower !== undefined && !closed,
        });
      });
    }
  }
  if (role !== "query") {
    const valueOperator = role === "value" ? operator : null;
    if (valueOperator === null) {
      for (const match of matches) {
        const runs = startsPart(text, match.start, ",@");
        out.push({ body: text.slice(match.end), runs, open: follower !== undefined });
        const stop = text.indexOf("@", match.end);
        if (stop !== -1) out.push({ body: text.slice(match.end, stop), runs, open: false });
      }
      return out;
    }
    const at = isAtOperator(valueOperator);
    const separators = at ? "@" : isListOperator(valueOperator) ? "," : "";
    for (const match of matches) {
      const stop = at ? text.indexOf("@", match.end) : -1;
      out.push({
        body: text.slice(match.end, stop === -1 ? text.length : stop),
        runs: startsPart(text, match.start, separators),
        open: follower !== undefined && !scriptClosed(text, match, "value", valueOperator, follower),
      });
    }
  }
  return out;
}

/**
 * Whether a text the script spells holds a `javascript:` value whose script runs to the text's end
 * and is not one allow-listed helper call, read wherever the text may stand (as a query and as a
 * value of an operator not known): text built at run time may continue that script wherever the
 * text goes, so the never list trusts none of the script's code (FIX-156 review round 2). Past
 * {@link MAX_QUERY_SCRIPTS} values, true.
 */
export function opensValueScript(text: string): boolean {
  if (!hasKeyword(text)) return false;
  const bodies = queryBodies(text, "either", null, "any");
  return bodies === undefined || bodies.some((body) => body.runs && body.open && !queryScriptVerdict(body.body).ok);
}

/**
 * The first `javascript:` of `text` that does not pass in its role, or undefined when every one
 * passes. A value is judged for its `operator` (none known: a value without parts). A string whose
 * role is not known passes when it passes as a query or as a value.
 */
export function queryScriptProblem(text: string, role: QueryRole, operator?: string): QueryScript | undefined {
  if (!hasKeyword(text)) return undefined;
  const asQuery = role === "value" ? undefined : queryScripts(text).find((s) => s.problem !== undefined);
  if (role === "query" || (role === "either" && asQuery === undefined)) return asQuery;
  const asValue = valueScripts(text, role === "value" ? operator : undefined).find((s) => s.problem !== undefined);
  if (role === "value" || asValue === undefined) return asValue;
  return startsWithKeyword(text) ? asValue : asQuery;
}

/**
 * A whole string the analyzer cannot follow to a query (an argument of an unknown function, a
 * property, a string literal in a script that does not parse): it passes as a query or as a
 * value, or it holds one `javascript:` with nothing after it to its end
 * (`x.indexOf('javascript:')`), which runs nothing as it is.
 */
export function stringScriptProblem(text: string): QueryScript | undefined {
  const problem = queryScriptProblem(text, "either");
  if (!problem) return undefined;
  const matches = keywordMatches(text);
  return matches.length === 1 && text.slice(matches[0]!.end).trim() === "" ? undefined : problem;
}

/**
 * A part of a string in order: known text, or a hole, text built at run time that the analyzer
 * cannot see. An `any` hole may hold anything; a `term` hole, when it holds anything, starts with
 * `^` and a character other than `^`, so it ends the term before it. A hole's `texts` are known
 * texts it may hold besides (the receiver and arguments of a call, more appends), in any order.
 * `unknown`: it may hold text the script did not spell (a value read at run time, a call's
 * result, a parameter of a function whose calls the analyzer does not see), so a `javascript:`
 * value or a script that goes on past it (FIX-156); a hole without it holds only known texts, or a
 * value that holds no script (a number, a record's sys_id, an allow-listed helper's date or user).
 */
export type QueryPiece = { readonly text: string } | { readonly hole: "any" | "term"; readonly texts?: readonly string[]; readonly unknown?: true };

type QueryHole = Extract<QueryPiece, { readonly hole: unknown }>;

const isText = (piece: QueryPiece): piece is { readonly text: string } => "text" in piece;

/**
 * The dynamic filter options a string names (FIX-156): the values of its `DYNAMIC` terms as an
 * encoded query, or the string itself as a value of that operator. The instance runs the option's
 * script when the query runs.
 */
export function dynamicFilters(text: string, role: QueryRole, operator?: string | null): string[] {
  const out: string[] = [];
  if (role !== "query" && typeof operator === "string" && operator.trim().toUpperCase() === "DYNAMIC") out.push(text);
  if (role !== "value" && text.includes("DYNAMIC")) {
    for (const group of parseEncodedQuery(text).groups) {
      for (const term of group.terms) if (term.operator === "DYNAMIC") out.push(term.value ?? "");
    }
  }
  return out;
}

/**
 * The start of `text`, which comes after text built at run time, that a script which came in
 * before it goes on with (FIX-156): in an encoded query up to its first single `^` (a `^^` is a
 * caret inside the term, as a term's value is read; a first `^` may be the second half of one
 * whose first half that text gives), in a value up to the first `@` or `,` of an operator with
 * such parts; to its end where the role or the operator is not known. `ended`: the script ends
 * inside the text.
 */
export function scriptContinuation(text: string, role: QueryRole, operator?: string | null): { text: string; ended: boolean } {
  if (role === "query") {
    const lead = text.startsWith("^") && text.charAt(1) !== "^" ? 1 : 0;
    const read = termScript(text, lead, true);
    return { text: text.slice(0, lead) + read.body, ended: read.closed };
  }
  if (role === "value" && typeof operator === "string") {
    const separator = isAtOperator(operator) ? "@" : isListOperator(operator) ? "," : "";
    const at = separator ? text.indexOf(separator) : -1;
    if (at !== -1) return { text: text.slice(0, at), ended: true };
  }
  return { text, ended: false };
}

/** The pieces with neighbouring known texts joined and empty texts dropped. */
export function joinPieces(pieces: readonly QueryPiece[]): QueryPiece[] {
  const out: QueryPiece[] = [];
  for (const piece of pieces) {
    if (isText(piece) && piece.text === "") continue;
    const previous = out[out.length - 1];
    if (isText(piece) && previous && isText(previous)) out[out.length - 1] = { text: previous.text + piece.text };
    else out.push(piece);
  }
  return out;
}

/** How a string built at run time is judged (see {@link sequenceProblem}). */
export interface SequenceOptions {
  /** The operator of a value: its `@` or `,` parts. */
  operator?: string;
  /** A known part fails when text built at run time next to it could complete `javascript:` with it. */
  boundaries?: boolean;
  /** A whole string, or a last part, passes when its one `javascript:` has nothing after it ({@link stringScriptProblem}). */
  blank?: boolean;
}

const edge = (text: string, end: boolean): string => (text.length <= 40 ? text : end ? `…${text.slice(-39)}` : `${text.slice(0, 39)}…`);

/**
 * What a hole may add to a `javascript:` that runs through it, as the most of its known characters:
 * `step[k][k2]` when the keyword comes in with `k` characters (0: it starts in the hole) and goes
 * on with `k2`, `done[k]` when it ends in the hole; -1 when it cannot. Text built at run time may
 * carry any characters; a known text of the hole adds its letters where they are the keyword's.
 * A `term` hole starts with `^`, which ends a keyword that comes in.
 */
interface HoleTransfer {
  readonly step: ReadonlyArray<readonly number[]>;
  readonly done: readonly number[];
}

const transfers = new WeakMap<QueryHole, HoleTransfer>();
/** The transfer of a hole without known texts, by its kind: most holes are such. */
const plainTransfers = new Map<QueryHole["hole"], HoleTransfer>();

function holeTransfer(hole: QueryHole): HoleTransfer {
  const cached = transfers.get(hole);
  if (cached) return cached;
  const n = KEYWORD.length;
  const units = [...new Set((hole.texts ?? []).map(keywordLetters))].filter((u) => u !== "");
  const plain = units.length === 0 ? plainTransfers.get(hole.hole) : undefined;
  if (plain) {
    transfers.set(hole, plain);
    return plain;
  }
  const step: number[][] = [];
  const done: number[] = [];
  for (let start = 0; start < n; start++) {
    const best = new Array<number>(n).fill(-1);
    let complete = -1;
    if (start === 0 || hole.hole === "any") {
      best[start] = 0;
      // A known text whose end begins the keyword.
      if (start === 0) for (const u of units) for (let j = 1; j < n; j++) if (u.endsWith(KEYWORD.slice(0, j))) best[j] = Math.max(best[j]!, j);
      for (let k = 0; k < n; k++) {
        const here = best[k]!;
        if (here < 0) continue;
        for (let k2 = k + 1; k2 < n; k2++) best[k2] = Math.max(best[k2]!, here);
        complete = Math.max(complete, here);
        for (const u of units) {
          // A known text that ends the keyword, or that is a piece of it.
          if (k > 0 && u.startsWith(KEYWORD.slice(k))) complete = Math.max(complete, here + n - k);
          else if (k + u.length < n && KEYWORD.startsWith(u, k)) best[k + u.length] = Math.max(best[k + u.length]!, here + u.length);
        }
      }
    }
    step.push(best);
    done.push(complete);
  }
  const transfer = { step, done };
  transfers.set(hole, transfer);
  if (units.length === 0) plainTransfers.set(hole.hole, transfer);
  return transfer;
}

/**
 * A `javascript:` that the known parts of a string built at run time form with the holes between
 * them, at least {@link MIN_KEYWORD_PART} of its characters known: the parts are read in order
 * across the holes, each of which may be empty, hold text built at run time, or hold any of its
 * known texts. A keyword inside one known part is not one: its script is judged. Returns the runs
 * the keyword spans.
 */
export function keywordAcross(runs: readonly QueryPiece[]): { from: number; to: number } | undefined {
  const n = KEYWORD.length;
  type State = { readonly known: number; readonly from: number } | undefined;
  const better = (a: State, b: State): State => (!a || (b && b.known > a.known) ? b : a);
  /** Keywords in progress that took a hole, by how many of their characters are matched. */
  let across = new Array<State>(n).fill(undefined);
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r]!;
    if (isText(run)) {
      /** Keywords in progress that start in this part: all their characters are known. */
      let own = new Array<number>(n).fill(-1);
      /** False when no keyword is in progress: then only its first character starts one. */
      let open = across.some((state) => state !== undefined);
      for (let i = 0; i < run.text.length;) {
        const gap = gapAt(run.text, i);
        if (gap > 0) {
          i += gap;
          continue;
        }
        const char = folded(run.text.charAt(i));
        i++;
        if (!open && char !== KEYWORD.charAt(0)) continue;
        open = false;
        const nextAcross = new Array<State>(n).fill(undefined);
        const nextOwn = new Array<number>(n).fill(-1);
        for (let k = 1; k < n; k++) {
          if (KEYWORD.charAt(k) !== char) continue;
          const state = across[k];
          if (state && k + 1 === n && state.known + 1 >= MIN_KEYWORD_PART) return { from: state.from, to: r };
          if (state && k + 1 < n) nextAcross[k + 1] = better(nextAcross[k + 1], { known: state.known + 1, from: state.from });
          if (own[k]! >= 0 && k + 1 < n) nextOwn[k + 1] = Math.max(nextOwn[k + 1]!, own[k]! + 1);
          if (state || own[k]! >= 0) open = true;
        }
        if (char === KEYWORD.charAt(0)) {
          nextOwn[1] = 1;
          open = true;
        }
        across = nextAcross;
        own = nextOwn;
      }
      for (let k = 1; k < n; k++) if (own[k]! >= 0) across[k] = better(across[k], { known: own[k]!, from: r });
    } else {
      const transfer = holeTransfer(run);
      // The hole may be empty: what comes into it goes on.
      const next = across.slice();
      // Keywords that come into the hole first, then one that starts in it.
      for (let k = n - 1; k >= 0; k--) {
        const state: State = k === 0 ? { known: 0, from: r } : across[k];
        if (!state) continue;
        if (transfer.done[k]! >= 0 && state.known + transfer.done[k]! >= MIN_KEYWORD_PART) return { from: state.from, to: r };
        for (let k2 = Math.max(k, 1); k2 < n; k2++) {
          const add = transfer.step[k]![k2]!;
          if (add >= 0) next[k2] = better(next[k2], { known: state.known + add, from: state.from });
        }
      }
      across = next;
    }
  }
  return undefined;
}

/** The parts a keyword across holes spans, as a message shows them: holes as `…`, the outer parts cut near the keyword. */
export function partsShown(runs: readonly QueryPiece[]): string {
  const cut = (text: string, end: boolean): string => (text.length <= 24 ? text : end ? `…${text.slice(-23)}` : `${text.slice(0, 23)}…`);
  return runs
    .map((run, i) =>
      !isText(run) ? "…" : runs.length > 1 && i === 0 ? cut(run.text, true) : runs.length > 1 && i === runs.length - 1 ? cut(run.text, false) : run.text,
    )
    .join("");
}

/**
 * The first problem of a string the analyzer knows in parts, in order. With every part known, the
 * whole text in its role. Otherwise each known run in its role (where text built at run time comes
 * before it, the run is judged from its own start), and, where text built at run time follows it,
 * its last script must end inside it ({@link fragmentProblem}). With `boundaries`, a run also fails
 * where it carries at least {@link MIN_KEYWORD_PART} characters of `javascript:` that text built at
 * run time could complete: at its start after such text ({@link startsWithKeywordEnd}), at its end
 * before it ({@link endsWithKeywordStart}), or as a piece of the keyword between two
 * ({@link isKeywordPiece}); and the runs fail together where, read in order across the holes, they
 * supply that many characters of one keyword ({@link keywordAcross}).
 */
export function sequenceProblem(pieces: readonly QueryPiece[], role: QueryRole, options: SequenceOptions = {}): QueryScript | undefined {
  const runs = joinPieces(pieces);
  const whole = (text: string): QueryScript | undefined => (options.blank ? stringScriptProblem(text) : queryScriptProblem(text, role, options.operator));
  if (runs.every(isText)) return whole(runs.map((run) => (run as { text: string }).text).join(""));
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!;
    if (!isText(run)) continue;
    const before = runs[i - 1];
    const after = runs[i + 1] as { readonly hole: "any" | "term" } | undefined;
    if (options.boundaries && before !== undefined && after?.hole === "any" && isKeywordPiece(run.text)) {
      return { script: "", text: edge(run.text, false), problem: "text built at run time around it may complete javascript: with it", kind: "split" };
    }
    if (options.boundaries && before !== undefined && startsWithKeywordEnd(run.text)) {
      return { script: "", text: edge(run.text, false), problem: "text built at run time before it may complete javascript: with it", kind: "split" };
    }
    if (options.boundaries && after?.hole === "any" && endsWithKeywordStart(run.text)) {
      return { script: "", text: edge(run.text, true), problem: "text built at run time after it may complete javascript: with it", kind: "split" };
    }
    const problem = after === undefined ? whole(run.text) : fragmentProblem(run.text, role, options.operator, after.hole);
    if (problem) return problem;
  }
  const across = options.boundaries ? keywordAcross(runs) : undefined;
  if (across) {
    return {
      script: "",
      text: partsShown(runs.slice(across.from, across.to + 1)),
      problem: "text built at run time between these parts, even none, may complete javascript: with them",
      kind: "split",
    };
  }
  return undefined;
}

/**
 * One known run of a string built at run time, with text built at run time after it (`follower`):
 * it passes in its role, and its last script ends inside it, or, before a `term` hole, at its end.
 */
export function fragmentProblem(text: string, role: QueryRole, operator: string | undefined, follower: "any" | "term"): QueryScript | undefined {
  if (role === "either") {
    const asQuery = fragmentProblem(text, "query", undefined, follower);
    if (!asQuery) return undefined;
    const asValue = fragmentProblem(text, "value", undefined, follower);
    if (!asValue) return undefined;
    return startsWithKeyword(text) ? asValue : asQuery;
  }
  const problem = queryScriptProblem(text, role, operator);
  if (problem) return problem;
  const last = keywordMatches(text).at(-1);
  if (!last || scriptClosed(text, last, role, operator, follower)) return undefined;
  return { script: scriptAt(text, last.end, ""), problem: "text built at run time follows it in the same value", kind: "open" };
}

const endsWithOddCarets = (text: string): boolean => {
  let n = 0;
  while (n < text.length && text.charAt(text.length - 1 - n) === "^") n++;
  return n % 2 === 1;
};

/**
 * Whether the script `match` starts ends inside `text`, or at its end before a `term` hole. In a
 * query: at the `^` that ends its term when a known character other than `^` follows that `^` here,
 * or at the next `@` of an `@` operator's value; a `term` hole ends it too, unless `text` ends with an
 * odd run of carets, which the hole's `^` would make `^^`, an escaped caret. In a value: only at the
 * next `@` of an `@` operator's value.
 */
function scriptClosed(text: string, match: KeywordMatch, role: "query" | "value", operator: string | undefined, follower: "any" | "term"): boolean {
  if (role === "value") return isAtOperator(operator) && text.indexOf("@", match.end) !== -1;
  for (const group of parseEncodedQuery(text).groups) {
    for (const term of group.terms) {
      if (term.valueStart === undefined || term.valueEnd === undefined || match.start < term.valueStart || match.start >= term.valueEnd) continue;
      if (term.valueEnd + 1 < text.length) return true;
      if (isAtOperator(term.operator) && text.slice(match.end, term.valueEnd).includes("@")) return true;
      return follower === "term" && term.valueEnd === text.length && !endsWithOddCarets(text);
    }
  }
  return false;
}
