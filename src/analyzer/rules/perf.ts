// Performance and blast-radius rules (reviews/07 §4.3, SAN-14) and the huge-table guard of
// ARCH-19. Pure: no I/O.
//
// All tier R: they warn (or inform), and the policy escalates PERF-UNBOUNDED-QUERY,
// PERF-HOT-TABLE-SCAN, PERF-NESTED-QUERY and PERF-GETROWCOUNT to a block on a protected
// instance (§5.3). Two block on their own: PERF-LONG-LOOP for a loop with no way out, and
// PERF-HUGE-TABLE for a query on a rotated or huge table (`syslog*`, `sys_audit`, `sysevent`,
// `sys_email`, `ecc_queue`) without a `sys_created_on` window; only `--allow-heavy` lets the
// latter through (never `--force` or a suppression comment).
//
// A query's filter is read flow-insensitively (records.ts). A filter the analyzer cannot
// read (a computed encoded query or field name) gives no PERF-UNBOUNDED-QUERY or
// PERF-HOT-TABLE-SCAN finding; PERF-HUGE-TABLE still blocks it unless a string in it names
// the window field, with medium confidence. A limited read without an order stops at its
// first rows, so it is no PERF-HOT-TABLE-SCAN either. With knowledge, a descendant of a hot
// table (incident of task) is hot too. The wrapper's `A4S.count(table, query)` is the
// GlideAggregate COUNT it runs, with `query` as its encoded query (B-253), so the table rules
// apply to it as to `new GlideAggregate(table)`. PERF-GR-IN-LOOP works by AST containment: a
// query after a loop is not in it. PERF-NONINDEXED-FILTER needs the `indexes` dataset of
// knowledge snapshot v2, which does not exist yet; it is not implemented.

import type { AnyNode, CallExpression, MemberExpression, Statement } from "../../../vendor/acorn/acorn.mjs";
import { HOT_TABLES, hotTable, matchesPattern } from "../api.js";
import { isFunction, staticPropertyName } from "../ast.js";
import hotTablesData from "../data/hot-tables.json" with { type: "json" };
import { HEAVY_RULE, type PolicyFinding, type RuleDef } from "../policy/prerun.js";
import type { Binding } from "../scope.js";
import type { Confidence, Position } from "../types.js";
import { aliasedGlobalName, globalName } from "../values.js";
import { describeLoop, type FinishContext, type LoopFrame, type WalkContext, type WalkRule } from "../walk.js";
import {
  composeRules,
  encodedQueryFilter,
  filterHolds,
  filterOf,
  isSelectiveOperator,
  recordTracker,
  stringFragments,
  unwrap,
  type Condition,
  type Filter,
  type KnowledgeHooks,
} from "./records.js";

/** The rules this module reports, for the policy's rule catalogue. */
export const PERF_RULES: readonly RuleDef[] = [
  { id: "PERF-UNBOUNDED-QUERY", tier: "R", suppressible: true },
  { id: "PERF-HOT-TABLE-SCAN", tier: "R", suppressible: true },
  // The user's consent is --allow-heavy on the command line, never a comment.
  { id: HEAVY_RULE, tier: "R", suppressible: false },
  { id: "PERF-GR-IN-LOOP", tier: "R", suppressible: true },
  { id: "PERF-NESTED-QUERY", tier: "R", suppressible: true },
  { id: "PERF-GETROWCOUNT", tier: "R", suppressible: true },
  { id: "PERF-COUNT-LOOP", tier: "R", suppressible: true },
  { id: "PERF-DOTWALK-IN-LOOP", tier: "R", suppressible: true },
  { id: "PERF-LARGE-LIMIT", tier: "R", suppressible: true },
  { id: "PERF-LONG-LOOP", tier: "R", suppressible: true },
  { id: "PERF-GS-SLEEP", tier: "R", suppressible: true },
];

