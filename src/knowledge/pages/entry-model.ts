// The model behind the entry pages (reviews/08 §3.3, §3.5, §3.9, §3.10, §7.3; KNW-10): scopes
// with their tables and vendor class, the domains (curated packs from domain-packs.json plus the
// automatic vendor-<x_prefix> and global-custom domains), the glossary shards, and the list
// helper that spills long lists into `<page>.tables[-n]` parts. Pure: it reads loaded knowledge
// only and writes nothing.

import { isSafeSegment, identifierName, objectName, type Part } from "../paths.js";
import type { KnowledgeMeta, Row } from "../store.js";
import { byCodePoint, type Knowledge } from "../view.js";
import packData from "./domain-packs.json" with { type: "json" };
import { estimateTokens, sanitize, sourceHash, TOKEN_BUDGETS, type PageInput, type PageType } from "./core.js";

// --- domain packs (§7.3) ---

export interface DomainPack {
  /** Page and glossary name: lowercase letters and digits only, so it never meets an automatic id. */
  id: string;
  title: string;
  /** Tables whose descendants (to `depth`) belong to the domain. */
  roots: string[];
  /** The domain's main tables, in the pack's order; their cards are in the core set. */
  core: string[];
  /** Scope name patterns (`*` at the end) listed as the domain's applications. */
  scopes: string[];
  depth: number;
}

const PACK_ID = /^[a-z][a-z0-9]*$/;
const RESERVED = new Set(["index"]);

/** Checks the shipped packs (a bad pack is a packaging bug). */
export function validatePacks(value: unknown): DomainPack[] {
  if (!Array.isArray(value)) throw new Error("domain packs: not a list");
  const seen = new Set<string>();
  const strings = (list: unknown, what: string): string[] => {
    if (!Array.isArray(list) || !list.every((item) => typeof item === "string" && item !== "")) throw new Error(`domain packs: ${what} is not a list of names`);
    return list as string[];
  };
  return value.map((raw: unknown) => {
    const pack = (raw ?? {}) as Record<string, unknown>;
    const id = pack.id;
    if (typeof id !== "string" || !PACK_ID.test(id) || RESERVED.has(id) || seen.has(id))
      throw new Error(`domain packs: bad or duplicate id ${JSON.stringify(id)}`);
    seen.add(id);
    if (typeof pack.title !== "string" || !pack.title) throw new Error(`domain packs: ${id} has no title`);
    const depth = pack.depth;
    if (typeof depth !== "number" || !Number.isInteger(depth) || depth < 0 || depth > 5) throw new Error(`domain packs: ${id} depth must be 0 to 5`);
    return {
      id,
      title: pack.title,
      roots: strings(pack.roots, `${id}.roots`),
      core: strings(pack.core, `${id}.core`),
      scopes: strings(pack.scopes, `${id}.scopes`),
      depth,
    };
  });
}

export const DOMAIN_PACKS: readonly DomainPack[] = validatePacks(packData);

// --- inputs ---

/** What the entry pages are built from: one loaded build and the datasets the table cards do not read. */
export interface EntryData {
  kb: Knowledge;
  meta: KnowledgeMeta;
  /** The profile name `-i` takes. */
  profile: string;
  scopes: Row[];
  scriptIncludes: Row[];
  flows: Row[];
  restApis: Row[];
  /** Field counts per table, from one pass over fields.tsv: own fields, and own `u_*` fields. */
  fieldCounts: Map<string, { own: number; custom: number }>;
  /** Number of `state` choice values per table that defines a choice list for it. */
  stateChoices: Map<string, number>;
}

export interface ScopeInfo {
  /** The namespace (sys_scope.scope). */
  scope: string;
  /** Page id, `scopes/<scope>`. */
  id: string;
  /** The sys_scope rows of the namespace: one, except for global (N9). */
  rows: Row[];
  /** Not a ServiceNow application: its vendor is not ServiceNow (an x_ scope when the vendor is empty). */
  custom: boolean;
  /** Tables of the scope, in code-point order. */
  tables: string[];
}

