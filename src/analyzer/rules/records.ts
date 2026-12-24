// What a script does with its local GlideRecord / GlideAggregate variables, for the
// correctness and performance rules (reviews/07 §4.3, §4.4). Pure: no I/O.
//
// A tracker joins the shared walk and records, per binding, every member call and field
// access in source order, and whether the binding escapes (is passed, returned, stored or
// read in another way), in which case other code may call methods on it. After the walk,
// `records()` keeps the bindings whose every write is a GlideRecord-like value and, for the rules
// that only report, the ones that may hold the wrapper's helper's record or anything else (FIX-142,
// `doubted`): a record the value model does not rely on (values.ts `mayBeOther`) beside other values.
// `filterOf()` reads the conditions of a record's query into a small OR-of-ANDs model;
// `encodedQueryFilter()` reads the query of an `A4S.count(table, query)` the same way (B-253).

import type { AnyNode, CallExpression, MemberExpression } from "../../../vendor/acorn/acorn.mjs";
import type { Schema } from "../../knowledge/schema.js";
import { calledMember, staticPropertyName } from "../ast.js";
import { isScriptType, type ScriptFieldAnswer } from "../api.js";
import { parseEncodedQuery } from "../encoded-query.js";
import { isHelper } from "../helper-alias.js";
import { TABLE_HELPER } from "../helper-runs.js";
import type { Binding } from "../scope.js";
import { isHanded, mayBeOther, orAnything, type GlideRecordClass, type Values } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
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
  /**
   * The binding may also hold a value that is no record (FIX-142): "a record or anything", the
   * helper's record in a form that may give another value. `cls` and `table` are the record's;
   * nothing may rely on the value being one.
   */
  doubted: boolean;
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
 * `setLimit`/`chooseWindow` (`limit`: the smallest literal `setLimit`), `bounded` when those bound
 * the read for PERF ({@link PERF_BOUND_ROWS}), `single` by `get()`, and `ordered` by
 * `orderBy`/`orderByDesc`/`ORDERBY`. `cut` is set past {@link MAX_FILTER_GROUPS}: the groups are not
 * read and no fragment is kept, only the conditions added beside the groups. `cutWildcard` is set when
 * a dropped group had a condition that matches inside its value ({@link isLeadingWildcard}).
 */
export interface Filter {
  groups: Condition[][][];
  unknown: boolean;
  cut?: boolean;
  cutWildcard?: boolean;
  fragments: string[];
  limit: number | undefined;
  limited: boolean;
  bounded: boolean;
  single: boolean;
  ordered: boolean;
}

/** OR-ed groups read of one filter, at most: past it the analyzer cannot read them (FIX-228). */
export const MAX_FILTER_GROUPS = 64;

/**
 * The rows a read may take and still count as bounded for PERF (B-272; OD-61 E1-B-272): a literal
 * `setLimit(n)` of at most this many, or a literal `chooseWindow(first, last)` whose last row is at
 * most this one, after a `setLimit` or `setNoCount` (without one, `query()` counts every row). It
 * stays only while the PERF corpus shows no false block (`test/analyzer/perf-corpus.test.js`).
 */
export const PERF_BOUND_ROWS = 10_000;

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
  /** The bindings whose every write is a GlideRecord-like value, and the `doubted` ones a tracker made to keep them has, in declaration order. */
  records(ctx: FinishContext): RecordUse[];
  /** True when the binding is used other than through its members. */
  escaped(binding: Binding): boolean;
  /** Where the binding is used other than through its members: the identifiers, and the objects of members by names the tracker cannot read. */
  escapesOf(binding: Binding): readonly AnyNode[];
  /** The arms (see {@link MemberUse.arms}) around a declarator or an assignment, and the function it is in. */
  writeAt(node: AnyNode): { arms: readonly AnyNode[]; fn: AnyNode } | undefined;
  /** The condition of an `addQuery(field, …)` call, read once for all the queries it filters. */
  conditionOf(call: CallExpression, ctx: ArgReader): Readonly<Condition>;
}

/**
 * `doubted`: `records()` also keeps a binding that may hold a record the value model does not rely
 * on (`mayBeOther`, the wrapper's helper's) beside any other value (FIX-142), and a write of the
 * helper in any form (helper-runs.ts) makes the record in place. Only for rules that report what such
 * a record does: no rule may let it vouch for anything.
 */
