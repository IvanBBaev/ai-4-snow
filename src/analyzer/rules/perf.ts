// Performance and blast-radius rules (reviews/07 §4.3, SAN-14) and the huge-table guard of
// ARCH-19. Pure: no I/O.
//
// All tier R: they warn (or inform), and the policy escalates PERF-UNBOUNDED-QUERY,
// PERF-HOT-TABLE-SCAN, PERF-NESTED-QUERY and PERF-GETROWCOUNT to a block on a protected
// instance (§5.3). Two block on their own: PERF-LONG-LOOP for a loop with no way out, and
// PERF-HUGE-TABLE for a query on a rotated or huge table (`syslog*`, `sys_audit`, `sysevent`,
// `sys_email`, `ecc_queue`) without a `sys_created_on` window, a lower bound in every alternative
// of its filter (FIX-128); only `--allow-heavy` lets the latter through (never `--force` or a
// suppression comment).
//
// A query's filter is read flow-insensitively (records.ts), except for PERF-HUGE-TABLE, which
// judges each query of a record on its own (FIX-006): the conditions added since the last write
// of the variable that reaches the query, before the query and on its path, a query in a
// function placed at the function's calls (runs.ts); a condition left out lowers the finding's
// confidence to medium. Its tables are the literal huge tables the
// constructor's argument can take (table-args.ts). A filter the analyzer cannot read (a computed encoded query or field name)
// gives no PERF-UNBOUNDED-QUERY or PERF-HOT-TABLE-SCAN finding; PERF-HUGE-TABLE still blocks it
// unless a string in it names a lower bound on the window field, with medium confidence. A
// script that does not parse gets PERF-HUGE-TABLE from the fallback scan
// (`hugeTableTextFinding`). A read without an order that a literal limit or window of at most
// PERF_BOUND_ROWS rows bounds (records.ts; B-272, OD-61) stops at its first rows, so it is no
// PERF-HOT-TABLE-SCAN either, unless a condition of it matches inside the value (LIKE, CONTAINS,
// ENDSWITH, …), which reads the table whatever the limit; no limit bounds an aggregate or
// a bulk write (`updateMultiple()`, `deleteMultiple()`), which PERF-HUGE-TABLE and
// PERF-HOT-TABLE-SCAN judge as they judge a query (FIX-027). PERF-GETROWCOUNT exempts what
// PERF-UNBOUNDED-QUERY does, except a filter the analyzer cannot read. PERF-HOT-TABLE-SCAN, and a
// PERF-UNBOUNDED-QUERY on a limit that bounds nothing,
// block on a protected instance only where the knowledge proves more than PROVEN_SCAN_ROWS rows;
// elsewhere they are marked `unproven` and warn. With knowledge, a descendant of a hot
// table (incident of task) is hot too. The wrapper's `A4S.count(table, query)` is the
// GlideAggregate COUNT it runs, with `query` as its encoded query (B-253), so the table rules
// apply to it as to `new GlideAggregate(table)`. PERF-GR-IN-LOOP works by AST containment: a
// query after a loop is not in it. PERF-NONINDEXED-FILTER needs the `indexes` dataset of
// knowledge snapshot v2, which does not exist yet; it is not implemented.

import type { AnyNode, CallExpression, MemberExpression, NewExpression, Statement } from "../../../vendor/acorn/acorn.mjs";
import { HOT_TABLES, hotTable, matchesTable } from "../api.js";
import { calledMember, isFunction, staticPropertyName, type CallNode } from "../ast.js";
import hotTablesData from "../data/hot-tables.json" with { type: "json" };
import { ENCODED_QUERY_OPERATORS } from "../encoded-query.js";
import { TABLE_HELPER } from "../helper-runs.js";
import { HEAVY_RULE, type PolicyFinding, type RuleDef } from "../policy/prerun.js";
import type { Binding, Definition } from "../scope.js";
import type { Source } from "../source.js";
import type { Confidence, Finding, Position } from "../types.js";
import { aliasedGlobalName, globalName, isMany, type AbstractValue, type ImplicitAggregate } from "../values.js";
import { describeLoop, type FinishContext, type LoopFrame, type WalkContext, type WalkRule } from "../walk.js";
import {
  composeRules,
  encodedQueryFilter,
  filterHolds,
  filterOf,
  firstReadLimited,
  MAX_FILTER_GROUPS,
  isSelectiveOperator,
  emptyValue,
  isRowBound,
  PERF_BOUND_ROWS,
  recordTracker,
  TEXT_INDEX_FIELD,
  anyWildcard,
  isLeadingWildcard,
  UNKNOWN_OPERAND,
  unwrap,
  type Condition,
  type Filter,
  type KnowledgeHooks,
  type MemberUse,
  type RecordTracker,
  type RecordUse,
} from "./records.js";
import { MAX_RUN_POINTS, runs, type RunPoint, type Runs } from "./runs.js";
import { tableArgs, type TableArgs } from "./table-args.js";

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

/** `rowCount` is the knowledge's `row_counts` (B-620), which builds do not have yet. */
export interface PerfRuleOptions extends Pick<KnowledgeHooks, "parentOf" | "rowCount"> {
  /** The script is sent unwrapped (`--raw`): its top-level functions are globals (runs.ts). */
  raw?: boolean;
  /** The record tracker that another rule of the same walk runs; one of its own by default. */
  tracker?: RecordTracker;
  /** `SN_PERF_ALLOW` (B-273): `table:field` names a person says are indexed; each is a selective field of that table alone. */
  indexed?: readonly string[];
}

/** A table with at least this many rows is large (reviews/07 §4.3). */
export const LARGE_TABLE_ROWS = 100_000;
/**
 * A scan of a table proven to have more rows than this blocks on a protected instance (OD-30 C2 as
 * OD-61 amends it); medium confidence until the counts are verified (B-139, B-620).
 */
export const PROVEN_SCAN_ROWS = 1_000_000;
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

/**
 * The sentences of a PERF-HUGE-TABLE fix on the cleanup case (FIX-128; OD-75 E15-Q3), with `slice`
 * written as the query is: a bound that keeps the older rows is no window, so a script that goes
 * through them reads them in slices, each with a lower bound. They name no flag, as a protected
 * instance keeps them.
 */
const olderRows = (slice: string): string =>
  "A window needs a lower bound in every alternative: a bound that keeps the older rows (<, <=, RELATIVELT, RELATIVELE) is none. " +
  `To go through older rows, as a cleanup does, read them in slices, each with a lower bound, e.g. ${slice}.`;

/**
 * The sentence of a PERF-HUGE-TABLE fix on a GlideQuery chain with an orWhere (FIX-128): each
 * orWhere counts as an alternative of every condition of its chain, so the way out is a nested
 * query, which the analyzer reads as one condition. It names no flag.
 */
const NESTED_OR_WHERE =
  "Each orWhere counts as an alternative of every condition of its chain, so a lower bound in an earlier where does not cover it: " +
  "put the OR-ed pair in a nested GlideQuery inside where, e.g. where(new GlideQuery().where(…).orWhere(…)), which the analyzer reads as one condition.";

/**
 * The table of a read whose variable may hold more records or queries than the analyzer keeps
 * (values.ts `MAX_CROWD`): it counts as a huge one, whose filter the analyzer cannot read (FIX-242).
 * No table has this name.
 */
const ANY_TABLE = "\u0000any";
const ANY_HUGE_TABLE: HugeTable = { table: ANY_TABLE, verified: false };

/** The huge-table entry for `table`, if a query on it needs a time window. */
export function hugeTable(table: string): HugeTable | undefined {
  if (table === ANY_TABLE) return ANY_HUGE_TABLE;
  const name = table.trim();
  return HUGE_TABLES.find((e) => matchesTable(e.table, name));
}

const isHuge = (table: string): boolean => hugeTable(table) !== undefined;

/**
 * Queries of one variable whose filters PERF-HUGE-TABLE reads one by one (FIX-006). Past it, a
 * query on a huge table counts as one whose filter the analyzer cannot read: it blocks with
 * medium confidence (fail closed), and the cost stays linear in the script.
 */
export const MAX_QUERIES_PER_RECORD = 64;

/**
 * PERF-HUGE-TABLE for a script the analyzer cannot parse (FIX-006): a string literal that is a huge
 * table's name blocks, with medium confidence, unless each query on that table has a time window
 * the text scan can tie to it (FIX-125, scan-windows.ts). `literals` are the script's string
 * literals in source order, with the offsets of each; `windows` gives the test, and is asked only
 * when a literal names such a table.
 */
