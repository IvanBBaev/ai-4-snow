// The capture name map (B-971) and the special handlers (B-972): the update name and companions of a record, and what is capturable. A leaf: it imports no CLI, output or analyzer code.
import nameMap from "./data/capture-names.v1.json" with { type: "json" };
import handlerMap from "./data/special-handlers.v1.json" with { type: "json" };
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

/** A type the platform packages as one entry, whose records it may delete and reinsert with new sys_ids. */
export interface HandlerRow {
  handler: string;
  /** A name that ends in `*` is a prefix. */
  tables: string[];
  /** The name template of the one entry, as the name map has it. */
  entry: string;
  reinserts: boolean | "unknown";
  /** Whether a write by a script, not the UI, reinserts too. */
  scriptReinserts: boolean | "unknown";
  v1: "config" | "outside";
  /** What identifies a record across a reinsertion; empty outside v1. */
  naturalKey: string[];
  source: string;
  status: NameStatus;
}

export interface HandlerMap {
  v: 1;
  rows: HandlerRow[];
}

/** `key` is for comparison only: it holds the record's values, so it is never printed or stored. */
export type NaturalKey = { result: "key"; key: string } | { result: "none" } | { result: "unknown"; reason: string };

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
  collisions: { name: string; reason: string }[];
}

export type ResolvedName = { name: string; result: "table"; table: Identifier; status: NameStatus } | { name: string; result: "unknown" };

const SYS_ID = /^[0-9a-f]{32}$/;
/** A name part: no `/`, `..`, whitespace or newline can reach a name. */
const PART = /^[A-Za-z0-9_]+$/;
const TOKENS = new Set(["table", "sys_id"]);
/** A table name as the platform stores it. */
const TABLE = /^[a-z][a-z0-9_]*$/;

const placeholders = (template: string): string[] => [...template.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1] ?? "");
const literal = (template: string): string => template.replace(/\{[^{}]*\}/g, "");

/** Refuses a map with a row that has no source or status, a duplicate or unmapped-and-mapped table, a non-string name or table, or fields that differ from the name's placeholders. */
export function validateNameMap(map: unknown): NameMap {
  const m = map as Partial<NameMap> | null;
  if (!m || m.v !== 1 || !Array.isArray(m.rows) || !Array.isArray(m.unmapped) || !m.default) throw new Error("capture names: not a v1 map");
  const check = (what: string, r: { source?: unknown; status?: unknown } | null | undefined): void => {
    if (!r || typeof r.source !== "string" || r.source.trim() === "") throw new Error(`capture names: ${what} has no source`);
    if (r.status !== "documented" && r.status !== "provisional") throw new Error(`capture names: ${what} has no valid status`);
  };
  const str = (what: string, v: unknown): string => {
    if (typeof v !== "string" || !PART.test(v)) throw new Error(`capture names: ${what} is not an identifier string`);
    return v;
  };
  const template = (what: string, v: unknown): string => {
    if (typeof v !== "string" || v === "" || !/^[A-Za-z0-9_{}]+$/.test(v)) throw new Error(`capture names: ${what} has an invalid name template`);
    for (const k of placeholders(v)) if (!PART.test(k)) throw new Error(`capture names: ${what} has an invalid placeholder`);
    if (/[{}]/.test(literal(v))) throw new Error(`capture names: ${what} has an unbalanced placeholder`);
    return v;
  };
  check("default", m.default);
  template("default", m.default.name);
  const tables = new Set<string>();
  for (const u of m.unmapped) {
    check(`unmapped ${String(u?.table)}`, u);
    const t = str("unmapped table", u.table);
    if (tables.has(t)) throw new Error(`capture names: duplicate table ${t}`);
    tables.add(t);
  }
  const rowTables = new Set<string>();
  for (const row of m.rows) {
    check(`row ${String(row?.table)}`, row);
    const t = str("row table", row.table);
    if (rowTables.has(t)) throw new Error(`capture names: duplicate table ${t}`);
    if (tables.has(t)) throw new Error(`capture names: table ${t} is both a row and unmapped`);
    rowTables.add(t);
    template(`row ${t}`, row.name);
    if (!Array.isArray(row.fields) || row.fields.some((f) => typeof f !== "string")) throw new Error(`capture names: row ${t} has invalid fields`);
    const want = new Set(placeholders(row.name).filter((k) => !TOKENS.has(k)));
    if (want.size !== row.fields.length || new Set(row.fields).size !== row.fields.length || row.fields.some((f) => !want.has(f)))
      throw new Error(`capture names: row ${t} fields differ from its name's placeholders`);
    for (const c of row.companions ?? []) {
      check(`companion ${String(c?.table)} of ${t}`, c);
      str("companion table", c.table);
      template(`companion of ${t}`, c.name);
      const have = new Set([...row.fields, ...Object.keys(c.defaults ?? {})]);
      for (const k of placeholders(c.name))
        if (!TOKENS.has(k) && !have.has(k)) throw new Error(`capture names: companion of ${t} uses unknown placeholder ${k}`);
    }
  }
  return m as NameMap;
}

