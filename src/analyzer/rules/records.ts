// What a script does with its local GlideRecord / GlideAggregate variables, for the
// correctness and performance rules (reviews/07 §4.3, §4.4). Pure: no I/O.
//
// A tracker joins the shared walk and records, per binding, every member call and field
// access in source order, and whether the binding escapes (is passed, returned, stored or
// read in another way), in which case other code may call methods on it. After the walk,
// `records()` keeps the bindings whose every write is a GlideRecord-like value, and
// `filterOf()` reads the conditions of a record's query into a small OR-of-ANDs model;
// `encodedQueryFilter()` reads the query of an `A4S.count(table, query)` the same way (B-253).

import type { AnyNode, CallExpression, Expression, MemberExpression } from "../../../vendor/acorn/acorn.mjs";
import type { Schema } from "../../knowledge/schema.js";
import { staticPropertyName } from "../ast.js";
import { parseEncodedQuery } from "../encoded-query.js";
import type { Binding } from "../scope.js";
import { globalName, type GlideRecordClass, type Values } from "../values.js";
import type { FinishContext, Handlers, WalkContext, WalkRule } from "../walk.js";
import type { AnalyzerKnowledge, KnowledgeSchema } from "./kb.js";

export interface MemberUse {
  /** The member name; undefined for a computed member that is not a known string. */
  name: string | undefined;
  member: MemberExpression;
  /** Set when the member is called: `gr.query()`. */
  call?: CallExpression;
  /** The call's value is used (it is not a statement of its own). */
  used: boolean;
  /** The call is the test of a loop: `while (gr.next())`. */
  loopTest: boolean;
  /** The loops the member is repeated by, outermost first (the walk's loop frames). */
  loops: readonly AnyNode[];
  /** The function the member is used in; the program for the script body. */
  fn: AnyNode;
  /** The member is assigned: `gr.short_description = 'x'`. */
  assigned: boolean;
  /** Calls chained on the call's value: `gr.addQuery(…).addOrCondition(…)`. */
  chain: Array<{ name: string | undefined; call: CallExpression }>;
  /** The value of the last chained call (or of the call) is used further. */
  chainUsed: boolean;
  /** The binding the call's value is stored in: `var qc = gr.addQuery(…)`. */
  storedIn?: Binding;
}

export interface RecordUse {
  binding: Binding;
  /** The class when every write is the same one. */
  cls: GlideRecordClass | undefined;
  /** The table when every write names the same known table, else null. */
  table: string | null;
  /** Every write is `new GlideRecord(…)` (or `A4S.table(…)`): the record starts unloaded. */
  fresh: boolean;
  /** Member uses in source order. */
  members: MemberUse[];
  /** The binding is used other than through its members: other code may call methods on it. */
  escapes: boolean;
}

/** One condition of a filter: a field (undefined when not a known string) and its operator. */
export interface Condition {
  field: string | undefined;
  operator: string;
}

/**
 * A query's filter: `groups` are OR-ed (`^NQ`), each group is an AND of clauses, and a clause
 * is an OR of conditions (`addOrCondition`, `^OR`). `unknown` is set when a part could not be
 * read (a computed encoded query or field); `fragments` then holds the string literals of
 * that part. `limited` is set by `setLimit`/`chooseWindow` (`limit`: the smallest literal
 * `setLimit`), `single` by `get()`, and `ordered` by `orderBy`/`orderByDesc`/`ORDERBY`.
 */
export interface Filter {
  groups: Condition[][][];
  unknown: boolean;
  fragments: string[];
  limit: number | undefined;
  limited: boolean;
  single: boolean;
  ordered: boolean;
}

/** True when every OR-ed group has a clause whose every alternative satisfies `test`. */
export function filterHolds(filter: Filter, test: (c: Condition) => boolean): boolean {
  return filter.groups.every((group) => group.some((clause) => clause.length > 0 && clause.every(test)));
}

/** Operators that do not narrow the rows to the field's value. */
const NON_SELECTIVE_OPERATORS: ReadonlySet<string> = new Set([
  "!=",
  "NOT IN",
  "ISNOTEMPTY",
  "ISEMPTY",
  "ANYTHING",
  "NOTLIKE",
  "NOTON",
  "NSAMEAS",
  "DOES NOT CONTAIN",
  "NOT LIKE",
  "EMPTYSTRING",
  "VALCHANGES",
]);

