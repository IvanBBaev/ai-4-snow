// Pulls an instance's metadata through background scripts. Each dataset is a
// spec (table, query, fields); a generic ES5 page script returns one window of
// rows as compact arrays, and the extractor pages until a short page arrives.
// Every answer is shape-checked, and paging is bounded by the table's row count
// and a repeated-page check. Only metadata is read: no business records.

import { createHash } from "node:crypto";
import type { ScriptExecutor } from "../runner.js";

export interface DatasetSpec {
  /** Output file name (without extension). */
  file: string;
  table: string;
  query: string;
  fields: string[];
  order: string[];
  pageSize: number;
  /** A missing table or failing dataset only warns instead of failing the run. */
  optional?: boolean;
  /** Columns of the natural key; rows repeated by paging during inserts are dropped. */
  key?: number[];
}

const PAGE = 25_000;
/** Rows a table may grow by during paging before the page guard stops it. */
const GROWTH_ALLOWANCE = 1.1;
/** Page guard when the first page carries no row count. */
export const MAX_PAGES_UNCOUNTED = 400;

export const DATASETS: DatasetSpec[] = [
  {
    file: "scopes",
    table: "sys_scope",
    query: "",
    fields: ["sys_id", "scope", "name", "version", "vendor", "sys_class_name", "js_level", "active"],
    order: ["scope"],
    pageSize: PAGE,
    key: [0],
  },
  {
    file: "tables",
    table: "sys_db_object",
    query: "",
    fields: ["sys_id", "name", "label", "super_class", "sys_scope", "is_extendable"],
    order: ["name"],
    pageSize: PAGE,
    key: [0],
  },
  {
    file: "fields",
    table: "sys_dictionary",
    query: "internal_type!=collection^nameISNOTEMPTY^elementISNOTEMPTY",
    fields: ["name", "element", "column_label", "internal_type", "reference", "max_length", "mandatory", "read_only", "active", "display", "sys_scope"],
    order: ["name", "element"],
    pageSize: PAGE,
    key: [0, 1],
  },
  {
    file: "choices",
    table: "sys_choice",
    query: "inactive=false^language=en",
    fields: ["name", "element", "value", "label", "sequence"],
    order: ["name", "element", "sequence"],
    pageSize: PAGE,
  },
  {
    file: "script_includes",
    table: "sys_script_include",
    query: "",
    fields: ["sys_id", "api_name", "active", "client_callable", "access", "sys_scope"],
    order: ["api_name"],
    pageSize: PAGE,
    key: [0],
  },
  {
    file: "business_rules",
    table: "sys_script",
    query: "",
    fields: ["sys_id", "collection", "name", "when", "order", "active", "action_insert", "action_update", "action_delete", "action_query", "sys_scope"],
    order: ["collection", "order", "name"],
    pageSize: PAGE,
    key: [0],
  },
  {
    file: "client_scripts",
    table: "sys_script_client",
    query: "",
    fields: ["sys_id", "table", "name", "type", "field_name", "ui_type", "active", "sys_scope"],
    order: ["table", "name"],
    pageSize: PAGE,
    key: [0],
  },
  {
    file: "ui_actions",
    table: "sys_ui_action",
    query: "",
    fields: ["sys_id", "table", "name", "action_name", "active", "client", "form_button", "list_button", "sys_scope"],
    order: ["table", "name"],
    pageSize: PAGE,
    key: [0],
  },
  {
    file: "rest_apis",
    table: "sys_ws_definition",
    query: "",
    fields: ["sys_id", "name", "base_uri", "active", "sys_scope"],
    order: ["base_uri"],
    pageSize: PAGE,
    optional: true,
    key: [0],
  },
  {
    file: "flows",
    table: "sys_hub_flow",
    query: "",
    fields: ["sys_id", "name", "type", "status", "active", "sys_scope"],
    order: ["name"],
    pageSize: PAGE,
    optional: true,
    key: [0],
  },
  {
    file: "relationships",
    table: "sys_relationship",
    query: "",
    fields: ["sys_id", "name", "basic_apply_to", "basic_query_from", "advanced", "sys_scope"],
    order: ["name"],
    pageSize: PAGE,
    optional: true,
    key: [0],
  },
  {
    file: "plugins",
    table: "v_plugin",
    query: "active=active",
    fields: ["id", "name", "version"],
    order: ["id"],
    pageSize: PAGE,
    optional: true,
    key: [0],
  },
];

/**
 * ES5 page script: one window of rows as arrays, in `fields` order. The first
 * page also carries the table's row count (GlideAggregate), or -1 when the
 * count is unavailable, for the page guard.
 */
