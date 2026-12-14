// The capture name map (B-971): the update name and companions of a record, and what is capturable. A leaf: it imports no CLI, output or analyzer code.
import nameMap from "./data/capture-names.v1.json" with { type: "json" };
import type { Identifier, SysId } from "./types.js";

export type NameStatus = "documented" | "provisional";

export interface NameCompanion {
  table: Identifier;
  name: string;
  defaults?: Record<string, string>;
  source: string;
  status: NameStatus;
}

export interface NameRow {
  table: Identifier;
  name: string;
  fields: string[];
  companions: NameCompanion[];
  source: string;
  status: NameStatus;
}

export interface NameMap {
  v: 1;
  default: { name: string; source: string; status: NameStatus };
  rows: NameRow[];
  unmapped: { table: Identifier; source: string; status: NameStatus }[];
}

/** The live attributes of a table, as the preview reads them; `attributes` absent means not read. */
export interface TableFacts {
  table: Identifier;
  /** The tables it extends, nearest first. */
  parents?: Identifier[];
  /** The collection's attributes, e.g. `update_synch`. */
  attributes?: Record<string, string | boolean | null | undefined> | null;
}

export type Capturable =
  { result: "capturable"; rule: "map" | "default" } | { result: "notCapturable"; reason: "update_synch false" } | { result: "unknown"; reason: string };

export interface NameOp {
  op: "insert" | "update" | "remove";
  table: Identifier;
  sysId?: SysId;
  /** The record's values for the name's fields (`name`, `element`, ...). */
  fields?: Record<string, string>;
}

export interface ExpectedName {
  name: string;
  table: Identifier;
  companion: boolean;
}

export interface ExpectedNames {
  expected: ExpectedName[];
  notCapturable: { table: Identifier; reason: "update_synch false" }[];
  unknown: { table: Identifier; reason: string }[];
}

export type ResolvedName = { name: string; result: "table"; table: Identifier; status: NameStatus } | { name: string; result: "unknown" };

/** Refuses a map with a row that has no source or no status; returns the map. */
export function validateNameMap(map: unknown): NameMap {
  const m = map as Partial<NameMap> | null;
  if (!m || m.v !== 1 || !Array.isArray(m.rows) || !Array.isArray(m.unmapped) || !m.default) throw new Error("capture names: not a v1 map");
  const check = (what: string, r: { source?: unknown; status?: unknown } | null | undefined): void => {
    if (!r || typeof r.source !== "string" || r.source.trim() === "") throw new Error(`capture names: ${what} has no source`);
    if (r.status !== "documented" && r.status !== "provisional") throw new Error(`capture names: ${what} has no valid status`);
  };
  check("default", m.default);
  for (const row of m.rows) {
    check(`row ${String(row?.table)}`, row);
    for (const c of row.companions ?? []) check(`companion ${String(c?.table)} of ${row.table}`, c);
  }
  for (const u of m.unmapped) check(`unmapped ${String(u?.table)}`, u);
  return m as NameMap;
}

const MAP: NameMap = validateNameMap(nameMap);

function synch(attributes: NonNullable<TableFacts["attributes"]>): boolean | null {
  const v = attributes["update_synch"];
  if (v === undefined || v === null) return false;
  if (typeof v === "boolean") return v;
  return v.trim().toLowerCase() === "true";
}

/** Decides from the live attributes, never from the kind: a map row, a `sys_metadata` child or `update_synch` captures; no attributes is unknown. */
export function capturable(facts: TableFacts, map: NameMap = MAP): Capturable {
  if (map.rows.some((r) => r.table === facts.table)) return { result: "capturable", rule: "map" };
  if (map.unmapped.some((u) => u.table === facts.table)) return { result: "unknown", reason: "name not mapped" };
  if (facts.parents?.includes("sys_metadata") || facts.table === "sys_metadata") return { result: "capturable", rule: "default" };
  if (!facts.attributes) return { result: "unknown", reason: "attributes not read" };
  if (synch(facts.attributes)) return { result: "capturable", rule: "default" };
  return { result: "notCapturable", reason: "update_synch false" };
}

function fill(template: string, values: Record<string, string>): string | null {
  let missing = false;
  const out = template.replace(/\{(\w+)\}/g, (_m, k: string) => {
    const v = values[k];
    if (v === undefined || v === "") missing = true;
    return v ?? "";
  });
  return missing ? null : out;
}

/** The names and companions a ledger should capture for the operations; names repeat once (a coalesced name is one row). */
export function expectedNames(ops: readonly NameOp[], facts: readonly TableFacts[], map: NameMap = MAP): ExpectedNames {
  const out: ExpectedNames = { expected: [], notCapturable: [], unknown: [] };
  const seen = new Set<string>();
  const add = (e: ExpectedName): void => {
    if (!seen.has(e.name)) {
      seen.add(e.name);
      out.expected.push(e);
    }
  };
  for (const o of ops) {
    const f = facts.find((x) => x.table === o.table) ?? { table: o.table };
    const cap = capturable(f, map);
    if (cap.result === "notCapturable") {
      if (!out.notCapturable.some((n) => n.table === o.table)) out.notCapturable.push({ table: o.table, reason: cap.reason });
      continue;
    }
    if (cap.result === "unknown") {
      out.unknown.push({ table: o.table, reason: cap.reason });
      continue;
    }
    const row = map.rows.find((r) => r.table === o.table);
    const values: Record<string, string> = { ...o.fields, table: o.table, ...(o.sysId ? { sys_id: o.sysId } : {}) };
    const name = fill(row?.name ?? map.default.name, values);
    if (name === null) {
      out.unknown.push({ table: o.table, reason: "name fields missing" });
      continue;
    }
    add({ name, table: o.table, companion: false });
    for (const c of row?.companions ?? []) {
      const cn = fill(c.name, { ...c.defaults, ...values });
      if (cn === null) out.unknown.push({ table: c.table, reason: "name fields missing" });
      else add({ name: cn, table: c.table, companion: true });
    }
  }
  return out;
}

/** The prefix of a template before its first placeholder. */
const prefixOf = (template: string): string => template.slice(0, template.indexOf("{"));

/** The tables behind captured names; a name no row explains is `unknown`. */
export function resolveTables(names: readonly string[], map: NameMap = MAP): ResolvedName[] {
  return names.map((name): ResolvedName => {
    for (const row of map.rows) {
      if (row.name === map.default.name) continue;
      if (name.startsWith(prefixOf(row.name)) && name.length > prefixOf(row.name).length) {
        return { name, result: "table", table: row.table, status: row.status };
      }
    }
    const m = new RegExp(`^(.+)_([0-9a-f]{32})$`).exec(name);
    if (m && m[1] && !map.rows.some((r) => r.name !== map.default.name && r.table === m[1]) && !map.unmapped.some((u) => u.table === m[1])) {
      return { name, result: "table", table: m[1], status: map.default.status };
    }
    return { name, result: "unknown" };
  });
}
