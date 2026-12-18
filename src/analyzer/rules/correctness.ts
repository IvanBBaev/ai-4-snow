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
// CORR-UPDATE-UNLOADED (B-037) predicts a write to the wrong record: update() on a record nothing
// loaded inserts a new one. It escalates like the runtime failures, and its certain form (a record
// made in place that no load call or hand-over may reach before the write) is a block that neither
// --force nor a comment lowers.

import type {
  AnyNode,
  AssignmentExpression,
  BinaryExpression,
  CallExpression,
  CatchClause,
  Expression,
  Identifier,
  MemberExpression,
  ReturnStatement,
  WithStatement,
} from "../../../vendor/acorn/acorn.mjs";
import { scopeNamespace, serverGlobal, stripGlobal } from "../api.js";
import { calledMember, childrenOf, isFunction, isLoop, isVariableName, parentMap, staticPropertyName, type CallNode } from "../ast.js";
import { TABLE_HELPER } from "../helper-runs.js";
import { memberNameOf, methodRuns, runsOthers } from "../invocations.js";
import { A4S_MEMBERS } from "../params-trust.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import type { Binding, Definition, Scope, ScopeAnalysis } from "../scope.js";
import type { Position } from "../types.js";
import { aliasedGlobalName, globalName, isUntyped, likely, mayBeOther, type Values, type ValueSet } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { composeRules, QUERY_BUILDING, recordTracker, unwrap, type KnowledgeHooks, type MemberUse, type RecordTracker, type RecordUse } from "./records.js";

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
  { id: "CORR-UPDATE-UNLOADED", tier: "R", suppressible: true },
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
  /** The record tracker this rule runs, when another rule of the same walk reads it too. */
  tracker?: RecordTracker;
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
 * caller's arguments). Whether ServiceNow's Rhino exposes `__parent__` is for B-219 to
 * confirm; until then they block (fail closed). A Map: `__proto__` cannot key an object literal.
 */
export const SCOPE_MEMBERS: ReadonlyMap<string, string> = new Map([
  ["__parent__", "a function's scope"],
  ["__proto__", "an object's prototype"],
  ["caller", "the calling function"],
]);

/**
 * What lets a script forge the type the analyzer gives a value (FIX-041), for the message of a read
 * that the type no longer vouches for.
 */
const FORGERY =
  "it replaces or defines what the type rests on, sets a prototype, reads a property descriptor, copies into or writes by a " +
  "computed name on a value the analyzer cannot type, uses its own top-level arguments or a variable named arguments, or uses with, Proxy or Reflect";
const FORGERY_FIX =
  "or remove what lets the script forge the value's type: Object.defineProperty and the like, a __proto__ key, a copy into or a write by a " +
  "computed name on this, a parameter or a global, a replaced A4S.table, the script's own top-level arguments, with, Proxy, Reflect.";

/**
 * META-WRAPPER-INTERNAL for one of {@link SCOPE_MEMBERS}: a certain block, like a named internal.
 * `forged`: a `caller` read from a value the analyzer types, in a script that may forge the type (FIX-041).
 */
export function scopeMemberFinding(name: string, position: Position, snippet: string, forged = false): PolicyFinding {
  return {
    rule: "META-WRAPPER-INTERNAL",
    action: "block",
    resolve: "fix",
    line: position.line,
    column: position.column,
    snippet,
    message:
      `.${name} reaches ${SCOPE_MEMBERS.get(name) ?? "past the script"} in Rhino, and through it the run's wrapper: a script could ` +
      "print the wrapper's own result and meta markers, which the CLI trusts, so nothing sends a script that uses it." +
      (forged ? ` The analyzer types the value it reads from, but the script may have forged that type: ${FORGERY}.` : ""),
    fix:
      name === "caller"
        ? "Pass what the function needs as an argument; for a property of your own data, use another name (row.callerName)" +
          (forged ? `, ${FORGERY_FIX}` : ".")
        : name === "__proto__"
          ? "Use Object.create() or Object.getPrototypeOf() instead."
          : "Remove it: a script needs no scope object.",
    certain: true,
  };
}

/**
 * META-WRAPPER-INTERNAL for a member read by a computed name the analyzer cannot resolve to known
 * strings (FIX-041), on a value that may be a function, `arguments` or `this`: the name may be one
 * of {@link SCOPE_MEMBERS}. A certain block, like the name itself. Why the value may be one:
 * `untyped`, the analyzer cannot type it; `forged`, it types it but the script may forge the type;
 * `scanned`, only the text scan judged the script, which cannot tell such a value from data.
 */
