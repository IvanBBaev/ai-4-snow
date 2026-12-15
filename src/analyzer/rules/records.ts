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
import { calledMember, staticPropertyName } from "../ast.js";
import { isScriptType } from "../api.js";
import { parseEncodedQuery } from "../encoded-query.js";
import { isHelper } from "../helper-alias.js";
import type { Binding } from "../scope.js";
import type { GlideRecordClass, Values } from "../values.js";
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
  /**
   * The conditional parts of the script the member is in, outermost first: each is the child
   * node that may not run (an `if` arm, a `?:` arm, the right side of `&&`/`||`/`??` and of
   * their assignments, a `switch` case, a loop body or a `for` update that may run no time, a
   * `catch` clause, a function body, a default value, the arguments or key an optional chain
   * may skip).
   */
  arms: readonly AnyNode[];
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
  /** The value can only be none: missing, `null`, `undefined` or a blank string (FIX-006, FIX-126). */
  empty?: boolean;
}

/**
 * A query's filter: `groups` are OR-ed (`^NQ`), each group is an AND of clauses, and a clause
 * is an OR of conditions (`addOrCondition`, `^OR`). `unknown` is set when a part could not be
 * read (a computed encoded query or field, an alternative it cannot follow); `fragments` holds the
 * text of each encoded query that could not be read ({@link stringFragments}). `limited` is set by
 * `setLimit`/`chooseWindow` (`limit`: the smallest literal `setLimit`), `single` by `get()`, and
 * `ordered` by `orderBy`/`orderByDesc`/`ORDERBY`.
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

/**
 * True when the value of `node`, the last of `ancestors` (with no parentheses or optional-chain
 * wrappers in them), is used (FIX-006): it is thrown away in an expression statement, under
 * `void`, as a sequence item before the last (a last item is the sequence's value), and as a
 * `for` init or update.
 */
function valueUsed(ancestors: readonly AnyNode[], node: AnyNode): boolean {
  let child = node;
  for (let i = ancestors.length - 2; i >= 0; i--) {
    const outer = ancestors[i]!;
    if (outer.type === "ExpressionStatement") return false;
    if (outer.type === "UnaryExpression" && outer.operator === "void") return false;
    if (outer.type === "ForStatement" && ((outer.init && unwrap(outer.init as AnyNode) === child) || (outer.update && unwrap(outer.update) === child)))
      return false;
    if (outer.type !== "SequenceExpression") return true;
    if (unwrap(outer.expressions[outer.expressions.length - 1]!) !== child) return false;
    child = outer;
  }
  return false;
}

const LOOP_TYPES = new Set(["WhileStatement", "DoWhileStatement", "ForStatement"]);

/** True when `child` of `parent` may not run each time `parent` does (see {@link MemberUse.arms}). */
function isArm(parent: AnyNode, child: AnyNode): boolean {
  switch (parent.type) {
    case "IfStatement":
    case "ConditionalExpression":
      return child === parent.consequent || child === parent.alternate;
    case "LogicalExpression":
      return child === parent.right;
    case "AssignmentExpression":
      return (parent.operator === "&&=" || parent.operator === "||=" || parent.operator === "??=") && child === parent.right;
    case "SwitchStatement":
      return parent.cases.includes(child as never);
    case "WhileStatement":
    case "ForInStatement":
    case "ForOfStatement":
      return child === parent.body;
    case "ForStatement":
      return child === parent.body || child === parent.update;
    case "AssignmentPattern":
      return child === parent.right;
    case "CallExpression":
      return child !== parent.callee && shortCircuits(parent);
    case "MemberExpression":
      return parent.computed && child === parent.property && shortCircuits(parent);
    case "CatchClause":
      return child === parent.body;
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      return child === parent.body;
    default:
      return false;
  }
}

/** Links of an optional chain followed down from a call or member, at most: past it the link counts as optional. */
const MAX_CHAIN_LINKS = 32;

/**
 * True when an optional link (`?.`) at or below the call or member `node`, on its chain, may skip
 * the node's own arguments or computed key (`x?.toString(…)`, `x?.y[…]`).
 */
function shortCircuits(node: AnyNode): boolean {
  let current: AnyNode = node;
  for (let i = 0; i < MAX_CHAIN_LINKS; i++) {
    if (current.type === "CallExpression") {
      if (current.optional) return true;
      current = current.callee;
    } else if (current.type === "MemberExpression") {
      if (current.optional) return true;
      current = current.object;
    } else return false;
  }
  return true;
}

/** The arms (see {@link MemberUse.arms}) around a node, from its ancestors, outermost first. */
export function armsOf(ancestors: readonly AnyNode[], node: AnyNode): AnyNode[] {
  const out: AnyNode[] = [];
  for (let i = 0; i < ancestors.length; i++) {
    const child = ancestors[i + 1] ?? node;
    if (isArm(ancestors[i]!, child)) out.push(child);
  }
  return out;
}

