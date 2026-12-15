// Fallback scanner for scripts acorn cannot parse, and the analyzer's fail-closed path
// (reviews/07 §5.4). Pure: no I/O.
//
// The scanner blanks comments and the contents of string, template and regex literals
// with spaces of equal length, keeping line breaks, so every offset, line and column of
// the masked text is the one of the user's file. It then matches the method and global
// names of the effect catalogue on the masked text and reports the same safety rule IDs
// as the AST rules, with `confidence: "medium"`. The response still blocks on ES-SYNTAX,
// but the agent learns the write intent in the same round.
//
// Every step is linear in the script length. Where the masking cannot tell what a broken
// construct means, it masks less, never more (fail closed): an unterminated block comment,
// string or regex ends at its line break, and when a template literal never closes, every
// template from that one on ends at its line break.
//
// Receivers are typed only by `x = new Class(…)` assignments and by catalogued global
// names; any other receiver is looked up by the bare method name, as in api.ts (an entry with
// `bare: false` only in a script whose code or strings name its class). ECMAScript built-ins
// (`Object.create`, `JSON.parse`) have no effects.
//
// The never list (B-019) is matched too: a record write on a listed table whose receiver is
// typed by such an assignment (a literal table, or literals joined by `+`), a `setProperty` with
// such a name, a `GlideMultipleUpdate`/`GlideMultipleDelete` of such a table, and a write of
// `sys_properties` in a script with a string that names a listed property. A row narrowed to
// fields counts whatever fields the script sets: the scan cannot tell them. And since only this
// scan judges such a script, it fails closed: when the text names a listed table or property
// anywhere (a whole word, in any case, a prefix pattern too) and the scan sees any write, that row
// is refused for the ops of the write. A write is the name of a record-write method anywhere
// outside strings and comments, called or not (also as a literal key, `gr['deleteRecord']`),
// `setProperty`, `GlideProperties.set`, a GlideMultiple* global, and a call whose method the scan
// cannot name (`gr[m]()`) or that runs a function with another `this` (`.call`, `.apply`,
// `.bind`), which counts as every op; a tagged template counts as a call.
//
// WRITE-UNRESOLVED-TABLE (B-036) counts a record write whose record the scan cannot tie to tables
// it spells: the record is created there, or held in a variable whose every assignment creates one
// (`new GlideRecord('x_acme_t')`, `A4S.table(…)`, GlideQuery). A variable, of a record or of a
// table's name, is followed only when its name is plain (`isPlain`): every occurrence that may bind
// or write it is an assignment the scan lists, and each value of a table's name is spelled whole
// (`'x_acme_{0}'.replace(…)` is not). A parameter (of a method under any name too), a loop
// or catch variable, a pattern anywhere, a function or class of that name, a member of that name
// written (`this.gr = …`), and an identifier escape or an `import` in the script leave it open. So
// are a method taken without a call, `.call`, any write in a script with a `with`, a record class
// the script replaces and a GlideMultiple* global without a spelled table (fail closed); the rules
// of a tied table are reported at the write. The never list's own matching does not use that
// test: for it, more spellings is the strict side. The scan does not report what it cannot tell
// from ordinary code: a call of a computed member (`x[m]()`) on a value that is not created as a
// record (META-WRAPPER-INTERNAL refuses it), `f.call(x)` of a function not named as a write method,
// and `insert` or `update` of such a value read without a call, unless it is called in place or
// stored in a variable the script calls; nor those two words as an object's keys.
//
// It also reports PERF-HUGE-TABLE (FIX-006) when a string literal is a huge table's name and no
// string literal holds a `sys_created_on` window (perf.ts `hugeTableTextFinding`): the scan
// cannot read a query's filter. And it reports CORR-UPDATE-UNLOADED (FIX-088) for a write on a
// variable whose record no call in the text loads (scan-loads.ts).

import { CATALOGUE, knownClass, lookupBareMethod, lookupMethod, serverGlobal, stripGlobal, tableEffects, type ArgCondition } from "./api.js";
import { keywordAcross, keywordMatches, partsShown, sequenceProblem, stringScriptProblem, type QueryPiece } from "./encoded-query.js";
import {
  NEVER_OPS,
  NEVER_RULES,
  neverNamesIn,
  neverPropertyHit,
  neverPropertyMentions,
  neverSpelledTableHits,
  neverTableHits,
  normalizeNeverName,
  type NeverOp,
  type NeverMatcher,
} from "../never/index.js";
import { HEAVY_RULE, type PolicyFinding, type RuleDef } from "./policy/prerun.js";
import { hugeTableTextFinding } from "./rules/perf.js";
import {
  computedMemberFinding,
  printPathFinding,
  printPathMember,
  SCOPE_MEMBERS,
  scopeMemberFinding,
  unloadedScanFinding,
  WRAPPER_INTERNALS,
  wrapperInternalFinding,
} from "./rules/correctness.js";
import {
  NEVER_DML_METHODS,
  neverGlobalOps,
  neverMentionEffect,
  neverMethodOps,
  neverNamedEffect,
  neverPropertyEffect,
  neverTableEffect,
  type NameSource,
} from "./rules/never.js";
import { QUERY_METHODS, QUERY_SCRIPT_RULE, QUERY_SCRIPT_WHY, reachesDefiner, RECORD_GETTERS, shownScript } from "./rules/query-script.js";
import { UNRESOLVED_TABLE_RULE, unresolvedTableEffect } from "./rules/unresolved-table.js";
import { unloadedWrites } from "./scan-loads.js";
import { scannedNames } from "./scan-names.js";
import type { Source } from "./source.js";
import { spelledNameTest } from "./spelled.js";
import { DEFAULT_ES_LEVEL, ENGINE_VERSION, type Analysis, type AnalyzeOptions, type Finding } from "./types.js";

export const ANALYZER_INTERNAL = "ANALYZER-INTERNAL";

/** String tests whose literal argument never becomes part of the result (`q.indexOf('javascript:')`). */
const STRING_TESTS: ReadonlySet<string> = new Set(["indexOf", "lastIndexOf", "startsWith", "endsWith", "includes", "search", "match", "test", "split"]);

/** How many times the scan looks again for a keyword across literals after setting aside literals no text can join; past it, it does not pass. */
const MAX_ACROSS_ROUNDS = 64;

/** Brackets around a name the scan looks at to tell whether it is in a pattern or a list of parameters; past it, the name counts as one of them. */
const MAX_BRACKETS = 64;

/** How far back the scan looks for the variable a value is written to; past it, the value counts as called. */
const MAX_VALUE_SCAN = 512;

/** How far back the scan looks for the `(` of a literal's call; past it the literal is judged as a part. */
const MAX_ARGUMENTS_SCAN = 4096;

/** The record classes whose getters give field data, never the text of their arguments. */
const GETTER_CLASSES: ReadonlySet<string> = new Set(["GlideRecord", "GlideRecordSecure", "GlideAggregate"]);

/** Query and logging calls by their whole name, whose literal arguments no text can join. */
const ALONE_CALLS: ReadonlySet<string> = new Set([
  "A4S.count",
  "GlideQuery.parse",
  "GlideFilter",
  "GlideFilter.checkRecord",
  "gs.info",
  "gs.warn",
  "gs.error",
  "gs.debug",
  "gs.log",
  "gs.print",
  "gs.addInfoMessage",
  "gs.addErrorMessage",
]);

/** The text after a `javascript:` outside a string literal that a finding shows (cut again to 80 characters). */
const SHOWN_REST = 120;

/** Rules this module emits besides the catalogue's safety rules (PERF-HUGE-TABLE as perf.ts defines it). */
export const FALLBACK_RULES: readonly RuleDef[] = [
  { id: ANALYZER_INTERNAL, tier: "R", suppressible: false },
  { id: HEAVY_RULE, tier: "R", suppressible: false },
];

export interface StringLiteral {
  /** Offset of the opening quote. */
  start: number;
  /** Offset just past the closing quote. */
  end: number;
  /** The contents with escapes decoded. */
  value: string;
}

/** A template literal's parts (B-019): its strings, and its `${…}` code as offsets into the text. */
export interface TemplateParts {
  /** Offset of the opening backtick. */
  start: number;
  /** Offset just past the closing backtick, or the end of its line when it does not close. */
  end: number;
  /** The literal parts with escapes decoded, in order: one more than `holes`. */
  quasis: string[];
  /** The code of each `${…}`: from just after `${` to its `}`. */
  holes: Array<{ start: number; end: number }>;
}

/** A comment the masker found: a line comment to the end of its line, a block comment to its closing mark (B-020's trailer rule reads them). */
export interface CommentSpan {
  /** Offset of its opening mark. */
  start: number;
  /** Offset just past it: past a block comment's closing mark, or at the end of its line. */
  end: number;
  /** A block comment. */
  block: boolean;
  /** False for a block comment without a closing mark, which the masker ends at its line break (fail closed). */
  closed: boolean;
}

export interface MaskedSource {
  /** As long as the input: comments and literal contents are spaces, line breaks are kept. */
  text: string;
  /** The terminated `'…'` and `"…"` literals, in source order. */
  strings: StringLiteral[];
  /** The template literals, in the order they close. */
  templates: TemplateParts[];
  /** The comments, in source order. */
  comments: CommentSpan[];
}

// ---------------------------------------------------------------------------------------
// Masking

const REGEX_KEYWORDS = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
/** Words after which `[` opens an array literal or a pattern, not a member (FIX-041). */
const ARRAY_AFTER: ReadonlySet<string> = new Set([...REGEX_KEYWORDS, "var", "let", "const"]);
/** A computed key that is a number literal (`[0]`, `[-1]`, `[1e3]`): no member's name (FIX-041). */
const NUMBER_KEY = /^[-+]?\.?\d[\w.]*$/;
const isLineBreak = (c: string | undefined): boolean => c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029";
const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);
const isWordChar = (c: string): boolean => /[\w$\\]/.test(c) || (c.charCodeAt(0) >= 0x80 && !/\s/.test(c));

/** Blanks comments and literal contents with equal-length spaces; see the module comment. */
export function maskSource(text: string): MaskedSource {
  const first = mask(text, Infinity);
  const { unterminatedTemplate, ...masked } = first.unterminatedTemplate === undefined ? first : mask(text, first.unterminatedTemplate);
  return masked;
}