export function computedMemberFinding(position: Position, snippet: string, basis: "untyped" | "forged" | "scanned" = "untyped"): PolicyFinding {
  return {
    rule: "META-WRAPPER-INTERNAL",
    action: "block",
    resolve: "fix",
    line: position.line,
    column: position.column,
    snippet,
    message:
      (basis === "scanned"
        ? "This reads a member by a computed name, and only a text scan judged the script (it does not parse), which cannot tell the name or what it reads from. "
        : basis === "forged"
          ? `This reads a member by a name computed at run time, from a value whose type the script may have forged (${FORGERY}), so it may be a function, arguments or this. `
          : "This reads a member by a name computed at run time, from a value that may be a function, arguments or this (the analyzer cannot type it). ") +
      "The name may be Rhino's __parent__, __proto__ or caller, which reach the run's wrapper: a script could print the wrapper's own result " +
      "and meta markers, which the CLI trusts, so nothing sends it.",
    fix:
      basis === "scanned"
        ? "Fix the syntax (Rhino-only syntax included) so the analyzer can resolve the name, or use a literal name (obj.name or obj['name'])."
        : basis === "forged"
          ? `Use a literal name (obj.name or obj['name']), ${FORGERY_FIX}`
          : "Use a literal name (obj.name or obj['name']). For data looked up by key, keep it in an object or array literal of the script's own " +
            "(var byKey = {}; byKey[key]), or read the keys of the same object in a loop (for (var k in row) { row[k]; }).",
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

/** Every value is a GlideElement; a helper's record in doubt counts as its record (values.ts `likely`): these rules only add findings (FIX-141). */
const isElement = (values: ValueSet): boolean => {
  const kept = likely(values);
  return kept.length > 0 && kept.every((v) => v.kind === "Element");
};

/** How many object or array literals and variables CORR-PUSH-ELEMENT follows into one stored value. */
const MAX_VALUE_DEPTH = 32;

/** The `with` statements a bare scope member is read off (FIX-285); past them, off an object the analyzer cannot type (fail closed). */
export const MAX_WITH_READ = 32;

/** The aliases `ownersOf` follows before it answers every owner of a print-path member or of a define function. */
const MAX_OWNER_CHAIN = 256;
/**
 * Members that define or re-parent another object's members, so a scope member may become an
 * enumerable key and no type holds (FIX-041), and the descriptor reads that hand out such a
 * function, or a copy function, without naming it.
 */
const MEMBER_DEFINERS: ReadonlySet<string> = new Set([
  "defineProperty",
  "defineProperties",
  "setPrototypeOf",
  "__defineGetter__",
  "__defineSetter__",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "__lookupGetter__",
  "__lookupSetter__",
]);
/** Members that copy members into their first argument (FIX-041): into a global, `gs` or `A4S`, they replace what a type rests on. */
const MEMBER_COPIERS: ReadonlySet<string> = new Set(["assign", "extend", "extendsObject"]);
/** The record classes `new` types as a GlideRecord (values.ts). */
const RECORD_CLASSES: readonly string[] = ["GlideRecord", "GlideRecordSecure", "GlideAggregate"];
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
  const fields = new Set(likely(ctx.valueOf(element)).map((v) => (v.kind === "Element" ? v.field : "")));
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
  /** The finding holds whatever the flags: neither --force nor a comment lowers it (PolicyFinding.certain). */
  certain?: boolean;
}

/** The CORR-* rules, as one rule of the shared walk. */
export function correctnessRule(options: CorrectnessRuleOptions = {}): WalkRule {
  const tracker = options.tracker ?? recordTracker({ doubted: true });
  const unloaded = unloadedWriteRule(tracker);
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
    if (r.certain) finding.certain = true;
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

  // FIX-041: what the reads of a member by a name the analyzer cannot resolve (and B-227's
  // `caller` reads) rely on, known only once the walk is over; such a read waits for `finish`
  // unless its receiver is untyped and no for-in loop vouches for its key.
  // - The types the analyzer gives a receiver rest on the platform's names (`new GlideRecord`,
  //   `A4S.table`) and on its literals' prototypes. `writtenMembers` holds every member name the
  //   script writes on a value whose type does not vouch (A4S, gs, a global, a prototype, a
  //   parameter, `new Object(A4S)`); `definer` says it defines members or prototypes
  //   (`Object.defineProperty`, `setPrototypeOf`, a `__proto__` key) or reads a descriptor, which
  //   hands out such a function unnamed; `copiesInto` that it copies members into such a value
  //   (`Object.assign`); `opaqueWrite` that it writes a member by a name it cannot resolve on one
  //   (`this[k] = v`, which may be the global object); `wrapperArguments` that it uses its own
  //   top-level `arguments`, through which it can re-point the wrapper's `A4S` parameter, and
  //   `a4sTable` that it may call `A4S.table`, whose records the analyzer types.
  // - `argumentsEscape`: an `arguments` object (whose `caller` is a scope member) may reach a value
  //   other than `arguments[…]` itself; `argumentsWritten`: a write of `arguments[i]` may re-point
  //   a parameter; `enumerable`: a scope member may become an enumerable key (written by its name).
  const writtenMembers = new Set<string>();
  let definer = false;
  let copiesInto = false;
  let opaqueWrite = false;
  let wrapperArguments = false;
  let a4sTable = false;
  let a4sEscapes = false;
  let argumentsEscape = false;
  let argumentsWritten = false;
  let enumerable = false;
  let sawWith = false;
  let sawReflection = false;
  interface PendingRead {
    /** The finding, saying whether the receiver's type is one the script may have forged. */
    finding: (forged: boolean) => PolicyFinding;
    /** The names the receiver's type rests on; undefined when it is untyped. */
    typedBy: readonly string[] | undefined;
    /** The for-in loop that vouches for the key: an A4S member's link, and whether its object is a parameter. */
    forIn?: { links: readonly string[]; param: boolean };
  }
  const pendingReads: PendingRead[] = [];

  /**
   * The names a receiver's type rests on (FIX-041, reviews rounds 1 and 2): a script that replaces
   * one of them, or a prototype, may hand a function or `arguments` behind that type. Only a record,
   * a record's field (the platform's Java objects), an array or object literal and a string vouch;
   * the last two rest on no name, as only a define call can change their built-in prototypes.
   * Undefined when the receiver may be a function or `arguments` whatever the script does: absent
   * (a parameter's pattern), untyped (a function, `arguments`, `this`, a parameter, a call's
   * result) or typed without relying on it (`mayBeOther`), or of a kind no legitimate computed read needs and the script can reach into: a
   * GlideQuery, a user, a session, any other class's instance (a script include, `new Object(x)`).
   */
  const typeBasis = (receiver: AnyNode | undefined, ctx: WalkContext): string[] | undefined => {
    if (!receiver) return undefined;
    const names = new Set<string>();
    for (const v of ctx.valueOf(receiver)) {
      if (v.kind === "Str" || v.kind === "Plain") continue;
      // What a tag or an alias of A4S gave may be anything (FIX-108, FIX-089).
      if (mayBeOther(v)) return undefined;
      // A record comes from its class, A4S.table or a field's getRefRecord, a field from a record by
      // its path or getElement; a constructor's `prototype` becomes its instances' prototype.
      if (v.kind === "GR") for (const n of [v.class, "table", "getRefRecord", "prototype"]) names.add(n);
      else if (v.kind === "Element") for (const n of [...RECORD_CLASSES, "table", "getRefRecord", "getElement", "prototype", ...v.path]) names.add(n);
      else return undefined;
    }
    return [...names];
  };

  /**
   * META-WRAPPER-INTERNAL for a scope member (B-227) at `key`. `caller` only on a read from a
   * value that may be a function or `arguments`: one the analyzer cannot type, or one whose type
   * the script may have forged (FIX-041, `finish` decides); a property of an object literal is
   * data (`row.caller`).
   */
  const scopeMember = (key: AnyNode, computed: boolean, receiver: AnyNode | undefined, written: boolean, ctx: WalkContext): void => {
    const names = keyNames(key, computed, ctx).filter((n) => SCOPE_MEMBERS.has(n) && (n !== "caller" || !written));
    if (names.length === 0) return;
    const name = names.find((n) => n !== "caller") ?? "caller";
    const at = positionOf(key);
    const finding = (forged: boolean): PolicyFinding => scopeMemberFinding(name, at, ctx.source?.snippet(at.line, at.column) ?? "", forged);
    const typedBy = name === "caller" ? typeBasis(receiver, ctx) : undefined;
    if (typedBy === undefined) reportInternal(ctx, finding(false));
    else pendingReads.push({ finding, typedBy });
  };

  /** The `with` statements around the walk's node, innermost last (FIX-285). */
  const withsAround: WithStatement[] = [];

  /**
   * A scope member (B-227) by its bare name inside `with` (FIX-285): there a name is first a member of
   * the object, so it is read off the objects around it, as `o.caller` is, and refused alike: once,
   * off the innermost object the analyzer cannot type, else off the innermost it types (refused in
   * `finish`, as any typed read in a script with `with` is). Past MAX_WITH_READ statements around it,
   * off an object it cannot type (fail closed), so that a read costs no more however deep they nest.
   */
  const withScopeMember = (node: Identifier, ctx: WalkContext): void => {
    if (withsAround.length === 0) return;
    const parent = ctx.parent;
    const written = parent?.type === "AssignmentExpression" && parent.left === node && parent.operator === "=";
    let typed: AnyNode | undefined;
    for (let i = withsAround.length - 1, read = 0; i >= 0; i--, read++) {
      if (read >= MAX_WITH_READ) {
        scopeMember(node, false, undefined, written, ctx);
        return;
      }
      const { object } = withsAround[i]!;
      // The object is read before its `with` begins.
      if (node.start >= object.start && node.end <= object.end) continue;
      if (typeBasis(object, ctx) === undefined) {
        scopeMember(node, false, object, written, ctx);
        return;
      }
      typed ??= object;
    }
    if (typed) scopeMember(node, false, typed, written, ctx);
  };

  /**
   * True when `expr` is always a number, a boolean, null or undefined, so no member's name (FIX-041):
   * a literal, arithmetic, a comparison, and a variable every write of which is one (a loop counter).
   * Past {@link MAX_VALUE_DEPTH} operators or {@link MAX_OWNER_CHAIN} variables it is not (fail closed).
   */
  const numeric = (expr: AnyNode, ctx: WalkContext, seen: Set<Binding> = new Set(), depth = 0): boolean => {
    const e = unwrap(expr);
    if (depth >= MAX_VALUE_DEPTH) return false;
    const of = (part: AnyNode): boolean => numeric(part, ctx, seen, depth + 1);
    switch (e.type) {
      case "Literal":
        return e.regex === undefined && (e.bigint !== undefined || e.value === null || typeof e.value === "number" || typeof e.value === "boolean");
      case "UnaryExpression":
        return e.operator !== "typeof";
      case "UpdateExpression":
        return true;
      case "BinaryExpression":
        return e.operator !== "+" || (of(e.left) && of(e.right));
      case "LogicalExpression":
        return of(e.left) && of(e.right);
      case "ConditionalExpression":
        return of(e.consequent) && of(e.alternate);
      case "SequenceExpression":
        return of(e.expressions[e.expressions.length - 1]!);
      case "AssignmentExpression":
        if (e.operator === "=") return of(e.right);
        return !["+=", "||=", "&&=", "??="].includes(e.operator) || (of(e.left) && of(e.right));
      case "Identifier": {
        const binding = ctx.binding(e);
        // A global may be set through the global object (`this.i = …`): never a counter.
        if (!binding || binding.kind === "implicit") return false;
        // A variable that reaches itself (`i = i + 1`) is a number on that path when its other writes are.
        if (seen.has(binding)) return true;
        if (seen.size >= MAX_OWNER_CHAIN) return false;
        seen.add(binding);
        return binding.definitions.every((d) => {
          if (d.kind === "update") return true;
          if (d.kind === "compound") return d.operator !== "+=" || (d.node.type === "AssignmentExpression" && of(d.node.right));
          return (d.kind === "init" || d.kind === "assign") && d.value !== undefined && of(d.value);
        });
      }
      default:
        return false;
    }
  };

  /** A key whose value the code fixes: a literal, or a template with no `${…}`. */
  const fixedKey = (key: AnyNode): boolean => key.type === "Literal" || (key.type === "TemplateLiteral" && key.expressions.length === 0);

  /** A computed key that names no member FIX-041 looks for: fixed, folded to strings (B-227 judges those), or a number. */
  const resolvedKey = (key: AnyNode, ctx: WalkContext): boolean => fixedKey(key) || ctx.valueOf(key).every((v) => v.kind === "Str") || numeric(key, ctx);

  /**
   * Whether `a` and `b` name the same object at every point of a for-in loop over `a` (FIX-041):
   * "param" or "variable" for a variable written at most once (never a global, which the global
   * object can re-point, nor `arguments`, declared or not), "frame" for `this` (the same only in
   * one function), the link of a member of the wrapper's A4S (`A4S.params`: the same unless the
   * script writes that member or lets A4S itself escape; `finish` checks), and `false` otherwise.
   */
  const sameObject = (a: AnyNode, b: AnyNode, ctx: WalkContext): "param" | "variable" | "frame" | string[] | false => {
    const x = unwrap(a);
    const y = unwrap(b);
    if (x.type === "ThisExpression" && y.type === "ThisExpression") return "frame";
    if (x.type === "Identifier" && y.type === "Identifier" && x.name === y.name && x.name !== "arguments") {
      const binding = ctx.binding(x);
      if (!binding && !ctx.binding(y)) return x.name === "A4S" ? [] : false;
      if (!binding || binding !== ctx.binding(y) || binding.kind === "implicit" || binding.definitions.length > 1) return false;
      return binding.kind === "param" ? "param" : "variable";
    }
    if (x.type !== "MemberExpression" || y.type !== "MemberExpression") return false;
    const name = staticPropertyName(x);
    const [rx, ry] = [unwrap(x.object), unwrap(y.object)];
    const wrapper = (r: AnyNode): boolean => r.type === "Identifier" && r.name === "A4S" && !ctx.binding(r);
    return name !== undefined && name === staticPropertyName(y) && wrapper(rx) && wrapper(ry) ? [name] : false;
  };

  /** The walk is in `loop`'s body, in the loop's own function: `this` is the loop's. */
  const inLoopFrame = (loop: AnyNode & { body: AnyNode }, ctx: WalkContext): boolean => {
    const at = ctx.ancestors.indexOf(loop);
    if (at < 0 || ctx.ancestors[at + 1] !== loop.body) return false;
    return !ctx.ancestors
      .slice(at + 1)
      .some((a) => (isFunction(a) && a.type !== "ArrowFunctionExpression") || a.type === "PropertyDefinition" || a.type === "StaticBlock");
  };

  /**
   * The key of a for-in loop over the object `receiver` names (FIX-041): such a loop enumerates
   * keys, and none of {@link SCOPE_MEMBERS} is enumerable unless the script makes it so, so the
   * read names none of them (`finish` checks what the script does). Every write of the key is
   * such a loop's head; the links of an A4S member, and whether the object is a parameter (a
   * write of `arguments[i]` may re-point it), or undefined when the key is not one.
   */
  const forInKey = (key: AnyNode, receiver: AnyNode, ctx: WalkContext): PendingRead["forIn"] => {
    const binding = key.type === "Identifier" ? ctx.binding(key) : undefined;
    if (!binding || binding.kind === "implicit" || binding.definitions.length === 0) return undefined;
    const links = new Set<string>();
    let param = false;
    for (const d of binding.definitions) {
      const loop = d.node;
      if (d.kind !== "iterate" || loop.type !== "ForInStatement") return undefined;
      const head = loop.left.type === "VariableDeclaration" ? loop.left.declarations.length === 1 && loop.left.declarations[0]!.id : loop.left;
      if (head !== d.target) return undefined;
      const same = sameObject(loop.right, receiver, ctx);
      if (same === false) return undefined;
      if (same === "frame" && (binding.definitions.length !== 1 || !inLoopFrame(loop, ctx))) return undefined;
      if (same === "param") param = true;
      if (Array.isArray(same)) for (const link of same) links.add(link);
    }
    return { links: [...links], param };
  };

  /**
   * META-WRAPPER-INTERNAL for a member read by a computed name (FIX-041) that does not fold to
   * strings, from a value that may be a function, `arguments` or `this` (an absent `receiver` is
   * a parameter's pattern): the name may be one of {@link SCOPE_MEMBERS}. A number and the for-in
   * key of the same object read none, and a typed value none unless the script may have forged its
   * type (`finish` decides both). Inside `with`, any name may be the object's member, so only a
   * fixed key holds there.
   */
  const computedRead = (key: AnyNode, receiver: AnyNode | undefined, ctx: WalkContext): void => {
    const at = positionOf(key);
    const finding = (forged: boolean): PolicyFinding => computedMemberFinding(at, ctx.source?.snippet(at.line, at.column) ?? "", forged ? "forged" : "untyped");
    if (withsAround.length > 0) {
      if (!fixedKey(key)) reportInternal(ctx, finding(false));
      return;
    }
    if (resolvedKey(key, ctx)) return;
    const typedBy = typeBasis(receiver, ctx);
    const forIn = receiver ? forInKey(key, receiver, ctx) : undefined;
    if (typedBy === undefined && !forIn) reportInternal(ctx, finding(false));
    else pendingReads.push({ finding, typedBy, ...(forIn ? { forIn } : {}) });
  };

  /**
   * FIX-041: what lets a for-in loop's object or keys, or a type, change. A4S used other than as
   * one of its own members (passed, aliased, a computed member, `A4S.__defineGetter__`,
   * `A4S.valueOf()`) may re-point `A4S.params`; the script's own top-level `arguments` (whose
   * first element is the wrapper's non-strict `A4S` parameter) may re-point A4S itself, and with it
   * `A4S.params` and what `A4S.table` returns; `arguments`, declared or not, used other than as
   * `arguments[…]` or `arguments.name` (passed, aliased, or the `this` of `arguments[i]()`) may put
   * an `arguments` object behind a loop; Proxy and Reflect may enumerate any key.
   */
  const wrapperReach = (node: Identifier, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if (node.name === "A4S") {
      const member = parent?.type === "MemberExpression" && parent.object === node ? parent : undefined;
      const name = member && (!member.computed || fixedKey(member.property)) ? staticPropertyName(member) : undefined;
      if (name === undefined || !A4S_MEMBERS.has(name)) a4sEscapes = true;
      if (name === undefined || name === "table") a4sTable = true;
    } else if (node.name === "arguments") {
      if (!ctx.ancestors.some((a) => isFunction(a) && a.type !== "ArrowFunctionExpression")) a4sEscapes = wrapperArguments = true;
      const member = parent?.type === "MemberExpression" && parent.object === node ? parent : undefined;
      const outer = ctx.ancestors[ctx.ancestors.length - 2];
      const called = (outer?.type === "CallExpression" && outer.callee === member) || (outer?.type === "TaggedTemplateExpression" && outer.tag === member);
      if (!member || called) argumentsEscape = true;
    } else if (node.name === "Proxy" || node.name === "Reflect") {
      sawReflection = true;
    }
  };

  /** A member the node only stores into or deletes (FIX-041): `o[k] = v`, a pattern's or a for-in head's target, `delete o[k]`. */
  const storedOnly = (node: AnyNode, ctx: WalkContext): boolean => {
    const parent = ctx.parent;
    switch (parent?.type) {
      case "AssignmentExpression":
        return parent.left === node && parent.operator === "=";
      case "AssignmentPattern":
      case "ForInStatement":
      case "ForOfStatement":
        return parent.left === node;
      case "ArrayPattern":
      case "RestElement":
        return true;
      case "Property":
        return parent.value === node && ctx.ancestors[ctx.ancestors.length - 2]?.type === "ObjectPattern";
      case "UnaryExpression":
        return parent.operator === "delete";
      default:
        return false;
    }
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
    if (!isVariableName(ctx.parent, ctx.key)) return;
    if (!options.raw && SCOPE_MEMBERS.has(node.name)) withScopeMember(node, ctx);
    // A declared `arguments` keeps the arguments object (FIX-041, review round 1).
    if (!options.raw && (node.name === "arguments" || !ctx.binding(node))) wrapperReach(node, ctx);
    if (ctx.binding(node)) return;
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
    const typo = closestDeclared(name, ctx.scopes.bindings, /^[A-Z]/.test(name));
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

  /**
   * The declared name `name` is most likely a typo of. A capitalised name read where a name of the
   * same letters with a lower-case first letter is declared is a class named like its variable
   * (`var helper = new Helper()`), not a typo of it (FIX-007), unless the script also declares a
   * capitalised name of those letters, which it then misspells; a name assigned or counted
   * (`Count++`) is not given that reading.
   */
  const closestDeclared = (name: string, bindings: readonly Binding[], classLike = false): string | undefined => {
    if (name.length > MAX_TYPO_NAME) return undefined;
    const max = name.length <= 4 ? 1 : 2;
    const folded = name.toLowerCase();
    let best: { name: string; distance: number } | undefined;
    let variableTwin = false;
    let classTwin = false;
    for (const binding of bindings) {
      if (binding.kind === "implicit" || binding.name === name) continue;
      if (classLike && binding.name.length === name.length && binding.name.toLowerCase() === folded) {
        if (/^[a-z]/.test(binding.name)) variableTwin = true;
        else classTwin = true;
      }
      const distance = editDistance(name, binding.name, max);
      if (distance <= max && (!best || distance < best.distance)) best = { name: binding.name, distance };
    }
    return variableTwin && !classTwin ? undefined : best?.name;
  };

  const visitCall = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return;
    const method = staticPropertyName(callee);
    if (method === undefined) return;
    if (!options.raw) definePrintPath(node, callee, method, ctx);
    // FIX-041: copying members into a value whose type does not vouch (a global, gs, A4S, `new Object(A4S)`) may replace what a type rests on.
    if (!options.raw && MEMBER_COPIERS.has(method)) {
      const target = node.arguments[0];
      if (!target || target.type === "SpreadElement" || typeBasis(target, ctx) === undefined) copiesInto = true;
    }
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
    const values = likely(ctx.valueOf(e));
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
      // FIX-041: a member the script writes on a value whose type does not vouch (A4S, gs, a global,
      // a prototype, `new Object(A4S)`) may re-point `A4S.params` while a for-in loop reads it, or
      // replace a name a type rests on; on a record, a field, a literal or a string (`out.table = …`)
      // it replaces neither. One named like a scope member, or a define call, may make that name
      // enumerable; a write by a name the analyzer cannot resolve, on a value whose type does not
      // vouch (`this[k] = v`), may be any of them.
      const names = keyNames(node.property, node.computed, ctx);
      if (isWritten(node, ctx) || (parent?.type === "UnaryExpression" && parent.operator === "delete")) {
        const untyped = typeBasis(node.object, ctx) === undefined;
        if (untyped) for (const name of names) writtenMembers.add(name);
        if (names.some((name) => SCOPE_MEMBERS.has(name))) enumerable = true;
        if (names.includes("__proto__")) definer = true;
        if (node.computed && !resolvedKey(node.property, ctx) && untyped) opaqueWrite = true;
        const object = unwrap(node.object);
        if (object.type === "Identifier" && object.name === "arguments") argumentsWritten = true;
      } else if (names.includes("arguments")) argumentsEscape = true;
      if (names.some((name) => MEMBER_DEFINERS.has(name))) definer = true;
      if (names.some((name) => MEMBER_COPIERS.has(name)) && !(parent?.type === "CallExpression" && parent.callee === node)) copiesInto = true;
      if (node.computed && !storedOnly(node, ctx)) computedRead(node.property, node.object, ctx);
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
      // FIX-041: a read waits here when its receiver is typed or a for-in loop vouches for its key.
      // A typed value vouches only while the script cannot have forged its type: it defines no
      // member or prototype and reads no descriptor, copies nothing into a value the analyzer
      // cannot type, writes on such a value no member by a name it cannot resolve (which may be
      // the global object, gs or A4S) and none named like what the type rests on (a constructor's
      // `prototype` too) or like a global the script assigns, has no binding named `arguments`
      // (which may hold an arguments object whatever its definitions say), and has no `with`, Proxy
      // or Reflect; a record (which may come from `A4S.table`) also while the script does not both
      // reach `A4S.table` and use its own top-level `arguments`, which can re-point the wrapper's
      // `A4S` parameter. A for-in key reads only the loop's object while nothing changes it: a
      // `with` may stand for the loop's object or its key, a Proxy (or Reflect, which can build
      // one's traps) may enumerate any key, and a define call may make a scope member enumerable.
      // `A4S.params`, a plain object, stays the wrapper's while the script writes no member of that
      // name and A4S reaches nothing but its own members (not through the script's own top-level
      // `arguments` either). Any other object may hold a scope member unless no `arguments` object
      // reaches it, no scope member becomes enumerable, and, for a parameter, no write of
      // `arguments[i]` re-points it.
      const assigned = ctx.scopes.bindings.some((b) => (b.kind === "implicit" && writtenMembers.has(b.name)) || b.name === "arguments");
      const forged = definer || copiesInto || opaqueWrite || sawWith || sawReflection || assigned;
      const voided = (name: string): boolean => writtenMembers.has(name) || (name === "table" && wrapperArguments && a4sTable);
      const loopHolds = ({ links, param }: NonNullable<PendingRead["forIn"]>): boolean =>
        !sawWith &&
        !sawReflection &&
        !definer &&
        (links.length > 0 ? !a4sEscapes && !links.some((link) => writtenMembers.has(link)) : !argumentsEscape && !enumerable && !(param && argumentsWritten));
      for (const read of pendingReads) {
        const typed = read.typedBy !== undefined && !forged && !read.typedBy.some(voided);
        if (!typed && !(read.forIn && loopHolds(read.forIn))) reportInternal(ctx, read.finding(read.typedBy !== undefined));
      }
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
    for (const finding of unloaded.findings(ctx)) report(ctx, finding);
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
    // A member read by reflection is that member (FIX-112).
    reflected: true,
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
        // `var { [n]: v } = f` reads f[n] (FIX-041); `var { arguments: a } = f` reads f.arguments,
        // and a define or copy function taken out of Object may change what a type rests on.
        for (const p of node.properties) {
          if (p.type !== "Property") continue;
          if (p.computed) computedRead(p.key, source, ctx);
          const names = keyNames(p.key, p.computed, ctx);
          if (names.includes("arguments")) argumentsEscape = true;
          if (names.some((name) => MEMBER_DEFINERS.has(name))) definer = true;
          if (names.some((name) => MEMBER_COPIERS.has(name))) copiesInto = true;
        }
      },
      ObjectExpression(node) {
        // `{ __proto__: x }` sets the literal's prototype (FIX-041): its type no longer vouches.
        for (const p of node.properties) {
          if (p.type !== "Property" || p.computed) continue;
          const key = p.key.type === "Identifier" ? p.key.name : p.key.type === "Literal" ? p.key.value : undefined;
          if (key === "__proto__") definer = true;
        }
      },
      WithStatement(node) {
        sawWith = true;
        withsAround.push(node);
      },
      Program(node) {
        lastStatement = node.body[node.body.length - 1];
      },
    },
    leave: {
      WithStatement() {
        withsAround.pop();
      },
    },
    finish,
  };
  return composeRules("correctness", [tracker.rule, own, unloaded.rule]);
}