export const isSelectiveOperator = (operator: string): boolean => !NON_SELECTIVE_OPERATORS.has(operator.toUpperCase());

const LOOP_TYPES = new Set(["WhileStatement", "DoWhileStatement", "ForStatement"]);

export interface RecordTracker {
  readonly rule: WalkRule;
  /** Member uses of any binding (records and the query conditions they return). */
  membersOf(binding: Binding): readonly MemberUse[];
  /** The bindings whose every write is a GlideRecord-like value, in declaration order. */
  records(ctx: FinishContext): RecordUse[];
  /** True when the binding is used other than through its members. */
  escaped(binding: Binding): boolean;
}

export function recordTracker(): RecordTracker {
  const members = new Map<Binding, MemberUse[]>();
  const escapes = new Set<Binding>();

  const rule: WalkRule = {
    name: "records",
    enter: {
      MemberExpression(node, ctx) {
        if (node.object.type !== "Identifier") return;
        const binding = ctx.binding(node.object);
        if (!binding) return;
        const name = staticPropertyName(node) ?? (node.computed ? ctx.values.stringOf(node.property) : undefined);
        if (name === undefined) escapes.add(binding);
        const parent = ctx.parent;
        const use: MemberUse = {
          name,
          member: node,
          used: false,
          loopTest: false,
          loops: ctx.loops.map((loop) => loop.node),
          fn: ctx.fn.node,
          assigned: false,
          chain: [],
          chainUsed: false,
        };
        if (parent?.type === "CallExpression" && parent.callee === node) {
          use.call = parent;
          const ancestors = ctx.ancestors;
          const outer = ancestors[ancestors.length - 2];
          use.used = outer !== undefined && outer.type !== "ExpressionStatement";
          use.loopTest = outer !== undefined && LOOP_TYPES.has(outer.type) && (outer as { test?: AnyNode | null }).test === parent;
          // Walk up `call.a(…).b(…)`: a member on the current call, then the call of that member.
          let current: AnyNode = parent;
          let i = ancestors.length - 2;
          for (; i >= 1; i -= 2) {
            const member = ancestors[i]!;
            const outerCall = ancestors[i - 1]!;
            if (member.type !== "MemberExpression" || member.object !== current || outerCall.type !== "CallExpression" || outerCall.callee !== member) break;
            use.chain.push({ name: staticPropertyName(member), call: outerCall });
            current = outerCall;
          }
          const top = ancestors[i];
          use.chainUsed = top !== undefined && top.type !== "ExpressionStatement";
          if (top?.type === "VariableDeclarator" && top.init === current && top.id.type === "Identifier") use.storedIn = ctx.binding(top.id);
          else if (top?.type === "AssignmentExpression" && top.right === current && top.left.type === "Identifier") use.storedIn = ctx.binding(top.left);
        } else if (parent?.type === "AssignmentExpression" && parent.left === node) {
          use.assigned = true;
        }
        const list = members.get(binding) ?? [];
        list.push(use);
        members.set(binding, list);
      },
      Identifier(node, ctx) {
        const binding = ctx.binding(node);
        if (!binding) return;
        const parent = ctx.parent;
        const key = ctx.key;
        if (!parent) return;
        if (parent.type === "MemberExpression" && key === "object") return;
        if (parent.type === "MemberExpression" && key === "property" && !parent.computed) return;
        if (parent.type === "VariableDeclarator" && key === "id") return;
        if (parent.type === "AssignmentExpression" && key === "left") return;
        if ((parent.type === "Property" && key === "key" && !parent.computed) || parent.type === "FunctionDeclaration" || parent.type === "FunctionExpression")
          return;
        escapes.add(binding);
      },
    },
  };

  const membersOf = (binding: Binding): readonly MemberUse[] => members.get(binding) ?? [];

  const records = (ctx: FinishContext): RecordUse[] => {
    const out: RecordUse[] = [];
    for (const binding of ctx.scopes.bindings) {
      const uses = members.get(binding);
      if (!uses || binding.definitions.length === 0) continue;
      const value = ctx.values.bindingValue(binding);
      if (!value.every((v) => v.kind === "GR")) continue;
      const classes = new Set(value.map((v) => (v as { class: GlideRecordClass }).class));
      const tables = new Set(value.map((v) => (v as { table: string | null }).table));
      out.push({
        binding,
        cls: classes.size === 1 ? [...classes][0] : undefined,
        table: tables.size === 1 ? [...tables][0]! : null,
        fresh: binding.definitions.every((d) => d.value !== undefined && isFreshRecord(d.value, ctx.values, ctx)),
        members: uses,
        escapes: escapes.has(binding),
      });
    }
    return out;
  };

  return { rule, membersOf, records, escaped: (binding) => escapes.has(binding) };
}

