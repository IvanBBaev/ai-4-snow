// In-memory tables for the fake Glide runtime: a schema per table (fields, parent
// table, display field), rows as plain objects of strings, and the write log.
// sys_db_object, sys_dictionary and sys_choice are derived from the schema unless
// the seed brings their rows, so `discover` builds knowledge from the same data.

import { createHash } from "node:crypto";

/** A deterministic 32-hex sys_id from its parts. */
export function hashId(...parts) {
  return createHash("sha256").update(parts.map(String).join("\u0000")).digest("hex").slice(0, 32);
}

const SYS_FIELDS = {
  sys_id: { type: "GUID", label: "Sys ID", maxLength: 32 },
  sys_class_name: { type: "sys_class_name", label: "Class", maxLength: 80 },
  sys_created_on: { type: "glide_date_time", label: "Created" },
  sys_created_by: { type: "string", label: "Created by" },
  sys_updated_on: { type: "glide_date_time", label: "Updated" },
  sys_updated_by: { type: "string", label: "Updated by" },
  sys_mod_count: { type: "integer", label: "Updates" },
};

const ref = (table) => ({ type: "reference", reference: table });
const bool = { type: "boolean" };
const int = { type: "integer" };

/** Platform tables every fake instance has: the ones discovery and the wrapper read. A seed may extend them. */
const PLATFORM_TABLES = {
  sys_scope: { label: "Application", display: "name", key: "scope", fields: { scope: {}, name: {}, version: {}, vendor: {}, js_level: {}, active: bool } },
  sys_update_set: { label: "Update Set", display: "name", key: "name", fields: { name: {}, state: {}, application: ref("sys_scope") } },
  sys_db_object: {
    label: "Table",
    display: "name",
    key: "name",
    fields: { name: {}, label: {}, super_class: ref("sys_db_object"), sys_scope: ref("sys_scope"), is_extendable: bool },
  },
  sys_dictionary: {
    label: "Dictionary Entry",
    display: "column_label",
    fields: {
      name: {},
      element: {},
      column_label: {},
      internal_type: {},
      reference: {},
      max_length: int,
      mandatory: bool,
      read_only: bool,
      active: bool,
      display: bool,
      sys_scope: ref("sys_scope"),
    },
  },
  sys_choice: { label: "Choice", display: "label", fields: { name: {}, element: {}, value: {}, label: {}, sequence: int, inactive: bool, language: {} } },
  sys_script_include: {
    label: "Script Include",
    display: "name",
    fields: { name: {}, api_name: {}, active: bool, client_callable: bool, access: {}, sys_scope: ref("sys_scope") },
  },
  sys_script: {
    label: "Business Rule",
    display: "name",
    fields: {
      collection: {},
      name: {},
      when: {},
      order: int,
      active: bool,
      action_insert: bool,
      action_update: bool,
      action_delete: bool,
      action_query: bool,
      sys_scope: ref("sys_scope"),
    },
  },
  sys_script_client: {
    label: "Client Script",
    display: "name",
    fields: { table: {}, name: {}, type: {}, field_name: {}, ui_type: {}, active: bool, sys_scope: ref("sys_scope") },
  },
  sys_ui_action: {
    label: "UI Action",
    display: "name",
    fields: { table: {}, name: {}, action_name: {}, active: bool, client: bool, form_button: bool, list_button: bool, sys_scope: ref("sys_scope") },
  },
};

const DERIVED = ["sys_db_object", "sys_dictionary", "sys_choice"];