/** One masking pass. Templates that start at or after `lineBoundFrom` end at their line break. */
function mask(text: string, lineBoundFrom: number): MaskedSource & { unterminatedTemplate?: number } {
  const n = text.length;
  const out = text.split("");
  const strings: StringLiteral[] = [];
  const comments: CommentSpan[] = [];
  const blank = (from: number, to: number): void => {
    for (let k = from; k < Math.min(to, n); k++) if (!isLineBreak(text[k])) out[k] = " ";
  };
  const lineEnd = (from: number): number => {
    let k = from;
    while (k < n && !isLineBreak(text[k])) k++;
    return k;
  };
  // Open template literals; `depth` counts the braces inside the current `${…}`; `from` is where
  // the current literal part (or `${…}`) starts.
  const templates: Array<{ start: number; depth: number; from: number; quasis: string[]; holes: Array<{ start: number; end: number }> }> = [];
  const parts: TemplateParts[] = [];
  let inTemplate = false;
  // The last significant token, for the regex-or-division choice: "" at the start, "w:<word>",
  // or a punctuator; a literal counts as ")".
  let prev = "";
  // The next "*/" at or after some earlier search start; -1 when there is none.
  let commentClose = -2;
  let i = 0;
  while (i < n) {
    const c = text[i]!;
    if (inTemplate) {
      const top = templates[templates.length - 1]!;
      if (c === "`" || (isLineBreak(c) && top.start >= lineBoundFrom)) {
        templates.pop();
        top.quasis.push(decodeEscapes(text.slice(top.from, i)));
        parts.push({ start: top.start, end: c === "`" ? i + 1 : i, quasis: top.quasis, holes: top.holes });
        inTemplate = false;
        prev = ")";
        if (c === "`") i++;
      } else if (c === "$" && text[i + 1] === "{") {
        top.quasis.push(decodeEscapes(text.slice(top.from, i)));
        top.from = i + 2;
        top.depth = 0;
        inTemplate = false;
        prev = "{";
        i += 2;
      } else {
        const width = c === "\\" ? 2 : 1;
        blank(i, i + width);
        i += width;
      }
      continue;
    }
    if (isSpace(c)) {
      i++;
    } else if (c === "/" && text[i + 1] === "/") {
      const end = lineEnd(i);
      blank(i, end);
      comments.push({ start: i, end, block: false, closed: true });
      i = end;
    } else if (c === "/" && text[i + 1] === "*") {
      if (commentClose !== -1 && commentClose < i + 2) commentClose = text.indexOf("*/", i + 2);
      const end = commentClose === -1 ? lineEnd(i) : commentClose + 2;
      blank(i, end);
      comments.push({ start: i, end, block: true, closed: commentClose !== -1 });
      i = end;
    } else if (c === "/" && regexAllowed(prev)) {
      const end = regexEnd(text, i);
      if (end !== undefined) blank(i + 1, end - 1);
      prev = end === undefined ? "/" : ")";
      i = end ?? i + 1;
    } else if (c === "'" || c === '"') {
      let k = i + 1;
      while (k < n && text[k] !== c && text[k] !== "\n" && text[k] !== "\r") k += text[k] === "\\" ? 2 : 1;
      const closed = k < n && text[k] === c;
      blank(i + 1, k);
      if (closed) strings.push({ start: i, end: k + 1, value: decodeEscapes(text.slice(i + 1, k)) });
      prev = ")";
      i = closed ? k + 1 : Math.min(k, n);
    } else if (c === "`") {
      templates.push({ start: i, depth: 0, from: i + 1, quasis: [], holes: [] });
      inTemplate = true;
      i++;
    } else if (c === "{" || c === "}") {
      const top = templates[templates.length - 1];
      if (c === "}" && top && top.depth === 0) {
        top.holes.push({ start: top.from, end: i });
        top.from = i + 1;
        inTemplate = true;
      } else if (top) top.depth += c === "{" ? 1 : -1;
      prev = c;
      i++;
    } else if (isWordChar(c)) {
      let k = i + 1;
      while (k < n && isWordChar(text[k]!)) k++;
      prev = `w:${text.slice(i, k)}`;
      i = k;
    } else {
      prev = c;
      i++;
    }
  }
  return { text: out.join(""), strings, templates: parts, comments, ...(templates.length > 0 ? { unterminatedTemplate: templates[0]!.start } : {}) };
}

function regexAllowed(prev: string): boolean {
  if (prev.startsWith("w:")) return REGEX_KEYWORDS.has(prev.slice(2));
  return prev !== ")" && prev !== "]";
}

/** The offset just past the closing `/` of a regex literal at `start`; undefined when it does not close on its line. */
function regexEnd(text: string, start: number): number | undefined {
  let inClass = false;
  for (let k = start + 1; k < text.length; k++) {
    const c = text[k];
    if (isLineBreak(c)) return undefined;
    if (c === "\\") {
      if (isLineBreak(text[k + 1])) return undefined;
      k++;
    } else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) return k + 1;
  }
  return undefined;
}

const ESCAPE = /\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[^])/g;
const SIMPLE_ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" };

/** Decodes the escapes of a string literal or an identifier (`\u0065val` is `eval`). */
function decodeEscapes(raw: string): string {
  if (!raw.includes("\\")) return raw;
  return raw.replace(ESCAPE, (_, e: string) => {
    if (e.startsWith("u{")) return String.fromCodePoint(Math.min(parseInt(e.slice(2, -1), 16), 0x10ffff));
    if ((e.startsWith("u") || e.startsWith("x")) && e.length > 1) return String.fromCharCode(parseInt(e.slice(1), 16));
    return SIMPLE_ESCAPES[e] ?? (isLineBreak(e) ? "" : e);
  });
}

// ---------------------------------------------------------------------------------------
// Matching the effect catalogue on the masked text