export function hugeTableTextFinding<L extends { start: number; end: number; value: string }>(
  source: Source,
  literals: readonly L[],
  windows: () => (literal: L) => boolean,
): Finding | undefined {
  const named = literals.filter((literal) => /^[A-Za-z0-9_]+$/.test(literal.value.trim()) && hugeTable(literal.value) !== undefined);
  if (named.length === 0) return undefined;
  const isWindowed = windows();
  const hit = named.find((literal) => !isWindowed(literal));
  if (!hit) return undefined;
  const { line, column } = source.positionAt(hit.start);
  return {
    rule: HEAVY_RULE,
    action: "block",
    resolve: "fix",
    line,
    column,
    snippet: source.snippet(line, column),
    message:
      `The script names ${hit.value}, a rotated or huge table, and the text scan can tie no sys_created_on window to each query on it: one without scans the whole table ` +
      "and can stall a node. The script does not parse, so a text scan found this; fix the syntax for an exact check.",
    fix:
      "Keep the record in a variable of its own and add the time window right below it, in a statement of its own, with its field and operator written there, " +
      "e.g. gr.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1)); " +
      "or fix the syntax, so the analyzer reads the query instead of the text. " +
      `${olderRows("gr.addQuery('sys_created_on', '>=', start) and gr.addQuery('sys_created_on', '<', end)")} ${FULL_SCAN_CONSENT}`,
    unlock: "--allow-heavy",
    confidence: "medium",
  };
}

// ---------------------------------------------------------------------------------------

const RECORD_QUERY = new Set(["query", "_query"]);
const RECORD_GET = new Set(["get", "_get"]);
const RECORD_FETCH = new Set(["query", "_query", "get", "_get"]);
/**
 * Writes, of a GlideRecord and of a GlideQuery, that run their own query over the rows of the filter
 * (FIX-027). No limit or window bounds them.
 */
const BULK_WRITES: ReadonlySet<string> = new Set(["updateMultiple", "deleteMultiple"]);
/** The record methods that PERF-HUGE-TABLE judges as a query. */
const RECORD_SITES: ReadonlySet<string> = new Set([...RECORD_QUERY, ...BULK_WRITES]);
/** Record methods that add a condition to the record's next query. */
const CONDITION_METHODS = new Set(["addQuery", "addEncodedQuery", "addNullQuery", "addNotNullQuery", "addActiveQuery", "addInactiveQuery"]);
/** GlideQuery calls that read rows. */
export const GLIDE_QUERY_READS: ReadonlySet<string> = new Set(["select", "selectOne", "get", "getBy", "count", "avg", "max", "min", "sum"]);
/** The GlideQuery reads that aggregate: no limit bounds the rows they read (B-272). */
const GLIDE_QUERY_AGGREGATES: ReadonlySet<string> = new Set(["count", "avg", "max", "min", "sum"]);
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

/** A search in the text index for some text: an empty one is not known to filter anything. */
const isTextSearch = (c: Condition): boolean => c.field === TEXT_INDEX_FIELD && isSelectiveOperator(c.operator) && c.empty !== true;
/** Some condition of the filter matches inside its value, those of the groups dropped past the bound included. */
const hasLeadingWildcard = (filter: Filter): boolean => filter.cutWildcard === true || anyWildcard(filter.groups);

const conditionOn =
  (keys: readonly string[]) =>
  (c: Condition): boolean =>
    c.field !== undefined && keys.includes(c.field) && isSelectiveOperator(c.operator) && !isLeadingWildcard(c);

/** What bounds a read, for the fixes (OD-61 E1-B-272). */
const BOUND_FORMS = `a literal setLimit(n) of at most ${PERF_BOUND_ROWS}, or setNoCount() and then a literal chooseWindow(first, last) that ends by row ${PERF_BOUND_ROWS}`;

/**
 * The operators that give a huge table's time window its lower bound (FIX-006, FIX-128; OD-75
 * E15-Q3): a comparison of the field with a value that keeps no row older than some point. An
 * upper bound alone (`<`, `<=`, `RELATIVELT`, `RELATIVELE`) keeps every older row, so it is no
 * window, and neither is `RELATIVEEE`: no source in the repository says that it names one bounded
 * period. Any other operator bounds nothing: one the analyzer cannot read (`?`) or does not know,
 * a pattern (`LIKE`, `STARTSWITH`, `ENDSWITH`), a part of a date (`DATEPART`), a change
 * (`CHANGESFROM`), `DYNAMIC`, `INSTANCEOF`, and a comparison of two fields of the row (`SAMEAS`,
 * `GT_FIELD`, `MORETHAN`, …). How far back a lower bound reaches is not judged.
 */
const LOWER_BOUNDS: ReadonlySet<string> = new Set(["=", ">", ">=", "IN", "BETWEEN", "ON", "RELATIVEGT", "RELATIVEGE"]);
/** A key (`huge.keySets`) picks rows only by `=` or `IN`; a range on it bounds nothing. */
const KEY_OPERATORS: ReadonlySet<string> = new Set(["=", "IN"]);
/** `operator` is one of `operators`, by default a window's lower bounds. As written: whether the platform reads a lower-case operator is not known (fail closed). */
export const boundsRows = (operator: string, operators: ReadonlySet<string> = LOWER_BOUNDS): boolean => operators.has(operator);

/** A condition that bounds a huge table's rows on one of `keys`, with a value. */
const boundOn =
  (keys: readonly string[], operators: ReadonlySet<string>) =>
  (c: Condition): boolean =>
    c.field !== undefined && keys.includes(c.field) && boundsRows(c.operator, operators) && c.empty !== true;

/**
 * What PERF-UNBOUNDED-QUERY and PERF-GETROWCOUNT exempt: a limit, on a large table one that bounds the
 * read, one row, and a sys_id or number (with `valued`, only one whose value is not known to be none).
 */
const exempt = (filter: Filter, large: boolean, valued = false): boolean =>
  (large ? filter.bounded : filter.limited) ||
  filter.single ||
  filterHolds(
    filter,
    (c) => (c.field === "sys_id" || c.field === "number") && (c.operator === "=" || c.operator.toUpperCase() === "IN") && !(valued && c.empty === true),
  );

/** `filter` as a bulk write runs it: no limit or window bounds it. */
const unlimited = (filter: Filter): Filter => ({ ...filter, limit: undefined, limited: false, bounded: false });

const isIdEquality = (c: Condition): boolean => c.field === "sys_id" && (c.operator === "=" || c.operator.toUpperCase() === "IN");

// A condition on a field in an encoded query built at run time (FIX-006; `stringFragments` in
// records.ts gives each expression as one string, an operand the analyzer does not know as
// UNKNOWN_OPERAND, which is taken as a value): the field name at the start of the query or right
// after a `^` that ends a term (an odd run of carets: `^^` is an escaped caret in a value), then
// an operator of the set, for the window a lower bound (`sys_created_onRELATIVEGT@…`,
// `^sys_created_on>…`; FIX-128), and a next condition term (past ORDERBY and GROUPBY ones) that
// does not start with `OR` (an alternative of the window) or `NQ`. A name
// anywhere else (after ORDERBY, ORDERBYDESC, GROUPBY or `^OR`, inside a value, after an unknown
// operand), or with no operator after it, is no condition. The operator is the longest one
// there (`INSTANCEOF` is no `IN`), and a value must follow it: not `^`, the end, or a second `=`.
const OPERATORS_LONGEST_FIRST = [...ENCODED_QUERY_OPERATORS].sort((a, b) => b.length - a.length);
/** A term separator: a caret that ends an odd run of carets. */
const TERM_START = "(?:^|(?<!\\^)(?:\\^\\^)*\\^)";
// A filter names no window at all when it holds `^NQ` (another OR-ed query may have none), when
// `^OR`, `^NQ` or a split of them (`^`, `^O`, `^N`) comes before an unknown operand or ends it,
// when `NQ`/`OR` follows one, or when an unknown operand stands where a term starts (it may hold
// `^NQ` itself).
const ALTERNATIVE = new RegExp(`(?:^|\\^)NQ|${UNKNOWN_OPERAND}(?:NQ|OR)|${TERM_START}(?:OR?|NQ?)?(?:${UNKNOWN_OPERAND}|$)`);
/** True when an encoded query may add an alternative to the conditions beside it: `^NQ`, a start with `OR`, or a part the analyzer does not know where a term starts. */
export const mayAddAlternative = (query: string): boolean => ALTERNATIVE.test(query) || /^\^?OR(?!DERBY)/.test(query);
/** The offset where the term after the one at `from` starts, if any. */
function nextTerm(text: string, from: number): number | undefined {
  for (let i = text.indexOf("^", from); i >= 0; i = text.indexOf("^", i)) {
    let end = i;
    while (text[end] === "^") end++;
    if ((end - i) % 2 === 1) return end;
    i = end;
  }
  return undefined;
}
const mentions = (fragments: readonly string[], key: string, operators: ReadonlySet<string> = LOWER_BOUNDS): boolean => {
  if (fragments.some((f) => ALTERNATIVE.test(f))) return false;
  const term = new RegExp(`${TERM_START}${key}`, "g");
  return fragments.some((f) =>
    [...f.matchAll(term)].some((match) => {
      const at = match.index + match[0].length;
      const operator = OPERATORS_LONGEST_FIRST.find((op) => f.startsWith(op, at));
      if (operator === undefined || !boundsRows(operator, operators)) return false;
      const value = f[at + operator.length];
      if (value === undefined || value === "^" || value === "=") return false;
      // An ORDERBY or GROUPBY term is no condition: the next condition term decides.
      let next = nextTerm(f, match.index + match[0].length);
      while (next !== undefined && /^(?:ORDERBY|GROUPBY)/.test(f.slice(next, next + 7))) next = nextTerm(f, next);
      return next === undefined || !/^(?:OR|NQ)/.test(f.slice(next, next + 2));
    }),
  );
};
/** A string that holds a window condition, a lower bound, in encoded-query form (`sys_created_on>=…`). */
export const namesWindow = (value: string): boolean => mentions([value], HOT_TABLES.rangeKeys[0] ?? "sys_created_on");

