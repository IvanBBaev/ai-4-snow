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
import { programWords, serverGlobal, stripGlobal, textWords } from "../api.js";
import { calledMember, isFunction, isVariableName, patternIdentifiers, staticPropertyName } from "../ast.js";
import {
  hasKeyword,
  joinPieces,
  queryBodies,
  sequenceProblem,
  type QueryPiece,
  type QueryRole,
  type QueryScript,
  type SequenceOptions,
} from "../encoded-query.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import { aroundText, holdsLineContinuation, queryBodyJudge, type QueryBodyJudge, type QuerySite } from "../query-body.js";
import type { Binding, Definition } from "../scope.js";
import type { AnalyzeOptions, Finding, Position } from "../types.js";
import { aliasedGlobalName, globalName, likely, type ValueSet } from "../values.js";
import type { WalkContext, WalkRule } from "../walk.js";
import { JAVA_ROOTS } from "../java-roots.js";
import { QUERY_BUILDING, unwrap } from "./records.js";
import type { DataTrust } from "./never.js";
import type { TargetsSink } from "./targets.js";

export const QUERY_SCRIPT_RULE = "EXEC-QUERY-SCRIPT";

/** The rule this module reports, for the policy's rule catalogue. */
export const QUERY_SCRIPT_RULES: readonly RuleDef[] = [{ id: QUERY_SCRIPT_RULE, tier: "X", suppressible: false }];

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
const hole = (kind: "any" | "term" = "any"): Strings => ({ seqs: [[{ hole: kind }]], loose: [], overflow: false });

/** Every known text of the strings: their parts, the known texts their holes may hold, and their loose texts. */
function knownTexts(strings: Strings): string[] {
  const texts = new Set(strings.loose);
  for (const seq of strings.seqs) for (const piece of seq) for (const text of "text" in piece ? [piece.text] : (piece.texts ?? [])) texts.add(text);
  return [...texts];
}