const MAP: NameMap = validateNameMap(nameMap);

const HANDLER_KEYS = ["handler", "tables", "entry", "reinserts", "scriptReinserts", "v1", "naturalKey", "source", "status"];
const HANDLER_TABLE = /^[a-z][a-z0-9_]*\*?$/;

/** True when one table can match both patterns of the map; a name that ends in `*` is a prefix. */
function overlap(a: string, b: string): boolean {
  const [x, y] = [a.replace(/\*$/, ""), b.replace(/\*$/, "")];
  return x === y || (a.endsWith("*") && y.startsWith(x)) || (b.endsWith("*") && x.startsWith(y));
}

/**
 * Refuses a handler map that is not closed (an unknown or missing key, a row without a source or status, a table on two rows) or
 * that contradicts the name map: a `config` type's entry is its tables' name there and holds only natural key fields, so a new
 * sys_id cannot change it; a type outside v1 has no known entry, so no name row and no companion.
 */
export function validateHandlers(data: unknown, map: NameMap = MAP): HandlerMap {
  const fail = (what: string): never => {
    throw new Error(`special handlers: ${what}`);
  };
  const h = data as Partial<HandlerMap> | null;
  if (!h || h.v !== 1 || !Array.isArray(h.rows) || h.rows.length === 0) return fail("not a v1 map");
  for (const key of Object.keys(h)) if (!["v", "$comment", "rows"].includes(key)) fail(`the file has the unknown key ${key}`);
  const seen: string[] = [];
  const names = new Set<string>();
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string") && new Set(v).size === v.length;
  for (const row of h.rows) {
    const what = `row ${String(row?.handler)}`;
    if (!row || typeof row.handler !== "string" || row.handler.trim() === "") return fail("a row has no handler");
    if (names.has(row.handler)) fail(`duplicate handler ${row.handler}`);
    names.add(row.handler);
    for (const key of Object.keys(row)) if (!HANDLER_KEYS.includes(key)) fail(`${what} has the unknown key ${key}`);
    if (typeof row.source !== "string" || row.source.trim() === "") fail(`${what} has no source`);
    if (row.status !== "documented" && row.status !== "provisional") fail(`${what} has no valid status`);
    for (const key of ["reinserts", "scriptReinserts"] as const) if (![true, false, "unknown"].includes(row[key])) fail(`${what} has no valid ${key}`);
    if (row.v1 !== "config" && row.v1 !== "outside") fail(`${what} has no valid v1 rule`);
    if (!strings(row.tables) || row.tables.length === 0 || !row.tables.every((t) => HANDLER_TABLE.test(t))) fail(`${what} has invalid tables`);
    if (!strings(row.naturalKey) || !row.naturalKey.every((f) => PART.test(f) && !TOKENS.has(f))) fail(`${what} has an invalid natural key`);
    for (const table of row.tables) {
      if (seen.some((t) => overlap(t, table))) fail(`table ${table} is on two rows`);
      seen.push(table);
    }
    if (row.v1 === "outside") {
      if (row.entry !== "unknown" || row.naturalKey.length > 0) fail(`${what} is outside v1 but has an entry or a natural key`);
      for (const { table } of map.rows.flatMap((r) => [r, ...(r.companions ?? [])]))
        if (row.tables.some((t) => overlap(t, table))) fail(`${what} has no known entry, but table ${table} has a name row`);
      continue;
    }
    if (row.naturalKey.length === 0) fail(`${what} has no natural key`);
    for (const table of row.tables)
      if (map.rows.find((r) => r.table === table)?.name !== row.entry) fail(`${what} has an entry that is not the name row of ${table}`);
    if (placeholders(row.entry).some((k) => !row.naturalKey.includes(k))) fail(`${what} has an entry a reinsertion would rename`);
  }
  return h as HandlerMap;
}