function isFreshRecord(expr: Expression, values: Values, ctx: FinishContext): boolean {
  const e = unwrap(expr);
  if (e.type === "NewExpression") return values.valueOf(e).every((v) => v.kind === "GR");
  if (e.type === "CallExpression" && e.callee.type === "MemberExpression") {
    return globalName(e.callee.object, ctx.scopes) === "A4S" && staticPropertyName(e.callee) === "table";
  }
  return false;
}

export const unwrap = (node: AnyNode): AnyNode => (node.type === "ChainExpression" || node.type === "ParenthesizedExpression" ? unwrap(node.expression) : node);

// ---------------------------------------------------------------------------------------
// Filters

/** Methods that only build the query (no row is read). */
export const QUERY_BUILDING: ReadonlySet<string> = new Set([
  "addQuery",
  "addEncodedQuery",
  "addNullQuery",
  "addNotNullQuery",
  "addActiveQuery",
  "addInactiveQuery",
  "addJoinQuery",
  "addDomainQuery",
  "addOrCondition",
  "orderBy",
  "orderByDesc",
  "setLimit",
  "chooseWindow",
  "addAggregate",
  "addHaving",
  "addTrend",
  "groupBy",
  "setGroup",
  "setOrder",
  "setCategory",
  "setWorkflow",
  "autoSysFields",
  "setQueryReferences",
]);

type ArgReader = Pick<WalkContext | FinishContext, "values">;

const argString = (call: CallExpression, index: number, ctx: ArgReader): string | undefined => {
  const arg = call.arguments[index];
  return arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined;
};

const argNumber = (call: CallExpression, index: number): number | undefined => {
  const arg = call.arguments[index];
  return arg && arg.type === "Literal" && typeof arg.value === "number" ? arg.value : undefined;
};

/** The string literals inside an expression, for a filter that is built at run time. */
export function stringFragments(node: AnyNode): string[] {
  const out: string[] = [];
  const visit = (n: AnyNode): void => {
    if (n.type === "Literal" && typeof n.value === "string") out.push(n.value);
    else if (n.type === "TemplateLiteral") for (const q of n.quasis) out.push(q.value.cooked ?? q.value.raw);
    else if (n.type === "BinaryExpression") {
      visit(n.left);
      visit(n.right);
    } else if (n.type === "ParenthesizedExpression") visit(n.expression);
  };
  visit(node);
  return out;
}

/** An encoded query as OR-ed groups of AND-ed clauses; undefined when it does not parse. */
function encodedGroups(query: string): Condition[][][] | undefined {
  const parsed = parseEncodedQuery(query);
  if (parsed.errors.length) return undefined;
  return parsed.groups.map((group) => {
    const clauses: Condition[][] = [];
    for (const term of group.terms) {
      const condition: Condition = { field: term.kind === "condition" ? term.field?.name : undefined, operator: term.operator ?? "" };
      if (term.or && clauses.length) clauses[clauses.length - 1]!.push(condition);
      else clauses.push([condition]);
    }
    return clauses;
  });
}

const noFilter = (): Filter => ({ groups: [[]], unknown: false, fragments: [], limit: undefined, limited: false, single: false, ordered: false });