export interface CodeCounts {
  scriptIncludes: number;
  clientCallable: number;
  businessRules: number;
  clientScripts: number;
  uiActions: number;
  flows: number;
  restApis: number;
}

export interface DomainInfo {
  id: string;
  title: string;
  kind: "pack" | "vendor" | "global-custom";
  /** Page id, `domains/<id>`. */
  pageId: string;
  /** Core tables that exist on the instance (pack order). */
  core: string[];
  /** Every table of the domain, in code-point order. */
  tables: string[];
  roots: string[];
  depth: number;
  /** Pack: scopes matching its patterns; vendor: the vendor's custom scopes. */
  scopes: string[];
  /** global-custom: tables outside x_/u_ with u_ fields, most u_ fields first. */
  customised: Array<{ table: string; fields: number }>;
}

export interface Shard {
  /** Glossary page name: `glossary/<id>`. */
  id: string;
  title: string;
  kind: "domain" | "scope";
  tables: string[];
  /** Tables whose own fields are glossary entries as well. */
  fieldTables: string[];
}

export interface EntryModel {
  data: EntryData;
  scopes: ScopeInfo[];
  scope: Map<string, ScopeInfo>;
  /** Tables whose scope has no scopes.tsv row. */
  unscoped: number;
  domains: DomainInfo[];
  shards: Shard[];
  /** Normalised table label → the tables carrying it, in code-point order. */
  labels: Map<string, string[]>;
  code: Map<string, CodeCounts>;
  /** Own fields of a table (fields it defines); read one table at a time. */
  ownFields(table: string): Row[];
  ownFieldCount(table: string): number;
  tableScope(table: string): string;
}

// --- helpers shared by the templates ---

/** Tokens kept free for the front-matter, the tag line and the banner. */
export const FRAME_TOKENS = 250;
const IDENT = /^[A-Za-z0-9_]+$/;

/** A platform name as is, anything else made safe. */
export const ident = (value: string): string => (IDENT.test(value) ? value : sanitize(value, 80) || "_");
/** ident() of a value that may be empty (an empty cell then). */
export const optIdent = (value: string | undefined): string => (value ? ident(value) : "");
/** An instance string for a table cell, capped. */
export const text = (value: string | undefined, max = 60): string => sanitize(value ?? "", max);
export const yesNo = (value: string | undefined): string => (value === "true" ? "yes" : "no");
export const isBase = (row: Row): boolean => !row.overrides;

