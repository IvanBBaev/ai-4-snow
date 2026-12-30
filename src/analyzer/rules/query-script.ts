// EXEC-QUERY-SCRIPT (B-018; OD-22 Q2, OD-68 E8-Q2): a `javascript:` value in a query runs as
// server-side code on the instance when the query runs, so a script that only reads can still
// write through one, also on a protected instance (the audit's R3). The judge of a string is
// encoded-query.ts's; this rule finds the strings to judge. Pure: no I/O.
//
// Fail closed:
//   - Query positions: every argument of a query-building call (records.ts's QUERY_BUILDING, the
//     getters, query conditions and GlideQuery's filters, also through `.call` and `.apply`) on
//     any receiver but a plain value or an ECMAScript built-in, and `A4S.count(table, query)`,
//     `GlideQuery.parse(table, query)`, `GlideFilter.checkRecord(gr, query)` and
//     `new GlideFilter(query)`. An encoded-query argument is judged as a query, any other as a
//     value (for its operator, when the call names it as a literal).
//   - Such an argument is followed as an ordered string: through variables (`q += x` and
//     `q = q + x` append to `q`'s other values), destructuring of an object or list literal, joined
//     literals, templates (a tagged one by its raw and its cooked text), conditionals, lists (their
//     elements joined by `,`), objects, a list literal's `join` and a string's `concat`, the
//     parameters of a function the script calls (by name or an alias, right away, with `new`,
//     through `call`, `apply` or `arguments.callee`; plain, with a default, or destructured from an
//     object or list literal; also `arguments[k]`, `arguments[k] = v`, `arguments[i]` joined as
//     text and `arguments` passed to a call), call by call, with text built at run time besides
//     when the script also uses the function another way, and the `return`s of a function it calls
//     by name, at most MAX_QUERY_DEPTH deep: past that the query does not pass. What it cannot
//     follow is a hole, text built at run time, which may be empty; the known parts are judged in
//     order around the holes (encoded-query.ts `sequenceProblem`): read across them, they fail
//     where they supply at least 6 characters of one `javascript:`, or where a hole could go on
//     with a script. The result of a getter of a record or a field (RECORD_GETTERS), while nothing
//     in the script can have defined a function under that name and its receiver is reached by a
//     route the script leaves alone, is a hole; that of any other call (`String`, `replace`,
//     GlideQuery's `orElse`, `getTableName`) is a hole that may hold the known texts of its
//     receiver and arguments, and a constructed value one that may hold its arguments': each is
//     also judged alone between holes, cut at `,`.
//   - Every other string the script spells that holds `javascript:` (an argument of an unknown
//     function, a property, a query method taken by an alias, a string compared or searched with,
//     a regular expression's pattern) must pass as a query or as a value, or hold one
//     `javascript:` with nothing after it (`x.indexOf('javascript:')`), which runs nothing as it is.
//   - What the analyzer cannot see (an object's property read back, a record's field set and read
//     back, a rest parameter, the arguments of a call it does not see, such as a function called as
//     a method or through a stored `arguments.callee`, a parameter written through `arguments`
//     passed elsewhere, a method that changes the text such as `replace` or `fromCharCode`, a value
//     read at run time, a keyword whose known parts supply fewer than 6 of its characters) is a
//     query built at run time, which B-953 covers.
// The finding carries the table of the query when the analyzer knows it.

import type {
  AnyNode,
  CallExpression,
  Identifier,
  MemberExpression,
  NewExpression,
  ObjectExpression,
  Pattern,
  TemplateLiteral,
} from "../../../vendor/acorn/acorn.mjs";
import { CATALOGUE, programWords, serverGlobal, stripGlobal, textWords } from "../api.js";
import { calledMember, childrenOf, isFunction, isVariableName, parentMap, patternIdentifiers, staticPropertyName } from "../ast.js";
import {
  dynamicFilters,
  hasKeyword,
  joinPieces,
  keywordChains,
  opensValueScript,
  QUERY_SCRIPT_DATA,
  queryBodies,
  scriptContinuation,
  sequenceProblem,
  type QueryPiece,
  type QueryRole,
  type QueryScript,
  type SequenceOptions,
} from "../encoded-query.js";
import { memberNameOf, methodRuns, takenMethod } from "../invocations.js";
import {
  FOLDED_PATTERN,
  foldBudget,
  foldCall,
  foldedFunction,
  foldStringMethod,
  STRING_METHODS,
  type FoldArgument,
  type FoldBudget,
  type Folded,
} from "../text-fold.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import { aroundText, bodyFindingKey, holdsLineContinuation, queryBodyJudge, type NestedReading, type QueryBodyJudge, type QuerySite } from "../query-body.js";
import { everyWriteIs, type Binding, type Definition, type NameTest } from "../scope.js";
import type { AnalyzeOptions, Finding, Position } from "../types.js";
import { aliasedGlobalName, globalName, likely, mayBeOther, type ValueSet } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { MAX_GROWTH_NODES, chainsAt, judgeGrowth, listElement, opensKeyword, type GrowthValue } from "../value-growth.js";
import { FILLING_METHODS } from "../never-text.js";
import type { SpelledName } from "../spelled.js";
import { JAVA_ROOTS } from "../java-roots.js";
import { QUERY_BUILDING, unwrap } from "./records.js";
import type { DataTrust } from "./never.js";
import type { TargetsSink } from "./targets.js";
import type { UnmodeledReader } from "./unmodeled.js";

export const QUERY_SCRIPT_RULE = "EXEC-QUERY-SCRIPT";

/** A dynamic filter's script, which the analyzer does not see: the finding of a script include's call (dangerous.ts, FIX-156). */
const DYNAMIC_FILTER_RULE = "CALL-SCRIPT-INCLUDE";

const dynamicOperator = (operator: string | null | undefined): boolean => typeof operator === "string" && operator.trim().toUpperCase() === "DYNAMIC";

/**
 * A read's condition with a part built at run time that spells no `javascript:` (OD-47 Q5, B-259;
 * FIX-156's ruling A): info, and a warning on protected and `confidential` profiles
 * (policy/prerun.ts), as that part may be a `javascript:` value the instance runs.
 */
export const QUERY_RUNTIME_RULE = "QUERY-RUNTIME-PART";

/** The rules this module reports, for the policy's rule catalogue. */
export const QUERY_SCRIPT_RULES: readonly RuleDef[] = [
  { id: QUERY_SCRIPT_RULE, tier: "X", suppressible: false, qualifier: "table" },
  { id: QUERY_RUNTIME_RULE, tier: "R", suppressible: false },
];

/** Methods whose arguments reach a query: records.ts's QUERY_BUILDING, the getters, query conditions and GlideQuery's filters. */
export const QUERY_METHODS: ReadonlySet<string> = new Set([
  ...QUERY_BUILDING,
  "query",
  "_query",
  "get",
  "_get",
  "addCondition",
  "applyEncodedQuery",
  "where",
  "orWhere",
  "whereNull",
  "orWhereNull",
  "whereNotNull",
  "orWhereNotNull",
  "getBy",
]);

/** Methods whose first argument is a whole encoded query. */
const ENCODED_FIRST: ReadonlySet<string> = new Set(["addEncodedQuery", "applyEncodedQuery"]);

/** Methods whose argument, when it is the only one, is a whole encoded query. */
const ENCODED_ALONE: ReadonlySet<string> = new Set(["addQuery", "query", "_query", "addOrCondition", "addCondition"]);

/** How an argument of a query method reaches the query: a whole encoded query, or a value (B-018). */
export const argumentRole = (method: string, index: number, count: number): QueryRole =>
  index === 0 && (ENCODED_FIRST.has(method) || (ENCODED_ALONE.has(method) && count === 1)) ? "query" : "value";

/** The most variables, parameters, calls and nested lists followed from one argument; past it the argument does not pass. */
export const MAX_QUERY_DEPTH = 32;

/** The most alternatives of a string followed in order; past it its known parts are judged each with text built at run time around them. */
export const MAX_QUERY_ALTERNATIVES = 128;

/** The most parts of one alternative; past it, as past {@link MAX_QUERY_ALTERNATIVES}. */
const MAX_PIECES = 32;

/** Why a `javascript:` value in a query does not pass, for messages. */
export const QUERY_SCRIPT_WHY =
  "it runs as server-side code on the instance when the query runs; only one call of an allow-listed read-only date or user helper " +
  "with literal arguments passes (e.g. `javascript:gs.daysAgoStart(7)`)";

const FIX = "Compute the value in the script (e.g. a GlideDateTime) or use an allow-listed helper with literal arguments.";

/** For a known part that carries part of `javascript:` next to text built at run time. */
const SPLIT_FIX =
  "Do not build javascript: from parts: keep known text that may begin or end it away from text built at run time, or compute the value in the script.";

/** For a script that text built at run time may continue. */
const OPEN_FIX = "End the javascript: value inside its string (start the next term with ^ and a field), or keep text built at run time out of that value.";

/** For a value the analyzer cannot follow to its end. */
const OVERFLOW_FIX = "Pass the query through fewer variables, parameters and calls, so the analyzer can follow it.";

/** The methods that join a value with more text: a text's `concat`, a list's `join`, a sum (FIX-156's fold). */
const JOINING_METHODS: ReadonlySet<string> = new Set(["concat", "join", "reduce", "reduceRight"]);

/** A `--file` text's `javascript:` value that the script goes on with (FIX-156's fold of FIX-NEW-file-value-continued). */
const FILE_VALUE_MESSAGE =
  "The script appends to or joins what a read of the run's parameters gives, and a --file text of the run holds a javascript: value " +
  `whose script runs to the end of the text: the script goes on with that value's script; if it reaches a query, ${QUERY_SCRIPT_WHY}.`;
const FILE_VALUE_FIX = "End the javascript: value inside its --file text (start the next term with ^ and a field), or add nothing to that text in the script.";
const FILE_READ_FIX =
  "End the javascript: value inside its --file text (start the next term with ^ and a field), so that no value's script runs to the text's end.";

/** For a condition whose arguments the analyzer does not see, in a script that spells a `javascript:` value (FIX-156). */
export const RUNTIME_FIX =
  "Call the condition's method directly, with a condition built from literals, the script's own constants, --file parameters and values that hold no script (a record's getUniqueValue(), an allow-listed date or user helper), so the analyzer can read it.";

/**
 * Methods whose arguments are a condition the platform evaluates (FIX-156): a whole encoded query,
 * or the value of a field's term. Ordering, limits and the other query settings are none.
 */
export const CONDITION_METHODS: ReadonlySet<string> = new Set([
  "addQuery",
  "addEncodedQuery",
  "addOrCondition",
  "addCondition",
  "applyEncodedQuery",
  "addHaving",
  "query",
  "_query",
  "get",
  "_get",
  "where",
  "orWhere",
  "getBy",
]);

/** Getters of a record that give a number, a flag or its sys_id, never text that holds a script (FIX-156). */
const SAFE_GETTERS: ReadonlySet<string> = new Set(["getUniqueValue", "getRowCount", "isValidField", "isValidRecord", "isNewRecord", "nil"]);

/** The globals of a record, an aggregate, a query, a bulk write or a filter, and the system object: never exempt as a platform object without conditions (FIX-156 review round 1). */
export const CONDITION_CLASS_GLOBALS: ReadonlySet<string> = new Set([
  "GlideRecord",
  "GlideRecordSecure",
  "GlideAggregate",
  "GlideQuery",
  "GlideMultipleUpdate",
  "GlideMultipleDelete",
  "GlideFilter",
  "gs",
]);

/**
 * The platform classes whose API reference pages list no method named like a condition's
 * (platform-methods.json, query-runtime.test.js checks it): an instance of one is no condition's
 * receiver. An instance of any other class, a bulk write's, an internal class's or a script
 * include's, is one (FIX-156 review round 1).
 */
export const CONDITIONLESS_CLASSES: ReadonlySet<string> = new Set([
  "gs",
  "GlideElement",
  "GlideDateTime",
  "GlideDate",
  "GlideTime",
  "GlideDuration",
  "GlideSchedule",
  "GlideSysAttachment",
  "GlideSession",
  "GlideUser",
  "GlideFilter",
  "GlideTableHierarchy",
  "GlideStringUtil",
  "GlideSecureRandomUtil",
  "GlideDigest",
  "GlideEncrypter",
  "GlideCertificateEncryption",
  "GlideEmailOutbound",
  "GlideOAuthClient",
  "GlideScopedEvaluator",
  "GlidePluginManager",
  "GlideSecurityUtils",
  "GlideSysListControl",
  "GlideTextReader",
  "GlideScriptedProcessor",
  "GlideServletRequest",
  "GlideServletResponse",
  "GlideappCalculationHelper",
  "XMLDocument2",
  "XMLNode",
  "XMLNodeIterator",
  "Stream",
  "Workflow",
  "RESTMessageV2",
  "SOAPMessageV2",
  "JSUtil",
  "ArrayUtil",
  "Class",
  "AbstractAjaxProcessor",
  "GSLog",
  "TableUtils",
  "DateTimeUtils",
]);

/** Calls that write a member by a name they take (FIX-156 review round 1): after one, a record's sys_id may hold any text. */
const MEMBER_WRITERS: ReadonlySet<string> = new Set([
  "Object.assign",
  "Object.defineProperty",
  "Object.defineProperties",
  "Object.setPrototypeOf",
  "Reflect.set",
  "Reflect.defineProperty",
]);

/**
 * The setters of a record's or an element's value, and the record methods that set its fields from
 * their argument (an encoded query applied, a template applied): one taken as a value, or run
 * otherwise, may set a sys_id (FIX-156 review rounds 1 and 2).
 */
const SYS_ID_SETTERS: ReadonlySet<string> = new Set(["setValue", "setDisplayValue", "setNewGuidValue", "applyEncodedQuery", "applyTemplate"]);

/** A call of a method of the platform's own global, which adds no condition while the script leaves both names alone (FIX-156). */
interface PlatformCall {
  global: string;
  method: string;
}

/** Classes whose instances give a date, a time or a duration as text (FIX-156). */
export const DATE_CLASSES: ReadonlySet<string> = new Set(["GlideDateTime", "GlideDate", "GlideTime", "GlideDuration"]);

/** Classes whose instances give no script as text: a date, a time, a duration, a record, a query (FIX-156). */
const TEXTLESS_CLASSES: ReadonlySet<string> = new Set([...DATE_CLASSES, "GlideRecord", "GlideRecordSecure", "GlideAggregate", "GlideQuery"]);

/** Getters of a date, a time or a duration that give it as text, never other text (FIX-156): not `getByFormat`, whose format may hold any. */
export const DATE_GETTERS: ReadonlySet<string> = new Set([
  "getValue",
  "getDisplayValue",
  "getDisplayValueInternal",
  "getDate",
  "getTime",
  "getLocalDate",
  "getLocalTime",
  "getNumericValue",
  "getDurationValue",
  "toString",
]);

/** Calls that give their own input back as text: what they give holds no script where their input holds none (FIX-156). */
const TEXT_KEEPING: ReadonlySet<string> = new Set(["toString", "valueOf", "trim"]);

/** The catalogue's methods whose argument is a condition the instance evaluates as an encoded query, by `Class.method` (FIX-156). */
export const QUERY_ARG_METHODS: ReadonlyMap<string, number> = new Map(
  CATALOGUE.methods.flatMap((m) => (m.queryArg === undefined ? [] : [[`${m.class}.${m.method}`, m.queryArg] as const])),
);

/** The same by the method's name alone, for a receiver the analyzer cannot type (FIX-156). */
const QUERY_ARG_NAMES: ReadonlyMap<string, number> = new Map(
  CATALOGUE.methods.flatMap((m) => (m.queryArg === undefined ? [] : [[m.method, m.queryArg] as const])),
);

/** The catalogue's classes whose constructor's argument is such a condition (`new GlideFilter(query)`, FIX-156). */
export const QUERY_ARG_CLASSES: ReadonlyMap<string, number> = new Map(
  CATALOGUE.classes.flatMap((c) => (c.queryArg === undefined ? [] : [[c.name, c.queryArg] as const])),
);

/** Members that read a list and neither change it nor hand it to a callback (FIX-156). */
const LIST_READS: ReadonlySet<string> = new Set(["join", "length", "indexOf", "lastIndexOf", "includes", "toString", "slice", "concat"]);

/** Members that add their arguments to a list (FIX-156). */
const LIST_APPENDS: ReadonlySet<string> = new Set(["push", "unshift"]);

/** ECMAScript's objects that the server-side catalogue does not list: a `get` of theirs is no query (FIX-156). */
export const ECMASCRIPT_OBJECTS: ReadonlySet<string> = new Set([
  "Reflect",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Proxy",
  "Promise",
  "Symbol",
  "Intl",
  "Atomics",
]);

/** Globals that hold no text (FIX-156). */
const NO_TEXT_GLOBALS: ReadonlySet<string> = new Set(["undefined", "NaN", "Infinity"]);

/** The allow-listed helpers of `javascript:` values, called in the script: each gives a date or the user's ids (FIX-156). */
export const HELPER_NAMES: ReadonlySet<string> = new Set(QUERY_SCRIPT_DATA.helpers.map((h) => h.name));

const fixFor = (problem: QueryScript): string => (problem.kind === "split" ? SPLIT_FIX : problem.kind === "open" ? OPEN_FIX : FIX);

const SHOWN = 80;

/** The script as a message shows it: on one line, at most {@link SHOWN} characters. */
export function shownScript(script: string): string {
  const flat = script.replace(/\s+/g, " ").trim();
  return flat.length > SHOWN ? `${flat.slice(0, SHOWN - 1)}…` : flat;
}

/** What a problem shows: the script after `javascript:`, or the known text next to text built at run time. */
const quoted = (problem: QueryScript): string =>
  problem.text !== undefined ? `\`${shownScript(problem.text)}\`` : `\`javascript:${shownScript(problem.script)}\``;

const positionOf = (node: AnyNode): Position => ({ line: node.loc!.start.line, column: node.loc!.start.column + 1 });

/** The text of a string literal, or a regular expression's pattern (`.source` gives it as a string). */
const literalText = (node: AnyNode): string | undefined =>
  node.type !== "Literal" ? undefined : typeof node.value === "string" ? node.value : "regex" in node && node.regex ? node.regex.pattern : undefined;

/** A query position: an argument, how it reaches the query, and the call, for messages (`addEncodedQuery() on incident`). */
interface Site {
  arg: AnyNode;
  role: QueryRole;
  /** A condition the platform evaluates, a whole query or a term's value, not a field, an operator or a setting (FIX-156). */
  condition?: true;
  /** The receiver is the platform's own global of a class that is no record or query (`GlideProperties.get(name)`): a condition only where the script may replace that global or a member of the method's name (FIX-156). */
  platform?: PlatformCall;
  operator?: string;
  /** The call names an operator the analyzer cannot read (a value built at run time, a choice of literals): the never list reads any part (FIX-113 review round 1). */
  unknownOperator?: true;
  what: string;
  table?: string;
  position: Position;
}

/**
 * The strings an expression may give: alternatives, each its known texts and holes (text built at
 * run time) in order; `loose` texts, whose neighbours the analyzer stopped following, are judged
 * each with holes on both sides; `overflow`: a value was not followed past {@link MAX_QUERY_DEPTH};
 * `collapsed`: past {@link MAX_QUERY_ALTERNATIVES} alternatives or {@link MAX_PIECES} parts, their
 * order was not followed (FIX-113 review round 1).
 */
interface Strings {
  readonly seqs: ReadonlyArray<readonly QueryPiece[]>;
  readonly loose: readonly string[];
  readonly overflow: boolean;
  readonly collapsed?: boolean;
}

const known = (text: string): Strings => ({ seqs: [[{ text }]], loose: [], overflow: false });
/** Text built at run time that the script did not spell: it may hold a `javascript:` value (FIX-156). */
const hole = (kind: "any" | "term" = "any"): Strings => ({ seqs: [[{ hole: kind, unknown: true }]], loose: [], overflow: false });
/** Text built at run time that may hold the known `texts` anywhere, each judged between holes (FIX-156 review round 2). */
const heldHole = (texts: readonly string[]): Strings => ({ seqs: [[{ hole: "any", unknown: true, texts: [...texts] }]], loose: [...texts], overflow: false });
/** A value built at run time that holds no script: a number, a flag, a record's sys_id, a date (FIX-156). */
const safeHole = (): Strings => ({ seqs: [[{ hole: "any" }]], loose: [], overflow: false });

/** Whether any alternative of the strings holds text built at run time the script did not spell (FIX-156). */
const holdsUnknown = (strings: Strings): boolean => strings.seqs.some((seq) => seq.some(unknownPiece));

/** Text built at run time that the script does not spell (FIX-156). */
const unknownPiece = (piece: QueryPiece): boolean => "hole" in piece && piece.unknown === true;

/** Every known text of the strings: their parts, the known texts their holes may hold, and their loose texts. */
function knownTexts(strings: Strings): string[] {
  const texts = new Set(strings.loose);
  for (const seq of strings.seqs) for (const piece of seq) for (const text of "text" in piece ? [piece.text] : (piece.texts ?? [])) texts.add(text);
  return [...texts];
}

/** Too many alternatives or parts: one hole that may hold any of their known texts, each judged on its own between holes. */
function collapse(list: readonly Strings[]): Strings {
  const texts = [...new Set(list.flatMap(knownTexts))];
  const unknown = list.some(holdsUnknown) ? { unknown: true as const } : {};
  return { seqs: [[{ hole: "any", texts, ...unknown }]], loose: texts, overflow: list.some((s) => s.overflow), collapsed: true };
}

/** Whether any of the strings was collapsed: kept by the strings made of them. */
const collapsedOf = (list: readonly Strings[]): { collapsed?: true } => (list.some((s) => s.collapsed) ? { collapsed: true } : {});

/** One of the alternatives. */
function alt(list: readonly Strings[]): Strings {
  if (list.length === 0) return hole();
  const seqs = list.flatMap((s) => s.seqs);
  if (seqs.length > MAX_QUERY_ALTERNATIVES) return collapse(list);
  return { seqs, loose: list.flatMap((s) => s.loose), overflow: list.some((s) => s.overflow), ...collapsedOf(list) };
}