export interface PerfRuleOptions extends Pick<KnowledgeHooks, "parentOf"> {
  /** The row count of a table (knowledge snapshot v2 `row_counts`, which builds do not have yet). */
  rowCount?: (table: string) => number | undefined;
}

/** A table with at least this many rows is large (reviews/07 §4.3). */
export const LARGE_TABLE_ROWS = 100_000;
/** A literal `setLimit` above this without `chooseWindow` paging is PERF-LARGE-LIMIT. */
export const LARGE_LIMIT = 10_000;
/** A `for` loop with more literal iterations than this is PERF-LONG-LOOP. */
export const LONG_LOOP_ITERATIONS = 100_000;
/** A query in a loop over at most this many rows (literal `setLimit` or bounds) is only info. */
export const SMALL_LOOP = 50;

// ---------------------------------------------------------------------------------------
// Huge tables (hot-tables.json `huge`, ARCH-19)

export interface HugeTable {
  readonly table: string;
  /** Filters that make a query selective without a window: every key of one set. */
  readonly keySets?: readonly (readonly string[])[];
  readonly verified: boolean;
}

export const HUGE_TABLES: readonly HugeTable[] = (hotTablesData as { huge: HugeTable[] }).huge;

/** The last sentence of a PERF-HUGE-TABLE fix; dropped on a protected instance, which refuses --allow-heavy (B-227). */
export const FULL_SCAN_CONSENT = "Only if the user asks for the full scan, rerun with --allow-heavy.";

/** The huge-table entry for `table`, if a query on it needs a time window. */
export function hugeTable(table: string): HugeTable | undefined {
  return HUGE_TABLES.find((e) => matchesPattern(e.table, table));
}

// ---------------------------------------------------------------------------------------

const RECORD_QUERY = new Set(["query", "_query"]);
const RECORD_FETCH = new Set(["query", "_query", "get", "_get"]);
/** GlideQuery calls that read rows. */
const GLIDE_QUERY_READS = new Set(["select", "selectOne", "get", "getBy", "count", "avg", "max", "min", "sum"]);
/** Array methods whose callback runs once per element. */
const ITERATION_METHODS = new Set(["forEach", "map", "filter", "some", "every", "reduce", "reduceRight", "find", "findIndex"]);

const positionOf = (node: AnyNode): Position => ({ line: node.loc!.start.line, column: node.loc!.start.column + 1 });

function sourceName(node: AnyNode): string {
  const n = unwrap(node);
  if (n.type === "Identifier") return n.name;
  if (n.type === "MemberExpression" && !n.computed && n.property.type === "Identifier") {
    const object = sourceName(n.object);
    return object === "" ? "" : `${object}.${n.property.name}`;
  }
  if (n.type === "NewExpression") return `new ${sourceName(n.callee)}(…)`;
  if (n.type === "CallExpression") {
    const callee = sourceName(n.callee);
    return callee === "" ? "" : `${callee}(…)`;
  }
  return "";
}

const conditionOn =
  (keys: readonly string[]) =>
  (c: Condition): boolean =>
    c.field !== undefined && keys.includes(c.field) && isSelectiveOperator(c.operator);

const isIdEquality = (c: Condition): boolean => c.field === "sys_id" && (c.operator === "=" || c.operator.toUpperCase() === "IN");

// A field name in a piece of an encoded query: field names are lower case, and the operator
// after them is upper case or a symbol (`sys_created_onRELATIVEGT@…`, `sys_created_on>…`).
const mentions = (fragments: readonly string[], key: string): boolean => fragments.some((f) => new RegExp(`(^|[^a-z0-9_.])${key}(?![a-z0-9_.])`).test(f));

interface Reported {
  rule: string;
  action: "block" | "warn" | "info";
  message: string;
  position: Position;
  fix?: string;
  confidence?: Confidence;
  unlock?: string;
}

/** A query site: a record's `query()`, a GlideQuery read or an `A4S.count(…)`, with its table and filter. */
interface QuerySite {
  what: string;
  table: string | null;
  filter: Filter;
  position: Position;
  aggregate: boolean;
  /** The filter is one encoded-query string (`A4S.count`): the fix names a condition, not addQuery. */
  encoded?: boolean;
}