/**
 * Adds an encoded-query argument to a filter under construction: one OR group joins the AND
 * clauses in `and`, several are crossed with the groups so far. A query the analyzer cannot
 * read marks the filter unknown and keeps its string literals.
 */
function addEncodedQuery(filter: Filter, and: Condition[][], arg: AnyNode | undefined, ctx: ArgReader): void {
  const query = arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined;
  if (query?.includes("ORDERBY")) filter.ordered = true;
  const groups = query === undefined ? undefined : encodedGroups(query);
  if (!groups) {
    filter.unknown = true;
    if (arg) filter.fragments.push(...stringFragments(arg));
    return;
  }
  // An empty query has no group: it adds no condition (crossing with nothing would drop every group).
  if (groups.length === 0) return;
  if (groups.length === 1) and.push(...groups[0]!);
  else filter.groups = cross(filter.groups, groups);
}

/**
 * The filter of `A4S.count(table, query)` (B-253): the wrapper's GlideAggregate gets the
 * query through `addEncodedQuery` when one is given, so no query is no condition at all.
 */
export function encodedQueryFilter(query: AnyNode | undefined, ctx: ArgReader): Filter {
  const filter = noFilter();
  if (!query) return filter;
  const and: Condition[][] = [];
  addEncodedQuery(filter, and, query, ctx);
  for (const group of filter.groups) group.push(...and);
  return filter;
}

/** A condition from `addQuery(field, value)` / `addQuery(field, op, value)` style arguments. */
function fieldCondition(call: CallExpression, ctx: ArgReader): Condition {
  const field = argString(call, 0, ctx);
  const operator = call.arguments.length > 2 ? (argString(call, 1, ctx) ?? "?") : "=";
  return { field, operator };
}

/**
 * The filter of a record's query: every condition its members add, in any order (the
 * analyzer is flow-insensitive), with `addOrCondition` alternatives read from the chained
 * call or the variable the condition is stored in.
 */
export function filterOf(record: RecordUse, tracker: RecordTracker, ctx: FinishContext): Filter {
  const filter = noFilter();
  const and: Condition[][] = [];
  const unknown = (node: AnyNode | undefined): void => {
    filter.unknown = true;
    if (node) filter.fragments.push(...stringFragments(node));
  };
  const addEncoded = (call: CallExpression): void => addEncodedQuery(filter, and, call.arguments[0], ctx);

  for (const use of record.members) {
    const call = use.call;
    if (!call) continue;
    switch (use.name) {
      case "addQuery":
      case "query":
      case "_query": {
        if (call.arguments.length === 0) break;
        if (call.arguments.length === 1) {
          addEncoded(call);
          break;
        }
        const clause = [fieldCondition(call, ctx)];
        if (clause[0]!.field === undefined) unknown(call.arguments[0]);
        if (use.used && !orAlternatives(use, clause, tracker, ctx)) unknown(undefined);
        and.push(clause);
        break;
      }
      case "addEncodedQuery":
        addEncoded(call);
        break;
      case "addNullQuery":
      case "addNotNullQuery": {
        const field = argString(call, 0, ctx);
        if (field === undefined) unknown(call.arguments[0]);
        and.push([{ field, operator: use.name === "addNullQuery" ? "ISEMPTY" : "ISNOTEMPTY" }]);
        break;
      }
      case "addActiveQuery":
      case "addInactiveQuery":
        and.push([{ field: "active", operator: "=" }]);
        break;
      case "setLimit": {
        filter.limited = true;
        const n = argNumber(call, 0);
        if (n !== undefined) filter.limit = filter.limit === undefined ? n : Math.min(filter.limit, n);
        break;
      }
      case "chooseWindow":
        filter.limited = true;
        break;
      case "orderBy":
      case "orderByDesc":
        filter.ordered = true;
        break;
      case "get":
      case "_get":
        filter.single = true;
        break;
    }
  }
  for (const group of filter.groups) group.push(...and);
  return filter;
}

/** Combines two OR-ed group lists into one: (a ∨ b) ∧ (c ∨ d) = ac ∨ ad ∨ bc ∨ bd. */
function cross(left: Condition[][][], right: Condition[][][]): Condition[][][] {
  const out: Condition[][][] = [];
  for (const l of left) for (const r of right) out.push([...l, ...r]);
  return out.slice(0, 64);
}

