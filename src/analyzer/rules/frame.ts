// FRAME-READ-STRICT (B-967; OD-53 I4-U20, OD-52 I4-F2 and I4-Q5 gate 8, I4-Q6, OD-57 I4-U1).
// Pure: no I/O.
//
// Inside a story frame an agent's script passes only if everything it uses is on the positive list
// (src/analyzer/data/frame-read-strict.v1.json, loaded by ../frame-list.ts): the read methods of
// GlideRecord, GlideRecordSecure and GlideAggregate, a field's reads, GlideDateTime, gs.getProperty,
// JSON, the wrapper's A4S.table, A4S.count and A4S.params, and ECMAScript's own objects. The rule
// runs only with a frame (AnalyzeOptions.frame), and the policy holds its findings like the never
// list's: they block on every profile, and no flag or comment lowers them (prerun.ts).
//
// Everything else is refused, one finding per site:
//   - a global outside the list (an unknown class, an evaluator, `Packages`, a script include, an
//     application's namespace, `eval`), a listed global called, constructed or used as a value where
//     the list does not allow it, and a write to a global (`x = …` without `var`, `Math.x = …`);
//   - a member the list does not have for its receiver: a write method or any other method of a
//     record, `gs.*` but getProperty (printing too: the result comes back through `return`), a
//     method on a value the analyzer cannot type that no listed value has, a member of such a value
//     read as a value under a name that is no field's and no listed method's, a reflective member
//     (`constructor`, `__proto__`, `caller`, Rhino's hooks, …) read, written or as an object
//     literal's key, and a member it cannot name where that matters;
//   - the top level's `arguments`, which are the run wrapper's: its A4S, with the write helpers;
//   - a call whose function the analyzer cannot resolve (`f()()`, `(0, f)()`, a parameter, a
//     variable holding anything but the script's own function), `.call`, `.apply` and `.bind` of
//     anything but the script's own function, or taken as a value, a callback of a built-in that is
//     not the script's own function or ECMAScript's own, `Object.create` with property descriptors
//     or a prototype the script does not own, `this`, `with`, a tagged template and `import()`;
//   - a function the script did not write as a value: a listed static or method, a method of
//     ECMAScript's own values, a prototype, a global's function, a listed function's member. It is
//     only called where it is named, tested (`typeof`, a condition, an operand) or given to a
//     built-in that calls it at once; kept in a variable, a literal, a member, a prototype, an
//     argument, a return or a thrown value it is refused, and so is any member read off it
//     (`.call`, `.apply`, `.bind`, `.valueOf`, which hands it back, any name);
//   - a call on the script's own value, or on one the analyzer cannot type, under a name where a
//     value that may be a function the script did not write may stand: put there by a literal, a
//     write, a getter, a prototype given to Object.create, a reviver's return (under any key of the
//     parsed value) or a write by a key the analyzer cannot tell (which may set the prototype, so
//     the written value's members count): the call runs what stands there, not the method of the name;
//   - a member the language or a built-in calls by itself (toJSON, a conversion, join, an
//     accessor's get or set, then, next, or a member the analyzer cannot name) given a value that
//     may be a function the script did not write, or a getter there that returns one;
//   - a write to anything but the script's own object and array literals: a record's field (a
//     write's preparation), a prototype, the run's parameters, a value the analyzer cannot type,
//     and a method that changes its receiver (`push`, `sort`, a Date setter, …) on a value the
//     script does not own;
//   - a query term (the table of `new GlideRecord(…)`, each argument of addQuery, addEncodedQuery,
//     get, orderBy, addAggregate, A4S.table, A4S.count, …) that is not a string, number or boolean
//     literal the analyzer can read: a parameter, `A4S.params.x`, a value read from a record;
//   - `javascript:` in a string of the script (a literal, a template's raw and cooked text, a run of
//     known strings joined by `+`, a value ctx.values resolves; one built at run time is not seen),
//     folded as Java folds case (ſ, ı, İ) and with whitespace or control characters inside the
//     keyword or before its colon taken as part of it, with no allow-list; `__a4s` in any name or
//     string;
//   - a script that does not parse, or that the analyzer failed on: one finding for the script.
// B-018's judge of `javascript:` in queries, with its allow-list, is a rule of its own: in a frame no
// allow-list applies, and nothing B-018 allows lifts this rule.

import type {
  AnyNode,
  AssignmentProperty,
  CallExpression,
  Identifier,
  MemberExpression,
  MethodDefinition,
  NewExpression,
  Property,
  PropertyDefinition,
  TemplateLiteral,
} from "../../../vendor/acorn/acorn.mjs";
import { CATALOGUE, SERVER_GLOBALS, lookupGlobal, lookupMethod, scopeNamespace, stripGlobal } from "../api.js";
import { childrenOf, isFunction, isVariableName, staticPropertyName } from "../ast.js";
import { FRAME_LIST, REFLECTIVE_MEMBERS, UNTYPED_METHODS, UNTYPED_QUERY_CALLS, frameGlobal, frameRow, type FrameRow } from "../frame-list.js";
import { JAVA_ROOTS } from "../java-roots.js";
import { FRAME_RULE, type PolicyFinding, type RuleDef } from "../policy/prerun.js";
import type { Binding } from "../scope.js";
import type { Position } from "../types.js";
import type { AbstractValue } from "../values.js";
import type { WalkContext, WalkRule } from "../walk.js";

/** FRAME-READ-STRICT for the policy's catalogue. Tier R: it never makes a script a write (`mode`), and it runs only in a frame. */
export const FRAME_RULE_DEFS: readonly RuleDef[] = [{ id: FRAME_RULE, tier: "R", suppressible: false }];

/** The fix of every finding; `next` lists what the list allows. */
export const FRAME_FIX = "Rewrite it with the listed read APIs and literal queries, return the result, and let the CLI write through the change set.";

const ECMASCRIPT_VALUES = frameRow("ecmascript-values");
const GLIDE_ELEMENT = frameRow("glide-element");

/** Built-ins that call a function they are given: the arguments they call. */
const CALLBACKS: Readonly<Record<string, readonly number[]>> = {
  every: [0],
  filter: [0],
  find: [0],
  findIndex: [0],
  findLast: [0],
  findLastIndex: [0],
  flatMap: [0],
  forEach: [0],
  map: [0],
  reduce: [0],
  reduceRight: [0],
  some: [0],
  sort: [0],
  replace: [1],
  replaceAll: [1],
};
/** Statics that call a function they are given (`JSON.parse(text, reviver)`). */
const STATIC_CALLBACKS: Readonly<Record<string, readonly number[]>> = { "JSON.parse": [1], "JSON.stringify": [1], "Array.from": [1] };
const CALL_METHODS: ReadonlySet<string> = new Set(["call", "apply", "bind"]);
/** gs calls that print or log: the result comes back through `return` instead. */
const PRINTING: ReadonlySet<string> = new Set([
  "print",
  "info",
  "log",
  "debug",
  "warn",
  "error",
  "addInfoMessage",
  "addErrorMessage",
  "logError",
  "logWarning",
]);
/** Record methods whose names a field may have, but which are no read: a member read of one is refused. */
const RECORD_WRITE_NAMES: ReadonlySet<string> = new Set(["insert", "update", "initialize", "operation", "changes"]);
/** Script includes the platform ships as globals (server-globals.json). */
const SCRIPT_INCLUDES: ReadonlySet<string> = new Set(["JSUtil", "ArrayUtil", "Class", "AbstractAjaxProcessor", "GSLog", "TableUtils", "DateTimeUtils"]);
/** A field's name: lower case, as the platform stores column names. */
const FIELD_NAME = /^[a-z][a-z0-9_]*$/;
/** An array's index. */
const INDEX = /^\d+$/;
const WRAPPER_NAME = /__a4s|__ai4snow/i;
/**
 * Lower-case names an untyped value may hold a function under that is no read: the catalogue's
 * effects, a record's writes, and the globals a script could otherwise reach (`eval`, `gs`, `java`,
 * `global`, …). Read as a value off a value the analyzer cannot type, each is refused.
 */
const NO_FIELD_NAMES: ReadonlySet<string> = new Set([
  ...CATALOGUE.methods.filter((entry) => entry.rule !== null || entry.dml).map((entry) => entry.method.replace(/\*$/, "")),
  ...RECORD_WRITE_NAMES,
  ...SERVER_GLOBALS.groups
    .filter((group) => ["ecmascript", "rhino", "rhino-java", "platform", "platform-internal", "wrapper"].includes(group.id))
    .flatMap((group) => group.names),
]);
/** Array methods that change the array they run on, and Date's setters: a write to their receiver. */
const RECEIVER_CHANGING: ReadonlySet<string> = new Set([
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
  ...ECMASCRIPT_VALUES.methods.filter((name) => /^set[A-Z]/.test(name)),
]);
/** Methods of ECMAScript's values that return an element, or what a callback returns: no new value. */
const NOT_FRESH: ReadonlySet<string> = new Set(["pop", "shift", "find", "findLast", "at", "reduce", "reduceRight"]);
/** Methods of ECMAScript's values that return their receiver: what they return is the value they ran on. */
const RETURNS_RECEIVER: ReadonlySet<string> = new Set(["sort", "reverse", "fill", "copyWithin", "valueOf"]);
/** ECMAScript's callables that may return what they are given (`Object(x)`, `RegExp(re)`): no new value. */
const PASS_THROUGH: ReadonlySet<string> = new Set(["Object", "RegExp"]);
/**
 * Members the language or a built-in calls on an object by itself: a conversion (`valueOf`,
 * `toString`, `toLocaleString`, Date's `toISOString`), JSON.stringify's `toJSON` (with a key the
 * script chooses), Array's `join`, a property descriptor's `get` and `set`, a thenable's `then`
 * and an iterator's `next`. A function there must be the script's own.
 */
const IMPLICIT_MEMBERS: ReadonlySet<string> = new Set(["toJSON", "toString", "valueOf", "toLocaleString", "toISOString", "join", "get", "set", "then", "next"]);
/** Names of a function every value of ECMAScript's own kinds inherits (Node's prototypes, and Rhino's toSource): a member read by one of them is a built-in. */
const BUILT_IN_METHODS: ReadonlySet<string> = new Set([
  "toSource",
  ...ECMASCRIPT_VALUES.methods,
  ...[Object.prototype, Array.prototype, String.prototype, Number.prototype, Boolean.prototype, Function.prototype, Date.prototype, RegExp.prototype].flatMap(
    (proto) => Object.getOwnPropertyNames(proto).filter((name) => typeof Object.getOwnPropertyDescriptor(proto, name)?.value === "function"),
  ),
]);
/** The functions a plain object inherits (Object.prototype's, and Rhino's toSource). */
const OBJECT_METHODS: ReadonlySet<string> = new Set([
  "toSource",
  ...Object.getOwnPropertyNames(Object.prototype).filter((name) => typeof Object.getOwnPropertyDescriptor(Object.prototype, name)?.value === "function"),
]);
/** The record reads the list has (GlideRecord's, GlideAggregate's, a field's), past ECMAScript's own names: a record answers each with a value, never a function. */
const RECORD_READS: ReadonlySet<string> = new Set(
  ["glide-record", "glide-aggregate", "glide-element"].flatMap((id) => frameRow(id).methods).filter((name) => !ECMASCRIPT_VALUES.methods.includes(name)),
);
/** Operators that convert an operand the platform made, by its own conversion (B-967; FIX-152). */
const CONVERTING_OPERATORS: ReadonlySet<string> = new Set(["+", "==", "!=", "<", "<=", ">", ">="]);
/** ECMAScript's functions that convert the value they are given. */
const CONVERTING_CALLS: ReadonlySet<string> = new Set(["String", "Number", "JSON.stringify", "parseInt", "parseFloat"]);
/** Record and field reads whose result is text or a number, never an object: a computed write of one sets no prototype. */
const TEXT_READS: ReadonlySet<string> = new Set([
  "getValue",
  "getDisplayValue",
  "getUniqueValue",
  "getAggregate",
  "getRowCount",
  "getTableName",
  "toString",
  "getRecordClassName",
  "getProperty",
]);

/** A field read as a value, which the platform may convert by its own code (B-967; FIX-152). */
const fieldValueMessage = (name: string, of: string): string =>
  `.${name} of ${of} is read as a value: it may be a field, which the platform converts by its own code where the value is used, and no PDI has confirmed what that runs; in a story frame read a field with getValue(), getDisplayValue() or another listed read.`;

/** Why a global outside the list is refused, past "not on the list". */
const GLOBAL_REASONS: Readonly<Record<string, string>> = {
  eval: "it runs code from a string",
  Function: "it runs code from a string",
  GlideEvaluator: "it runs code from a string",
  GlideScopedEvaluator: "it runs a script stored in a record",
  GlideFilter: "it evaluates a condition on the instance, and a condition may hold javascript:",
  global: "it reaches every global, script includes too",
  GlideQuery: "read with GlideRecord or GlideAggregate instead",
  // Java's ways, one set (java-roots.ts, FIX-159).
  ...Object.fromEntries([...JAVA_ROOTS].map((name) => [name, "it reaches Java classes directly"])),
};