const HANDLERS: HandlerMap = validateHandlers(handlerMap);

/** The special handler that packages a table's records, in any case of its name; undefined where none does, a pattern or another invalid name included. */
export function handlerOf(table: string, handlers: HandlerMap = HANDLERS): HandlerRow | undefined {
  const name = table.toLowerCase();
  if (!TABLE.test(name)) return undefined;
  return handlers.rows.find((r) => r.tables.some((t) => (t.endsWith("*") ? name.startsWith(t.slice(0, -1)) : name === t)));
}

/** The names an entry of a table outside v1 can start with. */
const OUTSIDE = HANDLERS.rows.filter((r) => r.v1 === "outside").flatMap((r) => r.tables.map((t) => (t.endsWith("*") ? t.slice(0, -1) : `${t}_`)));

/**
 * What identifies a record of a packaged type when a reinsertion has given it a new sys_id. `none`: no handler, so the sys_id
 * does. `unknown`: not a table name in the platform's lower case, a type outside v1, a table the name map leaves unmapped, or a
 * field of the key missing or empty.
 */
export function naturalKey(table: string, fields: Readonly<Record<string, string>>, handlers: HandlerMap = HANDLERS): NaturalKey {
  if (!TABLE.test(table)) return { result: "unknown", reason: "invalid table name" };
  const row = handlerOf(table, handlers);
  if (!row) return MAP.unmapped.some((u) => u.table === table) ? { result: "unknown", reason: "name not mapped" } : { result: "none" };
  if (row.v1 === "outside") return { result: "unknown", reason: "special handler outside v1" };
  const values = row.naturalKey.map((k) => (Object.hasOwn(fields, k) ? fields[k] : undefined));
  if (values.some((v) => typeof v !== "string" || v === "")) return { result: "unknown", reason: "natural key fields missing" };
  return { result: "key", key: JSON.stringify([table, ...values]) };
}

function synch(attributes: NonNullable<TableFacts["attributes"]>): boolean | null {
  const v = attributes["update_synch"];
  if (v === undefined || v === null) return false;
  if (typeof v === "boolean") return v;
  return v.trim().toLowerCase() === "true";
}

/** Decides from the live attributes, never from the kind: a map row, a `sys_metadata` child or `update_synch` captures; no attributes, or a special handler outside v1 for the table or one it extends, is unknown. */
export function capturable(facts: TableFacts, map: NameMap = MAP): Capturable {
  if ([facts.table, ...(facts.parents ?? [])].some((t) => handlerOf(t)?.v1 === "outside")) return { result: "unknown", reason: "special handler outside v1" };
  if (!TABLE.test(facts.table)) return { result: "unknown", reason: "invalid table name" };
  if (map.rows.some((r) => r.table === facts.table)) return { result: "capturable", rule: "map" };
  if (map.unmapped.some((u) => u.table === facts.table)) return { result: "unknown", reason: "name not mapped" };
  if (facts.parents?.includes("sys_metadata") || facts.table === "sys_metadata") return { result: "capturable", rule: "default" };
  if (!facts.attributes) return { result: "unknown", reason: "attributes not read" };
  if (synch(facts.attributes)) return { result: "capturable", rule: "default" };
  return { result: "notCapturable", reason: "update_synch false" };
}

function fill(template: string, values: Record<string, string>): { name: string } | { reason: string } {
  let reason = "";
  const name = template.replace(/\{(\w+)\}/g, (_m, k: string) => {
    const v = values[k];
    if (v === undefined || v === "") reason ||= "name fields missing";
    else if (k === "sys_id" ? !SYS_ID.test(v) : !PART.test(v)) reason ||= k === "sys_id" ? "invalid sys_id" : "invalid name field";
    return v ?? "";
  });
  return reason ? { reason } : { name };
}

