// Writes and reads the per-instance knowledge base:
//   ~/.config/ai-4-snow/knowledge/<instance>/
//     meta.json, INDEX.md, scopes.tsv, tables.tsv, fields.tsv, choices.tsv,
//     relations.tsv, script_includes.tsv, business_rules.tsv, client_scripts.tsv,
//     ui_actions.tsv, rest_apis.tsv, flows.tsv, relationships.tsv, plugins.tsv
// TSV with a header row; tabs, newlines and backslashes inside values are escaped.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { configHome } from "../config.js";
import { ExtractError, type Extracted, type InstanceInfo } from "./extract.js";

export const FORMAT_VERSION = 1;
/** Every real instance has far more tables than this; fewer means a broken extraction. */
export const MIN_TABLES = 100;
export const REQUIRED_TABLES = ["sys_user", "task"];

export interface KnowledgeMeta {
  format: number;
  instance: string;
  host: string;
  discoveredAt: string;
  durationMs: number;
  info: InstanceInfo;
  counts: Record<string, number>;
  warnings: string[];
}

export function knowledgeDir(instance: string, home: string = configHome()): string {
  return path.join(home, "knowledge", instance);
}

export function readMeta(instance: string, home?: string): KnowledgeMeta | undefined {
  const file = path.join(knowledgeDir(instance, home), "meta.json");
  if (!existsSync(file)) return undefined;
  try {
    const meta = JSON.parse(readFileSync(file, "utf8")) as KnowledgeMeta;
    return meta.format === FORMAT_VERSION && usableMeta(meta) ? meta : undefined;
  } catch {
    return undefined;
  }
}

/** A stored meta.json that breaks the invariants (e.g. written by an older build) counts as missing. */
function usableMeta(meta: KnowledgeMeta): boolean {
  const tables = meta.counts?.tables ?? 0;
  const fields = meta.counts?.fields ?? 0;
  return typeof meta.info?.build === "string" && meta.info.build.trim() !== "" && tables >= MIN_TABLES && fields >= tables;
}

/** Why a knowledge base must not replace the previous one; empty when it is sound. */
export function invariantViolations(info: InstanceInfo, counts: Record<string, number>, tableNames: Iterable<string>): string[] {
  const violations: string[] = [];
  const tables = counts.tables ?? 0;
  const fields = counts.fields ?? 0;
  if (tables < MIN_TABLES) violations.push(`${tables} tables (expected at least ${MIN_TABLES})`);
  const names = new Set(tableNames);
  const absent = REQUIRED_TABLES.filter((name) => !names.has(name));
  if (absent.length) violations.push(`${absent.join(" and ")} not among the tables`);
  if (fields < tables) violations.push(`${fields} fields for ${tables} tables`);
  if (typeof info?.build !== "string" || !info.build.trim()) violations.push("empty build tag");
  return violations;
}

export function escapeTsv(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");
}

export function unescapeTsv(value: string): string {
  return value.replace(/\\(\\|t|n|r)/g, (_, c: string) => (c === "t" ? "\t" : c === "n" ? "\n" : c === "r" ? "\r" : "\\"));
}

export function toTsv(header: string[], rows: string[][]): string {
  return [header, ...rows].map((row) => row.map(escapeTsv).join("\t")).join("\n") + "\n";
}

export type Row = Record<string, string>;

export function readTsv(instance: string, file: string, home?: string): Row[] {
  const full = path.join(knowledgeDir(instance, home), `${file}.tsv`);
  if (!existsSync(full)) return [];
  const lines = readFileSync(full, "utf8").split("\n").filter((line) => line.length > 0);
  const header = (lines.shift() ?? "").split("\t");
  return lines.map((line) => {
    const cells = line.split("\t");
    const row: Row = {};
    header.forEach((name, i) => (row[name] = unescapeTsv(cells[i] ?? "")));
    return row;
  });
}