/** The PERF-* rules, as one rule of the shared walk. */
export function perfRule(options: PerfRuleOptions = {}): WalkRule {
  const tracker = recordTracker();
  const reported = new Set<string>();
  /** Queries in loops, decided in `finish` (the setLimit of the loop's record may come later). */
  const inLoop: Array<{ position: Position; what: string; depth: number; driver?: Binding; small: boolean }> = [];
  const glideQueries: QuerySite[] = [];
  /** `A4S.count(table, query)`: a GlideAggregate COUNT with an encoded query (B-253). */
  const counts: QuerySite[] = [];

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
    if (r.unlock) finding.unlock = r.unlock;
    if (r.confidence) finding.confidence = r.confidence;
    ctx.report(finding);
  };

  const size = (table: string | null): "large" | "small" | "unknown" => {
    if (table === null) return "unknown";
    if (hotTable(table, options.parentOf) || hugeTable(table)) return "large";
    const rows = options.rowCount?.(table);
    if (rows !== undefined) return rows >= LARGE_TABLE_ROWS ? "large" : "small";
    return "unknown";
  };

  /** The loops a node runs in: loop statements plus callbacks of forEach-like calls. */
  const loopDepth = (ctx: WalkContext): number => {
    let depth = ctx.loops.length;
    const ancestors = ctx.ancestors;
    for (let i = 1; i < ancestors.length; i++) {
      const node = ancestors[i]!;
      const parent = ancestors[i - 1]!;
      if (!isFunction(node) || parent.type !== "CallExpression" || !parent.arguments.includes(node as never)) continue;
      const callee = unwrap(parent.callee);
      if (callee.type === "MemberExpression" && ITERATION_METHODS.has(staticPropertyName(callee) ?? "")) depth++;
    }
    return depth;
  };

  const isNextLoop = (frame: LoopFrame): boolean => frame.driverRole === "iterator" && (frame.driverMethod === "next" || frame.driverMethod === "_next");

  /** `gr.query()`, `gr.get(id)`, `el.getRefRecord()`, a GlideQuery read, `A4S.count(…)`: one database round trip. */
  const databaseRead = (node: CallExpression, ctx: WalkContext): string | undefined => {
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return undefined;
    const method = staticPropertyName(callee) ?? (callee.computed ? ctx.values.stringOf(callee.property) : undefined);
    if (method === undefined) return undefined;
    if (ctx.values.implicitAggregate(node)) return "A4S.count()";
    const object = unwrap(callee.object);
    const values = ctx.valueOf(object);
    const name = sourceName(object) || "the record";
    if (RECORD_FETCH.has(method) && values.some((v) => v.kind === "GR")) return `${name}.${method}()`;
    if (method === "getRefRecord" && values.some((v) => v.kind === "Element")) return `${name}.getRefRecord()`;
    if (GLIDE_QUERY_READS.has(method) && values.some((v) => v.kind === "GQ")) return `GlideQuery ${method}()`;
    return undefined;
  };

  const visitCall = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return;
    const method = staticPropertyName(callee);

    if (method === "sleep" && (globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes)) === "gs") {
      report(ctx, {
        rule: "PERF-GS-SLEEP",
        action: "warn",
        message: "gs.sleep() holds the instance's worker thread while it waits; the run gets slower and nothing else happens.",
        position: positionOf(callee.property),
        fix: "Remove gs.sleep().",
      });
    }

    const read = databaseRead(node, ctx);
    if (read !== undefined) {
      const depth = loopDepth(ctx);
      if (depth > 0) {
        const loops = ctx.loops;
        const frame = [...loops].reverse().find(isNextLoop);
        const counted = loops[loops.length - 1];
        const small = depth === 1 && counted?.bounds !== undefined && counted.bounds.iterations <= SMALL_LOOP;
        inLoop.push({ position: positionOf(callee.property), what: read, depth, ...(frame?.driver ? { driver: frame.driver } : {}), small });
      }
    }

    if (method !== undefined && GLIDE_QUERY_READS.has(method) && ctx.valueOf(callee.object).some((v) => v.kind === "GQ")) {
      const site = glideQuerySite(node, method, ctx);
      if (site) glideQueries.push(site);
    }

    const count = ctx.values.implicitAggregate(node);
    if (count) {
      const tables = new Set(count.record.map((v) => (v.kind === "GR" ? v.table : null)));
      counts.push({
        what: "A4S.count()",
        table: tables.size === 1 ? [...tables][0]! : null,
        filter: encodedQueryFilter(count.query, ctx),
        position: positionOf(callee.property),
        aggregate: true,
        encoded: true,
      });
    }
  };

  /** `gr.caller_id.manager.name` in a next() loop: one extra query per row per reference hop. */
  const visitMember = (node: MemberExpression, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if (parent?.type === "MemberExpression" && parent.object === node) return;
    if (!ctx.loops.some(isNextLoop)) return;
    const called = parent?.type === "CallExpression" && parent.callee === node;
    for (const value of ctx.valueOf(node)) {
      if (value.kind !== "Element") continue;
      const path = called ? value.path.slice(0, -1) : value.path;
      if (path.length < 3) continue;
      report(ctx, {
        rule: "PERF-DOTWALK-IN-LOOP",
        action: "info",
        message: `${sourceName(node) || path.join(".")} walks ${path.length - 1} references on every row of the loop; each hop may be one more query per row.`,
        position: positionOf(node),
        fix: "Query the referenced table once for all rows, or read only the reference's sys_id with getValue().",
      });
      return;
    }
  };

  const visitLoop = (node: AnyNode, ctx: WalkContext): void => {
    if (node.type !== "ForStatement" && node.type !== "WhileStatement" && node.type !== "DoWhileStatement") return;
    const position = positionOf(node);
    if (node.type === "ForStatement") {
      const frame = describeLoop(node, ctx.scopes, ctx.fn);
      if (frame.bounds && frame.bounds.iterations > LONG_LOOP_ITERATIONS) {
        report(ctx, {
          rule: "PERF-LONG-LOOP",
          action: "warn",
          message: `This loop runs ${frame.bounds.iterations} times; a background script that long blocks a worker thread and may hit the transaction quota.`,
          position,
          fix: "Work in batches of at most 10000 and run again for the next batch.",
        });
      }
    }
    const test = node.test;
    if ((test === null || test === undefined || isTruthyLiteral(test)) && !hasExit(node.body, labelOf(ctx))) {
      report(ctx, {
        rule: "PERF-LONG-LOOP",
        action: "block",
        message: "This loop has no reachable break, return or throw: it never ends, and the script holds a worker thread until the transaction is cancelled.",
        position,
        fix: "Give the loop a condition that becomes false, or a break.",
      });
    }
    countLoop(node, ctx);
  };

  /** `while (gr.next()) { n++; }`: the rows are fetched only to be counted. */
  const countLoop = (node: AnyNode, ctx: WalkContext): void => {
    if (node.type !== "WhileStatement" && node.type !== "ForStatement" && node.type !== "DoWhileStatement") return;
    const test = node.test;
    if (!test || test.type !== "CallExpression" || test.callee.type !== "MemberExpression") return;
    if (!["next", "_next"].includes(staticPropertyName(test.callee) ?? "")) return;
    if (!ctx.valueOf(test.callee.object).every((v) => v.kind === "GR" && v.class !== "GlideAggregate")) return;
    const body: Statement[] = node.body.type === "BlockStatement" ? node.body.body : [node.body];
    if (body.length === 0 || !body.every(isCounterStep)) return;
    report(ctx, {
      rule: "PERF-COUNT-LOOP",
      action: "info",
      message: "This loop reads every row only to count it.",
      position: positionOf(node),
      fix: "Count in the database: new GlideAggregate(table), addAggregate('COUNT'), then getAggregate('COUNT').",
    });
  };

  const finish = (ctx: FinishContext): void => {
    const records = tracker.records(ctx);
    const byBinding = new Map(records.map((r) => [r.binding, r]));

    for (const q of inLoop) {
      if (q.depth >= 2) {
        report(ctx, {
          rule: "PERF-NESTED-QUERY",
          action: "warn",
          message: `${q.what} runs inside ${q.depth} nested loops: the query count is the product of their row counts.`,
          position: q.position,
          fix: "Read the inner rows once with one query (an IN list of the outer sys_ids, or a GlideAggregate), then join them in a map.",
        });
        continue;
      }
      const outer = q.driver ? byBinding.get(q.driver) : undefined;
      const limit = outer ? filterOf(outer, tracker, ctx).limit : undefined;
      const small = q.small || (limit !== undefined && limit <= SMALL_LOOP);
      report(ctx, {
        rule: "PERF-GR-IN-LOOP",
        action: small ? "info" : "warn",
        message: `${q.what} runs once per iteration of the loop: one database query per row.`,
        position: q.position,
        fix: "Query once before the loop (an IN list of the ids, or a GlideAggregate) and look the rows up in a map.",
      });
    }

    for (const record of records) {
      const query = record.members.find((m) => m.call && m.name !== undefined && RECORD_QUERY.has(m.name));
      if (query) {
        const site: QuerySite = {
          what: `${record.binding.name}.${query.name}()`,
          table: record.table,
          filter: filterOf(record, tracker, ctx),
          position: positionOf(query.member.property),
          aggregate: record.cls === "GlideAggregate",
        };
        const loops = record.members.some((m) => m.loopTest && (m.name === "next" || m.name === "_next"));
        if (!tableRules(site, ctx) && loops && !site.aggregate && record.cls !== undefined) unboundedQuery(site, ctx);
      }
      for (const use of record.members) {
        if (use.name === "getRowCount" && use.call && record.cls !== undefined && record.cls !== "GlideAggregate") {
          const kind = size(record.table);
          report(ctx, {
            rule: "PERF-GETROWCOUNT",
            action: kind === "small" ? "info" : "warn",
            message: `${record.binding.name}.getRowCount() fetches every matching row of ${record.table ?? "the table"} to count them${kind === "large" ? ", a large table" : ""}.`,
            position: positionOf(use.member.property),
            fix: "Count with GlideAggregate: addAggregate('COUNT'), query(), next(), getAggregate('COUNT').",
          });
        }
        if (use.name === "setLimit" && use.call) {
          const arg = use.call.arguments[0];
          const n = arg?.type === "Literal" && typeof arg.value === "number" ? arg.value : undefined;
          if (n !== undefined && n > LARGE_LIMIT && !record.members.some((m) => m.name === "chooseWindow")) {
            report(ctx, {
              rule: "PERF-LARGE-LIMIT",
              action: "info",
              message: `setLimit(${n}) reads up to ${n} rows in one run.`,
              position: positionOf(use.member.property),
              fix: "Page with chooseWindow(start, end) and write big results with --out, or aggregate.",
            });
          }
        }
      }
    }

    for (const site of glideQueries) tableRules(site, ctx);
    for (const site of counts) tableRules(site, ctx);
  };

  /** PERF-HUGE-TABLE, else PERF-HOT-TABLE-SCAN; true when one fired. */
  const tableRules = (site: QuerySite, ctx: FinishContext): boolean => {
    if (site.table === null || site.filter.single || filterHolds(site.filter, isIdEquality)) return false;
    const { filter, table } = site;
    const window = conditionOn(HOT_TABLES.rangeKeys);
    const huge = hugeTable(table);
    if (huge) {
      const keySets = huge.keySets ?? [];
      const selective = filterHolds(filter, window) || keySets.some((set) => set.every((key) => filterHolds(filter, conditionOn([key]))));
      const named = filter.unknown && [...HOT_TABLES.rangeKeys, ...keySets.flat()].some((key) => mentions(filter.fragments, key));
      if (selective || named) return false;
      const keys = keySets.map((set) => set.join(" and ")).join(" or ");
      const example = site.encoded
        ? " to the query, e.g. sys_created_on>=javascript:gs.hoursAgoStart(1)"
        : ", e.g. addQuery('sys_created_on', '>=', gs.hoursAgoStart(1))";
      report(ctx, {
        rule: HEAVY_RULE,
        action: "block",
        message:
          `${site.what} reads ${table}, a rotated or huge table, without a sys_created_on window${keys ? ` or a filter on ${keys}` : ""}: ` +
          `it scans the whole table and can stall a node.${filter.unknown ? " The analyzer cannot read the whole filter." : ""}`,
        position: site.position,
        fix: `Add a time window${example}${keys ? `, or filter on ${keys}` : ""}. ` + FULL_SCAN_CONSENT,
        unlock: "--allow-heavy",
        ...(filter.unknown ? { confidence: "medium" as const } : {}),
      });
      return true;
    }
    const hot = hotTable(table, options.parentOf);
    // A limited, unordered read stops at its first rows: the database does not scan the table.
    if (!hot || filter.unknown || (filter.limited && !filter.ordered && !site.aggregate)) return false;
    if (filterHolds(filter, conditionOn([...hot.selectiveKeys, ...HOT_TABLES.rangeKeys]))) return false;
    report(ctx, {
      rule: "PERF-HOT-TABLE-SCAN",
      action: "warn",
      message: `${site.what} filters ${table}, a large table, on none of its selective fields (${hot.selectiveKeys.join(", ")}) and has no sys_created_on range: the database scans the table.`,
      position: site.position,
      fix: `Filter on ${hot.selectiveKeys[0] ?? "sys_id"} or add a sys_created_on range.`,
    });
    return true;
  };

  const unboundedQuery = (site: QuerySite, ctx: FinishContext): void => {
    const { filter } = site;
    if (filter.limited || filter.single || filter.unknown) return;
    if (filterHolds(filter, (c) => (c.field === "sys_id" || c.field === "number") && (c.operator === "=" || c.operator.toUpperCase() === "IN"))) return;
    const large = size(site.table) === "large";
    report(ctx, {
      rule: "PERF-UNBOUNDED-QUERY",
      action: "warn",
      message: `${site.what} reads every matching row of ${site.table ?? "the table"}${large ? ", a large table," : ""} with no setLimit().`,
      position: site.position,
      fix: "Add setLimit(n) before query(), or count with GlideAggregate.",
    });
  };

  const own: WalkRule = {
    name: "perf",
    enter: {
      CallExpression: visitCall,
      MemberExpression: visitMember,
      ForStatement: visitLoop,
      WhileStatement: visitLoop,
      DoWhileStatement: visitLoop,
    },
    finish,
  };
  return composeRules("perf", [tracker.rule, own]);
}

