// Correctness rules (reviews/07 §4.4, SAN-13). Pure: no I/O.
//
// All tier R. The rules that predict a runtime failure (CORR-UNDEFINED-VAR, CORR-BR-CONTEXT,
// CORR-CLIENT-API, CORR-NEXT-BEFORE-QUERY, CORR-AGG-NO-AGGREGATE) are escalated from warn to
// block by the policy when the script also writes (RUNTIME_FAILURE_CORR): a failure halfway
// through a write loop leaves partial changes.
//
// Without knowledge, an undeclared name that starts with a capital letter may be a script
// include, so CORR-UNDEFINED-VAR reports it only when it is a typo of a declared name; with
// `isScriptInclude` (knowledge script_includes.tsv) every unknown name is reported.
// CORR-DOTWALK-UNKNOWN needs the knowledge's dot-walk (`walkPath`) and reports a walk through
// a field that is not a reference; a field that does not exist at all is KB-UNKNOWN-FIELD's.
// CORR-RETURN-JAVA is info: wrapper v2's replacer serialises records and elements (B-217).
// CORR-AGG-IMPLICIT-GROUP blocks a wrong answer rather than a failure, without knowledge (OD-34,
// U15): an aggregate on a field groups the rows by that field unless the script calls
// setGroup(false), so a single next() reads one group's value, not the whole result's.

import type { AnyNode, BinaryExpression, CallExpression, CatchClause, Expression, MemberExpression, ReturnStatement } from "../../../vendor/acorn/acorn.mjs";
import { scopeNamespace, serverGlobal } from "../api.js";
import { isVariableName, staticPropertyName } from "../ast.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import type { Binding } from "../scope.js";
import type { Position } from "../types.js";
import { aliasedGlobalName, globalName, type AbstractValue, type Values } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { composeRules, QUERY_BUILDING, recordTracker, unwrap, type KnowledgeHooks, type MemberUse, type RecordUse } from "./records.js";

/** The rules this module reports, for the policy's rule catalogue. */
export const CORRECTNESS_RULES: readonly RuleDef[] = [
  { id: "CORR-UNDEFINED-VAR", tier: "R", suppressible: true },
  { id: "CORR-BR-CONTEXT", tier: "R", suppressible: true },
  { id: "CORR-CLIENT-API", tier: "R", suppressible: true },
  { id: "CORR-GS-PRINT-SCOPED", tier: "R", suppressible: true },
  { id: "CORR-RESERVED-NAME", tier: "R", suppressible: true },
  { id: "CORR-RETURN-JAVA", tier: "R", suppressible: true },
  { id: "CORR-PUSH-ELEMENT", tier: "R", suppressible: true },
  { id: "CORR-STRICT-EQ-ELEMENT", tier: "R", suppressible: true },
  { id: "CORR-NEXT-BEFORE-QUERY", tier: "R", suppressible: true },
  { id: "CORR-QUERY-ORDER", tier: "R", suppressible: true },
  { id: "CORR-AGG-NO-AGGREGATE", tier: "R", suppressible: true },
  { id: "CORR-AGG-IMPLICIT-GROUP", tier: "R", suppressible: true },
  { id: "CORR-GET-UNCHECKED", tier: "R", suppressible: true },
  { id: "CORR-NO-OUTPUT", tier: "R", suppressible: true },
  { id: "CORR-EMPTY-CATCH", tier: "R", suppressible: true },
  { id: "CORR-DOTWALK-UNKNOWN", tier: "R", suppressible: true },
  // B-227: the script names the wrapper's internals. A certain block: nothing lowers it.
  { id: "META-WRAPPER-INTERNAL", tier: "R", suppressible: false },
];

export interface CorrectnessRuleOptions extends Pick<KnowledgeHooks, "isScriptInclude" | "walkPath"> {
  /** The script is posted without the wrapper (`--raw`): no `A4S`, and its names are free. */
  raw?: boolean;
  /** The target is a scoped application: `gs.print`, `gs.log`, `gs.sleep` and `Packages` fail. */
  scoped?: boolean;
}

/** Names the wrapper declares around the script (src/protocol.ts). */
export const WRAPPER_NAMES: readonly string[] = ["A4S", "__a4s", "__ai4snowResult"];

/** The wrapper's internals: its prelude object (emit, meta, the API with the write helpers) and its result slot. */
export const WRAPPER_INTERNALS: readonly string[] = ["__a4s", "__ai4snowResult"];

/**
 * META-WRAPPER-INTERNAL (B-227): a script that names the wrapper's internals reaches the write
 * helpers past the analyzer and can print the wrapper's own result, error, capped and meta
 * markers, which the CLI trusts. It is a certain block on every profile: no --force, no
 * comment and no flag lowers it.
 */
export function wrapperInternalFinding(name: string, position: Position, snippet: string): PolicyFinding {
  return {
    rule: "META-WRAPPER-INTERNAL",
    action: "block",
    resolve: "fix",
    line: position.line,
    column: position.column,
    snippet,
    message:
      `${name} belongs to the run's wrapper, not to the script: through it a script could write past the analyzer ` +
      "and print the wrapper's own result and meta markers, so nothing sends a script that names it.",
    fix: name === "__ai4snowResult" ? "Return the result instead." : "Use A4S (A4S.params, A4S.count, A4S.table, …) and return the result.",
    certain: true,
  };
}

/**
 * Rhino members that reach past the script (B-227): `__parent__` a function's scope (the
 * wrapper's and the prelude's, with the markers' emitter and nonce), `__proto__` an object's
 * prototype, which it can also rewire, and `caller` the calling function (on `arguments`, the
 * caller's arguments). Whether ServiceNow's Rhino exposes `__parent__` is unobserved: B-139
 * (FIX-041); until then they block (fail closed). A Map: `__proto__` cannot key an object literal.
 */
export const SCOPE_MEMBERS: ReadonlyMap<string, string> = new Map([
  ["__parent__", "a function's scope"],
  ["__proto__", "an object's prototype"],
  ["caller", "the calling function"],
]);

