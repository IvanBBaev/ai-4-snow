// Read-side views over a stored knowledge base, rendered as compact Markdown
// for agents: one table with everything it inherits, and a name/label search.

import { maskText } from "../mask/index.js";
import { domainLabel, domainNames, GLOBAL_DOMAIN, groupVariants, type Variant } from "./domains.js";
import { currentBuild, domainNamesKept, isSeparatedBuild, readTsv, type Row, type Snapshot } from "./store.js";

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
  /** Joined tables of each database view (db_view_tables.tsv), by view name. */
  views: ReadonlyMap<string, Row[]>;
  fieldsByTable: ReadonlyMap<string, Row[]>;
  choices: ReadonlyMap<string, Row[]>;
  /** Dictionary overrides by `<table>.<field>`, `<table>` being the table they apply on. */
  overrides: ReadonlyMap<string, Row>;
  relations: Row[];
  children: Map<string, string[]>;
  code: Record<string, Row[]>;
  /** Domain names by sys_id (domains.tsv); only the global domain unless domain separated (B-611). */
  domains: Map<string, string>;
  /** The instance is domain separated (meta.json). */
  separated: boolean;
  /**
   * index.db (B-602, index-db.ts) when the knowledge was opened through it: the maps above
   * then read one key at a time, and the helpers below query it instead of filtering a whole
   * dataset. Absent when the knowledge was read from the TSV files.
   */
  index?: KnowledgeIndex;
}

/** The datasets of `Knowledge.code`: the code and the policies (B-636) that act on a table. */
export const CODE_DATASETS = [
  "business_rules",
  "client_scripts",
  "ui_actions",
  "ui_policies",
  "ui_policy_actions",
  "data_policies",
  "data_policy_rules",
  "acls",
] as const;

/** The datasets read by a column value (rowsWhere). */
export type IndexedDataset = "relations" | (typeof CODE_DATASETS)[number];

/** What index.db answers without loading a dataset; every answer equals the TSV path's. */
export interface KnowledgeIndex {
  /** Rows of `dataset` whose `column` is one of `values`, in file order. */
  rowsWhere(dataset: IndexedDataset, column: string, values: readonly string[]): Row[];
  /** Names of the tables whose name or label holds every find token (a superset of find's matches). */
  findTables(words: readonly string[]): string[];
  /** Fields whose name or label holds every find token (a superset of find's matches), in file order. */
  findFields(words: readonly string[]): Row[];
  /** The tables that define a field named `field`. */
  tablesWithField(field: string): ReadonlySet<string>;
  close(): void;
}

/** Rows of `dataset` whose `column` is one of `values`, in file order. */
export function rowsWhere(kb: Knowledge, dataset: IndexedDataset, column: string, values: Iterable<string>): Row[] {
  const wanted = [...new Set(values)];
  if (kb.index) return kb.index.rowsWhere(dataset, column, wanted);
  const set = new Set(wanted);
  return (dataset === "relations" ? kb.relations : (kb.code[dataset] ?? [])).filter((row) => set.has(row[column] ?? ""));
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
    views: groupBy(read("db_view_tables"), (row) => row.view ?? ""),
    fieldsByTable: groupBy(read("fields"), (row) => row.table ?? ""),
    choices: groupBy(read("choices"), (row) => `${row.table}.${row.field}`),
    overrides: new Map(read("overrides").map((row) => [`${row.table}.${row.field}`, row])),
    relations: read("relations"),
    children,
    code: Object.fromEntries(CODE_DATASETS.map((dataset) => [dataset, read(dataset)])),
    domains: domainNames(read("domains"), domainNamesKept(instance, home, build)),
    separated: isSeparatedBuild(instance, home, build),
  };
}

/**
 * `ACLs 6 (own 2, parents 1, * 3; active 5)`: rows of one kind on a table, counted by the table they
 * are on, so a table with none of its own never looks as if it had (B-636); "" without rows.
 */
