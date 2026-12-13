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
];

export interface CorrectnessRuleOptions extends Pick<KnowledgeHooks, "isScriptInclude" | "walkPath"> {
  /** The script is posted without the wrapper (`--raw`): no `A4S`, and its names are free. */
  raw?: boolean;
  /** The target is a scoped application: `gs.print`, `gs.log`, `gs.sleep` and `Packages` fail. */
  scoped?: boolean;
}

/** Names the wrapper declares around the script (src/protocol.ts). */
export const WRAPPER_NAMES: readonly string[] = ["A4S", "__a4s", "__ai4snowResult"];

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

/** Damerau-Levenshtein distance (optimal string alignment), capped at `max + 1`. */
export function editDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return Math.min(d[a.length]![b.length]!, max + 1);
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
    const key = `${r.rule}@${line}`;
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

  /** The `next()` loops the walk is in, by their record binding. */
  const nextLoopDrivers = (ctx: WalkContext): Set<Binding> =>
    new Set(
      ctx.loops.filter((l) => l.driverRole === "iterator" && (l.driverMethod === "next" || l.driverMethod === "_next") && l.driver).map((l) => l.driver!),
    );

  /** An element of the record a surrounding next() loop advances: the object is reused for every row. */
  const reusedElement = (expr: AnyNode, ctx: WalkContext, drivers: Set<Binding>): AnyNode | undefined => {
    const e = unwrap(expr);
    if (isElement(ctx.valueOf(e))) {
      const root = rootBinding(e, ctx);
      return root && drivers.has(root) ? e : undefined;
    }
    if (e.type === "ObjectExpression") {
      for (const p of e.properties)
        if (p.type === "Property" && !p.computed) {
          const found = reusedElement(p.value, ctx, drivers);
          if (found) return found;
        }
    }
    if (e.type === "ArrayExpression") {
      for (const el of e.elements)
        if (el && el.type !== "SpreadElement") {
          const found = reusedElement(el, ctx, drivers);
          if (found) return found;
        }
    }
    if (e.type === "Identifier") {
      const binding = ctx.binding(e);
      const definition = binding?.definitions.length === 1 ? binding.definitions[0] : undefined;
      const value = definition?.value ? unwrap(definition.value) : undefined;
      if (value && (value.type === "ObjectExpression" || value.type === "ArrayExpression")) return reusedElement(value, ctx, drivers);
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
        fix: `Compare the value: ${name.includes(".") ? `${name.slice(0, name.indexOf("."))}.getValue('${name.slice(name.indexOf(".") + 1)}')` : `String(${name})`} ${node.operator} …`,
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
    if (!options.walkPath) return;
    const parent = ctx.parent;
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
      for (const binding of ctx.scopes.bindings) {
        if (!WRAPPER_NAMES.includes(binding.name)) continue;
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
      Program(node) {
        lastStatement = node.body[node.body.length - 1];
      },
    },
    finish,
  };
  return composeRules("correctness", [tracker.rule, own]);
}