/** What a finding says of a filter past the groups the analyzer reads (FIX-228), and its way out. */
const GROUPS_CUT = ` The filter joins more than ${MAX_FILTER_GROUPS} queries by ^NQ, the most the analyzer reads.`;
const SPLIT_GROUPS = `Split the read into ones of at most ${MAX_FILTER_GROUPS} queries joined by ^NQ, each with its own condition.`;

interface Reported {
  rule: string;
  action: "block" | "warn" | "info";
  message: string;
  position: Position;
  fix?: string;
  confidence?: Confidence;
  unlock?: string;
  /** No proven row count backs the finding: it warns on a protected instance too (B-272). */
  unproven?: boolean;
  /** The one table the read can take ({@link soleTable}); absent when it may take another. */
  sole?: string | undefined;
}

/** The table every value names, when each is a record or a query of that one table and none may be anything else (B-273). */
function soleTable(values: readonly AbstractValue[]): string | undefined {
  const tables = new Set(values.map((v) => ((v.kind === "GR" && !v.doubted && !v.taken && !v.handed) || v.kind === "GQ" ? (v.table ?? undefined) : undefined)));
  return tables.size === 1 ? [...tables][0] : undefined;
}

/**
 * The one table an `A4S.count(…)` reads; none where the call may run another function than the helper,
 * as for a record in doubt (B-273). A count whose arguments `.bind` may have given is always in doubt.
 */
const soleOfCount = (count: ImplicitAggregate): string | undefined => (count.doubted ? undefined : soleTable(count.record));

/** A query site: a record's `query()`, a GlideQuery read or an `A4S.count(…)`, with its table and filter. */
interface QuerySite {
  what: string;
  table: string | null;
  filter: Filter;
  position: Position;
  aggregate: boolean;
  /** The filter is one encoded-query string (`A4S.count`): the fix names a condition, not addQuery. */
  encoded?: boolean;
  /** A condition was left out: it is added after the query or on a path the query does not take (FIX-006). */
  excluded?: boolean;
  /** A GlideQuery chain with an orWhere, which may join any condition of the chain (FIX-128): the fix names the nested form. */
  orWhere?: boolean;
  /** A large table the constructor's argument can take, as points-to.ts follows it: one huge table is enough to report. */
  possible?: boolean;
  /** The one table the read can take, whichever table the site is judged for ({@link soleTable}). */
  sole?: string | undefined;
}