export function recordTracker(options: { doubted?: boolean } = {}): RecordTracker {
  const members = new Map<Binding, MemberUse[]>();
  const escapes = new Map<Binding, AnyNode[]>();
  const escape = (binding: Binding, node: AnyNode): void => {
    const list = escapes.get(binding) ?? [];
    list.push(node);
    escapes.set(binding, list);
  };
  const writes = new Map<AnyNode, { arms: AnyNode[]; fn: AnyNode }>();
  const conditions = new Map<CallExpression, Condition>();
  const conditionOf = (call: CallExpression, ctx: ArgReader): Condition => {
    let condition = conditions.get(call);
    if (!condition) conditions.set(call, (condition = fieldCondition(call, ctx)));
    return condition;
  };

  const rule: WalkRule = {
    name: "records",
    enter: {
      MemberExpression(node, ctx) {
        if (node.object.type !== "Identifier") return;
        const binding = ctx.binding(node.object);
        if (!binding) return;
        const name = staticPropertyName(node) ?? (node.computed ? ctx.values.stringOf(node.property) : undefined);
        if (name === undefined) escape(binding, node.object);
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
        escape(binding, node);
      },
    },
  };

  const membersOf = (binding: Binding): readonly MemberUse[] => members.get(binding) ?? [];

  let found: RecordUse[] | undefined;
  const records = (ctx: FinishContext): RecordUse[] => (found ??= findRecords(ctx));
  const findRecords = (ctx: FinishContext): RecordUse[] => {
    const out: RecordUse[] = [];
    for (const binding of ctx.scopes.bindings) {
      const uses = members.get(binding);
      if (!uses || binding.definitions.length === 0) continue;
      // A helper's record in doubt (FIX-141) is "a record or anything" (values.ts `orAnything`): kept
      // where the rules only report, and doubted, so that nothing relies on it.
      const value = orAnything(ctx.values.bindingValue(binding));
      const records = value.filter((v) => v.kind === "GR");
      const doubted = records.length < value.length;
      if (records.length === 0 || (doubted && !(options.doubted === true && records.some(mayBeOther)))) continue;
      const classes = new Set(records.map((v) => v.class));
      const tables = new Set(records.map((v) => v.table));
      const made = (expr: AnyNode): boolean =>
        isFreshRecord(expr, ctx.values, ctx) || (options.doubted === true && ((ctx.values.helperRun(unwrap(expr))?.helpers ?? 0) & TABLE_HELPER) !== 0);
      out.push({
        binding,
        cls: classes.size === 1 ? [...classes][0] : undefined,
        table: tables.size === 1 ? [...tables][0]! : null,
        fresh: binding.definitions.every((d) => d.value !== undefined && made(d.value)),
        members: uses,
        escapes: escapes.has(binding),
        // A record marked `handed` is kept as before, but vouches for nothing either (FIX-227, FIX-201).
        doubted: doubted || records.some(isHanded),
      });
    }
    return out;
  };

  return {
    rule,
    membersOf,
    records,
    escaped: (binding) => escapes.has(binding),
    escapesOf: (binding) => escapes.get(binding) ?? [],
    writeAt: (node) => writes.get(node),
    conditionOf,
  };
}

/** True for `new GlideRecord(…)` and `A4S.table(…)`: a record made in place. */
export function isFreshRecord(expr: AnyNode, values: Values, ctx: FinishContext): boolean {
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

/** The text index's own field: a search in it reads the index, whatever its operator (B-272). */
export const TEXT_INDEX_FIELD = "123TEXTQUERY321";

/**
 * The operators that match inside the value (B-272; OD-30 C2): an index on the field does not help,
 * so the database reads the table's rows until it has enough matches, whatever `setLimit` says.
 */
const LEADING_WILDCARDS: ReadonlySet<string> = new Set(["LIKE", "CONTAINS", "ENDSWITH", "NOT LIKE", "NOTLIKE", "DOES NOT CONTAIN", "MATCH_RGX"]);
export const isLeadingWildcard = (c: Condition): boolean => c.field !== TEXT_INDEX_FIELD && LEADING_WILDCARDS.has(c.operator.trim().toUpperCase());
/** Some condition of the groups matches inside its value. */
export const anyWildcard = (groups: Condition[][][]): boolean => groups.some((group) => group.some((clause) => clause.some(isLeadingWildcard)));

/** An encoded query as OR-ed groups of AND-ed clauses; undefined when it does not parse. */
function encodedGroups(query: string): Condition[][][] | undefined {
  const parsed = parseEncodedQuery(query);
  if (parsed.errors.length) return undefined;
  return parsed.groups.map((group) => {
    const clauses: Condition[][] = [];
    for (const term of group.terms) {
      const condition: Condition = {
        field: term.kind === "text" ? TEXT_INDEX_FIELD : term.kind === "condition" ? term.field?.name : undefined,
        operator: term.operator ?? "",
        ...((term.kind === "condition" || term.kind === "text") && !term.value?.trim() ? { empty: true } : {}),
      };
      if (term.or && clauses.length) clauses[clauses.length - 1]!.push(condition);
      else clauses.push([condition]);
    }
    return clauses;
  });
}

const noFilter = (): Filter => ({
  groups: [[]],
  unknown: false,
  fragments: [],
  limit: undefined,
  limited: false,
  bounded: false,
  single: false,
  ordered: false,
});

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
  else if (filter.groups.length * groups.length > MAX_FILTER_GROUPS) {
    filter.cut = true;
    if (anyWildcard(groups)) filter.cutWildcard = true;
  } else filter.groups = cross(filter.groups, groups);
}