/** Too many alternatives or parts: one hole that may hold any of their known texts, each judged on its own between holes. */
function collapse(list: readonly Strings[]): Strings {
  const texts = [...new Set(list.flatMap(knownTexts))];
  return { seqs: [[{ hole: "any", texts }]], loose: texts, overflow: list.some((s) => s.overflow), collapsed: true };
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
  const more: Strings = { seqs: [[{ hole: term ? "term" : "any", texts: knownTexts(appends) }]], loose: [], overflow: false };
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

/** Strings that are part of a larger string: an operand of `+`, a template's expression. */
function insideString(parent: AnyNode | undefined): boolean {
  return (parent?.type === "BinaryExpression" && parent.operator === "+") || parent?.type === "TemplateLiteral";
}

export interface QueryScriptOptions extends Pick<AnalyzeOptions, "files" | "frame" | "knowledge" | "raw"> {
  /** Where the literal write targets of the `javascript:` values' scripts go, for `before()` (FIX-113). */
  targets?: TargetsSink;
  /** What the script lets the never rule trust (FIX-110), which its values' scripts trust no further (FIX-113). */
  trust?: () => DataTrust;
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
  /** Member names the script writes on any object: a member of that name may hold the script's own value. */
  const assignedMembers = new Set<string>();
  /** The script writes, rebinds, aliases or passes the wrapper's `A4S`: what `A4S.table(…)` gives may be its own value. */
  let a4sTouched = false;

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

  /** A member a write sets (`o.m = f`, `o[k] = f`, `[o.m] = …`): its name is assigned, and defined when the value may be callable. */
  const visitMember = (node: AnyNode, ctx: WalkContext): void => {
    if (node.type !== "MemberExpression") return;
    const ancestors = ctx.ancestors;
    const parent = ctx.parent;
    definerReference(node, ctx);
    if (!memberWrite(node, parent, ancestors[ancestors.length - 2])) return;
    const name = staticPropertyName(node) ?? (node.computed ? ctx.values.stringOf(node.property) : undefined);
    if (name !== undefined) assignedMembers.add(name);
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
  const nameless = (node: AnyNode, ctx: WalkContext, seen: Set<Binding>, depth = 0): boolean => {
    const n = unwrap(node);
    if (depth > MAX_QUERY_DEPTH) return false;
    const next = (e: AnyNode): boolean => nameless(e, ctx, seen, depth + 1);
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
      case "Identifier": {
        const binding = ctx.binding(n);
        if (!binding || binding.definitions.length === 0) return false;
        // A binding met again on its own path: its other definitions decide.
        if (seen.has(binding)) return true;
        seen.add(binding);
        return binding.definitions.every((d) => {
          if (d.kind === "update") return true;
          if (d.kind === "init" || d.kind === "assign") return d.value !== undefined && next(d.value);
          return d.kind === "compound" && (d.operator !== "+=" || (d.node.type === "AssignmentExpression" && next(d.node.right)));
        });
      }
      default:
        return false;
    }
  };

  /** The member names a computed key may give: its strings when the analyzer knows them all, none for a nameless key; undefined: any name. */
  const keyNames = (key: AnyNode, ctx: WalkContext): readonly string[] | undefined => {
    const values = ctx.values.valueOf(key);
    if (values.every((v) => v.kind === "Str")) return values.map((v) => (v.kind === "Str" ? v.value : ""));
    return nameless(key, ctx, new Set()) ? [] : undefined;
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
  ): void => {
    if (!arg) return;
    const spread = arg.type === "SpreadElement";
    sites.push({
      arg: spread ? arg.argument : arg,
      role: spread ? "either" : role,
      ...(operator !== undefined && !spread ? { operator } : {}),
      ...(unknownOperator && !spread ? { unknownOperator: true as const } : {}),
      what: table ? `${what} on ${table}` : what,
      position: positionOf(arg),
      ...(table ? { table } : {}),
    });
  };

  /** The arguments of a query method: a whole encoded query, or a value with the operator the call names as a literal. */
  const methodSites = (name: string, args: readonly AnyNode[], table: string | undefined, ctx: WalkContext): void => {
    args.forEach((arg, i) => {
      if (i === 0 && (ENCODED_FIRST.has(name) || (ENCODED_ALONE.has(name) && args.length === 1))) return addSite(arg, "query", undefined, `${name}()`, table);
      const named = args.length === 3 && i === 2 ? args[1] : name === "addHaving" && args.length === 4 && i === 3 ? args[2] : undefined;
      const operator = named && named.type !== "SpreadElement" ? ctx.values.stringOf(named) : undefined;
      addSite(arg, "value", operator, `${name}()`, table, named !== undefined && operator === undefined);
    });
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
    if (name === undefined) return;
    const owner = globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes);
    const global = owner === undefined ? undefined : stripGlobal(owner);
    const [first, second] = node.arguments;
    if (global === "GlideQuery" && name === "parse") {
      const table = first && first.type !== "SpreadElement" ? ctx.values.stringOf(first) : undefined;
      addSite(first, "value", undefined, "GlideQuery.parse()", table);
      addSite(second, "query", undefined, "GlideQuery.parse()", table);
      return;
    }
    if (global === "GlideFilter" && name === "checkRecord") {
      const table = first && first.type !== "SpreadElement" ? tableOf(ctx.values.valueOf(first)) : undefined;
      addSite(second, "query", undefined, "GlideFilter.checkRecord()", table);
      return;
    }
    // `gr.addEncodedQuery.call(gr, q)`, `gr.addQuery.apply(gr, ['active', true])`.
    if (name === "call" || name === "apply") {
      const method = unwrap(callee.object);
      const inner = memberName(method, ctx);
      if (method.type !== "MemberExpression" || inner === undefined || !QUERY_METHODS.has(inner)) return;
      const self = first && first.type !== "SpreadElement" ? first : undefined;
      if (!queryReceiver(method.object, ctx) && !(self && queryReceiver(self, ctx))) return;
      const table = tableOf(ctx.values.valueOf(self ?? method.object));
      if (name === "call") methodSites(inner, node.arguments.slice(1), table, ctx);
      else if (second?.type === "ArrayExpression") {
        methodSites(
          inner,
          second.elements.filter((e): e is NonNullable<typeof e> => e !== null),
          table,
          ctx,
        );
      } else addSite(second, "either", undefined, `${inner}()`, table);
      return;
    }
    if (QUERY_METHODS.has(name) && queryReceiver(callee.object, ctx)) methodSites(name, node.arguments, tableOf(ctx.values.valueOf(callee.object)), ctx);
  };

  const visitNew = (node: NewExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (callee.type === "Identifier") addCall(node, ctx.binding(callee));
    const name = globalName(node.callee, ctx.scopes) ?? aliasedGlobalName(node.callee, ctx.scopes);
    if (name !== undefined && stripGlobal(name) === "GlideFilter") addSite(node.arguments[0], "query", undefined, "new GlideFilter()", undefined);
  };

  /** A string the script spells: its outermost node; a template under a tag is judged with its tag. */
  const visitString = (node: AnyNode, ctx: WalkContext): void => {
    if (node.type === "Literal") {
      const text = literalText(node);
      if (text === undefined) return;
      if (hasKeyword(text)) scriptText = true;
      if (!continued && typeof node.raw === "string" && holdsLineContinuation(node.raw)) continued = node;
    } else if (node.type === "TemplateLiteral") {
      if (node.quasis.some((q) => hasKeyword(q.value.raw) || (typeof q.value.cooked === "string" && hasKeyword(q.value.cooked)))) scriptText = true;
      if (ctx.parent?.type === "TaggedTemplateExpression") return;
    } else if (node.type === "BinaryExpression" && node.operator !== "+") {
      return;
    }
    if (insideString(ctx.parent)) return;
    // Joined literals can spell `javascript:` that no literal of theirs holds.
    if (!scriptText && node.type !== "Literal" && ctx.values.valueOf(node).some((v) => v.kind === "Str" && hasKeyword(v.value))) scriptText = true;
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
      const report = (position: Position, message: string, table: string | undefined, fix: string): void => {
        if (reported.has(position.line)) return;
        reported.add(position.line);
        const finding: PolicyFinding = {
          rule: QUERY_SCRIPT_RULE,
          action: "block",
          resolve: "approve",
          line: position.line,
          column: position.column,
          snippet: ctx.source?.snippet(position.line, position.column) ?? "",
          message,
          fix,
          unlock: `--allow ${QUERY_SCRIPT_RULE}`,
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
      /** Marks the strings a whole value is made of as followed: every `javascript:` of theirs is in the value judged. */
      const markFollowed = (node: AnyNode, depth: number, seen: Set<Binding>): void => {
        if (depth > MAX_QUERY_DEPTH || followed.has(node)) return;
        followed.add(node);
        const n = unwrap(node);
        if (n.type === "BinaryExpression" || n.type === "LogicalExpression") {
          markFollowed(n.left, depth, seen);
          markFollowed(n.right, depth, seen);
        } else if (n.type === "TemplateLiteral") {
          for (const sub of n.expressions) markFollowed(sub, depth, seen);
        } else if (n.type === "ConditionalExpression") {
          markFollowed(n.consequent, depth, seen);
          markFollowed(n.alternate, depth, seen);
        } else if (n.type === "AssignmentExpression") {
          markFollowed(n.right, depth, seen);
        } else if (n.type === "SequenceExpression") {
          markFollowed(n.expressions[n.expressions.length - 1]!, depth, seen);
        } else if (n.type === "Identifier") {
          const binding = ctx.scopes.resolve(n);
          if (!binding || seen.has(binding)) return;
          seen.add(binding);
          for (const definition of binding.definitions) if (definition.value) markFollowed(definition.value, depth + 1, seen);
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
        if (depth > MAX_QUERY_DEPTH) return { ...hole(), overflow: true };
        const values = ctx.values.valueOf(node);
        if (values.every((v) => v.kind === "Str")) {
          if (follow) markFollowed(node, depth, new Set());
          return alt(values.map((v) => known((v as { value: string }).value)));
        }
        if (follow) followed.add(node);
        const sub = (child: AnyNode, next = depth): Strings => stringsOf(child, follow, next);
        const n = unwrap(node);
        switch (n.type) {
          case "Literal": {
            const text = literalText(n);
            return text === undefined ? hole() : known(text);
          }
          case "BinaryExpression":
            return n.operator === "+" ? cat([sub(n.left), sub(n.right)]) : hole();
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
          case "ObjectExpression":
            return alt(n.properties.map((property) => sub(property.type === "Property" ? (property.value as AnyNode) : property.argument, depth + 1)));
          // A constructed value may give back its arguments' text: a record its table name.
          case "NewExpression": {
            if (!follow) return hole();
            const texts = new Set<string>();
            let overflow = false;
            const inner: Strings[] = [];
            for (const arg of n.arguments) {
              const strings = stringsOf(arg.type === "SpreadElement" ? arg.argument : arg, true, depth + 1);
              overflow ||= strings.overflow;
              inner.push(strings);
              for (const text of knownTexts(strings)) texts.add(text);
            }
            return { seqs: [[{ hole: "any", texts: [...texts] }]], loose: [...texts], overflow, ...collapsedOf(inner) };
          }
          case "Identifier": {
            // `arguments` as a value holds every argument: text built at run time that may hold their known texts.
            const owner = follow ? argumentValues.get(n) : undefined;
            if (owner) {
              const args = argumentStrings(owner, undefined, depth);
              return { seqs: [[{ hole: "any", texts: knownTexts(args) }]], loose: [], overflow: args.overflow, ...collapsedOf([args]) };
            }
            const binding = follow ? ctx.scopes.resolve(n) : undefined;
            return binding ? bindingStrings(binding, depth) : hole();
          }
          case "MemberExpression": {
            const read = follow ? argumentReads.get(n) : undefined;
            return read ? argumentStrings(read.fn, read.index, depth) : hole();
          }
          case "CallExpression": {
            const fn = follow ? functionCalled(n) : undefined;
            if (!fn) return follow ? builtBy(n, depth) : hole();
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
      const builtBy = (call: CallExpression, depth: number): Strings => {
        const callee = unwrap(call.callee);
        const method = callee.type === "MemberExpression" ? staticPropertyName(callee) : undefined;
        // A record's or a field's getter (`getValue('script')`) gives field data, never an argument's
        // text, while nothing in the script can have defined it (getterTrusted).
        if (callee.type === "MemberExpression" && method !== undefined && getterTrusted(method, callee.object)) return hole();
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
        return { seqs: [[{ hole: "any", texts: [...texts] }]], loose: [...texts], overflow, ...collapsedOf(inner) };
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
        // The words of the whole script count as each value's script's own: what it spells, comments too.
        const words = new Set([...programWords(ctx), ...(source ? textWords(source.text) : [])]);
        return (judge = queryBodyJudge({
          ...(source ? { script: aroundText(source.text, spans) } : {}),
          words,
          // Refused whatever its line: none known is line 1.
          ...(continued ? { continued: source?.positionAt(continued.start).line ?? continued.loc?.start.line ?? 1 } : {}),
          ...(config.files ? { files: config.files } : {}),
          ...(config.frame ? { frame: true } : {}),
          ...(config.raw ? { raw: true } : {}),
          ...(config.trust ? { trust: config.trust } : {}),
          ...(config.knowledge ? { knowledge: config.knowledge } : {}),
        }));
      };
      const neverReported = new Set<string>();
      // One finding of a rule on a line; the refusals of a script the never list cannot read once for each fix, which `next` reads.
      const reportOnce = (finding: Finding): void => {
        const key = `${finding.rule}@${finding.line}${finding.rule === "ANALYZER-INTERNAL" ? `@${finding.fix}` : ""}`;
        if (neverReported.has(key)) return;
        neverReported.add(key);
        ctx.report(finding);
      };
      const siteAt = (position: Position): QuerySite => ({ ...position, snippet: ctx.source?.snippet(position.line, position.column) ?? "" });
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
      };

      for (const site of sites) {
        const strings = stringsOf(site.arg, true, 0);
        const options = { ...(site.operator !== undefined ? { operator: site.operator } : {}), boundaries: true };
        const problem = firstProblem(strings, site.role, options);
        if (problem) {
          report(
            site.position,
            `${site.what} gets ${quoted(problem)}, which does not pass (${problem.problem}): ${QUERY_SCRIPT_WHY}.`,
            site.table,
            fixFor(problem),
          );
          judgeBodies(strings, site.role, site.unknownOperator ? null : site.operator, options, site.position);
        } else if (strings.overflow) {
          // Past the bound even the parts of a `javascript:` split across the calls are not seen.
          report(
            site.position,
            `${site.what} gets a value the analyzer cannot follow through more than ${MAX_QUERY_DEPTH} variables, parameters, calls or nested lists, ` +
              `so it cannot tell whether it holds a javascript: value; one ${QUERY_SCRIPT_WHY.replace(/^it /, "")}.`,
            site.table,
            OVERFLOW_FIX,
          );
        }
        // Past the depth bound, in a script that holds javascript:, the value may hold a script the
        // never list does not see: refused as past the other bounds (review round 2).
        if (strings.overflow && scriptText) {
          const what = `The analyzer stopped following the value ${site.what} gets past ${MAX_QUERY_DEPTH} variables, parameters, calls or nested lists, in a script that holds javascript:`;
          reportOnce(bodyJudge().unfollowed(siteAt(site.position), what));
        }
      }

      for (const root of scriptText ? roots : []) {
        if (followed.has(root)) continue;
        const strings = stringsOf(root, false, 0);
        const problem = firstProblem(strings, "either", { blank: true });
        if (!problem) continue;
        report(
          positionOf(root),
          `A string holds ${quoted(problem)}, which does not pass (${problem.problem}); if it reaches a query, ${QUERY_SCRIPT_WHY}.`,
          undefined,
          fixFor(problem),
        );
        judgeBodies(strings, "either", undefined, { blank: true }, positionOf(root));
      }
      if (config.targets && judge) config.targets.targets = judge.targets;
    },
  };
}