/** The PERF-* rules, as one rule of the shared walk. */
export function perfRule(options: PerfRuleOptions = {}): WalkRule {
  const tracker = options.tracker ?? recordTracker({ doubted: true });
  const args = tableArgs({
    rank: (table) => (isHuge(table) ? "huge" : hotTable(table, options.parentOf) !== undefined ? "large" : undefined),
    startsHuge: (text) => {
      const start = text.trimStart();
      return HUGE_TABLES.some((e) => e.table.endsWith("*") && matchesTable(e.table, start));
    },
  });
  const calls = runs({ raw: options.raw === true });
  const reported = new Set<string>();
  /** Queries in loops, decided in `finish` (the setLimit of the loop's record may come later). */
  const inLoop: Array<{ position: Position; what: string; sole: string | undefined; depth: number; driver?: Binding; small: boolean }> = [];
  /** GlideQuery reads, judged in `finish` (a helper's call may come after the read). */
  const glideQueries: Array<{ node: CallNode; method: string }> = [];
  /** `A4S.count(table, query)`: a GlideAggregate COUNT with an encoded query (B-253), the argument that names its table, what `.bind` may have given instead, and the literal tables of its record. */
  const counts: Array<{ table: AnyNode | undefined; unbound: readonly AnyNode[]; known: string[]; site: QuerySite }> = [];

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
    if (r.unproven) finding.unproven = true;
    if (r.sole !== undefined) finding.sole = r.sole.trim().toLowerCase();
    ctx.report(finding);
  };

  /** The knowledge's row count of a table, whose name matches in any letter case, as in the table lists. */
  const rowsOf = (table: string): number | undefined => options.rowCount?.(table.trim().toLowerCase());

  /** The fields a person named as indexed on this table, not on its parent or its children (B-273). */
  const indexedOn = (table: string): string[] => {
    const prefix = `${table.trim().toLowerCase()}:`;
    return (options.indexed ?? []).filter((name) => name.startsWith(prefix)).map((name) => name.slice(prefix.length));
  };

  const size = (table: string | null): "large" | "small" | "unknown" => {
    if (table === null) return "unknown";
    if (hotTable(table, options.parentOf) || hugeTable(table)) return "large";
    const rows = rowsOf(table);
    if (rows !== undefined) return rows >= LARGE_TABLE_ROWS ? "large" : "small";
    return "unknown";
  };

  /** The knowledge proves that the table has more than {@link PROVEN_SCAN_ROWS} rows. */
  const provenBig = (table: string | null): boolean => table !== null && (rowsOf(table) ?? 0) > PROVEN_SCAN_ROWS;
  /** Tables one read may take, the proven large ones first: its one finding is then the strictest. */
  const provenFirst = (tables: readonly (string | null)[]): Array<string | null> => [...tables].sort((a, b) => Number(provenBig(b)) - Number(provenBig(a)));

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

  /** `gr.query()`, `gr.get(id)`, `el.getRefRecord()`, a GlideQuery read, `A4S.count(…)` (the helper in any form, FIX-142): one database round trip. */
  const databaseRead = (node: CallNode | NewExpression, ctx: WalkContext): string | undefined => {
    if (ctx.values.implicitAggregate(node)) return "A4S.count()";
    const callee = node.type === "NewExpression" ? undefined : calledMember(node);
    if (!callee) return undefined;
    const method = staticPropertyName(callee) ?? (callee.computed ? ctx.values.stringOf(callee.property) : undefined);
    if (method === undefined) return undefined;
    const object = unwrap(callee.object);
    const values = ctx.valueOf(object);
    const name = sourceName(object) || "the record";
    if (RECORD_FETCH.has(method) && values.some((v) => v.kind === "GR")) return `${name}.${method}()`;
    if (method === "getRefRecord" && values.some((v) => v.kind === "Element")) return `${name}.getRefRecord()`;
    if (GLIDE_QUERY_READS.has(method) && values.some((v) => v.kind === "GQ")) return `GlideQuery ${method}()`;
    return undefined;
  };

  /** Where a finding about a call points: the method's name, else the callee (a helper taken as a value, FIX-142). */
  const callPosition = (node: CallNode | NewExpression): Position => {
    const member = node.type === "NewExpression" ? undefined : calledMember(node);
    return positionOf(member ? member.property : node.type === "TaggedTemplateExpression" ? node.tag : node.callee);
  };

  /** `A4S.count(table, query)`, in every form of the helper (FIX-142). */
  const noteCount = (node: CallNode | NewExpression, ctx: WalkContext): void => {
    const count = ctx.values.implicitAggregate(node);
    if (!count) return;
    const tables = new Set(count.record.map((v) => (v.kind === "GR" ? v.table : null)));
    counts.push({
      table: count.table,
      unbound: count.unbound ?? [],
      known: [...tables].filter((table): table is string => table !== null),
      site: {
        what: "A4S.count()",
        table: tables.size === 1 ? [...tables][0]! : null,
        // What `.bind` gave cannot be read: any argument may be the query, so none bounds the count.
        filter: encodedQueryFilter(count.unbound ? undefined : count.query, ctx),
        position: callPosition(node),
        aggregate: true,
        encoded: true,
        sole: soleOfCount(count),
      },
    });
  };

  /** A database read in a loop, for PERF-GR-IN-LOOP and PERF-NESTED-QUERY. */
  const noteRead = (node: CallNode | NewExpression, ctx: WalkContext): void => {
    const read = databaseRead(node, ctx);
    if (read === undefined) return;
    const depth = loopDepth(ctx);
    if (depth === 0) return;
    const loops = ctx.loops;
    const frame = [...loops].reverse().find(isNextLoop);
    const counted = loops[loops.length - 1];
    const small = depth === 1 && counted?.bounds !== undefined && counted.bounds.iterations <= SMALL_LOOP;
    const member = node.type === "NewExpression" ? undefined : calledMember(node);
    const count = ctx.values.implicitAggregate(node);
    const sole = count ? soleOfCount(count) : soleTable(member ? ctx.valueOf(unwrap(member.object)) : []);
    inLoop.push({ position: callPosition(node), what: read, sole, depth, ...(frame?.driver ? { driver: frame.driver } : {}), small });
  };

  const visitCall = (node: CallNode, ctx: WalkContext): void => {
    noteCount(node, ctx);
    noteRead(node, ctx);
    const callee = calledMember(node);
    if (!callee) return;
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

    if (method !== undefined && (GLIDE_QUERY_READS.has(method) || BULK_WRITES.has(method)) && ctx.valueOf(callee.object).some((v) => v.kind === "GQ")) {
      glideQueries.push({ node, method });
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
          sole: q.sole,
          fix: "Read the inner rows once with one query (an IN list of the outer sys_ids, or a GlideAggregate), then join them in a map.",
        });
        continue;
      }
      // A record that may be anything else vouches for no limit (FIX-142).
      const outer = q.driver ? byBinding.get(q.driver) : undefined;
      const limit = outer && !outer.doubted ? filterOf(outer, tracker, ctx).limit : undefined;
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
      // PERF-HUGE-TABLE judges each query on its own (FIX-006); the other rules the record's first.
      let heavy = false;
      for (const site of recordQuerySites(record, tracker, args, calls, ctx)) {
        if (site.tables.some((table) => hugeRule({ ...site, table }, ctx))) heavy = true;
      }
      const first = record.members.find((m) => m.call && m.name !== undefined && RECORD_QUERY.has(m.name));
      if (first && !heavy) {
        // A variable that reads several tables is judged at each query, by the members of that read
        // alone (B-272); any other at its first query, by all of them.
        const reads = record.table === null ? recordReads(record, tracker, args, calls, ctx, RECORD_QUERY) : undefined;
        if (reads) {
          // A read of no large table is reported only where the variable as a whole has no limit, no
          // get() and no unreadable filter: a limit may belong to it.
          const pooled = filterOf(record, tracker, ctx);
          for (const read of reads) judgeRead(record, read, !pooled.limited && !pooled.single && !pooled.unknown, ctx);
        } else {
          const tables = record.table === null ? [...writeTables(record.binding.definitions, args, ctx)] : [record.table];
          const queries = record.members.filter((m) => m.call && m.name !== undefined && RECORD_QUERY.has(m.name));
          const pooled = record.table === null && queries.length > 1;
          judgeRead(record, { query: first, uses: record.members, tables, pooled }, true, ctx);
        }
      }
      // A bulk write runs the record's query itself, and no limit bounds it (B-272; OD-61, FIX-027).
      const bulk = record.members.find((m) => m.call && m.name !== undefined && BULK_WRITES.has(m.name));
      if (bulk && !heavy) {
        const reads = record.table === null ? recordReads(record, tracker, args, calls, ctx, BULK_WRITES) : undefined;
        const whole = (): RecordRead => {
          const tables = record.table === null ? [...writeTables(record.binding.definitions, args, ctx)] : [record.table];
          return { query: bulk, uses: record.members, tables, pooled: true };
        };
        for (const { query, uses, tables } of reads ?? [whole()]) {
          const filter = unlimited(filterOf(record, tracker, ctx, uses));
          const what = `${record.binding.name}.${query.name}()`;
          const site = { what, filter, position: positionOf(query.member.property), aggregate: false, sole: soleOf(record) };
          for (const table of provenFirst(tables)) hotRule({ ...site, table }, ctx);
        }
      }
      const bounded = boundedCounts(record, ctx);
      for (const use of record.members) {
        if (use.name === "getRowCount" && use.call && record.cls !== undefined && record.cls !== "GlideAggregate" && !bounded(use)) {
          const kind = size(record.table);
          report(ctx, {
            rule: "PERF-GETROWCOUNT",
            action: kind === "small" ? "info" : "warn",
            message: `${record.binding.name}.getRowCount() fetches every matching row of ${record.table ?? "the table"} to count them${kind === "large" ? ", a large table" : ""}.`,
            position: positionOf(use.member.property),
            sole: soleOf(record),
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
              fix: "Page with chooseWindow(start, end), or aggregate; a run writes a big result to a file by itself.",
            });
          }
        }
      }
    }

    for (const { node, method } of glideQueries) {
      let heavy = false;
      const possible: QuerySite[] = [];
      const certain: QuerySite[] = [];
      for (const site of glideQuerySites(node, method, args, ctx)) {
        if (site.possible) possible.push(site);
        else if (hugeRule(site, ctx)) heavy = true;
        else certain.push(site);
      }
      const sites = [...certain, ...(heavy ? [] : possible)];
      sites.sort((a, b) => Number(provenBig(b.table)) - Number(provenBig(a.table)));
      const sole = soleTable(ctx.valueOf(unwrap(calledMember(node)!.object)));
      for (const site of sites) hotRule({ ...site, sole }, ctx);
    }
    for (const { table: argument, unbound, known, site } of counts) {
      // The tables its record names, and those its table's argument, or what `.bind` may have given, can take (FIX-142).
      const tables = site.table === null ? [...new Set([...known, ...[argument, ...unbound].flatMap((arg) => args.tables(arg, ctx))])] : [site.table];
      const heavy = tables.filter((table) => hugeRule({ ...site, table }, ctx)).length > 0;
      if (!heavy) for (const table of provenFirst(tables)) hotRule({ ...site, table }, ctx);
    }
  };

  /** The one table every write of a record names, unless it may hold something else (B-273). */
  const soleOf = (record: RecordUse): string | undefined => (record.doubted ? undefined : (record.table ?? undefined));

  /**
   * Whether a `getRowCount()` of the record counts a read that PERF-UNBOUNDED-QUERY's exemptions cover
   * (FIX-027): a sys_id or number, or a limit. The count is of the last query before it, so the filter
   * is the one in force there: what follows that query is left out, and every limit before it must hold.
   * Nor may a later query share a loop with the count: from the second turn on the count is of that one.
   * The exemption has to stand in the count's own function, and no query of the record in another one: the
   * order of the two is not known. A filter the analyzer cannot read covers nothing here, nor does a
   * record that may be anything else. A variable written more than once is judged by every read the call
   * may belong to.
   */
  const boundedCounts = (record: RecordUse, ctx: FinishContext): ((count: MemberUse) => boolean) => {
    const isQuery = (m: MemberUse): boolean => m.call !== undefined && m.name !== undefined && RECORD_QUERY.has(m.name);
    const large = (table: string | null): boolean => table === ANY_TABLE || size(table) === "large";
    const holds = (uses: readonly MemberUse[], tables: ReadonlyArray<string | null>): boolean => {
      const filter = filterOf(record, tracker, ctx, uses);
      // A get() reads one row; beside a query(), or where other code may query the record, it says nothing.
      filter.single = filter.single && !record.escapes && !uses.some(isQuery);
      filter.limited = firstReadLimited(uses);
      return exempt(filter, tables.some(large), true);
    };
    const covered = (count: MemberUse, uses: readonly MemberUse[], tables: ReadonlyArray<string | null>): boolean => {
      const own = (m: MemberUse): boolean => m.fn === count.fn;
      let last: MemberUse | undefined;
      for (const m of uses) {
        if (!isQuery(m)) continue;
        if (!own(m)) return false;
        if (m.member.end > count.member.end) {
          if (m.loops.some((loop) => count.loops.includes(loop))) return false;
        } else if (last === undefined || m.member.end > last.member.end) last = m;
      }
      const end = (last ?? count).member.end;
      const before = uses.filter((m) => (isQuery(m) ? m === last : !own(m) || m.member.end <= end));
      const mine = before.filter(own);
      return holds(mine, tables) && (mine.length === before.length || holds(before, tables));
    };
    /** The table the record names, or every one it may name. */
    let named: ReadonlyArray<string | null> | undefined;
    const tablesOf = (): ReadonlyArray<string | null> =>
      (named ??= record.table === null ? [null, ...writeTables(record.binding.definitions, args, ctx)] : [record.table]);
    let reads: RecordRead[] | undefined;
    // Counts times the reads each may belong to. Past the bound the answer is no (fail closed): the cost stays linear.
    let judged = 0;
    const within = (more: number): boolean => (judged += more) <= MAX_QUERIES_PER_RECORD;
    return (count) => {
      if (record.doubted || judged >= MAX_QUERIES_PER_RECORD) return false;
      if (record.binding.definitions.filter((d) => d.value).length < 2) return within(1) && covered(count, record.members, tablesOf());
      reads ??= recordReads(record, tracker, args, calls, ctx, RECORD_QUERY) ?? [];
      const mine = reads.filter((read) => read.uses.includes(count));
      if (!within(Math.max(1, mine.length)) || mine.length === 0) return false;
      return mine.every((read) => !read.pooled && covered(count, read.uses, read.tables.length > 0 ? read.tables : [record.table]));
    };
  };

  /** PERF-HOT-TABLE-SCAN and PERF-UNBOUNDED-QUERY for one read of a record; `small`: also where it scans no large table. */
  const judgeRead = (record: RecordUse, { query, uses, tables, pooled }: RecordRead, small: boolean, ctx: FinishContext): void => {
    const site: QuerySite = {
      what: `${record.binding.name}.${query.name}()`,
      table: tables.length === 1 && tables[0] !== ANY_TABLE ? tables[0]! : record.table,
      filter: filterOf(record, tracker, ctx, uses),
      position: positionOf(query.member.property),
      aggregate: record.cls === "GlideAggregate",
      sole: soleOf(record),
    };
    const loops = uses.some((m) => m.loopTest && (m.name === "next" || m.name === "_next"));
    // Every table is judged: one that SN_PERF_ALLOW clears must not hide the scan of the next.
    const scans = provenFirst(tables).map((table) => ({ table, scan: hotRule({ ...site, table }, ctx) }));
    const hot = scans.some(({ scan }) => scan !== undefined);
    // A scan that only warns for want of a proven count never hides that the read has no limit at
    // all, which blocks on a protected instance (B-272). A limit set after that query is another
    // read's, unless the reads could not be told apart: then it may be this table's.
    if (hot && !pooled) site.filter = { ...site.filter, limited: firstReadLimited(uses) };
    // There any next() in a loop or in another function (a callback, a step a loop calls), or a
    // record other code gets, may read every row.
    const steps = (m: MemberUse): boolean => /^_?(?:next|hasNext)$/.test(m.name ?? "") && (m.loops.length > 0 || m.fn !== query.fn);
    const looped = loops || (hot && (record.escapes || uses.some(steps)));
    if (!looped || site.aggregate) return;
    if (hot && !site.filter.limited) unboundedQuery(site, ctx);
    // With a limit, a scan that is reported stands for the read. One that only a field SN_PERF_ALLOW
    // names cleared does not: the read is judged as on a built-in indexed field, by that table's size.
    else if (loops && small && record.cls !== undefined && !scans.some(({ scan }) => scan === "reported"))
      unboundedQuery(site, ctx, scans.find(({ scan }) => scan === "cleared")?.table);
  };

  /** PERF-HUGE-TABLE; true when it fired. */
  const hugeRule = (site: QuerySite, ctx: FinishContext): boolean => {
    if (site.table === null || site.filter.single || filterHolds(site.filter, isIdEquality)) return false;
    const { filter, table } = site;
    const huge = hugeTable(table);
    if (!huge) return false;
    const window = boundOn(HOT_TABLES.rangeKeys, LOWER_BOUNDS);
    const keySets = huge.keySets ?? [];
    const selective = filterHolds(filter, window) || keySets.some((set) => set.every((key) => filterHolds(filter, boundOn([key], KEY_OPERATORS))));
    const named =
      filter.unknown &&
      (HOT_TABLES.rangeKeys.some((key) => mentions(filter.fragments, key)) ||
        keySets.some((set) => set.length > 0 && set.every((key) => mentions(filter.fragments, key, KEY_OPERATORS))));
    if (selective || named) return false;
    const keys = keySets.map((set) => set.join(" and ")).join(" or ");
    const example = site.encoded
      ? " to the query, e.g. sys_created_on>=javascript:gs.hoursAgoStart(1)"
      : ", e.g. addQuery('sys_created_on', '>=', gs.hoursAgoStart(1))";
    const slice = site.encoded
      ? "sys_created_on>=javascript:gs.daysAgoStart(60)^sys_created_on<javascript:gs.daysAgoStart(30)"
      : "addQuery('sys_created_on', '>=', start) and addQuery('sys_created_on', '<', end)";
    const any = table === ANY_TABLE;
    const doubt =
      (filter.unknown || filter.cut ? " The analyzer cannot read the whole filter." : "") +
      (filter.cut ? GROUPS_CUT : "") +
      (site.excluded
        ? " A condition the analyzer cannot place before the query, after the last write of its variable and on its path, does not limit it."
        : "");
    report(ctx, {
      rule: HEAVY_RULE,
      action: "block",
      message:
        (any
          ? `${site.what} may read more tables than the analyzer keeps for one variable, so it counts as a read of a rotated or huge table, without a sys_created_on window: `
          : `${site.what} reads ${table}, a rotated or huge table, without a sys_created_on window${keys ? ` or a filter on ${keys}` : ""}: `) +
        `it scans the whole table and can stall a node.${doubt}`,
      position: site.position,
      fix: `Add a time window${example}${keys ? `, or filter on ${keys}` : ""}. Take the window from the question, or ask the user for one: never narrow the question. ${olderRows(slice)}${site.orWhere ? ` ${NESTED_OR_WHERE}` : ""}${filter.cut ? ` ${SPLIT_GROUPS}` : ""} ${FULL_SCAN_CONSENT}`,
      unlock: "--allow-heavy",
      ...(any || filter.unknown || filter.cut || site.excluded ? { confidence: "medium" as const } : {}),
    });
    return true;
  };

  /**
   * PERF-HOT-TABLE-SCAN: "reported" when it fired, "cleared" when only a field SN_PERF_ALLOW names
   * kept it from firing: that field clears this rule alone, never PERF-UNBOUNDED-QUERY (B-273). A
   * huge table is PERF-HUGE-TABLE's alone.
   */
  const hotRule = (site: QuerySite, ctx: FinishContext): "reported" | "cleared" | undefined => {
    if (site.table === null || site.filter.single || filterHolds(site.filter, isIdEquality)) return undefined;
    const { filter, table } = site;
    if (hugeTable(table)) return undefined;
    const hot = hotTable(table, options.parentOf);
    if (!hot || filter.unknown) return undefined;
    // A bounded, unordered read stops at its first rows: the database does not scan the table. One
    // that matches inside a value reads on until it has enough matches.
    const wildcard = hasLeadingWildcard(filter);
    if (filter.bounded && !filter.ordered && !site.aggregate && !wildcard) return undefined;
    const indexed = indexedOn(table);
    const keys = [...hot.selectiveKeys, ...indexed];
    const selectiveOn = (fields: readonly string[]): boolean => {
      const selective = conditionOn([...fields, ...HOT_TABLES.rangeKeys]);
      return filterHolds(filter, (c) => selective(c) || isTextSearch(c));
    };
    if (selectiveOn(hot.selectiveKeys)) return undefined;
    if (indexed.length > 0 && selectiveOn(keys)) return "cleared";
    report(ctx, {
      rule: "PERF-HOT-TABLE-SCAN",
      action: "warn",
      message:
        (filter.cut
          ? `${site.what} filters ${table}, a large table, on none of its selective fields (${keys.join(", ")}) and no sys_created_on range that the analyzer can read: the database may scan the table.${GROUPS_CUT}`
          : `${site.what} filters ${table}, a large table, on none of its selective fields (${keys.join(", ")}) and has no sys_created_on range: the database scans the table.`) +
        (wildcard ? " A condition that matches inside a value (LIKE, CONTAINS, ENDSWITH, …) uses no index, whatever setLimit() says." : ""),
      position: site.position,
      sole: site.sole,
      fix:
        "If the question already names one of these fields or a time range, add it as a condition. " +
        `Never narrow the question to avoid the scan: tell the user what it costs, or ask for a range.${filter.cut ? ` ${SPLIT_GROUPS}` : ""}`,
      ...(filter.cut ? { confidence: "medium" as const } : {}),
      ...(provenBig(table) ? {} : { unproven: true }),
    });
    return "reported";
  };

  /** PERF-UNBOUNDED-QUERY; `judged`: the table whose size counts, where the read may take several. */
  const unboundedQuery = (site: QuerySite, ctx: FinishContext, judged = site.table): void => {
    const { filter } = site;
    // On a large table only a literal limit within the bound counts (OD-61); elsewhere any limit does,
    // as a page size in a variable is ordinary there (the discovery scripts' own form).
    const large = size(judged) === "large";
    if (filter.unknown || exempt(filter, large)) return;
    report(ctx, {
      rule: "PERF-UNBOUNDED-QUERY",
      action: "warn",
      message: `${site.what} reads every matching row of ${site.table ?? "the table"}${large && site.table !== null ? ", a large table," : ""} with no ${filter.limited ? "limit that bounds it" : "setLimit()"}.`,
      position: site.position,
      sole: site.sole,
      fix:
        `Bound the read before query(): ${BOUND_FORMS}, and say in the answer that it is partial when the bound is reached. ` +
        "If the question is only how many, count with GlideAggregate.",
      // A limit that bounds nothing warned nowhere before OD-61: it blocks only on a proven count.
      ...(filter.limited && !provenBig(judged) ? { unproven: true } : {}),
    });
  };

  const own: WalkRule = {
    name: "perf",
    enter: {
      CallExpression: visitCall,
      TaggedTemplateExpression: visitCall,
      // `new A4S.count('syslog')` runs the count as well (FIX-142).
      NewExpression(node, ctx) {
        noteCount(node, ctx);
        noteRead(node, ctx);
      },
      MemberExpression: visitMember,
      ForStatement: visitLoop,
      WhileStatement: visitLoop,
      DoWhileStatement: visitLoop,
    },
    finish,
  };
  return composeRules("perf", [...(options.tracker ? [] : [tracker.rule]), calls.rule, own]);
}