// ---------------------------------------------------------------------------------------
// CORR-UPDATE-UNLOADED (B-037; OD-54 I4-U5, OD-34 Q6)
//
// update(), updateWithReferences() or deleteRecord() on a GlideRecord or GlideRecordSecure that
// nothing loaded on the path to the call: an update then inserts a new record (I4-SCR-04's p17),
// and deleteRecord() has no record to delete. A4S.mustUpdate(gr) is judged as gr.update(): it
// throws at run time, and the agent learns it before anything is sent. A variable is judged when
// it may hold such a record; its other values (null, a string, …) throw on update(). "Loaded on
// the path" is read from source order and structure, within the write's own function, not from a
// control-flow graph:
// - a guard around the write (if, ?:, &&, ||, the body or update clause of a while or for loop)
//   whose test holds only once a get(), next() or isValidRecord() returned true or an insert() or
//   update() ran; `!`, `&&`, `||`, a comparison with true or false, a result stored in a variable
//   and a flag (a declared variable set only where such a load holds) are followed;
// - an exit before the write in its block or an enclosing one: `if (!gr.get(id)) return;`
//   (return, throw, break or continue), or the same with an else;
// - an insert() or an earlier update() that always runs before the write in such a block;
// and no call that may unload the record between that load and the write: another get() or
// next(), query(), initialize(), newRecord(), deleteRecord(), a method called by a name the
// analyzer cannot read (a tagged template calls its tag), one called through `(0, gr)`, `gr || x`
// or `(x = gr)`, a new value of the variable, one in the write's own arguments, one of these in a
// loop around the write that the load is outside of (in a for loop's body, for a write in its
// update clause), or one in another function (except the function that declares the variable and
// encloses the write's). An unload in the other branch of an if or ?: than the write, or in an
// if's branch that always leaves before it (return, throw, or a break or continue out of a
// statement around the write, with no try between), cannot come between them on one run of the
// code around both. A variable written once with another record variable, or with an assignment
// to one (`var g = gr`, `var gr = g2 = new GlideRecord(t)`), is that record; another variable
// that may hold it (`var g = gr || null`, `x = gr` in an expression, one written more than once)
// counts with its calls, though its loads prove nothing; code the record is handed to is not
// followed. The finding is certain when no load call and no hand-over of the record (as an
// argument, a tagged template's value too, a property or array value, a returned, thrown or
// assigned value) can come before the write, and every value the variable can hold there is a
// record made in place (new GlideRecord(…), A4S.table(…), a ?: of them) or no record at all;
// otherwise it is uncertain, and --force lowers it.