/** A label compared for collisions: NFKC, trimmed, spaces collapsed, lower case. */
export function normalLabel(label: string): string {
  return label.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Up to `max` items joined with ` · `, then `+N more`. */
export function capped(items: string[], max: number, sep = ", "): string {
  const shown = items.slice(0, max).join(sep);
  return items.length > max ? `${shown} +${items.length - max} more` : shown;
}

const sortedNames = (names: Iterable<string>): string[] => [...new Set(names)].sort(byCodePoint);

// --- the model ---

const SERVICENOW = /servicenow/i;

function isCustom(scope: string, rows: Row[]): boolean {
  if (scope === "global") return false;
  const vendor = rows.map((row) => row.vendor ?? "").find(Boolean) ?? "";
  return vendor ? !SERVICENOW.test(vendor) : scope.startsWith("x_");
}

/** N2 + N4: the page name of a scope; `index` is taken by the scope index. */
function scopeSegment(scope: string, rows: Row[]): string | undefined {
  let segment: string | undefined;
  try {
    segment = /^[a-z0-9_]+$/.test(scope) && scope.length <= 80 ? identifierName(scope) : objectName(scope, rows[0]?.sys_id ?? "");
  } catch {
    return undefined;
  }
  return RESERVED.has(segment) ? `_${segment}` : segment;
}

const matches = (pattern: string, name: string): boolean => (pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern);

function descendants(kb: Knowledge, roots: string[], depth: number): string[] {
  const out = new Set<string>();
  let level = roots.filter((root) => kb.tables.has(root));
  for (let d = 0; d < depth && level.length; d++) {
    const next: string[] = [];
    for (const table of level) {
      for (const child of kb.children.get(table) ?? []) {
        if (out.has(child) || roots.includes(child)) continue;
        out.add(child);
        next.push(child);
      }
    }
    level = next;
  }
  return [...out];
}

export function buildModel(data: EntryData): EntryModel {
  const { kb } = data;
  const tableScope = (table: string): string => kb.tables.get(table)?.scope ?? "";
  const ownFields = (table: string): Row[] => kb.fieldsByTable.get(table) ?? [];
  const ownFieldCount = (table: string): number => data.fieldCounts.get(table)?.own ?? 0;

  // Scopes: every namespace of scopes.tsv, global always (N9: one page for all its rows).
  const rowsByScope = new Map<string, Row[]>([["global", []]]);
  for (const row of data.scopes) {
    const scope = row.scope ?? "";
    if (!scope) continue;
    const list = rowsByScope.get(scope);
    if (list) list.push(row);
    else rowsByScope.set(scope, [row]);
  }
  const tablesByScope = new Map<string, string[]>();
  let unscoped = 0;
  for (const name of kb.tables.keys()) {
    const scope = tableScope(name);
    if (!rowsByScope.has(scope)) {
      unscoped++;
      continue;
    }
    const list = tablesByScope.get(scope);
    if (list) list.push(name);
    else tablesByScope.set(scope, [name]);
  }
  const scopes: ScopeInfo[] = [];
  const taken = new Set<string>();
  for (const scope of [...rowsByScope.keys()].sort(byCodePoint)) {
    const rows = (rowsByScope.get(scope) ?? []).sort((a, b) => byCodePoint(a.sys_id ?? "", b.sys_id ?? ""));
    const segment = scopeSegment(scope, rows);
    if (!segment || taken.has(segment.toLowerCase())) continue;
    taken.add(segment.toLowerCase());
    scopes.push({ scope, id: `scopes/${segment}`, rows, custom: isCustom(scope, rows), tables: sortedNames(tablesByScope.get(scope) ?? []) });
  }
  const scopeMap = new Map(scopes.map((s) => [s.scope, s]));

  // Code counts per scope (records that override another domain's record are not counted twice, B-611).
  const code = new Map<string, CodeCounts>();
  const counts = (scope: string): CodeCounts => {
    let c = code.get(scope);
    if (!c) code.set(scope, (c = { scriptIncludes: 0, clientCallable: 0, businessRules: 0, clientScripts: 0, uiActions: 0, flows: 0, restApis: 0 }));
    return c;
  };
  for (const row of data.scriptIncludes) {
    const c = counts(row.scope ?? "");
    c.scriptIncludes++;
    if (row.client_callable === "true") c.clientCallable++;
  }
  for (const row of (kb.code.business_rules ?? []).filter(isBase)) counts(row.scope ?? "").businessRules++;
  for (const row of (kb.code.client_scripts ?? []).filter(isBase)) counts(row.scope ?? "").clientScripts++;
  for (const row of (kb.code.ui_actions ?? []).filter(isBase)) counts(row.scope ?? "").uiActions++;
  for (const row of data.flows) counts(row.scope ?? "").flows++;
  for (const row of data.restApis) counts(row.scope ?? "").restApis++;

  // Domains: packs present on the instance, then one per custom vendor prefix, then global-custom.
  const domains: DomainInfo[] = [];
  for (const pack of DOMAIN_PACKS) {
    const core = pack.core.filter((table) => kb.tables.has(table));
    const roots = pack.roots.filter((table) => kb.tables.has(table));
    if (!core.length && !roots.length) continue;
    const tables = sortedNames([...core, ...roots, ...descendants(kb, roots, pack.depth)]);
    const packScopes = scopes.filter((s) => pack.scopes.some((p) => matches(p, s.scope))).map((s) => s.scope);
    domains.push({
      id: pack.id,
      title: pack.title,
      kind: "pack",
      pageId: `domains/${pack.id}`,
      core,
      tables,
      roots,
      depth: pack.depth,
      scopes: packScopes,
      customised: [],
    });
  }
  const vendors = new Map<string, ScopeInfo[]>();
  for (const s of scopes) {
    const prefix = s.custom ? /^(x_[a-z0-9]+)_/.exec(s.scope)?.[1] : undefined;
    if (!prefix) continue;
    const list = vendors.get(prefix);
    if (list) list.push(s);
    else vendors.set(prefix, [s]);
  }
  for (const [prefix, list] of [...vendors].sort((a, b) => byCodePoint(a[0], b[0]))) {
    const id = `vendor-${prefix}`;
    if (!isSafeSegment(id)) continue;
    domains.push({
      id,
      title: `Custom applications ${prefix}_*`,
      kind: "vendor",
      pageId: `domains/${id}`,
      core: [],
      tables: sortedNames(list.flatMap((s) => s.tables)),
      roots: [],
      depth: 0,
      scopes: list.map((s) => s.scope),
      customised: [],
    });
  }
  const uTables = sortedNames([...kb.tables.keys()].filter((name) => name.startsWith("u_")));
  const customised: Array<{ table: string; fields: number }> = [];
  for (const [table, { custom: fields }] of data.fieldCounts) {
    if (/^[xu]_/.test(table) || !kb.tables.has(table)) continue;
    if (fields) customised.push({ table, fields });
  }
  customised.sort((a, b) => b.fields - a.fields || byCodePoint(a.table, b.table));
  if (uTables.length || customised.length) {
    domains.push({
      id: "global-custom",
      title: "Global customisations (u_*)",
      kind: "global-custom",
      pageId: "domains/global-custom",
      core: [],
      tables: uTables,
      roots: [],
      depth: 0,
      scopes: [],
      customised,
    });
  }

  // Glossary shards: one per pack and global-custom, one per custom scope with tables.
  const shards: Shard[] = [];
  const shardIds = new Set<string>();
  for (const d of domains) {
    if (d.kind === "vendor" || !d.tables.length) continue;
    shards.push({ id: d.id, title: d.title, kind: "domain", tables: d.tables, fieldTables: d.core });
    shardIds.add(d.id);
  }
  for (const s of scopes) {
    if (!s.custom || !s.tables.length) continue;
    const segment = s.id.slice("scopes/".length);
    const id = shardIds.has(segment) || RESERVED.has(segment) ? `scope-${segment}` : segment;
    if (!isSafeSegment(id) || shardIds.has(id)) continue;
    shardIds.add(id);
    shards.push({ id, title: `${s.scope} — ${s.rows[0]?.name ?? ""}`, kind: "scope", tables: s.tables, fieldTables: [] });
  }

  const labels = new Map<string, string[]>();
  for (const [name, row] of kb.tables) {
    const key = normalLabel(row.label ?? "");
    if (!key) continue;
    const list = labels.get(key);
    if (list) list.push(name);
    else labels.set(key, [name]);
  }
  for (const list of labels.values()) list.sort(byCodePoint);

  return { data, scopes, scope: scopeMap, unscoped, domains, shards, labels, code, ownFields, ownFieldCount, tableScope };
}

/** The tables whose cards belong to the core set: every core table of a present pack. */
export function domainCoreTables(model: EntryModel): Set<string> {
  return new Set(model.domains.flatMap((d) => d.core));
}

// --- lists that spill into parts ---

export interface ListSpec {
  id: string;
  type: PageType;
  template: string;
  scope?: string | undefined;
  source: unknown;
  /** Lines before the list: the title and the facts. */
  intro: string[];
  /** The list's heading (`## Tables`). */
  heading: string;
  /** Lines repeated above the rows on every page (a Markdown table head). */
  head: string[];
  rows: string[];
  /** Lines after the list on the page. */
  outro?: string[];
  /** Rows the page keeps at most; the rest move to parts. */
  pageRows?: number;
  /** Title of the part pages, e.g. "x_acme_wo — tables". */
  partTitle: string;
  /** A sort key per row (e.g. the label's first letter): each part then names its first and last key. */
  rowKeys?: string[];
}

const lineTokens = (lines: string[]): number => lines.reduce((sum, line) => sum + estimateTokens(line) + 1, 0);

/** The template of the parts of a list page rendered with `template`: `scope@1` gives `scope-part@1`. */
export const listPartTemplate = (template: string): string => template.replace("@", "-part@");

/**
 * A page with a list: the intro, then as many rows as fit the soft target (at most `pageRows`),
 * then a pointer to the parts `<id>.tables`, `<id>.tables-2`, … holding the rest (N10), each
 * packed to the soft target of the page type.
 */
export function listPages(spec: ListSpec): PageInput[] {
  const budget = TOKEN_BUDGETS[spec.type].soft - FRAME_TOKENS;
  const outro = spec.outro?.length ? ["", ...spec.outro] : [];
  const partId = (n: number): string => `${spec.id}.tables${n > 1 ? `-${n}` : ""}`;
  const list = spec.rows.length ? [...spec.head] : ["none"];
  let used = lineTokens([
    ...spec.intro,
    "",
    spec.heading,
    ...list,
    ...outro,
    `+${spec.rows.length} more rows: ai-4-snow kb page ${partId(99)} … ${partId(99)}`,
  ]);
  let keep = 0;
  const max = spec.pageRows ?? Number.POSITIVE_INFINITY;
  const rowTokens = spec.rows.map((row) => lineTokens([row]));
  while (keep < spec.rows.length && keep < max && used + (rowTokens[keep] ?? 0) <= budget) used += rowTokens[keep++] ?? 0;
  const base = { type: spec.type, template: spec.template, scope: spec.scope };
  if (keep === spec.rows.length) {
    return [{ ...base, id: spec.id, source: spec.source, body: [...spec.intro, "", spec.heading, ...list, ...spec.rows, ...outro].join("\n") }];
  }
  const chunks: string[][] = [];
  const partBudget = budget - lineTokens([`# ${spec.partTitle} — part 99 of 99 (0–0)`, "", ...spec.head]);
  let chunk: string[] = [];
  let size = 0;
  spec.rows.slice(keep).forEach((row, i) => {
    const t = rowTokens[keep + i] ?? 0;
    if (chunk.length && size + t > partBudget) {
      chunks.push(chunk);
      chunk = [];
      size = 0;
    }
    chunk.push(row);
    size += t;
  });
  chunks.push(chunk);
  const rest = spec.rows.length - keep;
  let first = keep;
  const ranges = chunks.map((rows) => {
    const range = spec.rowKeys ? ` (${spec.rowKeys[first]}–${spec.rowKeys[first + rows.length - 1]})` : "";
    first += rows.length;
    return range;
  });
  const where = spec.rowKeys
    ? chunks.map((_, i) => `${partId(i + 1)}${ranges[i]}`).join(", ")
    : chunks.length > 1
      ? `${partId(1)} … ${partId(chunks.length)}`
      : partId(1);
  const pointer = `+${rest} more rows: ai-4-snow kb page ${where}`;
  const parts: Part[] = ["tables"];
  const pages: PageInput[] = [
    {
      ...base,
      id: spec.id,
      source: spec.source,
      parts,
      body: [...spec.intro, "", spec.heading, ...list, ...spec.rows.slice(0, keep), pointer, ...outro].join("\n"),
    },
  ];
  const hash = sourceHash(spec.source, spec.template);
  const partTemplate = listPartTemplate(spec.template);
  chunks.forEach((rows, i) => {
    pages.push({
      ...base,
      template: partTemplate,
      id: partId(i + 1),
      source: { page: hash, n: i + 1 },
      body: [`# ${spec.partTitle} — part ${i + 1} of ${chunks.length}${ranges[i]}`, "", ...spec.head, ...rows].join("\n"),
    });
  });
  return pages;
}