/** The strings joined in order. */
function cat(list: readonly Strings[]): Strings {
  let seqs: QueryPiece[][] = [[]];
  for (const s of list) {
    if (seqs.length * s.seqs.length > MAX_QUERY_ALTERNATIVES) return collapse(list);
    seqs = seqs.flatMap((left) => s.seqs.map((right) => joinPieces([...left, ...right])));
    if (seqs.some((seq) => seq.length > MAX_PIECES)) return collapse(list);
  }
  return { seqs, loose: list.flatMap((s) => s.loose), overflow: list.some((s) => s.overflow), ...collapsedOf(list) };
}

/** A part that starts a new term: `^` and a character other than `^`. */
const startsTerm = (piece: QueryPiece | undefined): boolean =>
  piece !== undefined && "text" in piece && piece.text.length >= 2 && piece.text.charAt(0) === "^" && piece.text.charAt(1) !== "^";

/**
 * `q += x` or `q = q + x`: `q` is one of its other values, then any number of the appended values in
 * an order the analyzer does not know. One append is followed in order; more are a hole that may
 * hold the appends' known texts, a `term` one when every append starts a new term.
 */
function withAppends(base: Strings, appends: Strings): Strings {
  const term = appends.loose.length === 0 && appends.seqs.every((seq) => startsTerm(seq[0]));
  const unknown = holdsUnknown(appends) ? { unknown: true as const } : {};
  const more: Strings = { seqs: [[{ hole: term ? "term" : "any", texts: knownTexts(appends), ...unknown }]], loose: [], overflow: false };
  return alt([base, cat([base, appends]), cat([base, appends, more])]);
}

/** The one table of the GlideRecord or GlideQuery values, when they name one. */
function tableOf(values: ValueSet): string | undefined {
  // A helper's record in doubt names its record's table (values.ts `likely`, FIX-141).
  const tables = new Set(likely(values).map((v) => (v.kind === "GR" || v.kind === "GQ" ? v.table : null)));
  const [table] = tables;
  return tables.size === 1 && table ? table : undefined;
}

/**
 * Getters of a record or a field (GlideRecord, GlideElement) that give field data and never the text
 * of an argument (`getValue('script')`), while nothing in the script can have defined a function
 * under that name and the record is reached by a route the script leaves alone (getterTrusted).
 * Any other call, GlideQuery's chain among them (`orElse` gives its argument), may give its
 * receiver's or its arguments' text; so may the table-name getters, which give the text the record
 * was created with.
 */
export const RECORD_GETTERS: ReadonlySet<string> = new Set([
  "getValue",
  "getDisplayValue",
  "getUniqueValue",
  "getClassDisplayValue",
  "getLabel",
  "getName",
  "getElement",
  "getED",
  "getRowCount",
  "getChoiceValue",
  "getHTMLValue",
  "getJournalEntry",
  "isValidField",
  "isValidRecord",
  "isNewRecord",
  "nil",
]);

/** Assignments that set a member to their right side's value: `=` and the logical ones. */
const SETTING: ReadonlySet<string> = new Set(["=", "||=", "&&=", "??="]);

/**
 * Names of the functions that define members (Object's and the accessor definers). Every reference to
 * one must be a direct call the analyzer reads fully; any other reference may define any member.
 */
const DEFINERS: ReadonlySet<string> = new Set([
  "defineProperty",
  "defineProperties",
  "create",
  "assign",
  "setPrototypeOf",
  "fromEntries",
  "__defineGetter__",
  "__defineSetter__",
]);

/**
 * Names that reach a definer without naming it: `Reflect`, `constructor` (it reaches `Object` and
 * `Function`) and the readers that hand a member's function back. Any reference to one may define any member.
 */
const REACHING: ReadonlySet<string> = new Set([
  "Reflect",
  "constructor",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "__lookupGetter__",
  "__lookupSetter__",
]);

/** Globals that run or reach code the analyzer does not read: with one, a getter may be anything. Java's are the one set (java-roots.ts, FIX-159). */
const UNREAD_CODE: ReadonlySet<string> = new Set(["eval", "Function", "Proxy", "GlideEvaluator", "GlideScopedEvaluator", ...JAVA_ROOTS]);

/** Whether a member or variable of that name may reach a definer or code the analyzer does not read; undefined: any name. */
export function reachesDefiner(name: string | undefined): boolean {
  return name === undefined || name === "Object" || DEFINERS.has(name) || REACHING.has(name) || UNREAD_CODE.has(name);
}

/** An argument a call passes at an index: its expression, `missing` (undefined) or `unknown` (a spread the analyzer cannot count). */
type Argument = AnyNode | "missing" | "unknown";

/** A call's arguments as its function gets them: also `f.call(self, …)` and `f.apply(self, […])`. */
interface CallLike {
  readonly arguments: ReadonlyArray<AnyNode | null>;
}

/** The function `arguments` belongs to: the closest enclosing function that is not an arrow. */
function argumentsOwner(ancestors: readonly AnyNode[]): AnyNode | undefined {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const a = ancestors[i]!;
    if (a.type === "FunctionDeclaration" || a.type === "FunctionExpression") return a;
  }
  return undefined;
}

/** The argument at `index` of a call's arguments or a list's elements, counting the elements of a spread list literal. */
function argumentAt(args: ReadonlyArray<AnyNode | null>, index: number): Argument {
  let i = 0;
  for (const arg of args) {
    if (arg?.type === "SpreadElement") {
      const list = unwrap(arg.argument);
      if (list.type !== "ArrayExpression") return "unknown";
      for (const element of list.elements) {
        if (element?.type === "SpreadElement") return "unknown";
        if (i === index) return element ?? "missing";
        i++;
      }
      continue;
    }
    if (i === index) return arg ?? "missing";
    i++;
  }
  return "missing";
}

/** Every argument of a call, counting the elements of a spread list literal. */
function allArguments(args: ReadonlyArray<AnyNode | null>): Argument[] {
  const out: Argument[] = [];
  for (const arg of args) {
    const list = arg?.type === "SpreadElement" ? unwrap(arg.argument) : undefined;
    if (arg?.type !== "SpreadElement") out.push(arg ?? "missing");
    else if (list?.type !== "ArrayExpression") out.push("unknown");
    else for (const element of list.elements) out.push(element?.type === "SpreadElement" ? "unknown" : (element ?? "missing"));
  }
  return out;
}

/** A member read whose value is joined as text: an operand of `+`, a template's expression, the value of `+=`. */
function joinedAsText(member: AnyNode, grand: AnyNode | undefined): boolean {
  if (grand?.type === "BinaryExpression") return grand.operator === "+";
  if (grand?.type === "TemplateLiteral") return true;
  return grand?.type === "AssignmentExpression" && grand.operator === "+=" && grand.right === member;
}

/** The name of a non-computed property key: an identifier, or a string or number literal. */
function propertyKey(key: AnyNode): string | undefined {
  if (key.type === "Identifier") return key.name;
  return key.type === "Literal" && (typeof key.value === "string" || typeof key.value === "number") ? String(key.value) : undefined;
}

/** The value an object literal gives property `key`; `unknown` when a spread, a computed key, an accessor, a method or a prototype could give it. */
function propertyValue(object: ObjectExpression, key: string): Argument {
  let found: Argument = "missing";
  for (const property of object.properties) {
    if (property.type === "SpreadElement" || property.computed || property.kind !== "init" || property.method) return "unknown";
    const name = propertyKey(property.key);
    if (name === "__proto__" && !property.shorthand) return "unknown";
    if (name === key) found = property.value;
  }
  return found;
}

/** How the member `member`, the child of `grand` (itself the child of `great`), is written: `{ value }` for `= value`, `{}` for another write, undefined when it is only read. */
function memberWrite(member: AnyNode, grand: AnyNode | undefined, great: AnyNode | undefined): { value?: AnyNode } | undefined {
  switch (grand?.type) {
    case "AssignmentExpression":
      return grand.left === member ? (grand.operator === "=" ? { value: grand.right } : {}) : undefined;
    case "UpdateExpression":
    case "ArrayPattern":
    case "RestElement":
      return {};
    case "UnaryExpression":
      return grand.operator === "delete" ? {} : undefined;
    case "ForInStatement":
    case "ForOfStatement":
    case "AssignmentPattern":
      return grand.left === member ? {} : undefined;
    case "Property":
      return great?.type === "ObjectPattern" && grand.value === member ? {} : undefined;
    default:
      return undefined;
  }
}

/** How many aliases and members the fold follows to a callee or a number (FIX-156 review round 2). */
const MAX_FOLD_DEPTH = 8;

/** What the fold's readers need of a walk's or a finish's context. */
type FoldContext = Pick<WalkContext, "scopes" | "values">;

/** Strings that are part of a larger string: an operand of `+`, a template's expression. */
function insideString(parent: AnyNode | undefined): boolean {
  return (parent?.type === "BinaryExpression" && parent.operator === "+") || parent?.type === "TemplateLiteral";
}

/**
 * The names a callee reads (`String.fromCharCode`: `['String', 'fromCharCode']`), for the fold
 * (text-fold.ts): a name the script does not bind, `this`, a member by its name or by a computed
 * name the analyzer reads, and a variable every write of which is such a callee (an alias).
 * Undefined for any other callee (FIX-156 review round 2).
 */
function calleeNames(node: AnyNode, ctx: FoldContext, depth = 0): string[] | undefined {
  if (depth > MAX_FOLD_DEPTH) return undefined;
  const n = unwrap(node);
  if (n.type === "ThisExpression") return ["this"];
  if (n.type === "MemberExpression") {
    const key = staticPropertyName(n) ?? (n.computed ? ctx.values.stringOf(n.property) : undefined);
    const object = key === undefined ? undefined : calleeNames(n.object, ctx, depth + 1);
    return object === undefined || key === undefined ? undefined : [...object, key];
  }
  if (n.type !== "Identifier") return undefined;
  const binding = ctx.scopes.resolve(n);
  if (!binding) return [n.name];
  // Once per variable: a script may call a variable as often as it writes it.
  const cached = calleeAliases.get(binding);
  if (cached !== undefined) return cached ?? undefined;
  calleeAliases.set(binding, null);
  let names: string[] | undefined;
  for (const definition of binding.definitions) {
    const written =
      (definition.kind === "init" || definition.kind === "assign") && definition.value ? calleeNames(definition.value, ctx, depth + 1) : undefined;
    if (written === undefined || (names !== undefined && names.join(".") !== written.join("."))) {
      names = undefined;
      break;
    }
    names = written;
  }
  calleeAliases.set(binding, names ?? null);
  return names;
}
const calleeAliases = new WeakMap<Binding, string[] | null>();

/** A literal number, a sign before one, or a variable every write of which is one. */
function literalNumber(node: AnyNode, ctx: FoldContext, depth = 0): number | undefined {
  const n = unwrap(node);
  if (n.type === "Literal") return typeof n.value === "number" ? n.value : undefined;
  if (n.type === "UnaryExpression" && (n.operator === "-" || n.operator === "+")) {
    const inner = unwrap(n.argument);
    return inner.type === "Literal" && typeof inner.value === "number" ? (n.operator === "-" ? -inner.value : inner.value) : undefined;
  }
  if (n.type !== "Identifier" || depth > MAX_FOLD_DEPTH) return undefined;
  const binding = ctx.scopes.resolve(n);
  if (!binding) return undefined;
  const cached = numberAliases.get(binding);
  if (cached !== undefined) return cached ?? undefined;
  numberAliases.set(binding, null);
  let value: number | undefined;
  for (const definition of binding.definitions) {
    const written =
      (definition.kind === "init" || definition.kind === "assign") && definition.value ? literalNumber(definition.value, ctx, depth + 1) : undefined;
    if (written === undefined || (value !== undefined && !Object.is(value, written))) {
      value = undefined;
      break;
    }
    value = written;
  }
  numberAliases.set(binding, value ?? null);
  return value;
}
const numberAliases = new WeakMap<Binding, number | null>();

/**
 * The arguments of a folded call or a string method as the analyzer reads them (FIX-156 review
 * round 2): a literal (a pattern with no quantifier), a sign before a number, a variable every write
 * of which is a number, a text `textOf` knows, and the elements of a spread list literal. Undefined
 * where one is none of these.
 */
function foldArguments(args: ReadonlyArray<AnyNode | null>, ctx: FoldContext, textOf: (node: AnyNode) => string | undefined): FoldArgument[] | undefined {
  const out: FoldArgument[] = [];
  for (const arg of args) {
    if (!arg) return undefined;
    if (arg.type === "SpreadElement") {
      const list = unwrap(arg.argument);
      const inner = list.type === "ArrayExpression" ? foldArguments(list.elements, ctx, textOf) : undefined;
      if (inner === undefined) return undefined;
      out.push(...inner);
      continue;
    }
    const n = unwrap(arg);
    if (n.type === "Literal" && "regex" in n && n.regex) {
      if (!FOLDED_PATTERN.test(n.regex.pattern)) return undefined;
      try {
        out.push(new RegExp(n.regex.pattern, n.regex.flags));
      } catch {
        return undefined;
      }
      continue;
    }
    const number = literalNumber(n, ctx);
    const text = number === undefined ? textOf(n) : undefined;
    if (number === undefined && text === undefined) return undefined;
    out.push(number ?? text!);
  }
  return out;
}

/**
 * A call of a function the fold works out (text-fold.ts), read in every form the text scan reads
 * too: directly, through `call`, through `apply` with a list literal, with a spread list literal, by
 * a computed name the analyzer reads, through the global object, and through an alias. Its name,
 * what it gives, and whether it was read through the global object (review round 2).
 */
function decoderCall(
  call: CallExpression,
  ctx: FoldContext,
  budget: FoldBudget,
): { name: string; text: string; exact: boolean; throughGlobal: boolean } | undefined {
  let callee = unwrap(call.callee);
  let args: ReadonlyArray<AnyNode | null> = call.arguments;
  if (callee.type === "MemberExpression") {
    const via = staticPropertyName(callee) ?? (callee.computed ? ctx.values.stringOf(callee.property) : undefined);
    const inner = via === "call" || via === "apply" ? calleeNames(callee.object, ctx) : undefined;
    if (inner !== undefined && foldedFunction(inner) !== undefined) {
      if (via === "call") args = call.arguments.slice(1);
      else {
        const list = call.arguments[1] ? unwrap(call.arguments[1]) : undefined;
        if (call.arguments.length > 2 || (list !== undefined && list.type !== "ArrayExpression")) return undefined;
        args = list?.type === "ArrayExpression" ? list.elements : [];
      }
      callee = unwrap(callee.object);
    }
  }
  const names = calleeNames(callee, ctx);
  const fn = names === undefined ? undefined : foldedFunction(names);
  const values = fn === undefined ? undefined : foldArguments(args, ctx, (node) => ctx.values.stringOf(node));
  const folded = fn === undefined || values === undefined ? undefined : foldCall(fn.name, values, budget);
  return fn === undefined || folded === undefined ? undefined : { name: fn.name, text: folded.text, exact: folded.exact, throughGlobal: fn.throughGlobal };
}

/** A call of a string method of `STRING_METHODS` on a known text with arguments the fold reads (`'jXvascript:'.replace('X', 'a')`): the method and what it gives, read from the call alone. */
function stringMethodCall(call: CallExpression, ctx: FoldContext, budget: FoldBudget): { name: string; text: string } | undefined {
  const callee = unwrap(call.callee);
  if (callee.type !== "MemberExpression") return undefined;
  const name = staticPropertyName(callee) ?? (callee.computed ? ctx.values.stringOf(callee.property) : undefined);
  if (name === undefined || !STRING_METHODS.has(name)) return undefined;
  const text = ctx.values.stringOf(callee.object);
  const args = text === undefined ? undefined : foldArguments(call.arguments, ctx, (node) => ctx.values.stringOf(node));
  const result = text === undefined || args === undefined ? undefined : foldStringMethod(text, name, args, budget);
  return result === undefined ? undefined : { name, text: result.text };
}

export interface QueryScriptOptions extends Pick<AnalyzeOptions, "files" | "frame" | "knowledge" | "raw" | "rollback" | "unread"> {
  /** Where the literal write targets of the `javascript:` values' scripts go, for `before()` (FIX-113). */
  targets?: TargetsSink;
  /** What the script lets the never rule trust (FIX-110), which its values' scripts trust no further (FIX-113). */
  trust?: () => DataTrust;
  /**
   * Set where a `javascript:` value's script is one that text built at run time continues (FIX-156
   * review round 1): that text may replace any of the script's code, so the never list then judges
   * the script again trusting none of it (index.ts).
   */
  runtime?: { values?: true };
  /**
   * FIX-156's step 6: where the rule leaves, at its finish, the never list's reading of what the script goes on with
   * after a value's script that runs to its string's end, which queryGrowthRule runs after EXEC-UNMODELED's reader has
   * read the script for its own forms.
   */
  growth?: QueryGrowth;
  /** Set where the script is a `javascript:` value's own (../query-body.ts): its strings' values are judged as the script's are, within one bound (FIX-266). */
  nested?: NestedReading;
}

/** FIX-156's step 6, run after EXEC-UNMODELED's finish (queryGrowthRule). */
export interface QueryGrowth {
  run?: (reader: UnmodeledReader, ctx: FinishContext) => void;
}

/**
 * FIX-156's step 6 as a rule of the walk, after EXEC-UNMODELED's (unmodeled.ts), whose one reader of the script's own
 * literals it uses once that rule has read the script for its own forms: the never list reads a value's script that
 * runs to its string's end as the script goes on with it through appends and joined lists (value-growth.ts).
 */
export function queryGrowthRule(growth: QueryGrowth, reader: UnmodeledReader): WalkRule {
  return {
    name: "query-growth",
    finish(ctx) {
      growth.run?.(reader, ctx);
    },
  };
}

/**
 * EXEC-QUERY-SCRIPT as one rule of the shared walk. Wherever it refuses a string, the never list
 * judges the scripts of the string's `javascript:` values as code of the script (FIX-113,
 * ../query-body.ts).
 */