export function pageScript(spec: DatasetSpec, start: number): string {
  const order = [...spec.order, "sys_id"];
  const count = start === 0
    ? [
        "var count = -1;",
        "try {",
        "  var ga = new GlideAggregate(T);",
        "  if (Q) ga.addEncodedQuery(Q);",
        "  ga.addAggregate('COUNT');",
        "  ga.query();",
        "  if (ga.next()) count = parseInt(ga.getAggregate('COUNT'), 10);",
        "} catch (e) { count = -1; }",
      ]
    : [];
  return [
    `var T = ${JSON.stringify(spec.table)}, Q = ${JSON.stringify(spec.query)};`,
    `var F = ${JSON.stringify(spec.fields)}, O = ${JSON.stringify(order)};`,
    "var gr = new GlideRecord(T);",
    "if (!gr.isValid()) return { missing: true, rows: [] };",
    ...count,
    "if (Q) gr.addEncodedQuery(Q);",
    "for (var i = 0; i < O.length; i++) { if (gr.isValidField(O[i])) gr.orderBy(O[i]); }",
    `gr.chooseWindow(${start}, ${start + spec.pageSize});`,
    "gr.query();",
    "var rows = [];",
    "while (gr.next()) {",
    "  var r = [];",
    "  for (var j = 0; j < F.length; j++) { var v = gr.getValue(F[j]); r.push(v === null ? '' : String(v)); }",
    "  rows.push(r);",
    "}",
    start === 0 ? "return { rows: rows, count: count };" : "return { rows: rows };",
  ].join("\n");
}

/**
 * ES5 instance info, read once per discover (R-11: the dictionary fingerprint is not read per
 * run). Provisional until B-219 verifies them on a PDI: the `instance_id` property, and the
 * domain separation check (plugin `com.glide.domain.msp_extensions` or `com.glide.domain`
 * active, then the session's domain).
 */
export const INSTANCE_SCRIPT = [
  "var p = function (n) { return String(gs.getProperty(n, '') || ''); };",
  "var dictCount = -1, dictUpdated = '';",
  "try {",
  "  var ga = new GlideAggregate('sys_dictionary');",
  "  ga.addAggregate('COUNT');",
  "  ga.addAggregate('MAX', 'sys_updated_on');",
  "  ga.setGroup(false);",
  "  ga.query();",
  "  if (ga.next()) {",
  "    dictCount = parseInt(ga.getAggregate('COUNT'), 10);",
  "    dictUpdated = String(ga.getAggregate('MAX', 'sys_updated_on') || '');",
  "  }",
  "} catch (e) { dictCount = -1; dictUpdated = ''; }",
  "if (isNaN(dictCount)) dictCount = -1;",
  "var ds = null, domain = '';",
  "try {",
  "  var plugins = typeof pm !== 'undefined' && pm ? pm : new GlidePluginManager();",
  "  ds = String(plugins.isActive('com.glide.domain.msp_extensions')) === 'true' || String(plugins.isActive('com.glide.domain')) === 'true';",
  "} catch (e) { ds = null; }",
  "if (ds) { try { domain = String(gs.getSession().getCurrentDomainID() || ''); } catch (e) { domain = ''; } }",
  "return {",
  "  instanceName: p('instance_name'),",
  "  instanceId: p('instance_id'),",
  "  build: p('glide.buildtag'),",
  "  war: p('glide.war'),",
  "  timeZone: p('glide.sys.default.tz'),",
  "  dateFormat: p('glide.sys.date_format'),",
  "  timeFormat: p('glide.sys.time_format'),",
  "  dictCount: dictCount,",
  "  dictUpdated: dictUpdated,",
  "  domainSeparated: ds,",
  "  sessionDomain: domain",
  "};",
].join("\n");

export interface InstanceInfo {
  instanceName: string;
  /** The instance's sys_id (property instance_id; provisional, verify with B-219); "" when unset. */
  instanceId: string;
  build: string;
  war: string;
  timeZone: string;
  dateFormat: string;
  timeFormat: string;
  /** sys_dictionary rows at discover time; -1 when they could not be counted. */
  dictCount: number;
  /** Latest sys_updated_on in sys_dictionary; "" when unknown. */
  dictUpdated: string;
  /** Domain separation is active; null when the check failed (detection provisional, verify with B-219). */
  domainSeparated: boolean | null;
  /** The discovering session's domain sys_id when domain separated, else "". */
  sessionDomain: string;
}

export interface Extracted {
  info: InstanceInfo;
  datasets: Record<string, string[][]>;
  warnings: string[];
}

export class ExtractError extends Error {}