// ---------------------------------------------------------------------------------------
// `javascript:` and the wrapper's names

const KEYWORD = "javascript:";

/**
 * True when a string may spell `javascript:` for the platform, folded as Java folds case (ſ U+017F
 * is s, ı U+0131 and İ U+0130 are i), with any whitespace or control character inside the keyword
 * or before its colon taken as part of it. Stricter still, and never looser: compatibility forms
 * (full-width letters) count as their letters, and format characters (zero-width ones) and
 * combining marks inside it as nothing. No allow-list: in a frame any such string is refused.
 */
export function spellsJavascript(text: string): boolean {
  if (text.length < KEYWORD.length) return false;
  return text
    .normalize("NFKC")
    .replace(/[\u0130\u0131]/g, "i")
    .replace(/\u017f/g, "s")
    .replace(/[\s\p{Cc}\p{Cf}\p{M}\p{Z}]+/gu, "")
    .toLowerCase()
    .includes(KEYWORD);
}

/** True when a name or string names the run's wrapper (`__a4s`, `__ai4snowResult`), in any case. */
export function namesWrapper(text: string): boolean {
  return WRAPPER_NAME.test(text);
}

// ---------------------------------------------------------------------------------------
// The list's words, for `next`

const and = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")}${items.length > 2 ? "," : ""} and ${items[items.length - 1]}`;

function rowWords(row: FrameRow): string | undefined {
  if (row.summary !== undefined && row.kind !== "ecmascript") return row.summary;
  switch (row.kind) {
    case "class": {
      const base = row.extends === undefined ? undefined : frameRow(row.extends);
      if (base) return `${and(row.names)} (${and(base.names)}'s methods, and ${row.methods.filter((m) => !base.methods.includes(m)).join(", ")})`;
      const table = row.query.includes("new") ? `new ${row.names[0]}('table') with a literal table, ` : "";
      return `${and(row.names)} (${table}${row.methods.join(", ")}${row.fields ? ", and reads of their fields" : ""})`;
    }
    case "value":
      return row === ECMASCRIPT_VALUES ? undefined : `${and(row.names)} (${row.methods.join(", ")})`;
    case "object":
      return and([...row.statics, ...row.data].map((member) => `${row.names[0]}.${member}`));
    case "ecmascript":
      return undefined;
  }
}

/** What the list allows, in words: every row, with ECMAScript's own objects and functions together. */
export function frameListWords(): string {
  const words = FRAME_LIST.rows.flatMap((row) => rowWords(row) ?? []);
  const own = FRAME_LIST.rows
    .filter((row) => row.kind === "ecmascript" && !row.value)
    .flatMap((row) => (row.summary !== undefined ? [row.summary] : row.names));
  return and([...words, `ECMAScript's own objects and functions (${own.join(", ")})`]);
}

/**
 * The `next` of a script FRAME-READ-STRICT refuses: what the list allows and how to rewrite the
 * script; `refused` is what the frame refuses with a rule's own text (B-947), `never` the never list's
 * own `next` when one of its rows blocks too.
 */
export function frameNext(hints: { unparsed?: boolean; refused?: string; never?: string } = {}): string {
  const parts: string[] = [];
  if (hints.unparsed) parts.push("The script does not parse, so the analyzer cannot check what it uses: fix the syntax first.");
  parts.push(
    `In a story frame a script only reads, with what FRAME-READ-STRICT's list (version ${FRAME_LIST.version}) allows: ${frameListWords()}.`,
    "Rewrite it: read with these and literal queries (each table, field, operator, value and encoded query a string, number or boolean literal, and no javascript: in any string), return the result instead of printing it, and let the CLI write through the change set.",
  );
  if (hints.refused) parts.push(hints.refused);
  if (hints.never) parts.push(hints.never);
  parts.push("No flag or comment lifts this.");
  return parts.join(" ");
}

/** The script-level finding of a framed script that does not parse, or that the analyzer failed on. */
export function frameUnparsedFinding(): PolicyFinding {
  return {
    rule: FRAME_RULE,
    action: "block",
    resolve: "none",
    line: 0,
    column: 0,
    snippet: "",
    message: "The script does not parse, so the analyzer cannot show that it reads only with the listed APIs: in a story frame it is refused until it parses.",
    fix: FRAME_FIX,
    certain: true,
  };
}

// ---------------------------------------------------------------------------------------
// Helpers

const unwrap = (node: AnyNode): AnyNode => (node.type === "ChainExpression" || node.type === "ParenthesizedExpression" ? unwrap(node.expression) : node);

const isWrapperNode = (node: AnyNode): boolean => node.type === "ChainExpression" || node.type === "ParenthesizedExpression";

const positionOf = (node: AnyNode): Position => ({ line: node.loc!.start.line, column: node.loc!.start.column + 1 });

const memberName = (node: MemberExpression, ctx: WalkContext): string | undefined =>
  staticPropertyName(node) ?? (node.computed ? ctx.values.stringOf(node.property) : undefined);

/** A name the script does not declare: a platform or ECMAScript global (an implicit one, written without `var`, too). */
const isGlobalId = (id: Identifier, ctx: WalkContext): boolean => {
  const binding = ctx.scopes.resolve(id);
  return !binding || binding.kind === "implicit";
};

/** A global and the members read off it (`A4S.params.x` is `A4S` with `params`, `x`); undefined for anything else. */
function globalPath(node: AnyNode, ctx: WalkContext): { root: string; path: string[] } | undefined {
  const target = unwrap(node);
  if (target.type === "Identifier") return isGlobalId(target, ctx) ? { root: target.name, path: [] } : undefined;
  if (target.type !== "MemberExpression") return undefined;
  const inner = globalPath(target.object, ctx);
  const name = memberName(target, ctx);
  return inner && name !== undefined ? { root: inner.root, path: [...inner.path, name] } : undefined;
}

/** A binding the script gives only functions or classes of its own: the walk reads their bodies. */
function isScriptFunction(binding: Binding | undefined): boolean {
  if (!binding || binding.kind === "implicit" || binding.definitions.length === 0) return false;
  return binding.definitions.every(
    (d) =>
      d.kind === "function" ||
      d.kind === "class" ||
      ((d.kind === "init" || d.kind === "assign") &&
        (d.value?.type === "FunctionExpression" || d.value?.type === "ArrowFunctionExpression" || d.value?.type === "ClassExpression")),
  );
}

const isFunctionNode = (node: AnyNode): boolean =>
  node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression" || node.type === "ClassExpression";

/** How a member or an identifier is used where it stands, past the parentheses and optional chains around it. */
type Use =
  | { kind: "call"; call: CallExpression }
  | { kind: "new"; call: NewExpression }
  | { kind: "via"; how: string; call: CallExpression }
  | { kind: "member"; member: MemberExpression }
  /** `value`: what `=` (or `||=`, `&&=`, `??=`) writes; `unknown`: destructuring or for…of, whose value the analyzer cannot see. */
  | { kind: "write"; value?: AnyNode; unknown?: boolean }
  | { kind: "delete" }
  | { kind: "typeof" }
  | { kind: "instanceof" }
  | { kind: "argument"; call: CallExpression | NewExpression; index: number }
  | { kind: "value" };

/** Assignments that write their right side as it is; any other (`+=`, `++`) writes a number or a string. */
const PLAIN_ASSIGNMENTS: ReadonlySet<string> = new Set(["=", "||=", "&&=", "??="]);

function useOf(node: AnyNode, ctx: WalkContext): Use {
  const ancestors = ctx.ancestors;
  let child: AnyNode = node;
  let i = ancestors.length - 1;
  while (i >= 0 && isWrapperNode(ancestors[i]!)) child = ancestors[i--]!;
  const parent = i >= 0 ? ancestors[i]! : undefined;
  if (!parent) return { kind: "value" };
  switch (parent.type) {
    case "CallExpression":
    case "NewExpression":
      if (parent.callee === child) return parent.type === "CallExpression" ? { kind: "call", call: parent } : { kind: "new", call: parent };
      return { kind: "argument", call: parent, index: parent.arguments.indexOf(child as (typeof parent.arguments)[number]) };
    case "MemberExpression": {
      if (parent.object !== child) return { kind: "value" };
      const name = staticPropertyName(parent);
      if (name !== undefined && CALL_METHODS.has(name)) {
        let outer: AnyNode = parent;
        let j = i - 1;
        while (j >= 0 && isWrapperNode(ancestors[j]!)) outer = ancestors[j--]!;
        const call = j >= 0 ? ancestors[j] : undefined;
        if (call?.type === "CallExpression" && call.callee === outer) return { kind: "via", how: name, call };
      }
      return { kind: "member", member: parent };
    }
    case "AssignmentExpression":
      if (parent.left !== child) return { kind: "value" };
      return PLAIN_ASSIGNMENTS.has(parent.operator) ? { kind: "write", value: parent.right } : { kind: "write" };
    case "AssignmentPattern":
    case "ForOfStatement":
      return parent.left === child ? { kind: "write", unknown: true } : { kind: "value" };
    case "ForInStatement":
      return parent.left === child ? { kind: "write" } : { kind: "value" };
    case "UpdateExpression":
      return { kind: "write" };
    case "ArrayPattern":
    case "RestElement":
      return { kind: "write", unknown: true };
    case "UnaryExpression":
      return parent.operator === "delete" ? { kind: "delete" } : parent.operator === "typeof" ? { kind: "typeof" } : { kind: "value" };
    case "BinaryExpression":
      return parent.operator === "instanceof" && parent.right === child ? { kind: "instanceof" } : { kind: "value" };
    case "Property":
      return parent.value === child && ancestors[i - 1]?.type === "ObjectPattern" ? { kind: "write", unknown: true } : { kind: "value" };
    default:
      return { kind: "value" };
  }
}

const isCalled = (use: Use): boolean => use.kind === "call" || use.kind === "via" || use.kind === "new";

/**
 * What a receiver is, for the list: a row's value (ECMAScript's own values are the script's: its
 * literals, strings and `new Date()`), read-only data the list names (`A4S.params`, `Math.PI`, a
 * listed function), a value the analyzer cannot type, or one made by a call already refused.
 */
type Receiver = { kind: "row"; row: FrameRow; label: string } | { kind: "data" } | { kind: "untyped" } | { kind: "made" };

const ECMASCRIPT_RECEIVER: Receiver = { kind: "row", row: ECMASCRIPT_VALUES, label: "an ECMAScript value" };
const DATA_RECEIVER: Receiver = { kind: "data" };
const UNTYPED_RECEIVER: Receiver = { kind: "untyped" };

function receiverOfValue(value: AbstractValue): Receiver {
  switch (value.kind) {
    case "GR": {
      const row = frameGlobal(value.class);
      return row ? { kind: "row", row, label: `a ${value.class} record` } : { kind: "made" };
    }
    case "Element":
      return { kind: "row", row: GLIDE_ELEMENT, label: "a field (GlideElement)" };
    case "Class": {
      const name = stripGlobal(value.name);
      const row = frameGlobal(name);
      if (row?.kind === "class") return { kind: "row", row, label: `a ${name}` };
      return row?.kind === "ecmascript" && row.new ? ECMASCRIPT_RECEIVER : { kind: "made" };
    }
    case "Str":
    case "Plain":
      return ECMASCRIPT_RECEIVER;
    case "Unknown":
      return { kind: "untyped" };
    default:
      // GlideQuery, GlideUser and GlideSession values come from a call refused where it is made.
      return { kind: "made" };
  }
}

/** The class a typed receiver's label names, for the catalogue's effects. */
const classOf = (receiver: Extract<Receiver, { kind: "row" }>): string =>
  receiver.row.kind === "value" ? receiver.row.names[0]! : receiver.label.replace(/^an? /, "").replace(/ record$/, "");

// ---------------------------------------------------------------------------------------
// The walk rule