export function countedByTable(label: string, rows: readonly Row[], name: string): string {
  if (!rows.length) return "";
  const own = rows.filter((row) => row.table === name).length;
  const every = rows.filter((row) => row.table === "*").length;
  const parents = rows.length - own - every;
  const active = rows.filter((row) => row.active === "true").length;
  return `${label} ${rows.length} (own ${own}, parents ${parents}${every ? `, * ${every}` : ""}; active ${active})`;
}

/**
 * What the five policy datasets leave out on a domain-separated instance, for every view that counts or lists them. `domains`:
 * the UI and data policies shown carry their domains (FIX-259); a build made before, and a list of ACLs alone, show none.
 */
export const policyDomainsNote = (domains: boolean): string =>
  `Policies and ACLs are those the discovering session sees, also after --all-domains: other domains may have more${
    domains
      ? ". A UI or data policy outside global shows its domain, and one overridden in another domain shows under the policy it overrides; an ACL's domain is not in the knowledge."
      : ", and a record's domain is not in the knowledge."
  }`;

/** Whether these UI and data policy rows carry their domains: a build made before FIX-259 stored no domain column for them. */
export const policyDomainsKnown = (rows: readonly Row[]): boolean => rows.some((row) => row.domain !== undefined);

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

/** An attribute's value where an override sets it, and the table that override is on. */
export interface Overridden {
  value: string;
  on: string;
}

export interface FieldOverrides {
  default?: Overridden;
  mandatory?: Overridden;
  read_only?: Overridden;
  reference_qual?: Overridden;
}

const OVERRIDABLE: Array<[keyof FieldOverrides, string, string]> = [
  ["default", "default_override", "default_value"],
  ["mandatory", "mandatory_override", "mandatory"],
  ["read_only", "read_only_override", "read_only"],
  ["reference_qual", "ref_qual_override", "reference_qual"],
];

/**
 * The overrides that apply to `field` (defined on `owner`) as seen from `chain[0]`: per
 * attribute, the closest table of the chain below the owner whose override sets it.
 */
export function overridesOf(kb: Knowledge, chain: string[], owner: string, field: string): FieldOverrides {
  const found: FieldOverrides = {};
  for (const table of chain) {
    if (table === owner) break;
    const row = kb.overrides.get(`${table}.${field}`);
    if (!row) continue;
    for (const [key, flag, column] of OVERRIDABLE) if (!found[key] && row[flag] === "true") found[key] = { value: row[column] ?? "", on: table };
  }
  return found;
}

/** A field's flags with its overrides applied. */
function flagsOf(f: Row, o: FieldOverrides): string[] {
  return [
    (o.mandatory?.value ?? f.mandatory) === "true" ? "mandatory" : "",
    (o.read_only?.value ?? f.read_only) === "true" ? "read-only" : "",
    f.display === "true" ? "display" : "",
    f.active === "false" ? "inactive" : "",
  ].filter(Boolean);
}

const MAX_OVERRIDE_VALUE = 200;
const shortValue = (value: string): string => (value.length > MAX_OVERRIDE_VALUE ? `${value.slice(0, MAX_OVERRIDE_VALUE)}…` : value);

/** The overridden values, e.g. `default 2 · mandatory yes (overridden on incident)`. */
function describeOverrides(o: FieldOverrides): string {
  const parts: Array<[string, Overridden]> = [];
  const yesNo = (value: string): string => (value === "true" ? "yes" : "no");
  if (o.default) parts.push([`default ${o.default.value === "" ? "(empty)" : shortValue(maskText(o.default.value))}`, o.default]);
  if (o.mandatory) parts.push([`mandatory ${yesNo(o.mandatory.value)}`, o.mandatory]);
  if (o.read_only) parts.push([`read-only ${yesNo(o.read_only.value)}`, o.read_only]);
  // A default and a qualifier are masked again: an older build stored a default as it is, and a qualifier less masked.
  // The qualifier is whole (OD-17).
  if (o.reference_qual)
    parts.push([`reference qualifier ${o.reference_qual.value === "" ? "(empty)" : maskText(o.reference_qual.value, "query")}`, o.reference_qual]);
  const tables = new Set(parts.map(([, { on }]) => on));
  if (tables.size === 1) return `${parts.map(([text]) => text).join(" · ")} (overridden on ${[...tables][0]})`;
  return parts.map(([text, { on }]) => `${text} (overridden on ${on})`).join(" · ");
}