const bool = (value: string | undefined): string => (value === "1" || value === "true" ? "true" : "false");

/** Turns raw extracted rows into the stored files (scope sys_ids → scope names, etc.). */
export function buildFiles(extracted: Extracted): Record<string, string> {
  const d = extracted.datasets;
  const scopeName = new Map<string, string>([["global", "global"]]);
  for (const [sysId = "", scope = ""] of d.scopes ?? []) scopeName.set(sysId, scope);
  const scopeOf = (sysId: string | undefined): string => scopeName.get(sysId ?? "") ?? (sysId || "");
  const tableName = new Map<string, string>();
  for (const [sysId = "", name = ""] of d.tables ?? []) tableName.set(sysId, name);

  const files: Record<string, string> = {};
  files.scopes = toTsv(
    ["sys_id", "scope", "name", "version", "vendor", "class", "js_level", "active"],
    (d.scopes ?? []).map((r) => [r[0] ?? "", r[1] ?? "", r[2] ?? "", r[3] ?? "", r[4] ?? "", r[5] ?? "", r[6] ?? "", bool(r[7])]),
  );
  files.tables = toTsv(
    ["name", "label", "parent", "scope", "extendable"],
    (d.tables ?? []).map((r) => [r[1] ?? "", r[2] ?? "", tableName.get(r[3] ?? "") ?? "", scopeOf(r[4]), bool(r[5])]),
  );
  const fieldRows = (d.fields ?? []).map((r) => [
    r[0] ?? "", r[1] ?? "", r[2] ?? "", r[3] ?? "", r[4] ?? "", r[5] ?? "",
    bool(r[6]), bool(r[7]), bool(r[8]), bool(r[9]), scopeOf(r[10]),
  ]);
  files.fields = toTsv(
    ["table", "field", "label", "type", "reference", "max_length", "mandatory", "read_only", "active", "display", "scope"],
    fieldRows,
  );
  files.relations = toTsv(
    ["table", "field", "type", "target"],
    fieldRows.filter((r) => r[4] && (r[3] === "reference" || r[3] === "glide_list")).map((r) => [r[0] ?? "", r[1] ?? "", r[3] ?? "", r[4] ?? ""]),
  );
  files.choices = toTsv(["table", "field", "value", "label", "sequence"], d.choices ?? []);

  const code: Array<[string, string[], number[]]> = [
    ["script_includes", ["sys_id", "api_name", "active", "client_callable", "access", "scope"], [2, 3]],
    ["business_rules", ["sys_id", "table", "name", "when", "order", "active", "insert", "update", "delete", "query", "scope"], [5, 6, 7, 8, 9]],
    ["client_scripts", ["sys_id", "table", "name", "type", "field", "ui_type", "active", "scope"], [6]],
    ["ui_actions", ["sys_id", "table", "name", "action_name", "active", "client", "form_button", "list_button", "scope"], [4, 5, 6, 7]],
    ["rest_apis", ["sys_id", "name", "base_uri", "active", "scope"], [3]],
    ["flows", ["sys_id", "name", "type", "status", "active", "scope"], [4]],
    ["relationships", ["sys_id", "name", "applies_to", "queries_from", "advanced", "scope"], [4]],
  ];
  for (const [file, header, boolColumns] of code) {
    const rows = d[file];
    if (!rows) continue;
    const scopeColumn = header.length - 1;
    files[file] = toTsv(
      header,
      rows.map((r) => r.map((v, i) => (i === scopeColumn ? scopeOf(v) : boolColumns.includes(i) ? bool(v) : v))),
    );
  }
  if (d.plugins) files.plugins = toTsv(["id", "name", "version"], d.plugins);
  return files;
}