const WORD = /(?:[\p{ID_Continue}$\u200c\u200d]|\\u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\}))+/gu;
const WORD_AT = new RegExp(WORD.source, "uy");
const ASSIGNMENT = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*=(?![=>])\s*(?:new\s+([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(\s*)?/g;
/**
 * Writes of a variable the scan cannot read (B-019): a compound assignment or `++`/`--`, and the
 * parameters, catch and loop variables a value reaches from elsewhere. The names are in the groups.
 */
const OTHER_WRITES: readonly RegExp[] = [
  /(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])=(?!=)/g,
  /(?:\+\+|--)\s*([A-Za-z_$][\w$]*)|(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?:\+\+|--)/g,
  /\bfunction\b[^(]{0,200}\(([^)]{0,2000})\)/g,
  /\(([^()]{0,2000})\)\s*=>/g,
  /([A-Za-z_$][\w$]*)\s*=>/g,
  /\bcatch\s*\(([^)]{0,200})\)/g,
  /\bfor\s*(?:each\s*)?\(\s*(?:var\s+|let\s+|const\s+)?([A-Za-z_$][\w$]*)\s+(?:in|of)\b/g,
];
const IDENTIFIER = /[A-Za-z_$][\w$]*/g;
/** A name that is called, directly, as a tag, or through `.call`, `.apply` or `.bind`. */
const CALLED_NAME = /(?<![\w$.])([A-Za-z_$][\w$]*)\s*(?:(?:\?\.\s*)?\(|`|(?:\?\s*)?\.\s*(?:call|apply|bind)\b)/g;
/** What may follow an expression that is the whole value of an assignment: the end of the expression, or the next statement's first word. */
const VALUE_END = /(?!(?:in|instanceof)\b)[;,)}\w$]/y;
/** What writes the name or member before it, a first `=` apart: a compound assignment, `++` or `--`, or the `in` or `of` of a loop head; sticky. */
const WRITES_NAME = /\s*(?:(?:\*\*|<<|>>>?|&&|\|\||\?\?|[-+*/%&|^])=(?!=)|\+\+|--|(?:in|of)\b)/y;
/** `=`, not `==`, `===` or `=>`; sticky. */
const PLAIN_ASSIGN = /\s*=(?![=>])/y;
/**
 * Text the masker may read otherwise than Rhino: an XML literal, whose text may hold a quote, and
 * a regular expression after `)` or `]`, which it takes for a division.
 */
const MISREAD = /(?:[=(,[:?&|;{}]|(?<![\w$.])return)\s*<(?=[\p{L}>!?_@{])|[)\]]\s*\/(?![/*=])[^\n]{0,512}['"`]/u;
/** `new` and the wrapper's `A4S.table(`: what may name the table of a record. */
const NEW_AT = /(?<![\w$.])new\s+/g;
const TABLE_HELPER = /(?<![\w$.])A4S\s*\.\s*table\s*\(/g;
/** Ways one expression may spell kept at most; past it, the expression is unknown. */
const MAX_SPELLINGS = 16;
/** Variables followed inside one another at most. */
const MAX_SPELL_DEPTH = 8;
/** Characters of one operand the scan skips at most to find its end. */
const MAX_OPERAND = 512;
/** The classes whose first argument is a record's table. */
const RECORD_CLASSES: ReadonlySet<string> = new Set([
  "GlideRecord",
  "GlideRecordSecure",
  "GlideAggregate",
  "GlideQuery",
  "GlideMultipleUpdate",
  "GlideMultipleDelete",
]);
/** The classes whose instances have record-write methods, and the calls that return one. */
const WRITABLE_CLASSES: ReadonlySet<string> = new Set(["GlideRecord", "GlideRecordSecure", "GlideQuery"]);
const WRITABLE_CALLS: ReadonlySet<string> = new Set(["A4S.table", "GlideQuery.parse"]);
/** Record-write methods whose name is an ordinary word too: named alone, they count only where the scan sees a way to take one. */
const COMMON_WRITE_NAMES: ReadonlySet<string> = new Set(["insert", "update"]);
/** The characters of a table name: a known part with any other cannot be part of one. */
const TABLE_NAME_PART = /^[A-Za-z0-9_]*$/;

/**
 * True when `new <name>(…)` may create a record, so its first argument may name a table: a
 * record class, or a class the scan does not know (the script's own, an alias, a computed one).
 * A class the catalogue or ECMAScript knows otherwise (`GlideDateTime`, `Error`, `Date`) does not.
 */
function mayCreateRecord(name: string): boolean {
  const bare = stripGlobal(name);
  if (RECORD_CLASSES.has(bare)) return true;
  return knownClass(bare) === undefined && serverGlobal(bare.split(".")[0]!) === undefined && !CATALOGUE.globals.some((entry) => entry.name === bare);
}
/** Longest member chain followed; longer chains are untyped receivers. */
const MAX_CHAIN = 8;
/** Distinct typed receivers kept per variable; past it the variable is also untyped. */
const MAX_RECEIVERS = 8;

/** A member key the scan reads: a number, or one string literal (masked to its quotes); sticky. */
const READ_KEY = /\s*(?:\d+|(['"])[^'"\n]*\1)\s*\]/y;

interface Receiver {
  /** The class or global; absent when not known. */
  name?: string;
  table: string | null;
}

interface Hit {
  offset: number;
  rule: string;
  what: string;
  effects: string[];
}

/** The safety findings of an unparseable script, in source order. */
export function fallbackFindings(source: Source, options: Pick<AnalyzeOptions, "raw" | "files"> = {}): Finding[] {
  const masked = maskSource(source.text);
  const { text: m, strings, templates } = masked;
  const templateAt = new Map(templates.map((t) => [t.start, t]));
  const stringAt = new Map(strings.map((s) => [s.start, s]));
  const skip = (k: number): number => {
    while (k < m.length && isSpace(m[k])) k++;
    return k;
  };
  const back = (k: number): number => {
    while (k >= 0 && isSpace(m[k])) k--;
    return k;
  };
  const wordAt = (k: number): string | undefined => {
    WORD_AT.lastIndex = k;
    return WORD_AT.exec(m)?.[0];
  };

  // A `bare: false` entry of the catalogue (FIX-063) counts on a receiver the scan cannot type
  // when the script names its class: a word of its code, or of a string, a template's text or
  // literals joined by `+` (`'Glide' + 'Properties'`).
  let classWords: ReadonlySet<string> | undefined;
  const namesClass = (cls: string): boolean => {
    classWords ??= new Set([
      ...[...m.matchAll(WORD)].map((w) => decodeEscapes(w[0])),
      ...[...strings.map((s) => s.value), ...templates.flatMap((t) => t.quasis), ...joinedStrings()].flatMap((text) => text.match(/[\w$]+/g) ?? []),
    ]);
    return classWords.has(cls.slice(cls.lastIndexOf(".") + 1));
  };
  /** Property-write methods too common to match on any receiver (`set`): on one the scan cannot type, their name is checked anyway. */
  const untypedPropertyMethods = new Set(CATALOGUE.methods.filter((e) => !e.bare && e.rule === "WRITE-PROPERTY").map((e) => e.method));

  // Receivers typed by assignments: `gr = new GlideRecord('incident')`. Any other assignment
  // makes the variable untyped too.
  const variables = new Map<string, Map<string, Receiver>>();
  for (const match of m.matchAll(ASSIGNMENT)) {
    const receivers = variables.get(match[1]!) ?? new Map<string, Receiver>();
    const receiver: Receiver =
      match[2] === undefined ? { table: null } : { name: stripGlobal(match[2].replace(/\s+/g, "")), table: literalsAt(match.index + match[0].length) ?? null };
    if (receivers.size < MAX_RECEIVERS) receivers.set(`${receiver.name ?? ""}|${receiver.table ?? ""}`, receiver);
    else receivers.set("|", { table: null });
    variables.set(match[1]!, receivers);
  }

  /** The string value of the argument at `k`, when it is a literal followed by `,` or `)`. */
  function literalArg(k: number): string | undefined {
    const s = stringAt.get(k);
    const after = s && m[skip(s.end)];
    return after === "," || after === ")" ? s!.value : undefined;
  }

  /** The string value of the argument at `k` when it is literals joined by `+` (`'sys_' + 'audit'`), followed by `,` or `)`. */
  function literalsAt(k: number): string | undefined {
    let value = "";
    for (let at = k; ;) {
      const s = stringAt.get(at);
      if (!s) return undefined;
      value += s.value;
      const next = skip(s.end);
      if (m[next] === "," || m[next] === ")") return value;
      if (m[next] !== "+") return undefined;
      at = skip(next + 1);
    }
  }

  // Names the scan can spell (B-019): a literal, a template, literals and variables joined by `+`,
  // the branches of `?:`, `||`, `&&` and `??`, and a variable whose every assignment the scan can
  // spell. Any other part is unknown (null).
  type Spelling = Array<string | null>;
  const UNKNOWN_SPELLING: Spelling[] = [[null]];
  const assignedAt = new Map<string, number[]>();
  for (const match of m.matchAll(ASSIGNMENT)) {
    const name = match[1]!;
    const sites = assignedAt.get(name) ?? [];
    sites.push(skip(m.indexOf("=", match.index + name.length) + 1));
    assignedAt.set(name, sites);
  }
  const writtenOtherwise = new Set<string>();
  for (const pattern of OTHER_WRITES) {
    for (const match of m.matchAll(pattern)) {
      for (const group of match.slice(1)) for (const name of group?.match(IDENTIFIER) ?? []) writtenOtherwise.add(name);
    }
  }
  const key = (spelling: Spelling): string => JSON.stringify(spelling);
  const union = (a: readonly Spelling[], b: readonly Spelling[]): Spelling[] => {
    const out = new Map<string, Spelling>();
    for (const spelling of [...a, ...b]) out.set(key(spelling), spelling);
    return out.size > MAX_SPELLINGS ? UNKNOWN_SPELLING : [...out.values()];
  };
  const joined = (a: Spelling, b: Spelling): Spelling => {
    const out = [...a];
    for (const part of b) {
      const last = out[out.length - 1];
      if (part !== null && typeof last === "string") out[out.length - 1] = last + part;
      else if (part !== null || last !== null) out.push(part);
    }
    return out;
  };
  const product = (a: readonly Spelling[], b: readonly Spelling[]): Spelling[] =>
    a.length * b.length > MAX_SPELLINGS
      ? UNKNOWN_SPELLING
      : union(
          [],
          a.flatMap((x) => b.map((y) => joined(x, y))),
        );

  /** Whether a value assigned to a variable ends at offset `end`: nothing goes on with it (a member, a call, an operator), on the next line either. */
  function isValueEnd(end: number): boolean {
    const after = skip(end);
    VALUE_END.lastIndex = after;
    return after >= m.length || VALUE_END.test(m);
  }

  /** The end of an operand the scan cannot spell: the next `+`, `,`, `?`, `:` or closing bracket outside brackets. */
  function operandEnd(k: number): number {
    let depth = 0;
    for (let at = k; at < m.length && at < k + MAX_OPERAND; at++) {
      const c = m[at]!;
      const literal = stringAt.get(at) ?? templateAt.get(at);
      if (literal) {
        at = literal.end - 1;
        continue;
      }
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) {
        if (depth === 0) return at;
        depth--;
      } else if (depth === 0 && (",;?:|&".includes(c) || (c === "+" && m[at + 1] !== "+" && m[at + 1] !== "=" && m[at - 1] !== "+"))) return at;
    }
    return Math.min(m.length, k + MAX_OPERAND);
  }

  /**
   * A record's table is being told (B-036), not the never list's names: there a name counts only
   * when it is plain (see `isPlain`), as a spelling too few hides a write. For the never list a
   * spelling too many is the strict side.
   */
  let tying = false;
  const spelledNames = new Map<string, Spelling[]>();
  const tiedNames = new Map<string, Spelling[]>();
  const spelling = new Set<string>();
  function variableSpellings(name: string, depth: number): Spelling[] {
    if (tying && !isPlain(name)) return UNKNOWN_SPELLING;
    const spelled = tying ? tiedNames : spelledNames;
    const known = spelled.get(name);
    if (known) return known;
    const sites = assignedAt.get(name);
    if (!sites || writtenOtherwise.has(name) || sites.length > MAX_SPELLINGS || spelling.has(name) || depth >= MAX_SPELL_DEPTH) return UNKNOWN_SPELLING;
    spelling.add(name);
    let out: Spelling[] = [];
    for (const at of sites) {
      const { spellings, end } = spellExpression(at, depth + 1);
      // `'x_acme_{0}'.replace(…)`: what is spelled is a part of the value.
      out = union(out, tying && !isValueEnd(end) ? UNKNOWN_SPELLING : spellings);
    }
    spelling.delete(name);
    spelled.set(name, out);
    return out;
  }

  function spellOperand(k: number, depth: number): { spellings: Spelling[]; end: number } {
    const literal = stringAt.get(k);
    if (literal) return { spellings: [[literal.value]], end: literal.end };
    const template = templateAt.get(k);
    if (template) {
      let out: Spelling[] = [[template.quasis[0] ?? ""]];
      template.holes.forEach((hole, i) => {
        const inner = depth < MAX_SPELL_DEPTH ? spellExpression(skip(hole.start), depth + 1) : undefined;
        const exact = inner !== undefined && skip(inner.end) >= hole.end;
        out = product(product(out, exact ? inner.spellings : UNKNOWN_SPELLING), [[template.quasis[i + 1] ?? ""]]);
      });
      return { spellings: out, end: template.end };
    }
    if (m[k] === "(") {
      const inner = spellExpression(skip(k + 1), depth);
      const close = skip(inner.end);
      return m[close] === ")" ? { spellings: inner.spellings, end: close + 1 } : { spellings: UNKNOWN_SPELLING, end: operandEnd(k) };
    }
    const word = wordAt(k);
    if (word !== undefined && !/^\d/.test(word)) {
      const after = m[skip(k + word.length)];
      if (after !== "." && after !== "(" && after !== "[" && after !== "`")
        return { spellings: variableSpellings(decodeEscapes(word), depth), end: k + word.length };
    }
    return { spellings: UNKNOWN_SPELLING, end: operandEnd(k) };
  }

  function spellSum(k: number, depth: number): { spellings: Spelling[]; end: number } {
    let out: Spelling[] = [[]];
    for (let at = k; ;) {
      const operand = spellOperand(at, depth);
      out = product(out, operand.spellings);
      const next = skip(operand.end);
      if (m[next] !== "+" || m[next + 1] === "+" || m[next + 1] === "=" || next <= at) return { spellings: out, end: operand.end };
      at = skip(next + 1);
    }
  }

  /** The ways the expression at `k` may spell, and where it ends. */
  function spellExpression(k: number, depth: number): { spellings: Spelling[]; end: number } {
    let { spellings: out, end } = spellSum(k, depth);
    for (;;) {
      const at = skip(end);
      if (m[at] === "?" && m[at + 1] !== "?" && m[at + 1] !== ".") {
        const consequent = spellExpression(skip(at + 1), depth);
        const colon = skip(consequent.end);
        if (m[colon] !== ":") return { spellings: UNKNOWN_SPELLING, end: colon };
        const alternate = spellExpression(skip(colon + 1), depth);
        return { spellings: union(consequent.spellings, alternate.spellings), end: alternate.end };
      }
      const pair = m.slice(at, at + 2);
      if (pair !== "||" && pair !== "&&" && pair !== "??") return { spellings: out, end };
      const right = spellSum(skip(at + 2), depth);
      out = union(out, right.spellings);
      end = right.end;
    }
  }

  /** Where the first argument of each `new …(` and `A4S.table(` starts: the names a record's table may have. */
  function tableArguments(): number[] {
    const out: number[] = [];
    const argumentAt = (paren: number): void => {
      if (m[paren] === "(") out.push(skip(paren + 1));
    };
    for (const match of m.matchAll(NEW_AT)) {
      // The class: names, dots and computed members (`global['GlideRecord']`), then its `(`.
      let at = match.index + match[0].length;
      const names: string[] = [];
      let computed = false;
      for (let steps = 0; steps < MAX_CHAIN * 2; steps++) {
        const word = wordAt(at);
        if (word !== undefined) {
          names.push(decodeEscapes(word));
          at = skip(at + word.length);
        } else if (m[at] === "[") {
          computed = true;
          at = skip(operandEnd(at + 1) + 1);
        }
        if (m[at] === ".") at = skip(at + 1);
        else if (m[at] !== "[") break;
      }
      if (computed || mayCreateRecord(names.join("."))) argumentAt(at);
    }
    for (const match of m.matchAll(TABLE_HELPER)) argumentAt(match.index + match[0].length - 1);
    return out;
  }

  /** The dotted name that ends just before offset `dot` (`sn_fd.FlowAPI` in `sn_fd.FlowAPI.startFlow`). */
  function receiverBefore(dot: number): string | undefined {
    const names: string[] = [];
    let k = back(dot - 1);
    while (names.length < MAX_CHAIN) {
      let start = k + 1;
      while (start > 0 && isWordChar(m[start - 1]!)) start--;
      const word = start <= k ? m.slice(start, k + 1) : "";
      if (word === "" || /^\d/.test(word)) return undefined;
      names.unshift(decodeEscapes(word));
      const before = back(start - 1);
      if (m[before] !== "." || m[before - 1] === ".") return names.join(".");
      k = back(before - (m[before - 1] === "?" ? 2 : 1));
    }
    return undefined;
  }

  function receiversOf(name: string | undefined): Receiver[] {
    if (name === undefined) return [{ table: null }];
    const assigned = name.includes(".") ? undefined : variables.get(name);
    if (assigned) return [...assigned.values()];
    if (serverGlobal(name.split(".")[0]!)?.id === "ecmascript") return [];
    return [{ name: stripGlobal(name), table: null }];
  }

  function holds(condition: ArgCondition | undefined, paren: number | undefined): boolean {
    if (!condition || paren === undefined || condition.arg !== 0) return true;
    const arg = skip(paren + 1);
    if (condition.equals !== undefined) {
      const word = wordAt(arg);
      const after = word === undefined ? undefined : m[skip(arg + word.length)];
      if ((word !== "true" && word !== "false") || (after !== "," && after !== ")")) return true;
      return (word === "true") === condition.equals;
    }
    return !(condition.constant === false && literalArg(arg) !== undefined);
  }

  const hits = new Map<string, Hit>();
  const hit = (offset: number, rule: string, what: string, effect: string): void => {
    const found = hits.get(`${offset}|${rule}`);
    if (!found) hits.set(`${offset}|${rule}`, { offset, rule, what, effects: [effect] });
    else if (!found.effects.includes(effect)) found.effects.push(effect);
  };

  /** Writes of `sys_properties`, for the never list's property rows (B-019). */
  const propertyWrites: Array<{ offset: number; what: string }> = [];
  /** Every write the scan saw, for the never list's check of a script only the scan judges: `ops` absent for a property write. */
  const writes: Array<{ offset: number; what: string; ops?: readonly NeverOp[] }> = [];

  /** A property write: each name the scan can spell for it, against the property rows. */
  function propertyWrite(offset: number, what: string, paren: number | undefined): void {
    writes.push({ offset, what });
    propertyName(offset, what, paren);
  }

  /** Each name the scan can spell for a property write's first argument, against the property rows. */
  function propertyName(offset: number, what: string, paren: number | undefined): void {
    if (paren === undefined) return;
    const { spellings, end } = spellExpression(skip(paren + 1), 0);
    if (m[skip(end)] !== "," && m[skip(end)] !== ")") return;
    for (const spelling of spellings) {
      const listed = spelling.every((part) => part !== null) ? neverPropertyHit(spelling.join("")) : undefined;
      if (listed) hit(offset, listed.row.rule, what, neverPropertyEffect(listed));
    }
  }

  // `set` as a member or a key may be GlideProperties.set however it is called or taken
  // (`o.set?.(…)`, `(o.set)(…)`, `var { set: s } = o`), and so may `o['set']` or a quoted key of
  // either property-write method: a property write for the check of a script only the scan judges,
  // as `setProperty` is anywhere (FIX-063).
  const keyBefore = (k: number): boolean => m[k] === "{" || m[k] === ",";
  for (const match of m.matchAll(WORD)) {
    const name = decodeEscapes(match[0]);
    if (!untypedPropertyMethods.has(name)) continue;
    const before = back(match.index - 1);
    const after = m[skip(match.index + match[0].length)];
    const member = m[before] === "." && m[before - 1] !== ".";
    if (member || (keyBefore(before) && (after === ":" || after === "," || after === "}" || after === "="))) writes.push({ offset: match.index, what: name });
  }
  for (const s of strings) {
    if (s.value !== "setProperty" && !untypedPropertyMethods.has(s.value)) continue;
    const before = back(s.start - 1);
    const after = m[skip(s.end)];
    if ((m[before] === "[" && after === "]") || (keyBefore(before) && after === ":")) writes.push({ offset: s.start, what: s.value });
  }

  /** The never list's rows for a record write the scan found (B-019). */
  function neverWrite(offset: number, what: string, ops: readonly NeverOp[], table: string): void {
    for (const op of ops) {
      for (const h of neverTableHits(table, op)) hit(offset, h.row.rule, what, neverTableEffect(ops, table, h.row.rule, h.matcher.fields !== undefined));
    }
    if (normalizeNeverName(table) === "sys_properties") propertyWrites.push({ offset, what });
  }

  // Which tables a written record is on (B-036): see the module comment.
  const brackets = new Map<number, number>();
  /** Each bracket's offset in source order, and the bracket that is open just past it; the one each opening bracket is directly in. */
  const marks: number[] = [];
  const openAt: Array<number | undefined> = [];
  const outer = new Map<number, number | undefined>();
  const openings: number[] = [];
  for (let k = 0; k < m.length; k++) {
    if ("([{".includes(m[k]!)) {
      outer.set(k, openings[openings.length - 1]);
      openings.push(k);
      marks.push(k);
      openAt.push(k);
    } else if (")]}".includes(m[k]!) && openings.length > 0) {
      const open = openings.pop()!;
      brackets.set(open, k);
      brackets.set(k, open);
      marks.push(k);
      openAt.push(openings[openings.length - 1]);
    }
  }
  /** Any name may be a member of the object of a `with`, so no record is tied. */
  const hasWith = /(?<![\w$.])with\s*\(/.test(m);
  const patterns = new Map<number, boolean>();
  /** Whether the bracket that closes at `close` is a pattern: what it names is written. */
  const isPattern = (close: number): boolean => {
    let answer = patterns.get(close);
    if (answer === undefined) patterns.set(close, (answer = closesPattern(close)));
    return answer;
  };
  const closesPattern = (close: number): boolean => {
    if (!/[\]}]/.test(m[close] ?? "")) return false;
    const rest = skip(close + 1);
    if (!(m[rest] === "=" && m[rest + 1] !== "=" && m[rest + 1] !== ">") && !/^(?:of|in)$/.test(wordAt(rest) ?? "")) return false;
    const before = back((brackets.get(close) ?? 0) - 1);
    // After `)` or `}`, `[a] = b` may be a member's write or a statement of its own (fail closed).
    return m[close] === "}" || m[before] === ")" || m[before] === "}" || !memberBracket(before);
  };
  /** A pattern takes members (`var { update } = gr`, `[gr] = list`): it writes variables the scan does not list. */
  const hasPattern = [...m.matchAll(/[\]}]/g)].some((match) => isPattern(match.index));

  const bindings = new Map<number, "all" | "ends" | undefined>();
  /**
   * Whether the parenthesis at `open` may hold names it binds or writes: the parameters of a
   * function, a method (under any name, `if` and a string too) or an arrow function, a catch or
   * `let` clause, or a name in parentheses that is assigned.
   */
  const bindsNames = (open: number): "all" | "ends" | undefined => {
    if (!bindings.has(open)) bindings.set(open, bindingKind(open));
    return bindings.get(open);
  };
  const bindingKind = (open: number): "all" | "ends" | undefined => {
    const close = brackets.get(open);
    let word = back(open - 1);
    const wordStart = (end: number): number => {
      let from = end + 1;
      while (from > 0 && isWordChar(m[from - 1]!)) from--;
      return from;
    };
    // A parenthesis never closed, as a syntax error leaves one: only a member's call surely holds no parameters.
    if (close === undefined) return m[back(wordStart(word) - 1)] === "." ? undefined : "all";
    for (let steps = 0; steps < 2; steps++) {
      const from = wordStart(word);
      const text = m.slice(from, word + 1);
      if (text === "function" || (steps === 0 && (text === "catch" || text === "let"))) return "all";
      word = back(from - 1);
      if (m[word] === "*") word = back(word - 1);
    }
    const after = skip(close + 1);
    return m[after] === "{" || (m[after] === "=" && m[after + 1] !== "=") ? "ends" : undefined;
  };
  /** The open brackets around offset `k`, innermost first; one more than MAX_BRACKETS at most. */
  const around = (k: number): number[] => {
    let low = 0;
    let high = marks.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (marks[middle]! < k) low = middle + 1;
      else high = middle;
    }
    const out: number[] = [];
    for (let at = low > 0 ? openAt[low - 1] : undefined; at !== undefined && out.length <= MAX_BRACKETS; at = outer.get(at)) out.push(at);
    return out;
  };
  /** Whether what stands between `start` and `end` is in a pattern or among the names a parenthesis binds. */
  const isBound = (start: number, end: number): boolean => {
    const enclosing = around(start);
    if (enclosing.length > MAX_BRACKETS) return true;
    const next = m[skip(end)];
    for (const open of enclosing) {
      if (m[open] !== "(") {
        if (isPattern(brackets.get(open) ?? -1)) return true;
        // `if (seen[t]) {`: the key of a member is only read.
        if (m[open] === "[" && memberBracket(back(open - 1))) return false;
        continue;
      }
      const binds = bindsNames(open);
      return binds === "all" || (binds === "ends" && (next === undefined || ",)=]}".includes(next)));
    }
    return false;
  };

  /** Whether the script writes a member of what may be the global object under a name the scan cannot read (`this[k] = v`): any variable may be it. */
  let unnamedWrite = false;
  /** `this` or `global` used otherwise than for a member of it: any value may then be the global object. */
  const passesGlobal =
    /(?<![\w$.])(?:this|global|globalThis)(?:\s*\??\.\s*global(?:This)?)*(?![\w$])(?!\s*(?:\??\.|\[))/.test(m) ||
    strings.some((s) => /^global(?:This)?$/.test(s.value) && m[back(s.start - 1)] === "[");
  /** Member names the script writes. */
  const rewrittenMembers = new Set<string>();
  /** Names some occurrence of which may bind or write them otherwise than by the assignments `assignedAt` lists. */
  let boundNames: Set<string> | undefined;
  function findBoundNames(): Set<string> {
    const out = new Set<string>();
    const isWrite = (end: number): boolean => {
      WRITES_NAME.lastIndex = end;
      PLAIN_ASSIGN.lastIndex = end;
      return WRITES_NAME.test(m) || PLAIN_ASSIGN.test(m) || (m[skip(end)] === "=" && m[skip(end) + 1] === ">");
    };
    const isUpdated = (start: number): boolean => {
      const before = back(start - 1);
      return (
        ((m[before] === "+" || m[before] === "-") && m[before - 1] === m[before]) ||
        (isWordChar(m[before] ?? " ") && /(?<![\w$.])(?:delete|function|class|import|as)$/.test(m.slice(Math.max(0, before - 9), before + 1))) ||
        // `function* gr()`.
        (m[before] === "*" && /(?<![\w$.])function\s*$/.test(m.slice(Math.max(0, before - 24), before)))
      );
    };
    for (const match of m.matchAll(WORD)) {
      const name = match[0];
      if (/^\d/.test(name) || rewrittenMembers.has(name)) continue;
      let start = match.index;
      let end = start + name.length;
      const before = back(start - 1);
      if (m[before] === "." && m[before - 1] !== ".") {
        // A member of that name, of the global object perhaps: `this.gr = …`, `[global.gr] = …`.
        const from = chainStart(m[before - 1] === "?" ? before - 1 : before);
        if (from === undefined ? isWrite(end) : isWrite(end) || isUpdated(from) || isBound(from, end) || isGroupWritten(from, end)) {
          out.add(name);
          rewrittenMembers.add(name);
        }
        continue;
      }
      let isGrouped = false;
      while (m[back(start - 1)] === "(" && m[skip(end)] === ")") {
        start = back(start - 1);
        end = skip(end) + 1;
        isGrouped = true;
      }
      WRITES_NAME.lastIndex = end;
      const isOtherWrite = isGrouped ? isWrite(end) : WRITES_NAME.test(m) || (m[skip(end)] === "=" && m[skip(end) + 1] === ">");
      if (isOtherWrite || isUpdated(start) || isBound(match.index, match.index + name.length)) out.add(name);
    }
    // `global['gr'] = …`, and a member under a name the scan cannot read.
    for (let close = m.indexOf("]"); close !== -1; close = m.indexOf("]", close + 1)) {
      const open = brackets.get(close);
      if (open === undefined || !memberBracket(back(open - 1))) continue;
      const from = chainStart(open);
      const written = isWrite(close + 1) || (from !== undefined && (isUpdated(from) || isBound(from, close + 1) || isGroupWritten(from, close + 1)));
      if (!written) continue;
      const key = stringAt.get(skip(open + 1));
      if (key && skip(key.end) === close) {
        out.add(key.value);
        rewrittenMembers.add(key.value);
      } else if (!NUMBER_KEY.test(m.slice(open + 1, close).trim())) {
        const root = from === undefined ? undefined : wordAt(from);
        // `this.global[k]` too: that member is the global object.
        const isGlobal = /(?:^|\.)\s*(?:this|global|globalThis)\s*$/.test(m.slice(Math.max(from ?? 0, open - 32), open));
        unnamedWrite ||= passesGlobal || isGlobal || root === undefined || /^(?:this|global|globalThis)$/.test(root);
      }
    }
    return out;
  }
  /** `(this.gr) = …`: what is in the parentheses is written. */
  function isGroupWritten(start: number, end: number): boolean {
    let from = start;
    let to = end;
    while (m[back(from - 1)] === "(" && m[skip(to)] === ")") {
      from = back(from - 1);
      to = skip(to) + 1;
    }
    if (from === start) return false;
    WRITES_NAME.lastIndex = to;
    PLAIN_ASSIGN.lastIndex = to;
    return WRITES_NAME.test(m) || PLAIN_ASSIGN.test(m);
  }
  /** An identifier with an escape may be any name, and text the masker may misread may hold any write: no name is plain. */
  const isOpaque = m.includes("\\") || /(?<![\w$.])import(?![\w$])/.test(m) || MISREAD.test(m);
  /**
   * Whether a name is only ever written by the assignments the scan lists (B-036): no occurrence
   * of it is a parameter, a loop or catch variable, in a pattern, a function or class of the
   * script, written in another way, or a member of that name written, which may be the global
   * object's. Fails closed: `if (gr) {` reads as a method named `if`.
   */
  function isPlain(name: string): boolean {
    if (isOpaque || hasPattern) return false;
    boundNames ??= findBoundNames();
    return !boundNames.has(name) && !writtenOtherwise.has(name) && !unnamedWrite;
  }
  /** Whether a platform global may be another value: the script writes or binds its name. */
  const isReplaced = (name: string): boolean => assignedAt.has(name) || !isPlain(name);

  interface Creation {
    tables: string[];
    /** A GlideQuery: its other methods give the query back. */
    query: boolean;
    /** Just past the call's `)`. */
    end: number;
  }

  const tablesAt = new Map<number, string[] | undefined>();
  /** Every name the first argument of the call at `paren` may spell; undefined when the scan cannot spell one. */
  function spelledTables(paren: number): string[] | undefined {
    if (hasWith) return undefined;
    if (tablesAt.has(paren)) return tablesAt.get(paren);
    tying = true;
    const { spellings, end } = spellExpression(skip(paren + 1), 0);
    tying = false;
    const isWhole = m[skip(end)] === "," || m[skip(end)] === ")";
    const tables = isWhole && spellings.every((sp) => sp.length > 0 && !sp.includes(null)) ? spellings.map((sp) => sp.join("")) : undefined;
    tablesAt.set(paren, tables);
    return tables;
  }

  /** The record created at offset `k`, when the scan can spell every name its table may have. */
  function creationAt(k: number): Creation | undefined {
    const isNew = wordAt(k) === "new";
    const chain = chainAt(isNew ? k + "new".length : k);
    if (!chain || m[chain.end] !== "(") return undefined;
    const name = stripGlobal(chain.name);
    if (!(isNew ? WRITABLE_CLASSES : WRITABLE_CALLS).has(name)) return undefined;
    // `GlideRecord = …`, `global.GlideRecord = …` and `A4S.table = …` give another function.
    const [root, ...members] = chain.name.split(".");
    if (isReplaced(root!) || isReplaced(name.split(".")[0]!) || members.some((member) => rewrittenMembers.has(member))) return undefined;
    const tables = spelledTables(chain.end);
    const close = brackets.get(chain.end);
    return tables && close !== undefined ? { tables, query: name.startsWith("GlideQuery"), end: close + 1 } : undefined;
  }

  /** The offset past the calls chained from `end` (`.where(…).limit(1)`). */
  function chainEnd(end: number): number {
    for (let at = end; ;) {
      const dot = skip(at);
      const word = m[dot] === "." ? wordAt(skip(dot + 1)) : undefined;
      if (word === undefined) return at;
      const close = brackets.get(skip(skip(dot + 1) + word.length));
      if (close === undefined || close < dot) return at;
      at = close + 1;
    }
  }

  const variableRecords = new Map<string, { tables: string[]; query: boolean } | undefined>();
  /** The tables of the records a variable holds, when its every assignment creates one. */
  function variableRecord(name: string): { tables: string[]; query: boolean } | undefined {
    if (variableRecords.has(name)) return variableRecords.get(name);
    const sites = isPlain(name) ? (assignedAt.get(name) ?? []) : [];
    // Past the bound the variable is not tied, so the scan stays linear.
    const created = sites.length > MAX_SPELLINGS ? [] : sites.map(creationAt);
    const whole = created.every((c) => c !== undefined && isValueEnd(c.query ? chainEnd(c.end) : c.end));
    const known = whole && created.length > 0 ? (created as Creation[]) : undefined;
    const record = known && { tables: [...new Set(known.flatMap((c) => c.tables))], query: known.every((c) => c.query) };
    variableRecords.set(name, record);
    return record;
  }

  /** Back over the calls and members chained before the `.` or `[` at `dot`: the offset of the name, or the `new`, they start at. */
  function chainStart(dot: number): number | undefined {
    let k = back(dot - 1);
    for (let steps = 0; steps <= MAX_CHAIN * 2; steps++) {
      if (m[k] === ")") k = back((brackets.get(k) ?? 0) - 1);
      let from = k + 1;
      while (from > 0 && isWordChar(m[from - 1]!)) from--;
      if (from > k) return undefined;
      const before = back(from - 1);
      if (m[before] === "." && m[before - 1] !== ".") {
        k = back(before - (m[before - 1] === "?" ? 2 : 1));
        continue;
      }
      const newAt = before - 2;
      return newAt >= 0 && wordAt(newAt) === "new" && !isWordChar(m[newAt - 1] ?? " ") ? newAt : from;
    }
    return undefined;
  }

  /** `x.update?.(…)`: a call `callAfter` does not read. */
  const isOptionalCall = (end: number): boolean => m[skip(end)] === "?" && m[skip(end) + 1] === "." && m[skip(skip(end) + 2)] === "(";
  let calledNames: ReadonlySet<string> | undefined;
  /**
   * Whether `insert` or `update`, ordinary words too, is read at `dot` as a record's method (`end`
   * is just past the member): from a record the script creates, or called or stored in a variable
   * the script calls (`(x.update)()`, `u = x.update; u()`).
   */
  function isCommonWriteTaken(dot: number, end: number): boolean {
    const start = chainStart(dot);
    if (start === undefined) return true;
    if (isCreatedRecord(start)) return !isDiscarded(start, end);
    return isCalledLater(start, end);
  }
  /** Whether the name or the creation at `start` may be a record the script creates: a record class, or one the scan does not know. */
  function isCreatedRecord(start: number): boolean {
    const chain = chainAt(wordAt(start) === "new" ? start + "new".length : start);
    // A computed or parenthesized class.
    if (!chain) return true;
    if (wordAt(start) === "new") return mayCreateRecord(chain.name);
    if (WRITABLE_CALLS.has(stripGlobal(chain.name)) && m[chain.end] === "(") return true;
    return holdsCreated(decodeEscapes(wordAt(start) ?? ""));
  }
  const createdIn = new Map<string, boolean>();
  /** Whether some assignment of a variable creates a record (see `isCreatedRecord`). */
  function holdsCreated(name: string): boolean {
    let holds = createdIn.get(name);
    if (holds === undefined) {
      holds =
        [...(variables.get(name)?.values() ?? [])].some((r) => r.name !== undefined && mayCreateRecord(r.name)) ||
        (assignedAt.get(name) ?? []).some((at) => WRITABLE_CALLS.has(stripGlobal(chainAt(at)?.name ?? "")));
      createdIn.set(name, holds);
    }
    return holds;
  }
  /** Whether the member from `start` to `end` is a statement of its own, whose value goes nowhere. */
  function isDiscarded(start: number, end: number): boolean {
    const before = back(start - 1);
    const after = skip(end);
    return (before < 0 || ";{}".includes(m[before]!)) && (after >= m.length || ";}".includes(m[after]!));
  }
  /** Whether the value from `start` to `end` is called in parentheses, or written to a variable the script calls. */
  function isCalledLater(start: number, end: number): boolean {
    if (isThisCall(end)) return true;
    calledNames ??= new Set([...m.matchAll(CALLED_NAME)].map((match) => match[1]!));
    let k = back(start - 1);
    for (const first = k; k >= 0; k = back(k - 1)) {
      if (first - k > MAX_VALUE_SCAN) return true;
      const c = m[k]!;
      if (")]}".includes(c)) {
        const open = brackets.get(k);
        // A `}` may end the statement before this one.
        if (open === undefined || c === "}") return false;
        k = open;
      } else if (c === "(") {
        const close = brackets.get(k);
        if (close === undefined) return true;
        // `(x.update)()`; not the call of a function the value is given to, nor what follows it.
        if (close >= end && !isCallParen(k) && (callAfter(close + 1) || isOptionalCall(close + 1) || isThisCall(close + 1))) return true;
      } else if (c === "=" && m[k - 1] !== "=" && m[k + 1] !== "=" && !"!<>".includes(m[k - 1] ?? " ")) {
        if (m[k + 1] === ">") return false;
        let to = back(k - 1);
        while (to >= 0 && "|&?".includes(m[to]!)) to = back(to - 1);
        let from = to + 1;
        while (from > 0 && isWordChar(m[from - 1]!)) from--;
        const name = m.slice(from, to + 1);
        // `(u) = …`: which variable is not read.
        if (name === "" ? m[to] === ")" : m[back(from - 1)] !== "." && calledNames.has(name)) return true;
        k = from;
      } else if (c === ";" || c === "{" || c === "[") return false;
    }
    return false;
  }
  /** Whether the `(` at `open` is a call's, or a statement's (`if (`), and no expression in parentheses. */
  function isCallParen(open: number): boolean {
    const before = back(open - 1);
    if (before < 0) return false;
    if (")]".includes(m[before]!)) return true;
    if (!isWordChar(m[before]!)) return false;
    let from = before;
    while (from > 0 && isWordChar(m[from - 1]!)) from--;
    return !REGEX_KEYWORDS.has(m.slice(from, before + 1));
  }
  /** Whether `.call`, `.apply` or `.bind` follows offset `end`, after `?.` or by a literal name too. */
  function isThisCall(end: number): boolean {
    let k = skip(end);
    if (m[k] === "?" && m[k + 1] === ".") k = skip(k + 2);
    else if (m[k] === ".") k = skip(k + 1);
    else if (m[k] !== "[") return false;
    const name = m[k] === "[" ? stringAt.get(skip(k + 1))?.value : decodeEscapes(wordAt(k) ?? "");
    return name === "call" || name === "apply" || name === "bind";
  }

  /** The tables of the record whose member the `.` or `[` at `dot` reads; undefined when the scan cannot tie it. */
  function receiverTables(dot: number): string[] | undefined {
    const start = hasWith ? undefined : chainStart(dot);
    if (start === undefined) return undefined;
    const created = creationAt(start);
    if (created) return created.query || skip(created.end) === dot ? created.tables : undefined;
    const name = wordAt(start);
    const held = name === undefined ? undefined : variableRecord(decodeEscapes(name));
    return held && (held.query || skip(start + name!.length) === dot) ? held.tables : undefined;
  }

  /** The tables of the record a wrapper helper gets (`A4S.mustUpdate(gr)`). */
  function argumentTables(paren: number | undefined): string[] | undefined {
    if (paren === undefined || hasWith || isReplaced("A4S")) return undefined;
    const at = skip(paren + 1);
    const isWhole = (end: number): boolean => m[skip(end)] === "," || m[skip(end)] === ")";
    const created = creationAt(at);
    if (created) return isWhole(created.end) ? created.tables : undefined;
    const name = wordAt(at);
    return name !== undefined && isWhole(at + name.length) ? variableRecord(decodeEscapes(name))?.tables : undefined;
  }

  /** A record write on `tables`: the rules of each, or WRITE-UNRESOLVED-TABLE when the scan cannot tie the record. */
  function tableWrite(offset: number, what: string, ops: readonly NeverOp[], tables: readonly string[] | undefined): void {
    if (!tables) {
      hit(offset, UNRESOLVED_TABLE_RULE, what, unresolvedTableEffect(ops));
      return;
    }
    // The never list's rows come from the text's names (below), whatever the write is tied to.
    for (const table of tables) {
      for (const t of tableEffects(normalizeNeverName(table))) for (const rule of t.rules) hit(offset, rule, `${what} on ${table}`, t.effect);
    }
  }

  /** A call of `method` at `offset`, read from its receiver by the `.` or `[` at `dot`; `paren` is its `(` when the arguments can be read. */
  function methodCall(offset: number, method: string, receiver: string | undefined, paren: number | undefined, dot: number): void {
    for (const r of receiversOf(receiver)) {
      let entries = r.name ? lookupMethod(r.name, method) : [];
      const untyped = entries.length === 0 && !(r.name && knownClass(r.name));
      if (untyped) entries = lookupBareMethod(method, namesClass);
      // `set(<a listed property>, …)` on a receiver the scan cannot type may be GlideProperties.set,
      // in any script; its other calls stay what the catalogue says (FIX-063).
      if (untyped && untypedPropertyMethods.has(method)) propertyName(offset, `${method}() (which may be GlideProperties.set)`, paren);
      for (const entry of entries) {
        if (!holds(entry.when, paren)) continue;
        if (entry.rule) hit(offset, entry.rule, `${method}()`, entry.effect);
        if (entry.rule === "WRITE-PROPERTY") propertyWrite(offset, `${method}()`, paren);
        if (entry.dml) {
          writes.push({ offset, what: `${method}()`, ops: neverMethodOps(entry.method) });
          // Through `.call` or `.apply` the record is the one given there.
          const through = paren === undefined && m[skip(offset + method.length)] === ".";
          const tables = through ? undefined : entry.class !== "A4S" ? receiverTables(dot) : receiver === "A4S" ? argumentTables(paren) : undefined;
          tableWrite(offset, `${method}()`, neverMethodOps(entry.method), tables);
        }
        if (!entry.dml || r.table === null) continue;
        for (const t of tableEffects(r.table)) for (const rule of t.rules) hit(offset, rule, `${method}() on ${r.table}`, t.effect);
        neverWrite(offset, `${method}() on ${r.table}`, neverMethodOps(entry.method), r.table);
      }
    }
  }

  /** Whether the name is a key of an object literal (`{ insert: 0 }`), not one a pattern takes. */
  function isLiteralKey(start: number, end: number): boolean {
    const colon = skip(end);
    return !hasWith && m[colon] === ":" && keyBefore(back(start - 1)) && !isPatternAround(start);
  }
  /** Whether the name at `start` is directly in braces of a parameter list (`function f({ update: u }) {`). */
  function isParameterKey(start: number): boolean {
    const [open] = around(start);
    return open !== undefined && m[open] === "{" && keyBefore(back(start - 1)) && isPatternAround(start);
  }
  /** Whether any braces or brackets around offset `k` are a pattern or stand in a list of parameters. */
  function isPatternAround(k: number): boolean {
    const enclosing = around(k);
    if (enclosing.length > MAX_BRACKETS) return true;
    for (const open of enclosing) {
      if (m[open] === "(") return bindsNames(open) !== undefined;
      if (isPattern(brackets.get(open) ?? -1)) return true;
    }
    return false;
  }

  /** The `(` of a call through `x.m(…)`, `x.m.call(…)` or `x.m.apply(…)`; undefined for no call. A tag (`x.m``…```) is a call too. */
  function callAfter(end: number): { paren?: number } | undefined {
    const k = skip(end);
    if (m[k] === "(") return { paren: k };
    if (m[k] === "`") return {};
    if (m[k] !== ".") return undefined;
    const w = skip(k + 1);
    const word = wordAt(w);
    return (word === "call" || word === "apply") && m[skip(w + word.length)] === "(" ? {} : undefined;
  }

  // The wrapper's internals, named anywhere outside comments and literals, and the Rhino members
  // that reach them (`.__parent__`, `.__proto__`, a read of `.caller`) (B-227): a certain block.
  const internals: PolicyFinding[] = [];
  const internalLines = new Set<number>();
  const internal = (offset: number, finding: (position: { line: number; column: number }, snippet: string) => PolicyFinding): void => {
    const { line, column } = source.positionAt(offset);
    if (internalLines.has(line)) return;
    internalLines.add(line);
    internals.push(finding({ line, column }, source.snippet(line, column)));
  };
  const assigned = (end: number): boolean => m[skip(end)] === "=" && m[skip(end) + 1] !== "=";

  /** A receiver as printPathMember reads it: `this` for the global object, `this.JSON` as `JSON`. */
  const ownerName = (receiver: string | undefined): string | undefined =>
    receiver === "this" || receiver === "globalThis" || receiver === "global" ? "this" : receiver?.replace(/^(?:this|globalThis|global)\./, "");

  /** The dotted name that starts at offset `k` (`Object.prototype` in `(Object.prototype, …`) and the offset after it. */
  function chainAt(k: number): { name: string; end: number } | undefined {
    const names: string[] = [];
    let at = skip(k);
    for (;;) {
      const word = wordAt(at);
      if (word === undefined || /^\d/.test(word)) return undefined;
      names.push(decodeEscapes(word));
      const next = skip(at + word.length);
      if (m[next] !== "." || m[next + 1] === ".") return { name: names.join("."), end: next };
      at = skip(next + 1);
    }
  }

  /** The offset of the bracket that closes the one at `open` (the end of the text when none does). */
  function closing(open: number): number {
    let depth = 0;
    for (let k = open; k < m.length; k++) {
      if ("([{".includes(m[k]!)) depth++;
      else if (")]}".includes(m[k]!) && --depth === 0) return k;
    }
    return m.length;
  }

  /**
   * A change of the wrapper's print path (B-227), named by the word at `start`: `JSON = …`,
   * `JSON.stringify = …`, `Object.prototype.toJSON = …`, `gs.print = …`, `x.__defineGetter__('toJSON', …)`,
   * `Object.defineProperty(JSON, 'stringify', …)`, `Object.defineProperties` or `Object.assign` that
   * names one (any word or literal of the call, fail closed).
   */
  function printPathWrite(start: number, end: number, name: string, isMember: boolean, before: number): void {
    const found = (what: string | undefined, through?: string): void => {
      if (what) internal(start, (at, snippet) => printPathFinding(what, at, snippet, through));
    };
    if (!isMember) {
      if (name === "JSON" && assigned(end)) found("JSON");
      return;
    }
    const owner = ownerName(receiverBefore(m[before - 1] === "?" ? before - 1 : before));
    if (owner === undefined) return;
    if (assigned(end)) return found(printPathMember(owner, name));
    const paren = skip(end);
    if (m[paren] !== "(") return;
    if (name === "__defineGetter__" || name === "__defineSetter__") {
      const literal = stringAt.get(skip(paren + 1));
      return found(literal && printPathMember(owner, literal.value), name);
    }
    const fn = `${owner}.${name}`;
    const target = chainAt(paren + 1);
    const targetOwner = ownerName(target?.name);
    if (!target || targetOwner === undefined) return;
    if (fn === "Object.defineProperty" || fn === "Reflect.defineProperty") {
      const comma = skip(target.end);
      const literal = m[comma] === "," ? stringAt.get(skip(comma + 1)) : undefined;
      return found(literal && printPathMember(targetOwner, literal.value), fn);
    }
    if (fn !== "Object.defineProperties" && fn !== "Object.assign") return;
    const close = closing(paren);
    const names = [
      ...[...m.slice(target.end, close).matchAll(WORD)].map((w) => decodeEscapes(w[0])),
      ...strings.filter((lit) => lit.start > target.end && lit.start < close).map((lit) => lit.value),
    ];
    found(
      names.map((n) => printPathMember(targetOwner, n)).find((w) => w !== undefined),
      fn,
    );
  }
  for (const match of m.matchAll(WORD)) {
    const start = match.index;
    const raw = match[0];
    if (/^\d/.test(raw)) continue;
    const name = decodeEscapes(raw);
    const before = back(start - 1);
    const isMember = m[before] === "." && m[before - 1] !== ".";
    if (!isMember && !options.raw && WRAPPER_INTERNALS.includes(name)) internal(start, (at, snippet) => wrapperInternalFinding(name, at, snippet));
    if (!options.raw && SCOPE_MEMBERS.has(name) && (name !== "caller" || (isMember && !assigned(start + raw.length)))) {
      internal(start, (at, snippet) => scopeMemberFinding(name, at, snippet));
    }
    if (!options.raw) printPathWrite(start, start + raw.length, name, isMember, before);
    // A record-write method named anywhere, called or not (`var f = gr.deleteMultiple`, inside `with`).
    if (NEVER_DML_METHODS.has(name)) {
      const call = callAfter(start + raw.length);
      writes.push({ offset: start, what: call ? `${name}()` : name, ops: neverMethodOps(name) });
      // Taken as a value (`var f = gr.deleteRecord`, `var { deleteRecord: f } = gr`) or called by its
      // bare name, which inside `with` is the record's: not tied to a table.
      const isCommon = COMMON_WRITE_NAMES.has(name);
      const taken = isMember
        ? !call &&
          !assigned(start + raw.length) &&
          (!isCommon || isOptionalCall(start + raw.length) || isCommonWriteTaken(m[before - 1] === "?" ? before - 1 : before, start + raw.length))
        : (hasWith || hasPattern || !isCommon || isParameterKey(start)) && !isLiteralKey(start, start + raw.length);
      if (taken) tableWrite(start, `${name}, taken as a value`, neverMethodOps(name), undefined);
    }
    if (isMember) {
      const call = callAfter(start + raw.length);
      if (!call) {
        if (name === "setProperty") writes.push({ offset: start, what: name });
        continue;
      }
      const dot = m[before - 1] === "?" ? before - 1 : before;
      const receiver = receiverBefore(dot);
      methodCall(start, name, receiver, call.paren, dot);
      // `GlideProperties.set(name, …)`: a property write, matched here whatever the catalogue holds.
      if (name === "set" && stripGlobal(receiver ?? "") === "GlideProperties") propertyWrite(start, "GlideProperties.set()", call.paren);
      // `f.call(gr)`: a function run with another `this` may call any of its methods.
      if (name === "call" || name === "apply" || name === "bind") writes.push({ offset: start, what: `${name}()`, ops: NEVER_OPS });
      continue;
    }
    if (name === "setProperty") {
      const call = callAfter(start + raw.length);
      if (call) propertyWrite(start, `${name}()`, call.paren);
      else writes.push({ offset: start, what: name });
    }
    // A global reference: every prefix of the member chain it starts (`Packages`, `sn_ws.RESTMessageV2`).
    const names = [name];
    const ends = [start + raw.length];
    let k = skip(start + raw.length);
    while (names.length < MAX_CHAIN && m[k] === "." && m[k + 1] !== ".") {
      const w = skip(k + 1);
      const word = wordAt(w);
      if (word === undefined || /^\d/.test(word)) break;
      names.push(decodeEscapes(word));
      ends.push(w + word.length);
      k = skip(w + word.length);
    }
    for (let len = 1; len <= names.length; len++) {
      const full = stripGlobal(names.slice(0, len).join("."));
      for (const entry of CATALOGUE.globals) {
        if (entry.name !== full) continue;
        if (entry.rule) hit(start, entry.rule, full, entry.effect);
        // `new GlideMultipleDelete('sys_audit')`: the never list's rows for its table (B-019).
        if (entry.tableArg !== undefined) writes.push({ offset: start, what: full, ops: neverGlobalOps(full) });
        const paren = entry.tableArg === 0 ? skip(ends[len - 1]!) : -1;
        const table = paren >= 0 && m[paren] === "(" ? literalsAt(skip(paren + 1)) : undefined;
        if (table !== undefined) neverWrite(start, `${full} on ${table}`, neverGlobalOps(full), table);
        if (entry.tableArg !== undefined)
          tableWrite(
            start,
            full,
            neverGlobalOps(full),
            paren >= 0 && m[paren] === "(" && !isReplaced(name) && !isReplaced(full) ? spelledTables(paren) : undefined,
          );
      }
    }
  }

  // Computed calls with a literal name: `gr['deleteRecord']()`; a scope member by a literal name.
  const literalKeys = new Set<number>();
  for (const s of strings) {
    const open = back(s.start - 1);
    const close = skip(s.end);
    if (m[open] !== "[" || m[close] !== "]") continue;
    literalKeys.add(close);
    if (!/^[\w$]+$/.test(s.value)) continue;
    if (!options.raw && SCOPE_MEMBERS.has(s.value)) internal(s.start, (at, snippet) => scopeMemberFinding(s.value, at, snippet));
    const owner = options.raw || !assigned(close + 1) ? undefined : ownerName(receiverBefore(open));
    const what = owner === undefined ? undefined : printPathMember(owner, s.value);
    if (what) internal(s.start, (at, snippet) => printPathFinding(what, at, snippet));
    const call = callAfter(close + 1);
    // `new global['GlideMultipleDelete'](t)`.
    for (const entry of CATALOGUE.globals) {
      if (entry.name === s.value && entry.tableArg !== undefined) tableWrite(s.start, s.value, neverGlobalOps(s.value), undefined);
    }
    if (NEVER_DML_METHODS.has(s.value)) {
      writes.push({ offset: s.start, what: s.value, ops: neverMethodOps(s.value) });
      const through = call && call.paren === undefined && m[skip(close + 1)] === ".";
      const isTaken = !call && !assigned(close + 1) && memberBracket(back(open - 1));
      if (through || (isTaken && (!COMMON_WRITE_NAMES.has(s.value) || isOptionalCall(close + 1) || isCommonWriteTaken(open, close + 1)))) {
        tableWrite(s.start, `${s.value}, taken as a value`, neverMethodOps(s.value), undefined);
      }
    }
    if (call) methodCall(s.start, s.value, receiverBefore(open), call.paren, open);
  }
  // A call whose method the scan cannot name (`gr[m]()`, `gr['delete' + 'Multiple']()`): any write, every op.
  for (let close = m.indexOf("]"); close !== -1; close = m.indexOf("]", close + 1)) {
    if (literalKeys.has(close) || !callAfter(close + 1)) continue;
    writes.push({ offset: close, what: "a computed call", ops: NEVER_OPS });
    // On a value created as a record whose table the scan cannot spell, it may be a write (B-036).
    const open = brackets.get(close) ?? 0;
    const isRecord = receiversOf(receiverBefore(open)).some((r) => r.name !== undefined && WRITABLE_CLASSES.has(r.name));
    if (isRecord && !receiverTables(open)) tableWrite(close, "A computed call", NEVER_OPS, undefined);
  }
  if (!options.raw) computedNames();

  /**
   * A member read by a computed name other than one string literal (FIX-041): `x[k]`, `x?.[k]`, and
   * a computed key `{ [k]: v }`, which may destructure. A name the scan spells (literals joined by
   * `+`, a variable it spells) blocks as a scope member does by name; any other name blocks
   * whatever the receiver, since the scan cannot tell a function, `arguments` or `this` from an
   * array or a record. A number literal is no name, and a member only assigned is not read.
   */
  function computedNames(): void {
    const closeOf = new Map<number, number>();
    const open: number[] = [];
    for (let k = 0; k < m.length; k++) {
      if (m[k] === "[") open.push(k);
      else if (m[k] === "]" && open.length > 0) closeOf.set(open.pop()!, k);
    }
    for (const [at, close] of closeOf) {
      const key = skip(at + 1);
      const literal = stringAt.get(key);
      if (key >= close || (literal && skip(literal.end) === close) || NUMBER_KEY.test(m.slice(key, close).trim())) continue;
      const before = back(at - 1);
      const member = memberBracket(before);
      if (!member && !((m[before] === "{" || m[before] === ",") && m[skip(close + 1)] === ":")) continue;
      const read = !member || !assigned(close + 1);
      const spelled = spellExpression(key, 0);
      const names =
        skip(spelled.end) === close && spelled.spellings.every((sp) => sp.every((part) => part !== null))
          ? spelled.spellings.map((sp) => sp.join(""))
          : undefined;
      if (names === undefined) {
        if (read) internal(key, (where, snippet) => computedMemberFinding(where, snippet, "scanned"));
        continue;
      }
      const name = names.find((n) => SCOPE_MEMBERS.has(n) && (n !== "caller" || read));
      if (name !== undefined) internal(key, (where, snippet) => scopeMemberFinding(name, where, snippet));
    }
  }

  /**
   * Whether the `[` after offset `before` opens a member access: after a name, `)`, `]`, `}` (a
   * function, object or class literal; a block's end is taken as one too, fail closed), a literal
   * or `?.`, not after a keyword.
   */
  function memberBracket(before: number): boolean {
    const c = m[before];
    if (c === undefined) return false;
    if (c === ")" || c === "]" || c === "}" || c === "'" || c === '"' || c === "`") return true;
    if (c === ".") return m[before - 1] === "?";
    if (!isWordChar(c)) return false;
    let start = before;
    while (start > 0 && isWordChar(m[start - 1]!)) start--;
    return !ARRAY_AFTER.has(m.slice(start, before + 1));
  }

  // A sys_properties write in a script whose strings name a listed property (B-287's check, B-019).
  if (propertyWrites.length > 0) {
    const named = new Map<string, ReturnType<typeof neverPropertyMentions>[number]>();
    for (const s of strings) for (const h of neverPropertyMentions(s.value)) if (!named.has(h.matcher.id)) named.set(h.matcher.id, h);
    for (const write of propertyWrites) for (const h of named.values()) hit(write.offset, h.row.rule, write.what, neverMentionEffect(h));
  }

  // Only this scan judges the script, so it fails closed (B-019): a write anywhere in a script whose
  // code or strings (not its comments), or a `--file` it is given (FIX-064), name a listed table or
  // property counts as a write of it, for the ops of the write; so does a table argument that may
  // spell a listed name in parts, some of them known (`p + 'audit'` with `p` not known), also through
  // a variable that grows (FIX-065). A property row counts for every write: a record write the scan
  // cannot type may be one of `sys_properties`.
  if (writes.length > 0) {
    const tableArgs = tableArguments();
    // Only a spelling whose parts are table-name characters may be a table's name.
    const spelledTables = tableArgs
      .flatMap((at) => spellExpression(at, 0).spellings)
      .filter((sp) => sp.every((part) => part !== null && TABLE_NAME_PART.test(part)));
    const named = neverNamesIn([
      m,
      ...strings.map((s) => s.value),
      ...templates.flatMap((t) => t.quasis),
      ...joinedStrings(),
      ...spelledTables.map((sp) => sp.join("")),
    ]);
    const sources = new Map<NeverMatcher, NameSource>();
    for (const h of neverSpelledTableHits(spelledNameTest(scannedNames(masked, tableArgs)))) {
      if (named.tables.some((known) => known.matcher === h.matcher)) continue;
      named.tables.push(h);
      sources.set(h.matcher, "argument");
    }
    const inFiles = neverNamesIn(Object.values(options.files ?? {}));
    for (const h of inFiles.tables) {
      if (named.tables.some((known) => known.matcher === h.matcher)) continue;
      named.tables.push(h);
      sources.set(h.matcher, "file");
    }
    for (const h of inFiles.properties) {
      if (named.properties.some((known) => known.matcher === h.matcher)) continue;
      named.properties.push(h);
      sources.set(h.matcher, "file");
    }
    // One finding per rule and line.
    const lines = new Set([...hits.values()].map((h) => `${source.positionAt(h.offset).line}|${h.rule}`));
    const coarse = (offset: number, rule: string, what: string, effect: string): void => {
      const key = `${source.positionAt(offset).line}|${rule}`;
      if (lines.has(key)) return;
      lines.add(key);
      hit(offset, rule, what, effect);
    };
    for (const write of writes) {
      for (const h of named.tables) {
        if (write.ops?.some((op) => h.matcher.ops.includes(op))) coarse(write.offset, h.row.rule, write.what, neverNamedEffect(h, sources.get(h.matcher)));
      }
      for (const h of named.properties) coarse(write.offset, h.row.rule, write.what, neverNamedEffect(h, sources.get(h.matcher)));
    }
  }

  /** String literals joined by `+` (`'sys' + 'log'`), as one literal from the first one's start to the last one's end. */
  function joinedLiterals(): StringLiteral[] {
    const out: StringLiteral[] = [];
    for (let i = 0; i < strings.length; i++) {
      const first = strings[i]!;
      let value = first.value;
      let joined = false;
      while (i + 1 < strings.length && m[skip(strings[i]!.end)] === "+" && skip(skip(strings[i]!.end) + 1) === strings[i + 1]!.start) {
        i++;
        value += strings[i]!.value;
        joined = true;
      }
      if (joined) out.push({ start: first.start, end: strings[i]!.end, value });
    }
    return out;
  }

  /** The values of string literals joined by `+` (`'sys_' + 'audit'`), wherever they stand. */
  function joinedStrings(): string[] {
    const out: string[] = [];
    for (let i = 0; i < strings.length; i++) {
      let value = strings[i]!.value;
      let joined = false;
      while (i + 1 < strings.length && m[skip(strings[i]!.end)] === "+" && skip(skip(strings[i]!.end) + 1) === strings[i + 1]!.start) {
        i++;
        value += strings[i]!.value;
        joined = true;
      }
      if (joined) out.push(value);
    }
    return out;
  }

  /** The `(` of the call whose argument list holds offset `k` at its own level, if any within {@link MAX_ARGUMENTS_SCAN} characters. */
  const openParen = (k: number): number | undefined => {
    let depth = 0;
    for (let j = k; j >= 0 && j > k - MAX_ARGUMENTS_SCAN; j--) {
      const c = m[j];
      if (c === ")" || c === "]" || c === "}") depth++;
      else if (c === "(" || c === "[" || c === "{") {
        if (depth === 0) return c === "(" ? j : undefined;
        depth--;
      }
    }
    return undefined;
  };
  /** Whether the script uses the global `root` only to call its methods or to construct it: it does not change, replace or pass it. */
  const onlyCalled = new Map<string, boolean>();
  const usedOnlyToCall = (root: string): boolean => {
    let only = onlyCalled.get(root);
    if (only !== undefined) return only;
    only = true;
    for (const match of m.matchAll(new RegExp(`(?<![\\w$])${root}(?![\\w$])`, "g"))) {
      const before = back(match.index - 1);
      if (m[before] === "." && !/(?<![\w$])global\s*$/.test(m.slice(Math.max(0, before - 16), before))) continue;
      const rest = m.slice(match.index + root.length, match.index + root.length + 160);
      if (/^\s*\.\s*[A-Za-z_$][\w$]*\s*\(/.test(rest)) continue;
      if (/^\s*\(/.test(rest) && /(?<![\w$])new\s*$/.test(m.slice(Math.max(0, match.index - 16), match.index))) continue;
      only = false;
      break;
    }
    onlyCalled.set(root, only);
    return only;
  };

  /** An operator that writes what is on its left: `=`, `+=`, `||=` and the like, not `==`. */
  const WRITES = "(?:[-+*/%&|^]|\\*\\*|<<|>>>?|&&|\\|\\||\\?\\?)?=(?!=)";
  /**
   * A member read by a key the scan cannot read (`o[k]`, `o['__define' + 'Getter__']`): it may be
   * `__defineGetter__`, which every object has, `constructor` or a global. A number, or one string
   * literal that names none of them, is read.
   */
  const memberByUnreadKey = (): boolean => {
    for (const match of m.matchAll(/\[/g)) {
      const before = back(match.index - 1);
      const c = m[before];
      if (c === undefined || !/[\w$)\]'"`]/.test(c)) continue;
      let word = before;
      while (word > 0 && /[\w$]/.test(m[word - 1]!)) word--;
      // `return [a]`: an array, not a member.
      if (/[\w$]/.test(c) && REGEX_KEYWORDS.has(m.slice(word, before + 1))) continue;
      READ_KEY.lastIndex = match.index + 1;
      const key = READ_KEY.exec(m);
      if (!key) return true;
      if (key[1] !== undefined && reachesDefiner(stringAt.get(skip(match.index + 1))?.value)) return true;
    }
    return false;
  };
  /**
   * Members written or defined by a name the scan cannot read, or reached in a way it does not
   * follow: `o[k] = …`, an object key that is a string or computed (`{ 'm': f }`, `{ [k]: f }`),
   * `Object.defineProperty` and the like, `Reflect`, `.constructor`, `Object` as a value, a member
   * read by a key the scan cannot read, `with`, `Proxy`, code it does not read (`eval`, `Packages`).
   */
  const anyMemberWritten =
    new RegExp(
      `\\]\\s*${WRITES}|\\]\\s*(?:\\+\\+|--)|(?:\\+\\+|--)\\s*[\\w$.\\s]*\\[|[{,]\\s*(?:['"\`][^'"\`\\n]*['"\`]|\\[[^\\]\\n]*\\])\\s*[:(]|` +
        `(?<![\\w$])(?:defineProperty|defineProperties|setPrototypeOf|__defineGetter__|__defineSetter__|__proto__|assign|fromEntries|` +
        `Reflect|constructor|getOwnPropertyDescriptors?|__lookupGetter__|__lookupSetter__|` +
        `eval|Function|Proxy|GlideEvaluator|GlideScopedEvaluator|Packages|java|javax|JavaImporter|importPackage|importClass)(?![\\w$])|` +
        `(?<![\\w$])Object(?![\\w$])(?!\\s*(?:\\.\\s*[A-Za-z_$]|\\())|Object\\s*\\.\\s*create(?![\\w$])|` +
        `\\.\\s*prototype\\s*${WRITES}|(?<![\\w$])with\\s*\\(`,
    ).test(m) || memberByUnreadKey();
  /**
   * Whether the script writes or defines a member named `name` on any object (`gr.getValue = …`, an
   * object key, method or class member of that name), so a getter of that name may give anything.
   */
  const writtenMembers = new Map<string, boolean>();
  const memberWrittenNamed = (name: string): boolean => {
    let written = writtenMembers.get(name);
    if (written === undefined) {
      written =
        anyMemberWritten ||
        new RegExp(
          `\\.\\s*${name}\\s*(?:${WRITES}|\\+\\+|--)|(?:\\+\\+|--)\\s*[\\w$.\\s]*\\.\\s*${name}(?![\\w$])|` +
            `(?:^|[{,;}\\n])\\s*(?:(?:get|set|async|static)\\s+)?${name}\\s*[:(]`,
        ).test(m);
      writtenMembers.set(name, written);
    }
    return written;
  };

  /**
   * A literal that is a whole argument of a query call, of a string test, of a getter of a record
   * (`si.getValue('script')`, which gives field data, while the script writes no member of that
   * name) or of a call the script makes only of a global (`gs.info`): no text can join it.
   */
  const alone = (s: StringLiteral): boolean => {
    const before = back(s.start - 1);
    const after = m[skip(s.end)];
    if ((m[before] !== "(" && m[before] !== ",") || (after !== ")" && after !== ",")) return false;
    const paren = m[before] === "(" ? before : openParen(before - 1);
    const name = paren === undefined ? undefined : receiverBefore(paren);
    if (name === undefined) return false;
    const dot = name.lastIndexOf(".");
    const method = name.slice(dot + 1);
    if (dot !== -1 && (QUERY_METHODS.has(method) || STRING_TESTS.has(method))) return true;
    const receivers = dot === -1 ? [] : receiversOf(name.slice(0, dot));
    if (
      RECORD_GETTERS.has(method) &&
      !memberWrittenNamed(method) &&
      receivers.length > 0 &&
      receivers.every((r) => r.name !== undefined && GETTER_CLASSES.has(r.name))
    )
      return true;
    const global = stripGlobal(name);
    return ALONE_CALLS.has(global) && usedOnlyToCall(global.split(".")[0]!);
  };

  // A `javascript:` value (B-018). The scan follows no variable and no `+`, so a string literal
  // is judged as a part with text the scan cannot see before and after it: each of its scripts
  // must pass as rules/query-script.ts judges a string it cannot follow, its last script must end
  // inside it, and it must not carry MIN_KEYWORD_PART or more characters of `javascript:` at an
  // edge or as a whole piece (`'x=javasc' + 'ript:…'`). Only a whole argument of a query call, a
  // string test, a record's getter or a `gs` log call is judged alone. A `javascript:` anywhere
  // else in the text (a template, a regular expression, a comment, an E4X literal, a literal the
  // scan misread) does not pass.
  for (const s of strings) {
    const own = stringScriptProblem(s.value);
    const edge = own ? undefined : sequenceProblem([{ hole: "any" }, { text: s.value }, { hole: "any" }], "either", { boundaries: true });
    const problem = own ?? (edge && !alone(s) ? edge : undefined);
    if (problem) {
      const shown = problem.text !== undefined ? problem.text : `javascript:${problem.script}`;
      const why = own ? problem.problem : `the scan cannot see the text around a string in a script that does not parse, and ${problem.problem}`;
      hit(s.start, QUERY_SCRIPT_RULE, `A string with \`${shownScript(shown)}\``, `${why}; if it reaches a query, ${QUERY_SCRIPT_WHY}`);
    }
  }
  // Known parts read in order across the text between them, as on the parsed path: the literals in
  // text order, with text the scan cannot see between them, which may be empty. A literal no text
  // can join is text the scan cannot see itself.
  if (![...hits.values()].some((h) => h.rule === QUERY_SCRIPT_RULE)) {
    const gap: QueryPiece = { hole: "any" };
    const joinless = new Set<number>();
    for (let round = 0; round <= MAX_ACROSS_ROUNDS; round++) {
      const pieces: QueryPiece[] = [gap];
      strings.forEach((s, i) => pieces.push(joinless.has(i) ? gap : { text: s.value }, gap));
      const span = keywordAcross(pieces);
      if (!span) break;
      const inSpan = strings.map((_, i) => i).filter((i) => 1 + 2 * i >= span.from && 1 + 2 * i <= span.to && !joinless.has(i));
      const alones = round < MAX_ACROSS_ROUNDS ? inSpan.filter((i) => alone(strings[i]!)) : [];
      if (alones.length > 0) {
        for (const i of alones) joinless.add(i);
        continue;
      }
      hit(
        strings[inSpan[0] ?? 0]!.start,
        QUERY_SCRIPT_RULE,
        `Strings with \`${shownScript(partsShown(pieces.slice(span.from, span.to + 1)))}\``,
        "the scan cannot see the text between strings in a script that does not parse, and text built at run time between these parts, " +
          `even none, may complete javascript: with them; if it reaches a query, ${QUERY_SCRIPT_WHY}`,
      );
      break;
    }
  }

  let literal = 0;
  for (const match of keywordMatches(source.text)) {
    while (literal < strings.length && strings[literal]!.end <= match.start) literal++;
    const s = strings[literal];
    if (s && s.start < match.start) continue;
    const rest = source.text.slice(match.end, match.end + SHOWN_REST).split(/[\n\r\u2028\u2029]/)[0] ?? "";
    hit(
      match.start,
      QUERY_SCRIPT_RULE,
      `\`${shownScript(source.text.slice(match.start, match.end) + rest)}\` outside a string literal the scan reads`,
      `the scan cannot tell which string holds it; if it reaches a query, ${QUERY_SCRIPT_WHY}`,
    );
  }

  // PERF-HUGE-TABLE (FIX-006): a huge table named in a literal, with no window in a literal.
  const literals = [
    ...strings,
    ...joinedLiterals(),
    ...templates.filter((t) => t.holes.length === 0 && t.quasis.length === 1).map((t) => ({ start: t.start, end: t.end, value: t.quasis[0]! })),
  ].sort((a, b) => a.start - b.start);
  const heavy = hugeTableTextFinding(source, literals);

  // CORR-UPDATE-UNLOADED (FIX-088): a write on a record no call in the text loads.
  const unloaded = unloadedWrites(masked, decodeEscapes).map((write) => {
    const { line, column } = source.positionAt(write.offset);
    return unloadedScanFinding(write, { line, column }, source.snippet(line, column));
  });

  return [
    ...internals.sort((a, b) => a.line - b.line || a.column - b.column),
    ...[...hits.values()]
      .sort((a, b) => a.offset - b.offset)
      .map((h): Finding => {
        const { line, column } = source.positionAt(h.offset);
        const never = NEVER_RULES.has(h.rule);
        return {
          rule: h.rule,
          action: "block",
          resolve: never ? "none" : "approve",
          line,
          column,
          snippet: source.snippet(line, column),
          message: `${h.what}: ${h.effects.join("; or ")}. The script does not parse, so a text scan found this; ` + "fix the syntax for an exact check.",
          confidence: "medium",
          ...(never ? { never: true as const } : {}),
        };
      }),
    ...unloaded,
    ...(heavy ? [heavy] : []),
  ];
}

// ---------------------------------------------------------------------------------------
// Fail closed

/**
 * The finding for a crash of the analyzer: a block to report. It names the unlock only for a script
 * the text scan found a W or X finding in (`writes`), as `next` does (FIX-026, FIX-009).
 */
export function internalFinding(error: unknown, writes = false): Finding {
  return {
    rule: ANALYZER_INTERNAL,
    action: "block",
    resolve: "approve",
    line: 0,
    column: 0,
    snippet: "",
    message:
      `The analyzer failed on this script (${errorMessage(error)}), so the script was not checked. ` +
      "This is a bug in ai-4-snow, not in the script: report the failure to the user.",
    ...(writes ? { unlock: "--force --write" } : {}),
  };
}

/**
 * Runs `analyze` and turns any exception into an ANALYZER-INTERNAL analysis, with the
 * fallback scan's findings when that scan still works. `internalError` carries the stack
 * for the history entry.
 */
export function analyzeFailClosed(source: Source, options: AnalyzeOptions, analyze: () => Analysis): Analysis {
  try {
    return analyze();
  } catch (error) {
    let findings: Finding[] = [];
    try {
      findings = fallbackFindings(source, { raw: options.raw, files: options.files });
    } catch {
      // The internal finding alone still blocks.
    }
    return {
      engine: ENGINE_VERSION,
      target: { es: options.es ?? DEFAULT_ES_LEVEL },
      parsed: false,
      // A W or X finding waits for an approval; with one of the never list, no flag unlocks the script.
      findings: [internalFinding(error, findings.some((f) => f.resolve === "approve") && !findings.some((f) => f.never)), ...findings],
      internalError: {
        message: errorMessage(error),
        ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
      },
    };
  }
}

function errorMessage(error: unknown): string {
  try {
    return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  } catch {
    return "unknown error";
  }
}