/** Ends a filter under construction: every group has the conditions in `and`; past the bound they are all it holds. */
function closeFilter(filter: Filter, and: Condition[][]): Filter {
  if (filter.cut) {
    if (anyWildcard(filter.groups)) filter.cutWildcard = true;
    filter.groups = [[]];
    filter.fragments = [];
  }
  for (const group of filter.groups) group.push(...and);
  return filter;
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
  return closeFilter(filter, and);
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
        const clause = [tracker.conditionOf(call, ctx)];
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
  filter.bounded = boundedRead(uses);
  return closeFilter(filter, and);
}

/** `node` is a literal number of rows from 1 to {@link PERF_BOUND_ROWS}. */
export function isRowBound(node: AnyNode | undefined): boolean {
  return node?.type === "Literal" && typeof node.value === "number" && node.value >= 1 && node.value <= PERF_BOUND_ROWS;
}

/**
 * True when the record's `setLimit` and `chooseWindow` calls bound its first query for PERF
 * ({@link PERF_BOUND_ROWS}): every window is a literal within the bound, and either every `setLimit`
 * is too or each window comes after a `setLimit` or `setNoCount`. A call after the query in the
 * query's own function does not count; whether a call is in a branch is not judged, as the rest of
 * the filter is not. Linear in the members.
 */
function boundedRead(uses: readonly MemberUse[]): boolean {
  const calls = callsBeforeQuery(uses);
  const limits = calls("setLimit");
  const windows = calls("chooseWindow");
  if (limits.length === 0 && windows.length === 0) return false;
  const literal = windows.every((w) => {
    const [first, last, forceCount] = w.call!.arguments;
    // A third argument that may be true makes query() count every row again.
    return first?.type === "Literal" && typeof first.value === "number" && isRowBound(last) && (forceCount === undefined || isLiteral(forceCount, false));
  });
  if (!literal) return false;
  if (limits.length > 0 && limits.every((u) => isRowBound(u.call!.arguments[0]))) return true;
  if (windows.length === 0) return false;
  /** Where the first call that turns the count off ends, by function. */
  const uncounted = new Map<AnyNode, number>();
  // `setNoCount(false)` turns the count back on.
  for (const u of [...limits, ...calls("setNoCount").filter((u) => u.call!.arguments.length === 0 || isLiteral(u.call!.arguments[0], true))]) {
    uncounted.set(u.fn, Math.min(uncounted.get(u.fn) ?? Infinity, u.member.end));
  }
  // One in another function may run before the window.
  return windows.every((w) => {
    const own = uncounted.get(w.fn);
    return uncounted.size > (own === undefined ? 0 : 1) || (own !== undefined && own < w.member.end);
  });
}

/** The calls of a member by name, without those after the record's first query in the query's own function. */
function callsBeforeQuery(uses: readonly MemberUse[]): (name: string) => MemberUse[] {
  const query = uses.find((u) => u.call !== undefined && (u.name === "query" || u.name === "_query"));
  return (name) => uses.filter((u) => u.call !== undefined && u.name === name && !(query && u.fn === query.fn && u.member.end > query.member.end));
}