/** META-WRAPPER-INTERNAL for one of {@link SCOPE_MEMBERS}: a certain block, like a named internal. */
export function scopeMemberFinding(name: string, position: Position, snippet: string): PolicyFinding {
  return {
    rule: "META-WRAPPER-INTERNAL",
    action: "block",
    resolve: "fix",
    line: position.line,
    column: position.column,
    snippet,
    message:
      `.${name} reaches ${SCOPE_MEMBERS.get(name) ?? "past the script"} in Rhino, and through it the run's wrapper: a script could ` +
      "print the wrapper's own result and meta markers, which the CLI trusts, so nothing sends a script that uses it.",
    fix:
      name === "caller"
        ? "Pass what the function needs as an argument; for a property of your own data, use another name (row.callerName)."
        : name === "__proto__"
          ? "Use Object.create() or Object.getPrototypeOf() instead."
          : "Remove it: a script needs no scope object.",
    certain: true,
  };
}

/**
 * The run's wrapper prints its markers with these (B-227): `JSON` and `JSON.stringify`, a
 * `toJSON` on a built-in's prototype (JSON consults it), `gs.print`, and `Function.prototype.call`
 * and `apply` (the prelude's fallback without `bind`). The prelude captures them before the
 * script's first line, so a change reaches only the script's own result; changing one is a
 * certain block as well (defence in depth). `owner` is the global the member is on (`this` for
 * the global object); the description, or undefined for any other member.
 */
export function printPathMember(owner: string, name: string): string | undefined {
  if (owner === "JSON" && name === "stringify") return "JSON.stringify";
  if (owner === "this" && name === "JSON") return "JSON";
  if (owner === "gs" && name === "print") return "gs.print";
  if (owner === "Function.prototype" && (name === "call" || name === "apply")) return `Function.prototype.${name}`;
  if (owner.endsWith(".prototype") && name === "toJSON") return `${owner}.toJSON`;
  return undefined;
}

/** META-WRAPPER-INTERNAL for a change to the wrapper's print path; `through` names a define call. */
export function printPathFinding(what: string, position: Position, snippet: string, through?: string): PolicyFinding {
  return {
    rule: "META-WRAPPER-INTERNAL",
    action: "block",
    resolve: "fix",
    line: position.line,
    column: position.column,
    snippet,
    message:
      `The script changes ${what}${through ? ` through ${through}` : ""}: the run's wrapper prints the markers the CLI trusts ` +
      "(result, error, meta) with it, so nothing sends a script that changes it.",
    fix: "Leave it as it is and return the value you want to see; a toJSON method on an object of your own is fine.",
    certain: true,
  };
}

/** Calls whose output reaches the run's `logs`. */
const OUTPUT_CALLS = new Set(["print", "info", "log", "warn", "error", "debug", "addInfoMessage", "addErrorMessage"]);
/** gs methods a scoped application cannot call. */
const GLOBAL_ONLY_GS = new Set(["print", "log", "sleep"]);
/** Record methods that read the loaded row. */
const ROW_READS = new Set(["next", "_next", "hasNext", "getValue", "getDisplayValue", "getUniqueValue", "getRowCount", "getAggregate"]);
/** Record methods that neither load nor change the row. */
const ROW_NEUTRAL = new Set([
  "isValid",
  "isValidField",
  "isValidRecord",
  "getTableName",
  "getLabel",
  "getRecordClassName",
  "getEncodedQuery",
  "canRead",
  "getElement",
]);
/** Record methods that change the query after query(). */
const QUERY_CHANGES = new Set([
  "addQuery",
  "addEncodedQuery",
  "addNullQuery",
  "addNotNullQuery",
  "addActiveQuery",
  "addInactiveQuery",
  "orderBy",
  "orderByDesc",
  "setLimit",
  "chooseWindow",
  "addAggregate",
  "groupBy",
  "setGroup",
]);
/** GlideElement methods: a trailing one is not a dot-walk segment. */
const ELEMENT_METHODS = new Set([
  "getDisplayValue",
  "getValue",
  "toString",
  "nil",
  "changes",
  "changesFrom",
  "changesTo",
  "getRefRecord",
  "getED",
  "getLabel",
  "getName",
  "getTableName",
  "setValue",
  "setDisplayValue",
  "getChoices",
  "getChoiceValue",
  "getGlideObject",
  "getBooleanValue",
  "getHTMLValue",
  "getJournalEntry",
  "getDecryptedValue",
  "canRead",
  "canWrite",
  "hasValue",
  "length",
  "sys_id",
]);

/** Platform classes whose instances are Java objects (a script include's instance is plain JavaScript). */
const isJavaClass = (name: string): boolean => /^(global\.)?Glide/.test(name) || JAVA_CLASSES.has(name.replace(/^(global|sn_ws)\./, ""));
const JAVA_CLASSES = new Set(["XMLDocument2", "XMLNode", "RESTMessageV2", "SOAPMessageV2"]);

const positionOf = (node: AnyNode): Position => ({ line: node.loc!.start.line, column: node.loc!.start.column + 1 });

function sourceName(node: AnyNode): string {
  const n = unwrap(node);
  if (n.type === "Identifier") return n.name;
  if (n.type === "MemberExpression" && !n.computed && n.property.type === "Identifier") {
    const object = sourceName(n.object);
    return object === "" ? "" : `${object}.${n.property.name}`;
  }
  if (n.type === "CallExpression") {
    const callee = sourceName(n.callee);
    return callee === "" ? "" : `${callee}(…)`;
  }
  return "";
}

/** A name longer than this is never a typo of another: the did-you-mean compares only shorter names. */
const MAX_TYPO_NAME = 64;

/**
 * Damerau-Levenshtein distance (optimal string alignment), capped at `max + 1`, which is also the
 * answer when either name is longer than {@link MAX_TYPO_NAME}. It keeps rolling rows (the row
 * before the last too, for a transposition), computes only the cells within `max` of the
 * diagonal and stops at the first row past `max`, so memory and time stay bounded.
 */