export function queryScriptRule(config: QueryScriptOptions = {}): WalkRule {
  const sites: Site[] = [];
  /** Strings that may reach a query by a way the analyzer does not follow. */
  const roots: AnyNode[] = [];
  /** Direct calls (also with `new`, `call` and `apply`) of the script's functions, by the binding called, and immediately called functions. */
  const calls = new Map<Binding, CallLike[]>();
  const iifes = new Map<AnyNode, CallExpression>();
  /** Calls of a function through its own `arguments` (`arguments.callee(…)`, `arguments[k](…)`). */
  const selfCalls = new Map<AnyNode, CallLike[]>();
  /** `arguments[k]` reads, and the function whose arguments they read; no index: a variable one, whose value is joined as text. */
  const argumentReads = new Map<AnyNode, { fn: AnyNode; index?: number }>();
  /** `arguments` taken as a value (`slice.call(arguments)`), and the function whose arguments it holds. */
  const argumentValues = new Map<AnyNode, AnyNode>();
  /** `arguments[k] = v` writes, by function and index. */
  const argumentWrites = new Map<AnyNode, Map<number, AnyNode[]>>();
  /** Functions whose `arguments` the script uses in another way (passes, writes otherwise): their parameters are not followed. */
  const argumentsEscape = new Set<AnyNode>();
  // A getter of a record gives field data only while nothing in the script can have defined a
  // callable value under its name on some object, and the values it is called on are reached by
  // routes the script leaves alone (B-018, review round 5): every reference to a definer must be a
  // direct call the analyzer reads fully, and anything that may reach one otherwise (an alias, a
  // name that reaches one, a key it cannot read) turns every getter off (review round 6).
  /** Names under which the script may define a callable value on some object (`{ getValue: f }`, `o.getValue = f`). */
  const definedNames = new Set<string>();
  /** The script may define a callable value under a name the analyzer cannot read, or reach members in a way it does not follow. */
  let anyNameDefined = false;
  /** The script has a `with` statement, whose object's members a bare name inside may read (FIX-156 review round 2). */
  let withSeen = false;
  /** Member names the script writes on any object: a member of that name may hold the script's own value. */
  const assignedMembers = new Set<string>();
  /** The script writes, rebinds, aliases or passes the wrapper's `A4S`: what `A4S.table(…)` gives may be its own value. */
  let a4sTouched = false;
  /** The script may set a record's sys_id (`setNewGuidValue`, `setValue('sys_id', …)`, a field it cannot name): a sys_id may then hold its text (FIX-156). */
  let sysIdSet = false;

  /** A callable value defined under `name`; undefined: a name the analyzer cannot read. */
  const defines = (name: string | undefined): void => {
    if (name === undefined || name === "prototype" || name === "__proto__") anyNameDefined = true;
    else definedNames.add(name);
  };

  /** Whether a value may be callable: a function, a class, a regular expression (Rhino calls one), or anything but a string or a plain literal value. */
  const mayBeCallable = (node: AnyNode, ctx: WalkContext, depth = 0): boolean => {
    const n = unwrap(node);
    if (depth > MAX_QUERY_DEPTH) return true;
    switch (n.type) {
      case "Literal":
        return "regex" in n && n.regex !== undefined;
      case "TemplateLiteral":
      case "BinaryExpression":
      case "UnaryExpression":
      case "UpdateExpression":
      case "ArrayExpression":
      case "ObjectExpression":
        return false;
      case "ConditionalExpression":
        return mayBeCallable(n.consequent, ctx, depth + 1) || mayBeCallable(n.alternate, ctx, depth + 1);
      case "LogicalExpression":
        return mayBeCallable(n.left, ctx, depth + 1) || mayBeCallable(n.right, ctx, depth + 1);
      case "SequenceExpression":
        return mayBeCallable(n.expressions[n.expressions.length - 1]!, ctx, depth + 1);
      case "AssignmentExpression":
        return SETTING.has(n.operator) && mayBeCallable(n.right, ctx, depth + 1);
      default: {
        const values = ctx.values.valueOf(n);
        return values.length === 0 || values.some((v) => v.kind !== "Str" && v.kind !== "Plain");
      }
    }
  };

  /** Whether the member chain of `node` goes through the wrapper's `A4S`. */
  const throughA4S = (node: AnyNode): boolean => {
    let n = unwrap(node);
    for (let hops = 0; hops < MAX_QUERY_DEPTH; hops++) {
      if (n.type === "Identifier") return n.name === "A4S";
      if (n.type === "MemberExpression") {
        if (staticPropertyName(n) === "A4S") return true;
        n = unwrap(n.object);
      } else if (n.type === "CallExpression") n = unwrap(n.callee);
      else return false;
    }
    return true;
  };

  /**
   * A member read without a call of it (FIX-156 review round 1). A condition's evaluator taken so
   * (a condition method of a record, a query or a value the analyzer cannot type,
   * `GlideFilter.checkRecord` and the catalogue's other conditions, `A4S.count`, `GlideQuery.parse`)
   * and kept in an object's member or a list, or handed on, where the analyzer reads no call of it
   * (`takenMethod`, as the write rules count a taken write method): what it is given is unseen. A
   * setter of a record's value taken so may set a sys_id.
   */
  const visitTaken = (node: MemberExpression, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if ((parent?.type === "CallExpression" || parent?.type === "NewExpression") && unwrap(parent.callee) === node) return;
    if (parent?.type === "TaggedTemplateExpression" && unwrap(parent.tag) === node) return;
    const name = memberName(node, ctx);
    if (name === undefined) return;
    if (SYS_ID_SETTERS.has(name)) sysIdSet = true;
    const owner = globalName(unwrap(node.object), ctx.scopes) ?? aliasedGlobalName(unwrap(node.object), ctx.scopes);
    const global = owner === undefined ? undefined : `${stripGlobal(owner)}.${name}`;
    const evaluator = global !== undefined && (QUERY_ARG_METHODS.has(global) || global === "A4S.count" || global === "GlideQuery.parse");
    if (!evaluator && !(CONDITION_METHODS.has(name) && conditionReceiver(node.object, ctx))) return;
    const typed = evaluator || ctx.values.valueOf(node.object).some((v) => v.kind === "GR" || v.kind === "GQ" || v.kind === "Class");
    if (!takenMethod(node, typed, ctx)) return;
    const platform = evaluator ? undefined : platformGlobal(node.object, name, ctx);
    // A run's parameter (`A4S.params.query`) is text where the script leaves `A4S` alone, which only the finish knows.
    const params = owner !== undefined && stripGlobal(owner) === "A4S.params";
    unseen.push({
      position: positionOf(node.property),
      what: `${global ?? name} (taken without a call)`,
      ...(platform ? { platform } : {}),
      ...(params ? { params: true as const } : {}),
    });
  };

  /** A member a write sets (`o.m = f`, `o[k] = f`, `[o.m] = …`): its name is assigned, and defined when the value may be callable. */
  const visitMember = (node: AnyNode, ctx: WalkContext): void => {
    if (node.type !== "MemberExpression") return;
    const ancestors = ctx.ancestors;
    const parent = ctx.parent;
    definerReference(node, ctx);
    if (!memberWrite(node, parent, ancestors[ancestors.length - 2])) return visitTaken(node, ctx);
    const name = staticPropertyName(node) ?? (node.computed ? ctx.values.stringOf(node.property) : undefined);
    if (name !== undefined) assignedMembers.add(name);
    // A record's sys_id written by its name, or by a key the analyzer cannot read, on what may be a record (FIX-156 review round 1).
    if ((name === undefined || name === "sys_id") && ctx.values.valueOf(node.object).some((v) => v.kind !== "Plain" && v.kind !== "Str")) sysIdSet = true;
    if (throughA4S(node.object) || name === "A4S") a4sTouched = true;
    let callable: boolean;
    if (parent?.type === "AssignmentExpression") callable = SETTING.has(parent.operator) && mayBeCallable(parent.right, ctx);
    else callable = parent?.type !== "UpdateExpression" && parent?.type !== "UnaryExpression" && parent?.type !== "ForInStatement";
    if (callable) defines(name);
  };

  /** Keys of an object literal whose value may be callable: methods, accessors, functions, values the analyzer cannot type. */
  const visitObject = (node: AnyNode, ctx: WalkContext): void => {
    if (node.type !== "ObjectExpression") return;
    for (const property of node.properties) {
      if (property.type !== "Property") continue;
      if (property.kind === "init" && !property.method && !mayBeCallable(property.value, ctx)) continue;
      defines(property.computed ? ctx.values.stringOf(property.key) : propertyKey(property.key));
    }
  };

  /** Members of a class: methods and accessors, and fields whose value may be callable. */
  const visitClassBody = (node: AnyNode, ctx: WalkContext): void => {
    if (node.type !== "ClassBody") return;
    for (const member of node.body) {
      if (member.type !== "MethodDefinition" && member.type !== "PropertyDefinition") continue;
      if (member.key.type === "PrivateIdentifier") continue;
      if (member.type === "PropertyDefinition" && member.value && !mayBeCallable(member.value, ctx)) continue;
      defines(member.computed ? ctx.values.stringOf(member.key) : propertyKey(member.key));
    }
  };

  /** Whether an expression gives no member name a script could define: a number, a boolean, a `typeof` (`list[i]` with a loop counter, `list[n - 1]`). */
  const namelessShape = (node: AnyNode, depth: number, name: NameTest): boolean => {
    const n = unwrap(node);
    if (depth > MAX_QUERY_DEPTH) return false;
    const next = (e: AnyNode): boolean => namelessShape(e, depth + 1, name);
    switch (n.type) {
      case "Literal":
        return typeof n.value !== "string";
      case "UpdateExpression":
      case "UnaryExpression":
        return true;
      case "BinaryExpression":
        return n.operator !== "+" || (next(n.left) && next(n.right));
      case "ConditionalExpression":
        return next(n.consequent) && next(n.alternate);
      case "LogicalExpression":
        return next(n.left) && next(n.right);
      case "SequenceExpression":
        return next(n.expressions[n.expressions.length - 1]!);
      case "AssignmentExpression":
        return n.operator === "=" ? next(n.right) : next(n.left) && next(n.right);
      case "Identifier":
        return name(n, depth);
      default:
        return false;
    }
  };
  let namelessKeys: ((node: AnyNode) => boolean) | undefined;

  /** The member names a computed key may give: its strings when the analyzer knows them all, none for a nameless key; undefined: any name. */
  const keyNames = (key: AnyNode, ctx: WalkContext): readonly string[] | undefined => {
    const values = ctx.values.valueOf(key);
    if (values.every((v) => v.kind === "Str")) return values.map((v) => (v.kind === "Str" ? v.value : ""));
    namelessKeys ??= everyWriteIs(ctx.scopes, namelessShape, { follows: (binding) => binding.definitions.length > 0 });
    return namelessKeys(key) ? [] : undefined;
  };

  /**
   * Whether a member is only written, or its value only converted, compared, tested or dropped
   * (`counts[k] = (counts[k] || 0) + 1`): a function read there is never called, stored or passed.
   */
  const dataUse = (node: AnyNode, ctx: WalkContext): boolean => {
    const ancestors = ctx.ancestors;
    let child = node;
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const p = ancestors[i]!;
      switch (p.type) {
        case "LogicalExpression":
        case "ChainExpression":
        case "ParenthesizedExpression":
          child = p;
          continue;
        case "ConditionalExpression":
          if (p.test === child) return true;
          child = p;
          continue;
        case "SequenceExpression":
          if (p.expressions[p.expressions.length - 1] !== child) return true;
          child = p;
          continue;
        case "BinaryExpression":
        case "UnaryExpression":
        case "UpdateExpression":
        case "ExpressionStatement":
        case "IfStatement":
        case "WhileStatement":
        case "DoWhileStatement":
        case "ForStatement":
        case "SwitchStatement":
        case "SwitchCase":
          return true;
        case "TemplateLiteral":
          // A tag gets the template's values as they are.
          return ancestors[i - 1]?.type !== "TaggedTemplateExpression";
        case "AssignmentExpression":
          return p.left === child;
        default:
          return false;
      }
    }
    return false;
  };

  /** The global a member's object names (`Object`, `Class`), followed through the script's aliases; undefined for any other value. */
  const ownerOf = (member: MemberExpression, ctx: WalkContext): string | undefined => {
    const owner = globalName(member.object, ctx.scopes) ?? aliasedGlobalName(member.object, ctx.scopes);
    return owner === undefined ? undefined : stripGlobal(owner);
  };

  /**
   * A direct call of a definer that the analyzer reads fully: the names it defines are defined.
   * False when it cannot read the call: a spread argument, an owner that may be `Object`. A property
   * map or source that is not an object literal defines any name.
   */
  const readDefinerCall = (call: CallExpression, callee: MemberExpression, name: string, ctx: WalkContext): boolean => {
    if (call.arguments.some((arg) => arg.type === "SpreadElement")) return false;
    const [first, second] = call.arguments;
    const keyOf = (arg: AnyNode | undefined): string | undefined => (arg ? ctx.values.stringOf(arg) : undefined);
    const define = (key: string | undefined): void => {
      if (key !== undefined) assignedMembers.add(key);
      defines(key);
    };
    if (name === "__defineGetter__" || name === "__defineSetter__") {
      define(keyOf(first));
      return true;
    }
    const owner = ownerOf(callee, ctx);
    // A platform global named by one identifier (`Class.create()`) is not Object; a path
    // (`globalThis.Object`) or a value the analyzer cannot name may be.
    if (owner !== "Object") return owner !== undefined && !owner.includes(".") && !reachesDefiner(owner);
    if (name === "defineProperty") define(keyOf(second));
    else if (name === "setPrototypeOf" || name === "fromEntries") define(undefined);
    else {
      // Each key of a property map or source is a member: its value may be a descriptor of a function.
      for (const source of name === "create" ? call.arguments.slice(1, 2) : call.arguments.slice(1)) {
        if (source.type !== "ObjectExpression") define(undefined);
        else for (const p of source.properties) define(p.type === "Property" ? (p.computed ? ctx.values.stringOf(p.key) : propertyKey(p.key)) : undefined);
      }
    }
    return true;
  };

  /**
   * A member read or written: a direct call of a definer that the analyzer reads fully defines its
   * names. Any other reference to a definer (read as a value, aliased, `.call`, `.apply`, `.bind`, a
   * sequence's callee), any name that reaches one (`Reflect`, `.constructor`), `Object` taken as a
   * value and a key the analyzer cannot read, unless the value read is only data, may define any name.
   */
  const definerReference = (node: MemberExpression, ctx: WalkContext): void => {
    const fixed = staticPropertyName(node);
    const names = fixed !== undefined ? [fixed] : node.computed ? keyNames(node.property, ctx) : [];
    if (names === undefined) {
      if (!dataUse(node, ctx)) anyNameDefined = true;
      return;
    }
    const parent = ctx.parent;
    const call = parent?.type === "CallExpression" && unwrap(parent.callee) === node ? parent : undefined;
    for (const name of names) {
      if (name === "Object") {
        if (parent?.type !== "MemberExpression" || ctx.key !== "object") anyNameDefined = true;
      } else if (DEFINERS.has(name)) {
        if (!(names.length === 1 && call && readDefinerCall(call, node, name, ctx))) anyNameDefined = true;
      } else if (reachesDefiner(name)) anyNameDefined = true;
    }
  };

  /** A destructuring key reads a member: a key the analyzer cannot read, or one that may reach a definer, may define any name. */
  const visitPattern = (node: AnyNode, ctx: WalkContext): void => {
    if (node.type !== "ObjectPattern") return;
    for (const property of node.properties) {
      if (property.type !== "Property") continue;
      const names = property.computed ? keyNames(property.key, ctx) : [propertyKey(property.key)];
      if (!names || names.some(reachesDefiner)) anyNameDefined = true;
    }
  };

  /** Bindings used other than as a direct callee or a declaration: their functions may be called with any arguments. */
  const escapes = new Set<Binding>();
  /** The arguments of the `return`s of each function of the script (null: a bare `return`). */
  const returns = new Map<AnyNode, Array<AnyNode | null>>();
  /** A string of the script holds `javascript:`: only then are the other strings judged. */
  let scriptText = false;
  /** FIX-208: the script's first string literal that holds a line continuation, which the engine may keep as a line break. */
  let continued: AnyNode | undefined;

  const memberName = (member: AnyNode, ctx: WalkContext): string | undefined =>
    member.type === "MemberExpression" ? (staticPropertyName(member) ?? (member.computed ? ctx.values.stringOf(member.property) : undefined)) : undefined;

  /** A receiver a query method may be called on: anything but a plain value or an ECMAScript built-in. */
  const queryReceiver = (object: AnyNode, ctx: WalkContext): boolean => {
    const name = globalName(object, ctx.scopes) ?? aliasedGlobalName(object, ctx.scopes);
    if (name !== undefined && serverGlobal(stripGlobal(name).split(".")[0]!)?.id === "ecmascript") return false;
    return ctx.values.valueOf(object).some((v) => v.kind !== "Plain" && v.kind !== "Str");
  };

  const addSite = (
    arg: AnyNode | undefined,
    role: QueryRole,
    operator: string | undefined,
    what: string,
    table: string | undefined,
    unknownOperator = false,
    condition = true,
    platform?: PlatformCall,
  ): void => {
    if (!arg) return;
    const spread = arg.type === "SpreadElement";
    sites.push({
      arg: spread ? arg.argument : arg,
      role: spread ? "either" : role,
      ...(condition ? { condition: true as const } : {}),
      ...(condition && platform !== undefined ? { platform } : {}),
      ...(operator !== undefined && !spread ? { operator } : {}),
      ...(unknownOperator && !spread ? { unknownOperator: true as const } : {}),
      what: table ? `${what} on ${table}` : what,
      position: positionOf(arg),
      ...(table ? { table } : {}),
    });
  };

  /**
   * The arguments of a query method: a whole encoded query, or a value with the operator the call
   * names as a literal. Every argument of a method that adds a condition, on a record, a query or a
   * value the analyzer cannot type, is part of a condition the platform evaluates (FIX-156); those
   * of an ordering, a limit or another setting, or on an object of another class, are not.
   */
  const methodSites = (name: string, args: readonly AnyNode[], table: string | undefined, ctx: WalkContext, receiver: AnyNode | undefined): void => {
    const conditions = CONDITION_METHODS.has(name) && (receiver === undefined || conditionReceiver(receiver, ctx));
    const platform = platformGlobal(receiver, name, ctx);
    args.forEach((arg, i) => {
      if (i === 0 && (ENCODED_FIRST.has(name) || (ENCODED_ALONE.has(name) && args.length === 1))) {
        return addSite(arg, "query", undefined, `${name}()`, table, false, conditions, platform);
      }
      const named = args.length === 3 && i === 2 ? args[1] : name === "addHaving" && args.length === 4 && i === 3 ? args[2] : undefined;
      const operator = named && named.type !== "SpreadElement" ? ctx.values.stringOf(named) : undefined;
      addSite(arg, "value", operator, `${name}()`, table, named !== undefined && operator === undefined, conditions, platform);
    });
  };

  /**
   * A receiver whose conditions the platform evaluates: a record, a query, a value the analyzer
   * cannot type, or an instance of a class the catalogue does not show to lack conditions (a bulk
   * write's, an internal class's, a script include's), but not an ECMAScript object no catalogue
   * lists (`Reflect.get`) (FIX-156, review round 1).
   */
  const conditionReceiver = (receiver: AnyNode, ctx: WalkContext): boolean => {
    const name = globalName(unwrap(receiver), ctx.scopes) ?? aliasedGlobalName(unwrap(receiver), ctx.scopes);
    if (name !== undefined && ECMASCRIPT_OBJECTS.has(stripGlobal(name))) return false;
    return ctx.values
      .valueOf(receiver)
      .some(
        (v) =>
          v.kind === "GR" ||
          v.kind === "GQ" ||
          v.kind === "Unknown" ||
          (v.kind === "Class" && !CONDITIONLESS_CLASSES.has(stripGlobal(v.name))) ||
          mayBeOther(v),
      );
  };

  /**
   * The platform's own global a receiver is (`GlideProperties`, `GlideSession`), of a class that is
   * no record, aggregate, query, bulk write or filter, nor the system object: a method of it named
   * like a query's (`GlideProperties.get(name)` reads a property) adds no condition while the script
   * leaves that global and every member of the method's name alone, which only the finish knows
   * (FIX-156).
   */
  const platformGlobal = (receiver: AnyNode | undefined, method: string, ctx: WalkContext): PlatformCall | undefined => {
    if (receiver === undefined) return undefined;
    const name = globalName(unwrap(receiver), ctx.scopes) ?? aliasedGlobalName(unwrap(receiver), ctx.scopes);
    const bare = name === undefined ? undefined : stripGlobal(name);
    if (bare === undefined || CONDITION_CLASS_GLOBALS.has(bare)) return undefined;
    const group = serverGlobal(bare)?.id;
    return group === "platform" || group === "platform-internal" ? { global: bare, method } : undefined;
  };

  /**
   * Whether a call may set a record's sys_id: `setNewGuidValue`, a record's `setValue` or
   * `setDisplayValue` of `sys_id` or of a field the analyzer cannot name, the setter of an element
   * that may be `sys_id` (`gr.sys_id.setValue(v)`, `gr.getElement('sys_id').setValue(v)`), a
   * template applied, an encoded query applied unless it is known text that names no `sys_id`
   * (review round 2), one of them through `call` or `apply`, a call that writes members by a name it
   * takes (`Object.assign`, `Reflect.set`), or a method it cannot name (FIX-156, review round 1).
   */
  const setsSysId = (name: string | undefined, callee: MemberExpression, args: readonly AnyNode[], ctx: WalkContext): boolean => {
    if (name === undefined) return true;
    const owner = globalName(unwrap(callee.object), ctx.scopes) ?? aliasedGlobalName(unwrap(callee.object), ctx.scopes);
    if (owner !== undefined && MEMBER_WRITERS.has(`${stripGlobal(owner)}.${name}`)) return true;
    if (name === "__defineGetter__" || name === "__defineSetter__") return true;
    const inner = name === "call" || name === "apply" ? memberName(unwrap(callee.object), ctx) : undefined;
    if ((name === "call" || name === "apply") && unwrap(callee.object).type === "MemberExpression" && inner === undefined) return true;
    const method = inner ?? name;
    if (method === "setNewGuidValue" || method === "applyTemplate") return true;
    // An encoded query applied sets the fields it names: a sys_id unless it is known text that names none (review round 2).
    if (method === "applyEncodedQuery") {
      const query = inner === undefined ? args[0] : undefined;
      const text = query && query.type !== "SpreadElement" ? ctx.values.stringOf(query) : undefined;
      return text === undefined || /sys_id/i.test(text);
    }
    if (method !== "setValue" && method !== "setDisplayValue") return false;
    if (inner !== undefined) return true;
    const field = args[0];
    if (!field) return false;
    if (field.type === "SpreadElement") return true;
    // An element's own setter: the element may be `sys_id`, unless it is a known other field's.
    if (args.length < 2) {
      const values = ctx.values.valueOf(callee.object);
      return !(values.length > 0 && values.every((v) => v.kind === "Element" && v.path.length === 1 && v.field !== "sys_id" && !mayBeOther(v)));
    }
    const text = ctx.values.stringOf(field);
    return text === undefined || text === "sys_id";
  };

  const addCall = (call: CallLike, binding: Binding | undefined): void => {
    const list = binding && calls.get(binding);
    if (list) list.push(call);
    else if (binding) calls.set(binding, [call]);
  };

  /** `f.call(self, …)` and `f.apply(self, […])` of a function of the script, `arguments.callee(…)`: calls of the function. */
  const indirectCall = (node: CallExpression, callee: AnyNode, ctx: WalkContext): void => {
    if (callee.type !== "MemberExpression") return;
    const object = unwrap(callee.object);
    const name = staticPropertyName(callee);
    if (object.type === "Identifier" && object.name === "arguments" && !ctx.binding(object)) {
      const fn = argumentsOwner(ctx.ancestors);
      const key = name ?? (callee.computed ? ctx.values.stringOf(callee.property) : undefined);
      if (fn && (key === "callee" || key === undefined)) selfCalls.set(fn, [...(selfCalls.get(fn) ?? []), node]);
      return;
    }
    const binding = object.type === "Identifier" ? ctx.binding(object) : undefined;
    if (!binding || (name !== "call" && name !== "apply")) return;
    const list = node.arguments[1];
    if (name === "call") addCall({ arguments: node.arguments.slice(1) }, binding);
    else if (node.arguments.length <= 1) addCall({ arguments: [] }, binding);
    else if (list?.type === "ArrayExpression" && node.arguments.length === 2) addCall({ arguments: list.elements }, binding);
    else escapes.add(binding);
  };

  const visitCall = (node: CallExpression, ctx: WalkContext): void => {
    const before = sites.length;
    visitQueryCall(node, ctx);
    if (sites.length === before) runsOtherwise(node, ctx);
    // A javascript: the script spells through a decoder or a string method on literals is one of its strings (FIX-156, ruling A).
    const decoded = decodedOf(node, ctx) ?? methodTextOf(node, ctx);
    if (decoded) {
      spelledText(node, decoded.text);
      foldedTexts.set(node, decoded.text);
    }
    if (decoded && hasKeyword(decoded.text)) {
      scriptText = true;
      if (!insideString(ctx.parent)) roots.push(node);
    }
  };

  /**
   * The texts the script spells, by where they stand: its literals, patterns, templates' parts and
   * the folds' texts, which the never list reads at a condition whose argument holds them
   * (review round 2).
   */
  const spelled: Array<{ start: number; end: number; text: string }> = [];
  /** One fold budget for the script, and each call folded once, whichever reading reaches it (review round 3). */
  const budget = foldBudget();
  const decodedMemo = new WeakMap<CallExpression, ReturnType<typeof decoderCall> | null>();
  const decodedOf = (node: CallExpression, ctx: FoldContext): ReturnType<typeof decoderCall> => {
    const cached = decodedMemo.get(node);
    if (cached !== undefined) return cached ?? undefined;
    const folded = decoderCall(node, ctx, budget);
    decodedMemo.set(node, folded ?? null);
    return folded;
  };
  const methodMemo = new WeakMap<CallExpression, { name: string; text: string } | null>();
  const methodTextOf = (node: CallExpression, ctx: FoldContext): { name: string; text: string } | undefined => {
    const cached = methodMemo.get(node);
    if (cached !== undefined) return cached ?? undefined;
    const folded = stringMethodCall(node, ctx, budget);
    methodMemo.set(node, folded ?? null);
    return folded;
  };
  /** A `javascript:` value the script spells whose script runs to its text's end (review round 2). */
  let openValue = false;
  /**
   * The strings and decoded calls that spell such a value, in the script's order, and those that may spell the keyword
   * with the part next to them (review round 10's finding 3): FIX-156's step 6 reads what they go on in.
   */
  const openNodes: AnyNode[] = [];
  /** A string that may spell the keyword with the part next to it (finding 3). */
  let edgeValue = false;
  /** The strings and decoded calls that may spell part of the keyword with others (review round 13's finding 2), read at the finish. */
  const keywordNodes: Array<{ node: AnyNode; text: string }> = [];
  /**
   * What each decoded call gives, by B-018's fold (`call` and `apply` too): a text step 6 reads among a value's own
   * (review round 13's finding 3), where EXEC-UNMODELED's reader reads such a call as text it cannot tell.
   */
  const foldedTexts = new Map<AnyNode, string>();
  const spelledText = (node: AnyNode, text: string): void => {
    spelled.push({ start: node.start, end: node.end, text });
    if (!opensKeyword(text)) {
      keywordNodes.push({ node, text });
      return;
    }
    if (hasKeyword(text) && opensValueScript(text)) openValue = true;
    else edgeValue = true;
    if (node.type !== "TemplateElement") openNodes.push(node);
  };

  const visitQueryCall = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (callee.type === "Identifier") {
      addCall(node, ctx.binding(callee));
    } else if (callee.type === "FunctionExpression" || callee.type === "ArrowFunctionExpression") {
      iifes.set(callee, node);
    } else {
      indirectCall(node, callee, ctx);
    }

    const aggregate = ctx.values.implicitAggregate(node);
    if (aggregate) {
      addSite(aggregate.query, "query", undefined, "A4S.count()", tableOf(aggregate.record));
      // A count that may run something else than the helper is read as the call it is too (FIX-142).
      if (!aggregate.doubted) return;
    }
    if (callee.type !== "MemberExpression") return;
    const name = memberName(callee, ctx);
    if (setsSysId(name, callee, node.arguments, ctx)) sysIdSet = true;
    if (name === undefined) return;
    const owner = globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes);
    const global = owner === undefined ? undefined : stripGlobal(owner);
    const [first, second] = node.arguments;
    if (global === "GlideQuery" && name === "parse") {
      const table = first && first.type !== "SpreadElement" ? ctx.values.stringOf(first) : undefined;
      addSite(first, "value", undefined, "GlideQuery.parse()", table, false, false);
      addSite(second, "query", undefined, "GlideQuery.parse()", table);
      return;
    }
    // `GlideFilter.checkRecord(gr, query)` and the catalogue's other conditions (FIX-156); on a
    // receiver the analyzer cannot type, by the method's name.
    const queryArg =
      global !== undefined
        ? QUERY_ARG_METHODS.get(`${global}.${name}`)
        : ctx.values.valueOf(callee.object).some((v) => v.kind === "Unknown" || mayBeOther(v))
          ? QUERY_ARG_NAMES.get(name)
          : undefined;
    if (queryArg !== undefined) {
      conditionAt(node.arguments, queryArg, `${global ?? "…"}.${name}()`, first, ctx);
      return;
    }
    // `Reflect.construct(GlideFilter, [query])` (FIX-156).
    if (global === "Reflect" && name === "construct") {
      const built = first && first.type !== "SpreadElement" ? (globalName(first, ctx.scopes) ?? aliasedGlobalName(first, ctx.scopes)) : undefined;
      const at = built === undefined ? undefined : QUERY_ARG_CLASSES.get(stripGlobal(built));
      if (at === undefined || built === undefined) return;
      if (second?.type === "ArrayExpression") conditionAt(second.elements, at, `new ${stripGlobal(built)}()`, undefined, ctx);
      else addSite(second, "either", undefined, `new ${stripGlobal(built)}()`, undefined);
      return;
    }
    // `gr.addEncodedQuery.call(gr, q)`, `gr.addQuery.apply(gr, ['active', true])`.
    if (name === "call" || name === "apply") {
      const method = unwrap(callee.object);
      const inner = memberName(method, ctx);
      // `GlideFilter.checkRecord.call(null, gr, query)` (FIX-156).
      const owner = method.type === "MemberExpression" ? (globalName(method.object, ctx.scopes) ?? aliasedGlobalName(method.object, ctx.scopes)) : undefined;
      const at = owner === undefined || inner === undefined ? undefined : QUERY_ARG_METHODS.get(`${stripGlobal(owner)}.${inner}`);
      if (at !== undefined) {
        const what = `${stripGlobal(owner!)}.${inner}()`;
        if (name === "call") conditionAt(node.arguments.slice(1), at, what, node.arguments[1], ctx);
        else if (second?.type === "ArrayExpression") conditionAt(second.elements, at, what, second.elements[0] ?? undefined, ctx);
        else addSite(second, "either", undefined, what, undefined);
        return;
      }
      if (method.type !== "MemberExpression" || inner === undefined || !QUERY_METHODS.has(inner)) return;
      const self = first && first.type !== "SpreadElement" ? first : undefined;
      if (!queryReceiver(method.object, ctx) && !(self && queryReceiver(self, ctx))) return;
      const table = tableOf(ctx.values.valueOf(self ?? method.object));
      // The receiver is `self` where it may be a record, else the method's own object.
      const receiver = self && queryReceiver(self, ctx) ? self : method.object;
      if (name === "call") methodSites(inner, node.arguments.slice(1), table, ctx, receiver);
      else if (second?.type === "ArrayExpression") {
        methodSites(
          inner,
          second.elements.filter((e): e is NonNullable<typeof e> => e !== null),
          table,
          ctx,
          receiver,
        );
      } else {
        const condition = CONDITION_METHODS.has(inner) && conditionReceiver(receiver, ctx);
        addSite(second, "either", undefined, `${inner}()`, table, false, condition, platformGlobal(receiver, inner, ctx));
      }
      return;
    }
    if (QUERY_METHODS.has(name) && queryReceiver(callee.object, ctx)) {
      methodSites(name, node.arguments, tableOf(ctx.values.valueOf(callee.object)), ctx, callee.object);
    }
  };

  const visitNew = (node: NewExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (callee.type === "Identifier") addCall(node, ctx.binding(callee));
    const name = globalName(node.callee, ctx.scopes) ?? aliasedGlobalName(node.callee, ctx.scopes);
    const at = name === undefined ? undefined : QUERY_ARG_CLASSES.get(stripGlobal(name));
    if (at !== undefined) conditionAt(node.arguments, at, `new ${stripGlobal(name!)}()`, undefined, ctx);
  };

  /**
   * The condition at argument `index` of a call the catalogue names (FIX-156): a spread before or
   * at it hides it, so the spread's list is judged whole. `record`: the argument the condition is
   * checked against, whose table the finding carries.
   */
  const conditionAt = (args: ReadonlyArray<AnyNode | null>, index: number, what: string, record: AnyNode | null | undefined, ctx: WalkContext): void => {
    const table = record && record.type !== "SpreadElement" ? tableOf(ctx.values.valueOf(record)) : undefined;
    const spread = args.slice(0, index + 1).find((arg) => arg?.type === "SpreadElement");
    addSite(spread ?? args[index] ?? undefined, "query", undefined, what, table);
  };

  /** Query conditions the analyzer sees no argument for (a list it cannot read, a spread past a bound method's, an evaluator taken as a value): X in a script that spells a `javascript:` value, OD-47's info elsewhere (FIX-156, ruling A). */
  const unseen: Array<{ position: Position; what: string; table?: string; platform?: PlatformCall; params?: true }> = [];

  /**
   * A query method or a catalogued condition run otherwise than through a call of its member or
   * B-018's `call` and `apply` (FIX-156): through `Reflect.apply`, `bind`, or a variable that holds
   * it, as invocations.ts reads them. Its arguments are sites as a direct call's are; one the
   * analyzer does not see is text built at run time.
   */
  const runsOtherwise = (node: CallExpression, ctx: WalkContext): void => {
    for (const run of methodRuns(node, ctx)) {
      if (!run.detached) continue;
      const name = memberNameOf(run.member, ctx.values);
      if (name === undefined) continue;
      const owner = globalName(run.member.object, ctx.scopes) ?? aliasedGlobalName(run.member.object, ctx.scopes);
      const global = owner === undefined ? undefined : `${stripGlobal(owner)}.${name}`;
      // `A4S.count` and `GlideQuery.parse` run otherwise too: their query is the second argument (review round 1).
      const at = global === undefined ? undefined : global === "A4S.count" || global === "GlideQuery.parse" ? 1 : QUERY_ARG_METHODS.get(global);
      const receiver = run.on && queryReceiver(run.on, ctx) ? run.on : run.member.object;
      const what = `${name}()`;
      const table = tableOf(ctx.values.valueOf(receiver));
      const seen = run.args.every((arg) => arg !== undefined) && !run.cut;
      if (at !== undefined) {
        const arg = run.args[at];
        if (arg) conditionAt(run.args as ReadonlyArray<AnyNode | null>, at, `${stripGlobal(owner!)}.${what}`, run.args[0] ?? undefined, ctx);
        else unseen.push({ position: positionOf(run.at), what: `${stripGlobal(owner!)}.${what}` });
        continue;
      }
      if (!QUERY_METHODS.has(name) || !queryReceiver(receiver, ctx)) continue;
      const args = run.args.filter((arg): arg is AnyNode => arg !== undefined);
      if (seen) methodSites(name, args, table, ctx, receiver);
      else {
        const condition = CONDITION_METHODS.has(name) && conditionReceiver(receiver, ctx);
        const platform = platformGlobal(receiver, name, ctx);
        for (const arg of args) addSite(arg, "either", undefined, what, table, false, condition, platform);
        if (condition) unseen.push({ position: positionOf(run.at), what, ...(table ? { table } : {}), ...(platform !== undefined ? { platform } : {}) });
      }
    }
  };

  /** A string the script spells: its outermost node; a template under a tag is judged with its tag. */
  const visitString = (node: AnyNode, ctx: WalkContext): void => {
    if (node.type === "Literal") {
      const text = literalText(node);
      if (text === undefined) return;
      spelledText(node, text);
      if (hasKeyword(text)) scriptText = true;
      if (!continued && typeof node.raw === "string" && holdsLineContinuation(node.raw)) continued = node;
    } else if (node.type === "TemplateLiteral") {
      for (const quasi of node.quasis) {
        spelledText(quasi, quasi.value.raw);
        if (typeof quasi.value.cooked === "string" && quasi.value.cooked !== quasi.value.raw) spelledText(quasi, quasi.value.cooked);
      }
      if (node.quasis.some((q) => hasKeyword(q.value.raw) || (typeof q.value.cooked === "string" && hasKeyword(q.value.cooked)))) scriptText = true;
      if (ctx.parent?.type === "TaggedTemplateExpression") return;
    } else if (node.type === "BinaryExpression" && node.operator !== "+") {
      return;
    }
    if (insideString(ctx.parent)) return;
    // Joined literals can spell `javascript:` that no literal of theirs holds, and a value whose script runs to their end.
    if (node.type !== "Literal" && (!scriptText || !openValue)) {
      for (const value of ctx.values.valueOf(node)) {
        if (value.kind !== "Str" || !hasKeyword(value.value)) continue;
        scriptText = true;
        if (opensValueScript(value.value)) openValue = true;
      }
    }
    roots.push(node);
  };

  /** `arguments` of the function around it: literal-index reads are followed, `arguments[k] = v` writes its parameter, any other use stops following its parameters. */
  const visitArguments = (node: Identifier, ctx: WalkContext): void => {
    const ancestors = ctx.ancestors;
    const fn = argumentsOwner(ancestors);
    if (!fn) return;
    const parent = ctx.parent;
    if (parent?.type !== "MemberExpression" || ctx.key !== "object") {
      argumentsEscape.add(fn);
      argumentValues.set(node, fn);
      return;
    }
    const grand = ancestors[ancestors.length - 2];
    const write = memberWrite(parent, grand, ancestors[ancestors.length - 3]);
    const key = staticPropertyName(parent) ?? (parent.computed ? ctx.values.stringOf(parent.property) : undefined);
    const index = key !== undefined && /^(?:0|[1-9]\d{0,5})$/.test(key) ? Number(key) : undefined;
    if (index !== undefined && !write) {
      argumentReads.set(parent, { fn, index });
    } else if (index !== undefined && write?.value) {
      const writes = argumentWrites.get(fn) ?? new Map<number, AnyNode[]>();
      writes.set(index, [...(writes.get(index) ?? []), write.value]);
      argumentWrites.set(fn, writes);
    } else if (key === undefined && !write && joinedAsText(parent, grand)) {
      // `q += arguments[i]`: any argument. Taken another way it could be `callee`, a call the analyzer does not see.
      argumentReads.set(parent, { fn });
    } else if ((key === "callee" || key === undefined) && grand?.type === "CallExpression" && unwrap(grand.callee) === parent) {
      // A call of the function itself (indirectCall).
    } else if (write || key !== "length") {
      argumentsEscape.add(fn);
    }
  };

  const visitIdentifier = (node: AnyNode, ctx: WalkContext): void => {
    if (node.type !== "Identifier") return;
    const binding = ctx.binding(node);
    const parent = ctx.parent;
    if (!binding && node.name === "arguments" && isVariableName(parent, ctx.key)) return visitArguments(node, ctx);
    if (node.name !== "arguments" && reachesDefiner(node.name)) {
      // A member's name is read in visitMember, a key in visitObject, visitClassBody and visitPattern.
      const memberName = parent?.type === "MemberExpression" && ctx.key === "property" && !parent.computed;
      const key =
        ctx.key === "key" && (parent?.type === "Property" || parent?.type === "MethodDefinition" || parent?.type === "PropertyDefinition") && !parent.computed;
      // The global `Object` read for a member, called or constructed (`Object.keys(o)`, `new Object()`).
      const used =
        node.name === "Object" &&
        !binding &&
        ((parent?.type === "MemberExpression" && ctx.key === "object") ||
          ((parent?.type === "CallExpression" || parent?.type === "NewExpression") && ctx.key === "callee"));
      if (!memberName && !key && !used) anyNameDefined = true;
    }
    if (isVariableName(parent, ctx.key)) {
      if (!binding && UNREAD_CODE.has(node.name)) anyNameDefined = true;
      // `A4S` used other than to read one of its members, or bound by the script.
      if (node.name === "A4S" && (binding || parent?.type !== "MemberExpression" || ctx.key !== "object")) a4sTouched = true;
    }
    if (!binding || !parent) return;
    const key = ctx.key;
    if ((parent.type === "CallExpression" || parent.type === "NewExpression") && key === "callee") return;
    // `f.call(…)` and `f.apply(…)` are calls of `f` (indirectCall).
    const grand = ctx.ancestors[ctx.ancestors.length - 2];
    const method = parent.type === "MemberExpression" && key === "object" ? staticPropertyName(parent) : undefined;
    if ((method === "call" || method === "apply") && grand?.type === "CallExpression" && unwrap(grand.callee) === parent) return;
    if (parent.type === "VariableDeclarator" && key === "id") return;
    if ((parent.type === "FunctionDeclaration" || parent.type === "FunctionExpression") && key === "id") return;
    if (isFunction(parent) && key === "params") return;
    if (parent.type === "AssignmentExpression" && key === "left" && parent.operator === "=") return;
    escapes.add(binding);
  };

  return {
    name: "query-script",
    enter: {
      CallExpression: visitCall,
      NewExpression: visitNew,
      Literal: visitString,
      TemplateLiteral: visitString,
      TaggedTemplateExpression: visitString,
      BinaryExpression: visitString,
      Identifier: visitIdentifier,
      MemberExpression: visitMember,
      ObjectExpression: visitObject,
      ObjectPattern: visitPattern,
      ClassBody: visitClassBody,
      WithStatement() {
        anyNameDefined = true;
        withSeen = true;
      },
      ReturnStatement(node, ctx) {
        const fn = ctx.fn.node;
        if (fn.type === "Program") return;
        const list = returns.get(fn);
        if (list) list.push(node.argument ?? null);
        else returns.set(fn, [node.argument ?? null]);
      },
    },
    finish(ctx) {
      const reported = new Set<number>();
      /** One finding for each line and table, as each table needs its own approval (B-260). */
      const reportedOn = new Set<string>();
      /** A finding without a table stands: one approval lifts every other such finding. */
      let tableless = false;
      /** The queries' arguments a finding with a table is about. */
      const reportedArgs = new Set<AnyNode>();
      const report = (position: Position, message: string, table: string | undefined, fix: string): void => {
        const key = `${position.line}@${table ?? ""}`;
        if (reportedOn.has(key)) return;
        reportedOn.add(key);
        reported.add(position.line);
        if (!table) tableless = true;
        const finding: PolicyFinding = {
          rule: QUERY_SCRIPT_RULE,
          action: "block",
          resolve: "approve",
          line: position.line,
          column: position.column,
          snippet: ctx.source?.snippet(position.line, position.column) ?? "",
          message,
          fix,
          unlock: `--allow ${QUERY_SCRIPT_RULE}${table ? `:${table}` : ""}`,
          ...(table ? { table } : {}),
        };
        ctx.report(finding);
      };

      /** The binding a binding is an alias of (`var g = f;`): its only write gives it that binding's value. */
      const aliasOf = (binding: Binding): Binding | undefined => {
        const only = binding.definitions.length === 1 ? binding.definitions[0] : undefined;
        const value = (only?.kind === "init" || only?.kind === "assign") && only.value ? unwrap(only.value) : undefined;
        return value?.type === "Identifier" ? ctx.scopes.resolve(value) : undefined;
      };

      // The bindings that name each function of the script, for the arguments of its parameters,
      // aliases among them: a call through `g` of `var g = f;` is a call of `f`.
      const named = new Map<AnyNode, Binding[]>();
      const functionOf = new Map<Binding, AnyNode>();
      const name = (fn: AnyNode, binding: Binding): void => {
        const list = named.get(fn);
        if (list?.includes(binding)) return;
        if (list) list.push(binding);
        else named.set(fn, [binding]);
        functionOf.set(binding, fn);
      };
      for (const binding of ctx.scopes.bindings) {
        for (const d of binding.definitions) {
          const fn = d.kind === "function" ? d.node : (d.kind === "init" || d.kind === "assign") && d.value && isFunction(d.value) ? d.value : undefined;
          if (fn) name(fn, binding);
        }
      }
      for (let round = 0, changed = true; changed && round < MAX_QUERY_DEPTH; round++) {
        changed = false;
        for (const binding of ctx.scopes.bindings) {
          const target = functionOf.has(binding) ? undefined : aliasOf(binding);
          const fn = target && functionOf.get(target);
          if (fn) {
            name(fn, binding);
            changed = true;
          }
        }
      }
      /** The direct calls of a function of the script, and whether they are all its calls (the script uses it in no other way). */
      const callsOf = (fn: AnyNode): { list: CallLike[]; all: boolean } => {
        const bindings = named.get(fn) ?? [];
        const iife = iifes.get(fn);
        return {
          list: [...(iife ? [iife] : []), ...bindings.flatMap((b) => calls.get(b) ?? []), ...(selfCalls.get(fn) ?? [])],
          all: (bindings.length > 0 || iife !== undefined) && bindings.every((b) => b.definitions.length === 1 && !escapes.has(b)),
        };
      };
      /** The function a call runs, when the script defines it and calls it by its only name or right away. */
      const functionCalled = (call: CallExpression): AnyNode | undefined => {
        const callee = unwrap(call.callee);
        if (callee.type === "FunctionExpression" || callee.type === "ArrowFunctionExpression") return callee;
        if (callee.type !== "Identifier") return undefined;
        let binding = ctx.scopes.resolve(callee);
        for (let hops = 0; binding && hops < MAX_QUERY_DEPTH; hops++) {
          const only = binding.definitions.length === 1 ? binding.definitions[0] : undefined;
          if (only?.kind === "function") return only.node;
          if ((only?.kind === "init" || only?.kind === "assign") && only.value && isFunction(only.value)) return only.value;
          binding = aliasOf(binding);
        }
        return undefined;
      };

      /** Nodes a query position's strings were followed through: the strings judged there are not judged again. */
      const followed = new Set<AnyNode>();
      /**
       * Set while a string outside a query position is read for its judgment (the never list's
       * reading of a call's result there, the walk's twin of the text scan's step 4): what a call or
       * a construction gives is text built at run time that may hold its receiver's and arguments'
       * known texts. The strings around a value's script (`bodyJudge`'s spans) are read without it.
       */
      let givenBackRead = false;
      /** Bindings whose values were all marked in {@link followed}, or are being. */
      const followedBindings = new Set<Binding>();
      /** Marks the strings a whole value is made of as followed: every `javascript:` of theirs is in the value judged. */
      const markFollowed = (node: AnyNode, depth: number): void => {
        if (depth > MAX_QUERY_DEPTH || followed.has(node)) return;
        followed.add(node);
        const n = unwrap(node);
        if (n.type === "BinaryExpression" || n.type === "LogicalExpression") {
          markFollowed(n.left, depth);
          markFollowed(n.right, depth);
        } else if (n.type === "TemplateLiteral") {
          for (const sub of n.expressions) markFollowed(sub, depth);
        } else if (n.type === "ConditionalExpression") {
          markFollowed(n.consequent, depth);
          markFollowed(n.alternate, depth);
        } else if (n.type === "AssignmentExpression") {
          markFollowed(n.right, depth);
        } else if (n.type === "SequenceExpression") {
          markFollowed(n.expressions[n.expressions.length - 1]!, depth);
        } else if (n.type === "Identifier") {
          // Once a binding: a second walk finds each of its values marked, and one per read costs reads times values (FIX-329).
          const binding = ctx.scopes.resolve(n);
          if (!binding || depth >= MAX_QUERY_DEPTH || followedBindings.has(binding)) return;
          followedBindings.add(binding);
          for (const definition of binding.definitions) if (definition.value) markFollowed(definition.value, depth + 1);
        }
      };

      /** The strings of each binding, once; bindings and functions being followed are holes where they meet themselves. */
      const memo = new Map<Binding, Strings>();
      const pending = new Set<Binding | AnyNode>();

      /** `q = q + x + y`: the parts appended to `q`'s own value, or undefined when the value does not start with `q`. */
      const selfAppend = (value: AnyNode, binding: Binding): AnyNode[] | undefined => {
        const rest: AnyNode[] = [];
        let n = unwrap(value);
        while (n.type === "BinaryExpression" && n.operator === "+") {
          rest.unshift(n.right);
          n = unwrap(n.left);
        }
        return n.type === "Identifier" && rest.length > 0 && ctx.scopes.resolve(n) === binding ? rest : undefined;
      };

      const template = (quasi: TemplateLiteral, raw: boolean, sub: (node: AnyNode) => Strings): Strings => {
        const parts: Strings[] = [];
        quasi.quasis.forEach((element, i) => {
          const text = raw ? element.value.raw : element.value.cooked;
          parts.push(typeof text === "string" ? known(text) : hole());
          const expression = quasi.expressions[i];
          if (expression) parts.push(sub(expression));
        });
        return cat(parts);
      };

      const valueStrings = (value: Argument, depth: number): Strings =>
        value === "unknown" ? hole() : value === "missing" ? known("undefined") : stringsOf(value, true, depth + 1);

      /**
       * The strings a parameter or destructuring `pattern` gives `target` when it takes `value`: the
       * value itself, a default where the value may be undefined, the property of an object literal
       * or the element of a list literal; a hole for any other value.
       */
      const patternStrings = (pattern: Pattern, value: Argument, target: Identifier, depth: number): Strings => {
        if (value === "unknown") return hole();
        switch (pattern.type) {
          case "Identifier":
            return valueStrings(value, depth);
          case "AssignmentPattern":
            return alt([
              ...(value === "missing" ? [] : [patternStrings(pattern.left, value, target, depth)]),
              patternStrings(pattern.left, pattern.right, target, depth),
            ]);
          case "ObjectPattern": {
            const property = pattern.properties.find((p) => patternIdentifiers(p.type === "RestElement" ? p.argument : p.value).includes(target));
            const object = value === "missing" ? undefined : unwrap(value);
            const key = property && property.type !== "RestElement" && !property.computed ? propertyKey(property.key) : undefined;
            if (!property || property.type === "RestElement" || key === undefined || object?.type !== "ObjectExpression") return hole();
            return patternStrings(property.value, propertyValue(object, key), target, depth);
          }
          case "ArrayPattern": {
            const index = pattern.elements.findIndex((e) => e !== null && patternIdentifiers(e).includes(target));
            const element = pattern.elements[index];
            const list = value === "missing" ? undefined : unwrap(value);
            if (!element || element.type === "RestElement" || list?.type !== "ArrayExpression") return hole();
            return patternStrings(element, argumentAt(list.elements, index), target, depth);
          }
          default:
            return hole();
        }
      };

      /**
       * A parameter: what each direct call passes for it and, in a function that is not strict, what
       * `arguments[k] = v` writes to it; calls the analyzer does not see, or `arguments` passed
       * elsewhere, may give text built at run time besides.
       */
      const paramStrings = (d: Definition, depth: number): Strings => {
        const fn = d.node;
        if (!isFunction(fn)) return hole();
        const index = fn.params.findIndex((param) => patternIdentifiers(param).includes(d.target));
        const param = fn.params[index];
        if (!param) return hole();
        const { list, all } = callsOf(fn);
        const parts = list.map((call) => patternStrings(param, argumentAt(call.arguments, index), d.target, depth));
        if (param.type === "Identifier") for (const value of argumentWrites.get(fn)?.get(index) ?? []) parts.push(stringsOf(value, true, depth + 1));
        if (!all || argumentsEscape.has(fn)) parts.push(hole());
        return alt(parts);
      };

      /**
       * `arguments[k]`: a plain parameter `k`'s strings, or what each direct call passes at `k` and
       * what the function writes there; with no index, any argument of any call, write or parameter.
       */
      const argumentStrings = (fn: AnyNode, index: number | undefined, depth: number): Strings => {
        if (!isFunction(fn)) return hole();
        const param = index === undefined ? undefined : fn.params[index];
        const binding = param?.type === "Identifier" ? ctx.scopes.resolve(param) : undefined;
        if (binding) return bindingStrings(binding, depth + 1);
        const { list, all } = callsOf(fn);
        const parts: Strings[] = [];
        for (const call of list) {
          const args = index === undefined ? allArguments(call.arguments) : [argumentAt(call.arguments, index)];
          for (const arg of args) parts.push(valueStrings(arg, depth));
        }
        for (const [at, values] of argumentWrites.get(fn) ?? []) {
          if (index === undefined || at === index) for (const value of values) parts.push(stringsOf(value, true, depth + 1));
        }
        if (index === undefined) {
          for (const p of fn.params) {
            const b = p.type === "Identifier" ? ctx.scopes.resolve(p) : undefined;
            if (b?.definitions.some((def) => def.kind !== "param")) parts.push(bindingStrings(b, depth + 1));
          }
        }
        if (!all || argumentsEscape.has(fn)) parts.push(hole());
        return alt(parts);
      };

      /** A destructuring declaration or assignment: `var { q } = { q: '…' }`. */
      const declaredPatternStrings = (d: Definition, depth: number): Strings => {
        const node = d.node;
        if (node.type === "VariableDeclarator") return node.init ? patternStrings(node.id, node.init, d.target, depth) : hole();
        if (node.type === "AssignmentExpression" && node.operator === "=") return patternStrings(node.left as Pattern, node.right, d.target, depth);
        return hole();
      };

      const bindingStrings = (binding: Binding, depth: number): Strings => {
        const cached = memo.get(binding);
        if (cached) return cached;
        if (pending.has(binding)) return hole();
        pending.add(binding);
        const bases: Strings[] = [];
        const appends: Strings[] = [];
        for (const d of binding.definitions) {
          if ((d.kind === "init" || d.kind === "assign") && d.value) {
            const rest = selfAppend(d.value, binding);
            if (rest) appends.push(cat(rest.map((r) => stringsOf(r, true, depth + 1))));
            else bases.push(stringsOf(d.value, true, depth + 1));
          } else if (d.kind === "compound" && d.operator === "+=" && d.node.type === "AssignmentExpression") {
            appends.push(stringsOf(d.node.right, true, depth + 1));
          } else if (d.kind === "param") {
            bases.push(paramStrings(d, depth));
          } else if (d.kind === "pattern") {
            bases.push(declaredPatternStrings(d, depth));
          } else {
            bases.push(hole());
          }
        }
        pending.delete(binding);
        const base = bases.length ? alt(bases) : hole();
        const result = appends.length ? withAppends(base, alt(appends)) : base;
        memo.set(binding, result);
        return result;
      };

      /** The strings `node` may give, in order; `follow` goes through variables, parameters and calls (query positions only). */
      const stringsOf = (node: AnyNode, follow: boolean, depth: number): Strings => {
        // In a script with `with`, a part a bare name roots (a variable, a member of one, a run's
        // parameter, a call of a name) may be the `with` object's member, which holds any text:
        // text built at run time that may hold what the name holds (review round 3).
        if (follow && withSeen && bareRooted(node)) {
          const inner = readStrings(node, follow, depth);
          return { ...heldHole(knownTexts(inner)), overflow: inner.overflow, ...(inner.collapsed ? { collapsed: true } : {}) };
        }
        return readStrings(node, follow, depth);
      };
      /** A bare name roots the expression: its leftmost object, callee or tag is one. */
      const bareRooted = (node: AnyNode): boolean => {
        let n = unwrap(node);
        for (let hops = 0; hops < MAX_QUERY_DEPTH; hops++) {
          if (n.type === "Identifier") return true;
          if (n.type === "MemberExpression") n = unwrap(n.object);
          else if (n.type === "CallExpression" || n.type === "NewExpression") n = unwrap(n.callee);
          else if (n.type === "TaggedTemplateExpression") n = unwrap(n.tag);
          else return false;
        }
        return true;
      };
      const readStrings = (node: AnyNode, follow: boolean, depth: number): Strings => {
        if (depth > MAX_QUERY_DEPTH) return { ...hole(), overflow: true };
        // The value engine follows the names an expression holds, which `with` may shadow.
        const values = follow && withSeen ? [] : ctx.values.valueOf(node);
        if (values.length > 0 && values.every((v) => v.kind === "Str")) {
          if (follow) markFollowed(node, depth);
          return alt(values.map((v) => known((v as { value: string }).value)));
        }
        if (follow) followed.add(node);
        const sub = (child: AnyNode, next = depth): Strings => stringsOf(child, follow, next);
        const n = unwrap(node);
        switch (n.type) {
          // A number, a flag or null holds no script (FIX-156).
          case "Literal": {
            const text = literalText(n);
            return text === undefined ? safeHole() : known(text);
          }
          // Any operator but `+` gives a number or a flag (FIX-156).
          case "BinaryExpression":
            return n.operator === "+" ? cat([sub(n.left), sub(n.right)]) : safeHole();
          case "UnaryExpression":
          case "UpdateExpression":
            return safeHole();
          case "TemplateLiteral":
            return template(n, false, sub);
          // `String.raw` gives the raw text; another tag may use either.
          case "TaggedTemplateExpression": {
            const cooked = n.quasi.quasis.every((q) => typeof q.value.cooked === "string");
            return alt([template(n.quasi, true, sub), ...(cooked ? [template(n.quasi, false, sub)] : [])]);
          }
          case "ConditionalExpression":
            return alt([sub(n.consequent), sub(n.alternate)]);
          case "LogicalExpression":
            return alt([sub(n.left), sub(n.right)]);
          case "AssignmentExpression":
            return n.operator === "=" ? sub(n.right) : n.operator === "+=" ? cat([sub(n.left), sub(n.right)]) : hole();
          case "SequenceExpression":
            return sub(n.expressions[n.expressions.length - 1]!);
          // A list becomes its elements joined by `,` (`IN`).
          case "ArrayExpression":
            return cat(
              n.elements.flatMap((element, i) => [
                ...(i > 0 ? [known(",")] : []),
                element ? sub(element.type === "SpreadElement" ? element.argument : element, depth + 1) : known(""),
              ]),
            );
          // An empty object gives `[object Object]`, no script (FIX-156).
          case "ObjectExpression":
            if (n.properties.length === 0) return safeHole();
            return alt(n.properties.map((property) => sub(property.type === "Property" ? (property.value as AnyNode) : property.argument, depth + 1)));
          // A constructed value may give back its arguments' text: a record its table name.
          case "NewExpression": {
            if (!follow) return givenBackRead ? givenBack(n, depth) : hole();
            const texts = new Set<string>();
            let overflow = false;
            const inner: Strings[] = [];
            for (const arg of n.arguments) {
              const strings = stringsOf(arg.type === "SpreadElement" ? arg.argument : arg, true, depth + 1);
              overflow ||= strings.overflow;
              inner.push(strings);
              for (const text of knownTexts(strings)) texts.add(text);
            }
            // A date, a time, a record or a query gives no script as text; another object may, and so
            // may one of them built from text built at run time, which it may give back (FIX-156).
            const unknown = textlessClass(n) && !inner.some(holdsUnknown) ? {} : { unknown: true as const };
            return { seqs: [[{ hole: "any", texts: [...texts], ...unknown }]], loose: [...texts], overflow, ...collapsedOf(inner) };
          }
          case "Identifier": {
            // `arguments` as a value holds every argument: text built at run time that may hold their known texts.
            const owner = follow ? argumentValues.get(n) : undefined;
            if (owner) {
              const args = argumentStrings(owner, undefined, depth);
              return { seqs: [[{ hole: "any", texts: knownTexts(args) }]], loose: [], overflow: args.overflow, ...collapsedOf([args]) };
            }
            const binding = follow ? ctx.scopes.resolve(n) : undefined;
            // Inside `with` they may be the object's members, which hold any text (review round 2).
            if (!binding && NO_TEXT_GLOBALS.has(n.name) && !ctx.scopes.resolve(n) && !withSeen) return safeHole();
            if (!binding) return hole();
            // A list or an object the script changes after writing it holds what it adds (FIX-156).
            const added = containerChanges(binding, depth);
            return added ? cat([bindingStrings(binding, depth), added]) : bindingStrings(binding, depth);
          }
          case "MemberExpression": {
            const read = follow ? argumentReads.get(n) : undefined;
            if (read) return argumentStrings(read.fn, read.index, depth);
            const param = follow ? paramRead(n) : undefined;
            if (param !== undefined) return param;
            if (follow && ownSysId(n)) return safeHole();
            return (follow ? literalMember(n, depth) : undefined) ?? hole();
          }
          case "CallExpression": {
            // A decoder or a string method of the engine's on literals gives its text, while the
            // script replaces none of its names (ruling A), where the language's specification fixes
            // that text (review round 3). Any other fold, one read through the global object, or one
            // the script may have replaced, only raises: text built at run time that may hold its
            // text, which B-018 judges between such text (review round 2).
            const decoded = decodedOf(n, ctx);
            if (decoded) {
              const kept =
                decoded.exact &&
                !anyNameDefined &&
                !decoded.throughGlobal &&
                !decoded.name.split(".").some((name) => definedNames.has(name) || assignedMembers.has(name));
              return kept ? known(decoded.text) : heldHole([decoded.text]);
            }
            const evaluated = stringMethodOf(n, follow, depth);
            if (evaluated !== undefined) return evaluated.exact ? known(evaluated.text) : heldHole([evaluated.text]);
            const fn = follow ? functionCalled(n) : undefined;
            if (!fn) return follow ? builtBy(n, depth) : givenBackRead ? givenBack(n, depth) : hole();
            if (pending.has(fn)) return hole();
            pending.add(fn);
            const results = fn.type === "ArrowFunctionExpression" && fn.expression ? [fn.body] : (returns.get(fn) ?? []);
            const result = results.length ? alt(results.map((r) => (r ? sub(r, depth + 1) : hole()))) : hole();
            pending.delete(fn);
            return result;
          }
          default:
            return hole();
        }
      };

      /**
       * Whether a value is reached by a route the script leaves alone: no member on the way is one
       * the script assigns or defines, and `A4S`, the script's variables and the platform's records
       * give it (`new GlideRecord(…)`, `A4S.table(…)`, `r.getElement(…)`, `r.f.getRefRecord()`).
       */
      const routeTrusted = (node: AnyNode, depth: number): boolean => {
        if (depth > MAX_QUERY_DEPTH) return false;
        const n = unwrap(node);
        switch (n.type) {
          case "NewExpression":
            return true;
          case "MemberExpression": {
            const name = staticPropertyName(n) ?? (n.computed ? ctx.values.stringOf(n.property) : undefined);
            return name !== undefined && !assignedMembers.has(name) && !definedNames.has(name) && routeTrusted(n.object, depth + 1);
          }
          case "CallExpression":
          case "TaggedTemplateExpression": {
            const callee = calledMember(n);
            return callee !== undefined && routeTrusted(callee, depth + 1);
          }
          case "Identifier": {
            const binding = ctx.scopes.resolve(n);
            if (!binding) return true;
            return binding.definitions.every((d) => (d.kind === "init" || d.kind === "assign") && d.value !== undefined && routeTrusted(d.value, depth + 1));
          }
          default:
            return false;
        }
      };

      /**
       * A getter of a record or a field that gives field data: its name is one of RECORD_GETTERS that
       * nothing in the script can have defined, the script leaves `A4S` alone, and its receiver is a
       * record or a field reached by a route the script leaves alone.
       */
      const getterTrusted = (method: string, receiver: AnyNode): boolean => {
        if (!RECORD_GETTERS.has(method) || anyNameDefined || definedNames.has(method) || a4sTouched) return false;
        const values = ctx.values.valueOf(receiver);
        return values.length > 0 && values.every((v) => v.kind === "GR" || v.kind === "Element") && routeTrusted(receiver, 0);
      };

      /** What the never rule trusts of the script (FIX-110): nothing where the rule runs without it. */
      const trusts = (what: keyof DataTrust): boolean => config.trust?.()[what] === true;
      const keyOf = (member: MemberExpression): string | undefined =>
        staticPropertyName(member) ?? (member.computed ? ctx.values.stringOf(member.property) : undefined);

      /**
       * `A4S.params.x`: the text of `--file x` where the run has its files and the never rule trusts
       * the parameters while the script leaves `A4S` alone, `undefined` where it has none by that
       * name (FIX-156). Otherwise text built at run time that may hold any of the run's file texts,
       * as the never rule's unresolved names read every file: the trust decides whether the
       * parameter is known to be its file's text, never whether the files' texts are read, so a
       * `javascript:` value in them stays X and the never list reads it (the merge's review round
       * 7). Undefined: not a parameter.
       */
      const paramRead = (n: MemberExpression): Strings | undefined => {
        const object = unwrap(n.object);
        if (object.type !== "MemberExpression") return undefined;
        const root = unwrap(object.object);
        if (root.type !== "Identifier" || root.name !== "A4S" || ctx.scopes.resolve(root) || keyOf(object) !== "params") return undefined;
        const name = keyOf(n);
        const files = config.files;
        if (files === undefined) return hole();
        if (name !== undefined && !a4sTouched && trusts("params")) {
          return Object.prototype.hasOwnProperty.call(files, name) ? known(files[name]!) : known("undefined");
        }
        const texts = Object.values(files);
        return texts.length > 0 ? heldHole(texts) : hole();
      };

      /** A record's own `sys_id` field, which the platform gives a GUID, on a route the script leaves alone (FIX-156). */
      const ownSysId = (n: MemberExpression): boolean => {
        if (keyOf(n) !== "sys_id" || anyNameDefined || sysIdSet || !trusts("records")) return false;
        const values = ctx.values.valueOf(n);
        return values.length > 0 && values.every((v) => v.kind === "Element" && v.path.length === 1 && !mayBeOther(v)) && routeTrusted(n, 0);
      };

      /** A trusted getter (getterTrusted) that gives a number, a flag, or a record's own sys_id (FIX-156). */
      const idGetter = (method: string, call: CallExpression, receiver: AnyNode): boolean => {
        if (method !== "getUniqueValue" && method !== "getValue") return SAFE_GETTERS.has(method);
        if (sysIdSet || !trusts("records") || !ctx.values.valueOf(receiver).every((v) => v.kind === "GR" && !mayBeOther(v))) return false;
        if (method === "getUniqueValue") return call.arguments.length === 0;
        const field = call.arguments.length === 1 ? call.arguments[0] : undefined;
        return field !== undefined && field.type !== "SpreadElement" && ctx.values.stringOf(field) === "sys_id";
      };

      /** A call of an allow-listed helper of `javascript:` values (`gs.daysAgoStart(7)`), which gives a date or the user's ids, on the platform's own object (FIX-156). */
      const helperCall = (call: CallExpression): boolean => {
        const name = globalName(unwrap(call.callee), ctx.scopes);
        if (name === undefined || anyNameDefined || !trusts("calls")) return false;
        const bare = stripGlobal(name);
        const method = bare.split(".").pop()!;
        return HELPER_NAMES.has(bare) && !definedNames.has(method) && !assignedMembers.has(method);
      };

      /** No date class or record class is written by the script, nor any member the analyzer cannot name defined (FIX-156). */
      const classesKept = (): boolean => !anyNameDefined && trusts("records") && ![...TEXTLESS_CLASSES].some((name) => assignedMembers.has(name));

      /** `new GlideDateTime(…)`, `new GlideRecord(…)`: an object that gives no script as text (FIX-156). */
      const textlessClass = (n: NewExpression): boolean => {
        const name = globalName(unwrap(n.callee), ctx.scopes) ?? aliasedGlobalName(unwrap(n.callee), ctx.scopes);
        return name !== undefined && TEXTLESS_CLASSES.has(stripGlobal(name)) && classesKept() && !definedNames.has("toString") && !definedNames.has("valueOf");
      };

      /** A date's, a time's or a duration's getter that gives it as text (`gdt.getValue()`), on the platform's own class (FIX-156). */
      const dateGetter = (call: CallExpression): boolean => {
        const callee = unwrap(call.callee);
        const method = callee.type === "MemberExpression" ? staticPropertyName(callee) : undefined;
        if (callee.type !== "MemberExpression" || method === undefined || !DATE_GETTERS.has(method) || definedNames.has(method) || !classesKept()) return false;
        const values = ctx.values.valueOf(callee.object);
        return values.length > 0 && values.every((v) => v.kind === "Class" && DATE_CLASSES.has(v.name));
      };

      /** `String(x)`, `x.toString()`, `x.valueOf()`, `x.trim()`: a call that gives its input back as text, while nothing in the script can have replaced it (FIX-156). */
      const textKept = (call: CallExpression): boolean => {
        if (anyNameDefined) return false;
        const callee = unwrap(call.callee);
        if (callee.type === "Identifier") {
          const only = call.arguments.length === 1 ? call.arguments[0] : undefined;
          return callee.name === "String" && !ctx.scopes.resolve(callee) && trusts("calls") && only !== undefined && only.type !== "SpreadElement";
        }
        const method = callee.type === "MemberExpression" ? staticPropertyName(callee) : undefined;
        if (method === undefined || definedNames.has(method)) return false;
        // A list variable's `join`: its elements, and what the script adds to it (containerChanges), joined.
        if (method === "join" && callee.type === "MemberExpression" && call.arguments.length <= 1) {
          const object = unwrap(callee.object);
          const binding = object.type === "Identifier" ? ctx.scopes.resolve(object) : undefined;
          return (
            binding !== undefined &&
            binding.definitions.length > 0 &&
            binding.definitions.every((d) => d.value !== undefined && unwrap(d.value).type === "ArrayExpression")
          );
        }
        return TEXT_KEEPING.has(method) && call.arguments.length === 0;
      };

      /**
       * What a variable written with a list or an object literal gets after that (FIX-156): the
       * values a `push`, an `unshift` or a member write adds, and text built at run time where it is
       * used in another way (handed to a call, kept elsewhere, a method that may change it or hand it
       * to a callback). Undefined: no such variable, or nothing changes it. Its reads as text (a
       * query's argument, `+`, a template, `String`, a return) and B-018's list reads change nothing.
       */
      const changes = new Map<Binding, Strings | undefined>();
      let siteArgs: ReadonlySet<AnyNode> | undefined;
      const containerChanges = (binding: Binding, depth: number): Strings | undefined => {
        if (changes.has(binding)) return changes.get(binding);
        changes.set(binding, undefined);
        const literals = binding.definitions.flatMap((d) => (d.value ? [unwrap(d.value).type] : []));
        if (!literals.includes("ArrayExpression") && !literals.includes("ObjectExpression")) return undefined;
        const list = literals.includes("ArrayExpression");
        const parents = parentMap(ctx.program);
        const declarations = new Set<AnyNode>(binding.declarations);
        for (const d of binding.definitions) declarations.add(d.target);
        const added: AnyNode[] = [];
        let escapes = false;
        for (const ref of binding.references) {
          if (declarations.has(ref)) continue;
          const parent = parents.get(ref);
          const grand = parent ? parents.get(parent) : undefined;
          if (parent?.type === "MemberExpression" && parent.object === ref) {
            const name = keyOf(parent);
            const write = memberWrite(parent, grand, grand ? parents.get(grand) : undefined);
            const called = grand?.type === "CallExpression" && unwrap(grand.callee) === parent;
            if (write) {
              if (write.value) added.push(write.value);
              else escapes = true;
            } else if (called && name !== undefined && list && LIST_APPENDS.has(name)) {
              for (const arg of grand.arguments) added.push(arg.type === "SpreadElement" ? arg.argument : arg);
            } else if (called) {
              // A method that may change the value or hand it to a callback (`forEach`, `sort`, `splice`).
              if (name === undefined || !LIST_READS.has(name)) escapes = true;
            } else if (list && name !== "length" && !parent.computed) {
              // A list's method taken (`var add = ids.push`) or read through (`ids.push.apply(…)`).
              escapes = true;
            } else if (grand?.type === "MemberExpression" && grand.object === parent) {
              escapes = true;
            }
            continue;
          }
          // Read as text: a query's argument, a `+`, a template, `String(…)`, a returned value, a test.
          if (parent?.type === "BinaryExpression" || parent?.type === "TemplateLiteral" || parent?.type === "ReturnStatement" || parent?.type === "IfStatement")
            continue;
          if ((siteArgs ??= new Set(sites.map((site) => site.arg))).has(ref)) continue;
          if (parent?.type === "CallExpression" && parent.callee !== ref) {
            const callee = unwrap(parent.callee);
            if (callee.type === "Identifier" && callee.name === "String" && !ctx.scopes.resolve(callee)) continue;
          }
          escapes = true;
        }
        if (!escapes && added.length === 0) return undefined;
        const inner = added.map((value) => stringsOf(value, true, depth + 1));
        const texts = [...new Set(inner.flatMap(knownTexts))];
        const unknown = escapes || inner.some(holdsUnknown) ? { unknown: true as const } : {};
        const result: Strings = { seqs: [[{ hole: "any", texts, ...unknown }]], loose: texts, overflow: inner.some((x) => x.overflow) };
        changes.set(binding, result);
        return result;
      };

      /**
       * A member of a variable that only a list or an object literal writes and that nothing changes
       * after (containerChanges, FIX-156): a list's element, any of them where the index is not
       * known, or its length; an object's own property. Undefined for any other member.
       */
      const literalMember = (n: MemberExpression, depth: number): Strings | undefined => {
        const object = unwrap(n.object);
        const binding = object.type === "Identifier" ? ctx.scopes.resolve(object) : undefined;
        if (!binding || binding.definitions.length === 0) return undefined;
        const literals = binding.definitions.map((d) => ((d.kind === "init" || d.kind === "assign") && d.value ? unwrap(d.value) : undefined));
        if (literals.some((l) => l?.type !== "ArrayExpression" && l?.type !== "ObjectExpression") || containerChanges(binding, depth) !== undefined)
          return undefined;
        const key = keyOf(n);
        const parts: Strings[] = [];
        for (const literal of literals) {
          if (literal?.type === "ArrayExpression") {
            if (key === "length") return safeHole();
            if (key !== undefined && !/^(?:0|[1-9]\d{0,5})$/.test(key)) return undefined;
            const elements = key === undefined ? [...literal.elements.keys()] : [Number(key)];
            for (const i of elements) parts.push(valueStrings(argumentAt(literal.elements, i), depth));
            if (key === undefined) parts.push(known("undefined"));
          } else if (literal?.type === "ObjectExpression") {
            if (key === undefined) return undefined;
            parts.push(valueStrings(propertyValue(literal, key), depth));
          }
        }
        return parts.length > 0 ? alt(parts) : undefined;
      };

      /** A string for certain: a string literal, a template, a `+` with one, or a value the analyzer knows as strings. */
      const isString = (node: AnyNode): boolean => {
        const n = unwrap(node);
        if ((n.type === "Literal" && typeof n.value === "string") || n.type === "TemplateLiteral") return true;
        if (n.type === "BinaryExpression" && n.operator === "+" && (isString(n.left) || isString(n.right))) return true;
        const values = ctx.values.valueOf(node);
        return values.length > 0 && values.every((v) => v.kind === "Str");
      };

      /** The elements of a list literal joined by `separator`, as `join` gives them. */
      const joined = (elements: ReadonlyArray<AnyNode | null>, separator: Strings, depth: number): Strings =>
        cat(
          elements.flatMap((element, i) => {
            const item = !element
              ? known("")
              : element.type !== "SpreadElement"
                ? stringsOf(element, true, depth + 1)
                : unwrap(element.argument).type === "ArrayExpression"
                  ? joined((unwrap(element.argument) as { elements: ReadonlyArray<AnyNode | null> }).elements, separator, depth)
                  : hole();
            return i > 0 ? [separator, item] : [item];
          }),
        );

      /**
       * A call the analyzer does not evaluate otherwise: a record's method gives text built at run
       * time; a list literal's `join` and a string's `concat` give their parts in order; any other
       * call (`String`, `replace`) gives text built at run time that may hold the known texts of its
       * receiver and arguments anywhere, each judged between holes and cut at `,`, so the elements
       * of a list are judged one by one.
       */
      /** A string method of the engine's on a text the analyzer knows whole, with literal arguments, while the script replaces no method of that name (ruling A); once a call and reading. */
      const foldedMethods = [new WeakMap<CallExpression, Folded | null>(), new WeakMap<CallExpression, Folded | null>()];
      /** A value's whole known text, joined once a value (review round 4). */
      const wholeMemo = new WeakMap<Strings, string | undefined>();
      const stringMethodOf = (call: CallExpression, follow: boolean, depth: number): Folded | undefined => {
        const memo = foldedMethods[follow ? 1 : 0]!;
        const cached = memo.get(call);
        if (cached !== undefined) return cached ?? undefined;
        const folded = foldMethod(call, follow, depth);
        memo.set(call, folded ?? null);
        return folded;
      };
      const foldMethod = (call: CallExpression, follow: boolean, depth: number): Folded | undefined => {
        const callee = unwrap(call.callee);
        if (callee.type !== "MemberExpression" || anyNameDefined) return undefined;
        const name = keyOf(callee);
        if (name === undefined || !STRING_METHODS.has(name) || definedNames.has(name) || assignedMembers.has(name)) return undefined;
        const whole = (strings: Strings): string | undefined => {
          if (wholeMemo.has(strings)) return wholeMemo.get(strings);
          const seq = strings.seqs.length === 1 && strings.loose.length === 0 && !strings.overflow ? strings.seqs[0]! : undefined;
          const text =
            seq === undefined || !seq.every((piece) => "text" in piece)
              ? undefined
              : seq.length === 1
                ? (seq[0] as { text: string }).text
                : seq.map((piece) => (piece as { text: string }).text).join("");
          wholeMemo.set(strings, text);
          return text;
        };
        const text = whole(stringsOf(callee.object, follow, depth + 1));
        const args = text === undefined ? undefined : foldArguments(call.arguments, ctx, (node) => whole(stringsOf(node, follow, depth + 1)));
        return text === undefined || args === undefined ? undefined : foldStringMethod(text, name, args, budget);
      };

      /**
       * What a call or a construction outside a query position may give back: text built at run
       * time that may hold its receiver's and arguments' known texts, read as the string around it
       * is, so that the never list reads them by name where a value's script goes on with it, as the
       * text scan reads a call's literals (FIX-156's draft `walk-call-result-texts`, folded in).
       */
      const givenBack = (call: CallExpression | NewExpression, depth: number): Strings => {
        const callee = unwrap(call.callee);
        const parts = [...(call.type === "CallExpression" && callee.type === "MemberExpression" ? [callee.object] : []), ...call.arguments];
        const inner = parts.map((part) => stringsOf(part.type === "SpreadElement" ? part.argument : part, false, depth + 1));
        const texts = [...new Set(inner.flatMap((strings) => knownTexts(strings)))];
        return { ...heldHole(texts), overflow: inner.some((strings) => strings.overflow), ...collapsedOf(inner) };
      };

      const builtBy = (call: CallExpression, depth: number): Strings => {
        const callee = unwrap(call.callee);
        const method = callee.type === "MemberExpression" ? staticPropertyName(callee) : undefined;
        // A record's or a field's getter (`getValue('script')`) gives field data, never an argument's
        // text, while nothing in the script can have defined it (getterTrusted); a number, a flag or
        // the record's own sys_id holds no script (FIX-156).
        if (callee.type === "MemberExpression" && method !== undefined && getterTrusted(method, callee.object)) {
          return idGetter(method, call, callee.object) ? safeHole() : hole();
        }
        // An allow-listed helper holds no script only where no argument holds text built at run time,
        // which it may give back (review round 1).
        if (helperCall(call) && call.arguments.every((a) => a.type !== "SpreadElement" && !holdsUnknown(stringsOf(a, true, depth + 1)))) return safeHole();
        if (dateGetter(call)) return safeHole();
        const plain = call.arguments.every((a) => a.type !== "SpreadElement");
        if (callee.type === "MemberExpression" && method === "join" && plain && call.arguments.length <= 1) {
          const list = unwrap(callee.object);
          if (list.type === "ArrayExpression") {
            const separator = call.arguments[0] ? stringsOf(call.arguments[0], true, depth + 1) : known(",");
            return joined(list.elements, separator, depth);
          }
        }
        if (callee.type === "MemberExpression" && method === "concat" && plain && isString(callee.object)) {
          return cat([stringsOf(callee.object, true, depth + 1), ...call.arguments.map((a) => stringsOf(a, true, depth + 1))]);
        }
        const parts = [...(callee.type === "MemberExpression" ? [callee.object] : []), ...call.arguments];
        const texts = new Set<string>();
        let overflow = false;
        const inner: Strings[] = [];
        for (const part of parts) {
          const strings = stringsOf(part.type === "SpreadElement" ? part.argument : part, true, depth + 1);
          overflow ||= strings.overflow;
          inner.push(strings);
          for (const text of knownTexts(strings)) for (const item of text.split(",")) texts.add(item);
        }
        // Text built at run time the script did not spell, but where the call gives its own input
        // back as text (`String(x)`, `x.toString()`, `x.trim()`) of a value that holds none (FIX-156).
        const unknown = textKept(call) && !inner.some(holdsUnknown) ? {} : { unknown: true as const };
        return { seqs: [[{ hole: "any", texts: [...texts], ...unknown }]], loose: [...texts], overflow, ...collapsedOf(inner) };
      };

      const firstProblem = (strings: Strings, role: QueryRole, options: SequenceOptions): QueryScript | undefined => {
        for (const seq of strings.seqs) {
          const problem = sequenceProblem(seq, role, options);
          if (problem) return problem;
        }
        for (const text of strings.loose) {
          const problem = sequenceProblem([{ hole: "any" }, { text }, { hole: "any" }], role, options);
          if (problem) return problem;
        }
        return undefined;
      };

      // FIX-113: the never list judges the scripts of the `javascript:` values of every
      // alternative of a string this rule refuses, as code of the script (../query-body.ts).
      let judge: QueryBodyJudge | undefined;
      const bodyJudge = (): QueryBodyJudge => {
        if (judge) return judge;
        const source = ctx.source;
        const spans = source
          ? roots.flatMap((root) => {
              const texts = knownTexts(stringsOf(root, false, 0));
              return texts.some(hasKeyword) ? [{ start: root.start, end: root.end, texts }] : [];
            })
          : [];
        let words: Set<string> | undefined;
        return (judge = queryBodyJudge({
          rules: { values: queryScriptRule, growth: queryGrowthRule },
          ...(config.nested ? { nested: config.nested } : {}),
          ...(source ? { script: aroundText(source.text, spans) } : {}),
          // The words of the whole script count as each value's script's own: what it spells, comments too. Read for the
          // first value's script the judge reads, as most scripts have none (FIX-317).
          get words() {
            return (words ??= new Set([...(config.nested?.words ?? []), ...programWords(ctx), ...(source ? textWords(source.text) : [])]));
          },
          // Refused whatever its line: none known is line 1.
          ...(continued ? { continued: source?.positionAt(continued.start).line ?? continued.loc?.start.line ?? 1 } : {}),
          ...(config.files ? { files: config.files } : {}),
          ...(config.frame ? { frame: true } : {}),
          ...(config.raw ? { raw: true } : {}),
          ...(config.trust ? { trust: config.trust } : {}),
          ...(config.knowledge ? { knowledge: config.knowledge } : {}),
          ...(config.rollback ? { rollback: true } : {}),
          ...(config.unread ? { unread: config.unread } : {}),
        }));
      };
      const neverReported = new Set<string>();
      // One finding of a rule on a line, a write's once for each table (../query-body.ts `bodyFindingKey`).
      const reportOnce = (finding: Finding): void => {
        const key = bodyFindingKey(finding);
        if (neverReported.has(key)) return;
        neverReported.add(key);
        ctx.report(finding);
      };
      const siteAt = (position: Position): QuerySite => ({ ...position, snippet: ctx.source?.snippet(position.line, position.column) ?? "" });
      const dynamicFilter = (site: Site): void => {
        const { line, column } = site.position;
        const key = `${DYNAMIC_FILTER_RULE}@${line}`;
        if (neverReported.has(key)) return;
        neverReported.add(key);
        ctx.report({
          rule: DYNAMIC_FILTER_RULE,
          action: "info",
          resolve: "fix",
          line,
          column,
          snippet: ctx.source?.snippet(line, column) ?? "",
          message:
            `${site.what} names a dynamic filter (the DYNAMIC operator), whose script the instance runs when the query runs; ` +
            "the analyzer does not see what that script does, as with a script include's call.",
        });
      };
      const judgeBodies = (strings: Strings, role: QueryRole, operator: string | null | undefined, options: SequenceOptions, position: Position): void => {
        const site = siteAt(position);
        // Past B-018's bounds the order of the string's parts was not followed: a value's script may
        // go on into another part, which the never list cannot read with it (review round 1).
        if (strings.collapsed) {
          const what = `The analyzer stopped following the parts of a string that holds javascript: in order (more than ${MAX_QUERY_ALTERNATIVES} alternatives or ${MAX_PIECES} parts)`;
          reportOnce(bodyJudge().unfollowed(site, what));
        }
        const alternatives = [...strings.seqs, ...strings.loose.map((text): QueryPiece[] => [{ hole: "any" }, { text }, { hole: "any" }])];
        for (const seq of alternatives) {
          if (!sequenceProblem(seq, role, options)) continue;
          const runs = joinPieces(seq);
          const parts = runs.every((run) => "text" in run)
            ? [queryBodies(runs.map((run) => (run as { text: string }).text).join(""), role, operator)]
            : runs.flatMap((run, i) => {
                if (!("text" in run)) return [];
                const after = runs[i + 1];
                return [queryBodies(run.text, role, operator, after && "hole" in after ? after.hole : undefined)];
              });
          for (const bodies of parts) for (const finding of bodyJudge().judge(bodies, site)) reportOnce(finding);
        }
        // FIX-156: a script that text built at run time goes on with is read whole.
        for (const script of runtimeScripts(strings, role, operator, false)) {
          if (script.some(unknownPiece)) runtimeValue();
          for (const finding of bodyJudge().runtime(script, site, true)) reportOnce(finding);
        }
      };

      /**
       * The scripts of `strings` that text built at run time is part of (FIX-156): from each
       * `javascript:` value's script that such text goes on with, and, at a condition
       * (`keywordAtRunTime`), from each text built at run time the script did not spell, which may
       * hold a `javascript:`, through the known parts after it to where the script ends.
       */
      const runtimeScripts = (strings: Strings, role: QueryRole, operator: string | null | undefined, keywordAtRunTime: boolean): QueryPiece[][] => {
        const out: QueryPiece[][] = [];
        const rest = (runs: readonly QueryPiece[], from: number): QueryPiece[] => {
          const pieces: QueryPiece[] = [];
          for (let k = from; k < runs.length; k++) {
            const run = runs[k]!;
            if (!("text" in run)) {
              pieces.push(run);
              continue;
            }
            const next = scriptContinuation(run.text, role, operator);
            pieces.push({ text: next.text });
            if (next.ended) break;
          }
          return pieces;
        };
        for (const seq of strings.seqs) {
          const runs = joinPieces(seq);
          runs.forEach((run, i) => {
            const next = runs[i + 1];
            if (!next) return;
            if ("text" in run) {
              if (!("hole" in next)) return;
              for (const body of queryBodies(run.text, role, operator, next.hole) ?? []) if (body.open) out.push([{ text: body.body }, ...rest(runs, i + 1)]);
            } else if (keywordAtRunTime && run.unknown) {
              out.push([run, ...rest(runs, i + 1)]);
            }
          });
        }
        return out;
      };

      const unverifiedSites: Array<{ position: Position; what: string; table?: string }> = [];
      /** A `javascript:` value's script that text built at run time continues: the never list then trusts none of the script's code (review round 1, index.ts). */
      const runtimeValue = (): void => {
        if (config.runtime) config.runtime.values = true;
      };
      // So may any javascript: value the script spells, or a --file text holds, whose script runs to
      // its text's end, other than one allow-listed helper call, wherever the text goes: into a
      // variable that grows, a list joined, a call's argument, code the analyzer does not see
      // (review round 2).
      if (openValue || Object.values(config.files ?? {}).some(opensValueScript)) runtimeValue();
      // A platform global the script leaves alone; one it may replace (a member of its name or of the
      // method's written or defined anywhere, a name the analyzer cannot read, `with`) may be a record,
      // or its method a condition's (review round 1).
      const platformKept = (platform: PlatformCall | undefined): boolean =>
        platform !== undefined && !anyNameDefined && ![platform.global, platform.method].some((name) => assignedMembers.has(name) || definedNames.has(name));
      const judgedSites = sites.map((site) => {
        const strings = stringsOf(site.arg, true, 0);
        const condition = site.condition === true && !platformKept(site.platform);
        return { site, strings, condition, unknown: condition && holdsUnknown(strings) };
      });
      // Each text the script spells, a function's inside an argument included (review round 2), goes
      // to the innermost condition with text built at run time whose argument holds it, so the never
      // list reads it once however deep such conditions nest (review round 4).
      const spelledAt = new Map<Site, string[]>();
      {
        const open: Site[] = [];
        const order = judgedSites
          .filter((r) => r.unknown)
          .map((r) => r.site)
          .sort((a, b) => a.arg.start - b.arg.start || b.arg.end - a.arg.end);
        let next = 0;
        for (const entry of [...spelled].sort((a, b) => a.start - b.start)) {
          while (next < order.length && order[next]!.arg.start <= entry.start) {
            const site = order[next++]!;
            while (open.length > 0 && open[open.length - 1]!.arg.end <= site.arg.start) open.pop();
            open.push(site);
          }
          // Arguments and texts are nodes, so one that ends before the text does holds none after it.
          while (open.length > 0 && open[open.length - 1]!.arg.end < entry.end) open.pop();
          const site = open[open.length - 1];
          if (site === undefined) continue;
          const texts = spelledAt.get(site);
          if (texts) texts.push(entry.text);
          else spelledAt.set(site, [entry.text]);
        }
      }
      const knownMemo = new WeakMap<Strings, string[]>();
      /** A value's known texts, one list a value, so that the never list reads a value many conditions get once. */
      const knownOf = (strings: Strings): string[] => {
        let texts = knownMemo.get(strings);
        if (!texts) knownMemo.set(strings, (texts = knownTexts(strings)));
        return texts;
      };
      /**
       * Whether a value is read at a condition in a role, with an operator, for the first time, and
       * whether it names a dynamic filter there: worked out once, so that a value many conditions get
       * (a variable's) is read once (review round 4).
       */
      const conditionReads = new WeakMap<Strings, Map<string, boolean>>();
      const firstRead = (strings: Strings, role: QueryRole, operator: string | null | undefined): { first: boolean; dynamic: boolean } => {
        const key = `${role}\0${operator === undefined ? "u" : operator === null ? "n" : `s${operator}`}`;
        let byKey = conditionReads.get(strings);
        if (!byKey) conditionReads.set(strings, (byKey = new Map()));
        const dynamic = byKey.get(key);
        if (dynamic !== undefined) return { first: false, dynamic };
        const named = knownOf(strings).some((text) => dynamicFilters(text, role, operator).length > 0);
        byKey.set(key, named);
        return { first: true, dynamic: named };
      };
      for (const { site, strings, condition, unknown } of judgedSites) {
        const options = { ...(site.operator !== undefined ? { operator: site.operator } : {}), boundaries: true };
        const operator = site.unknownOperator ? null : site.operator;
        const problem = firstProblem(strings, site.role, options);
        if (site.table && (problem || strings.overflow)) reportedArgs.add(unwrap(site.arg));
        if (problem) {
          report(
            site.position,
            `${site.what} gets ${quoted(problem)}, which does not pass (${problem.problem}): ${QUERY_SCRIPT_WHY}.`,
            site.table,
            fixFor(problem),
          );
          judgeBodies(strings, site.role, operator, options, site.position);
        } else if (strings.overflow) {
          // Past the bound even the parts of a `javascript:` split across the calls are not seen.
          report(
            site.position,
            `${site.what} gets a value the analyzer cannot follow through more than ${MAX_QUERY_DEPTH} variables, parameters, calls or nested lists, ` +
              `so it cannot tell whether it holds a javascript: value; one ${QUERY_SCRIPT_WHY.replace(/^it /, "")}.`,
            site.table,
            OVERFLOW_FIX,
          );
        } else if (unknown) {
          // FIX-156 (ruling A): text built at run time that no javascript: value the script spells
          // runs into (B-018 judges those above) is OD-47's info: it may be a javascript: value
          // itself, which the analyzer cannot see. Reported after the strings, so that a string's
          // own refusal on the line stands.
          unverifiedSites.push(site);
        }
        // FIX-156: such text may also start a javascript: value whose script goes on into the known text after it.
        const reading = condition ? firstRead(strings, site.role, operator) : undefined;
        if (reading?.first && !strings.collapsed) {
          for (const script of runtimeScripts(strings, site.role, operator, true)) {
            if (script.length > 1) for (const finding of bodyJudge().runtime(script, siteAt(site.position), false)) reportOnce(finding);
          }
        }
        // And the never list reads every known text of the condition by name, in any order and
        // whatever B-018's bounds (review round 1), with every text the condition's expression
        // spells, a function's inside it included (review round 2), each once (review round 4).
        if (unknown) for (const finding of bodyJudge().names([knownOf(strings), spelledAt.get(site) ?? []], siteAt(site.position))) reportOnce(finding);
        // FIX-156: a dynamic filter runs a script the instance keeps, as a script include's call does.
        if (reading && (dynamicOperator(operator) || reading.dynamic)) {
          dynamicFilter(site);
        }
        // Past the depth bound, in a script that holds javascript:, the value may hold a script the
        // never list does not see: refused as past the other bounds (review round 2).
        if (strings.overflow && scriptText) {
          const what = `The analyzer stopped following the value ${site.what} gets past ${MAX_QUERY_DEPTH} variables, parameters, calls or nested lists, in a script that holds javascript:`;
          reportOnce(bodyJudge().unfollowed(siteAt(site.position), what));
        }
      }

      let parentMemo: ReadonlyMap<AnyNode, AnyNode> | undefined;
      const parentsOf = (): ReadonlyMap<AnyNode, AnyNode> => (parentMemo ??= parentMap(ctx.program));
      for (const root of scriptText ? roots : []) {
        // A string judged at a query is judged again only where a finding with a table is about it and another use of it is
        // none such: that table's approval is not the other use's (B-260).
        if (followed.has(root) && (tableless || reportedArgs.size === 0 || (!anyNameDefined && onlyReportedUses(root, reportedArgs, ctx, parentsOf()))))
          continue;
        givenBackRead = true;
        let strings: Strings;
        try {
          strings = stringsOf(root, false, 0);
        } finally {
          givenBackRead = false;
        }
        const problem = firstProblem(strings, "either", { blank: true });
        if (!problem) continue;
        report(
          positionOf(root),
          `A string holds ${quoted(problem)}, which does not pass (${problem.problem}); if it reaches a query, ${QUERY_SCRIPT_WHY}.`,
          undefined,
          fixFor(problem),
        );
        judgeBodies(strings, "either", undefined, { blank: true }, positionOf(root));
        // Past the depth bound, what a call gives may hold a script's text the never list does not see.
        if (strings.overflow) {
          const what = `The analyzer stopped following what the calls a string's javascript: value goes on into give, past ${MAX_QUERY_DEPTH} calls or nested lists`;
          reportOnce(bodyJudge().unfollowed(siteAt(positionOf(root)), what));
        }
      }
      for (const call of unseen) {
        if (platformKept(call.platform)) continue;
        if (call.params && !a4sTouched && config.trust?.().params === true) continue;
        // Arguments the analyzer does not see may be a javascript: value the script spells (ruling A).
        if (!scriptText) {
          unverifiedSites.push(call);
          continue;
        }
        report(
          call.position,
          `${call.what} gets arguments the analyzer does not see (a list it cannot read, a spread, a call of it the analyzer does not read), ` +
            `in a script that spells a javascript: value, which they may hold; ${QUERY_SCRIPT_WHY}.`,
          call.table,
          RUNTIME_FIX,
        );
      }
      const unverified = new Set<number>();
      for (const site of unverifiedSites) {
        if (unverified.has(site.position.line) || reported.has(site.position.line)) continue;
        unverified.add(site.position.line);
        ctx.report({
          rule: QUERY_RUNTIME_RULE,
          action: "info",
          resolve: "fix",
          line: site.position.line,
          column: site.position.column,
          snippet: ctx.source?.snippet(site.position.line, site.position.column) ?? "",
          message:
            `${site.what} gets a part built at run time (a value read at run time, a call's result, a parameter of a function whose calls the analyzer does not see), ` +
            "which may be a javascript: value: the instance runs such a value's script when the query runs, and the analyzer cannot see it, so the answer is unverified. " +
            "Build the condition from literals, or pass text you do not trust as a --file.",
          ...(site.table ? { table: site.table } : {}),
        });
      }

      // FIX-156's step 6: what the script goes on with after a value's script that runs to its string's end, read with
      // EXEC-UNMODELED's one reader once that rule has read the script (queryGrowthRule), wherever the value stands. And
      // its fold of FIX-NEW-file-value-continued (OD-77 E17-Q1, the lane lead's call of 03:25, 2026-12-18): the same
      // reading of a `--file` text's value whose script runs to the text's end, where the script appends to or joins what
      // a read of the run's parameters gives, which is X there.
      // Review round 13's finding 2: where the script's texts, its `--file` texts too, may spell `javascript:` across parts,
      // however few of its characters each holds, a text that may start or complete it so is a seed too, as an edge is; a
      // `--file` text so is one of the fold's.
      const fileTexts = Object.values(config.files ?? {});
      const chains = keywordChains([...spelled.map((entry) => entry.text), ...fileTexts]);
      const chainNodes = chains ? keywordNodes.filter((entry) => chainsAt(chains, entry.text)).map((entry) => entry.node) : [];
      for (const node of chainNodes) if (node.type !== "TemplateElement") openNodes.push(node);
      const openFiles = fileTexts.filter((text) => opensValueScript(text) || (chains !== undefined && chainsAt(chains, text)));
      if (config.growth && (openValue || edgeValue || chainNodes.length > 0 || openFiles.length > 0)) {
        config.growth.run = (reader, finishCtx) => {
          if (!reader.read || !reader.values) return;
          const read = reader.read;
          // The open strings: the literals and decoded calls that spell one, and the other strings whose value does.
          const open = new Set(openNodes);
          for (const root of roots) {
            if (open.has(root) || root.type === "Literal") continue;
            if (ctx.values.valueOf(root).some((value) => value.kind === "Str" && opensValueScript(value.value))) open.add(root);
          }
          const seeds = [...open].sort((a, b) => a.start - b.start).map((node) => ({ name: read(node), site: siteAt(positionOf(node)) }));
          // The reads of the run's parameters (the fold): `A4S.params` and its members, and `A4S` itself handed on whole.
          const parents = parentMap(finishCtx.program);
          const wrapper = (node: AnyNode): boolean => node.type === "Identifier" && node.name === "A4S" && !finishCtx.scopes.resolve(node);
          const parameterRead = (node: AnyNode): boolean => {
            if (node.type === "MemberExpression") return wrapper(unwrap(node.object)) && [undefined, "params"].includes(keyOf(node));
            if (!wrapper(node)) return false;
            const parent = parents.get(node);
            return parent?.type !== "MemberExpression" || unwrap(parent.object) !== node;
          };
          const reads: AnyNode[] = [];
          const joining = (node: AnyNode): boolean => {
            if (node.type === "AssignmentExpression") return node.operator === "+=";
            if (node.type === "BinaryExpression") return node.operator === "+";
            if (node.type === "TemplateLiteral" || node.type === "TaggedTemplateExpression") return true;
            const callee = node.type === "CallExpression" ? unwrap(node.callee) : undefined;
            return callee?.type === "MemberExpression" && JOINING_METHODS.has(keyOf(callee) ?? "");
          };
          if (seeds.length === 0 && chainNodes.length === 0 && openFiles.length === 0) return;
          // A value written to a variable or a member is read through its target, whose reading holds each write of it
          // (`q += x`, `q = q + x`, `o.q += x`): read alone, a write that holds its target would append twice.
          const targetOf = new Map<AnyNode, AnyNode>();
          const nodes: AnyNode[] = [finishCtx.program];
          while (nodes.length > 0) {
            const at = nodes.pop()!;
            if (at.type === "AssignmentExpression" && (at.left.type === "Identifier" || at.left.type === "MemberExpression")) {
              targetOf.set(at, at.left);
              targetOf.set(unwrap(at.right), at.left);
            } else if (at.type === "VariableDeclarator" && at.init && at.id.type === "Identifier") targetOf.set(unwrap(at.init), at.id);
            if (openFiles.length > 0 && parameterRead(at)) reads.push(at);
            for (const child of childrenOf(at)) nodes.push(child.node);
          }
          // Each value once, with the expressions whose texts the never list reads by name besides: its own, and its writes';
          // `joined` where one of them appends or joins (`+=`, `+`, a template, `concat`, `join`, `reduce`).
          const values = new Map<SpelledName, { node: AnyNode; nodes: AnyNode[]; writes: AnyNode[]; joined: boolean }>();
          for (const node of reader.values()) {
            const at = unwrap(node);
            const target = targetOf.get(at);
            const name = read(target ?? at);
            const value = values.get(name) ?? { node: target ?? at, nodes: [], writes: [], joined: false };
            values.set(name, value);
            value.nodes.push(target ?? at);
            if (target) value.writes.push(at.type === "AssignmentExpression" ? at.right : at);
            value.joined ||= joining(at);
          }
          const growthValues = (visited: WeakSet<object>): GrowthValue[] =>
            [...values].map(([name, value]) => ({
              name,
              texts: () => expressionTexts([value.node, ...value.writes], finishCtx, visited, foldedTexts),
              whole: usedWhole(value.node, finishCtx, parents),
            }));
          // B-018's refusal where what a seed's value goes on with does not pass (review round 10's finding 5: a value
          // whose own script is blank passes alone). It names no table, so one a script is enough; a finding with a
          // table stands for a value only where each use of the value is a query's argument reported so (B-260).
          const flagWith = (site: QuerySite, message: string, fix: string): void => {
            if (!tableless) report(site, message, undefined, fix);
          };
          const usesReported = new Map<SpelledName, boolean>();
          const flag = (site: QuerySite, problem: QueryScript, name: SpelledName): void => {
            if (tableless) return;
            let covered = usesReported.get(name);
            if (covered === undefined) {
              const nodes = values.get(name)?.nodes ?? [];
              covered = nodes.length > 0 && !anyNameDefined && nodes.every((node) => onlyReportedUses(node, reportedArgs, finishCtx, parents));
              usesReported.set(name, covered);
            }
            if (covered) return;
            flagWith(
              site,
              `The script goes on with a javascript: value's script that runs to the end of its string, into ${quoted(problem)}, ` +
                `which does not pass (${problem.problem}): ${QUERY_SCRIPT_WHY}.`,
              fixFor(problem),
            );
          };
          // Review round 10's finding 4: a seed in a list or an object whose holder the script fills or joins by a route
          // EXEC-UNMODELED's reader does not follow may go on with any text of the script: every literal of it is read as
          // a known part after text built at run time, as the text scan reads it. FIX-292 builds the routes precisely.
          const routed = [...open].find((node) => unfollowedRoute(node, finishCtx, parents));
          // The seeds the script adds to a variable's list once, by the list's element: an element of the list literal a
          // declaration or an assignment gives the variable (each run of it makes another list), and what a fill outside
          // any loop or function puts in it (`push`, `unshift`, `splice`, an element written). There each is no text after
          // itself (value-growth.ts), where nothing else the list takes gives it.
          const onceOf = (nodes: Iterable<AnyNode>): Map<SpelledName, Set<SpelledName>> => {
            const once = new Map<SpelledName, Set<SpelledName>>();
            for (const node of nodes) {
              const list = onceListOf(node, parents);
              const binding = list ? finishCtx.scopes.resolve(list) : undefined;
              // Review rounds 12 and 13's NIT: a list the script hands on by any route (code the analyzer does not see, an
              // alias, a container, a function of its own, a closure's or `this`'s method) may be filled again there, the
              // seed too: no seed is once in it but where the script uses the list only as its own (FIX-199's class, read
              // failing closed).
              if (binding && !ownListUses(binding, parents)) continue;
              // The list's element, as its joins read it (`p.join(…)`, `p.toString()`): each of them reads the one element.
              let element: SpelledName | undefined;
              for (const reference of binding?.references ?? []) {
                const member = parents.get(reference);
                const call = member && parents.get(member);
                if (member?.type !== "MemberExpression" || member.object !== reference || call?.type !== "CallExpression" || call.callee !== member) continue;
                if (!["join", "toString"].includes(staticPropertyName(member) ?? "")) continue;
                if ((element = listElement(read(call)))) break;
              }
              if (!element) continue;
              let held = once.get(element);
              if (!held) once.set(element, (held = new Set()));
              held.add(read(node));
            }
            return once;
          };
          const once = onceOf(open);
          if (routed) {
            flagWith(
              siteAt(positionOf(routed)),
              "A javascript: value's script that runs to the end of its string stands in a list or an object that the script adds to or joins " +
                `by a route the analyzer does not follow, so what it goes on with may be any text of the script: ${QUERY_SCRIPT_WHY}.`,
              OPEN_FIX,
            );
          }
          if (seeds.length > 0 || chainNodes.length > 0) {
            judgeGrowth({
              judge: bodyJudge(),
              values: growthValues(new WeakSet()),
              seeds,
              site: seeds[0]?.site ?? siteAt(positionOf(chainNodes[0]!)),
              valueParts: true,
              ...(routed ? { parts: scriptLiterals(finishCtx.program) } : {}),
              ...(chains ? { chains } : {}),
              once,
              flag,
              report: reportOnce,
            });
          }
          if (reads.length > 0) {
            // Review round 13's finding 1 (the lane lead's call: inverted, as FIX-285 and FIX-292 did): the fold follows a
            // read of the parameters, and each value derived from it, only through the uses it models exactly
            // (followFileReads). The values the script appends to or joins that hold one so, or whose B-018 reading holds
            // an open `--file` text, are X, and the never list reads each with the parts built at run time in it as each
            // open `--file` text too (value-growth.ts `runTime`).
            const follow = followFileReads(reads, finishCtx, parents);
            const opensFile = (strings: Strings): boolean =>
              strings.seqs.some((seq) =>
                seq.some((piece) =>
                  "text" in piece ? openFiles.some((text) => piece.text.includes(text)) : (piece.texts ?? []).some((text) => openFiles.includes(text)),
                ),
              );
            const fileSeeds: Array<{ name: SpelledName; site: QuerySite }> = [];
            for (const [name, value] of values) {
              if (!value.joined) continue;
              if (!follow.holds(value.node) && !value.writes.some(follow.holds) && !opensFile(stringsOf(value.node, true, 0))) continue;
              const position = positionOf(value.node);
              report(position, FILE_VALUE_MESSAGE, undefined, FILE_VALUE_FIX);
              fileSeeds.push({ name, site: siteAt(position) });
            }
            // Any other use fails closed, as the text scan reads the fold: X at the read, every value the script builds
            // that holds text built at run time is read as holding each open `--file` text there, and every literal of
            // the script is judged as a known part after text built at run time (review round 10's finding 4's reading).
            const unfollowed = follow.unfollowed;
            if (unfollowed) {
              flagWith(
                siteAt(positionOf(unfollowed)),
                "A read of the run's parameters, where a --file text of the run holds a javascript: value whose script runs to the end of the text, " +
                  "is used in a way the analyzer does not follow exactly (handed to a function or a method, stored, returned, or the like), so what " +
                  `that value's script goes on with may be any text of the script, and any value built at run time may hold it: ${QUERY_SCRIPT_WHY}.`,
                FILE_READ_FIX,
              );
            }
            if (fileSeeds.length > 0 || unfollowed) {
              judgeGrowth({
                judge: bodyJudge(),
                values: growthValues(new WeakSet()),
                seeds: fileSeeds,
                site: unfollowed ? siteAt(positionOf(unfollowed)) : fileSeeds[0]!.site,
                runTime: { texts: openFiles, seeds: unfollowed !== undefined },
                valueParts: true,
                ...(unfollowed ? { parts: scriptLiterals(finishCtx.program) } : {}),
                ...(chains ? { chains } : {}),
                // A read of the parameters is its member's read (`A4S.params.q`), which a list may hold once.
                once: onceOf(
                  reads.map((node) => {
                    let at = node;
                    for (let up = parents.get(at); up?.type === "MemberExpression" && up.object === at; up = parents.get(at)) at = up;
                    return at;
                  }),
                ),
                flag,
                report: reportOnce,
              });
            }
          }
          if (config.targets && judge) config.targets.targets = judge.targets;
        };
      }

      if (config.targets && judge) config.targets.targets = judge.targets;
    },
  };
}