function indexMarkdown(meta: KnowledgeMeta): string {
  const c = meta.counts;
  return `# Instance knowledge: ${meta.instance} (${meta.host})

Discovered ${meta.discoveredAt} by ${meta.info.discoveredBy} · build \`${meta.info.build}\`
Time zone ${meta.info.timeZone || "?"} · date format ${meta.info.dateFormat || "?"}

Metadata only (no business records). Refresh with \`ai-4-snow discover -i ${meta.instance}\`.

| File | Rows | Columns |
|---|---|---|
| tables.tsv | ${c.tables ?? 0} | name, label, parent, scope, extendable |
| fields.tsv | ${c.fields ?? 0} | table, field, label, type, reference, max_length, mandatory, read_only, active, display, scope |
| relations.tsv | ${c.relations ?? 0} | table, field, type (reference / glide_list), target |
| choices.tsv | ${c.choices ?? 0} | table, field, value, label, sequence |
| scopes.tsv | ${c.scopes ?? 0} | sys_id, scope, name, version, vendor, class, js_level, active |
| script_includes.tsv | ${c.script_includes ?? 0} | sys_id, api_name, active, client_callable, access, scope |
| business_rules.tsv | ${c.business_rules ?? 0} | sys_id, table, name, when, order, active, insert, update, delete, query, scope |
| client_scripts.tsv | ${c.client_scripts ?? 0} | sys_id, table, name, type, field, ui_type, active, scope |
| ui_actions.tsv | ${c.ui_actions ?? 0} | sys_id, table, name, action_name, active, client, form_button, list_button, scope |
| rest_apis.tsv | ${c.rest_apis ?? 0} | sys_id, name, base_uri, active, scope |
| flows.tsv | ${c.flows ?? 0} | sys_id, name, type, status, active, scope |
| relationships.tsv | ${c.relationships ?? 0} | sys_id, name, applies_to, queries_from, advanced, scope |
| plugins.tsv | ${c.plugins ?? 0} | id, name, version (active plugins) |

Fields are stored on the table that defines them; a table also has its parents' fields.
\`ai-4-snow kb table <name> -i ${meta.instance}\` shows the full picture (inherited fields,
choices, references in and out, code on the table). \`ai-4-snow kb search <term>\` finds
tables and fields by name or label.
${meta.warnings.length ? `\nWarnings:\n${meta.warnings.map((w) => `- ${w}`).join("\n")}\n` : ""}`;
}

/**
 * Writes the knowledge base atomically (new folder, then swap). Throws ExtractError,
 * leaving the previous knowledge untouched, when the extraction breaks an invariant.
 */
export function writeKnowledge(
  instance: string,
  host: string,
  extracted: Extracted,
  durationMs: number,
  home?: string,
): KnowledgeMeta {
  const files = buildFiles(extracted);
  const counts: Record<string, number> = {};
  for (const [name, body] of Object.entries(files)) counts[name] = Math.max(0, body.split("\n").length - 2);
  const violations = invariantViolations(extracted.info, counts, (extracted.datasets.tables ?? []).map((row) => row[1] ?? ""));
  if (violations.length) throw new ExtractError(`the extracted knowledge is implausible: ${violations.join("; ")}`);
  const meta: KnowledgeMeta = {
    format: FORMAT_VERSION,
    instance,
    host,
    discoveredAt: new Date().toISOString(),
    durationMs,
    info: extracted.info,
    counts,
    warnings: extracted.warnings,
  };
  const dir = knowledgeDir(instance, home);
  const staging = `${dir}.staging-${process.pid}`;
  rmSync(staging, { recursive: true, force: true });
  try {
    mkdirSync(staging, { recursive: true, mode: 0o700 });
    for (const [name, body] of Object.entries(files)) writeFileSync(path.join(staging, `${name}.tsv`), body, { mode: 0o600 });
    writeFileSync(path.join(staging, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
    writeFileSync(path.join(staging, "INDEX.md"), indexMarkdown(meta), { mode: 0o600 });
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  rmSync(dir, { recursive: true, force: true });
  renameSync(staging, dir);
  return meta;
}