/** The huge and hot tables a write of a record variable can name: its value's, and every literal its constructor's argument can take. */
function writeTables(definitions: readonly Definition[], args: TableArgs, ctx: FinishContext, memo?: Map<Definition, readonly string[]>): Set<string> {
  const tables = new Set<string>();
  for (const definition of definitions) {
    const known = memo?.get(definition);
    if (known) {
      for (const table of known) tables.add(table);
      continue;
    }
    const own = oneWriteTables(definition, args, ctx);
    memo?.set(definition, own);
    for (const table of own) tables.add(table);
  }
  return tables;
}

/** The huge and hot tables one write can name. */
function oneWriteTables(definition: Definition, args: TableArgs, ctx: FinishContext): string[] {
  if (!definition.value) return [];
  const tables = new Set<string>();
  const value = unwrap(definition.value);
  const records = ctx.valueOf(value).filter((v) => v.kind === "GR");
  for (const v of records) if (v.table !== null) tables.add(v.table);
  if (records.some(isMany)) tables.add(ANY_TABLE);
  if (value.type !== "NewExpression" && value.type !== "CallExpression") return [...tables];
  // The helper's table is its own argument, wherever the call puts it (`A4S.table.call(A4S, t)`), or one
  // `.bind` may have given where the analyzer cannot read what it bound (FIX-142). It is read for every
  // run of the helper, not only beside a record with no table: past what a union holds, the run's
  // records may be fewer than the tables it names (FIX-197).
  const run = ctx.values.helperRun(value);
  if ((run !== undefined && (run.helpers & TABLE_HELPER) !== 0) || records.some((v) => v.table === null && !isMany(v)))
    for (const arg of run ? [run.args[0], ...(run.unbound ?? [])] : [value.arguments[0]]) for (const table of args.tables(arg, ctx)) tables.add(table);
  return [...tables];
}