const LOOPS: ReadonlySet<string> = new Set(["ForStatement", "ForInStatement", "ForOfStatement", "WhileStatement", "DoWhileStatement"]);

/**
 * The variable whose list a seed (a literal, a fold's call, a read of the run's parameters) is put in once (FIX-156's
 * step 6, review round 10's finding 2): an element of the list literal a declaration or an assignment gives it, or what
 * a fill of it outside any loop or function puts in.
 */
function onceListOf(seed: AnyNode, parents: ReadonlyMap<AnyNode, AnyNode>): Identifier | undefined {
  const parent = parents.get(seed);
  const once = (node: AnyNode): boolean => {
    for (let at = parents.get(node); at !== undefined; at = parents.get(at)) if (isFunction(at) || LOOPS.has(at.type)) return false;
    return true;
  };
  let list: AnyNode | undefined;
  if (parent?.type === "ArrayExpression" && parent.elements.includes(seed as never)) {
    const holder = parents.get(parent);
    if (holder?.type === "VariableDeclarator" && holder.init === parent) list = holder.id;
    else if (holder?.type === "AssignmentExpression" && holder.operator === "=" && holder.right === parent) list = holder.left;
  } else if (parent?.type === "CallExpression" && parent.arguments.includes(seed as never) && once(parent)) {
    const callee = unwrap(parent.callee);
    const method = callee.type === "MemberExpression" ? staticPropertyName(callee) : undefined;
    const inserted = method === "push" || method === "unshift" || (method === "splice" && parent.arguments.indexOf(seed as never) >= 2);
    if (callee.type === "MemberExpression" && inserted) list = unwrap(callee.object);
  } else if (parent?.type === "AssignmentExpression" && parent.operator === "=" && parent.right === seed && once(parent)) {
    const left = unwrap(parent.left);
    if (left.type === "MemberExpression" && left.computed) list = unwrap(left.object);
  }
  return list?.type === "Identifier" ? list : undefined;
}