/** True when a limit or window, of any size, may apply to the record's first query (B-272). */
export function firstReadLimited(uses: readonly MemberUse[]): boolean {
  const calls = callsBeforeQuery(uses);
  return calls("setLimit").length > 0 || calls("chooseWindow").length > 0;
}

const isLiteral = (node: AnyNode | undefined, value: boolean): boolean => node?.type === "Literal" && node.value === value;

/** Combines two OR-ed group lists into one: (a ∨ b) ∧ (c ∨ d) = ac ∨ ad ∨ bc ∨ bd. The caller holds the bound. */
function cross(left: Condition[][][], right: Condition[][][]): Condition[][][] {
  const out: Condition[][][] = [];
  for (const l of left) for (const r of right) out.push([...l, ...r]);
  return out;
}

/**
 * Adds the `addOrCondition` alternatives of a condition whose value is used: chained
 * (`gr.addQuery(…).addOrCondition(…)`) or stored (`var qc = gr.addQuery(…); qc.addOrCondition(…)`).
 * False when the value is used in a way the analyzer cannot follow.
 */
function orAlternatives(use: MemberUse, clause: Condition[], tracker: RecordTracker, ctx: FinishContext, depth = 0): boolean {
  if (depth > MAX_STORED_CONDITIONS) return false;
  const follow = (name: string | undefined, call: CallExpression | undefined): boolean => {
    if (name === "addOrCondition" && call) clause.push(tracker.conditionOf(call, ctx));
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
export const composeRules = (name: string, parts: readonly WalkRule[]): WalkRule => ({ name, parts });

// ---------------------------------------------------------------------------------------
// Knowledge

/** A dot-walk resolved against the knowledge (src/knowledge/schema.ts `Schema.walk`). */
export type DotWalk = { ok: true } | { ok: false; at: number; segment: string; table: string; reason: "unknown-table" | "unknown-field" | "not-reference" };

/** What the correctness and performance rules ask of a knowledge build. */
export interface KnowledgeHooks {
  /** The proven row count of a table (B-272): the `row_counts` dataset of B-620, the only source (OD-61). */
  rowCount?: (table: string) => number | undefined;
  /** The parent of a table (tables.tsv). */
  parentOf?: (table: string) => string | undefined;
  /** True when `name` is a script include (script_includes.tsv). */
  isScriptInclude?: (name: string) => boolean;
  /** Follows `path` from `table` through reference fields (fields.tsv). */
  walkPath?: (table: string, path: readonly string[]) => DotWalk | undefined;
  /** Whether the table has a field of a script type (fields.tsv `internal_type`), its own or inherited: a code table (B-259). */
  hasScriptField?: (table: string) => ScriptFieldAnswer;
}

/**
 * The hooks of the knowledge build the CLI hands to the analyzer (B-315). A lookup that throws
 * answers "unknown", so the rule skips the check. Stale knowledge gives only the hierarchy: a
 * script include or a field added since discover must not turn into a finding. Only a table's
 * script field fails closed: where its fields cannot be read, the answer is "unread" (FIX-255).
 */
export function knowledgeHooks(knowledge: AnalyzerKnowledge): KnowledgeHooks {
  const schema = knowledge.schema as KnowledgeSchema &
    Partial<Pick<Schema, "walk" | "scriptIncludeNames">> & {
      /** B-620's row counts; no build has them yet. */
      rowCount?: (table: string) => number | undefined;
    };
  const safe = <T>(lookup: () => T): T | undefined => {
    try {
      return lookup();
    } catch {
      return undefined;
    }
  };
  const hooks: KnowledgeHooks = { parentOf: (table) => safe(() => schema.table(table)?.parent) || undefined };
  // A script field only raises a write to WRITE-CODE (tier X), so stale knowledge counts too (B-259).
  hooks.hasScriptField = (table) =>
    knowledge.fieldsUnread ? "unread" : (safe(() => schema.fields(table).some((field) => isScriptType(field.type))) ?? "unread");
  if (knowledge.stale) return hooks;
  const names = typeof schema.scriptIncludeNames === "function" ? safe(() => schema.scriptIncludeNames!()) : undefined;
  if (names) hooks.isScriptInclude = (name) => names.has(name) || names.has(`global.${name}`);
  const rowCount = schema.rowCount;
  if (typeof rowCount === "function") {
    hooks.rowCount = (table) => {
      const rows = safe(() => rowCount.call(schema, table));
      return typeof rows === "number" && Number.isFinite(rows) ? rows : undefined;
    };
  }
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