/** The table and filter of a GlideQuery read, from its call chain (`new GlideQuery(t).where(…).select()`). */
function glideQuerySite(node: CallExpression, method: string, ctx: WalkContext): QuerySite | undefined {
  const links: Array<{ name: string; call: CallExpression }> = [{ name: method, call: node }];
  let current: AnyNode = unwrap((node.callee as MemberExpression).object);
  for (let hops = 0; hops < 50; hops++) {
    if (current.type === "CallExpression") {
      const callee = unwrap(current.callee);
      if (callee.type !== "MemberExpression") return undefined;
      const name = staticPropertyName(callee);
      if (name === undefined) return undefined;
      links.push({ name, call: current });
      current = unwrap(callee.object);
      continue;
    }
    if (current.type === "Identifier") {
      const binding = ctx.binding(current);
      const definition = binding?.definitions.length === 1 ? binding.definitions[0] : undefined;
      if (!definition?.value) return undefined;
      current = unwrap(definition.value);
      continue;
    }
    break;
  }
  if (current.type !== "NewExpression") return undefined;
  const value = ctx.valueOf(current).find((v) => v.kind === "GQ");
  if (!value || value.kind !== "GQ") return undefined;
  const filter: Filter = { groups: [[]], unknown: false, fragments: [], limit: undefined, limited: false, single: false, ordered: false };
  const and: Condition[][] = [];
  for (const { name, call } of links) {
    const field = call.arguments[0] && call.arguments[0].type !== "SpreadElement" ? ctx.values.stringOf(call.arguments[0]) : undefined;
    if (name === "where" || name === "whereNull" || name === "whereNotNull") {
      const operator =
        name === "whereNull"
          ? "ISEMPTY"
          : name === "whereNotNull"
            ? "ISNOTEMPTY"
            : call.arguments.length > 2
              ? (ctx.values.stringOf(call.arguments[1] as AnyNode) ?? "?")
              : "=";
      if (field === undefined) {
        filter.unknown = true;
        if (call.arguments[0]) filter.fragments.push(...stringFragments(call.arguments[0]));
      }
      and.push([{ field: field === undefined ? undefined : field, operator }]);
    } else if (name.startsWith("orWhere")) {
      filter.unknown = true;
    } else if (name === "limit") filter.limited = true;
    else if (name === "orderBy" || name === "orderByDesc") filter.ordered = true;
    else if (name === "get" || name === "getBy") filter.single = true;
  }
  filter.groups[0]!.push(...and);
  return { what: `GlideQuery ${method}()`, table: value.table, filter, position: positionOf((node.callee as MemberExpression).property), aggregate: false };
}