/** A list's methods that read it or fill it and hand it to no other code (FIX-156 review round 13's NIT on `once`). */
const OWN_LIST_METHODS: ReadonlySet<string> = new Set([
  "at",
  "concat",
  "includes",
  "indexOf",
  "join",
  "lastIndexOf",
  "pop",
  "push",
  "shift",
  "slice",
  "splice",
  "toString",
  "unshift",
]);

/**
 * Whether the script uses a list's variable only as its own (FIX-156 review rounds 12 and 13's NIT on `once`, inverted):
 * each reference reads it (an element, its length, a join, `+`, a template not under a tag, a comparison), fills it
 * (OWN_LIST_METHODS, an element written) or writes the variable. Any other use may hand the list to code that fills it
 * again, the seed too: an argument of any call (the script's own function, a callback's list, code the analyzer does not
 * see), an alias, a container, a return, a closure's or `this`'s method, and the like.
 */
function ownListUses(binding: Binding, parents: ReadonlyMap<AnyNode, AnyNode>): boolean {
  return binding.references.every((reference) => {
    if (binding.declarations.includes(reference)) return true;
    const parent = parents.get(reference);
    if (parent?.type === "MemberExpression" && parent.object === reference) {
      const use = parents.get(parent);
      if (use?.type === "CallExpression" && use.callee === parent) return OWN_LIST_METHODS.has(staticPropertyName(parent) ?? "");
      return !(use?.type === "AssignmentExpression" && use.left === parent && !parent.computed && staticPropertyName(parent) !== "length");
    }
    if (parent?.type === "AssignmentExpression") return parent.left === reference && parent.operator === "=";
    if (parent?.type === "TemplateLiteral") return parents.get(parent)?.type !== "TaggedTemplateExpression";
    return parent?.type === "BinaryExpression";
  });
}