/** Glide values are strings: booleans as "true"/"false", nothing as "". */
export function toValue(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/** "YYYY-MM-DD HH:MM:SS" in UTC, the platform's stored date-time format. */
export const formatTime = (ms) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

function titleCase(name) {
  return name
    .replace(/^u_/, "")
    .split("_")
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ");
}

function normaliseField(name, def) {
  const field = typeof def === "string" ? { type: def } : { ...def };
  field.type ??= field.reference ? "reference" : field.choices ? "choice" : "string";
  field.label ??= titleCase(name) || name;
  field.maxLength ??= field.type === "reference" || field.type === "GUID" ? 32 : field.type === "boolean" ? 1 : 40;
  return field;
}

function mergeDef(platform, seed) {
  if (!platform || !seed) return platform ?? seed;
  return { ...platform, ...seed, fields: { ...platform.fields, ...seed.fields } };
}

/** A row without the sys fields the platform maintains (sys_id stays). */
function userValues(row) {
  return Object.fromEntries(Object.entries(row).filter(([k]) => k === "sys_id" || !(k in SYS_FIELDS)));
}

export class Database {
  /** @param {object} seed the seed format is described in eval/fake-glide/README.md */
  constructor(seed = {}, { now = Date.parse("2026-01-02T03:04:05Z") } = {}) {
    this.now = now;
    this.properties = Object.fromEntries(Object.entries(seed.properties ?? {}).map(([k, v]) => [k, toValue(v)]));
    this.tables = new Map();
    this.cache = { fields: new Map(), family: new Map() };
    this.writes = [];
    this.run = 0;
    this.inserts = 0;
    const seedTables = seed.tables ?? {};
    const names = [...new Set([...Object.keys(PLATFORM_TABLES), ...Object.keys(seedTables)])];
    for (const name of names) this.define(name, mergeDef(PLATFORM_TABLES[name], seedTables[name]));
    for (let i = 1; i <= (seed.fillerTables ?? 0); i++) {
      const n = String(i).padStart(3, "0");
      this.define(`u_filler_${n}`, { label: `Filler ${n}`, fields: { u_value: {} } });
    }
    for (const name of names) this.load(name, seedTables[name]?.rows ?? []);
    for (const spec of seed.generate ?? []) this.generate(spec);
    this.resolveSeedReferences();
    for (const name of DERIVED) if (!seedTables[name]?.rows) this.derive(name);
    const userName = seed.user ?? "admin";
    this.user = this.findBy("sys_user", "user_name", userName) ?? { sys_id: hashId("user", userName), user_name: userName, name: userName };
    this.updateSet = toValue(seed.updateSet ?? this.rows("sys_update_set")[0]?.sys_id);
    this.application = toValue(seed.application ?? "global");
  }

  define(name, def) {
    this.cache.fields.clear();
    this.cache.family.clear();
    this.tables.set(name, {
      name,
      label: def.label ?? titleCase(name),
      parent: def.extends ?? "",
      display: def.display,
      key: def.key,
      numberPrefix: def.numberPrefix,
      fields: new Map(Object.entries(def.fields ?? {}).map(([f, d]) => [f, normaliseField(f, d)])),
      rows: [],
    });
  }

  load(name, rows) {
    const table = this.tables.get(name);
    rows.forEach((row) => {
      for (const field of Object.keys(row)) {
        if (this.field(name, field)) continue;
        table.fields.set(field, normaliseField(field, {}));
        this.cache.fields.clear();
      }
      table.rows.push(this.complete(name, row, hashId(name, table.rows.length)));
    });
  }

  /** Bulk rows: `{n}` in a value becomes the row number, zero-padded to the width of `count`. */
  generate({ table, count, values }) {
    if (!this.tables.has(table)) throw new Error(`generate: unknown table ${table}`);
    const width = String(count).length;
    const rows = [];
    for (let i = 1; i <= count; i++) {
      const n = String(i).padStart(width, "0");
      rows.push(Object.fromEntries(Object.entries(values).map(([k, v]) => [k, typeof v === "string" ? v.replaceAll("{n}", n) : v])));
    }
    this.load(table, rows);
  }

  /** A full row: every field of the table, the sys fields filled in. */
  complete(table, values, sysId) {
    const row = {};
    for (const [name, def] of this.fields(table)) row[name] = toValue(values[name] ?? def.default);
    const stamp = formatTime(this.now);
    row.sys_id ||= sysId;
    row.sys_class_name = table;
    row.sys_created_on ||= stamp;
    row.sys_updated_on ||= stamp;
    row.sys_created_by ||= "admin";
    row.sys_updated_by ||= "admin";
    row.sys_mod_count ||= "0";
    return row;
  }

  /** Seed rows may name a referenced row by its key (or display) value instead of its sys_id. */
  resolveSeedReferences() {
    for (const table of this.tables.values()) {
      for (const [field, def] of this.fields(table.name)) {
        if (def.type !== "reference" || !this.tables.has(def.reference)) continue;
        const by = this.tables.get(def.reference).key ?? this.displayField(def.reference);
        for (const row of table.rows) {
          const value = row[field];
          if (!value || this.findById(def.reference, value)) continue;
          const found = this.findBy(def.reference, by, value);
          if (found) row[field] = found.sys_id;
        }
      }
    }
  }

  derive(name) {
    const rows = [];
    for (const table of this.tables.values()) {
      if (name === "sys_db_object") {
        rows.push({
          sys_id: hashId("sys_db_object", table.name),
          name: table.name,
          label: table.label,
          super_class: table.parent ? hashId("sys_db_object", table.parent) : "",
          sys_scope: "global",
          is_extendable: [...this.tables.values()].some((t) => t.parent === table.name),
        });
      } else if (name === "sys_dictionary") {
        rows.push({
          sys_id: hashId("sys_dictionary", table.name, ""),
          name: table.name,
          element: "",
          column_label: table.label,
          internal_type: "collection",
          active: true,
          sys_scope: "global",
        });
        // The sys fields belong to the base table of a hierarchy.
        const own = table.parent ? table.fields : new Map([...Object.entries(SYS_FIELDS).map(([f, d]) => [f, normaliseField(f, d)]), ...table.fields]);
        for (const [element, def] of own) {
          rows.push({
            sys_id: hashId("sys_dictionary", table.name, element),
            name: table.name,
            element,
            column_label: def.label,
            internal_type: def.type,
            reference: def.reference ?? "",
            max_length: def.maxLength,
            mandatory: Boolean(def.mandatory),
            read_only: Boolean(def.readOnly),
            active: true,
            display: element === this.displayField(table.name),
            sys_scope: "global",
          });
        }
      } else {
        for (const [element, def] of table.fields) {
          Object.entries(def.choices ?? {}).forEach(([value, label], sequence) => {
            rows.push({
              sys_id: hashId("sys_choice", table.name, element, value),
              name: table.name,
              element,
              value,
              label,
              sequence,
              inactive: false,
              language: "en",
            });
          });
        }
      }
    }
    this.load(name, rows);
  }

  hasTable(name) {
    return typeof name === "string" && this.tables.has(name);
  }

  /** Every field of a table: the sys fields, the ancestors' fields, then its own. */
  fields(name) {
    const cached = this.cache.fields.get(name);
    if (cached) return cached;
    const chain = [];
    for (let t = this.tables.get(name); t; t = this.tables.get(t.parent)) chain.unshift(t);
    const all = new Map(Object.entries(SYS_FIELDS).map(([f, d]) => [f, normaliseField(f, d)]));
    for (const t of chain) for (const [f, d] of t.fields) all.set(f, d);
    this.cache.fields.set(name, all);
    return all;
  }

  field(table, name) {
    return this.hasTable(table) ? this.fields(table).get(name) : undefined;
  }

  displayField(name) {
    for (let t = this.tables.get(name); t; t = this.tables.get(t.parent)) if (t.display) return t.display;
    const fields = this.fields(name);
    return fields.has("name") ? "name" : fields.has("number") ? "number" : "sys_id";
  }

  /** The table and every table that extends it. */
  family(name) {
    let out = this.cache.family.get(name);
    if (out) return out;
    out = [name];
    for (const t of this.tables.values()) if (t.parent === name) out.push(...this.family(t.name));
    this.cache.family.set(name, out);
    return out;
  }

  /** Live rows of a table and of its children (the stored objects, in insertion order). */
  rows(name) {
    if (!this.hasTable(name)) return [];
    const family = this.family(name);
    return family.length === 1 ? this.tables.get(name).rows : family.flatMap((t) => this.tables.get(t).rows);
  }

  findById(table, sysId) {
    return this.rows(table).find((row) => row.sys_id === sysId);
  }

  findBy(table, field, value) {
    return this.rows(table).find((row) => row[field] === value);
  }

  /**
   * Follows a dot-walked path (caller_id.user_name) from `row` of `table`. Returns the
   * last segment's table, row (undefined past an empty reference), field and
   * definition; undefined when a segment is not a field.
   */
  walk(table, row, path) {
    const parts = String(path).split(".");
    let current = { table, row };
    for (let i = 0; i < parts.length; i++) {
      const def = this.field(current.table, parts[i]);
      if (!def) return undefined;
      if (i === parts.length - 1) return { ...current, field: parts[i], def };
      if (def.type !== "reference") return undefined;
      const id = current.row?.[parts[i]];
      current = { table: def.reference, row: id ? this.findById(def.reference, id) : undefined };
    }
    return undefined;
  }

  value(table, row, path) {
    const at = this.walk(table, row, path);
    return at?.row?.[at.field] ?? "";
  }

  /** What getDisplayValue shows: the referenced row's display value, a choice label, or the value. */
  displayValue(table, row, path) {
    const at = this.walk(table, row, path);
    const value = at?.row?.[at.field] ?? "";
    if (!value) return "";
    if (at.def.type === "reference") {
      const target = this.findById(at.def.reference, value);
      return target ? (target[this.displayField(target.sys_class_name)] ?? "") : "";
    }
    if (at.def.choices && Object.hasOwn(at.def.choices, value)) return at.def.choices[value];
    return value;
  }

  recordWrite(entry) {
    this.writes.push({ run: this.run, ...entry });
  }

  nextNumber(table) {
    let prefix;
    for (let t = this.tables.get(table); t && !prefix; t = this.tables.get(t.parent)) prefix = t.numberPrefix;
    if (!prefix) return "";
    let max = 0;
    for (const row of this.rows(table)) {
      const n = row.number?.startsWith(prefix) ? Number(row.number.slice(prefix.length)) : 0;
      if (Number.isFinite(n) && n > max) max = n;
    }
    return prefix + String(max + 1).padStart(7, "0");
  }

  insert(table, values, { workflow = true } = {}) {
    const sysId = values.sys_id || hashId("insert", ++this.inserts);
    const number = !values.number ? this.nextNumber(table) : "";
    const who = this.user?.user_name;
    const row = this.complete(table, { ...values, ...(number ? { number } : {}), sys_created_by: who, sys_updated_by: who }, sysId);
    this.tables.get(table).rows.push(row);
    this.recordWrite({ op: "insert", table, sysId: row.sys_id, values: userValues(row), workflow });
    return row;
  }

  update(row, changes, { workflow = true, autoSysFields = true, multiple = false } = {}) {
    const diff = {};
    for (const [field, to] of Object.entries(changes)) if (row[field] !== to) diff[field] = { from: row[field] ?? "", to };
    Object.assign(row, changes);
    if (autoSysFields) {
      row.sys_updated_on = formatTime(this.now);
      row.sys_updated_by = this.user?.user_name ?? "admin";
      row.sys_mod_count = String(Number(row.sys_mod_count || 0) + 1);
    }
    this.recordWrite({ op: "update", table: row.sys_class_name, sysId: row.sys_id, changes: diff, workflow, ...(multiple ? { multiple } : {}) });
  }

  delete(row, { workflow = true, multiple = false } = {}) {
    const rows = this.tables.get(row.sys_class_name).rows;
    const index = rows.indexOf(row);
    if (index === -1) return false;
    rows.splice(index, 1);
    this.recordWrite({ op: "delete", table: row.sys_class_name, sysId: row.sys_id, values: userValues(row), workflow, ...(multiple ? { multiple } : {}) });
    return true;
  }
}