/** FRAME-READ-STRICT as one rule of the shared walk; it runs only when the script is judged for a frame. */
export function frameRule(): WalkRule {
  const reported = new Set<string>();

  const report = (ctx: WalkContext, node: AnyNode, message: string): void => {
    const { line, column } = positionOf(node);
    const key = `${line}:${column}`;
    if (reported.has(key)) return;
    reported.add(key);
    const finding: PolicyFinding = {
      rule: FRAME_RULE,
      action: "block",
      resolve: "none",
      line,
      column,
      snippet: ctx.source?.snippet(line, column) ?? "",
      message,
      fix: FRAME_FIX,
      certain: true,
    };
    ctx.report(finding);
  };

  /**
   * Read-only data the list names: a member path under a listed global's data (`A4S.params.x`,
   * `Math.PI`), or a variable the script gives only such paths. The script cannot change it: a
   * write there, or a call that changes its receiver, is refused.
   */
  const isData = (node: AnyNode, ctx: WalkContext, depth = 0): boolean => {
    const target = unwrap(node);
    if (target.type === "Identifier") {
      if (isGlobalId(target, ctx) || depth >= 16) return false;
      const binding = ctx.scopes.resolve(target);
      return Boolean(
        binding &&
        binding.definitions.length > 0 &&
        binding.definitions.every((d) => (d.kind === "init" || d.kind === "assign") && d.value !== undefined && isData(d.value, ctx, depth + 1)),
      );
    }
    const global = globalPath(target, ctx);
    const row = global ? frameGlobal(global.root) : undefined;
    const first = global?.path[0];
    return Boolean(row && first !== undefined && !row.value && row.data.includes(first));
  };

  /** The receivers a node may be: by its kind of node first, then by its abstract values. */
  const receiversOf = (node: AnyNode, ctx: WalkContext): Receiver[] => {
    const target = unwrap(node);
    if (isFunctionNode(target) || target.type === "Literal" || target.type === "TemplateLiteral") return [ECMASCRIPT_RECEIVER];
    if (target.type === "Identifier" && !isGlobalId(target, ctx) && isScriptFunction(ctx.scopes.resolve(target))) return [ECMASCRIPT_RECEIVER];
    if (isData(target, ctx)) return [DATA_RECEIVER];
    const out = new Map<string, Receiver>();
    for (const value of ctx.values.valueOf(target)) {
      const receiver = receiverOfValue(value);
      out.set(receiver.kind === "row" ? `${receiver.row.id}:${receiver.label}` : receiver.kind, receiver);
    }
    return [...out.values()];
  };

  /** A write to a member: the object written, and what it writes (`"unknown"` for a destructuring or a loop's write). */
  /** `anyKey`: by a key the analyzer cannot tell, which may be `__proto__`, so the written value may become the object's prototype. */
  type MemberWrite = { object: AnyNode; value: AnyNode | "unknown"; anyKey?: boolean };
  /** What the script puts in its members, and each node's parent: gathered once, on first use. */
  let facts:
    | {
        parents: Map<AnyNode, AnyNode>;
        byName: Map<string, MemberWrite[]>;
        anyName: MemberWrite[];
        keyed: Map<string, AnyNode[]>;
        anyKey: AnyNode[];
        deleted: Set<string>;
        deletedAny: boolean;
      }
    | undefined;

  /**
   * Every write to a member in the script, by its name (`+=` and `++` write a number or a string
   * and are no entry), and under `anyName` the writes by a name the analyzer cannot tell, which
   * may be any (an index the analyzer knows is a number names no method, and is left out); every
   * value a literal or a class puts under a key (a getter's returns), and under `anyKey` those by a
   * key it cannot tell; the names `delete` removes; and each node's parent.
   */
  const factsOf = (ctx: WalkContext): NonNullable<typeof facts> => {
    if (facts) return facts;
    const parents = new Map<AnyNode, AnyNode>();
    const byName = new Map<string, MemberWrite[]>();
    const anyName: MemberWrite[] = [];
    const keyed = new Map<string, AnyNode[]>();
    const anyKey: AnyNode[] = [];
    const deleted = new Set<string>();
    let deletedAny = false;
    const add = (member: MemberExpression, value: AnyNode | "unknown"): void => {
      const name = memberName(member, ctx);
      if (name !== undefined) byName.set(name, [...(byName.get(name) ?? []), { object: member.object, value }]);
      else if (!(member.computed && numericKey(member.property, ctx))) anyName.push({ object: member.object, value, anyKey: true });
    };
    const put = (key: string | undefined, values: ReadonlyArray<AnyNode | undefined>): void => {
      const defined = values.filter((v): v is AnyNode => v !== undefined);
      if (key === undefined) anyKey.push(...defined);
      else keyed.set(key, [...(keyed.get(key) ?? []), ...defined]);
    };
    const memberKey = (node: MethodDefinition | PropertyDefinition): string | undefined =>
      node.computed
        ? ctx.values.stringOf(node.key)
        : node.key.type === "Identifier"
          ? node.key.name
          : node.key.type === "Literal"
            ? String(node.key.value)
            : "#";
    const targets = (pattern: AnyNode): void => {
      const target = unwrap(pattern);
      if (target.type === "MemberExpression") add(target, "unknown");
      else if (target.type === "ObjectPattern") for (const p of target.properties) targets(p.type === "RestElement" ? p.argument : p.value);
      else if (target.type === "ArrayPattern") {
        for (const e of target.elements) if (e) targets(e);
      } else if (target.type === "RestElement") targets(target.argument);
      else if (target.type === "AssignmentPattern") targets(target.left);
    };
    const stack: AnyNode[] = [ctx.program];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.type === "AssignmentExpression") {
        const left = unwrap(node.left);
        if (left.type !== "MemberExpression") targets(left);
        else if (PLAIN_ASSIGNMENTS.has(node.operator)) add(left, node.right);
      } else if ((node.type === "ForInStatement" || node.type === "ForOfStatement") && node.left.type !== "VariableDeclaration") {
        targets(node.left);
      } else if (node.type === "ObjectExpression") {
        for (const property of node.properties) {
          if (property.type === "SpreadElement") continue; // what a spread copies, a literal or a write put there first.
          const key = propertyName(property, ctx);
          if (property.kind === "get") put(key, returnsOf(property.value));
          else if (property.kind === "init") put(key, [property.value]);
        }
      } else if (node.type === "PropertyDefinition") {
        put(memberKey(node), [node.value ?? undefined]);
      } else if (node.type === "MethodDefinition") {
        put(memberKey(node), node.kind === "get" ? returnsOf(node.value) : node.kind === "method" ? [node.value] : []);
      } else if (node.type === "CallExpression" && revives(node, ctx)) {
        // A reviver's returns stand under keys of the parsed value that the text, not the script, names.
        const reviver = unwrap(node.arguments[1] as AnyNode);
        const binding = reviver.type === "Identifier" && !isGlobalId(reviver, ctx) ? ctx.scopes.resolve(reviver) : undefined;
        const functions = isFunctionNode(reviver)
          ? [reviver]
          : binding && isScriptFunction(binding)
            ? binding.definitions.map((d) => (d.kind === "function" || d.kind === "class" ? d.node : d.value!))
            : [];
        for (const fn of functions) put(undefined, returnsOf(fn));
      } else if (node.type === "UnaryExpression" && node.operator === "delete") {
        const target = unwrap(node.argument);
        const name = target.type === "MemberExpression" ? memberName(target, ctx) : undefined;
        if (name !== undefined) deleted.add(name);
        else if (target.type === "MemberExpression") deletedAny = true;
      }
      for (const child of childrenOf(node)) {
        parents.set(child.node, node);
        stack.push(child.node);
      }
    }
    facts = { parents, byName, anyName, keyed, anyKey, deleted, deletedAny };
    return facts;
  };

  /**
   * A parameter of a function written in place as JSON.parse's reviver: it gets a key, a string, and
   * the parsed value under it, JSON data whose members the reviver already revived, never a function.
   */
  const reviverParam = (fn: AnyNode, ctx: WalkContext): boolean => {
    if (!isFunctionNode(fn)) return false;
    const call = factsOf(ctx).parents.get(fn);
    return call?.type === "CallExpression" && call.arguments[1] === fn && revives(call, ctx);
  };

  /** `JSON.parse(text, reviver)`. */
  const revives = (call: CallExpression, ctx: WalkContext): boolean => {
    const callee = unwrap(call.callee);
    if (callee.type !== "MemberExpression" || memberName(callee, ctx) !== "parse" || call.arguments.length < 2) return false;
    const global = globalPath(callee.object, ctx);
    return global?.root === "JSON" && global.path.length === 0;
  };

  /** A key the analyzer knows is a number (`i` of a counting loop, `n + 1`): an index, which names no method. */
  const numericKey = (node: AnyNode, ctx: WalkContext, depth = 0): boolean => {
    const target = unwrap(node);
    if (depth >= 16) return false;
    switch (target.type) {
      case "Literal":
        return typeof target.value === "number";
      case "UpdateExpression":
        return true;
      case "UnaryExpression":
        return target.operator === "-" || target.operator === "+" || target.operator === "~";
      case "BinaryExpression":
        return target.operator === "+"
          ? target.left.type !== "PrivateIdentifier" && numericKey(target.left, ctx, depth + 1) && numericKey(target.right, ctx, depth + 1)
          : ["-", "*", "/", "%", "**", "|", "&", "^", "<<", ">>", ">>>"].includes(target.operator);
      case "Identifier": {
        if (isGlobalId(target, ctx)) return target.name === "NaN" || target.name === "Infinity";
        const definitions = ctx.scopes.resolve(target)?.definitions ?? [];
        return (
          definitions.length > 0 &&
          definitions.every(
            (d) =>
              d.kind === "update" ||
              (d.kind === "compound" && d.operator !== "+=" && d.operator !== "??=" && d.operator !== "||=" && d.operator !== "&&=") ||
              ((d.kind === "init" || d.kind === "assign") && d.value !== undefined && numericKey(d.value, ctx, depth + 1)),
          )
        );
      }
      default:
        return false;
    }
  };

  /** The writes that may reach a member `name` of a value made at `sites`: by that name or by one the analyzer cannot tell, on an object that may be one of them. */
  const writesReaching = (name: string, sites: readonly AnyNode[], ctx: WalkContext, depth: number): MemberWrite[] => {
    const { byName, anyName } = factsOf(ctx);
    return [...(byName.get(name) ?? []), ...anyName].filter((write) => {
      const written = sitesOf(write.object, ctx, depth + 1);
      return !written || written.some((site) => sites.includes(site));
    });
  };

  /** True inside a function the script wrote with `function`, whose `arguments` are its own (an arrow function has none). */
  const inScriptFunction = (node: AnyNode, ctx: WalkContext): boolean => {
    const { parents } = factsOf(ctx);
    for (let at = parents.get(node); at; at = parents.get(at)) if (at.type === "FunctionDeclaration" || at.type === "FunctionExpression") return true;
    return false;
  };

  const propertyName = (property: Property | AssignmentProperty, ctx: WalkContext): string | undefined =>
    property.computed
      ? ctx.values.stringOf(property.key)
      : property.key.type === "Identifier"
        ? property.key.name
        : property.key.type === "Literal"
          ? String(property.key.value)
          : undefined;

  /**
   * What a member of the script's own object literals may hold (`rels.children`): each literal's
   * value under its name, and whatever the script writes under that name, or under a name the
   * analyzer cannot tell, on an object that may be that literal; `missing` when a literal or an
   * array lacks it. Undefined when the analyzer cannot tell it all: an index, `length` or a name
   * every object inherits, a value made elsewhere than in a literal, a spread, an accessor or a
   * computed key in the literal, a destructuring write.
   */
  const memberValues = (member: MemberExpression, ctx: WalkContext, depth: number): { values: AnyNode[]; missing: boolean } | undefined => {
    const name = memberName(member, ctx);
    if (name === undefined || depth >= 16 || INDEX.test(name) || name === "length" || REFLECTIVE_MEMBERS.has(name) || BUILT_IN_METHODS.has(name))
      return undefined;
    const sites = sitesOf(member.object, ctx, depth + 1);
    if (!sites) return undefined;
    const values: AnyNode[] = [];
    let missing = false;
    for (const site of sites) {
      if (site.type !== "ObjectExpression") {
        if (site.type !== "ArrayExpression" && site.type !== "Literal" && site.type !== "TemplateLiteral") return undefined;
        missing = true;
        continue;
      }
      let found = false;
      for (const property of site.properties) {
        if (property.type === "SpreadElement") return undefined;
        const key = propertyName(property, ctx);
        if (key === undefined || (key === name && property.kind !== "init")) return undefined;
        if (key !== name) continue;
        values.push(property.value);
        found = true;
      }
      if (!found) missing = true;
    }
    for (const write of writesReaching(name, sites, ctx, depth)) {
      if (write.value === "unknown") return undefined;
      values.push(write.value);
      if (!write.anyKey) continue;
      // Written as the prototype, its members answer for the object's.
      const inherited = standingValues(write.value, name, ctx, depth + 1);
      if (!inherited) return undefined;
      values.push(...inherited);
    }
    return { values, missing };
  };

  /**
   * Where the values a node may hold are made: a literal, a function, `new` of ECMAScript's own, a
   * call's fresh result (a method that returns its receiver gives the receiver's), through
   * variables, `?:`, `||` and members of the script's own literals. Undefined when the analyzer
   * cannot tell them all (a parameter, a call of the script's own function, a member of anything
   * else): such a value may be any object.
   */
  const sitesOf = (node: AnyNode, ctx: WalkContext, depth: number): AnyNode[] | undefined => {
    const target = unwrap(node);
    if (depth >= 16) return undefined;
    const both = (a: AnyNode, b: AnyNode): AnyNode[] | undefined => {
      const left = sitesOf(a, ctx, depth + 1);
      const right = left && sitesOf(b, ctx, depth + 1);
      return right && [...left!, ...right];
    };
    switch (target.type) {
      case "ObjectExpression":
      case "ArrayExpression":
      case "Literal":
      case "TemplateLiteral":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
      case "ClassExpression":
        return [target];
      case "NewExpression": {
        if (!ownNew(target, ctx, depth)) return undefined;
        const first = target.arguments[0];
        const callee = unwrap(target.callee);
        if (callee.type !== "Identifier" || callee.name !== "Object" || first === undefined) return [target];
        const inner = first.type === "SpreadElement" ? undefined : sitesOf(first, ctx, depth + 1);
        return inner && [target, ...inner];
      }
      case "CallExpression": {
        const callee = unwrap(target.callee);
        const name = callee.type === "MemberExpression" ? memberName(callee, ctx) : undefined;
        if (callee.type === "MemberExpression" && name !== undefined && RETURNS_RECEIVER.has(name)) return sitesOf(callee.object, ctx, depth + 1);
        return isFresh(target, ctx, depth) ? [target] : undefined;
      }
      case "ConditionalExpression":
        return both(target.consequent, target.alternate);
      case "LogicalExpression":
        return both(target.left, target.right);
      case "MemberExpression": {
        const member = memberValues(target, ctx, depth + 1);
        if (!member) return undefined;
        const out: AnyNode[] = [];
        for (const value of member.values) {
          const inner = sitesOf(value, ctx, depth + 1);
          if (!inner) return undefined;
          out.push(...inner);
        }
        return out;
      }
      case "Identifier": {
        if (isGlobalId(target, ctx)) return undefined;
        const definitions = ctx.scopes.resolve(target)?.definitions ?? [];
        if (definitions.length === 0) return undefined;
        const out: AnyNode[] = [];
        for (const d of definitions) {
          const inner =
            d.kind === "function" || d.kind === "class"
              ? [d.node]
              : (d.kind === "init" || d.kind === "assign") && d.value
                ? sitesOf(d.value, ctx, depth + 1)
                : undefined;
          if (!inner) return undefined;
          out.push(...inner);
        }
        return out;
      }
      default:
        return undefined;
    }
  };

  /** `new` of ECMAScript's own constructors makes a new value; `new Object(x)` is `x` itself when `x` is an object. */
  const ownNew = (node: NewExpression, ctx: WalkContext, depth: number): boolean => {
    const callee = unwrap(node.callee);
    if (callee.type !== "Identifier" || !isGlobalId(callee, ctx)) return false;
    const row = frameGlobal(callee.name);
    if (!row || row.kind !== "ecmascript" || !row.new) return false;
    const first = node.arguments[0];
    return callee.name !== "Object" || first === undefined || (first.type !== "SpreadElement" && isOwned(first, ctx, depth + 1));
  };

  /**
   * A value the script made itself: its own object, array, string, number and function literals,
   * `new` of ECMAScript's own constructors, a fresh result of ECMAScript's own (`Object.keys(o)`,
   * `list.filter(f)`, `text.split(',')` on such a value), a variable or a member of its own object
   * literal that holds only those, and, inside a function it wrote, that function's `arguments`.
   * Not `null`, not a record and not a value the analyzer cannot type.
   */
  const isOwned = (node: AnyNode, ctx: WalkContext, depth = 0): boolean => {
    const target = unwrap(node);
    if (depth >= 16) return false;
    switch (target.type) {
      case "ObjectExpression":
      case "ArrayExpression":
      case "TemplateLiteral":
        return true;
      case "Literal":
        return target.value !== null;
      case "NewExpression":
        return ownNew(target, ctx, depth);
      case "CallExpression":
        return isFresh(target, ctx, depth);
      case "ConditionalExpression":
        return isOwned(target.consequent, ctx, depth + 1) && isOwned(target.alternate, ctx, depth + 1);
      case "LogicalExpression":
        return isOwned(target.left, ctx, depth + 1) && isOwned(target.right, ctx, depth + 1);
      case "MemberExpression": {
        const member = memberValues(target, ctx, depth + 1);
        return Boolean(member && !member.missing && member.values.every((v) => isOwned(v, ctx, depth + 1)));
      }
      case "Identifier": {
        if (isGlobalId(target, ctx)) return target.name === "arguments" && inScriptFunction(target, ctx);
        const binding = ctx.scopes.resolve(target);
        if (isScriptFunction(binding)) return true;
        if (!binding || binding.definitions.length === 0) return false;
        return binding.definitions.every((d) => (d.kind === "init" || d.kind === "assign") && d.value !== undefined && isOwned(d.value, ctx, depth + 1));
      }
      default:
        return isFunctionNode(target);
    }
  };

  /** Owned, or read-only data the list names (`A4S.params.x`), on every branch of `||`, `&&`, `??` and `?:`. */
  const ownedOrData = (node: AnyNode, ctx: WalkContext, depth: number): boolean => {
    const target = unwrap(node);
    if (depth >= 16) return false;
    if (target.type === "LogicalExpression") return ownedOrData(target.left, ctx, depth + 1) && ownedOrData(target.right, ctx, depth + 1);
    if (target.type === "ConditionalExpression") return ownedOrData(target.consequent, ctx, depth + 1) && ownedOrData(target.alternate, ctx, depth + 1);
    return isOwned(target, ctx, depth) || isData(target, ctx);
  };

  /** The receiver of a method that changes it (`list.push(x)`): owned, or a member of the script's own literal that may be missing (then the call throws). */
  const ownedReceiver = (node: AnyNode, ctx: WalkContext): boolean => {
    const target = unwrap(node);
    if (target.type !== "MemberExpression") return isOwned(target, ctx);
    const member = memberValues(target, ctx, 1);
    return Boolean(member && member.values.every((v) => isOwned(v, ctx, 1)));
  };

  /**
   * A call whose result is a new value or a primitive: ECMAScript's own statics (JSON.parse without
   * a reviver, which may return anything), its callable globals but `Object(x)` and `RegExp(re)`,
   * which may return what they are given, and a method of ECMAScript's own values that returns
   * neither an element nor what a callback returns, on a value the script owns or on data, where
   * no member the script writes can stand in for it.
   */
  const isFresh = (call: CallExpression, ctx: WalkContext, depth: number): boolean => {
    const callee = unwrap(call.callee);
    if (callee.type === "Identifier") {
      const row = isGlobalId(callee, ctx) ? frameGlobal(callee.name) : undefined;
      return Boolean(row && row.kind === "ecmascript" && row.call && !PASS_THROUGH.has(callee.name));
    }
    if (callee.type !== "MemberExpression") return false;
    const name = memberName(callee, ctx);
    if (name === undefined || CALL_METHODS.has(name)) return false;
    const global = globalPath(callee.object, ctx);
    if (global && global.path.length === 0) {
      if (global.root === "JSON")
        return name === "stringify" || (name === "parse" && call.arguments.length === 1 && call.arguments[0]!.type !== "SpreadElement");
      const row = frameGlobal(global.root);
      return Boolean(row && row.kind === "ecmascript" && row.statics.includes(name));
    }
    if (!ECMASCRIPT_VALUES.methods.includes(name) || NOT_FRESH.has(name)) return false;
    return ownedOrData(callee.object, ctx, depth + 1) && unshadowed(callee.object, name, ctx, depth + 1);
  };

  /**
   * True when no member the script defines can stand in for ECMAScript's method `name` on this
   * value: data (whose members are no functions), or a value whose every site is a literal without
   * such a key, a fresh result or ECMAScript's own object, where no write by that name (or by a name
   * the analyzer cannot tell) may reach it.
   */
  const unshadowed = (node: AnyNode, name: string, ctx: WalkContext, depth: number): boolean => {
    const target = unwrap(node);
    if (depth >= 16) return false;
    if (target.type === "LogicalExpression") return unshadowed(target.left, name, ctx, depth + 1) && unshadowed(target.right, name, ctx, depth + 1);
    if (target.type === "ConditionalExpression")
      return unshadowed(target.consequent, name, ctx, depth + 1) && unshadowed(target.alternate, name, ctx, depth + 1);
    if (isData(target, ctx)) return true;
    const sites = sitesOf(target, ctx, depth + 1);
    if (!sites) return false;
    for (const site of sites) {
      if (site.type === "ObjectExpression") {
        for (const property of site.properties) {
          if (property.type === "SpreadElement") return false;
          const key = propertyName(property, ctx);
          if (key === undefined || key === name) return false;
        }
      } else if (site.type === "CallExpression") {
        // A fresh result has no member of its own, but Object.create's answers with its prototype's.
        const callee = unwrap(site.callee);
        const global = callee.type === "MemberExpression" ? globalPath(callee.object, ctx) : undefined;
        if (callee.type !== "MemberExpression" || memberName(callee, ctx) !== "create" || global?.root !== "Object" || global.path.length !== 0) continue;
        const prototype = site.arguments[0];
        if (prototype === undefined || (prototype.type === "Literal" && prototype.value === null)) continue;
        if (prototype.type === "SpreadElement" || !unshadowed(prototype, name, ctx, depth + 1)) return false;
      }
    }
    return writesReaching(name, sites, ctx, depth).length === 0;
  };

  /** A call of a listed static (not ECMAScript's) or of a typed value's listed method: it returns the platform's value, never a function. */
  const listedResult = (call: CallExpression, ctx: WalkContext): boolean => {
    const callee = unwrap(call.callee);
    if (callee.type !== "MemberExpression") return false;
    const name = memberName(callee, ctx);
    if (name === undefined || CALL_METHODS.has(name)) return false;
    const global = globalPath(callee.object, ctx);
    if (global) {
      const row = global.path.length === 0 ? frameGlobal(global.root) : undefined;
      if (!row || row.kind === "ecmascript" || !row.statics.includes(name)) return false;
      if (call.arguments.some((arg) => arg.type === "SpreadElement")) return false;
      if (global.root === "JSON" && name === "parse") return call.arguments.length === 1;
      // gs.getProperty returns its default when the property is not set.
      const fallback = global.root === "gs" && name === "getProperty" ? call.arguments[1] : undefined;
      return fallback === undefined || noForeignFunction(fallback, ctx);
    }
    const receivers = receiversOf(callee.object, ctx);
    return receivers.length > 0 && receivers.every((r) => r.kind === "row" && r.row !== ECMASCRIPT_VALUES && r.row.methods.includes(name));
  };

  /** What a function returns: an arrow's expression body, or each `return`'s value outside its inner functions (undefined for a bare `return`). */
  const returnsOf = (fn: AnyNode): Array<AnyNode | undefined> => {
    if (fn.type === "ArrowFunctionExpression" && fn.expression) return [fn.body];
    if (!isFunction(fn)) return []; // a class: called without new, it throws.
    const out: Array<AnyNode | undefined> = [];
    const stack: AnyNode[] = [fn.body];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (node.type === "ReturnStatement") out.push(node.argument ?? undefined);
      if (isFunction(node) || node.type === "ClassDeclaration" || node.type === "ClassExpression") continue;
      for (const child of childrenOf(node)) stack.push(child.node);
    }
    return out;
  };

  /** Calls of untypedRead under way: one that reaches itself again adds no function of its own. */
  const reading = new Set<AnyNode>();

  /**
   * A record read the list has, called on a value the analyzer cannot type: a record answers with a
   * value; anything the script put under that name is no function, or its own function whose
   * returns are none (a call that reaches itself again adds nothing).
   */
  const untypedRead = (call: CallExpression, ctx: WalkContext, depth: number): boolean => {
    const callee = unwrap(call.callee);
    if (callee.type !== "MemberExpression") return false;
    const name = memberName(callee, ctx);
    if (name === undefined || !RECORD_READS.has(name)) return false;
    const receivers = receiversOf(callee.object, ctx);
    if (receivers.length === 0 || !receivers.every((r) => r.kind === "untyped")) return false;
    if (reading.has(call)) return true;
    reading.add(call);
    try {
      const standing = standingValues(callee.object, name, ctx, depth + 1);
      return Boolean(standing && standing.every((value) => noForeignFunction(value, ctx, depth + 1) && ownReturnsNoForeign(value, ctx, depth + 1)));
    } finally {
      reading.delete(call);
    }
  };

  /** A function the script wrote, each of whose returns is no function it did not write; any other value is none to call. */
  const ownReturnsNoForeign = (value: AnyNode, ctx: WalkContext, depth: number): boolean => {
    const target = unwrap(value);
    let functions: AnyNode[] = [];
    if (isFunctionNode(target)) functions = [target];
    else if (target.type === "Identifier" && !isGlobalId(target, ctx)) {
      const binding = ctx.scopes.resolve(target);
      if (binding && isScriptFunction(binding)) functions = binding.definitions.map((d) => (d.kind === "function" || d.kind === "class" ? d.node : d.value!));
    }
    return functions.every((fn) => returnsOf(fn).every((v) => v === undefined || noForeignFunction(v, ctx, depth + 1)));
  };

  /** A call of the script's own function, each of whose `return`s gives the script's own function or no function. */
  const ownResult = (call: CallExpression, ctx: WalkContext, depth: number): boolean => {
    const callee = unwrap(call.callee);
    let functions: AnyNode[];
    if (isFunctionNode(callee)) functions = [callee];
    else if (callee.type === "Identifier" && !isGlobalId(callee, ctx)) {
      const binding = ctx.scopes.resolve(callee);
      if (!binding || !isScriptFunction(binding)) return false;
      functions = binding.definitions.map((d) => (d.kind === "function" || d.kind === "class" ? d.node : d.value!));
    } else return false;
    return functions.every((fn) => returnsOf(fn).every((value) => value === undefined || noForeignFunction(value, ctx, depth + 1)));
  };

  /**
   * True when a value is a function the script wrote or no function at all: what a member the
   * language or a built-in calls by itself (toJSON, a conversion, an accessor) may hold. A literal,
   * an operator's result, data, a fresh or listed call's result, the script's own function and
   * what its returns give are; a member read off anything but data or the script's own literal, a
   * parameter, a listed method taken as a value and a global but a constant are not.
   */
  const noForeignFunction = (node: AnyNode, ctx: WalkContext, depth = 0): boolean => {
    const target = unwrap(node);
    if (depth >= 16) return false;
    switch (target.type) {
      case "FunctionExpression":
      case "ArrowFunctionExpression":
      case "ClassExpression":
      case "Literal":
      case "TemplateLiteral":
      case "ObjectExpression":
      case "ArrayExpression":
      case "BinaryExpression":
      case "UnaryExpression":
      case "UpdateExpression":
        return true;
      case "ConditionalExpression":
        return noForeignFunction(target.consequent, ctx, depth + 1) && noForeignFunction(target.alternate, ctx, depth + 1);
      case "LogicalExpression":
        // `a && b` gives `a` only when it is falsy, and a function never is.
        return (target.operator === "&&" || noForeignFunction(target.left, ctx, depth + 1)) && noForeignFunction(target.right, ctx, depth + 1);
      case "SequenceExpression":
        return noForeignFunction(target.expressions[target.expressions.length - 1]!, ctx, depth + 1);
      case "AssignmentExpression":
        return !PLAIN_ASSIGNMENTS.has(target.operator) || noForeignFunction(target.right, ctx, depth + 1);
      case "NewExpression": {
        const callee = unwrap(target.callee);
        const row = callee.type === "Identifier" && isGlobalId(callee, ctx) ? frameGlobal(callee.name) : undefined;
        if (!row?.new) return false;
        const first = target.arguments[0];
        if (row.kind !== "ecmascript" || !row.names.includes("Object") || first === undefined) return true;
        return first.type !== "SpreadElement" && noForeignFunction(first, ctx, depth + 1);
      }
      case "CallExpression":
        return isFresh(target, ctx, depth) || listedResult(target, ctx) || ownResult(target, ctx, depth) || untypedRead(target, ctx, depth);
      case "Identifier": {
        if (isGlobalId(target, ctx)) return Boolean(frameGlobal(target.name)?.value);
        const binding = ctx.scopes.resolve(target);
        if (!binding) return false;
        if (isScriptFunction(binding)) return true;
        return binding.definitions.every(
          (d) =>
            d.kind === "compound" ||
            d.kind === "update" ||
            reviverParam(d.node, ctx) ||
            ((d.kind === "init" || d.kind === "assign") && d.value !== undefined && noForeignFunction(d.value, ctx, depth + 1)),
        );
      }
      case "MemberExpression": {
        if (isData(target, ctx)) return true;
        // A record's field is a GlideElement, which is no function.
        const name = memberName(target, ctx);
        const receivers = receiversOf(target.object, ctx);
        const field = (r: Receiver): boolean =>
          r.kind === "row" &&
          r.row !== ECMASCRIPT_VALUES &&
          Boolean(r.row.fields) &&
          name !== undefined &&
          FIELD_NAME.test(name) &&
          !r.row.methods.includes(name) &&
          !RECORD_WRITE_NAMES.has(name) &&
          !NO_FIELD_NAMES.has(name);
        if (receivers.length > 0 && receivers.every(field)) return true;
        const member = memberValues(target, ctx, depth + 1);
        return Boolean(member && member.values.every((v) => noForeignFunction(v, ctx, depth + 1)));
      }
      default:
        return false;
    }
  };

  /** The literal a query term is: a string, number or boolean the analyzer can read, through constants too; undefined otherwise. */
  const literalOf = (node: AnyNode, ctx: WalkContext, depth = 0): string | number | boolean | undefined => {
    const target = unwrap(node);
    if (target.type === "Literal") {
      if ("regex" in target && target.regex) return undefined;
      return typeof target.value === "string" || typeof target.value === "number" || typeof target.value === "boolean" ? target.value : undefined;
    }
    if (target.type === "UnaryExpression" && (target.operator === "-" || target.operator === "+")) {
      const inner = unwrap(target.argument);
      if (inner.type === "Literal" && typeof inner.value === "number") return target.operator === "-" ? -inner.value : inner.value;
      return undefined;
    }
    const text = ctx.values.stringOf(target);
    if (text !== undefined) return text;
    if (target.type !== "Identifier" || depth >= 16) return undefined;
    const binding = ctx.scopes.resolve(target);
    if (!binding || binding.kind === "implicit" || binding.definitions.length === 0) return undefined;
    let value: string | number | boolean | undefined;
    for (const d of binding.definitions) {
      if ((d.kind !== "init" && d.kind !== "assign") || !d.value) return undefined;
      const next = literalOf(d.value, ctx, depth + 1);
      if (next === undefined || (value !== undefined && next !== value)) return undefined;
      value = next;
    }
    return value;
  };

  /** Every argument of a query call is a literal the analyzer can read, and no such string spells javascript:. */
  const queryTerms = (ctx: WalkContext, call: CallExpression | NewExpression, what: string, needed: number): void => {
    if (call.arguments.length < needed) {
      report(ctx, call, `${what} names no table: in a story frame every query term is a literal the analyzer can read.`);
      return;
    }
    for (const arg of call.arguments) {
      if (arg.type === "SpreadElement") {
        report(ctx, arg, `A spread argument of ${what} hides its query terms: in a story frame every query term is a literal the analyzer can read.`);
        continue;
      }
      const literal = literalOf(arg, ctx);
      if (literal === undefined) {
        report(
          ctx,
          arg,
          `A query term of ${what} is not a literal: in a story frame each table, field, operator, value and encoded query is a string, number or boolean literal the analyzer can read (a parameter, A4S.params, a value read from a record or a variable written more than once is not).`,
        );
      } else if (typeof literal === "string" && spellsJavascript(literal)) {
        report(ctx, arg, `A query term of ${what} holds javascript:, which the instance runs as a script: in a story frame no string spells it.`);
      }
    }
  };

  /**
   * A function given to a built-in that calls it: the script's own, or data that is no function.
   * ECMAScript's own callables and the listed statics are not (B-967; FIX-152): the built-in runs
   * them with the receiver it passes, and no PDI has confirmed that Rhino's ignore it.
   */
  const callbackOk = (arg: AnyNode, ctx: WalkContext): boolean => {
    const target = unwrap(arg);
    if (isFunctionNode(target) || target.type === "Literal" || target.type === "TemplateLiteral") return true;
    if (target.type === "ArrayExpression" || target.type === "ObjectExpression") return true;
    if (target.type === "Identifier") {
      if (isGlobalId(target, ctx)) {
        const row = frameGlobal(target.name);
        return Boolean(row && row.kind === "ecmascript" && row.value && !row.call);
      }
      if (isScriptFunction(ctx.scopes.resolve(target))) return true;
    }
    const global = globalPath(target, ctx);
    if (global) {
      const row = frameGlobal(global.root);
      const first = global.path[0];
      return Boolean(row && first !== undefined && row.data.includes(first));
    }
    return ctx.values.valueOf(target).every((v) => v.kind === "Str" || v.kind === "Plain");
  };

  const callbacks = (ctx: WalkContext, call: CallExpression, name: string, indices: readonly number[]): void => {
    const last = Math.max(...indices);
    if (call.arguments.some((arg, i) => arg.type === "SpreadElement" && i <= last)) {
      report(ctx, call, `${name}() is given a spread argument it may call: in a story frame a callback is one the analyzer can see.`);
      return;
    }
    for (const index of indices) {
      const arg = call.arguments[index];
      if (arg && !callbackOk(arg, ctx)) {
        report(
          ctx,
          arg,
          `${name}() is given a function that is not the script's own, which it would call with a receiver of its choosing: in a story frame a callback is one of the script's own functions.`,
        );
      }
    }
  };

  /** The arguments a built-in calls, by the name it is called by and the global it hangs off, if any. */
  const callbackIndices = (name: string, global: { root: string; path: string[] } | undefined): readonly number[] | undefined =>
    (global && global.path.length === 0 ? STATIC_CALLBACKS[`${global.root}.${name}`] : undefined) ??
    (Object.hasOwn(CALLBACKS, name) ? CALLBACKS[name] : undefined);

  /** A method's note: what the platform's catalogue says it does. */
  const effectNote = (cls: string, name: string): string => {
    const effect = lookupMethod(cls, name).find((entry) => entry.rule !== null);
    return effect ? `: it ${effect.effect}, and in a story frame only the change set writes` : "";
  };

  /**
   * The argument at `index` is one a built-in calls at once (`list.map(f)`), judged by callbacks():
   * the built-in's own method, not a function the script put under its name.
   */
  const callbackSlot = (call: CallExpression | NewExpression, index: number, ctx: WalkContext): boolean => {
    if (call.type !== "CallExpression" || index < 0) return false;
    const callee = unwrap(call.callee);
    if (callee.type !== "MemberExpression") return false;
    const name = memberName(callee, ctx);
    const global = globalPath(callee.object, ctx);
    if (name === undefined || !callbackIndices(name, global)?.includes(index)) return false;
    if (global && global.path.length === 0) return true;
    const standing = standingValues(callee.object, name, ctx);
    return Boolean(standing && standing.length === 0);
  };

  /**
   * True when a value may be kept or handed on from where it stands: into a variable, a literal, a
   * member, an argument, a return or a thrown value, through `||`, `?:` and the like. A call of it,
   * a test (`if`, `?:`, a loop's), an operand (`typeof`, `!`, `===`, `+`), a discarded
   * expression, a template's text, a computed key, a member read off it and the slot of a built-in
   * that calls it at once keep nothing.
   */
  const escapes = (node: AnyNode, ctx: WalkContext): boolean => {
    const ancestors = ctx.ancestors;
    let child: AnyNode = node;
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const parent = ancestors[i]!;
      switch (parent.type) {
        case "ParenthesizedExpression":
        case "ChainExpression":
          child = parent;
          continue;
        case "LogicalExpression":
          // `f && f(x)`: a function is never falsy, so the left of `&&` is never the result.
          if (parent.operator === "&&" && parent.left === child) return false;
          child = parent;
          continue;
        case "ConditionalExpression":
          if (parent.test === child) return false;
          child = parent;
          continue;
        case "SequenceExpression":
          if (parent.expressions[parent.expressions.length - 1] !== child) return false;
          child = parent;
          continue;
        case "UnaryExpression":
        case "BinaryExpression":
        case "ExpressionStatement":
        case "IfStatement":
        case "WhileStatement":
        case "DoWhileStatement":
        case "ForStatement":
        case "SwitchStatement":
        case "SwitchCase":
        case "TemplateLiteral":
        case "MemberExpression":
          return false;
        case "ForInStatement":
          return parent.right !== child;
        case "CallExpression":
        case "NewExpression":
          if (parent.callee === child) return false;
          return !callbackSlot(parent, parent.arguments.indexOf(child as (typeof parent.arguments)[number]), ctx);
        default:
          return true;
      }
    }
    return true;
  };

  /** The message of a function the script did not write, kept or handed on. */
  const keptMessage = (what: string): string =>
    `${what} is a function the script did not write, kept or handed on here: in a story frame such a function is only called where it is named, or given to a built-in that calls it at once, so the analyzer sees every call of it.`;

  /**
   * True when `object.name`, read off this receiver, may be a function the script did not write: a
   * typed value's listed method, a method a value the analyzer cannot type may have, ECMAScript's
   * own method of a value (not a member the script's own literal defines itself, and of a plain
   * literal or of A4S.params only Object.prototype's).
   */
  const foreignMember = (object: AnyNode, receiver: Receiver, name: string, ctx: WalkContext): boolean => {
    switch (receiver.kind) {
      case "untyped":
        return UNTYPED_METHODS.has(name);
      case "data": {
        if (!BUILT_IN_METHODS.has(name)) return false;
        const global = globalPath(object, ctx);
        const params = global?.root === "A4S" && global.path.length === 1 && global.path[0] === "params";
        return !params || OBJECT_METHODS.has(name);
      }
      case "row": {
        if (receiver.row !== ECMASCRIPT_VALUES) return receiver.row.methods.includes(name);
        if (!BUILT_IN_METHODS.has(name)) return false;
        const { deleted, deletedAny } = factsOf(ctx);
        const sites = sitesOf(object, ctx, 0);
        if (!sites || sites.length === 0 || !sites.every((site) => site.type === "ObjectExpression")) return true;
        if (!OBJECT_METHODS.has(name)) return false;
        if (deleted.has(name) || deletedAny) return true;
        return !sites.every((site) =>
          (site as Extract<AnyNode, { type: "ObjectExpression" }>).properties.some(
            (property) => property.type === "Property" && property.kind === "init" && propertyName(property, ctx) === name,
          ),
        );
      }
      default:
        return false;
    }
  };

  /**
   * What the script put where a call of `name` on this value would find it, besides the built-in or
   * platform method of that name: a literal's value (a getter's returns), what a write gives that
   * name, a prototype's given to Object.create; for a value the analyzer cannot place, whatever the
   * script puts under that name anywhere (or under a key it cannot tell). Undefined when the
   * analyzer cannot tell them all: a spread or a key it cannot tell in the value's literal, a
   * destructuring write.
   */
  const standingValues = (object: AnyNode, name: string, ctx: WalkContext, depth = 0): AnyNode[] | undefined => {
    const target = unwrap(object);
    if (depth >= 16) return undefined;
    // A value reached again through its own writes adds nothing the first visit does not gather.
    const visiting = standing.get(target) ?? new Set<string>();
    if (visiting.has(name)) return [];
    visiting.add(name);
    standing.set(target, visiting);
    try {
      return standingOf(target, name, ctx, depth);
    } finally {
      visiting.delete(name);
    }
  };

  /** standingValues' visits under way, by node and name. */
  const standing = new Map<AnyNode, Set<string>>();

  const standingOf = (target: AnyNode, name: string, ctx: WalkContext, depth: number): AnyNode[] | undefined => {
    const both = (a: AnyNode, b: AnyNode): AnyNode[] | undefined => {
      const left = standingValues(a, name, ctx, depth + 1);
      const right = left && standingValues(b, name, ctx, depth + 1);
      return right && [...left!, ...right];
    };
    if (target.type === "LogicalExpression") return both(target.left, target.right);
    if (target.type === "ConditionalExpression") return both(target.consequent, target.alternate);
    if (isData(target, ctx)) return [];
    const { byName, anyName, keyed, anyKey } = factsOf(ctx);
    const values: AnyNode[] = [];
    const sites = sitesOf(target, ctx, depth + 1);
    const writes = sites ? writesReaching(name, sites, ctx, depth) : [...(byName.get(name) ?? []), ...anyName];
    for (const write of writes) {
      if (write.value === "unknown") return undefined;
      values.push(write.value);
      if (!write.anyKey) continue;
      // A write by a key the analyzer cannot tell may set the prototype: the written value's members stand there too.
      const inherited = standingValues(write.value, name, ctx, depth + 1);
      if (!inherited) return undefined;
      values.push(...inherited);
    }
    if (!sites) return [...values, ...(keyed.get(name) ?? []), ...anyKey];
    for (const site of sites) {
      if (site.type === "ObjectExpression") {
        for (const property of site.properties) {
          if (property.type === "SpreadElement") return undefined;
          const key = propertyName(property, ctx);
          if (key === undefined) return undefined;
          if (key !== name) continue;
          if (property.kind === "get") values.push(...returnsOf(property.value).filter((v): v is AnyNode => v !== undefined));
          else if (property.kind === "init") values.push(property.value);
        }
      } else if (site.type === "CallExpression" && isObjectCreate(site, ctx)) {
        const prototype = site.arguments[0];
        if (prototype === undefined || (prototype.type === "Literal" && prototype.value === null)) continue;
        if (prototype.type === "SpreadElement") return undefined;
        const inner = standingValues(prototype, name, ctx, depth + 1);
        if (!inner) return undefined;
        values.push(...inner);
      }
    }
    return values;
  };

  /** `Object.create(…)`. */
  const isObjectCreate = (call: CallExpression, ctx: WalkContext): boolean => {
    const callee = unwrap(call.callee);
    if (callee.type !== "MemberExpression" || memberName(callee, ctx) !== "create") return false;
    const global = globalPath(callee.object, ctx);
    return global?.root === "Object" && global.path.length === 0;
  };

  /** A member read off a listed global itself: `gs.getProperty`, `Math.floor`, `A4S.params`, `Array.prototype`. */
  const globalMember = (ctx: WalkContext, node: MemberExpression, root: FrameRow, owner: string, name: string | undefined, use: Use): void => {
    if (root.value) {
      // `arguments[0]`: a value, whose members are its own.
      valueMember(ctx, node, name, use);
      return;
    }
    if (name === undefined) {
      report(ctx, node, `A member of ${owner} the analyzer cannot name is used: in a story frame a script names every call it makes.`);
      return;
    }
    if (name === "prototype" && root.kind === "ecmascript" && root.new) {
      report(
        ctx,
        node,
        `${owner}.prototype is read: in a story frame a script reads no prototype, whose methods are functions it did not write; it calls the method on its own value instead.`,
      );
      return;
    }
    if (REFLECTIVE_MEMBERS.has(name)) {
      report(ctx, node, `.${name} reaches ${REFLECTIVE_MEMBERS.get(name)}: in a story frame a script does not use it.`);
      return;
    }
    if (use.kind === "write" || use.kind === "delete") {
      report(ctx, node, `This changes ${owner}.${name}, a global: in a story frame a script changes no global.`);
      return;
    }
    if (use.kind === "new") {
      report(ctx, node, `new ${owner}.${name}() is not on the frame's read list.`);
      return;
    }
    if (root.statics.includes(name)) {
      if (!isCalled(use) && escapes(node, ctx)) report(ctx, node, keptMessage(`${owner}.${name}`));
      return;
    }
    if (root.data.includes(name) && !isCalled(use)) return;
    const only = root.statics.length > 0 ? `; of ${owner} the list has only ${and(root.statics)}` : "";
    let note = "";
    if (owner === "gs" && PRINTING.has(name)) note = ": printing is outside the list, as the result comes back through return";
    else if (owner === "gs" && name === "include") note = ": it loads a script include, whose code the analyzer does not see";
    else note = effectNote(owner, name);
    report(ctx, node, `${owner}.${name} is not on the frame's read list${only}${note}.`);
  };

  /**
   * Whether a receiver has a member on the list; the refusal's message when it has not. `chained`:
   * the member is only read to read its own member or test its type (`gr.state.toString()`), not
   * used as a value, which the platform may convert (B-967; FIX-152).
   */
  const memberProblem = (receiver: Exclude<Receiver, { kind: "made" }>, name: string | undefined, called: boolean, chained = false): string | undefined => {
    if (name === undefined) {
      if (called) return "A method the analyzer cannot name is called: in a story frame a script names every call it makes.";
      if (receiver.kind === "untyped")
        return "A member of a value the analyzer cannot type is read by a name it cannot tell: in a story frame a script reads only fields and listed methods of such a value.";
      if (receiver.kind === "row" && receiver.row !== ECMASCRIPT_VALUES)
        return `A member of ${receiver.label} the analyzer cannot name is read: in a story frame a script names every field and method of a record it uses.`;
      return undefined;
    }
    if (receiver.kind === "data") {
      if (!called) return undefined;
      if (!ECMASCRIPT_VALUES.methods.includes(name))
        return `${name}() on a parameter or a constant is not on the frame's read list: in a story frame such data has ECMAScript's own methods only.`;
      if (RECEIVER_CHANGING.has(name))
        return `${name}() changes a parameter or a constant: in a story frame a script changes only its own object and array literals.`;
      return undefined;
    }
    if (receiver.kind === "untyped") {
      if (called) {
        if (!UNTYPED_METHODS.has(name))
          return `${name}() is called on a value the analyzer cannot type, and no value on the frame's read list has ${name}: in a story frame a script calls only the listed read methods.`;
        if (RECEIVER_CHANGING.has(name))
          return `${name}() changes a value the analyzer cannot type, which may be a record or an object every script shares: in a story frame a script changes only its own object and array literals.`;
        return undefined;
      }
      if (UNTYPED_METHODS.has(name) || INDEX.test(name) || name === "length") return undefined;
      if (FIELD_NAME.test(name) && !NO_FIELD_NAMES.has(name)) return chained ? undefined : fieldValueMessage(name, "a value the analyzer cannot type");
      return `.${name} of a value the analyzer cannot type is read as a value: it is no field and no method the frame's read list has, so in a story frame the script does not take it.`;
    }
    const row = receiver.row;
    if (row.methods.includes(name)) return undefined;
    if (!called && row === ECMASCRIPT_VALUES) return undefined;
    if (!called && row.fields && FIELD_NAME.test(name) && !RECORD_WRITE_NAMES.has(name)) return chained ? undefined : fieldValueMessage(name, receiver.label);
    return called
      ? `${name}() on ${receiver.label} is not on the frame's read list${effectNote(classOf(receiver), name)}.`
      : `.${name} on ${receiver.label} is not on the frame's read list: it is no field, and no read method the list has.`;
  };

  /** A member of a value the analyzer can type or not: read, called or written. `receivers` overrides what the member's object is. */
  const valueMember = (ctx: WalkContext, node: MemberExpression, name: string | undefined, use: Use, receivers?: Receiver[]): void => {
    if (name !== undefined && REFLECTIVE_MEMBERS.has(name)) {
      report(ctx, node.property, `.${name} reaches ${REFLECTIVE_MEMBERS.get(name)}: in a story frame a script neither reads nor writes it.`);
      return;
    }
    if (use.kind === "write" || use.kind === "delete") {
      writeMember(ctx, node, name, use, receivers);
      return;
    }
    if (name !== undefined && CALL_METHODS.has(name)) {
      // `f.call(…)` is judged as a call of `f`; taken as a value, it calls later what the analyzer cannot see.
      if (use.kind !== "call")
        report(ctx, node.property, `.${name} is taken as a value: in a story frame it is only called, so the analyzer sees what it calls.`);
      return;
    }
    if (use.kind === "new") {
      report(
        ctx,
        node,
        "A member is constructed with new: in a story frame a script constructs only the listed classes, ECMAScript's own and its own functions.",
      );
      return;
    }
    // A method that changes its receiver on a value the script owns changes only that value.
    const owned = receivers === undefined && isCalled(use) && name !== undefined && RECEIVER_CHANGING.has(name) && ownedReceiver(node.object, ctx);
    const kinds = receivers ?? (owned ? [ECMASCRIPT_RECEIVER] : receiversOf(node.object, ctx));
    // An index the analyzer knows is a number (`list[i]` in a counting loop) is read as an index.
    const read = name ?? (node.computed && numericKey(node.property, ctx) ? "0" : undefined);
    for (const receiver of kinds) {
      if (receiver.kind === "made") continue;
      const problem = memberProblem(receiver, read, isCalled(use), use.kind === "member" || use.kind === "typeof" || use.kind === "instanceof");
      if (problem) {
        report(ctx, node.property, problem);
        return;
      }
    }
    if (name === undefined) return;
    if (!isCalled(use)) {
      if (escapes(node, ctx) && kinds.some((receiver) => foreignMember(node.object, receiver, name, ctx))) report(ctx, node.property, keptMessage(`.${name}`));
      return;
    }
    // A call on the script's own value, or on one the analyzer cannot type, runs whatever stands under the name.
    if (!kinds.some((receiver) => receiver.kind === "untyped" || (receiver.kind === "row" && receiver.row === ECMASCRIPT_VALUES))) return;
    const standing = standingValues(node.object, name, ctx);
    if (!standing || !standing.every((value) => noForeignFunction(value, ctx)))
      report(
        ctx,
        node.property,
        `${name}() is called on a value whose ${name} may hold a function the script did not write, put there by a literal, a write, a getter or a prototype: in a story frame a call on such a value runs only ECMAScript's own method, a listed read or the script's own function.`,
      );
  };

  const chainHasPrototype = (node: AnyNode, ctx: WalkContext): boolean => {
    for (let target = unwrap(node); target.type === "MemberExpression"; target = unwrap(target.object)) {
      const name = memberName(target, ctx);
      if (name === "prototype" || name === "__proto__") return true;
    }
    return false;
  };

  /** A function the language or a built-in may call by itself, put under a member: it must be the script's own. */
  const implicitMemberProblem = (name: string | undefined, value: AnyNode | undefined, unknown: boolean, ctx: WalkContext): string | undefined => {
    if (name !== undefined && !IMPLICIT_MEMBERS.has(name)) return undefined;
    if (!unknown && (value === undefined || noForeignFunction(value, ctx))) return undefined;
    const what = name === undefined ? "a member whose name the analyzer cannot tell" : `${name}`;
    return `${what} is given a function the script did not write, which the language or a built-in calls by itself (a conversion, toJSON, join, an accessor): in a story frame such a member holds only the script's own function.`;
  };

  /** A getter under a member the language or a built-in reads and then calls: what it returns is called, so it is the script's own function or no function. */
  const getterProblem = (name: string | undefined, getter: AnyNode, ctx: WalkContext): string | undefined => {
    if (name !== undefined && !IMPLICIT_MEMBERS.has(name)) return undefined;
    if (returnsOf(getter).every((value) => value === undefined || noForeignFunction(value, ctx))) return undefined;
    const what = name === undefined ? "a member whose name the analyzer cannot tell" : name;
    return `The getter of ${what} returns a function the script did not write, which the language or a built-in calls by itself (a conversion, toJSON, join): in a story frame it returns only the script's own function or no function.`;
  };

  /** A member of a class body: a reflective name is refused, and an implicitly called one holds only the script's own function. */
  const classMember = (node: MethodDefinition | PropertyDefinition, ctx: WalkContext): void => {
    const name = node.computed
      ? ctx.values.stringOf(node.key)
      : node.key.type === "Identifier"
        ? node.key.name
        : node.key.type === "Literal"
          ? String(node.key.value)
          : `#${node.key.type === "PrivateIdentifier" ? node.key.name : ""}`;
    if (name !== undefined && REFLECTIVE_MEMBERS.has(name) && !(node.type === "MethodDefinition" && node.kind === "constructor")) {
      report(ctx, node.key, `A class's ${name} member reaches ${REFLECTIVE_MEMBERS.get(name)}: in a story frame a script does not write it.`);
      return;
    }
    const problem =
      node.type === "MethodDefinition"
        ? node.kind === "get"
          ? getterProblem(name, node.value, ctx)
          : undefined
        : node.value
          ? implicitMemberProblem(name, node.value, false, ctx)
          : undefined;
    if (problem) report(ctx, node.value ?? node, problem);
  };

  /** A write to a member: only the script's own object and array literals may change, and never a reflective or implicitly called member with a function they did not write. */
  const writeMember = (
    ctx: WalkContext,
    node: MemberExpression,
    name: string | undefined,
    use: Extract<Use, { kind: "write" | "delete" }>,
    receivers?: Receiver[],
  ): void => {
    const verb = use.kind === "write" ? "sets" : "deletes";
    if (name === "prototype" || name === "__proto__" || chainHasPrototype(node.object, ctx)) {
      report(ctx, node, `This ${verb} a member of a prototype, which every object of its kind shares: in a story frame a script changes no prototype.`);
      return;
    }
    const kinds = receivers ?? receiversOf(node.object, ctx);
    if (kinds.some((r) => r.kind === "row" && r.row !== ECMASCRIPT_VALUES)) {
      report(ctx, node, `This ${verb} a field of a record: a write's preparation, refused in a story frame, where only the change set writes.`);
      return;
    }
    if (kinds.some((r) => r.kind === "data") || !ctx.values.valueOf(unwrap(node.object)).every((v) => v.kind === "Plain")) {
      report(
        ctx,
        node,
        `This ${verb} a member of a value that may be a record, a parameter or an object every script shares: in a story frame a script changes only its own object and array literals.`,
      );
      return;
    }
    // A name the analyzer cannot tell may be `__proto__`: a value the script did not make set there
    // makes the object answer with that value's members, and no PDI has confirmed that a write to
    // such an object never reaches a record's fields (B-967; FIX-152).
    if (use.kind === "write" && name === undefined && node.computed && !numericKey(node.property, ctx) && !madeOrText(use.value, Boolean(use.unknown), ctx)) {
      report(
        ctx,
        node,
        "This sets a member by a name the analyzer cannot tell, which may be the object's prototype, to a value the script did not make: in a story frame such a write sets text, a number or the script's own value.",
      );
      return;
    }
    if (use.kind === "write" && !(name === undefined && node.computed && numericKey(node.property, ctx))) {
      const problem = implicitMemberProblem(name, use.value, Boolean(use.unknown), ctx);
      if (problem) report(ctx, node, problem);
    }
  };

  /** A value the script made, or text or a number: what a write by a name the analyzer cannot tell may set. */
  const madeOrText = (value: AnyNode | undefined, unknown: boolean, ctx: WalkContext, depth = 0): boolean => {
    if (unknown) return false;
    if (value === undefined) return true;
    const target = unwrap(value);
    if (depth >= 16) return false;
    switch (target.type) {
      case "Literal":
      case "TemplateLiteral":
      case "BinaryExpression":
      case "UnaryExpression":
      case "UpdateExpression":
        return true;
      case "ConditionalExpression":
        return madeOrText(target.consequent, false, ctx, depth + 1) && madeOrText(target.alternate, false, ctx, depth + 1);
      case "LogicalExpression":
        // `a && b` gives b, or a falsy value of a, which is no object.
        return (target.operator === "&&" || madeOrText(target.left, false, ctx, depth + 1)) && madeOrText(target.right, false, ctx, depth + 1);
      case "CallExpression": {
        if (isOwned(target, ctx, depth)) return true;
        const callee = unwrap(target.callee);
        // A listed read that gives text (a record's getValue()); a call of it elsewhere is judged where it stands.
        if (callee.type === "MemberExpression") return TEXT_READS.has(memberName(callee, ctx) ?? "");
        return callee.type === "Identifier" && ownReturns(callee, ctx, depth + 1);
      }
      default:
        return isOwned(target, ctx, depth);
    }
  };

  /** The script's own function, each of whose returns is a value it made or text (one level: what it calls is not followed). */
  const ownReturns = (callee: Identifier, ctx: WalkContext, depth: number): boolean => {
    const binding = ctx.scopes.resolve(callee);
    if (!binding || !isScriptFunction(binding) || binding.definitions.length !== 1) return false;
    const only = binding.definitions[0]!;
    const fn = only.kind === "function" ? only.node : only.value;
    if (!fn || !isFunction(fn)) return false;
    if (fn.body.type !== "BlockStatement") return isOwned(fn.body, ctx, depth) || madeOrText(fn.body, false, ctx, 16);
    const returns: AnyNode[] = [];
    const left: AnyNode[] = [fn.body];
    for (let next = left.pop(); next; next = left.pop()) {
      if (next.type === "ReturnStatement") {
        if (next.argument) returns.push(next.argument);
        continue;
      }
      for (const child of childrenOf(next)) if (!isFunctionNode(child.node)) left.push(child.node);
    }
    // A return of another call of the script's own function is not followed: one level only.
    return returns.every((r) => {
      const value = unwrap(r);
      const callee = value.type === "CallExpression" ? unwrap(value.callee) : undefined;
      return madeOrText(value, false, ctx, depth + 1) && !(callee?.type === "Identifier" && isScriptFunction(ctx.scopes.resolve(callee)));
    });
  };

  /** The platform's own conversion of a record or a field: an operand of `+` or a comparison, a template's part, String() and the like (B-967; FIX-152). */
  const converted = (ctx: WalkContext, node: AnyNode): void => {
    const target = unwrap(node);
    if (target.type === "MemberExpression") return; // a field read as a value is refused where it is read.
    const kinds = ctx.values.valueOf(target);
    if (!kinds.some((v) => v.kind === "GR" || v.kind === "GQ" || v.kind === "Element" || v.kind === "User" || v.kind === "Session")) return;
    report(
      ctx,
      node,
      "A record or a field is converted where it is used, by the platform's own code, and no PDI has confirmed what that runs: in a story frame read a field with getValue(), getDisplayValue() or another listed read.",
    );
  };

  /** `x.m(…)`, `f(…)`, `G.m(…)`: the function called, its query terms and its callbacks. */
  const visitCall = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (isFunctionNode(callee)) return;
    const converter = globalPath(callee, ctx);
    if (converter && CONVERTING_CALLS.has([converter.root, ...converter.path].join("."))) for (const arg of node.arguments) converted(ctx, arg);
    if (callee.type === "Identifier") {
      if (isGlobalId(callee, ctx)) return; // the identifier's own visit judges a global.
      if (!isScriptFunction(ctx.scopes.resolve(callee)))
        report(
          ctx,
          callee,
          `${callee.name}() calls a value the analyzer cannot resolve to one of the script's own functions: in a story frame a script calls only what it can see.`,
        );
      return;
    }
    if (callee.type !== "MemberExpression") {
      report(
        ctx,
        callee,
        "This calls a function the analyzer cannot resolve: in a story frame a script calls only the listed APIs, ECMAScript's own functions and its own.",
      );
      return;
    }
    const name = memberName(callee, ctx);
    if (name === undefined) return; // the member's own visit judges a method it cannot name.
    if (CALL_METHODS.has(name)) {
      viaCall(node, callee, name, ctx);
      return;
    }
    const global = globalPath(callee.object, ctx);
    if (global && global.path.length === 0) {
      const row = frameGlobal(global.root);
      if (row?.query.includes(name)) queryTerms(ctx, node, `${global.root}.${name}()`, 1);
      if (global.root === "Object" && name === "create") objectCreate(node, ctx);
    } else {
      const receivers = receiversOf(callee.object, ctx);
      if (receivers.some((r) => (r.kind === "row" && r.row.query.includes(name)) || (r.kind === "untyped" && UNTYPED_QUERY_CALLS.has(name)))) {
        queryTerms(ctx, node, `${name}()`, 0);
      }
    }
    const indices = callbackIndices(name, global);
    if (indices) callbacks(ctx, node, name, indices);
  };

  /**
   * `Object.create(prototype)`: the prototype is `null` or the script's own value, and no second
   * argument: its property descriptors define getters and setters, which run a function the
   * analyzer does not follow whenever a member is read or written.
   */
  const objectCreate = (node: CallExpression, ctx: WalkContext): void => {
    const [prototype, descriptors] = node.arguments;
    if (descriptors !== undefined || prototype?.type === "SpreadElement") {
      report(
        ctx,
        descriptors ?? node,
        "Object.create is given property descriptors, whose getters and setters run on a read or a write: in a story frame it takes a prototype only.",
      );
      return;
    }
    if (prototype !== undefined && !(prototype.type === "Literal" && prototype.value === null) && !isOwned(prototype, ctx)) {
      report(
        ctx,
        prototype,
        "Object.create is given a prototype the script does not own, whose members the new object would answer with: in a story frame the prototype is null or the script's own value.",
      );
    }
  };

  /**
   * `f.call(…)`, `f.apply(…)`, `f.bind(…)`: only of a function the script wrote. A function it did
   * not write is only called where it is named, and a member read off it (`.call` too) is refused
   * where it stands.
   */
  const viaCall = (node: CallExpression, callee: MemberExpression, how: string, ctx: WalkContext): void => {
    const target = unwrap(callee.object);
    if (isFunctionNode(target)) return;
    if (target.type === "Identifier") {
      if (isGlobalId(target, ctx)) return; // globalMember refuses `.call` of a global.
      if (!isScriptFunction(ctx.scopes.resolve(target)))
        report(
          ctx,
          target,
          `.${how} calls ${target.name}, which the analyzer cannot resolve to one of the script's own functions: in a story frame a script calls only what it can see.`,
        );
      return;
    }
    if (target.type !== "MemberExpression") {
      report(ctx, target, `.${how} calls a function the analyzer cannot resolve: in a story frame a script calls only what it can see.`);
      return;
    }
    // A member of a global or a function the script did not write is refused where it is read.
    const name = memberName(target, ctx);
    if (name === undefined || globalPath(target, ctx) || foreignFunctionRead(target, ctx)) return;
    const standing = standingValues(target.object, name, ctx);
    if (standing && standing.length > 0 && standing.every((value) => ownFunctionValue(value, ctx))) return;
    report(
      ctx,
      target,
      `.${how} calls ${name}, which the analyzer cannot resolve to one of the script's own functions: in a story frame a script calls only what it can see.`,
    );
  };

  /** A function the script wrote: a function expression, or a variable that holds only its own functions. */
  const ownFunctionValue = (value: AnyNode, ctx: WalkContext): boolean => {
    const target = unwrap(value);
    if (isFunctionNode(target)) return true;
    return target.type === "Identifier" && !isGlobalId(target, ctx) && isScriptFunction(ctx.scopes.resolve(target));
  };

  /**
   * True when a member read yields a function the script did not write: a listed static or a
   * member of one, a prototype or its member, a typed value's listed method, a method a value the
   * analyzer cannot type may have, ECMAScript's own method of a value (foreignMember).
   */
  const foreignFunctionRead = (node: AnyNode, ctx: WalkContext): boolean => {
    const target = unwrap(node);
    if (target.type !== "MemberExpression") return false;
    const name = memberName(target, ctx);
    const global = globalPath(target.object, ctx);
    if (global) {
      const row = frameGlobal(global.root);
      if (!row || row.value) return false;
      if (global.path.length === 0) return name === "prototype" || (name !== undefined && row.statics.includes(name));
      return global.path[0] === "prototype" || row.statics.includes(global.path[0]!);
    }
    if (name === undefined) return false;
    return receiversOf(target.object, ctx).some((receiver) => foreignMember(target.object, receiver, name, ctx));
  };

  /** A member read off a function the script did not write. */
  const readOffForeign = (ctx: WalkContext, node: MemberExpression, name: string | undefined, what: string): void => {
    report(
      ctx,
      node.property,
      `${name === undefined ? "A member" : `.${name}`} is read off ${what}, a function the script did not write: in a story frame such a function is only called where it is named, so nothing is read off it (not .call, .apply, .bind or .valueOf, which hands it back).`,
    );
  };

  const visitNew = (node: NewExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (isFunctionNode(callee) || callee.type === "MemberExpression") return; // a member's own visit judges `new x.Y()`.
    if (callee.type !== "Identifier") {
      report(ctx, callee, "This constructs with a function the analyzer cannot resolve: in a story frame a script constructs only what it can see.");
      return;
    }
    if (!isGlobalId(callee, ctx)) {
      if (!isScriptFunction(ctx.scopes.resolve(callee)))
        report(
          ctx,
          callee,
          `new ${callee.name}() constructs with a value the analyzer cannot resolve to one of the script's own functions: in a story frame a script constructs only what it can see.`,
        );
      return;
    }
    const row = frameGlobal(callee.name);
    if (row?.new && row.query.includes("new")) queryTerms(ctx, node, `new ${callee.name}()`, 1);
  };

  /** True when an argument sits where a built-in calls it (`list.filter(Boolean)`). */
  const isCallbackSlot = (use: Extract<Use, { kind: "argument" }>, ctx: WalkContext): boolean => callbackSlot(use.call, use.index, ctx);

  /** A global name where it stands: on the list or not, and used as the list allows. */
  const visitGlobal = (node: Identifier, ctx: WalkContext): void => {
    const name = node.name;
    const use = useOf(node, ctx);
    if (use.kind === "write" || use.kind === "delete") {
      report(
        ctx,
        node,
        `This ${use.kind === "write" ? "assigns" : "deletes"} the global ${name}: in a story frame a script changes no global; it declares its own variables with var.`,
      );
      return;
    }
    if (name === "arguments" && !inScriptFunction(node, ctx)) {
      report(
        ctx,
        node,
        "arguments outside a function the script wrote are those of the run's wrapper, its A4S with the write helpers: in a story frame a script reads only its own functions' arguments.",
      );
      return;
    }
    const row = frameGlobal(name);
    if (!row) {
      if (use.kind === "typeof") return;
      const reason = GLOBAL_REASONS[name] ?? globalReason(name);
      report(ctx, node, `${name} is not on the frame's read list${reason ? `: ${reason}` : ""}.`);
      return;
    }
    switch (use.kind) {
      case "member":
      case "typeof":
      case "instanceof":
      case "via":
        return; // the member's visit, or viaCall, judges the rest.
      case "call":
        if (!(row.kind === "ecmascript" && row.call))
          report(ctx, node, `${name} is called without new: in a story frame it is ${row.new ? "constructed with new" : "only read a member of"}.`);
        return;
      case "new":
        if (!row.new)
          report(ctx, node, `new ${name}() is not on the frame's read list: ${name} is ${row.call ? "called without new" : "only read a member of"}.`);
        return;
      case "argument":
        if (row.value || (isCallbackSlot(use, ctx) && row.kind === "ecmascript" && row.call)) return;
        break;
      default:
        if (row.value) return;
    }
    report(
      ctx,
      node,
      `${name} is used as a value: in a story frame a global is only called, constructed, tested with typeof or instanceof, or read a member of.`,
    );
  };

  const checkText = (ctx: WalkContext, node: AnyNode, texts: readonly string[]): void => {
    if (texts.some(spellsJavascript)) {
      report(
        ctx,
        node,
        "This string spells javascript:, which the instance runs as a script wherever it reaches a query or a condition: in a story frame no string spells it.",
      );
    } else if (texts.some(namesWrapper)) {
      report(ctx, node, "This string names the run's wrapper (__a4s), which a script never touches.");
    }
  };

  /** True when the node is an operand of a `+` around it: only the outermost `+` of a tree is read. */
  const insidePlus = (ctx: WalkContext): boolean => {
    const ancestors = ctx.ancestors;
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const ancestor = ancestors[i]!;
      if (ancestor.type === "ParenthesizedExpression") continue;
      return ancestor.type === "BinaryExpression" && ancestor.operator === "+";
    }
    return false;
  };

  /**
   * The strings of a `+` tree: its values, and each run of two or more of its known strings joined
   * (`'java' + 'script:' + x`). A lone known operand was judged where its string was written.
   */
  const plusTexts = (node: AnyNode, ctx: WalkContext): string[] => {
    const operands: AnyNode[] = [];
    const stack: AnyNode[] = [node];
    while (stack.length > 0) {
      const next = unwrap(stack.pop()!);
      if (next.type === "BinaryExpression" && next.operator === "+") stack.push(next.right, next.left);
      else operands.push(next);
    }
    const out = ctx.values.valueOf(node).flatMap((v) => (v.kind === "Str" ? [v.value] : []));
    let run: string[] = [];
    const close = (): void => {
      if (run.length > 1) out.push(run.join(""));
      run = [];
    };
    for (const operand of operands) {
      const values = ctx.values.valueOf(operand);
      if (values.length === 1 && values[0]!.kind === "Str") run.push(values[0]!.value);
      else close();
    }
    close();
    return out;
  };

  const templateTexts = (node: TemplateLiteral, ctx: WalkContext): string[] => [
    node.quasis.map((q) => q.value.cooked ?? "").join(""),
    node.quasis.map((q) => q.value.raw).join(""),
    ...ctx.values.valueOf(node).flatMap((v) => (v.kind === "Str" ? [v.value] : [])),
  ];

  return {
    name: "frame",
    enter: {
      Identifier(node, ctx) {
        if (namesWrapper(node.name)) {
          report(ctx, node, `${node.name} names the run's wrapper, which a script never touches.`);
          return;
        }
        if (isVariableName(ctx.parent, ctx.key) && isGlobalId(node, ctx)) visitGlobal(node, ctx);
      },
      ThisExpression(node, ctx) {
        report(ctx, node, "this may be the global object, through which a script reaches every global: in a story frame a script does not use this.");
      },
      WithStatement(node, ctx) {
        report(ctx, node, "with hides which object a name belongs to: in a story frame a script does not use it.");
      },
      TaggedTemplateExpression(node, ctx) {
        report(ctx, node, "A tagged template calls its tag with the template's parts: in a story frame a script does not use one.");
      },
      ImportExpression(node, ctx) {
        report(ctx, node, "import() loads code the analyzer does not see: in a story frame a script does not use it.");
      },
      MemberExpression(node, ctx) {
        const name = memberName(node, ctx);
        const use = useOf(node, ctx);
        const global = globalPath(node.object, ctx);
        if (!global) {
          // Nothing is read off a function the script did not write: `gr.getValue.call`, `[].push.apply`.
          if (foreignFunctionRead(node.object, ctx)) readOffForeign(ctx, node, name, "a method");
          else valueMember(ctx, node, name, use);
          return;
        }
        const root = frameGlobal(global.root);
        if (!root) return; // the global's own visit judges it.
        if (global.path.length === 0) {
          // `String.call`, `parseInt.apply`: no listed static, so globalMember refuses it.
          globalMember(ctx, node, root, global.root, name, use);
          return;
        }
        const [first] = global.path;
        if (first === "prototype") return; // `X.prototype` is refused where it is read.
        // `arguments[0].x` is a member of a value; nothing is read off a listed function; `A4S.params.x` is data.
        if (root.value) valueMember(ctx, node, name, use);
        else if (root.statics.includes(first!)) readOffForeign(ctx, node, name, `${global.root}.${global.path.join(".")}`);
        else if (root.data.includes(first!)) valueMember(ctx, node, name, use, [DATA_RECEIVER]);
      },
      CallExpression: visitCall,
      NewExpression: visitNew,
      ObjectExpression(node, ctx) {
        for (const property of node.properties) {
          if (property.type === "SpreadElement") {
            if (!isOwned(property.argument, ctx) && !isData(property.argument, ctx))
              report(
                ctx,
                property,
                "An object spread copies the members of a value the script does not own, functions included: in a story frame it spreads only its own values.",
              );
            continue;
          }
          const name = propertyName(property, ctx);
          if (name !== undefined && REFLECTIVE_MEMBERS.has(name)) {
            report(ctx, property.key, `An object literal's ${name} key reaches ${REFLECTIVE_MEMBERS.get(name)}: in a story frame a script does not write it.`);
            continue;
          }
          // Methods and setters are the script's own functions; a getter's result is what a built-in would call.
          const problem =
            property.kind === "get"
              ? getterProblem(name, property.value, ctx)
              : property.kind === "init" && !property.method
                ? implicitMemberProblem(name, property.value, false, ctx)
                : undefined;
          if (problem) report(ctx, property.value, problem);
        }
      },
      MethodDefinition: classMember,
      PropertyDefinition: classMember,
      ObjectPattern(node, ctx) {
        // Destructuring reads members by name, as `x.name` does: of the value it takes apart, or of one the analyzer cannot type.
        const parent = ctx.parent;
        const source =
          parent?.type === "VariableDeclarator" && parent.id === node
            ? parent.init
            : parent?.type === "AssignmentExpression" && parent.left === node
              ? parent.right
              : undefined;
        const receivers = source ? receiversOf(source, ctx) : [UNTYPED_RECEIVER];
        for (const property of node.properties) {
          if (property.type === "RestElement") {
            if (receivers.some((r) => r.kind === "untyped" || (r.kind === "row" && r.row !== ECMASCRIPT_VALUES)))
              report(
                ctx,
                property,
                "A rest element copies every member of a value that may be a record or one the analyzer cannot type, methods included: in a story frame a script takes such a value's fields and listed methods by name.",
              );
            continue;
          }
          const name = propertyName(property, ctx);
          if (name !== undefined && REFLECTIVE_MEMBERS.has(name)) {
            report(ctx, property.key, `.${name} reaches ${REFLECTIVE_MEMBERS.get(name)}: in a story frame a script neither reads nor writes it.`);
            continue;
          }
          let refused = false;
          for (const receiver of receivers) {
            if (receiver.kind === "made") continue;
            const problem = memberProblem(receiver, name, false);
            if (problem) {
              report(ctx, property.key, problem);
              refused = true;
              break;
            }
          }
          if (!refused && name !== undefined && receivers.some((receiver) => foreignMember(source ?? node, receiver, name, ctx)))
            report(ctx, property.key, keptMessage(`.${name}`));
        }
      },
      Literal(node, ctx) {
        if (typeof node.value === "string") checkText(ctx, node, [node.value]);
        else if ("regex" in node && node.regex) checkText(ctx, node, [node.regex.pattern]);
      },
      TemplateLiteral(node, ctx) {
        checkText(ctx, node, templateTexts(node, ctx));
        for (const expression of node.expressions) converted(ctx, expression);
      },
      BinaryExpression(node, ctx) {
        if (node.operator === "+" && !insidePlus(ctx)) checkText(ctx, node, plusTexts(node, ctx));
        if (CONVERTING_OPERATORS.has(node.operator)) {
          if (node.left.type !== "PrivateIdentifier") converted(ctx, node.left);
          converted(ctx, node.right);
        }
      },
      AssignmentExpression(node, ctx) {
        if (node.operator === "+=") converted(ctx, node.right);
      },
    },
  };
}

/** Why a global outside the list is refused, from what the analyzer's data knows of it. */
function globalReason(name: string): string | undefined {
  const entry = lookupGlobal(name).find((e) => e.rule !== null);
  if (entry) return `it ${entry.effect}`;
  if (SCRIPT_INCLUDES.has(name)) return "it is a script include, whose code the analyzer does not see";
  if (scopeNamespace(name)) return "it is an application's namespace, whose script includes run code the analyzer does not see";
  return undefined;
}