/** What a read of the run's parameters, or a value derived from it, is: the wrapper, its parameters, a text, a list. */
type FileKind = "wrapper" | "params" | "text" | "list";

/** A text's methods whose result is text derived from it (`split` and `match`: a new list), with no function given. */
const TEXT_METHODS: ReadonlySet<string> = new Set([
  "at",
  "charAt",
  "concat",
  "match",
  "normalize",
  "padEnd",
  "padStart",
  "repeat",
  "replace",
  "replaceAll",
  "slice",
  "split",
  "substr",
  "substring",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
  "toLowerCase",
  "toString",
  "toUpperCase",
  "trim",
  "trimEnd",
  "trimLeft",
  "trimRight",
  "trimStart",
  "valueOf",
]);
/** A list's methods whose result is an element (text) or a new list. */
const LIST_TEXT_METHODS: ReadonlySet<string> = new Set(["at", "join", "pop", "shift", "toString"]);
const LIST_NEW_METHODS: ReadonlySet<string> = new Set(["concat", "flat", "slice", "splice"]);
/** Methods whose result holds no text of their receiver's: a number, a truth value. */
const NO_TEXT_METHODS: ReadonlySet<string> = new Set([
  "charCodeAt",
  "codePointAt",
  "endsWith",
  "hasOwnProperty",
  "includes",
  "indexOf",
  "lastIndexOf",
  "localeCompare",
  "propertyIsEnumerable",
  "search",
  "startsWith",
]);
/** The variables a value derived from a read may be copied into: the script's own. */
const COPY_KINDS: ReadonlySet<string> = new Set(["var", "let", "const", "param", "catch"]);