export function editDistance(a: string, b: string, max = 2): number {
  const over = max + 1;
  if (a.length > MAX_TYPO_NAME || b.length > MAX_TYPO_NAME || Math.abs(a.length - b.length) > max) return over;
  // A cell outside the band is past `max` (its distance is at least |i - j|): it stays `over`.
  let before = new Array<number>(b.length + 1).fill(over);
  let previous = Array.from({ length: b.length + 1 }, (_, j) => Math.min(j, over));
  let current = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    current.fill(over);
    let best = Math.min(i, over);
    current[0] = best;
    for (let j = Math.max(1, i - max); j <= Math.min(b.length, i + max); j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, before[j - 2]! + 1);
      const cell = Math.min(v, over);
      current[j] = cell;
      if (cell < best) best = cell;
    }
    if (best > max) return over;
    [before, previous, current] = [previous, current, before];
  }
  return previous[b.length]!;
}

/** The identifier an element or record expression starts from: `gr` of `gr.a.b`, `gr.getElement('x')`. */
function rootBinding(expr: AnyNode, ctx: WalkContext): Binding | undefined {
  let n = unwrap(expr);
  for (;;) {
    if (n.type === "MemberExpression") n = unwrap(n.object);
    else if (n.type === "CallExpression" && n.callee.type === "MemberExpression") n = unwrap(n.callee.object);
    else break;
  }
  return n.type === "Identifier" ? ctx.binding(n) : undefined;
}

const isElement = (values: readonly AbstractValue[]): boolean => values.length > 0 && values.every((v) => v.kind === "Element");

/** How many object or array literals and variables CORR-PUSH-ELEMENT follows into one stored value. */
const MAX_VALUE_DEPTH = 32;

/** The aliases `ownersOf` follows before it answers every owner of a print-path member or of a define function. */
const MAX_OWNER_CHAIN = 256;
const PRINT_PATH_OWNERS: string[] = [
  "this",
  "JSON",
  "gs",
  "Object",
  "Reflect",
  "Function.prototype",
  "Object.prototype",
  "Array.prototype",
  "String.prototype",
  "Number.prototype",
  "Boolean.prototype",
  "Date.prototype",
];

/**
 * `gr.getValue('<field>')` for an element read from a record (`gr.state`, `gr.getElement('state')`,
 * `gr.caller_id.manager`), built from the element's field path; undefined when the record or the
 * field is not one known name.
 */
function valueRead(element: AnyNode, ctx: WalkContext): string | undefined {
  const fields = new Set(ctx.valueOf(element).map((v) => (v.kind === "Element" ? v.field : "")));
  const [field] = fields;
  if (fields.size !== 1 || !field) return undefined;
  let n = unwrap(element);
  for (;;) {
    const object = n.type === "MemberExpression" ? n.object : n.type === "CallExpression" && n.callee.type === "MemberExpression" ? n.callee.object : undefined;
    if (!object) return undefined;
    n = unwrap(object);
    if (ctx.valueOf(n).some((v) => v.kind === "GR")) break;
  }
  const record = sourceName(n);
  return record ? `${record}.getValue('${field}')` : undefined;
}

type CallUse = MemberUse & { call: CallExpression };

/** The aggregates CORR-AGG-IMPLICIT-GROUP blocks on a field (OD-34). */
const GROUPED_AGGREGATES = new Set(["MAX", "MIN", "SUM", "AVG"]);
/** GlideAggregate calls that group or order the groups: the script chose its own groups. */
const GROUP_CHOICES = new Set(["groupBy", "addTrend", "orderBy", "orderByDesc", "orderByAggregate"]);
const NEXT = new Set(["next", "_next"]);

const argOf = (m: CallUse, index: number): Expression | undefined => {
  const arg = m.call.arguments[index];
  return arg && arg.type !== "SpreadElement" ? arg : undefined;
};

/**
 * CORR-AGG-IMPLICIT-GROUP: the first `addAggregate(MAX|MIN|SUM|AVG, field)` of a GlideAggregate
 * that leaves grouping on up to its last query() (no groupBy(), no setGroup() other than
 * setGroup(true), no order of its groups) and reads an aggregate after one next() per query(),
 * in the function of that query(); undefined otherwise.
 */
function implicitGroup(calls: readonly CallUse[], values: Values): { use: CallUse; type: string; field: string | undefined } | undefined {
  const queries = calls.filter((m) => m.name === "query" || m.name === "_query");
  const nexts = calls.filter((m) => NEXT.has(m.name ?? ""));
  if (!queries.length || nexts.length !== 1 || !calls.some((m) => m.name === "getAggregate")) return undefined;
  // A next() in a helper or a callback may run once per group, and one in a loop that its
  // query() is not in reads group after group.
  const next = nexts[0]!;
  if (!queries.every((q) => q.fn === next.fn && next.loops.every((loop) => q.loops.includes(loop)))) return undefined;
  // A call after the last query() does not change its groups (CORR-QUERY-ORDER reports it).
  const lastQuery = Math.max(...queries.map((q) => q.call.start));
  for (const m of calls) {
    if (m.loopTest && (NEXT.has(m.name ?? "") || m.name === "hasNext")) return undefined;
    if (m.call.start > lastQuery) continue;
    if (GROUP_CHOICES.has(m.name ?? "")) return undefined;
    if (m.name === "setGroup") {
      const on = argOf(m, 0);
      if (on?.type !== "Literal" || on.value !== true) return undefined;
    }
    if (m.name === "addEncodedQuery") {
      const query = argOf(m, 0);
      if (/ORDERBY|GROUPBY/.test((query && values.stringOf(query)) ?? "")) return undefined;
    }
  }
  for (const m of calls) {
    if (m.name !== "addAggregate" || m.call.start > lastQuery) continue;
    const typeArg = argOf(m, 0);
    const fieldArg = argOf(m, 1);
    const type = typeArg ? values.stringOf(typeArg)?.toUpperCase() : undefined;
    if (type === undefined || !GROUPED_AGGREGATES.has(type) || !fieldArg) continue;
    if ((fieldArg.type === "Literal" && fieldArg.value === null) || (fieldArg.type === "Identifier" && fieldArg.name === "undefined")) continue;
    const field = values.stringOf(fieldArg);
    if (field !== "") return { use: m, type, field };
  }
  return undefined;
}