/** The record methods CORR-UPDATE-UNLOADED judges; A4S.mustUpdate(gr) runs gr.update(). */
const UNLOADED_WRITES: ReadonlySet<string> = new Set(["update", "updateWithReferences", "deleteRecord"]);
/** Calls whose true result means the record is loaded. */
const TESTED_LOADS: ReadonlySet<string> = new Set(["get", "_get", "next", "_next", "isValidRecord"]);
/** Calls after which the record is loaded: an insert, and an update (it inserts a record nothing loaded). */
const RUN_LOADS: ReadonlySet<string> = new Set(["insert", "insertWithReferences", "update", "updateWithReferences"]);
/** Calls after which an earlier load may no longer hold: another row or none, or a new record. */
const UNLOADS: ReadonlySet<string> = new Set(["get", "_get", "next", "_next", "query", "_query", "initialize", "newRecord", "deleteRecord"]);
/** Assignments whose right side runs only sometimes. */
const LOGICAL_ASSIGNMENTS: ReadonlySet<string> = new Set(["||=", "&&=", "??="]);
/** How far a guard's test is followed (`!`, `&&`, `||`, a comparison, a stored result, a flag); deeper proves no load (fail closed). */
export const MAX_GUARD_DEPTH = 32;
/**
 * The variables one record may have, itself and its plain aliases; past it no load is proven and no
 * write is certain (fail closed). A variable past it whose value the values do not know is still a
 * record, and A4S past it still makes one with table().
 */
export const MAX_RECORD_ALIASES = 64;
/** The earlier statements searched for one write's load; past it no load is proven (fail closed). */
export const MAX_PATH_STATEMENTS = 1000;
/** The steps (tests read, statements searched) spent reading the variables of one write's guards; past it they prove no load (fail closed). */
export const MAX_GUARD_WORK = 10_000;
/** The resets skipped for one write as unable to run between a load and it (`apart`); past it the next one counts (fail closed). */
export const MAX_SKIPPED_RESETS = 64;

/** What a call does to a record. */
interface RecordCall {
  /** The method that runs on the record: A4S.mustInsert(gr) runs insert(), A4S.mustUpdate(gr) update(). */
  method: string;
  record: AnyNode;
  /** The method's name in the source, where a finding points. */
  at: AnyNode;
  /** `A4S.mustInsert` or `A4S.mustUpdate`, when the wrapper's helper makes the call. */
  helper?: string;
}

/** A write the walk saw. */
interface UnloadedWrite {
  /** The call, or the template whose tag is the method (`gr.update`x``). */
  call: CallNode;
  /** `update`, `updateWithReferences`, `deleteRecord` or `A4S.mustUpdate`. */
  method: string;
  record: AnyNode;
  /** The record's variable; undefined for a record the call makes in place. */
  binding: Binding | undefined;
  at: AnyNode;
  /** The call and the names of the methods it may run, wherever they are taken: no unload before the write. */
  own: ReadonlySet<AnyNode>;
  /** The call's enclosing nodes, outermost first. */
  ancestors: readonly AnyNode[];
  /** The function the call is in; the program for the script body. */
  fn: AnyNode;
}

/** A use of a record variable other than as the object of its own member. */
interface RecordRef {
  binding: Binding;
  node: AnyNode;
  /** Where it acts, for its position: the call or member it is the record of, else the reference. */
  site: AnyNode;
  fn: AnyNode;
  /**
   * `alias`: only stored in the variables `holders`. `handed`: given to other code, as an argument
   * (a tagged template's value too), a property or array value, or a returned, thrown or assigned
   * value. `call`: the record a wrapper helper or `.call` runs `method` on. `member`: the object of
   * a member called through `(0, gr)`, `gr || x`, `c ? gr : x` or `(x = gr)`, or inside
   * `with (gr)`, or a value past MAX_GUARD_DEPTH; `method` undefined when unknown.
   */
  use: "alias" | "handed" | "call" | "member";
  method?: string;
  /** The methods one call may run on the record, when it may run several (FIX-106). */
  methods?: ReadonlyArray<string | undefined>;
  /** Where the method of a `member` is named; the write's own `at` for the write itself. */
  at?: AnyNode;
  /** The variables the record is stored in on the way: `var g2 = gr || null`, `(x = gr).initialize()`. */
  holders: Binding[];
}

/** A place that may load or unload a record. */
interface Point {
  start: number;
  node: AnyNode;
  fn: AnyNode;
  /** The method's name where the record's member is read, the call that runs a method on the record another way, else the reference. */
  self: AnyNode;
  /** The function that declares the variable it acts on; the program for the script body's. */
  owner: AnyNode;
}

/** A record variable with its plain aliases. */
interface RecordGroup {
  root: Binding;
  members: Set<Binding>;
  /** Past MAX_RECORD_ALIASES, or a cycle: no load is proven and no write is certain. */
  overflow: boolean;
  /** What may unload the record (UNLOADS calls, unknown methods, the root's writes), by function, each by position. */
  resets: Map<AnyNode, Point[]>;
  /** What may load it (loads of any kind, unknown methods, hand-overs to other code), by position. */
  loads: Point[];
}

/** What an expression's value is, for a record: `fresh` when it may be a record made in place, `unloaded` when every value is one or no record at all. */
interface Made {
  fresh: boolean;
  unloaded: boolean;
}

const methodName = memberNameOf;

/** The objects that hold a record's methods: `GlideRecord.prototype.update.call(gr)`. */
const RECORD_PROTOTYPES: ReadonlySet<string> = new Set(["GlideRecord.prototype", "GlideRecordSecure.prototype"]);

/** A value that may be a GlideRecord or GlideRecordSecure; a GlideAggregate's or GlideQuery's write is other rules'. */
const mayBeRecord = (values: ValueSet): boolean => values.some((v) => v.kind === "GR" && v.class !== "GlideAggregate");

/** The expression whose value `expr` is: `(0, gr)` and `(gr)` are `gr`. */
function valueNode(expr: AnyNode): AnyNode {
  let e = unwrap(expr);
  for (let i = 0; i < MAX_GUARD_DEPTH && e.type === "SequenceExpression"; i++) e = unwrap(e.expressions[e.expressions.length - 1]!);
  return e;
}

/**
 * What `globalThrough` gives when it stops at a bound while the chain goes on (more than
 * MAX_RECORD_ALIASES variables, or more than MAX_GUARD_DEPTH sequences): any global may lie past
 * it, so its callers read it as A4S where that fails closed.
 */
const PAST_BOUND = "(past the bound)";

/** The global `expr` names, through a chain of variables each written once with the next (`var api = A4S`); PAST_BOUND past the bounds. */
function globalThrough(expr: AnyNode, scopes: ScopeAnalysis): string | undefined {
  let e = valueNode(expr);
  for (let i = 0; i < MAX_RECORD_ALIASES; i++) {
    if (e.type === "SequenceExpression") return PAST_BOUND;
    const name = globalName(e, scopes) ?? aliasedGlobalName(e, scopes);
    if (name !== undefined || e.type !== "Identifier") return name;
    const d = scopes.resolve(e)?.definitions;
    if (d?.length !== 1 || (d[0]!.kind !== "init" && d[0]!.kind !== "assign") || !d[0]!.value) return undefined;
    e = valueNode(d[0]!.value);
  }
  return PAST_BOUND;
}

/**
 * The record call of `call`: `rec.m(…)`, `` rec.m`…` `` (a tag is called), `rec.m.call(r, …)` and `.apply(r, …)` on a record (they run
 * on `r`), and the wrapper's `A4S.mustInsert(r)` and `A4S.mustUpdate(r)`, through aliases of A4S
 * too; a `mustUpdate(r)` on a value the analyzer cannot type counts as A4S's, as for the write
 * rules (fail closed). Receivers and records are read through `(0, gr)`. Undefined for any other call.
 */