function describe(result: Awaited<ReturnType<ScriptExecutor["exec"]>>): string {
  return result.error?.message ?? result.platformError ?? result.message ?? "unknown failure";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const INFO_KEYS = ["instanceName", "build", "war", "timeZone", "dateFormat", "timeFormat"] as const;

/**
 * The B-305 fields: each is checked when present and defaults when absent (a provisional
 * property the platform does not answer must not fail the discover).
 */
const INFO_EXTRA: { [K in Exclude<keyof InstanceInfo, (typeof INFO_KEYS)[number]>]: [(value: unknown) => boolean, InstanceInfo[K]] } = {
  instanceId: [(v) => typeof v === "string", ""],
  dictCount: [(v) => typeof v === "number" && Number.isInteger(v) && v >= -1, -1],
  dictUpdated: [(v) => typeof v === "string", ""],
  domainSeparated: [(v) => typeof v === "boolean" || v === null, null],
  sessionDomain: [(v) => typeof v === "string", ""],
};

/** The instance info, or why its shape is wrong. */
export function checkInfo(value: unknown): InstanceInfo | string {
  if (!isRecord(value)) return `expected an object, got ${value === undefined ? "no result" : Array.isArray(value) ? "an array" : typeof value}`;
  const wrong: string[] = INFO_KEYS.filter((key) => typeof value[key] !== "string");
  if (wrong.length) return `${wrong.join(", ")} missing or not a string`;
  if (!(value.build as string).trim()) return "build is empty";
  const info: Record<string, unknown> = Object.fromEntries(INFO_KEYS.map((key) => [key, value[key]]));
  for (const [key, [valid, fallback]] of Object.entries(INFO_EXTRA) as Array<[string, [(value: unknown) => boolean, unknown]]>) {
    if (value[key] === undefined) info[key] = fallback;
    else if (valid(value[key])) info[key] = value[key];
    else wrong.push(key);
  }
  if (wrong.length) return `${wrong.join(", ")} of the wrong type`;
  return info as unknown as InstanceInfo;
}

type Page = { missing: true } | { rows: string[][]; count?: number } | { malformed: string };

/** Shape-checks one page answer: `rows` is an array of string arrays of the dataset's arity. */
export function checkPage(value: unknown, spec: DatasetSpec): Page {
  if (!isRecord(value)) return { malformed: `expected an object, got ${value === undefined ? "no result" : Array.isArray(value) ? "an array" : typeof value}` };
  if (value.missing === true) return { missing: true };
  const rows = value.rows;
  if (!Array.isArray(rows)) return { malformed: "rows is not an array" };
  for (let i = 0; i < rows.length; i++) {
    const row: unknown = rows[i];
    if (!Array.isArray(row) || row.length !== spec.fields.length || !row.every((cell) => typeof cell === "string")) {
      return { malformed: `row ${i + 1} is not ${spec.fields.length} strings` };
    }
  }
  const count = value.count;
  return typeof count === "number" && Number.isInteger(count) && count >= 0 ? { rows: rows as string[][], count } : { rows: rows as string[][] };
}

/** Pages allowed for a table of `count` rows: the count plus growth, and the closing short page. */
export function pageLimit(count: number | undefined, pageSize: number): number {
  return count === undefined ? MAX_PAGES_UNCOUNTED : Math.floor((count * GROWTH_ALLOWANCE) / pageSize) + 1;
}

function dedupe(rows: string[][], key: number[]): string[][] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const id = JSON.stringify(key.map((i) => row[i]));
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

async function extractDataset(
  executor: ScriptExecutor,
  spec: DatasetSpec,
  progress: (line: string) => void,
): Promise<{ rows: string[][] } | { failed: string }> {
  const rows: string[][] = [];
  const seenPages = new Set<string>();
  let limit = MAX_PAGES_UNCOUNTED;
  for (let index = 0; ; index++) {
    const run = await executor.exec(pageScript(spec, index * spec.pageSize));
    if (!run.ok) return { failed: describe(run) };
    const page = checkPage(run.result, spec);
    if ("missing" in page) return { failed: `table ${spec.table} does not exist` };
    if ("malformed" in page) return { failed: `page ${index + 1} is malformed: ${page.malformed}` };
    if (index === 0) limit = pageLimit(page.count, spec.pageSize);
    if (page.rows.length > 0) {
      const digest = createHash("sha256").update(JSON.stringify(page.rows)).digest("hex");
      if (seenPages.has(digest)) return { failed: `page ${index + 1} repeats an earlier page; the table ignores paging` };
      seenPages.add(digest);
    }
    rows.push(...page.rows);
    progress(`${spec.file}: ${rows.length}`);
    if (page.rows.length < spec.pageSize) return { rows };
    if (index + 1 >= limit) return { failed: `more than ${limit} pages of ${spec.pageSize} rows; the table keeps growing or ignores paging` };
  }
}

export async function extract(
  executor: ScriptExecutor,
  progress: (line: string) => void = () => undefined,
  datasets: DatasetSpec[] = DATASETS,
): Promise<Extracted> {
  const infoRun = await executor.exec(INSTANCE_SCRIPT);
  if (!infoRun.ok) throw new ExtractError(`instance info: ${describe(infoRun)}`);
  const info = checkInfo(infoRun.result);
  if (typeof info === "string") throw new ExtractError(`instance info is malformed: ${info}`);
  const out: Extracted = { info, datasets: {}, warnings: [] };

  for (const spec of datasets) {
    const got = await extractDataset(executor, spec, progress);
    if ("failed" in got) {
      if (!spec.optional) throw new ExtractError(`${spec.file}: ${got.failed}`);
      out.warnings.push(`${spec.file} skipped: ${got.failed}`);
      continue;
    }
    const rows = spec.key ? dedupe(got.rows, spec.key) : got.rows;
    if (rows.length < got.rows.length) out.warnings.push(`${spec.file}: ${got.rows.length - rows.length} duplicate rows dropped`);
    out.datasets[spec.file] = rows;
  }
  return out;
}