export interface RecordTracker {
  readonly rule: WalkRule;
  /** Member uses of any binding (records and the query conditions they return). */
  membersOf(binding: Binding): readonly MemberUse[];
  /** The bindings whose every write is a GlideRecord-like value, in declaration order. */
  records(ctx: FinishContext): RecordUse[];
  /** True when the binding is used other than through its members. */
  escaped(binding: Binding): boolean;
  /** The arms (see {@link MemberUse.arms}) around a declarator or an assignment, and the function it is in. */
  writeAt(node: AnyNode): { arms: readonly AnyNode[]; fn: AnyNode } | undefined;
}

export function recordTracker(): RecordTracker {
  const members = new Map<Binding, MemberUse[]>();
  const escapes = new Set<Binding>();
  const writes = new Map<AnyNode, { arms: AnyNode[]; fn: AnyNode }>();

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
          arms: armsOf(ctx.ancestors, node),
        };
        if (parent?.type === "CallExpression" && parent.callee === node) {
          use.call = parent;
          // An optional chain or parentheses around a call change nothing of its value (FIX-006).
          const ancestors = ctx.ancestors.filter((a) => a.type !== "ChainExpression" && a.type !== "ParenthesizedExpression");
          const outer = ancestors[ancestors.length - 2];
          use.used = valueUsed(ancestors, parent);
          const test = (outer as { test?: AnyNode | null } | undefined)?.test;
          use.loopTest = outer !== undefined && LOOP_TYPES.has(outer.type) && test !== null && test !== undefined && unwrap(test) === parent;
          // Walk up `call.a(…).b(…)`: a member on the current call, then the call of that member.
          let current: AnyNode = parent;
          let i = ancestors.length - 2;
          for (; i >= 1; i -= 2) {
            const member = ancestors[i]!;
            const outerCall = ancestors[i - 1]!;
            if (
              member.type !== "MemberExpression" ||
              unwrap(member.object) !== current ||
              outerCall.type !== "CallExpression" ||
              unwrap(outerCall.callee) !== member
            )
              break;
            use.chain.push({ name: staticPropertyName(member), call: outerCall });
            current = outerCall;
          }
          const top = ancestors[i];
          use.chainUsed = top !== undefined && top.type !== "ExpressionStatement";
          if (top?.type === "VariableDeclarator" && top.init && unwrap(top.init) === current && top.id.type === "Identifier")
            use.storedIn = ctx.binding(top.id);
          else if (top?.type === "AssignmentExpression" && unwrap(top.right) === current && top.left.type === "Identifier")
            use.storedIn = ctx.binding(top.left);
        } else if (parent?.type === "AssignmentExpression" && parent.left === node) {
          use.assigned = true;
        }
        const list = members.get(binding) ?? [];
        list.push(use);
        members.set(binding, list);
      },
      VariableDeclarator(node, ctx) {
        if (node.init) writes.set(node, { arms: armsOf(ctx.ancestors, node), fn: ctx.fn.node });
      },
      AssignmentExpression(node, ctx) {
        if (node.left.type === "Identifier") writes.set(node, { arms: armsOf(ctx.ancestors, node), fn: ctx.fn.node });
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

  return { rule, membersOf, records, escaped: (binding) => escapes.has(binding), writeAt: (node) => writes.get(node) };
}