/** The names and companions a ledger should capture for the operations. A coalesced name is listed once; one name for two different records is a collision, reported, never dropped. */
export function expectedNames(ops: readonly NameOp[], facts: readonly TableFacts[], map: NameMap = MAP): ExpectedNames {
  const out: ExpectedNames = { expected: [], notCapturable: [], unknown: [], collisions: [] };
  const seen = new Map<string, string>();
  const add = (e: ExpectedName, identity: string): void => {
    const prior = seen.get(e.name);
    if (prior === undefined) {
      seen.set(e.name, identity);
      out.expected.push(e);
    } else if (prior !== identity && !out.collisions.some((c) => c.name === e.name))
      out.collisions.push({ name: e.name, reason: "one name for different records" });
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
    if (o.sysId !== undefined && !SYS_ID.test(o.sysId)) {
      out.unknown.push({ table: o.table, reason: "invalid sys_id" });
      continue;
    }
    const row = map.rows.find((r) => r.table === o.table);
    const values: Record<string, string> = { ...o.fields, table: o.table, ...(o.sysId ? { sys_id: o.sysId } : {}) };
    const own = fill(row?.name ?? map.default.name, values);
    if ("reason" in own) {
      out.unknown.push({ table: o.table, reason: own.reason });
      continue;
    }
    const key = (table: string, tpl: string, v: Record<string, string>): string => JSON.stringify([table, ...placeholders(tpl).map((k) => v[k])]);
    add({ name: own.name, table: o.table, companion: false }, key(o.table, row?.name ?? map.default.name, values));
    for (const c of row?.companions ?? []) {
      const v = { ...c.defaults, ...values };
      const cn = fill(c.name, v);
      if ("reason" in cn) out.unknown.push({ table: c.table, reason: cn.reason });
      else add({ name: cn.name, table: c.table, companion: true }, key(c.table, c.name, v));
    }
  }
  return out;
}

const compiled = new WeakMap<NameMap, { table: Identifier; status: NameStatus; re: RegExp; coalesced: boolean }[]>();

function templates(map: NameMap) {
  let c = compiled.get(map);
  if (c) return c;
  const build = (table: Identifier, tpl: string, status: NameStatus, coalesced: boolean) => {
    const body = tpl.split(/(\{\w+\})/).map((part) => {
      const k = /^\{(\w+)\}$/.exec(part)?.[1];
      if (k === undefined) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (k === "table") return table.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return k === "sys_id" ? "[0-9a-f]{32}" : "(?![0-9a-f]{32}(?:_|$))[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*";
    });
    return { table, status, re: new RegExp(`^${body.join("")}$`), coalesced };
  };
  c = [];
  for (const r of map.rows) {
    const coalesced = r.name !== map.default.name && r.fields.length > 0;
    c.push(build(r.table, r.name, r.status, coalesced));
    for (const comp of r.companions) c.push(build(comp.table, comp.name, comp.status, true));
  }
  compiled.set(map, c);
  return c;
}

/** The tables behind captured names. Anchored: a template match or the default rule for a table neither the map nor a handler outside v1 owns; anything else, an ambiguous match included, is `unknown`. */
export function resolveTables(names: readonly string[], map: NameMap = MAP): ResolvedName[] {
  const all = templates(map);
  const owned = new Set([...map.rows.map((r) => r.table), ...map.unmapped.map((u) => u.table)]);
  const prefixes = [...owned, ...all.filter((t) => t.coalesced).map((t) => t.table)].map((t) => `${t}_`);
  return names.map((name): ResolvedName => {
    const unknown: ResolvedName = { name, result: "unknown" };
    if (!PART.test(name)) return unknown;
    const generic = /^([A-Za-z0-9_]+)_[0-9a-f]{32}$/.exec(name);
    if (generic?.[1] && map.unmapped.some((u) => u.table === generic[1])) return unknown;
    const hits = all.filter((t) => t.re.test(name));
    const tables = new Set(hits.map((h) => h.table));
    if (tables.size > 1) return unknown;
    const hit = hits[0];
    if (hit) return { name, result: "table", table: hit.table, status: hit.status };
    const table = generic?.[1];
    if (
      table &&
      TABLE.test(table) &&
      !owned.has(table) &&
      !OUTSIDE.some((p) => `${table.toLowerCase()}_`.startsWith(p)) &&
      !prefixes.some((p) => `${table}_`.startsWith(p))
    ) {
      return { name, result: "table", table, status: map.default.status };
    }
    return unknown;
  });
}