function recordCall(call: CallNode, scopes: ScopeAnalysis, values: Values): RecordCall | undefined {
  const callee = calledMember(call);
  if (!callee) return undefined;
  const name = methodName(callee, values);
  if (name === undefined) return undefined;
  // A tag's first argument is the list of the template's strings, never a record.
  const first = call.type === "CallExpression" ? call.arguments[0] : undefined;
  const arg = first && first.type !== "SpreadElement" ? valueNode(first) : undefined;
  const untyped = name === "mustUpdate" && values.valueOf(callee.object).some(isUntyped);
  const through = globalThrough(callee.object, scopes);
  // Past the bounds a mustUpdate is still judged (a write); a mustInsert is not taken for a load.
  if (untyped || through === "A4S" || (through === PAST_BOUND && name === "mustUpdate")) {
    const method = name === "mustInsert" ? "insert" : name === "mustUpdate" ? "update" : undefined;
    return method && arg ? { method, record: arg, at: callee.property, helper: `A4S.${name}` } : undefined;
  }
  let inner = valueNode(callee.object);
  if (name === "call" || name === "apply") {
    // The method taken into a variable first: `var f = gr.update; f.call(gr)`.
    const taken = inner.type === "Identifier" ? scopes.resolve(inner)?.definitions : undefined;
    if (taken?.length === 1 && (taken[0]!.kind === "init" || taken[0]!.kind === "assign") && taken[0]!.value) inner = valueNode(taken[0]!.value);
    if (inner.type !== "MemberExpression" || !arg || !mayBeRecord(values.valueOf(inner.object))) return undefined;
    const method = methodName(inner, values);
    return method === undefined ? undefined : { method, record: arg, at: inner.property };
  }
  return { method: name, record: inner, at: callee.property };
}

/** The record methods a call runs without calling them by their name: a bound one, one kept in variables, or through `Reflect.apply` (FIX-106). */
function recordRuns(call: CallNode, scopes: ScopeAnalysis, values: Values): RecordCall[] {
  const runs: RecordCall[] = [];
  for (const run of methodRuns(call, { scopes, values })) {
    const method = methodName(run.member, values);
    if (!run.detached || method === undefined || !run.on) continue;
    const owner = globalThrough(run.member.object, scopes);
    const own = mayBeRecord(values.valueOf(run.member.object)) || (owner !== undefined && RECORD_PROTOTYPES.has(stripGlobal(owner)));
    if (own) runs.push({ method, record: valueNode(run.on), at: run.at });
  }
  return runs;
}

/** True for `x = v`, `x ||= v`, `x &&= v` and `x ??= v` on a variable: the expression's value is x's. */
const storesIn = (node: AnyNode): node is AssignmentExpression & { left: Identifier } =>
  node.type === "AssignmentExpression" && node.left.type === "Identifier" && (node.operator === "=" || LOGICAL_ASSIGNMENTS.has(node.operator));

/**
 * The variable `binding` is written with, when it is written once, with another variable
 * (`var g = gr`) or with an assignment to one (`var gr = g2 = new GlideRecord(…)`: both hold it).
 */
function plainAlias(binding: Binding, scopes: ScopeAnalysis): Binding | undefined {
  const d = binding.definitions.length === 1 ? binding.definitions[0]! : undefined;
  const value = d && (d.kind === "init" || d.kind === "assign") && d.value ? valueNode(d.value) : undefined;
  if (value && storesIn(value)) return scopes.resolve(value.left);
  return value?.type === "Identifier" ? scopes.resolve(value) : undefined;
}

/**
 * Calls `hold` with each variable that `expr`'s value is also stored in on the way
 * (`gr = g2 = new GlideRecord(…)`, through ?:, ||, && and sequences); false past MAX_GUARD_DEPTH.
 */
function storedAlong(expr: AnyNode, scopes: ScopeAnalysis, hold: (binding: Binding) => void, depth = 0): boolean {
  if (depth > MAX_GUARD_DEPTH) return false;
  const e = unwrap(expr);
  switch (e.type) {
    case "AssignmentExpression": {
      const held = storesIn(e) ? scopes.resolve(e.left) : undefined;
      if (held) hold(held);
      return storedAlong(e.right, scopes, hold, depth + 1);
    }
    case "ConditionalExpression":
      return storedAlong(e.consequent, scopes, hold, depth + 1) && storedAlong(e.alternate, scopes, hold, depth + 1);
    case "LogicalExpression":
      return storedAlong(e.left, scopes, hold, depth + 1) && storedAlong(e.right, scopes, hold, depth + 1);
    case "SequenceExpression":
      return storedAlong(e.expressions[e.expressions.length - 1]!, scopes, hold, depth + 1);
    default:
      return true;
  }
}

/** A record made in place, which nothing loaded yet: new GlideRecord(…), new GlideRecordSecure(…), A4S.table(…), the helper in any form too (FIX-142). */
function freshRecord(expr: AnyNode, scopes: ScopeAnalysis, values: Values): boolean {
  const e = valueNode(expr);
  if (e.type === "NewExpression") return mayBeRecord(values.valueOf(e));
  if (((values.helperRun(e)?.helpers ?? 0) & TABLE_HELPER) !== 0) return true;
  const callee = e.type === "CallExpression" || e.type === "TaggedTemplateExpression" ? calledMember(e) : undefined;
  if (!callee) return false;
  const through = globalThrough(callee.object, scopes);
  return (through === "A4S" || through === PAST_BOUND) && methodName(callee, values) === "table";
}

/**
 * Whether `expr` may be a record made in place, and whether every value it may have is one or is
 * no record at all (null, undefined, a literal, an object or array, an operator's result), for
 * `c ? new GlideRecord(t) : null` and the like.
 */
function made(expr: AnyNode, scopes: ScopeAnalysis, values: Values, depth = 0): Made {
  const none: Made = { fresh: false, unloaded: false };
  if (depth > MAX_GUARD_DEPTH) return none;
  const e = valueNode(expr);
  if (freshRecord(e, scopes, values)) return { fresh: true, unloaded: true };
  const both = (a: AnyNode, b: AnyNode): Made => {
    const x = made(a, scopes, values, depth + 1);
    const y = made(b, scopes, values, depth + 1);
    return { fresh: x.fresh || y.fresh, unloaded: x.unloaded && y.unloaded };
  };
  switch (e.type) {
    case "ConditionalExpression":
      return both(e.consequent, e.alternate);
    case "LogicalExpression":
      return both(e.left, e.right);
    case "AssignmentExpression": {
      if (e.operator !== "=") return LOGICAL_ASSIGNMENTS.has(e.operator) ? none : { fresh: false, unloaded: true };
      const right = made(e.right, scopes, values, depth + 1);
      // A record also stored in an object or array may be loaded through it; a variable is followed (storedAlong).
      return e.left.type === "Identifier" ? right : { fresh: right.fresh, unloaded: right.unloaded && !right.fresh };
    }
    case "Literal":
    case "TemplateLiteral":
    case "ObjectExpression":
    case "ArrayExpression":
    case "UnaryExpression":
    case "BinaryExpression":
    case "UpdateExpression":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
    case "ClassExpression":
      return { fresh: false, unloaded: true };
    case "Identifier":
      return e.name === "undefined" && !scopes.resolve(e) ? { fresh: false, unloaded: true } : none;
    default:
      return none;
  }
}

/** A value that is always false: false, 0, '', null, undefined, void …. */
function falsy(expr: AnyNode, scopes: ScopeAnalysis): boolean {
  const e = unwrap(expr);
  if (e.type === "Literal") return !e.value && e.regex === undefined && e.bigint === undefined;
  if (e.type === "UnaryExpression") return e.operator === "void";
  return e.type === "Identifier" && e.name === "undefined" && !scopes.resolve(e);
}

/** True when `inner` lies within `outer`. */
const inside = (outer: AnyNode | null | undefined, inner: AnyNode): boolean =>
  outer !== null && outer !== undefined && outer.start <= inner.start && inner.end <= outer.end;

/** True when `node` is in the part of `loop` that runs again on every iteration (not a for loop's init, nor a for-in's object). */
function repeats(loop: AnyNode, node: AnyNode): boolean {
  switch (loop.type) {
    case "ForStatement":
      return inside(loop.test, node) || inside(loop.update, node) || inside(loop.body, node);
    case "ForInStatement":
    case "ForOfStatement":
      return inside(loop.body, node);
    default:
      return inside(loop, node);
  }
}

/** True when the statement always leaves its block: return, throw, break or continue, at its top level. */
function exits(node: AnyNode, depth = 0): boolean {
  if (depth > MAX_GUARD_DEPTH) return false;
  switch (node.type) {
    case "ReturnStatement":
    case "ThrowStatement":
    case "BreakStatement":
    case "ContinueStatement":
      return true;
    case "BlockStatement":
      return node.body.some((statement) => exits(statement, depth + 1));
    case "IfStatement":
      return node.alternate !== null && node.alternate !== undefined && exits(node.consequent, depth + 1) && exits(node.alternate, depth + 1);
    default:
      return false;
  }
}

const byStart = (a: Point, b: Point): number => a.start - b.start;