function isFreshRecord(expr: Expression, values: Values, ctx: FinishContext): boolean {
  const e = unwrap(expr);
  if (e.type === "NewExpression") return values.valueOf(e).every((v) => v.kind === "GR");
  const callee = e.type === "CallExpression" || e.type === "TaggedTemplateExpression" ? calledMember(e) : undefined;
  return callee !== undefined && isHelper(callee.object, ctx.scopes) && staticPropertyName(callee) === "table";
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

/** Stands for an operand the analyzer does not know in {@link stringFragments}' strings. */
export const UNKNOWN_OPERAND = "\uFFFF";

/**
 * The text of an expression built at run time, for a filter the analyzer cannot read (FIX-006):
 * the literals and, with `known`, every operand whose value is one known string
 * (`var or = '^OR'`), joined as `+` and a template join them, with {@link UNKNOWN_OPERAND} for
 * each operand it does not know. One string per expression, so a condition or a `^OR` split over
 * several pieces is read whole, and a name after an unknown operand is not taken for the start of
 * a condition.
 */
export function stringFragments(node: AnyNode, known?: (n: AnyNode) => string | undefined): string[] {
  let text = "";
  const visit = (n: AnyNode): void => {
    if (n.type === "Literal" && typeof n.value === "string") text += n.value;
    else if (n.type === "ParenthesizedExpression") visit(n.expression);
    else if (n.type === "BinaryExpression" && n.operator === "+") {
      visit(n.left);
      visit(n.right);
    } else if (n.type === "TemplateLiteral") {
      n.quasis.forEach((q, i) => {
        text += q.value.cooked ?? q.value.raw;
        const expression = n.expressions[i];
        if (expression) visit(expression);
      });
    } else {
      const value = known?.(n);
      text += value ?? UNKNOWN_OPERAND;
    }
  };
  visit(node);
  return [text];
}

/** An encoded query as OR-ed groups of AND-ed clauses; undefined when it does not parse. */
function encodedGroups(query: string): Condition[][][] | undefined {
  const parsed = parseEncodedQuery(query);
  if (parsed.errors.length) return undefined;
  return parsed.groups.map((group) => {
    const clauses: Condition[][] = [];
    for (const term of group.terms) {
      const condition: Condition = {
        field: term.kind === "condition" ? term.field?.name : undefined,
        operator: term.operator ?? "",
        ...(term.kind === "condition" && !term.value?.trim() ? { empty: true } : {}),
      };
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
 * read marks the filter unknown and keeps its text.
 */
function addEncodedQuery(filter: Filter, and: Condition[][], arg: AnyNode | undefined, ctx: ArgReader): void {
  const query = arg && arg.type !== "SpreadElement" ? ctx.values.stringOf(arg) : undefined;
  if (query?.includes("ORDERBY")) filter.ordered = true;
  const groups = query === undefined ? undefined : encodedGroups(query);
  if (!groups) {
    filter.unknown = true;
    if (arg) filter.fragments.push(...stringFragments(arg, (n) => ctx.values.stringOf(n)));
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
  const value = call.arguments[call.arguments.length > 2 ? 2 : 1];
  return { field, operator, ...(emptyValue(value, ctx) ? { empty: true } : {}) };
}

/** True when a condition's value argument can only give none: missing, `null`, `undefined` or a blank string (FIX-006, FIX-126). */
export function emptyValue(value: AnyNode | undefined, ctx: ArgReader): boolean {
  if (value === undefined) return true;
  return value.type !== "SpreadElement" && ctx.values.isNone(value);
}

/**
 * The filter of a record's query: every condition its members add, in any order (the
 * analyzer is flow-insensitive), with `addOrCondition` alternatives read from the chained
 * call or the variable the condition is stored in. `uses` narrows the members read (one
 * query's, FIX-006); by default every member of the record counts.
 */
export function filterOf(record: RecordUse, tracker: RecordTracker, ctx: FinishContext, uses: readonly MemberUse[] = record.members): Filter {
  const filter = noFilter();
  const and: Condition[][] = [];
  const unknown = (): void => {
    filter.unknown = true;
  };
  const addEncoded = (call: CallExpression): void => addEncodedQuery(filter, and, call.arguments[0], ctx);

  for (const use of uses) {
    const call = use.call;
    if (!call) continue;
    switch (use.name) {
      case "addQuery":
      case "query":
      case "_query": {
        if (call.arguments.length === 0) break;
        if (call.arguments.length === 1) {
          // An encoded condition whose value is used (`.addOrCondition(…)` on it) may get an
          // alternative the analyzer cannot place: none of its conditions counts (FIX-006).
          if (use.used) filter.unknown = true;
          else addEncoded(call);
          break;
        }
        const clause = [fieldCondition(call, ctx)];
        // A field argument the analyzer cannot read is a field name, never a condition: its
        // text names no window (FIX-006).
        if (clause[0]!.field === undefined) unknown();
        // A condition whose value is used in a way the analyzer cannot follow may get an
        // alternative it does not see: it is not counted (FIX-006).
        if (use.used && !orAlternatives(use, clause, tracker, ctx)) {
          unknown();
          break;
        }
        and.push(clause);
        break;
      }
      case "addEncodedQuery":
        addEncoded(call);
        break;
      case "addNullQuery":
      case "addNotNullQuery": {
        const field = argString(call, 0, ctx);
        if (field === undefined) unknown();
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
function orAlternatives(use: MemberUse, clause: Condition[], tracker: RecordTracker, ctx: FinishContext, depth = 0): boolean {
  if (depth > MAX_STORED_CONDITIONS) return false;
  const follow = (name: string | undefined, call: CallExpression | undefined): boolean => {
    if (name === "addOrCondition" && call) clause.push(fieldCondition(call, ctx));
    else if (name !== "addCondition") return false;
    return true;
  };
  if (use.chain.length) return !use.chainUsed && use.chain.every((link) => follow(link.name, link.call));
  const stored = use.storedIn;
  if (!stored || stored.definitions.length !== 1 || tracker.escaped(stored)) return false;
  // A stored condition's own calls may be chained, kept or passed on in turn (FIX-006).
  return tracker
    .membersOf(stored)
    .every((member) => follow(member.name, member.call) && (!member.used || orAlternatives(member, clause, tracker, ctx, depth + 1)));
}

/** Stored conditions followed from one condition, at most: past it the alternatives are unknown. */
const MAX_STORED_CONDITIONS = 16;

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
  /** True when the table has a field of a script type (fields.tsv `internal_type`), its own or inherited: a code table (B-259). */
  hasScriptField?: (table: string) => boolean;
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
  // A script field only raises a write to WRITE-CODE (tier X), so stale knowledge counts too (B-259).
  hooks.hasScriptField = (table) => safe(() => schema.fields(table).some((field) => isScriptType(field.type))) === true;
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