const overriddenOn = (o: FieldOverrides): string[] => [...new Set(Object.values(o).map((value: Overridden) => value.on))];

const cell = (value: string | undefined): string => (value ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");

function capped(items: string[], max = MAX_LIST): string {
  return items.length > max ? `${items.slice(0, max).join(", ")}, … (+${items.length - max})` : items.join(", ");
}

/** Inherited fields worth showing by default (besides mandatory and display ones). */
const KEY_FIELDS = new Set([
  "sys_id",
  "number",
  "name",
  "short_description",
  "description",
  "state",
  "active",
  "priority",
  "category",
  "assigned_to",
  "assignment_group",
  "opened_by",
  "opened_at",
  "closed_at",
  "sys_created_on",
  "sys_updated_on",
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
  lines.push(...kindLines(kb, name, table));

  // Closest definition of each field wins (a child may redefine a parent's field).
  const seen = new Set<string>();
  let hidden = 0;
  const withChoices: Array<{ field: string; values: Row[]; on?: string }> = [];
  const overridden: Array<{ field: string; overrides: FieldOverrides }> = [];
  lines.push("", "## Fields", "", "| field | label | type | reference | flags | defined on |", "|---|---|---|---|---|---|");
  for (const owner of chain) {
    const fields = [...(kb.fieldsByTable.get(owner) ?? [])].sort((a, b) => byCodePoint(a.field ?? "", b.field ?? ""));
    for (const f of fields) {
      const field = f.field ?? "";
      if (seen.has(field)) continue;
      seen.add(field);
      const o = overridesOf(kb, chain, owner, field);
      const on = overriddenOn(o);
      const flags = flagsOf(f, o);
      // By default: own fields, plus inherited fields an agent nearly always needs or that an override changes.
      if (!all && owner !== name && !KEY_FIELDS.has(field) && !flags.includes("mandatory") && f.display !== "true" && !on.length) {
        hidden++;
        continue;
      }
      const definedOn = [owner === name ? "" : owner, ...on.map((t) => `overridden on ${t}`)].filter(Boolean).join(" · ");
      lines.push(`| ${field} | ${cell(f.label)} | ${f.type} | ${f.reference ?? ""} | ${flags.join(" ")} | ${definedOn} |`);
      if (on.length) overridden.push({ field, overrides: o });
      for (const source of chain) {
        const values = kb.choices.get(`${source}.${field}`);
        if (values?.length) {
          // Choices on a table below the field's owner replace the owner's list there.
          const below = source !== owner && chain.indexOf(source) < chain.indexOf(owner);
          withChoices.push({ field, values, ...(below ? { on: source } : {}) });
          break;
        }
      }
    }
  }

  if (hidden) lines.push(`(+${hidden} more inherited fields: kb table ${name} --all)`);

  if (overridden.length) {
    lines.push("", "## Overrides", "");
    for (const { field, overrides } of overridden) lines.push(`- ${field}: ${cell(describeOverrides(overrides))}`);
  }

  if (withChoices.length) {
    lines.push("", "## Choices", "");
    for (const { field, values, on } of withChoices) {
      const shown = values.slice(0, MAX_CHOICES_PER_FIELD).map((c) => `${c.value}=${c.label}`);
      const more = values.length > MAX_CHOICES_PER_FIELD ? ` … (+${values.length - MAX_CHOICES_PER_FIELD})` : "";
      lines.push(`- ${field}${on ? ` (overridden on ${on})` : ""}: ${shown.join(", ")}${more}`);
    }
  }

  const targets = new Set(chain);
  const incoming = rowsWhere(kb, "relations", "target", targets).map((r) => `${r.table}.${r.field}${r.target === name ? "" : ` (→${r.target})`}`);
  if (incoming.length) lines.push("", `## Referenced by (${incoming.length})`, "", capped(incoming.sort(byCodePoint), all ? MAX_LIST : DEFAULT_REFS));

  const onTable = (dataset: IndexedDataset): Row[] => rowsWhere(kb, dataset, "table", targets);
  const max = all ? MAX_LIST : DEFAULT_CODE;
  // Domain separation (B-611): a record overridden in other domains is listed once, its overrides under it.
  const brs = groupVariants(onTable("business_rules"));
  if (brs.variants.length) {
    lines.push("", `## Business rules (${brs.variants.length}, incl. parents${overrideCount(brs.overrides)})`, "");
    const line = (r: Row): string => {
      const ops = ["insert", "update", "delete", "query"].filter((op) => r[op] === "true").join("/");
      return `${r.when} ${r.order} ${r.name} [${ops}]${r.table === name ? "" : ` (on ${r.table})`}${r.active === "true" ? "" : " inactive"} · ${r.scope} · ${r.sys_id}`;
    };
    lines.push(...variantLines(kb, brs.variants.slice(0, max), line));
    if (brs.variants.length > max) lines.push(`- … (+${brs.variants.length - max})`);
  }
  const cs = groupVariants(onTable("client_scripts"));
  if (cs.variants.length) {
    lines.push("", `## Client scripts (${cs.variants.length}${overrideCount(cs.overrides)})`, "");
    const line = (r: Row): string =>
      `${r.type}${r.field ? `(${r.field})` : ""} ${r.name}${r.table === name ? "" : ` (on ${r.table})`}${r.active === "true" ? "" : " inactive"} · ${r.sys_id}`;
    lines.push(...variantLines(kb, cs.variants.slice(0, max), line));
    if (cs.variants.length > max) lines.push(`- … (+${cs.variants.length - max})`);
  }
  const ua = groupVariants(onTable("ui_actions"));
  if (ua.variants.length) {
    lines.push("", `## UI actions (${ua.variants.length}${overrideCount(ua.overrides)})`, "");
    const label = ({ row: r, overrides }: Variant): string => {
      const domains = overrides.map((o) => domainLabel(kb.domains, o.domain ?? ""));
      return `${r.name}${r.active === "true" ? "" : " (inactive)"}${domainOf(kb, r)}${domains.length ? ` [overridden in ${[...new Set(domains)].join(", ")}]` : ""}`;
    };
    lines.push(capped(ua.variants.map(label), max));
  }
  // B-636: counted here, listed in the card's policies part; as the card counts them, without their overrides (FIX-259).
  const [uiRows, dataRows] = [onTable("ui_policies"), onTable("data_policies")];
  const ui = groupVariants(uiRows);
  const data = groupVariants(dataRows);
  const bases = ({ variants }: { variants: Variant[] }): Row[] => variants.map((v) => v.row);
  const guards = [
    countedByTable("UI policies", bases(ui), name),
    countedByTable("data policies", bases(data), name),
    countedByTable("ACLs", rowsWhere(kb, "acls", "table", [...targets, "*"]), name),
    policyOverrides(ui.overrides + data.overrides),
  ].filter(Boolean);
  if (guards.length) {
    lines.push("", "## Policies", "", `${guards.join(" · ")}: kb table ${name} --part policies`);
    if (kb.separated) lines.push(policyDomainsNote(policyDomainsKnown([...uiRows, ...dataRows])));
  }
  return `${lines.join("\n")}\n`;
}

const overrideCount = (count: number): string => (count ? `; ${count} domain override(s), listed under the record they override` : "");

/** The UI and data policies that override others in other domains, which the policy counts leave out (FIX-259); "" without one. */
export const policyOverrides = (count: number): string => (count ? `domain overrides ${count} (not counted; listed under the policy they override)` : "");

/** ` · domain <name>` for a record outside the global domain; "" without domain separation. */
const domainOf = (kb: Knowledge, r: Row): string => (r.domain && r.domain !== GLOBAL_DOMAIN ? ` · domain ${domainLabel(kb.domains, r.domain)}` : "");

/** Each record, then the records that override it in other domains, indented. */
function variantLines(kb: Knowledge, variants: Variant[], line: (r: Row) => string): string[] {
  const lines: string[] = [];
  for (const { row, overrides } of variants) {
    lines.push(`- ${line(row)}${domainOf(kb, row)}`);
    for (const o of overrides) lines.push(`  - override in domain ${domainLabel(kb.domains, o.domain ?? "")}: ${line(o)}`);
  }
  return lines;
}

/** The marker and joins of a database view or a remote table (ARCH-23); nothing for a plain table. */
function kindLines(kb: Knowledge, name: string, table: Row): string[] {
  if (table.kind === "remote") return ["kind: remote table (rows come from a script when it is queried; no stored records)"];
  if (table.kind !== "view") return [];
  const lines = ["kind: database view (read-only join; its fields are <prefix>_<field> of the joined tables)"];
  const joins = [...(kb.views.get(name) ?? [])].sort((a, b) => Number(a.order || 0) - Number(b.order || 0) || byCodePoint(a.prefix ?? "", b.prefix ?? ""));
  if (joins.length) {
    lines.push("", "## Joined tables", "", "| prefix | table | order | left join | where |", "|---|---|---|---|---|");
    for (const j of joins)
      lines.push(
        `| ${cell(j.prefix)} | ${cell(j.table)} | ${cell(j.order)} | ${j.left_join === "true" ? "yes" : "no"} | ${cell(maskText(j.where_clause ?? ""))} |`,
      );
  }
  return lines;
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
  const overrides = overridesOf(kb, chain, owner, field);
  const flags = flagsOf(row, overrides);
  const lines = [`# ${table}.${field} — ${row.label}`];
  lines.push(
    `type: ${row.type}${row.reference ? ` → ${row.reference}` : ""}${row.max_length ? ` · max ${row.max_length}` : ""}${flags.length ? ` · ${flags.join(" ")}` : ""}`,
  );
  lines.push(`defined on: ${owner}${owner === table ? "" : " (inherited)"} · scope: ${row.scope || "global"}`);
  const redefined = chain.filter((t) => t !== owner && kb.fieldsByTable.get(t)?.some((f) => f.field === field));
  if (redefined.length) lines.push(`also defined on: ${redefined.join(", ")}`);
  if (overriddenOn(overrides).length) lines.push(`overrides: ${describeOverrides(overrides)}`);
  for (const source of chain) {
    const values = kb.choices.get(`${source}.${field}`);
    if (values?.length) {
      const shown = values.slice(0, MAX_CHOICES_PER_FIELD).map((c) => `${c.value}=${c.label}`);
      const below = source !== owner && chain.indexOf(source) < chain.indexOf(owner);
      lines.push(
        `choices (${values.length}${below ? `, overridden on ${source}` : source === table ? "" : `, on ${source}`}): ${shown.join(", ")}${values.length > MAX_CHOICES_PER_FIELD ? ", …" : ""}`,
      );
      break;
    }
  }
  if (row.reference) {
    const back = rowsWhere(kb, "relations", "target", [row.reference]).filter((r) => !(r.table === owner && r.field === field)).length;
    lines.push(`${back} other field(s) also reference ${row.reference}`);
  }
  lines.push(`table card: ai-4-snow kb table ${table}`);
  return `${lines.join("\n")}\n`;
}