/**
 * One function around a query, for {@link recordQuerySites}: level 0 is the query's own function,
 * then each function it is written in, out to the program. `points` are where the inner level
 * runs in this one (level 0: the query itself), undefined when the analyzer cannot tell; `first`
 * and `last` bound them; `paths` hold the arms around each point. `loops` are chains of loops
 * around a point, outermost first (each loop holds the next), and the function itself when it may
 * run more than once.
 */
interface Level {
  fn: AnyNode;
  points: readonly RunPoint[] | undefined;
  first: number;
  last: number;
  paths: ReadonlyArray<ReadonlySet<AnyNode>>;
  loops: ReadonlyArray<readonly AnyNode[]>;
}

/** The levels 1… around the queries of `fn` (see {@link Level}), out to the program. */
function outerLevels(fn: AnyNode, calls: Runs, ctx: FinishContext): Level[] {
  const levels: Level[] = [];
  let inner = fn;
  for (let outer = calls.parentOf(inner); outer !== undefined; inner = outer, outer = calls.parentOf(outer)) {
    const points = calls.pointsIn(inner, outer, ctx);
    const loops = points ? points.map((p) => p.loops) : [];
    if (isFunction(outer) && calls.repeats(outer, ctx)) loops.push([outer]);
    levels.push({
      fn: outer,
      points,
      first: points ? Math.min(...points.map((p) => p.start)) : 0,
      last: points ? Math.max(...points.map((p) => p.end)) : 0,
      paths: points ? points.map((p) => new Set(p.arms)) : [],
      loops,
    });
  }
  return levels;
}

const within = (node: { start: number; end: number }, outer: AnyNode): boolean => node.start >= outer.start && node.end <= outer.end;

/** The innermost loop of `chains` (see {@link Level.loops}) that holds `node`; a binary search per chain. */
function innermostLoop(node: { start: number; end: number }, chains: ReadonlyArray<readonly AnyNode[]>): AnyNode | undefined {
  let best: AnyNode | undefined;
  for (const chain of chains) {
    let low = 0;
    let high = chain.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (within(node, chain[mid]!)) low = mid + 1;
      else high = mid;
    }
    const loop = low > 0 ? chain[low - 1] : undefined;
    if (loop && (!best || loop.start > best.start)) best = loop;
  }
  return best;
}

/**
 * True when code with the arms `arms` runs on every path to each point: arms are the arms among
 * a node's ancestors, so the innermost one being around a point puts all of them there.
 */
const onEveryPath = (arms: readonly AnyNode[], paths: ReadonlyArray<ReadonlySet<AnyNode>>): boolean =>
  arms.length === 0 || paths.every((path) => path.has(arms[arms.length - 1]!));

/** One `query()` or bulk write of a record, the tables it may read and the members that belong to it. */
interface RecordRead {
  readonly query: MemberUse;
  readonly uses: readonly MemberUse[];
  readonly tables: readonly string[];
  /** The members are those of several reads that could not be told apart. */
  readonly pooled: boolean;
}

/** A write of the record's variable runs before `query`, on its path, in each turn of `loop`: a write after it in the loop never reaches it. */
function replaced(definitions: readonly Definition[], tracker: RecordTracker, query: MemberUse, loop: AnyNode): boolean {
  return definitions.some((d) => {
    if (!d.value || d.node.start < loop.start || d.node.start >= query.member.start) return false;
    const write = tracker.writeAt(d.node);
    return (write?.fn ?? query.fn) === query.fn && onEveryPath(write?.arms ?? [], [new Set(query.arms)]);
  });
}

/**
 * The reads of a variable written more than once, for the scan rules (B-272): each call of `methods`,
 * `query()` or the bulk writes (FIX-027), with the members from the last write before it to the next
 * one, placed as {@link recordQuerySites} places them. Undefined for one write, and past {@link MAX_QUERIES_PER_RECORD} queries: the variable is then
 * judged as a whole.
 */
function recordReads(
  record: RecordUse,
  tracker: RecordTracker,
  args: TableArgs,
  calls: Runs,
  ctx: FinishContext,
  methods: ReadonlySet<string>,
): RecordRead[] | undefined {
  if (record.binding.definitions.filter((d) => d.value).length < 2) return undefined;
  if (record.members.filter((m) => m.call && m.name !== undefined && methods.has(m.name)).length > MAX_QUERIES_PER_RECORD) return undefined;
  const reads: RecordRead[] = [];
  recordQuerySites(record, tracker, args, calls, ctx, reads, methods);
  return reads;
}

/**
 * The queries of a record, for PERF-HUGE-TABLE (FIX-006): each `query()`, each bulk write
 * (FIX-027), and each `get(field, value)` on another field than `sys_id` (a condition with a limit of 1).
 *
 * Writes and conditions are placed in the order they run in: one in the query's function by its
 * offset; one in a function the query's function is written in by the calls through which the
 * query runs there (runs.ts), before all of them, after all of them, or between (which reaches
 * the query); a function the analyzer cannot follow there places nothing (fail closed). A query
 * belongs to the last write of its variable that runs before it on its path, to every write
 * between that one and it, to a write after it in a loop around it (the loop's next turn; a
 * function that may run more than once is such a loop for its own code) and to a write in
 * another function (a closure), unless that function runs only after the query, from a call in
 * a function around it and in no loop there. Its tables are the huge tables those writes can
 * name. Its filter holds the conditions added after the last of those writes before the query
 * (and after the start of the innermost loop that carries a later write), on the query's path;
 * none when a closure or a write the analyzer cannot place may reach it, and none for
 * `get(field, value)`, which runs a query of its own. Any other condition of the record is left
 * out and marks the site `excluded`. Past {@link MAX_QUERIES_PER_RECORD} queries, a query's
 * tables are those of every write of the variable and its filter is unknown. With `reads`, it only
 * adds each call of `methods` to them, for {@link recordReads}.
 */