interface Reported {
  rule: string;
  action: "block" | "warn" | "info";
  message: string;
  position: Position;
  fix?: string;
  suggestions?: string[];
}

/** The CORR-* rules, as one rule of the shared walk. */
export function correctnessRule(options: CorrectnessRuleOptions = {}): WalkRule {
  const tracker = recordTracker();
  const reported = new Set<string>();
  const undefinedNames = new Set<string>();
  // Undeclared names, reported in finish: a `typeof name` guard anywhere in the script means
  // the script expects the name to be missing.
  const guarded = new Set<string>();
  const undefinedUses: Array<Reported & { name: string }> = [];
  let output = false;
  let lastStatement: AnyNode | undefined;

  const report = (ctx: WalkContext | FinishContext, r: Reported): void => {
    const { line, column } = r.position;
    // One finding per occurrence: an earlier finding of the rule elsewhere on the line never hides it.
    const key = `${r.rule}@${line}:${column}`;
    if (reported.has(key)) return;
    reported.add(key);
    const finding: PolicyFinding = {
      rule: r.rule,
      action: r.action,
      resolve: "fix",
      line,
      column,
      snippet: ctx.source?.snippet(line, column) ?? "",
      message: r.message,
    };
    if (r.fix) finding.fix = r.fix;
    if (r.suggestions?.length) finding.suggestions = r.suggestions;
    ctx.report(finding);
  };

  /** META-WRAPPER-INTERNAL, once per line (B-227). */
  const reportInternal = (ctx: WalkContext | FinishContext, finding: PolicyFinding): void => {
    const key = `META-WRAPPER-INTERNAL@${finding.line}`;
    if (reported.has(key)) return;
    reported.add(key);
    ctx.report(finding);
  };

  /** The names a member key may have: its own, or every string a computed key may evaluate to. */
  const keyNames = (key: AnyNode, computed: boolean, ctx: WalkContext): string[] => {
    if (computed) return ctx.valueOf(key).flatMap((v) => (v.kind === "Str" ? [v.value] : []));
    if (key.type === "Identifier") return [key.name];
    return key.type === "Literal" && typeof key.value === "string" ? [key.value] : [];
  };

  /**
   * META-WRAPPER-INTERNAL for a scope member (B-227) at `key`. `caller` only on a read from a
   * value that may be a function or `arguments` (unknown or absent `receiver`): a property of
   * an object literal is data (`row.caller`).
   */
  const scopeMember = (key: AnyNode, computed: boolean, receiver: AnyNode | undefined, written: boolean, ctx: WalkContext): void => {
    const name = keyNames(key, computed, ctx).find(
      (n) => SCOPE_MEMBERS.has(n) && (n !== "caller" || (!written && (!receiver || ctx.valueOf(receiver).some((v) => v.kind === "Unknown")))),
    );
    if (name === undefined) return;
    const at = positionOf(key);
    reportInternal(ctx, scopeMemberFinding(name, at, ctx.source?.snippet(at.line, at.column) ?? ""));
  };

  /**
   * Every global `node` may name (fail closed), through aliases, either branch of a condition
   * and computed names the analyzer resolves (`Object.prototype`, `var j = JSON` → `JSON`):
   * `this` for the global object, and `this.JSON` is `JSON`. A name the script assigns without
   * declaring it is still the global.
   */
  const ownersOf = (node: AnyNode, ctx: WalkContext, seen: Set<Binding> = new Set()): string[] => {
    // A chain of aliases too long to follow may end at any print-path owner: it fails closed (FIX-026).
    if (seen.size >= MAX_OWNER_CHAIN) return PRINT_PATH_OWNERS;
    switch (node.type) {
      case "ThisExpression":
        return ["this"];
      case "MemberExpression": {
        const names = keyNames(node.property, node.computed, ctx);
        return ownersOf(node.object, ctx, seen).flatMap((base) => names.map((name) => (base === "this" ? name : `${base}.${name}`)));
      }
      case "ConditionalExpression":
        return [...ownersOf(node.consequent, ctx, seen), ...ownersOf(node.alternate, ctx, seen)];
      case "LogicalExpression":
        return [...ownersOf(node.left, ctx, seen), ...ownersOf(node.right, ctx, seen)];
      case "SequenceExpression":
        return ownersOf(node.expressions[node.expressions.length - 1]!, ctx, seen);
      case "AssignmentExpression":
        return ownersOf(node.right, ctx, seen);
      case "Identifier": {
        const binding = ctx.binding(node);
        if (!binding || binding.kind === "implicit") return [node.name === "globalThis" || node.name === "global" ? "this" : node.name];
        if (seen.has(binding)) return [];
        seen.add(binding);
        return binding.definitions.flatMap((d) => ((d.kind === "init" || d.kind === "assign") && d.value ? ownersOf(d.value, ctx, seen) : []));
      }
      default:
        return [];
    }
  };

  /** True when `node` is written: assigned, updated, or a for-in/of or destructuring target. */
  const isWritten = (node: AnyNode, ctx: WalkContext): boolean => {
    const parent = ctx.parent;
    switch (parent?.type) {
      case "AssignmentExpression":
      case "AssignmentPattern":
      case "ForInStatement":
      case "ForOfStatement":
        return parent.left === node;
      case "UpdateExpression":
      case "ArrayPattern":
      case "RestElement":
        return true;
      case "Property":
        return parent.value === node && ctx.ancestors[ctx.ancestors.length - 2]?.type === "ObjectPattern";
      default:
        return false;
    }
  };

  /** META-WRAPPER-INTERNAL for a change of the wrapper's print path (B-227): `names` of `owner`. */
  const printPath = (owner: AnyNode, names: readonly string[], at: AnyNode, ctx: WalkContext, through?: string): void => {
    const what = ownersOf(owner, ctx)
      .flatMap((base) => names.map((name) => printPathMember(base, name)))
      .find((w) => w !== undefined);
    if (what === undefined) return;
    const position = positionOf(at);
    reportInternal(ctx, printPathFinding(what, position, ctx.source?.snippet(position.line, position.column) ?? "", through));
  };

  /** `Object.defineProperty(JSON, 'stringify', …)` and the other ways to define a member. */
  const definePrintPath = (node: CallExpression, callee: MemberExpression, method: string, ctx: WalkContext): void => {
    const [target, second] = node.arguments;
    if (!target) return;
    if (method === "__defineGetter__" || method === "__defineSetter__") {
      printPath(callee.object, keyNames(target, true, ctx), target, ctx, method);
      return;
    }
    for (const fn of new Set(ownersOf(callee, ctx))) {
      if ((fn === "Object.defineProperty" || fn === "Reflect.defineProperty") && second) printPath(target, keyNames(second, true, ctx), second, ctx, fn);
      if (fn !== "Object.defineProperties" && fn !== "Object.assign") continue;
      for (const source of node.arguments.slice(1)) {
        if (source.type !== "ObjectExpression") continue;
        for (const p of source.properties) if (p.type === "Property") printPath(target, keyNames(p.key, p.computed, ctx), p.key, ctx, fn);
      }
    }
  };

  /** The `next()` loops the walk is in, by their record binding. */
  const nextLoopDrivers = (ctx: WalkContext): Set<Binding> =>
    new Set(
      ctx.loops.filter((l) => l.driverRole === "iterator" && (l.driverMethod === "next" || l.driverMethod === "_next") && l.driver).map((l) => l.driver!),
    );

  /**
   * An element of the record a surrounding next() loop advances: the object is reused for every
   * row. Each literal is searched once, so a value that holds itself (`item = {prev: item}`) ends,
   * and at most {@link MAX_VALUE_DEPTH} literals and variables deep.
   */
  const reusedElement = (expr: AnyNode, ctx: WalkContext, drivers: Set<Binding>, seen = new Set<AnyNode>(), depth = 0): AnyNode | undefined => {
    const e = unwrap(expr);
    if (isElement(ctx.valueOf(e))) {
      const root = rootBinding(e, ctx);
      return root && drivers.has(root) ? e : undefined;
    }
    if (seen.has(e) || depth >= MAX_VALUE_DEPTH) return undefined;
    seen.add(e);
    if (e.type === "ObjectExpression") {
      for (const p of e.properties)
        if (p.type === "Property" && !p.computed) {
          const found = reusedElement(p.value, ctx, drivers, seen, depth + 1);
          if (found) return found;
        }
    }
    if (e.type === "ArrayExpression") {
      for (const el of e.elements)
        if (el && el.type !== "SpreadElement") {
          const found = reusedElement(el, ctx, drivers, seen, depth + 1);
          if (found) return found;
        }
    }
    if (e.type === "Identifier") {
      const binding = ctx.binding(e);
      const definition = binding?.definitions.length === 1 ? binding.definitions[0] : undefined;
      const value = definition?.value ? unwrap(definition.value) : undefined;
      if (value && (value.type === "ObjectExpression" || value.type === "ArrayExpression")) return reusedElement(value, ctx, drivers, seen, depth + 1);
    }
    return undefined;
  };

  const pushElement = (ctx: WalkContext, element: AnyNode, how: string): void =>
    report(ctx, {
      rule: "CORR-PUSH-ELEMENT",
      action: "block",
      message: `${how} stores ${sourceName(element) || "a field"}, a GlideElement the loop reuses for every row: every entry ends up with the last row's value.`,
      position: positionOf(element),
      fix: `Store the value instead: ${sourceName(element) ? `String(${sourceName(element)})` : "String(gr.field)"} or gr.getValue('field').`,
    });

  const visitIdentifier = (node: AnyNode & { type: "Identifier" }, ctx: WalkContext): void => {
    if (!isVariableName(ctx.parent, ctx.key) || ctx.binding(node)) return;
    const parent = ctx.parent;
    if (parent?.type === "UnaryExpression" && parent.operator === "typeof") {
      guarded.add(node.name);
      return;
    }
    const name = node.name;
    const position = positionOf(node);
    if (options.scoped && name === "Packages") {
      report(ctx, {
        rule: "CORR-GS-PRINT-SCOPED",
        action: "block",
        message: "Packages (Java access) is not available in a scoped application.",
        position,
        fix: "Use a platform API instead of Java classes.",
      });
      return;
    }
    if (undefinedNames.has(name)) return;
    // The wrapper defines its internals; META-WRAPPER-INTERNAL reports every use of them.
    if (!options.raw && WRAPPER_INTERNALS.includes(name)) return;
    const group = serverGlobal(name);
    if (group && !group.available && group.rule) {
      undefinedNames.add(name);
      const browser = group.rule === "CORR-CLIENT-API";
      undefinedUses.push({
        name,
        rule: group.rule,
        action: "block",
        message: browser
          ? `${name} is a browser API; it does not exist in a server-side script.`
          : `${name} exists only in business rules and other record scripts; a background script has none.`,
        position,
        fix: browser
          ? name === "console"
            ? "Use gs.info() to log, or return the value."
            : "Use the server-side API (GlideRecord, gs) instead."
          : "Read the record with new GlideRecord(table) and get(sys_id) instead.",
      });
      return;
    }
    const wrapperName = options.raw === true && WRAPPER_NAMES.includes(name);
    if (group && !wrapperName) return;
    if (!group && (name.startsWith("Glide") || scopeNamespace(name) || options.isScriptInclude?.(name))) return;
    const typo = closestDeclared(name, ctx.scopes.bindings);
    if (!typo && !wrapperName && !options.isScriptInclude && /^[A-Z]/.test(name)) return;
    undefinedNames.add(name);
    undefinedUses.push(undefinedVar(name, typo, position));
  };

  const undefinedVar = (name: string, typo: string | undefined, position: Position): Reported & { name: string } => {
    const wrapperName = options.raw === true && WRAPPER_NAMES.includes(name);
    return {
      name,
      rule: "CORR-UNDEFINED-VAR",
      action: typo ? "block" : "warn",
      message: wrapperName
        ? `${name} is defined by the wrapper, and --raw posts the script without it: ${name} is not defined.`
        : typo
          ? `${name} is not defined; the script declares ${typo}. The run would fail with a ReferenceError.`
          : `${name} is not declared in the script and is not a known server-side global; the run fails with a ReferenceError if it is not defined on the instance.`,
      position,
      fix: wrapperName ? "Drop --raw, or do not use the wrapper's helpers." : typo ? `Use ${typo}.` : `Declare ${name} with var, or check the spelling.`,
      ...(typo ? { suggestions: [typo] } : {}),
    };
  };

  const closestDeclared = (name: string, bindings: readonly Binding[]): string | undefined => {
    const max = name.length <= 4 ? 1 : 2;
    let best: { name: string; distance: number } | undefined;
    for (const binding of bindings) {
      if (binding.kind === "implicit" || binding.name === name) continue;
      const distance = editDistance(name, binding.name, max);
      if (distance <= max && (!best || distance < best.distance)) best = { name: binding.name, distance };
    }
    return best?.name;
  };

  const visitCall = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return;
    const method = staticPropertyName(callee);
    if (method === undefined) return;
    if (!options.raw) definePrintPath(node, callee, method, ctx);
    const receiver = globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes);
    if (receiver === "gs" && OUTPUT_CALLS.has(method)) output = true;
    if (options.scoped && receiver === "gs" && GLOBAL_ONLY_GS.has(method)) {
      report(ctx, {
        rule: "CORR-GS-PRINT-SCOPED",
        action: "block",
        message: `gs.${method}() is available only in the global scope; in a scoped application the call fails${method === "print" ? ", even inside try/catch" : ""}.`,
        position: positionOf(callee.property),
        fix: method === "sleep" ? "Remove gs.sleep()." : "Use gs.info().",
      });
    }
    if ((method === "push" || method === "unshift") && ctx.loops.length) {
      const drivers = nextLoopDrivers(ctx);
      if (!drivers.size || ctx.valueOf(callee.object).some((v) => v.kind === "GR" || v.kind === "Element")) return;
      for (const arg of node.arguments) {
        if (arg.type === "SpreadElement") continue;
        const element = reusedElement(arg, ctx, drivers);
        if (element) return pushElement(ctx, element, `${sourceName(callee) || method}()`);
      }
    }
  };

  const visitAssignment = (node: AnyNode & { type: "AssignmentExpression" }, ctx: WalkContext): void => {
    // `JSON = …` replaces the global the wrapper prints with (B-227); a declared JSON is the script's own.
    if (!options.raw && node.left.type === "Identifier" && node.left.name === "JSON" && (ctx.binding(node.left)?.kind ?? "implicit") === "implicit") {
      const position = positionOf(node.left);
      reportInternal(ctx, printPathFinding("JSON", position, ctx.source?.snippet(position.line, position.column) ?? ""));
    }
    if (node.operator !== "=" || node.left.type !== "MemberExpression" || !ctx.loops.length) return;
    const drivers = nextLoopDrivers(ctx);
    if (!drivers.size) return;
    const target = node.left;
    if (target.object.type === "ThisExpression" || ctx.valueOf(target.object).some((v) => v.kind === "GR" || v.kind === "Element")) return;
    const element = reusedElement(node.right, ctx, drivers);
    if (element) pushElement(ctx, element, `${sourceName(target) || "This assignment"} =`);
  };

  const visitBinary = (node: BinaryExpression, ctx: WalkContext): void => {
    if (node.operator !== "===" && node.operator !== "!==") return;
    const sides: Array<[Expression | AnyNode, Expression | AnyNode]> = [
      [node.left, node.right],
      [node.right, node.left],
    ];
    for (const [element, other] of sides) {
      if (!isElement(ctx.valueOf(element))) continue;
      const o = unwrap(other);
      const literal =
        (o.type === "Literal" && o.value !== null && o.regex === undefined) || o.type === "TemplateLiteral" || ctx.values.stringOf(o) !== undefined;
      if (!literal) continue;
      const name = sourceName(element) || "The field";
      report(ctx, {
        rule: "CORR-STRICT-EQ-ELEMENT",
        action: "warn",
        message: `${name} is a GlideElement object, so ${node.operator} with a primitive is always ${node.operator === "===" ? "false" : "true"}.`,
        position: positionOf(node),
        fix: `Compare the value: ${valueRead(element, ctx) ?? `String(${name})`} ${node.operator} …`,
      });
      return;
    }
  };

  const visitReturn = (node: ReturnStatement, ctx: WalkContext): void => {
    if (ctx.fn.node.type !== "Program" || !node.argument) return;
    output = true;
    const found = javaValue(node.argument, ctx, 0);
    if (!found) return;
    const what =
      found.kind === "GR"
        ? "a GlideRecord: the result shows only its table and sys_id"
        : found.kind === "Element"
          ? "a GlideElement: the result shows String(element), its raw value"
          : "a Java object: the result shows String(object)";
    report(ctx, {
      rule: "CORR-RETURN-JAVA",
      action: "info",
      message: `${sourceName(found.node) || "The returned value"} is ${what}.`,
      position: positionOf(found.node),
      fix: "Return plain values: gr.getValue('field'), gr.getDisplayValue('field'), String(x).",
    });
  };

  const javaValue = (expr: AnyNode, ctx: WalkContext, depth: number): { node: AnyNode; kind: string } | undefined => {
    const e = unwrap(expr);
    if (e.type === "ObjectExpression" && depth < 3) {
      for (const p of e.properties)
        if (p.type === "Property") {
          const found = javaValue(p.value, ctx, depth + 1);
          if (found) return found;
        }
      return undefined;
    }
    if (e.type === "ArrayExpression" && depth < 3) {
      for (const el of e.elements)
        if (el && el.type !== "SpreadElement") {
          const found = javaValue(el, ctx, depth + 1);
          if (found) return found;
        }
      return undefined;
    }
    const values = ctx.valueOf(e);
    const java =
      values.length > 0 &&
      values.every((v) => v.kind === "GR" || v.kind === "Element" || v.kind === "User" || v.kind === "Session" || (v.kind === "Class" && isJavaClass(v.name)));
    return java ? { node: e, kind: values[0]!.kind } : undefined;
  };

  const visitCatch = (node: CatchClause, ctx: WalkContext): void => {
    if (node.body.body.length > 0) return;
    const text = ctx.source?.text.slice(node.body.start + 1, node.body.end - 1) ?? "";
    if (text.trim() !== "") return;
    report(ctx, {
      rule: "CORR-EMPTY-CATCH",
      action: "warn",
      message: "This catch block is empty: it swallows the error, and the run reports success without the cause.",
      position: positionOf(node),
      fix: "Log the error with gs.error(String(e)), return it, or let it throw.",
    });
  };

  /** `gr.short_description.name`: a walk through a field that is not a reference (knowledge). */
  const visitMember = (node: MemberExpression, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if (!options.raw) {
      const written = parent?.type === "AssignmentExpression" && parent.left === node && parent.operator === "=";
      scopeMember(node.property, node.computed, node.object, written, ctx);
      if (isWritten(node, ctx)) printPath(node.object, keyNames(node.property, node.computed, ctx), node.property, ctx);
    }
    if (!options.walkPath) return;
    if (parent?.type === "MemberExpression" && parent.object === node) return;
    const called = parent?.type === "CallExpression" && parent.callee === node;
    for (const value of ctx.valueOf(node)) {
      if (value.kind !== "Element" || value.table === null) continue;
      let path = called ? value.path.slice(0, -1) : value.path;
      while (path.length > 1 && ELEMENT_METHODS.has(path[path.length - 1]!)) path = path.slice(0, -1);
      if (path.length < 2) continue;
      const walk = options.walkPath(value.table, path);
      if (!walk || walk.ok || walk.reason !== "not-reference" || walk.at === 0) continue;
      const through = path[walk.at - 1]!;
      report(ctx, {
        rule: "CORR-DOTWALK-UNKNOWN",
        action: "block",
        message: `${sourceName(node) || path.join(".")} walks through ${through}, which is not a reference field, so .${walk.segment} does not exist.`,
        position: positionOf(node),
        fix: `Read ${through} itself, or walk through a reference field.`,
      });
      return;
    }
  };

  const finish = (ctx: FinishContext): void => {
    if (!options.raw) {
      // Every use of the internals, declared, assigned or only read (B-227).
      const internals = [
        ...ctx.scopes.bindings.filter((b) => WRAPPER_INTERNALS.includes(b.name)).flatMap((b) => b.references),
        ...ctx.scopes.unresolved.filter((id) => WRAPPER_INTERNALS.includes(id.name)),
      ].sort((a, b) => a.start - b.start);
      for (const id of internals) {
        const at = positionOf(id);
        reportInternal(ctx, wrapperInternalFinding(id.name, at, ctx.source?.snippet(at.line, at.column) ?? ""));
      }
      for (const binding of ctx.scopes.bindings) {
        if (!WRAPPER_NAMES.includes(binding.name) || WRAPPER_INTERNALS.includes(binding.name)) continue;
        const at = binding.declarations[0] ?? binding.definitions[0]?.target;
        if (!at) continue;
        report(ctx, {
          rule: "CORR-RESERVED-NAME",
          action: "block",
          message: `${binding.name} is a name the run's wrapper uses (A4S.params and the A4S helpers); the script must not ${binding.kind === "implicit" ? "assign" : "declare"} it.`,
          position: positionOf(at),
          fix: `Rename ${binding.name}.`,
        });
      }
    }
    // `n++` or `n += 1` on a name never declared nor assigned with `=` reads it first.
    for (const binding of ctx.scopes.bindings) {
      if (binding.kind !== "implicit" || undefinedNames.has(binding.name) || serverGlobal(binding.name)) continue;
      if (!options.raw && WRAPPER_INTERNALS.includes(binding.name)) continue;
      if (!binding.definitions.every((d) => d.kind === "update" || d.kind === "compound")) continue;
      const typo = closestDeclared(binding.name, ctx.scopes.bindings);
      undefinedNames.add(binding.name);
      undefinedUses.push(undefinedVar(binding.name, typo, positionOf(binding.references[0]!)));
    }
    for (const use of undefinedUses) if (!guarded.has(use.name)) report(ctx, use);
    for (const record of tracker.records(ctx)) recordRules(record, ctx);
    if (!output && !options.raw) {
      const at = lastStatement ?? ctx.program;
      report(ctx, {
        rule: "CORR-NO-OUTPUT",
        action: "info",
        message: "The script returns no value and prints nothing: the run will return nothing.",
        position: { line: at.loc?.start.line ?? 1, column: (at.loc?.start.column ?? 0) + 1 },
        fix: "End with return <the answer>;",
      });
    }
  };

  const recordRules = (record: RecordUse, ctx: FinishContext): void => {
    const name = record.binding.name;
    const calls = record.members.filter((m): m is MemberUse & { call: CallExpression } => m.call !== undefined);
    const queries = calls.filter((m) => m.name === "query" || m.name === "_query");

    // CORR-NEXT-BEFORE-QUERY: only query building and row reads, and the record is never loaded.
    if (record.fresh && !record.escapes && queries.length === 0) {
      const known = record.members.every((m) =>
        m.call ? m.name !== undefined && (QUERY_BUILDING.has(m.name) || ROW_READS.has(m.name) || ROW_NEUTRAL.has(m.name)) : !m.assigned,
      );
      const read = calls.find((m) => ROW_READS.has(m.name ?? ""));
      if (known && read) {
        const loop = read.name === "next" || read.name === "_next" || read.name === "hasNext";
        report(ctx, {
          rule: "CORR-NEXT-BEFORE-QUERY",
          action: "block",
          message: loop
            ? `${name}.${read.name}() reads rows, but ${name}.query() is never called: it returns false${read.loopTest ? " and the loop never runs" : ""}.`
            : `${name}.${read.name}() reads a record that was never loaded: ${name}.query() or ${name}.get() is never called.`,
          position: positionOf(read.member.property),
          fix: `Call ${name}.query() after adding the conditions.`,
        });
      }
    }

    // CORR-QUERY-ORDER: a condition, limit or order added after the last query().
    if (queries.length && !record.escapes) {
      const last = queries[queries.length - 1]!.call.start;
      for (const m of calls) {
        if (m.call.start <= last || !QUERY_CHANGES.has(m.name ?? "")) continue;
        report(ctx, {
          rule: "CORR-QUERY-ORDER",
          action: "warn",
          message: `${name}.${m.name}() comes after ${name}.query(): it does not change the rows already queried.`,
          position: positionOf(m.member.property),
          fix: `Move it before ${name}.query(), or call query() again after it.`,
        });
      }
    }

    // CORR-AGG-NO-AGGREGATE: getAggregate of an aggregate that was never added.
    if (record.cls === "GlideAggregate" && !record.escapes) {
      const literal = (m: MemberUse & { call: CallExpression }): [string, string] | undefined => {
        const [type, field] = m.call.arguments;
        if (!type || type.type === "SpreadElement") return undefined;
        const t = ctx.values.stringOf(type);
        const f = field === undefined ? "" : field.type === "SpreadElement" ? undefined : ctx.values.stringOf(field);
        return t === undefined || f === undefined ? undefined : [t.toUpperCase(), f];
      };
      const added = calls.filter((m) => m.name === "addAggregate").map(literal);
      if (!added.includes(undefined) && !calls.some((m) => m.name === "addTrend")) {
        for (const m of calls) {
          if (m.name !== "getAggregate") continue;
          const wanted = literal(m);
          if (!wanted || added.some((a) => a![0] === wanted[0] && a![1] === wanted[1])) continue;
          const args = wanted[1] ? `'${wanted[0]}', '${wanted[1]}'` : `'${wanted[0]}'`;
          report(ctx, {
            rule: "CORR-AGG-NO-AGGREGATE",
            action: "block",
            message: `${name}.getAggregate(${args}) reads an aggregate that ${name}.addAggregate(${args}) never added: it returns nothing.`,
            position: positionOf(m.member.property),
            fix: `Call ${name}.addAggregate(${args}) before ${name}.query().`,
          });
        }
      }
    }

    // CORR-AGG-IMPLICIT-GROUP: one record, defined once, that no other code can reach.
    if (record.cls === "GlideAggregate" && record.fresh && !record.escapes && record.binding.definitions.length === 1) {
      const found = implicitGroup(calls, ctx.values);
      if (found) {
        const { use, type, field } = found;
        const added = field === undefined ? `'${type}', …` : `'${type}', '${field}'`;
        report(ctx, {
          rule: "CORR-AGG-IMPLICIT-GROUP",
          action: "block",
          message:
            `${name}.addAggregate(${added}) without ${name}.setGroup(false) groups the rows by ${field ?? "that field"}, ` +
            `so the one ${name}.next() reads the first group's ${type}, not the ${type} of every matching row.`,
          position: positionOf(use.member.property),
          fix: `Add ${name}.setGroup(false); before ${name}.query().`,
        });
      }
    }

    // CORR-GET-UNCHECKED: get() as a statement, then the fields are read.
    for (const get of calls) {
      if ((get.name !== "get" && get.name !== "_get") || get.used) continue;
      const readsAfter = record.members.some(
        (m) => m.member.start > get.call.end && (m.call ? ["getValue", "getDisplayValue", "getUniqueValue", "getElement"].includes(m.name ?? "") : !m.assigned),
      );
      if (!readsAfter) continue;
      report(ctx, {
        rule: "CORR-GET-UNCHECKED",
        action: "info",
        message: `${name}.${get.name}() returns false when no record matches; the result is ignored and the fields are read anyway.`,
        position: positionOf(get.member.property),
        fix: `if (!${name}.get(…)) { return 'not found'; }`,
      });
    }
  };

  const own: WalkRule = {
    name: "correctness",
    enter: {
      Identifier: visitIdentifier,
      CallExpression: visitCall,
      AssignmentExpression: visitAssignment,
      BinaryExpression: visitBinary,
      ReturnStatement: visitReturn,
      CatchClause: visitCatch,
      MemberExpression: visitMember,
      ObjectPattern(node, ctx) {
        if (options.raw) return;
        // `var { __parent__: p } = f` reads f.__parent__; the source is unknown in a parameter.
        const parent = ctx.parent;
        const source =
          parent?.type === "VariableDeclarator" && parent.id === node
            ? (parent.init ?? undefined)
            : parent?.type === "AssignmentExpression" && parent.left === node
              ? parent.right
              : undefined;
        for (const p of node.properties) if (p.type === "Property") scopeMember(p.key, p.computed, source, false, ctx);
      },
      Program(node) {
        lastStatement = node.body[node.body.length - 1];
      },
    },
    finish,
  };
  return composeRules("correctness", [tracker.rule, own]);
}
