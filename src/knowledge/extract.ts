// Pulls an instance's metadata through background scripts. Each dataset is a
// spec (table, query, fields); a generic ES5 page script returns one window of
// rows as compact arrays, and the extractor pages until a short page arrives.
// Only metadata is read: no business records.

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
}

const PAGE = 25_000;

export const DATASETS: DatasetSpec[] = [
  {
    file: "scopes",
    table: "sys_scope",
    query: "",
    fields: ["sys_id", "scope", "name", "version", "vendor", "sys_class_name", "js_level", "active"],
    order: ["scope"],
    pageSize: PAGE,
  },
  {
    file: "tables",
    table: "sys_db_object",
    query: "",
    fields: ["sys_id", "name", "label", "super_class", "sys_scope", "is_extendable"],
    order: ["name"],
    pageSize: PAGE,
  },
  {
    file: "fields",
    table: "sys_dictionary",
    query: "internal_type!=collection^nameISNOTEMPTY^elementISNOTEMPTY",
    fields: ["name", "element", "column_label", "internal_type", "reference", "max_length", "mandatory", "read_only", "active", "display", "sys_scope"],
    order: ["name", "element"],
    pageSize: PAGE,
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
  },
  {
    file: "business_rules",
    table: "sys_script",
    query: "",
    fields: ["sys_id", "collection", "name", "when", "order", "active", "action_insert", "action_update", "action_delete", "action_query", "sys_scope"],
    order: ["collection", "order", "name"],
    pageSize: PAGE,
  },
  {
    file: "client_scripts",
    table: "sys_script_client",
    query: "",
    fields: ["sys_id", "table", "name", "type", "field_name", "ui_type", "active", "sys_scope"],
    order: ["table", "name"],
    pageSize: PAGE,
  },
  {
    file: "ui_actions",
    table: "sys_ui_action",
    query: "",
    fields: ["sys_id", "table", "name", "action_name", "active", "client", "form_button", "list_button", "sys_scope"],
    order: ["table", "name"],
    pageSize: PAGE,
  },
  {
    file: "rest_apis",
    table: "sys_ws_definition",
    query: "",
    fields: ["sys_id", "name", "base_uri", "active", "sys_scope"],
    order: ["base_uri"],
    pageSize: PAGE,
    optional: true,
  },
  {
    file: "flows",
    table: "sys_hub_flow",
    query: "",
    fields: ["sys_id", "name", "type", "status", "active", "sys_scope"],
    order: ["name"],
    pageSize: PAGE,
    optional: true,
  },
  {
    file: "relationships",
    table: "sys_relationship",
    query: "",
    fields: ["sys_id", "name", "basic_apply_to", "basic_query_from", "advanced", "sys_scope"],
    order: ["name"],
    pageSize: PAGE,
    optional: true,
  },
  {
    file: "plugins",
    table: "v_plugin",
    query: "active=active",
    fields: ["id", "name", "version"],
    order: ["id"],
    pageSize: PAGE,
    optional: true,
  },
];

/** ES5 page script: one window of rows as arrays, in `fields` order. */
export function pageScript(spec: DatasetSpec, start: number): string {
  const order = [...spec.order, "sys_id"];
  return [
    `var T = ${JSON.stringify(spec.table)}, Q = ${JSON.stringify(spec.query)};`,
    `var F = ${JSON.stringify(spec.fields)}, O = ${JSON.stringify(order)};`,
    "var gr = new GlideRecord(T);",
    "if (!gr.isValid()) return { missing: true, rows: [] };",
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
    "return { rows: rows };",
  ].join("\n");
}

export const INSTANCE_SCRIPT = [
  "var p = function (n) { return String(gs.getProperty(n, '') || ''); };",
  "return {",
  "  instanceName: p('instance_name'),",
  "  build: p('glide.buildtag'),",
  "  war: p('glide.war'),",
  "  timeZone: p('glide.sys.default.tz'),",
  "  dateFormat: p('glide.sys.date_format'),",
  "  timeFormat: p('glide.sys.time_format'),",
  "  discoveredBy: gs.getUserName()",
  "};",
].join("\n");

export interface InstanceInfo {
  instanceName: string;
  build: string;
  war: string;
  timeZone: string;
  dateFormat: string;
  timeFormat: string;
  discoveredBy: string;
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

export async function extract(
  executor: ScriptExecutor,
  progress: (line: string) => void = () => undefined,
  datasets: DatasetSpec[] = DATASETS,
): Promise<Extracted> {
  const infoRun = await executor.exec(INSTANCE_SCRIPT);
  if (!infoRun.ok) throw new ExtractError(`instance info: ${describe(infoRun)}`);
  const out: Extracted = { info: infoRun.result as InstanceInfo, datasets: {}, warnings: [] };

  for (const spec of datasets) {
    const rows: string[][] = [];
    let start = 0;
    let failed: string | undefined;
    for (;;) {
      const page = await executor.exec(pageScript(spec, start));
      if (!page.ok) {
        failed = describe(page);
        break;
      }
      const value = page.result as { missing?: boolean; rows?: string[][] } | undefined;
      if (value?.missing) {
        failed = `table ${spec.table} does not exist`;
        break;
      }
      const got = value?.rows ?? [];
      rows.push(...got);
      progress(`${spec.file}: ${rows.length}`);
      if (got.length < spec.pageSize) break;
      start += spec.pageSize;
    }
    if (failed) {
      if (!spec.optional) throw new ExtractError(`${spec.file}: ${failed}`);
      out.warnings.push(`${spec.file} skipped: ${failed}`);
      continue;
    }
    out.datasets[spec.file] = rows;
  }
  return out;
}