/**
 * Adds the `addOrCondition` alternatives of a condition whose value is used: chained
 * (`gr.addQuery(…).addOrCondition(…)`) or stored (`var qc = gr.addQuery(…); qc.addOrCondition(…)`).
 * False when the value is used in a way the analyzer cannot follow.
 */
function orAlternatives(use: MemberUse, clause: Condition[], tracker: RecordTracker, ctx: FinishContext): boolean {
  const follow = (name: string | undefined, call: CallExpression | undefined): boolean => {
    if (name === "addOrCondition" && call) clause.push(fieldCondition(call, ctx));
    else if (name !== "addCondition") return false;
    return true;
  };
  if (use.chain.length) return !use.chainUsed && use.chain.every((link) => follow(link.name, link.call));
  const stored = use.storedIn;
  if (!stored || stored.definitions.length !== 1 || tracker.escaped(stored)) return false;
  return tracker.membersOf(stored).every((member) => follow(member.name, member.call));
}

/** One walk rule that runs the handlers of `parts` in order, and their `finish` hooks. */
export function composeRules(name: string, parts: readonly WalkRule[]): WalkRule {
  const merge = (phase: "enter" | "leave"): Handlers => {
    const out: Record<string, (node: never, ctx: WalkContext) => void> = {};
    for (const part of parts) {
      for (const [type, handler] of Object.entries(part[phase] ?? {})) {
        if (!handler) continue;
        const previous = out[type];
        const fn = handler as (node: never, ctx: WalkContext) => void;
        out[type] = previous
          ? (node, ctx) => {
              previous(node, ctx);
              fn(node, ctx);
            }
          : fn;
      }
    }
    return out as Handlers;
  };
  return {
    name,
    enter: merge("enter"),
    leave: merge("leave"),
    finish: (ctx) => {
      for (const part of parts) part.finish?.(ctx);
    },
  };
}

// ---------------------------------------------------------------------------------------
// Knowledge

/** A dot-walk resolved against the knowledge (src/knowledge/schema.ts `Schema.walk`). */
export type DotWalk = { ok: true } | { ok: false; at: number; segment: string; table: string; reason: "unknown-table" | "unknown-field" | "not-reference" };

/** What the correctness and performance rules ask of a knowledge build. */
export interface KnowledgeHooks {
  /** The parent of a table (tables.tsv). */
  parentOf?: (table: string) => string | undefined;
  /** True when `name` is a script include (script_includes.tsv). */
  isScriptInclude?: (name: string) => boolean;
  /** Follows `path` from `table` through reference fields (fields.tsv). */
  walkPath?: (table: string, path: readonly string[]) => DotWalk | undefined;
}

/**
 * The hooks of the knowledge build the CLI hands to the analyzer (B-315). A lookup that throws
 * answers "unknown", so the rule skips the check. Stale knowledge gives only the hierarchy: a
 * script include or a field added since discover must not turn into a finding.
 */
export function knowledgeHooks(knowledge: AnalyzerKnowledge): KnowledgeHooks {
  const schema = knowledge.schema as KnowledgeSchema & Partial<Pick<Schema, "walk" | "scriptIncludeNames">>;
  const safe = <T>(lookup: () => T): T | undefined => {
    try {
      return lookup();
    } catch {
      return undefined;
    }
  };
  const hooks: KnowledgeHooks = { parentOf: (table) => safe(() => schema.table(table)?.parent) || undefined };
  if (knowledge.stale) return hooks;
  const names = typeof schema.scriptIncludeNames === "function" ? safe(() => schema.scriptIncludeNames!()) : undefined;
  if (names) hooks.isScriptInclude = (name) => names.has(name) || names.has(`global.${name}`);
  const walk = schema.walk;
  if (typeof walk === "function") {
    hooks.walkPath = (table, path) =>
      safe(() => {
        const result = walk.call(schema, table, path.join("."));
        return result.ok ? { ok: true as const } : { ok: false as const, at: result.at, segment: result.segment, table: result.table, reason: result.reason };
      });
  }
  return hooks;
}