/** The index of the first point at or after `position` in points sorted by start. */
function firstFrom(points: readonly Point[], position: number): number {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (points[mid]!.start < position) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** True when a point of `points` (sorted by start) starts within `part`. */
const anyWithin = (points: readonly Point[], part: AnyNode): boolean => (points[firstFrom(points, part.start)]?.start ?? Infinity) < part.end;

/** CORR-UPDATE-UNLOADED as a part of the correctness walk: what it collects, and its findings after the walk. */
function unloadedWriteRule(tracker: RecordTracker): { rule: WalkRule; findings(ctx: FinishContext): Reported[] } {
  const writes: UnloadedWrite[] = [];
  const refs: RecordRef[] = [];
  const functions: AnyNode[] = [];
  const tagged = new Set<AnyNode>();
  const noteFunction = (node: AnyNode): void => {
    functions.push(node);
  };
  const recordVariables = new Map<Binding, boolean>();
  /**
   * A value that may be a GlideRecord or GlideRecordSecure: typed so, or a variable whose record
   * (through its plain aliases) may be one made in place, A4S.table(…) through an alias of A4S too.
   * A chain of aliases longer than the walk (MAX_RECORD_ALIASES) whose value the values do not know
   * may still lead to one: a record, so its overflow makes the
   * finding uncertain (fail closed).
   */
  const isRecord = (expr: AnyNode, ctx: WalkContext): boolean => {
    if (expr.type !== "Identifier") return mayBeRecord(ctx.valueOf(expr)) || made(expr, ctx.scopes, ctx.values).fresh;
    const binding = ctx.binding(expr);
    if (!binding) return false;
    let known = recordVariables.get(binding);
    if (known === undefined) {
      let root = binding;
      let source = plainAlias(root, ctx.scopes);
      for (let i = 0; source && source !== root && i < MAX_RECORD_ALIASES; i++) {
        root = source;
        source = plainAlias(root, ctx.scopes);
      }
      const value = ctx.values.bindingValue(binding);
      const beyond = source !== undefined && source !== root && value.some((v) => v.kind === "Unknown");
      known = beyond || mayBeRecord(value) || root.definitions.some((d) => d.value !== undefined && made(d.value, ctx.scopes, ctx.values).fresh);
      recordVariables.set(binding, known);
    }
    return known;
  };

  /** True when `p` passes the value of its child `child` on: (a, gr), c ? gr : x, gr || x, x = gr. */
  const passes = (p: AnyNode, child: AnyNode): boolean =>
    p.type === "LogicalExpression" ||
    p.type === "ParenthesizedExpression" ||
    p.type === "ChainExpression" ||
    (p.type === "ConditionalExpression" && p.test !== child) ||
    (p.type === "SequenceExpression" && p.expressions[p.expressions.length - 1] === child) ||
    (storesIn(p) && p.right === child);

  /** What a reference to a record variable does with the record; undefined when it only reads or tests it. */
  const classify = (node: AnyNode, binding: Binding, ctx: WalkContext): RecordRef | undefined => {
    const ancestors = ctx.ancestors;
    const holders: Binding[] = [];
    const ref = { binding, node, site: node, fn: ctx.fn.node, holders };
    let child: AnyNode = node;
    let i = ancestors.length - 1;
    // Up through what passes the value on, noting the variables it is stored in: x = gr, var y = (x = gr).
    for (let steps = 0; i >= 0 && passes(ancestors[i]!, child); i--, steps++) {
      // Past the bound the value may still reach anything: as a call of a method the analyzer cannot read.
      if (steps === MAX_GUARD_DEPTH) return { ...ref, use: "member", at: node };
      const p = ancestors[i]!;
      const held = storesIn(p) ? ctx.binding(p.left) : undefined;
      if (held) holders.push(held);
      child = p;
    }
    const parent = ancestors[i];
    // Only stored in variables (`g = gr;`, `if ((g = gr))`), or only read or tested.
    const stored: RecordRef | undefined = holders.length > 0 ? { ...ref, use: "alias" } : undefined;
    switch (parent?.type) {
      case undefined:
        return stored;
      case "MemberExpression": {
        // A member called through (0, gr), gr || x or (x = gr) (a tagged template calls its tag); reading or writing a field does not load.
        const outer = ancestors[i - 1];
        const called = (outer?.type === "CallExpression" && outer.callee === parent) || (outer?.type === "TaggedTemplateExpression" && outer.tag === parent);
        if (parent.object !== child || !called) return stored;
        return { ...ref, site: parent, use: "member", method: methodName(parent, ctx.values), at: parent.property };
      }
      case "CallExpression":
      case "NewExpression": {
        if (parent.callee === child) return stored;
        const call = parent.type === "CallExpression" ? recordCall(parent, ctx.scopes, ctx.values) : undefined;
        if (call?.record === node) return { ...ref, site: parent, use: "call", method: call.method, at: parent };
        // `Reflect.apply(gr.update, gr, [])`, or a method kept in a variable that may hold more than one.
        const runs = parent.type === "CallExpression" ? recordRuns(parent, ctx.scopes, ctx.values).filter((run) => run.record === node) : [];
        if (parent.type !== "CallExpression" || runs.length === 0) return { ...ref, use: "handed" };
        const methods: Array<string | undefined> = runs.map((run) => run.method);
        if (runsOthers(parent, ctx)) methods.push(undefined);
        return { ...ref, site: parent, use: "call", methods, at: parent };
      }
      // `var g = gr`: an alias when g is written once (plainAlias), else another variable that may hold the record.
      case "VariableDeclarator": {
        const held = parent.id.type === "Identifier" ? ctx.binding(parent.id) : undefined;
        return held ? { ...ref, holders: [...holders, held], use: "alias" } : { ...ref, use: "handed" };
      }
      // `obj.r = gr` stores it where the analyzer does not follow it; `s += gr` makes a string of it.
      case "AssignmentExpression":
        return parent.operator === "=" || LOGICAL_ASSIGNMENTS.has(parent.operator) ? { ...ref, use: "handed" } : stored;
      // A tagged template hands its values to the tag function; a plain one makes a string of them.
      case "TemplateLiteral": {
        const outer = ancestors[i - 1];
        return outer?.type === "TaggedTemplateExpression" && outer.quasi === parent ? { ...ref, use: "handed" } : stored;
      }
      case "WithStatement":
        return { ...ref, use: "member", at: node };
      // A test, an operand, a key, a value left unused or a string reads the record or turns it into a value.
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement":
      case "ConditionalExpression":
      case "SwitchStatement":
      case "SwitchCase":
      case "UnaryExpression":
      case "BinaryExpression":
      case "UpdateExpression":
      case "SequenceExpression":
      case "ExpressionStatement":
        return stored;
      default:
        return { ...ref, use: "handed" };
    }
  };

  const noteWrite = (node: CallNode, ctx: WalkContext): void => {
    const own = recordCall(node, ctx.scopes, ctx.values);
    const runs = recordRuns(node, ctx.scopes, ctx.values);
    const calls = own && UNLOADED_WRITES.has(own.method) ? [own] : runs;
    // A bound or stored method unloads the record at each call that runs it, not only where it is taken.
    for (const run of runs) {
      const binding = UNLOADS.has(run.method) && !TESTED_LOADS.has(run.method) && run.record.type === "Identifier" ? ctx.binding(run.record) : undefined;
      if (binding) refs.push({ binding, node: run.record, site: node, fn: ctx.fn.node, use: "call", method: run.method, at: node, holders: [] });
    }
    const seen = new Set<AnyNode | Binding>();
    for (const call of calls) {
      if (!UNLOADED_WRITES.has(call.method) || !isRecord(call.record, ctx)) continue;
      const binding = call.record.type === "Identifier" ? ctx.binding(call.record) : undefined;
      if ((call.record.type === "Identifier" && !binding) || seen.has(binding ?? call.record)) continue;
      seen.add(binding ?? call.record);
      const own = new Set<AnyNode>([node, call.at, ...methodRuns(node, ctx).map((run) => run.member.property)]);
      const { method, helper, record, at } = call;
      writes.push({ call: node, method: helper ?? method, record, binding, at, own, ancestors: ctx.ancestors, fn: ctx.fn.node });
    }
  };

  const rule: WalkRule = {
    name: "update-unloaded",
    enter: {
      CallExpression: noteWrite,
      Identifier(node, ctx) {
        const parent = ctx.parent;
        const key = ctx.key;
        if (!parent || !isVariableName(parent, key) || (parent.type === "MemberExpression" && key === "object")) return;
        if ((parent.type === "VariableDeclarator" && key === "id") || (parent.type === "AssignmentExpression" && key === "left")) return;
        const binding = ctx.binding(node);
        if (!binding || !isRecord(node, ctx)) return;
        const ref = classify(node, binding, ctx);
        if (ref) refs.push(ref);
      },
      FunctionDeclaration: noteFunction,
      FunctionExpression: noteFunction,
      ArrowFunctionExpression: noteFunction,
      // `gr[m]`…`` calls the member, as `gr[m]()` does, and `gr.update`…`` writes as `gr.update()` does (FIX-070).
      TaggedTemplateExpression(node, ctx) {
        const tag = calledMember(node);
        if (tag) tagged.add(tag);
        noteWrite(node, ctx);
      },
    },
  };

  const findings = (ctx: FinishContext): Reported[] => {
    if (writes.length === 0) return [];
    const { scopes, values, program } = ctx;

    const functionOf = (node: AnyNode): AnyNode => {
      let best: AnyNode = program;
      for (const f of functions) if (f.start <= node.start && node.end <= f.end && (best === program || f.start > best.start)) best = f;
      return best;
    };
    /** The node `node` is a child of (the tree's parent map, built once when needed). */
    const parentOf = (node: AnyNode): AnyNode | undefined => parentMap(program).get(node);
    /** The enclosing nodes of `node` within its function, outermost first. */
    const pathTo = (node: AnyNode): AnyNode[] => {
      const out: AnyNode[] = [];
      for (let p = parentOf(node); p && !isFunction(p); p = parentOf(p)) out.push(p);
      return out.reverse();
    };

    const aliasSource = (binding: Binding): Binding | undefined => plainAlias(binding, scopes);
    const aliases = new Map<Binding, Binding[]>();
    for (const binding of scopes.bindings) {
      const source = aliasSource(binding);
      if (!source || source === binding) continue;
      const list = aliases.get(source) ?? [];
      list.push(binding);
      aliases.set(source, list);
    }

    const refsOf = new Map<Binding, RecordRef[]>();
    for (const ref of refs) {
      const list = refsOf.get(ref.binding) ?? [];
      list.push(ref);
      refsOf.set(ref.binding, list);
    }

    /** The function whose scope declares `binding`; the program for the script body and an undeclared name. */
    const declaredIn = (binding: Binding): AnyNode => {
      let scope: Scope | null = binding.scope;
      while (scope && scope.kind !== "function" && scope.kind !== "program") scope = scope.parent;
      return scope?.node ?? program;
    };
    const point = (node: AnyNode, fn: AnyNode, self: AnyNode, on: Binding): Point => ({ start: node.start, node, fn, self, owner: declaredIn(on) });
    const build = (root: Binding, members: Set<Binding>, overflowing: boolean): RecordGroup => {
      let overflow = overflowing;
      const resets = new Map<AnyNode, Point[]>();
      const loads: Point[] = [];
      const reset = (p: Point): void => {
        const list = resets.get(p.fn) ?? [];
        list.push(p);
        resets.set(p.fn, list);
      };
      const called = (p: Point, method: string | undefined): void => {
        if (method === undefined || UNLOADS.has(method)) reset(p);
        if (method === undefined || TESTED_LOADS.has(method) || RUN_LOADS.has(method)) loads.push(p);
      };
      // Other variables that may hold the record: written with it through ||, ?: or an assignment in
      // an expression, or more than once (`g = gr` where g is also written with something else). Their
      // calls count as the record's; their loads prove nothing (they are not `evidence`).
      const holders = new Set<Binding>();
      const queue: Binding[] = [];
      const hold = (binding: Binding): void => {
        if (members.has(binding) || holders.has(binding)) return;
        if (members.size + holders.size >= MAX_RECORD_ALIASES) {
          overflow = true;
          return;
        }
        holders.add(binding);
        queue.push(binding);
      };
      const visit = (binding: Binding): void => {
        for (const use of tracker.membersOf(binding)) {
          // A computed member only read or written is a field (`gr[f] = v`); called, it may be any method.
          if (use.name === undefined && !use.call && !tagged.has(use.member)) continue;
          called(point(use.member, use.fn, use.member.property, binding), use.name);
        }
        for (const ref of refsOf.get(binding) ?? []) {
          for (const held of ref.holders) hold(held);
          const p = point(ref.site, ref.fn, ref.at ?? ref.node, binding);
          // Handed to other code, or stored in a variable that is not one of the record's: it may be loaded there.
          if (ref.use === "handed" || (ref.use === "alias" && !ref.holders.every((held) => members.has(held)))) loads.push(p);
          else if (ref.methods) for (const method of ref.methods) called(p, method);
          else if (ref.use === "member" || ref.use === "call") called(p, ref.method);
        }
      };
      for (const member of members) visit(member);
      for (const d of root.definitions) {
        reset(point(d.node, functionOf(d.node), d.node, root));
        // `gr = g2 = new GlideRecord(…)`: g2 holds the record too.
        if (d.value && !storedAlong(d.value, scopes, hold)) overflow = true;
      }
      for (let binding = queue.shift(); binding; binding = queue.shift()) {
        visit(binding);
        for (const alias of aliases.get(binding) ?? []) hold(alias);
      }
      for (const list of resets.values()) list.sort(byStart);
      return { root, members, overflow, resets, loads: loads.sort(byStart) };
    };

    const groups = new Map<Binding, RecordGroup>();
    const groupOf = (binding: Binding): RecordGroup => {
      let root = binding;
      const chain = new Set<Binding>([binding]);
      for (let source = aliasSource(root); source; source = aliasSource(root)) {
        // A cycle or a chain too long to follow: fail closed.
        if (chain.has(source) || chain.size >= MAX_RECORD_ALIASES) return build(root, chain, true);
        chain.add(source);
        root = source;
      }
      const known = groups.get(root);
      if (known) return known;
      const members = new Set<Binding>([root]);
      const queue = [root];
      let overflow = false;
      while (queue.length && !overflow) {
        for (const alias of aliases.get(queue.shift()!) ?? []) {
          if (members.has(alias)) continue;
          if (members.size >= MAX_RECORD_ALIASES) {
            overflow = true;
            break;
          }
          members.add(alias);
          queue.push(alias);
        }
      }
      const group = build(root, members, overflow);
      groups.set(root, group);
      return group;
    };

    const jumps = new Map<AnyNode, { exits: boolean; targets: AnyNode[] }>();
    /** Whether `branch` always leaves its if statement, and the statements outside it that its break and continue statements leave. */
    const jumpsOf = (branch: AnyNode): { exits: boolean; targets: AnyNode[] } => {
      let known = jumps.get(branch);
      if (known) return known;
      const targets: AnyNode[] = [];
      const stack: AnyNode[] = [branch];
      while (stack.length) {
        const n = stack.pop()!;
        if (n.type === "BreakStatement" || n.type === "ContinueStatement") {
          // The labelled statement, else the innermost loop (or switch, for a break).
          let target: AnyNode | undefined;
          for (let p = parentOf(n); p && !isFunction(p) && !target; p = parentOf(p)) {
            if (
              n.label
                ? p.type === "LabeledStatement" && p.label.name === n.label.name
                : isLoop(p) || (n.type === "BreakStatement" && p.type === "SwitchStatement")
            )
              target = p;
          }
          if (!target || !inside(branch, target)) targets.push(target ?? n);
          continue;
        }
        for (const { node: c } of childrenOf(n)) if (!isFunction(c)) stack.push(c);
      }
      known = { exits: exits(branch), targets };
      jumps.set(branch, known);
      return known;
    };
    /**
     * The part of the code around `node` (a reset before the write `call`, in its function) that cannot
     * run between a load and the write on one run of the code around both: the other branch of an if
     * or ?: than the write's, or an if's branch that always leaves before the write (by return, throw,
     * or a break or continue out of a statement around the write) with no try between it and the
     * write. Undefined when there is none. A loop around both is resetLoops' to judge.
     */
    const apart = (node: AnyNode, call: AnyNode): AnyNode | undefined => {
      let part: AnyNode | undefined;
      let child = node;
      for (let p = parentOf(node); p && !isFunction(p); child = p, p = parentOf(p)) {
        if (inside(p, call)) {
          if ((p.type === "IfStatement" || p.type === "ConditionalExpression") && (child === p.consequent || child === p.alternate)) {
            const other = child === p.consequent ? p.alternate : p.consequent;
            if (other && inside(other, call)) return child;
          }
          return p.type === "TryStatement" ? undefined : part;
        }
        // An exception caught by a try between the branch and the write runs on towards the write.
        if (p.type === "TryStatement") part = undefined;
        else if (p.type === "IfStatement" && (child === p.consequent || child === p.alternate)) {
          const leaves = jumpsOf(child);
          if (leaves.exits && leaves.targets.every((target) => inside(target, call))) part = child;
        }
      }
      return undefined;
    };

    type Proven = readonly [Map<Binding, AnyNode | null>, Map<Binding, AnyNode | null>];
    const newProven = (): Proven => [new Map(), new Map()];
    const sharedProven = new Map<RecordGroup, Map<string, Proven>>();
    const provenFor = (group: RecordGroup, key: string): Proven => {
      let byKey = sharedProven.get(group);
      if (!byKey) sharedProven.set(group, (byKey = new Map()));
      let found = byKey.get(key);
      if (!found) byKey.set(key, (found = newProven()));
      return found;
    };

    /** True when a load on the write's path holds at the write (see the section's comment). */
    const loaded = (write: UnloadedWrite, group: RecordGroup, path: readonly AnyNode[], loops: readonly AnyNode[]): boolean => {
      const { call } = write;
      if (group.overflow || group.loads.length === 0 || group.loads[0]!.start >= call.start) return false;
      // A call that may unload the record in another function may run between any load and the
      // write, unless that function declares the record's variables and encloses the write's: it
      // waits while the write's function runs, so its own calls come before or after the whole call.
      for (const [fn, points] of group.resets) {
        const suspended = (fn === program || write.ancestors.includes(fn)) && points.every((p) => p.owner === fn);
        if (fn !== write.fn && !suspended) return false;
      }
      const own = group.resets.get(write.fn) ?? [];
      // The last reset that may run between a load and the write: before the write or within its call
      // (its arguments run first), not the write's own, and not one in a part of the code that cannot
      // run between them (apart; loops are resetLoops').
      let lastReset = -1;
      for (let k = firstFrom(own, call.end) - 1, seen = 0; k >= 0;) {
        const r = own[k]!;
        if (write.own.has(r.self)) {
          k--;
          continue;
        }
        const part = ++seen <= MAX_SKIPPED_RESETS ? apart(r.node, call) : undefined;
        if (!part) {
          lastReset = r.start;
          break;
        }
        k = firstFrom(own, part.start) - 1;
      }
      const resetLoops = loops.filter((loop) => {
        for (let i = firstFrom(own, loop.start); i < own.length && own[i]!.start < loop.end; i++) if (repeats(loop, own[i]!.node)) return true;
        return false;
      });
      const holds = (load: AnyNode): boolean => load.start >= lastReset && resetLoops.every((loop) => repeats(loop, load));
      // Shared only when the root holds one record: one of its values may be a record object at all.
      const objects = group.root.definitions.filter((d) => {
        const m = d.value === undefined ? undefined : made(d.value, scopes, values);
        return m === undefined || m.fresh || !m.unloaded;
      });
      const evidence = objects.length <= 1 ? group.members : new Set<Binding>([write.binding!]);
      const loadCall = (node: AnyNode, names: ReadonlySet<string>): boolean => {
        if (node.type !== "CallExpression") return false;
        const c = recordCall(node, scopes, values);
        const binding = c && names.has(c.method) && c.record.type === "Identifier" ? scopes.resolve(c.record) : undefined;
        return binding !== undefined && evidence.has(binding);
      };
      // A variable's value is evidence only when it was written on this run of the path: never in a
      // loop the write is not in, and, while a loop around the write unloads the record, by a
      // statement of a block on the write's path.
      const onPath = (definition: AnyNode): boolean => {
        const at = pathTo(definition);
        if (at.some((n) => isLoop(n) && !path.includes(n))) return false;
        if (resetLoops.length === 0) return true;
        const statement = at[at.length - 1];
        const block = at[at.length - 2];
        const list = block?.type === "BlockStatement" || block?.type === "Program" || block?.type === "SwitchCase" || block?.type === "StaticBlock";
        return (statement?.type === "VariableDeclaration" || statement?.type === "ExpressionStatement") && list && path.includes(block);
      };

      let work = 0;
      // Per truth value, what testing a variable proves (null: nothing, or still being read). Writes
      // that see the same code before them share it: the same record and function, the same last
      // reset and loops around them, the record's variables as evidence, and no loop around them
      // that unloads it (then a variable's reading depends on nothing else of the write).
      const proven =
        evidence === group.members && resetLoops.length === 0
          ? provenFor(group, `${write.fn.type}:${write.fn.start}:${write.fn.end}:${lastReset}:${path.filter((n) => isLoop(n)).map((n) => n.start)}`)
          : newProven();
      /**
       * What testing a variable proves: its stored result (`var found = gr.get(id);`), or, as a flag
       * that starts undefined (a declared variable, not a parameter or a global), a load holding
       * wherever a value that can make it true is set (`var ok; if (gr.get(id)) ok = true;`).
       */
      const variable = (binding: Binding, defs: readonly Definition[], truth: boolean, depth: number): AnyNode | undefined => {
        const stored = defs.length === 1 && defs[0]!.value ? implies(defs[0]!.value, truth, depth + 1) : undefined;
        if (stored || !truth || resetLoops.length > 0 || (binding.kind !== "var" && binding.kind !== "let" && binding.kind !== "const")) return stored;
        let earliest: AnyNode | undefined;
        for (const d of defs) {
          if (!d.value || (d.kind !== "init" && d.kind !== "assign")) return undefined;
          if (falsy(d.value, scopes)) continue;
          const load = implies(d.value, true, depth + 1) ?? search(pathTo(d.node), d.node, depth + 1);
          if (!load) return undefined;
          if (!earliest || load.start < earliest.start) earliest = load;
        }
        return earliest;
      };

      /** The load call that `test` evaluating to `truth` proves ran on a loaded record, if any. */
      const implies = (test: AnyNode, truth: boolean, depth: number): AnyNode | undefined => {
        if (depth > MAX_GUARD_DEPTH || (depth > 0 && ++work > MAX_GUARD_WORK)) return undefined;
        const t = unwrap(test);
        switch (t.type) {
          case "UnaryExpression":
            return t.operator === "!" ? implies(t.argument, !truth, depth + 1) : undefined;
          case "LogicalExpression": {
            if (t.operator === "??") return undefined;
            const left = implies(t.left, truth, depth + 1);
            const right = implies(t.right, truth, depth + 1);
            // `a && b` is true only when both are and false when either is; `a || b` the other way round.
            if ((t.operator === "&&") === truth) return left && right ? (left.start > right.start ? left : right) : (left ?? right);
            return left && right ? (left.start < right.start ? left : right) : undefined;
          }
          case "BinaryExpression": {
            const flag = (n: AnyNode): boolean | undefined => (n.type === "Literal" && typeof n.value === "boolean" ? n.value : undefined);
            if (!["==", "===", "!=", "!=="].includes(t.operator)) return undefined;
            const value = flag(t.right) ?? flag(t.left);
            if (value === undefined) return undefined;
            const other = flag(t.right) === undefined ? t.right : t.left;
            // `x === true` holds when x does, `x !== false` too.
            return implies(other, (t.operator === "==" || t.operator === "===") === truth ? value : !value, depth + 1);
          }
          case "SequenceExpression":
            return implies(t.expressions[t.expressions.length - 1]!, truth, depth + 1);
          case "AssignmentExpression":
            return t.operator === "=" ? implies(t.right, truth, depth + 1) : undefined;
          case "CallExpression":
            return truth && (loadCall(t, TESTED_LOADS) || loadCall(t, RUN_LOADS)) ? t : undefined;
          case "Identifier": {
            // A variable written only in this function before the test, on this run of the path.
            const binding = scopes.resolve(t);
            const defs = binding?.definitions ?? [];
            if (!binding || defs.length === 0 || defs.some((d) => d.node.end > t.start || functionOf(d.node) !== write.fn || !onPath(d.node))) return undefined;
            // Read once per write and truth value; a variable whose proof needs itself proves nothing.
            const cache = proven[truth ? 1 : 0];
            const known = cache.get(binding);
            if (known !== undefined) return known ?? undefined;
            cache.set(binding, null);
            const load = variable(binding, defs, truth, depth);
            cache.set(binding, load ?? null);
            return load;
          }
          default:
            return undefined;
        }
      };
      /** `if (!gr.get(id)) return;`, or an else that exits: the load the code after it may rely on. */
      const exitGuard = (statement: AnyNode, depth: number): AnyNode | undefined => {
        if (statement.type !== "IfStatement") return undefined;
        const viaThen = exits(statement.consequent) ? implies(statement.test, false, depth) : undefined;
        return viaThen ?? (statement.alternate && exits(statement.alternate) ? implies(statement.test, true, depth) : undefined);
      };
      /** The last insert() or update() of the record that always runs in `statement`. */
      const ranLoad = (statement: AnyNode): AnyNode | undefined => {
        let found: AnyNode | undefined;
        const stack: AnyNode[] = [statement];
        const push = (...nodes: Array<AnyNode | null | undefined>): void => {
          for (const n of nodes) if (n && n.type !== "SpreadElement") stack.push(n);
        };
        while (stack.length) {
          const n = stack.pop()!;
          switch (n.type) {
            case "ExpressionStatement":
              push(n.expression);
              break;
            case "VariableDeclaration":
              push(...n.declarations.map((d) => d.init));
              break;
            case "IfStatement":
              push(n.test);
              break;
            case "SwitchStatement":
              push(n.discriminant);
              break;
            case "CallExpression":
              if (loadCall(n, RUN_LOADS) && (!found || n.start > found.start)) found = n;
              push(n.callee, ...n.arguments);
              break;
            case "NewExpression":
              push(...n.arguments);
              break;
            case "MemberExpression":
              push(n.object, n.computed ? n.property : undefined);
              break;
            case "AssignmentExpression":
              // `x ||= gr.insert()` runs the insert only sometimes.
              push(LOGICAL_ASSIGNMENTS.has(n.operator) ? undefined : n.right, n.left.type === "MemberExpression" ? n.left : undefined);
              break;
            case "LogicalExpression":
              push(n.left);
              break;
            case "ConditionalExpression":
              push(n.test);
              break;
            case "BinaryExpression":
              push(n.left, n.right);
              break;
            case "UnaryExpression":
              push(n.argument);
              break;
            case "SequenceExpression":
              push(...n.expressions);
              break;
            case "ArrayExpression":
              push(...n.elements);
              break;
            case "ObjectExpression":
              for (const p of n.properties) if (p.type === "Property") push(p.value);
              break;
            case "TemplateLiteral":
              push(...n.expressions);
              break;
          }
        }
        return found;
      };

      // No load before this point can hold: the first load of the record, or the last reset.
      const floor = Math.max(lastReset, group.loads[0]!.start);
      /** A load on the path to `target` (`nodes`: its enclosing nodes in the write's function) that holds at the write. */
      const search = (nodes: readonly AnyNode[], target: AnyNode, depth: number): AnyNode | undefined => {
        let scanned = 0;
        for (let i = nodes.length - 1; i >= 0; i--) {
          const node = nodes[i]!;
          const child = i === nodes.length - 1 ? target : nodes[i + 1]!;
          let found: AnyNode | undefined;
          switch (node.type) {
            case "IfStatement":
            case "ConditionalExpression":
              if (child === node.consequent) found = implies(node.test, true, depth);
              else if (child === node.alternate) found = implies(node.test, false, depth);
              break;
            case "LogicalExpression":
              if (child === node.right && node.operator !== "??") found = implies(node.left, node.operator === "&&", depth);
              break;
            case "WhileStatement":
              if (child === node.body) found = implies(node.test, true, depth);
              break;
            case "ForStatement":
              if (node.test && (child === node.body || child === node.update)) found = implies(node.test, true, depth);
              // In the update clause the body has run since the test: an unload there comes between them.
              if (child === node.update && anyWithin(own, node.body)) found = undefined;
              break;
            case "Program":
            case "BlockStatement":
            case "StaticBlock":
            case "SwitchCase": {
              const list: readonly AnyNode[] = node.type === "SwitchCase" ? node.consequent : node.body;
              for (let k = list.indexOf(child) - 1; k >= 0 && !found; k--) {
                const statement = list[k]!;
                if (statement.end <= floor) break;
                if (++scanned > MAX_PATH_STATEMENTS || (depth > 0 && ++work > MAX_GUARD_WORK)) return undefined;
                found = exitGuard(statement, depth) ?? ranLoad(statement);
                if (found && !holds(found)) found = undefined;
              }
              break;
            }
          }
          if (found && holds(found)) return found;
          if (node.start <= floor) break;
        }
        return undefined;
      };
      return search(path, call, 0) !== undefined;
    };

    const out: Reported[] = [];
    for (const write of writes) {
      let certain: boolean;
      if (write.binding) {
        const group = groupOf(write.binding);
        // The write's own function: its enclosing nodes from the innermost function on.
        let first = 0;
        for (let i = write.ancestors.length - 1; i >= 0; i--) {
          if (isFunction(write.ancestors[i]!)) {
            first = i + 1;
            break;
          }
        }
        const path = write.ancestors.slice(first);
        const loops = path.filter((n) => isLoop(n) && repeats(n, write.call));
        if (loaded(write, group, path, loops)) continue;
        // Certain when nothing may load the record before the write (earlier in its function, in a
        // loop around it, in another function, or in code it is handed to), and every value the
        // variable may hold there is a record made in place or no record at all.
        const precedes = (node: AnyNode, fn: AnyNode): boolean => fn !== write.fn || node.start < write.call.end || loops.some((loop) => repeats(loop, node));
        const mayLoad = group.loads.some((p) => !write.own.has(p.self) && precedes(p.node, p.fn));
        const madeHere = group.root.definitions.every(
          (d) => !precedes(d.node, functionOf(d.node)) || (d.value !== undefined && made(d.value, scopes, values).unloaded),
        );
        certain = !group.overflow && !mayLoad && madeHere;
      } else {
        certain = made(write.record, scopes, values).unloaded;
      }
      out.push(unloadedFinding(write, certain));
    }
    return out;
  };

  return { rule, findings };
}

/**
 * The CORR-UPDATE-UNLOADED finding of a write in a script only the text scan judges (FIX-088): a
 * certain block, as nothing in the text loads the record and `--force` is what sends such a script.
 */
export function unloadedScanFinding(
  write: { variable: string; method: string; untested?: string },
  at: { line: number; column: number },
  snippet: string,
): PolicyFinding {
  const { variable, method, untested } = write;
  const effect = method === "deleteRecord" ? "deleteRecord() has no record to delete" : `${method}() inserts a new record instead of changing one`;
  const why =
    untested !== undefined
      ? `may run on a record nothing loaded: nothing uses the result of ${untested}'s get(). If it found no record, ${effect}.`
      : `runs on a record nothing loaded: no get(), next(), insert() or isValidRecord() in the script is called on ${variable}. ` +
        `If other code did not load it, ${effect}.`;
  return {
    rule: "CORR-UPDATE-UNLOADED",
    action: "block",
    resolve: "fix",
    ...at,
    snippet,
    message:
      `${variable}.${method}() ${why} The script does not parse, so a text scan found this, and no flag lowers it; ` +
      `a tested ${variable}.isValidRecord() counts as a load.`,
    fix: `if (!${variable}.get(id)) { return 'not found'; }`,
    confidence: "medium",
    certain: true,
  };
}

/** The CORR-UPDATE-UNLOADED finding of one write. */
function unloadedFinding(write: UnloadedWrite, certain: boolean): Reported {
  const name = write.binding?.name;
  const effect =
    write.method === "deleteRecord"
      ? "deleteRecord() has no record to delete"
      : write.method === "A4S.mustUpdate"
        ? "A4S.mustUpdate() throws at run time instead of updating"
        : `${write.method}() inserts a new record instead of changing one`;
  // A certain update may be meant to create the record.
  const insert = write.method === "A4S.mustUpdate" ? "A4S.mustInsert()" : write.method === "updateWithReferences" ? "insertWithReferences()" : "insert()";
  const create = certain && write.method !== "deleteRecord" ? ` To create a record, call ${insert} instead.` : "";
  let message: string;
  if (name === undefined) {
    const call = `${write.method}()`;
    message = certain
      ? `${call} runs on a record made in place, which nothing loaded, so ${effect}.${create}`
      : `${call} may run on a record nothing loaded: nothing on the path to it tests the record it is called on. If it is not loaded, ${effect}.`;
  } else {
    const call = write.method === "A4S.mustUpdate" ? `A4S.mustUpdate(${name})` : `${name}.${write.method}()`;
    message = certain
      ? `${call} runs on a record nothing loaded: no get(), next(), insert() or isValidRecord() call can come before it, so ${effect}.${create}`
      : `${call} may run on a record nothing loaded: on the path to it no get() whose result is tested, no next() in a loop or an if, ` +
        `no insert() and no isValidRecord() test guards it. If ${name} is not loaded, ${effect}.`;
  }
  return {
    rule: "CORR-UPDATE-UNLOADED",
    action: "warn",
    message,
    position: positionOf(write.at),
    fix: `if (!${name ?? "gr"}.get(id)) { return 'not found'; }`,
    ...(certain ? { certain: true } : {}),
  };
}