function recordQuerySites(
  record: RecordUse,
  tracker: RecordTracker,
  args: TableArgs,
  calls: Runs,
  ctx: FinishContext,
  reads?: RecordRead[],
  methods: ReadonlySet<string> = RECORD_SITES,
): Array<QuerySite & { tables: string[] }> {
  const sites: Array<QuerySite & { tables: string[] }> = [];
  const definitions = record.binding.definitions;
  let everyTable: string[] | undefined;
  let judged = 0;
  const memo = new Map<Definition, readonly string[]>();
  const outer = new Map<AnyNode, Level[]>();
  const levelIndex = new Map<AnyNode, Map<AnyNode, number>>();
  const big = ctx.program.end + 1;
  for (const query of record.members) {
    const call = query.call;
    if (!call || query.name === undefined) continue;
    const isGet = RECORD_GET.has(query.name);
    if (!methods.has(query.name) && !(isGet && call.arguments.length >= 2)) continue;
    const getField = isGet ? (call.arguments[0]?.type === "SpreadElement" ? undefined : ctx.values.stringOf(call.arguments[0]!)) : undefined;
    if (isGet && (getField === "sys_id" || reads)) continue;
    const site = {
      what: `${record.binding.name}.${query.name}()`,
      table: null,
      position: positionOf(query.member.property),
      aggregate: record.cls === "GlideAggregate",
    };

    if (judged++ >= MAX_QUERIES_PER_RECORD) {
      everyTable ??= [...writeTables(definitions, args, ctx, memo)].filter(isHuge);
      const filter: Filter = { groups: [[]], unknown: true, fragments: [], limit: undefined, limited: false, bounded: false, single: false, ordered: false };
      if (everyTable.length > 0) sites.push({ ...site, tables: everyTable, filter });
      continue;
    }

    const at = query.member.start;
    let levels = outer.get(query.fn);
    if (!levels) outer.set(query.fn, (levels = outerLevels(query.fn, calls, ctx)));
    const own: Level = {
      fn: query.fn,
      points: [{ start: at, end: at, arms: query.arms, loops: query.loops }],
      first: at,
      last: at,
      paths: [new Set(query.arms)],
      loops: isFunction(query.fn) && calls.repeats(query.fn, ctx) ? [query.loops, [query.fn]] : [query.loops],
    };
    const all = [own, ...levels];
    let index = levelIndex.get(query.fn);
    if (!index) levelIndex.set(query.fn, (index = new Map([query.fn, ...levels.map((l) => l.fn)].map((fn, i) => [fn, i]))));
    const levelOf = index;
    const depth = levels.length;
    const queryOrder = depth * big + at;

    // Where a write or a condition runs, relative to the query: its order (an earlier level's
    // code before the query's call runs first, a later one after) and whether it is on the
    // query's path; "outside" in another function, "unknown" where the analyzer cannot tell.
    type Place = { readonly order: number; readonly level: number; readonly onPath: boolean } | "outside" | "unknown";
    // One object for every answer, good until the next question: a query asks for each use of its record.
    const spot = { order: 0, level: 0, onPath: false };
    const placed = (order: number, level: number, onPath: boolean): Place => {
      spot.order = order;
      spot.level = level;
      spot.onPath = onPath;
      return spot;
    };
    const place = (fn: AnyNode, start: number, end: number, arms: readonly AnyNode[]): Place => {
      const level = levelOf.get(fn);
      if (level === undefined) return "outside";
      const l = all[level]!;
      if (!l.points) return "unknown";
      if (level === 0) return placed(queryOrder - at + start, level, onEveryPath(arms, l.paths));
      if (end <= l.first) return placed((depth - level) * big + start, level, onEveryPath(arms, l.paths));
      if (start >= l.last) return placed((depth + level) * big + start, level, false);
      return "unknown";
    };

    // A function that writes the variable elsewhere has not run yet when its every call comes
    // after the query, in a function around it, and in no loop there.
    const idle = new Map<AnyNode, boolean>();
    const isIdle = (fn: AnyNode): boolean => {
      let answer = idle.get(fn);
      if (answer === undefined) {
        const entries = calls.entries(fn, ctx);
        // Past MAX_RUN_POINTS calls the answer is no (fail closed): the cost stays linear.
        answer =
          entries !== undefined &&
          entries.length <= MAX_RUN_POINTS &&
          entries.every((e) => {
            const level = levelOf.get(e.caller);
            const l = level === undefined ? undefined : all[level];
            return !e.iterated && l?.points !== undefined && e.start >= l.last && innermostLoop(e, l.loops) === undefined;
          });
        idle.set(fn, answer);
      }
      return answer;
    };

    const sequential: Array<{ d: Definition; order: number; onPath: boolean }> = [];
    const later: Array<{ d: Definition; order: number; onPath: boolean; arms: readonly AnyNode[] }> = [];
    const carried: Definition[] = [];
    const reachAnyTime: Definition[] = [];
    let loopStart = -Infinity;
    for (const d of definitions) {
      const write = tracker.writeAt(d.node) ?? { arms: [], fn: query.fn };
      const p = place(write.fn, d.node.start, d.node.end, write.arms);
      if (p === "outside") {
        if (!isIdle(write.fn)) reachAnyTime.push(d);
      } else if (p === "unknown") reachAnyTime.push(d);
      else if (p.order < queryOrder) sequential.push({ d, order: p.order, onPath: p.onPath });
      else {
        later.push({ d, order: p.order, onPath: p.onPath, arms: write.arms });
        // A write after the query in a loop around it reaches the query on the loop's next turn.
        const loop = innermostLoop(d.node, all[p.level]!.loops);
        // For the scan rules, not where a write before the query in the same turn of the loop replaces it.
        if (loop && !(reads && p.level === 0 && replaced(definitions, tracker, query, loop))) {
          carried.push(d);
          loopStart = Math.max(loopStart, (depth - p.level) * big + loop.start);
        }
      }
    }
    sequential.sort((a, b) => a.order - b.order);
    let from = -1;
    for (let i = sequential.length - 1; i >= 0; i--) {
      if (sequential[i]!.onPath) {
        from = i;
        break;
      }
    }
    const reaching = [...(from >= 0 ? sequential.slice(from) : sequential).map((s) => s.d), ...carried, ...reachAnyTime];
    const named = [...writeTables(reaching.length > 0 ? reaching : definitions, args, ctx, memo)];
    if (reads) {
      const whole = carried.length > 0 || reachAnyTime.length > 0;
      const begin = from >= 0 ? sequential[from]!.order : -Infinity;
      const end = later.reduce((min, l) => (l.onPath ? Math.min(min, l.order) : min), Infinity);
      // What follows a write in a branch the query is not in, inside that branch, is that write's read.
      const others = new Map<AnyNode, number>();
      for (const l of later) {
        const arm = l.arms[l.arms.length - 1];
        if (!l.onPath && arm) others.set(arm, Math.min(others.get(arm) ?? Infinity, l.order));
      }
      const uses = record.members.filter((use) => {
        if (whole || use === query) return true;
        const p = place(use.fn, use.member.start, (use.call ?? use.member).end, use.arms);
        if (typeof p === "string") return true;
        const { order } = p;
        return order >= begin && order < end && !use.arms.some((arm) => (others.get(arm) ?? Infinity) <= order);
      });
      reads.push({ query, uses, tables: named, pooled: whole });
      continue;
    }
    const tables = named.filter(isHuge);
    if (tables.length === 0) continue;
    // Conditions count from the last write before the query (a conditional one too: it may have
    // made a fresh record), from the start of the innermost loop that carries a later write, and
    // not at all when a write may reach the query at any time (fail closed).
    const segment = from >= 0 ? sequential[from]!.order : -Infinity;
    let start = sequential.length > 0 ? sequential[sequential.length - 1]!.order : -Infinity;
    if (carried.length > 0) start = Math.max(start, loopStart);
    if (reachAnyTime.length > 0) start = queryOrder;
    const next = later.reduce((min, l) => Math.min(min, l.order), Infinity);

    const kept: MemberUse[] = [];
    let excluded = false;
    for (const use of record.members) {
      if (use === query) continue;
      const condition = use.call !== undefined && use.name !== undefined && CONDITION_METHODS.has(use.name);
      const p = place(use.fn, use.member.start, (use.call ?? use.member).end, use.arms);
      if (typeof p === "string") {
        if (condition) excluded = true;
        continue;
      }
      if (p.order < segment || p.order >= next) continue;
      // get(field, value) runs a query of its own: an earlier condition is not known to hold for it.
      if (!isGet && p.order >= start && p.order < queryOrder && p.onPath) kept.push(use);
      else if (condition) excluded = true;
    }
    if (!isGet) kept.push(query);
    const read = filterOf(record, tracker, ctx, kept);
    const filter = BULK_WRITES.has(query.name) ? unlimited(read) : read;
    // An earlier get() of the record does not make this query a single-row read.
    filter.single = false;
    if (isGet) {
      // A field argument the analyzer cannot read is a field name, never a condition: its text
      // names no window (FIX-006).
      if (getField === undefined) filter.unknown = true;
      const empty = emptyValue(call.arguments[1], ctx);
      for (const group of filter.groups) group.push([{ field: getField, operator: "=", ...(empty ? { empty: true } : {}) }]);
      filter.limited = true;
      filter.bounded = true;
      filter.limit = Math.min(filter.limit ?? 1, 1);
    }
    sites.push({ ...site, tables, filter, ...(excluded ? { excluded } : {}) });
  }
  return sites;
}

/** Paths to a GlideQuery's constructor followed for one read, at most (FIX-006). */
export const MAX_GLIDE_QUERY_PATHS = 16;
/** Calls and variables visited on the way, over all paths of one read, at most (FIX-006). */
export const MAX_GLIDE_QUERY_STEPS = 4096;