function isTruthyLiteral(node: AnyNode): boolean {
  return node.type === "Literal" && Boolean(node.value) && node.regex === undefined;
}

function labelOf(ctx: WalkContext): string | undefined {
  const parent = ctx.parent;
  return parent?.type === "LabeledStatement" ? parent.label.name : undefined;
}

/** True when `body` can leave its loop: a break to it, a return or a throw (not inside a nested function). */
function hasExit(body: AnyNode, label: string | undefined): boolean {
  const labels = new Set<string>();
  const visit = (node: AnyNode, depth: number): boolean => {
    if (isFunction(node)) return false;
    switch (node.type) {
      case "ReturnStatement":
      case "ThrowStatement":
        return true;
      case "BreakStatement":
        if (!node.label) return depth === 0;
        return node.label.name === label || !labels.has(node.label.name);
      case "LabeledStatement": {
        labels.add(node.label.name);
        const exits = visit(node.body, depth);
        labels.delete(node.label.name);
        return exits;
      }
    }
    const nested =
      node.type === "ForStatement" ||
      node.type === "ForInStatement" ||
      node.type === "ForOfStatement" ||
      node.type === "WhileStatement" ||
      node.type === "DoWhileStatement" ||
      node.type === "SwitchStatement";
    for (const value of Object.values(node)) {
      const children = Array.isArray(value) ? value : [value];
      for (const child of children) {
        if (
          child &&
          typeof child === "object" &&
          typeof (child as AnyNode).type === "string" &&
          (child as AnyNode) !== node &&
          visit(child as AnyNode, nested ? depth + 1 : depth)
        )
          return true;
      }
    }
    return false;
  };
  return visit(body, 0);
}

function isCounterStep(statement: Statement): boolean {
  if (statement.type !== "ExpressionStatement") return false;
  const e = statement.expression;
  if (e.type === "UpdateExpression") return e.argument.type === "Identifier";
  return (
    e.type === "AssignmentExpression" &&
    (e.operator === "+=" || e.operator === "-=") &&
    e.left.type === "Identifier" &&
    e.right.type === "Literal" &&
    typeof e.right.value === "number"
  );
}
