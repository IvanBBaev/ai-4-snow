// Read-side views over a stored knowledge base, rendered as compact Markdown
// for agents: one table with everything it inherits, and a name/label search.

import { currentBuild, readTsv, type Row, type Snapshot } from "./store.js";

const MAX_CHOICES_PER_FIELD = 20;
const MAX_LIST = 40;


/** Code-point order (never localeCompare): the same bytes whatever LANG is (KNW G8). */
export function byCodePoint(a: string, b: string): number {
  const left = [...a];
  const right = [...b];
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const diff = (left[i]?.codePointAt(0) ?? 0) - (right[i]?.codePointAt(0) ?? 0);
    if (diff !== 0) return diff;
  }
  return left.length - right.length;
}

export interface Knowledge {
  tables: Map<string, Row>;
  fieldsByTable: Map<string, Row[]>;
  choices: Map<string, Row[]>;
  relations: Row[];
  children: Map<string, string[]>;
  code: Record<string, Row[]>;
}

function groupBy(rows: Row[], key: (row: Row) => string): Map<string, Row[]> {
  const map = new Map<string, Row[]>();
  for (const row of rows) {
    const k = key(row);
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
}

/** Loads one build: the current one, or `build` when the command already resolved it. */
export function loadKnowledge(instance: string, home?: string, build: Snapshot | undefined = currentBuild(instance, home)): Knowledge {
  const read = (file: string): Row[] => readTsv(instance, file, home, build);
  const tables = new Map(read("tables").map((row) => [row.name ?? "", row]));
  const children = new Map<string, string[]>();
  for (const row of tables.values()) {
    if (!row.parent) continue;
    const list = children.get(row.parent);
    if (list) list.push(row.name ?? "");
    else children.set(row.parent, [row.name ?? ""]);
  }
  return {
    tables,
    fieldsByTable: groupBy(read("fields"), (row) => row.table ?? ""),
    choices: groupBy(read("choices"), (row) => `${row.table}.${row.field}`),
    relations: read("relations"),
    children,
    code: {
      business_rules: read("business_rules"),
      client_scripts: read("client_scripts"),
      ui_actions: read("ui_actions"),
    },
  };
}

/** The table itself, then its parent, up to the root. */
export function ancestry(kb: Knowledge, table: string): string[] {
  const chain: string[] = [];
  let current: string | undefined = table;
  while (current && !chain.includes(current) && kb.tables.has(current)) {
    chain.push(current);
    current = kb.tables.get(current)?.parent || undefined;
  }
  return chain;
}

const cell = (value: string | undefined): string => (value ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");

function capped(items: string[], max = MAX_LIST): string {
  return items.length > max ? `${items.slice(0, max).join(", ")}, … (+${items.length - max})` : items.join(", ");
}

/** Inherited fields worth showing by default (besides mandatory and display ones). */
const KEY_FIELDS = new Set([
  "sys_id", "number", "name", "short_description", "description", "state", "active", "priority", "category",
  "assigned_to", "assignment_group", "opened_by", "opened_at", "closed_at", "sys_created_on", "sys_updated_on",
]);
const DEFAULT_REFS = 15;
const DEFAULT_CODE = 10;

export interface TableViewOptions {
  /** Every inherited field and the long lists (the pre-B-310 card). */
  all?: boolean;
}

export function tableView(kb: Knowledge, name: string, options: TableViewOptions = {}): string | undefined {
  const all = Boolean(options.all);
  const table = kb.tables.get(name);
  if (!table) return undefined;
  const chain = ancestry(kb, name);
  const lines: string[] = [];
  lines.push(`# ${name} — ${table.label}`);
  lines.push(
    `scope: ${table.scope || "global"} · extends: ${chain.length > 1 ? chain.slice(1).join(" → ") : "(none)"} · extendable: ${table.extendable === "true" ? "yes" : "no"}`,
  );
  const kids = (kb.children.get(name) ?? []).sort(byCodePoint);
  if (kids.length) lines.push(`children (${kids.length}): ${capped(kids)}`);

  // Closest definition of each field wins (a child may redefine a parent's field).
  const seen = new Set<string>();
  let hidden = 0;
  const withChoices: Array<{ field: string; values: Row[] }> = [];
  lines.push("", "## Fields", "", "| field | label | type | reference | flags | defined on |", "|---|---|---|---|---|---|");
  for (const owner of chain) {
    const fields = [...(kb.fieldsByTable.get(owner) ?? [])].sort((a, b) => byCodePoint(a.field ?? "", b.field ?? ""));
    for (const f of fields) {
      const field = f.field ?? "";
      if (seen.has(field)) continue;
      seen.add(field);
      // By default: own fields, plus inherited fields an agent nearly always needs.
      if (!all && owner !== name && !KEY_FIELDS.has(field) && f.mandatory !== "true" && f.display !== "true") {
        hidden++;
        continue;
      }
      const flags = [
        f.mandatory === "true" ? "mandatory" : "",
        f.read_only === "true" ? "read-only" : "",
        f.display === "true" ? "display" : "",
        f.active === "false" ? "inactive" : "",
      ].filter(Boolean).join(" ");
      lines.push(`| ${field} | ${cell(f.label)} | ${f.type} | ${f.reference ?? ""} | ${flags} | ${owner === name ? "" : owner} |`);
      for (const source of chain) {
        const values = kb.choices.get(`${source}.${field}`);
        if (values?.length) {
          withChoices.push({ field, values });
          break;
        }
      }
    }
  }

  if (hidden) lines.push(`(+${hidden} more inherited fields: kb table ${name} --all)`);

  if (withChoices.length) {
    lines.push("", "## Choices", "");
    for (const { field, values } of withChoices) {
      const shown = values.slice(0, MAX_CHOICES_PER_FIELD).map((c) => `${c.value}=${c.label}`);
      const more = values.length > MAX_CHOICES_PER_FIELD ? ` … (+${values.length - MAX_CHOICES_PER_FIELD})` : "";
      lines.push(`- ${field}: ${shown.join(", ")}${more}`);
    }
  }

  const targets = new Set(chain);
  const incoming = kb.relations.filter((r) => targets.has(r.target ?? "")).map((r) => `${r.table}.${r.field}${r.target === name ? "" : ` (→${r.target})`}`);
  if (incoming.length) lines.push("", `## Referenced by (${incoming.length})`, "", capped(incoming.sort(byCodePoint), all ? MAX_LIST : DEFAULT_REFS));

  const onTable = (rows: Row[] | undefined): Row[] => (rows ?? []).filter((r) => targets.has(r.table ?? ""));
  const brs = onTable(kb.code.business_rules);
  if (brs.length) {
    lines.push("", `## Business rules (${brs.length}, incl. parents)`, "");
    for (const r of brs.slice(0, all ? MAX_LIST : DEFAULT_CODE)) {
      const ops = ["insert", "update", "delete", "query"].filter((op) => r[op] === "true").join("/");
      lines.push(`- ${r.when} ${r.order} ${r.name} [${ops}]${r.table === name ? "" : ` (on ${r.table})`}${r.active === "true" ? "" : " inactive"} · ${r.scope} · ${r.sys_id}`);
    }
    if (brs.length > (all ? MAX_LIST : DEFAULT_CODE)) lines.push(`- … (+${brs.length - (all ? MAX_LIST : DEFAULT_CODE)})`);
  }
  const cs = onTable(kb.code.client_scripts);
  if (cs.length) {
    lines.push("", `## Client scripts (${cs.length})`, "");
    for (const r of cs.slice(0, all ? MAX_LIST : DEFAULT_CODE)) lines.push(`- ${r.type}${r.field ? `(${r.field})` : ""} ${r.name}${r.table === name ? "" : ` (on ${r.table})`}${r.active === "true" ? "" : " inactive"} · ${r.sys_id}`);
    if (cs.length > (all ? MAX_LIST : DEFAULT_CODE)) lines.push(`- … (+${cs.length - (all ? MAX_LIST : DEFAULT_CODE)})`);
  }
  const ua = onTable(kb.code.ui_actions);
  if (ua.length) {
    lines.push("", `## UI actions (${ua.length})`, "");
    lines.push(capped(ua.map((r) => `${r.name}${r.active === "true" ? "" : " (inactive)"}`), all ? MAX_LIST : DEFAULT_CODE));
  }
  return `${lines.join("\n")}\n`;
}

export function search(kb: Knowledge, term: string): string {
  const needle = term.toLowerCase();
  const hit = (...values: Array<string | undefined>): boolean => values.some((v) => (v ?? "").toLowerCase().includes(needle));
  const tables = [...kb.tables.values()].filter((t) => hit(t.name, t.label));
  const fields: Row[] = [];
  for (const rows of kb.fieldsByTable.values()) for (const f of rows) if (hit(f.field, f.label)) fields.push(f);
  const lines = [`# "${term}"`, "", `## Tables (${tables.length})`, ""];
  for (const t of tables.slice(0, MAX_LIST)) lines.push(`- ${t.name} — ${t.label}${t.parent ? ` (extends ${t.parent})` : ""} · ${t.scope}`);
  if (tables.length > MAX_LIST) lines.push(`- … (+${tables.length - MAX_LIST})`);
  lines.push("", `## Fields (${fields.length})`, "");
  for (const f of fields.slice(0, MAX_LIST * 2)) lines.push(`- ${f.table}.${f.field} — ${f.label} · ${f.type}${f.reference ? `→${f.reference}` : ""}`);
  if (fields.length > MAX_LIST * 2) lines.push(`- … (+${fields.length - MAX_LIST * 2})`);
  return `${lines.join("\n")}\n`;
}

/** One field (≤ 300 tokens): where it is defined, its type, flags, choices and its references. */
export function fieldView(kb: Knowledge, table: string, field: string): string | undefined {
  if (!kb.tables.has(table)) return undefined;
  const chain = ancestry(kb, table);
  let row: Row | undefined;
  let owner = "";
  for (const candidate of chain) {
    row = kb.fieldsByTable.get(candidate)?.find((f) => f.field === field);
    if (row) {
      owner = candidate;
      break;
    }
  }
  if (!row) return undefined;
  const flags = [row.mandatory === "true" ? "mandatory" : "", row.read_only === "true" ? "read-only" : "", row.display === "true" ? "display" : "", row.active === "false" ? "inactive" : ""].filter(Boolean);
  const lines = [`# ${table}.${field} — ${row.label}`];
  lines.push(`type: ${row.type}${row.reference ? ` → ${row.reference}` : ""}${row.max_length ? ` · max ${row.max_length}` : ""}${flags.length ? ` · ${flags.join(" ")}` : ""}`);
  lines.push(`defined on: ${owner}${owner === table ? "" : " (inherited)"} · scope: ${row.scope || "global"}`);
  const redefined = chain.filter((t) => t !== owner && kb.fieldsByTable.get(t)?.some((f) => f.field === field));
  if (redefined.length) lines.push(`also defined on: ${redefined.join(", ")}`);
  for (const source of chain) {
    const values = kb.choices.get(`${source}.${field}`);
    if (values?.length) {
      const shown = values.slice(0, MAX_CHOICES_PER_FIELD).map((c) => `${c.value}=${c.label}`);
      lines.push(`choices (${values.length}${source === table ? "" : `, on ${source}`}): ${shown.join(", ")}${values.length > MAX_CHOICES_PER_FIELD ? ", …" : ""}`);
      break;
    }
  }
  if (row.reference) {
    const back = kb.relations.filter((r) => r.target === row?.reference && !(r.table === owner && r.field === field)).length;
    lines.push(`${back} other field(s) also reference ${row.reference}`);
  }
  lines.push(`table card: ai-4-snow kb table ${table}`);
  return `${lines.join("\n")}\n`;
}