/**
 * The tables and filters of a GlideQuery read, from its call chain
 * (`new GlideQuery(t).where(…).select()`, `GlideQuery.parse(t, query).select()`): one site per
 * path to its constructor through the definitions of each variable on the way (FIX-006), and
 * one per literal huge table that constructor's argument can take. When a bound cuts the search
 * short, the tables of the constructors reached and of the read's own value get a site whose
 * filter is unknown (fail closed).
 */
function glideQuerySites(node: CallNode, method: string, args: TableArgs, ctx: FinishContext): QuerySite[] {
  const sites: QuerySite[] = [];
  const member = calledMember(node)!;
  const receiver = unwrap(member.object);
  let steps = 0;
  let cut = false;
  /** The sites that count towards the bound, and the others: a large table the constructor can only take. */
  let paths = 0;
  let possible = 0;
  /** The huge tables of every constructor reached, for a search the bounds cut short. */
  const reached = new Set<string>();
  /** Variables whose definitions are still to follow, the last one first; a stack of its own, so that no depth depends on Node's (FIX-116). */
  const pending: { definitions: readonly Definition[]; next: number; links: ReadonlyArray<{ name: string; call: CallNode }> }[] = [];
  const follow = (start: AnyNode, inherited: ReadonlyArray<{ name: string; call: CallNode }>): void => {
    const links = [...inherited];
    let current: AnyNode = start;
    let parsed = false;
    for (;;) {
      if (++steps > MAX_GLIDE_QUERY_STEPS || paths >= MAX_GLIDE_QUERY_PATHS) {
        cut = true;
        return;
      }
      if (current.type === "CallExpression" || current.type === "TaggedTemplateExpression") {
        const callee = calledMember(current);
        if (!callee) return;
        const name = staticPropertyName(callee);
        if (name === undefined) return;
        if (name === "parse" && ctx.valueOf(current).some((v) => v.kind === "GQ" && v.chain.length === 0)) {
          parsed = true;
          break;
        }
        links.push({ name, call: current });
        current = unwrap(callee.object);
        continue;
      }
      if (current.type === "Identifier") {
        const binding = ctx.scopes.resolve(current);
        if (!binding) return;
        pending.push({ definitions: binding.definitions, next: 0, links });
        return;
      }
      break;
    }
    if (current.type !== "NewExpression" && !parsed) return;
    const root = current as CallNode | NewExpression;
    // Every table a choice of names gives, not only the first (B-272).
    const named = ctx.valueOf(root).flatMap((v) => (v.kind === "GQ" ? [v.table] : []));
    if (named.length === 0) return;
    const known = named.filter((table): table is string => table !== null);
    const unnamed = known.length < named.length;
    const tables = [...new Set([...known, ...(unnamed ? args.tables(argumentsOf(root)[0], ctx) : [])])];
    for (const table of tables) if (isHuge(table)) reached.add(table);
    // One path for the constructor, however many tables its choice of names gives.
    if (known.length > 0 || tables.some(isHuge)) paths++;
    for (const table of tables) {
      const large = !known.includes(table) && !isHuge(table);
      if (large && ++possible > MAX_GLIDE_QUERY_PATHS) continue;
      const site = glideQuerySite(node, method, table, links, parsed ? argumentsOf(root)[1] : undefined, ctx);
      sites.push(large ? { ...site, possible: true } : site);
    }
  };
  follow(receiver, [{ name: method, call: node }]);
  while (pending.length > 0 && !cut) {
    const variable = pending[pending.length - 1]!;
    const definition = variable.definitions[variable.next++];
    if (!definition) pending.pop();
    else if (definition.value) follow(unwrap(definition.value), variable.links);
  }
  if (cut) {
    const tables = new Set(reached);
    for (const v of ctx.valueOf(receiver)) {
      if (v.kind !== "GQ") continue;
      if (v.table !== null && isHuge(v.table)) tables.add(v.table);
      if (isMany(v)) tables.add(ANY_TABLE);
    }
    for (const table of tables) {
      const filter: Filter = { groups: [[]], unknown: true, fragments: [], limit: undefined, limited: false, bounded: false, single: false, ordered: false };
      sites.push({ what: `GlideQuery ${method}()`, table, filter, position: positionOf(member.property), aggregate: false });
    }
  }
  return sites;
}

/** The arguments of a call or a `new`; none for a template, whose text a value gives (values.ts). */
const argumentsOf = (node: CallNode | NewExpression): CallExpression["arguments"] => (node.type === "TaggedTemplateExpression" ? [] : node.arguments);

/** The filter of one GlideQuery chain on `table`; `encoded` is the query of `GlideQuery.parse`. */
function glideQuerySite(
  node: CallNode,
  method: string,
  table: string,
  links: ReadonlyArray<{ name: string; call: CallNode }>,
  encoded: AnyNode | undefined,
  ctx: FinishContext,
): QuerySite {
  const filter = encodedQueryFilter(encoded && encoded.type !== "SpreadElement" ? encoded : undefined, ctx);
  const and: Condition[][] = [];
  /** The conditions of the chain's orWhere steps: each may be an alternative of any condition of the chain (FIX-128). */
  const alternatives: Condition[] = [];
  const limits: boolean[] = [];
  for (const { name, call } of links) {
    const or = name.startsWith("orWhere");
    if (call.type === "TaggedTemplateExpression") {
      // What a step run by a tag filters is not read (FIX-108); `get` reads one row whatever it is given.
      if (name === "get") filter.single = true;
      else if (name === "getBy" || name.startsWith("where") || or) filter.unknown = true;
      // An alternative the analyzer cannot read bounds nothing.
      if (or) alternatives.push({ field: undefined, operator: "?" });
      continue;
    }
    const field = call.arguments[0] && call.arguments[0].type !== "SpreadElement" ? ctx.values.stringOf(call.arguments[0]) : undefined;
    // orWhere, orWhereNull and orWhereNotNull take what where, whereNull and whereNotNull take.
    const step = or ? `${name.charAt(2).toLowerCase()}${name.slice(3)}` : name;
    if (step === "where" || step === "whereNull" || step === "whereNotNull") {
      const operator =
        step === "whereNull"
          ? "ISEMPTY"
          : step === "whereNotNull"
            ? "ISNOTEMPTY"
            : call.arguments.length > 2
              ? (ctx.values.stringOf(call.arguments[1] as AnyNode) ?? "?")
              : "=";
      // A field argument the analyzer cannot read is a field name, never a condition; where an
      // orWhere joins its condition is not read either.
      if (field === undefined || or) filter.unknown = true;
      const value = step === "where" ? call.arguments[call.arguments.length > 2 ? 2 : 1] : null;
      const empty = value !== null && emptyValue(value, ctx);
      const condition: Condition = { field: field === undefined ? undefined : field, operator, ...(empty ? { empty: true } : {}) };
      if (or) alternatives.push(condition);
      else and.push([condition]);
    } else if (or) {
      filter.unknown = true;
      alternatives.push({ field: undefined, operator: "?" });
    } else if (name === "limit") {
      filter.limited = true;
      limits.push(isRowBound(call.arguments[0]));
    } else if (name === "orderBy" || name === "orderByDesc") filter.ordered = true;
    else if (name === "get") filter.single = true;
    else if (name === "getBy") {
      // getBy({field: value, …}) reads the first row with those values: conditions with a limit of 1.
      const keys = call.arguments[0];
      filter.limited = true;
      limits.push(true);
      if (keys?.type !== "ObjectExpression") {
        filter.unknown = true;
        continue;
      }
      for (const property of keys.properties) {
        const field =
          property.type === "Property" && !property.computed
            ? property.key.type === "Identifier"
              ? property.key.name
              : property.key.type === "Literal"
                ? String(property.key.value)
                : undefined
            : undefined;
        if (field === undefined) filter.unknown = true;
        const empty = property.type === "Property" && emptyValue(property.value as AnyNode, ctx);
        and.push([{ field, operator: "=", ...(empty ? { empty: true } : {}) }]);
      }
    }
  }
  for (const group of filter.groups) group.push(...and);
  filter.bounded = limits.length > 0 && limits.every(Boolean);
  // Which conditions an orWhere joins its own to is not told apart, so each may have it as an
  // alternative: a window holds only where every orWhere has one too, and none that the text of an
  // unread query names counts (FIX-128). Other rules see the filter as one the analyzer cannot read.
  if (alternatives.length > 0) {
    filter.groups = filter.groups.map((group) => group.map((clause) => [...clause, ...alternatives]));
    filter.fragments = [];
  }
  return {
    what: `GlideQuery ${method}()`,
    table,
    filter: BULK_WRITES.has(method) ? unlimited(filter) : filter,
    position: positionOf(calledMember(node)!.property),
    aggregate: GLIDE_QUERY_AGGREGATES.has(method) || links.some((link) => link.name === "aggregate"),
    ...(alternatives.length > 0 ? { orWhere: true } : {}),
  };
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