/**
 * The uses through which FIX-156's fold follows a read of the run's parameters exactly (review round 13's finding 1, the
 * lane lead's call: inverted, as FIX-285 and FIX-292 did). A read (`A4S`, `A4S.params`, `A4S[k]`) and each value derived
 * from it is followed only through these uses:
 * - a member read (`.k`, `[k]`) that is not written or called: a parameter, a text's character or length, a list's element;
 * - `+` with anything, a template's substitution not under a tag, `||`, `&&`, `??`, a conditional's branch, a sequence's
 *   last expression;
 * - a text's method that is given no function (TEXT_METHODS: `slice`, `trim`, `toLowerCase`, `replace` with a text,
 *   `split`, `concat`, …), a list's `join`, `toString`, `at`, `pop`, `shift`, `concat`, `slice`, `flat` and `splice`, and
 *   `concat` and `String` given it;
 * - a copy into a variable of the script's own (`var`, `let`, `const`, a parameter, a catch clause's) by a declaration,
 *   `=`, `+=`, `||=`, `&&=` or `??=`: the variable, each read of which is followed in turn; a list only where it is a new
 *   list (a list literal, a list method's result), not an alias of another;
 * - an element of a list literal, and a fill of a list variable of the script's own that only list literals give
 *   (`push`, `unshift`, `splice`'s new elements, an element written): the list, whose own reads, joins and fills are
 *   followed in turn;
 * - a use that hands no text on: a test (`if`, a loop's, a conditional's, a `switch`'s or a case's), an operator other than
 *   `+`, a unary operator, a method whose result holds no text (NO_TEXT_METHODS), a list's `push` and `unshift`, a list's
 *   element or length written or deleted, a member's key, `for…in` over it (its keys), a variable written, and an
 *   expression whose value is dropped.
 * No other use is followed: an argument of any call or `new` (a function of the script's own, a script include's, a
 * platform method, a query method, `call`, `apply`, `bind`, a callback's list), a return, a `yield`, a `throw`, a member
 * stored, an object literal, a pattern, a default value, `arguments`, `for…of`, a tag, a spread into a call, a list
 * aliased, a variable the script does not declare: the first such read is `unfollowed`, as is any past MAX_GROWTH_NODES
 * uses (fail closed). `holds`: whether an expression holds a value derived from a read so.
 */
function followFileReads(
  reads: readonly AnyNode[],
  ctx: Pick<FinishContext, "scopes">,
  parents: ReadonlyMap<AnyNode, AnyNode>,
): { holds: (node: AnyNode) => boolean; unfollowed?: AnyNode } {
  const derived = new Map<AnyNode, Set<FileKind>>();
  const bindings = new Map<Binding, Set<FileKind>>();
  const queue: Array<{ node: AnyNode; kind: FileKind; read: AnyNode }> = [];
  const add = (node: AnyNode, kind: FileKind, read: AnyNode): true => {
    const kinds = derived.get(node);
    if (!kinds?.has(kind)) {
      if (kinds) kinds.add(kind);
      else derived.set(node, new Set([kind]));
      queue.push({ node, kind, read });
    }
    return true;
  };
  const bind = (binding: Binding, kind: FileKind, read: AnyNode): true => {
    const kinds = bindings.get(binding);
    if (kinds?.has(kind)) return true;
    if (kinds) kinds.add(kind);
    else bindings.set(binding, new Set([kind]));
    for (const reference of binding.references) if (!binding.declarations.includes(reference)) add(reference, kind, read);
    return true;
  };
  /** A list variable of the script's own that only list literals give: the reader reads its fills. */
  const ownList = (node: AnyNode): Binding | undefined => {
    const at = unwrap(node);
    const binding = at.type === "Identifier" ? ctx.scopes.resolve(at) : undefined;
    if (!binding || !["var", "let", "const"].includes(binding.kind)) return undefined;
    const literal = (d: Definition): boolean =>
      (d.kind === "init" || d.kind === "assign") && d.value !== undefined && unwrap(d.value).type === "ArrayExpression";
    return binding.definitions.length > 0 && binding.definitions.every(literal) ? binding : undefined;
  };
  /** A copy of `node` into `target` (`operator`: `=`, a declaration's too, or an append's). */
  const copy = (target: AnyNode, node: AnyNode, kind: FileKind, operator: string, read: AnyNode): boolean => {
    const binding = target.type === "Identifier" ? ctx.scopes.resolve(target) : undefined;
    if (!binding || !COPY_KINDS.has(binding.kind)) return false;
    if (operator === "+=") return bind(binding, "text", read);
    // A list copied is an alias: what one adds the reader does not read in the other. A new list is no alias.
    const fresh = ["ArrayExpression", "CallExpression"].includes(unwrap(node).type);
    if (kind === "list" && (!fresh || operator !== "=")) return false;
    return bind(binding, kind, read);
  };
  const method = (call: CallExpression, key: string | undefined, kind: FileKind, read: AnyNode): boolean => {
    if (key === undefined || call.arguments.some((argument) => argument.type === "SpreadElement" || isFunction(argument))) return false;
    if (kind === "text") {
      if (NO_TEXT_METHODS.has(key)) return true;
      if (!TEXT_METHODS.has(key)) return false;
      // A replacement that may be a function is handed the matches.
      const replacement = call.arguments[1];
      if (
        (key === "replace" || key === "replaceAll") &&
        replacement !== undefined &&
        !(replacement.type === "Literal" || replacement.type === "TemplateLiteral")
      )
        return false;
      return add(call, key === "split" || key === "match" ? "list" : "text", read);
    }
    if (kind === "list") {
      if (key === "push" || key === "unshift" || NO_TEXT_METHODS.has(key)) return true;
      if (LIST_TEXT_METHODS.has(key)) return add(call, "text", read);
      return LIST_NEW_METHODS.has(key) && add(call, "list", read);
    }
    return key === "hasOwnProperty" || key === "propertyIsEnumerable";
  };
  const member = (node: MemberExpression, kind: FileKind, read: AnyNode): boolean => {
    const use = parents.get(node);
    if (use?.type === "CallExpression" && use.callee === node) return method(use, staticPropertyName(node), kind, read);
    if (use?.type === "UnaryExpression" || use?.type === "UpdateExpression") return true;
    if (use?.type === "AssignmentExpression" && use.left === node) {
      // A list variable's element or length written: a fill the reader reads. Any other member stored is not followed.
      return kind === "list" && ownList(node.object) !== undefined && (node.computed || staticPropertyName(node) === "length");
    }
    return add(node, kind === "wrapper" ? "params" : "text", read);
  };
  const argument = (call: CallExpression, node: AnyNode, kind: FileKind, read: AnyNode): boolean => {
    if (call.callee === node) return false;
    const callee = unwrap(call.callee);
    const index = call.arguments.indexOf(node as never);
    if (callee.type === "MemberExpression") {
      const name = staticPropertyName(callee);
      if (name === "push" || name === "unshift" || (name === "splice" && index >= 2)) {
        const list = ownList(callee.object);
        return list !== undefined && bind(list, "list", read);
      }
      if (name === "concat") {
        const receiver = unwrap(callee.object);
        const text = receiver.type === "TemplateLiteral" || (receiver.type === "Literal" && typeof receiver.value === "string");
        return add(call, text ? "text" : "list", read);
      }
      return false;
    }
    return callee.type === "Identifier" && callee.name === "String" && !ctx.scopes.resolve(callee) && index === 0 && add(call, "text", read);
  };
  const followed = (node: AnyNode, kind: FileKind, read: AnyNode): boolean => {
    const parent = parents.get(node);
    switch (parent?.type) {
      case undefined:
      case "ExpressionStatement":
      case "UnaryExpression":
      case "UpdateExpression":
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "ForStatement":
      case "SwitchStatement":
      case "SwitchCase":
        return true;
      case "ChainExpression":
      case "ParenthesizedExpression":
      case "LogicalExpression":
        return add(parent, kind, read);
      case "ConditionalExpression":
        return parent.test === node || add(parent, kind, read);
      case "SequenceExpression":
        return parent.expressions[parent.expressions.length - 1] !== node || add(parent, kind, read);
      case "BinaryExpression":
        return parent.operator !== "+" || add(parent, "text", read);
      case "TemplateLiteral":
        return parents.get(parent)?.type !== "TaggedTemplateExpression" && add(parent, "text", read);
      case "ArrayExpression":
        return add(parent, "list", read);
      case "SpreadElement": {
        const list = parents.get(parent);
        return list?.type === "ArrayExpression" && add(list, "list", read);
      }
      case "MemberExpression":
        if (parent.object === node) return member(parent, kind, read);
        // Its text as a key: what a read by it gives is the object's; a member stored by it is not followed.
        return !(parents.get(parent)?.type === "AssignmentExpression" && (parents.get(parent) as { left: AnyNode }).left === parent);
      case "VariableDeclarator":
        return parent.init === node && copy(parent.id, node, kind, "=", read);
      case "AssignmentExpression":
        if (parent.left === node) {
          // A variable written; appended to (`q += x`), or written where it holds nothing (`q ||= x`), it holds more.
          if (parent.operator === "=") return true;
          if (parent.operator === "+=") return add(parent, "text", read) && copy(node, node, kind, "+=", read);
          return !["||=", "&&=", "??="].includes(parent.operator) || add(parent, kind, read);
        }
        if (!["=", "+=", "||=", "&&=", "??="].includes(parent.operator)) return true;
        if (parent.left.type === "MemberExpression") {
          // An element of a list variable of the script's own written.
          const list = parent.left.computed ? ownList(parent.left.object) : undefined;
          return list !== undefined && bind(list, "list", read);
        }
        return copy(parent.left, node, kind, parent.operator, read) && add(parent, parent.operator === "+=" ? "text" : kind, read);
      case "ForInStatement":
        return true;
      case "ForOfStatement":
        return parent.left === node;
      case "CallExpression":
        return argument(parent, node, kind, read);
      default:
        return false;
    }
  };
  for (const read of reads) add(read, read.type === "Identifier" ? "wrapper" : "params", read);
  let unfollowed: AnyNode | undefined;
  for (let steps = 0; queue.length > 0 && unfollowed === undefined; steps++) {
    const { node, kind, read } = queue.pop()!;
    if (steps >= MAX_GROWTH_NODES || !followed(node, kind, read)) unfollowed = read;
  }
  const holds = (node: AnyNode): boolean => {
    const left = [node];
    while (left.length > 0) {
      const at = left.pop()!;
      if (derived.has(at)) return true;
      if (at.type === "Identifier") {
        const binding = ctx.scopes.resolve(at);
        if (binding && bindings.has(binding)) return true;
      }
      if (!isFunction(at)) for (const child of childrenOf(at)) left.push(child.node);
    }
    return false;
  };
  return { holds, ...(unfollowed ? { unfollowed } : {}) };
}

/**
 * Whether the script may use a value of `node` whole (FIX-156's step 6): not where its result is dropped or only its
 * members are read, each a value of its own; a variable's where a reference of it is used so, or an assignment to it
 * whose result is used. Failing closed: any other use, a member written, a name the scopes do not resolve.
 */
function usedWhole(node: AnyNode, ctx: Pick<FinishContext, "scopes">, parents: ReadonlyMap<AnyNode, AnyNode>): boolean {
  const used = (at: AnyNode): boolean => {
    const parent = parents.get(at);
    if (parent?.type === "ExpressionStatement") return false;
    return !(parent?.type === "MemberExpression" && parent.object === at);
  };
  if (node.type !== "Identifier") return node.type === "MemberExpression" || used(node);
  const binding = ctx.scopes.resolve(node);
  if (!binding) return true;
  return binding.references.some((reference) => {
    if (binding.declarations.includes(reference)) return false;
    const parent = parents.get(reference);
    if (parent?.type === "AssignmentExpression" && parent.left === reference) return used(parent);
    return used(reference);
  });
}

/**
 * Whether every use of a value is in an argument of `reported` (B-260): the value itself, joined to more text or chosen
 * there, or through a variable of the script each of whose uses is. Any other use (a member, a list, a call's argument,
 * a return, a parameter, a global variable the script may reach by `this`) is not known to be.
 */
function onlyReportedUses(
  node: AnyNode,
  reported: ReadonlySet<AnyNode>,
  ctx: Pick<FinishContext, "scopes" | "program">,
  parents: ReadonlyMap<AnyNode, AnyNode>,
): boolean {
  if (reported.size === 0) return false;
  const left: AnyNode[] = [node];
  const seen = new Set<Binding>();
  const addVariable = (id: AnyNode): boolean => {
    const binding = id.type === "Identifier" ? ctx.scopes.resolve(id) : undefined;
    if (!binding || binding.kind === "param" || binding.declarations.length === 0) return false;
    if (seen.has(binding)) return true;
    seen.add(binding);
    if (binding.scope.kind !== "function" && usesThis(ctx.program)) return false;
    for (const reference of binding.references) if (!binding.declarations.includes(reference)) left.push(reference);
    return true;
  };
  if (node.type === "Identifier") {
    left.pop();
    if (!addVariable(node)) return false;
  }
  while (left.length > 0) {
    const at = left.pop()!;
    if (reported.has(at)) continue;
    const parent = parents.get(at);
    switch (parent?.type) {
      case "ChainExpression":
      case "ParenthesizedExpression":
      case "ConditionalExpression":
      case "LogicalExpression":
      case "TemplateLiteral":
        left.push(parent);
        continue;
      case "BinaryExpression":
        if (parent.operator !== "+") return false;
        left.push(parent);
        continue;
      case "VariableDeclarator":
        if (parent.init !== at || !addVariable(parent.id)) return false;
        continue;
      case "AssignmentExpression":
        if (!addVariable(parent.left)) return false;
        left.push(parent);
        continue;
      case "ExpressionStatement":
        continue;
      default:
        return false;
    }
  }
  return true;
}

/** Whether the script names `this`, or the global object by a name, once a program. */
const thisOf = new WeakMap<object, boolean>();
function usesThis(program: AnyNode): boolean {
  let known = thisOf.get(program);
  if (known === undefined) {
    known = false;
    const left: AnyNode[] = [program];
    while (left.length > 0 && !known) {
      const at = left.pop()!;
      known = at.type === "ThisExpression" || (at.type === "Identifier" && ["global", "globalThis"].includes(at.name));
      for (const child of childrenOf(at)) left.push(child.node);
    }
    thisOf.set(program, known);
  }
  return known;
}

/** Every string literal's text and every template part's of the script, once a program (review round 10's finding 4). */
const literalsOf = new WeakMap<object, string[]>();
function scriptLiterals(program: AnyNode): string[] {
  const known = literalsOf.get(program);
  if (known) return known;
  const out: string[] = [];
  const left: AnyNode[] = [program];
  while (left.length > 0) {
    const at = left.pop()!;
    if (at.type === "Literal" && typeof at.value === "string") out.push(at.value);
    else if (at.type === "TemplateElement" && typeof at.value.cooked === "string") out.push(at.value.cooked);
    for (const child of childrenOf(at)) left.push(child.node);
  }
  literalsOf.set(program, out);
  return out;
}

/** The methods of a list EXEC-UNMODELED's reader reads on the list itself, and those of them that add to it. */
const LIST_OWN_READS: ReadonlySet<string> = new Set([
  "at",
  "concat",
  "entries",
  "every",
  "filter",
  "find",
  "findIndex",
  "flat",
  "flatMap",
  "forEach",
  "includes",
  "indexOf",
  "join",
  "keys",
  "lastIndexOf",
  "map",
  "reduce",
  "reduceRight",
  "reverse",
  "slice",
  "some",
  "sort",
  "toString",
  "values",
]);

/**
 * Whether a seed stands in a list or an object (at any depth) that the script adds to or joins by a route EXEC-UNMODELED's
 * reader does not follow (review round 10's finding 4): the seed, or the list or object it stands in, is handed to `call`
 * or `apply`; the holder's variable is aliased, stored, returned or handed to `call` or `apply` or to a function of the
 * script's own; a method of an object holding it is called (one may append through `this`); a list held in a member is
 * added to or handed on; or the list is handed to code the analyzer does not see and also filled. Failing closed: any use of the
 * holder but its own reads, joins, fills and member writes counts. A list handed on and never filled, or a list or an
 * object literal handed on whole, is FIX-199's class (code the analyzer does not see joins it).
 */
function unfollowedRoute(seed: AnyNode, ctx: Pick<FinishContext, "scopes">, parents: ReadonlyMap<AnyNode, AnyNode>): boolean {
  let at = seed;
  let container: AnyNode | undefined;
  for (let hops = 0; hops < MAX_QUERY_DEPTH; hops++) {
    const parent = parents.get(at);
    if (parent === undefined) break;
    if (parent.type === "ArrayExpression" || parent.type === "ObjectExpression") container = parent;
    else if (!(parent.type === "Property" && parent.value === at) && parent.type !== "SpreadElement") break;
    at = parent;
  }
  // Handed to `call` or `apply`, alone or in a list or an object: the function it runs (a list's `push`) may put it in a
  // list or a member the reader does not follow.
  const top = container ?? seed;
  const call = parents.get(top);
  if (call?.type === "CallExpression" && call.arguments.includes(top as never)) {
    const callee = unwrap(call.callee);
    if (callee.type === "MemberExpression" && ["call", "apply"].includes(staticPropertyName(callee) ?? "")) return true;
  }
  if (container === undefined) return false;
  const holder = parents.get(container);
  let id: AnyNode | undefined;
  if (holder?.type === "VariableDeclarator" && holder.init === container) id = holder.id;
  else if (holder?.type === "AssignmentExpression" && holder.right === container && holder.operator === "=") id = holder.left;
  if (id === undefined) return false;
  if (id.type !== "Identifier") return true;
  const binding = ctx.scopes.resolve(id);
  if (!binding) return true;
  const list = container.type === "ArrayExpression";
  const nested = (key: string | undefined): boolean =>
    container.type === "ObjectExpression" &&
    container.properties.some(
      (p) =>
        p.type !== "Property" ||
        ((key === undefined || p.key.type !== "Identifier" || p.key.name === key) &&
          (p.value.type === "ArrayExpression" || p.value.type === "ObjectExpression")),
    );
  let filled = false;
  let handedOn = false;
  for (const reference of binding.references) {
    if (binding.declarations.includes(reference)) continue;
    const parent = parents.get(reference);
    if (parent?.type === "MemberExpression" && parent.object === reference) {
      const key = parent.computed ? undefined : parent.property.type === "Identifier" ? parent.property.name : undefined;
      const use = parents.get(parent);
      if (use?.type === "CallExpression" && use.callee === parent) {
        // A list's own reads and fills; any method of an object may append through `this`.
        if (!list || key === undefined || !(LIST_OWN_READS.has(key) || FILLING_METHODS.has(key))) return true;
        if (FILLING_METHODS.has(key)) filled = true;
        continue;
      }
      if (use?.type === "AssignmentExpression" && use.left === parent) {
        if (list) filled = true;
        continue;
      }
      // A list or an object held in a member and added to, or handed on, is followed no further.
      if (nested(key)) {
        if (use?.type === "MemberExpression" || use?.type === "CallExpression" || use?.type === "VariableDeclarator" || use?.type === "AssignmentExpression")
          return true;
      }
      continue;
    }
    if (parent?.type === "CallExpression" && parent.arguments.includes(reference as never)) {
      // Handed to `call` or `apply`, or to a function of the script's own, which may add to it; handed to code the
      // analyzer does not see, it is followed no further only where the script fills it too.
      const callee = unwrap(parent.callee);
      if (callee.type === "MemberExpression" && !callee.computed && callee.property.type === "Identifier" && ["call", "apply"].includes(callee.property.name))
        return true;
      if (callee.type === "Identifier" && ctx.scopes.resolve(callee)) return true;
      if (isFunction(callee)) return true;
      handedOn = true;
      continue;
    }
    if (parent?.type === "BinaryExpression" || parent?.type === "TemplateLiteral" || parent?.type === "SpreadElement") continue;
    if (parent?.type === "ForOfStatement" && parent.right === reference) continue;
    return true;
  }
  return handedOn && filled;
}

/**
 * The texts of a value's expressions that the never list reads by name where a value's script goes on into it (FIX-156's
 * step 6): the literals and templates' parts of the value and of the writes of it, a call's arguments' among them, as a
 * call may give them back, and what a decoded call gives (`folded`: B-018's fold, by `call` and `apply` too, review round
 * 13's finding 3); for a variable, those of each of its writes; for a list a variable holds, those of what the filling
 * methods put in it (`push`). Each node and each list once a script (`visited`).
 */
function expressionTexts(
  roots: readonly AnyNode[],
  ctx: Pick<FinishContext, "scopes" | "program">,
  visited: WeakSet<object>,
  folded: ReadonlyMap<AnyNode, string> = new Map(),
): string[] {
  const out: string[] = [];
  const left: AnyNode[] = [...roots];
  for (const node of roots) {
    if (node.type !== "Identifier") continue;
    for (const definition of ctx.scopes.resolve(node)?.definitions ?? []) {
      if (definition.value) left.push(definition.value);
      else if (definition.node.type === "AssignmentExpression") left.push(definition.node.right);
    }
  }
  while (left.length > 0) {
    const at = left.pop()!;
    if (visited.has(at)) continue;
    visited.add(at);
    const text = folded.get(at);
    if (text !== undefined) out.push(text);
    if (at.type === "Literal" && typeof at.value === "string") out.push(at.value);
    else if (at.type === "TemplateElement" && typeof at.value.cooked === "string") out.push(at.value.cooked);
    else if (at.type === "Identifier") {
      const binding = ctx.scopes.resolve(at);
      if (binding && !visited.has(binding) && binding.definitions.some((d) => d.value?.type === "ArrayExpression")) {
        visited.add(binding);
        const parents = parentMap(ctx.program);
        for (const definition of binding.definitions) if (definition.value?.type === "ArrayExpression") left.push(definition.value);
        for (const reference of binding.references) {
          const member = parents.get(reference);
          const call = member && parents.get(member);
          if (member?.type !== "MemberExpression" || member.object !== reference || call?.type !== "CallExpression" || call.callee !== member) continue;
          if (FILLING_METHODS.has(staticPropertyName(member) ?? "")) left.push(...call.arguments);
        }
      }
    }
    for (const child of childrenOf(at)) left.push(child.node);
  }
  return out;
}
