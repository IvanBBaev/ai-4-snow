// In-memory tables for the fake Glide runtime: a schema per table (fields, parent
// table, display field), rows as plain objects of strings, and the write log.
// sys_db_object, sys_dictionary and sys_choice are derived from the schema unless
// the seed brings their rows, so `discover` builds knowledge from the same data.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { capturable, expectedNames } from "../../build/story/capture-names.js";

/** A deterministic 32-hex sys_id from its parts. */
export function hashId(...parts) {
  return createHash("sha256").update(parts.map(String).join("\u0000")).digest("hex").slice(0, 32);
}

const readJson = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
// B-905: the tables a fresh dictionary marks `update_synch` (the analyzer's capture list), and B-971's name map.
const UPDATE_CAPTURE = readJson("../../build/analyzer/data/update-capture.json");
const NAME_MAP = readJson("../../build/story/data/capture-names.v1.json");
/** The update-set and history tables themselves: never tracked, whatever the capture list's prefixes match. */
const BOOKKEEPING = new Set(["sys_update_set", "sys_remote_update_set", "sys_update_xml", "sys_update_version", "sys_script_execution_history"]);
/** No script reads a capture's payload (OD-54: the response never carries it). */
const SEALED = new Set(["sys_update_xml", "sys_update_version"]);
const HISTORY = "sys_script_execution_history";
const RETENTION_PROPERTY = "glide.script_execution_history.retention_days";
const DEFAULT_RETENTION_DAYS = 7;
const DAY = 86_400_000;
/** Effects that happen after the transaction, which a rollback cannot take back. */
const NOT_REVERSIBLE = { event: "deferred", dropTable: "schema", dropColumn: "schema" };

const escapeXml = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const placeholders = (template) => [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);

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
  sys_update_set: { label: "Update Set", display: "name", key: "name", fields: { name: {}, state: {}, application: ref("sys_scope"), is_default: bool } },
  // B-323: what a commit leaves behind beside the rows it brings. B-905: a capture's application and its payload, which no
  // script reads.
  sys_remote_update_set: { label: "Retrieved Update Set", display: "name", key: "name", fields: { name: {}, state: {}, application: ref("sys_scope") } },
  sys_update_xml: {
    label: "Customer Update",
    display: "name",
    fields: {
      name: {},
      type: {},
      action: {},
      application: ref("sys_scope"),
      update_set: ref("sys_update_set"),
      remote_update_set: ref("sys_remote_update_set"),
      payload: { maxLength: 65000 },
    },
  },
  // B-905: one row per captured change; the newest of a name is `current`, the ones before it `previous`.
  sys_update_version: {
    label: "Update Version",
    display: "name",
    fields: {
      name: {},
      type: {},
      action: {},
      application: ref("sys_scope"),
      source_table: {},
      source: {},
      state: {},
      payload: { maxLength: 65000 },
    },
  },
  // B-905: a dictionary entry's documentation, the companion B-971's map names.
  sys_documentation: { label: "Field Label", display: "label", fields: { name: {}, element: {}, label: {}, language: {} } },
  // The access fields (access, read_access, create_access, update_access, delete_access) are named provisionally (PDI-7, B-904).
  sys_db_object: {
    label: "Table",
    display: "name",
    key: "name",
    fields: {
      name: {},
      label: {},
      super_class: ref("sys_db_object"),
      sys_scope: ref("sys_scope"),
      is_extendable: bool,
      access: {},
      read_access: bool,
      create_access: bool,
      update_access: bool,
      delete_access: bool,
    },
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
      // B-905: a collection's attributes as the platform stores them (`update_synch=true`).
      attributes: { maxLength: 1000 },
    },
  },
  sys_script_execution_history: {
    label: "Script Execution History",
    display: "sys_id",
    // B-905: `state` is complete, running (a run that hangs) or cancelled; the field's name is the fake's (P13).
    fields: { script: {}, result: {}, started: {}, finished: {}, executed_by: {}, rollback_context: {}, transaction: {}, state: {} },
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

const DERIVED = ["sys_db_object", "sys_dictionary", "sys_choice", "sys_documentation"];
const GUID = /^[0-9a-f]{32}$/;
const OPERATIONS = { insert: "create", update: "update", delete: "delete" };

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
    this.now = now + Number(seed.clockOffsetSeconds ?? 0) * 1000;
    this.booleanForm = seed.booleanForm === "digit" ? "digit" : "text";
    // B-340: a domain-separated instance; the session's domain (a sys_domain sys_id) or "".
    this.sessionDomain = toValue(seed.sessionDomain);
    // B-323: the database orders sys_ids without regard to case.
    this.caselessIds = seed.sysIdOrder === "caseless";
    this.unreadable = new Set(seed.unreadableProperties ?? []);
    this.rules = [];
    this.sessions = new Map();
    this.lastError = null;
    this.lastAborted = false;
    this.properties = Object.fromEntries(Object.entries(seed.properties ?? {}).map(([k, v]) => [k, toValue(v)]));
    this.tables = new Map();
    this.cache = { fields: new Map(), family: new Map() };
    this.writes = [];
    this.run = 0;
    // B-905: rollback contexts by id (the one of the run in progress too), the write a hanging run stops at, and the
    // number of capture versions so far.
    this.contexts = new Map();
    this.context = null;
    this.haltAt = undefined;
    this.halted = false;
    this.versions = 0;
    this.collections = null;
    if (seed.policy)
      this.properties["ai4snow.policy"] = Object.entries(seed.policy)
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");
    for (const rule of seed.rules ?? []) this.rules.push(rule);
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
    this.seedUpdateSet = toValue(seed.updateSet ?? this.rows("sys_update_set")[0]?.sys_id);
    this.seedApplication = toValue(this.findBy("sys_scope", "scope", seed.application ?? "global")?.sys_id ?? seed.application ?? "global");
  }

  /**
   * B-340: the domains a plain query sees on a domain-separated instance: the session's domain,
   * the domains above it and below it (sys_domain.parent), and global. Undefined when the
   * instance is not domain separated: every query then sees every row.
   */
  visibleDomains() {
    if (!this.sessionDomain) return undefined;
    const parentOf = new Map(this.rows("sys_domain").map((row) => [row.sys_id, row.parent ?? ""]));
    const chain = (id) => {
      const ids = [];
      for (let at = id; at && !ids.includes(at); at = parentOf.get(at)) ids.push(at);
      return ids;
    };
    const seen = new Set(["global", "", ...chain(this.sessionDomain)]);
    for (const id of parentOf.keys()) if (chain(id).includes(this.sessionDomain)) seen.add(id);
    return seen;
  }

  /** The run user's session: the current application and, per application, the current update set. */
  session(userName = this.user?.user_name) {
    if (!this.sessions.has(userName)) this.sessions.set(userName, { application: this.seedApplication, sets: {} });
    return this.sessions.get(userName);
  }

  get application() {
    return this.session().application;
  }

  set application(id) {
    this.session().application = id;
  }

  get updateSet() {
    return this.updateSetFor(this.application);
  }

  /** The current set of an application: the one chosen, the seed's for the seed's application, else its default set. */
  updateSetFor(application, session = this.session()) {
    if (session.sets[application]) return session.sets[application];
    if (application === this.seedApplication && this.seedUpdateSet) return this.seedUpdateSet;
    const sets = this.rows("sys_update_set").filter((row) => row.application === application);
    return (sets.find((row) => row.is_default === "true") ?? sets[0])?.sys_id ?? "";
  }

  setUpdateSet(id, application = this.application) {
    this.session().sets[application] = id;
  }

  scopeName(applicationId) {
    return this.findById("sys_scope", applicationId ?? this.application)?.scope ?? "global";
  }

  /** The scope a table belongs to: its sys_db_object row (a seed table names its `scope`; others are global). */
  tableScope(table) {
    const id = this.findBy("sys_db_object", "name", table)?.sys_scope;
    return id ? this.scopeName(id) : "global";
  }

  /** The platform's default: a write to a scoped table from another scope needs the table's grant. */
  denied(table, operation) {
    const scope = this.tableScope(table);
    const from = this.scopeName();
    if (scope === "global" || scope === from) return null;
    const object = this.findBy("sys_db_object", "name", table);
    if (object?.[`${OPERATIONS[operation]}_access`] === "true") return null;
    return `Security restricted: ${operation} operation against table '${table}' from scope '${from}' was denied because the table's ${OPERATIONS[operation]}_access is not granted`;
  }

  idTaken(id) {
    for (const table of this.tables.values()) if (table.rows.some((row) => row.sys_id === id)) return true;
    return false;
  }

  /** The rules of a table (or an ancestor) for a phase and operation. */
  rulesFor(table, when, operation) {
    const chain = [];
    for (let t = this.tables.get(table); t; t = this.tables.get(t.parent)) chain.push(t.name);
    return this.rules.filter((rule) => chain.includes(rule.table) && rule.when === when && (rule.operation ?? ["insert", "update"]).includes(operation));
  }

  /** A before rule's verdict on the record as it would be written: true when it aborts, else its fields are applied. */
  applyBefore(table, operation, values) {
    for (const rule of this.rulesFor(table, "before", operation)) {
      const abort =
        typeof rule.abortIf === "function"
          ? rule.abortIf({ ...values })
          : rule.abortIf && Object.entries(rule.abortIf).every(([f, v]) => values[f] === toValue(v));
      if (abort) return true;
      for (const [field, value] of Object.entries(rule.setFields ?? {})) values[field] = toValue(value);
    }
    return false;
  }

  /** The platform's clock moves at least a second per write. */
  tick() {
    this.now += 1000;
    return formatTime(this.now);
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
      scope: def.scope,
      access: def.access,
      attributes: def.attributes,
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
          sys_scope: this.findBy("sys_scope", "scope", table.scope ?? "global")?.sys_id ?? "global",
          is_extendable: [...this.tables.values()].some((t) => t.parent === table.name),
          access: Object.values(table.access ?? {}).some(Boolean) ? "public" : "package_private",
          read_access: Boolean(table.access?.read),
          create_access: Boolean(table.access?.create),
          update_access: Boolean(table.access?.update),
          delete_access: Boolean(table.access?.delete),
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
          attributes: Object.entries(this.seedAttributes(table.name))
            .map(([key, value]) => `${key}=${toValue(value)}`)
            .join(","),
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
      } else if (name === "sys_documentation") {
        // B-905: every field has its documentation record, as on an instance: its label, in English.
        const own = table.parent ? table.fields : new Map([...Object.entries(SYS_FIELDS).map(([f, d]) => [f, normaliseField(f, d)]), ...table.fields]);
        for (const [element, def] of own) {
          rows.push({ sys_id: hashId("sys_documentation", table.name, element, "en"), name: table.name, element, label: def.label, language: "en" });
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
    if (name === HISTORY) this.expireHistory();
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
      if (parts[i] === "payload" && SEALED.has(current.table)) throw new Error(`Security restricted: the payload of ${current.table} cannot be read`);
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

  /** Ends an operation that did not happen: nothing was written, `lastError` says why (null for an abort). */
  refuse(error, aborted = false) {
    this.lastError = error;
    this.lastAborted = aborted;
    return null;
  }

  /** Puts a record on a planned id without a write: a test's setup, not a script's insert. */
  place(table, values) {
    if (!this.hasTable(table)) throw new Error(`place: unknown table ${table}`);
    const id = values.sys_id;
    if (!GUID.test(String(id))) throw new Error("place: sys_id must be 32 hex characters");
    if (this.idTaken(id)) throw new Error(`place: sys_id ${id} is taken`);
    const row = this.complete(table, values, id);
    this.tables.get(table).rows.push(row);
    this.touched(table);
    return row;
  }

  insert(table, values, { workflow = true, aborted = false, rules = true, reason, companion = false, as, external = false } = {}) {
    this.lastError = null;
    this.lastAborted = false;
    const id = values.sys_id || hashId("insert", ++this.inserts);
    if (values.sys_id && !GUID.test(values.sys_id)) return this.refuse(`Invalid sys_id '${values.sys_id}': an insert needs 32 hex characters`);
    if (values.sys_id && this.idTaken(id)) return this.refuse(`Duplicate sys_id '${id}': the id is taken`);
    const denied = this.denied(table, "insert");
    if (denied) return this.refuse(denied);
    this.captureRule(this.captureFacts(table));
    const number = !values.number ? this.nextNumber(table) : "";
    const who = as ?? this.user?.user_name;
    const scoped = this.scopeName() !== "global" && !this.field(table, "sys_scope");
    if (scoped) {
      this.tables.get(table).fields.set("sys_scope", normaliseField("sys_scope", { reference: "sys_scope" }));
      this.cache.fields.clear();
    }
    const candidate = {
      ...values,
      ...(number ? { number } : {}),
      ...(this.field(table, "sys_scope") && !values.sys_scope ? { sys_scope: this.application } : {}),
    };
    if (aborted || (rules && this.applyBefore(table, "insert", candidate))) return this.refuse(null, true);
    this.beforeWrite();
    this.tick();
    const row = this.complete(table, { ...candidate, sys_created_by: who, sys_updated_by: who }, id);
    this.tables.get(table).rows.push(row);
    this.recordWrite({
      op: "insert",
      table,
      sysId: row.sys_id,
      values: userValues(row),
      workflow,
      ...(reason ? { reason } : {}),
      ...(companion ? { companion: true } : {}),
      ...(external ? { run: null, external: true, user: who } : {}),
    });
    this.note({ op: "insert", table, sysId: row.sys_id, before: null });
    this.touched(table);
    this.captured("insert", row, who, { external });
    if (rules) this.applyAfter(row, "insert", { workflow });
    return row;
  }

  /** After rules update the same record again, which is another update (and another sys_mod_count). */
  applyAfter(row, operation, { workflow }) {
    for (const rule of this.rulesFor(row.sys_class_name, "after", operation)) {
      if (rule.setFields)
        this.update(row, Object.fromEntries(Object.entries(rule.setFields).map(([f, v]) => [f, toValue(v)])), {
          workflow,
          rules: false,
          rule: rule.name ?? "after rule",
        });
    }
  }

  update(row, changes, { workflow = true, autoSysFields = true, multiple = false, reason, aborted = false, rules = true, rule } = {}) {
    this.lastError = null;
    this.lastAborted = false;
    const denied = this.denied(row.sys_class_name, "update");
    if (denied) return this.refuse(denied);
    this.captureRule(this.captureFacts(row.sys_class_name));
    const merged = { ...row, ...changes };
    if (aborted || (rules && this.applyBefore(row.sys_class_name, "update", merged))) return this.refuse(null, true);
    const next = Object.fromEntries(Object.entries(merged).filter(([field, value]) => field in changes || row[field] !== value));
    const diff = {};
    for (const [field, to] of Object.entries(next)) if (row[field] !== to) diff[field] = { from: row[field] ?? "", to };
    if (!Object.keys(diff).length) return row;
    this.beforeWrite();
    const before = this.context ? { ...row } : null;
    Object.assign(row, next);
    const stamp = this.tick();
    if (autoSysFields) {
      row.sys_updated_on = stamp;
      row.sys_updated_by = this.user?.user_name ?? "admin";
      row.sys_mod_count = String(Number(row.sys_mod_count || 0) + 1);
    }
    this.recordWrite({
      op: "update",
      table: row.sys_class_name,
      sysId: row.sys_id,
      changes: diff,
      workflow,
      ...(multiple ? { multiple } : {}),
      ...(reason ? { reason } : {}),
      ...(rule ? { rule } : {}),
    });
    this.note({ op: "update", table: row.sys_class_name, sysId: row.sys_id, before });
    this.touched(row.sys_class_name);
    this.captured("update", row, this.user?.user_name);
    if (rules) this.applyAfter(row, "update", { workflow });
    return row;
  }

  /** An edit by someone else (or by the run user through the UI) between runs: it logs a write, runs no rules and no script; it captures as a script's write does. */
  edit(row, changes, { user, ui = false } = {}) {
    this.captureRule(this.captureFacts(row.sys_class_name));
    const diff = {};
    for (const [field, to] of Object.entries(changes)) if (row[field] !== to) diff[field] = { from: row[field] ?? "", to };
    if (!Object.keys(diff).length) return row;
    Object.assign(row, changes);
    row.sys_updated_on = this.tick();
    row.sys_updated_by = user;
    row.sys_mod_count = String(Number(row.sys_mod_count || 0) + 1);
    this.recordWrite({
      op: "update",
      table: row.sys_class_name,
      sysId: row.sys_id,
      changes: diff,
      run: null,
      workflow: true,
      external: true,
      user,
      ...(ui ? { ui: true } : {}),
    });
    this.touched(row.sys_class_name);
    this.captured("update", row, user, { external: true });
    return row;
  }

  delete(row, { workflow = true, multiple = false, aborted = false, companion = false, as, external = false } = {}) {
    this.lastError = null;
    this.lastAborted = false;
    const denied = this.denied(row.sys_class_name, "delete");
    if (denied) return this.refuse(denied) ?? false;
    this.captureRule(this.captureFacts(row.sys_class_name));
    if (aborted || this.applyBefore(row.sys_class_name, "delete", { ...row })) return this.refuse(null, true) ?? false;
    this.beforeWrite();
    this.tick();
    const rows = this.tables.get(row.sys_class_name).rows;
    const index = rows.indexOf(row);
    if (index === -1) return false;
    rows.splice(index, 1);
    this.recordWrite({
      op: "delete",
      table: row.sys_class_name,
      sysId: row.sys_id,
      values: userValues(row),
      workflow,
      ...(multiple ? { multiple } : {}),
      ...(companion ? { companion: true } : {}),
      ...(external ? { run: null, external: true, user: as } : {}),
    });
    this.note({ op: "delete", table: row.sys_class_name, sysId: row.sys_id, before: { ...row } });
    this.touched(row.sys_class_name);
    this.captured("delete", row, as ?? this.user?.user_name, { external });
    return true;
  }

  // --- B-323: writes that keep the times the rows carry. No script makes them: no rules, and each is logged with no run. ---

  /** Writes a row as it is given, sys_updated_on and sys_mod_count included, over the row with its sys_id or as a new one (an XML import). Without times a new row gets the clock's. `tag` joins its log entry. */
  importRow(table, values, tag = {}) {
    if (!this.hasTable(table)) throw new Error(`importRow: unknown table ${table}`);
    const given = Object.fromEntries(Object.entries(values).map(([field, value]) => [field, toValue(value)]));
    if (!given.sys_id) throw new Error("importRow: a row needs its sys_id");
    const found = this.findById(table, given.sys_id);
    const row = found ? Object.assign(found, given) : this.complete(table, given, given.sys_id);
    if (!found) this.tables.get(table).rows.push(row);
    this.recordWrite({ op: found ? "update" : "insert", table, sysId: row.sys_id, values: userValues(row), run: null, workflow: true, external: true, ...tag });
    this.touched(table);
    return row;
  }

  /** Takes a row out without a script (a rollback's undoing of an insert); logged with no run. */
  removeRow(table, sysId, tag = {}) {
    const rows = this.tables.get(table)?.rows ?? [];
    const index = rows.findIndex((row) => row.sys_id === sysId);
    if (index < 0) return;
    const [row] = rows.splice(index, 1);
    this.recordWrite({ op: "delete", table, sysId, values: userValues(row), run: null, workflow: true, external: true, ...tag });
    this.touched(table);
  }

  /**
   * A simulated commit of a retrieved update set: `rows` ({ table, values }) keep the times of the instance they come
   * from, while the set's own rows (sys_remote_update_set, sys_update_set, one sys_update_xml per row) are of now.
   */
  commitUpdateSet(name, rows) {
    this.tick();
    const remote = this.importRow("sys_remote_update_set", { sys_id: hashId("remote set", name, this.now), name, state: "committed" });
    const local = this.importRow("sys_update_set", { sys_id: hashId("set", name, this.now), name, state: "complete" });
    for (const { table, values } of rows) {
      const update = `${table}_${values.sys_id}`;
      const type = this.tables.get(table)?.label;
      const set = { update_set: local.sys_id, remote_update_set: remote.sys_id };
      this.importRow("sys_update_xml", { sys_id: hashId("update", update, this.now), name: update, type, action: "INSERT_OR_UPDATE", ...set });
      this.importRow(table, values);
    }
  }

  /** Runs `write` and returns what rollBack() needs: every row it touched as it was before, with no values for one it put in. */
  recorded(write) {
    const images = () => new Map([...this.tables.values()].flatMap(({ name, rows }) => rows.map((row) => [`${name} ${row.sys_id}`, { ...row }])));
    const before = images();
    write();
    const after = images();
    const touched = [...new Set([...before.keys(), ...after.keys()])].filter((key) => JSON.stringify(before.get(key)) !== JSON.stringify(after.get(key)));
    return touched.map((key) => ({ table: key.split(" ")[0], sysId: key.split(" ")[1], values: before.get(key) }));
  }

  /** Puts the rows of recorded() back as they were, their older times and sys_mod_count included; a row that was put in goes. */
  rollBack(context) {
    for (const { table, sysId, values } of context) {
      if (values) this.importRow(table, values);
      else this.removeRow(table, sysId);
    }
  }

  /** A table and its dictionary rows go (its documentation too); a table that others extend stays. Logged as a schema write. */
  dropTable(name) {
    if (!this.hasTable(name) || this.family(name).length > 1) return false;
    this.beforeWrite();
    this.tables.delete(name);
    this.cache.fields.clear();
    this.cache.family.clear();
    for (const [table, key] of [
      ["sys_db_object", "name"],
      ["sys_dictionary", "name"],
      ["sys_choice", "name"],
      ["sys_documentation", "name"],
    ]) {
      // A drop of one of these tables itself has taken it away already.
      const rows = this.tables.get(table)?.rows ?? [];
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i][key] === name) rows.splice(i, 1);
    }
    this.recordWrite({ op: "dropTable", table: name, schema: true });
    this.note({ op: "dropTable", table: name });
    this.touched("sys_dictionary");
    return true;
  }

  dropColumn(table, field) {
    const own = this.tables.get(table)?.fields;
    if (!own?.has(field)) return false;
    this.beforeWrite();
    own.delete(field);
    this.cache.fields.clear();
    for (const row of this.tables.get(table).rows) delete row[field];
    for (const described of ["sys_dictionary", "sys_documentation"]) {
      const rows = this.tables.get(described)?.rows ?? [];
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i].name === table && rows[i].element === field) rows.splice(i, 1);
    }
    this.recordWrite({ op: "dropColumn", table, field, schema: true });
    this.note({ op: "dropColumn", table, field });
    return true;
  }

  // --- B-905: capture by the name map, the execution history's retention, a run that hangs, rollback contexts ---

  /** A table's collection attributes in a fresh dictionary: the seed's, else `update_synch` for a table on the capture list. */
  seedAttributes(name) {
    const own = this.tables.get(name)?.attributes;
    if (own) return own;
    return this.onCaptureList(name) ? { update_synch: true } : {};
  }

  /** update-capture.json's tracked list, as its comment reads it: a prefix by `*`, a family by `descendants`, any letter case. */
  onCaptureList(name) {
    if (BOOKKEEPING.has(name)) return false;
    const lower = name.toLowerCase();
    const chain = [];
    for (let t = this.tables.get(name); t; t = this.tables.get(t.parent)) chain.push(t.name.toLowerCase());
    return UPDATE_CAPTURE.tracked.some(({ table, descendants }) => {
      const entry = table.toLowerCase();
      if (entry.endsWith("*")) return lower.startsWith(entry.slice(0, -1));
      return lower === entry || (descendants === true && chain.includes(entry));
    });
  }

  /** What B-971's rule reads of a table: its parents, and its collection's attributes as the dictionary holds them now. */
  captureFacts(table) {
    const parents = [];
    for (let t = this.tables.get(this.tables.get(table)?.parent); t; t = this.tables.get(t.parent)) parents.push(t.name);
    // rows() reads a dropped dictionary as empty, so a later write to another table still completes (review round 4).
    this.collections ??= new Map(
      this.rows("sys_dictionary")
        .filter((row) => row.element === "")
        .map((row) => [row.name, row]),
    );
    const attributes = {};
    for (const part of String(this.collections.get(table)?.attributes ?? "").split(",")) {
      const at = part.indexOf("=");
      if (at > 0) attributes[part.slice(0, at).trim()] = part.slice(at + 1).trim();
    }
    return { table, parents, attributes };
  }

  /** The index of collection rows goes stale when the dictionary changes. */
  touched(table) {
    if (table === "sys_dictionary") this.collections = null;
  }

  /** The application a record belongs to: its `sys_scope`, else its table's. */
  recordApplication(row) {
    return row.sys_scope || this.findBy("sys_db_object", "name", row.sys_class_name)?.sys_scope || "global";
  }

  /**
   * B-971's answer for a table. One of a special handler outside v1 (B-972), or one that extends it, has no known capture:
   * a write there throws before it changes a row, since writing no capture would read as "the platform captured nothing".
   * `unmodelled` keeps the message, so that the run reports it as its error even when the script catches the throw.
   */
  captureRule(facts) {
    const rule = capturable(facts);
    if (rule.reason === "special handler outside v1") {
      this.unmodelled = `capture: ${facts.table} is not modelled (${rule.reason})`;
      throw new Error(this.unmodelled);
    }
    return rule;
  }

  /**
   * A write to a tracked table, as B-971's rule decides it from the table's facts, upserts its capture under B-971's name
   * in the writer's current set of the record's application (an insert's: the session's), and writes the map's companions.
   */
  captured(op, row, user = this.user?.user_name ?? "admin", { external = false } = {}) {
    const table = row.sys_class_name;
    if (BOOKKEEPING.has(table) || !this.hasTable(table)) return;
    const facts = this.captureFacts(table);
    if (this.captureRule(facts).result !== "capturable") return;
    const fields = Object.fromEntries(Object.entries(row).filter(([, value]) => typeof value === "string"));
    const names = expectedNames([{ op: op === "delete" ? "remove" : op, table, sysId: row.sys_id, fields }], [facts]);
    const own = names.expected.find((name) => !name.companion);
    if (own) {
      const application = op === "insert" ? this.session(user).application : this.recordApplication(row);
      const set = this.updateSetFor(application, this.session(user));
      this.upsertCapture(own.name, { table, ...this.captureState(op, row), application, set, user });
    }
    this.writeCompanions(op, row, user, external);
  }

  /**
   * A coalesced name (B-971: a map row with a name and fields of its own) stands for every record that gives it: its
   * capture stays INSERT_OR_UPDATE while one of them is left, DELETE once the last goes, and its payload holds them all.
   */
  captureState(op, row) {
    const table = row.sys_class_name;
    const mapped = NAME_MAP.rows.find((entry) => entry.table === table);
    if (!mapped || mapped.name === NAME_MAP.default.name || mapped.fields.length === 0)
      return { action: op === "delete" ? "DELETE" : "INSERT_OR_UPDATE", records: [row] };
    const members = this.tables.get(table).rows.filter((other) => mapped.fields.every((field) => other[field] === row[field]));
    return members.length ? { action: "INSERT_OR_UPDATE", records: members } : { action: "DELETE", records: [row] };
  }

  /** One sys_update_xml row per name and set, updated in place by a later change in that set; a version per change. */
  upsertCapture(name, { table, action, records, application, set, user }) {
    const updates = this.tables.get("sys_update_xml")?.rows;
    const versions = this.tables.get("sys_update_version")?.rows;
    // A drop of a capture table itself leaves the capture nowhere to go; the write stands (review round 4).
    if (!updates || !versions) return;
    const stamp = formatTime(this.now);
    const type = this.tables.get(table)?.label ?? table;
    const body = records.map((record) => {
      const fields = Object.entries(userValues(record)).map(([field, value]) => `<${field}>${escapeXml(value)}</${field}>`);
      return `<${table} action="${action}">${fields.join("")}</${table}>`;
    });
    const payload = `<?xml version="1.0" encoding="UTF-8"?><record_update table="${table}">${body.join("")}</record_update>`;
    const found = updates.find((other) => other.name === name && other.update_set === set);
    if (found)
      Object.assign(found, {
        type,
        action,
        application,
        payload,
        sys_updated_on: stamp,
        sys_updated_by: user,
        sys_mod_count: String(Number(found.sys_mod_count || 0) + 1),
      });
    else {
      const values = {
        name,
        type,
        action,
        application,
        update_set: set,
        payload,
        sys_created_on: stamp,
        sys_updated_on: stamp,
        sys_created_by: user,
        sys_updated_by: user,
      };
      updates.push(this.complete("sys_update_xml", values, hashId("sys_update_xml", name, set)));
    }
    for (const version of versions) if (version.name === name && version.state === "current") version.state = "previous";
    const version = { name, type, action, application, source_table: "sys_update_set", source: set, state: "current", payload };
    const stamps = { sys_created_on: stamp, sys_updated_on: stamp, sys_created_by: user, sys_updated_by: user };
    versions.push(this.complete("sys_update_version", { ...version, ...stamps }, hashId("sys_update_version", name, ++this.versions)));
  }

  /**
   * B-971's companion records of a written record (a dictionary entry's documentation): one is inserted with its record
   * (its label the entry's column label), captured again with its record's update, and deleted with it; each captures
   * itself.
   */
  writeCompanions(op, row, user, external) {
    const mapped = NAME_MAP.rows.find((entry) => entry.table === row.sys_class_name);
    for (const companion of mapped?.companions ?? []) {
      if (!this.hasTable(companion.table)) continue;
      const keys = placeholders(companion.name).filter((key) => key !== "table" && key !== "sys_id");
      const values = Object.fromEntries(keys.map((key) => [key, key in row ? row[key] : toValue(companion.defaults?.[key])]));
      const found = this.rows(companion.table).find((other) => keys.every((key) => other[key] === values[key]));
      const options = { companion: true, as: user, external };
      if (op === "delete") {
        if (found) this.delete(found, options);
      } else if (found) this.captured("update", found, user, { external });
      else if (op === "insert") {
        const label = companion.table === "sys_documentation" && row.column_label ? { label: row.column_label } : {};
        this.insert(companion.table, { ...values, ...label }, { ...options, rules: false });
      }
    }
  }

  /** Rows of the execution history past its retention (the property's days, else 7) are gone. */
  expireHistory() {
    const table = this.tables.get(HISTORY);
    if (!table) return;
    const days = Number(this.properties[RETENTION_PROPERTY]);
    const horizon = formatTime(this.now - (Number.isFinite(days) && days > 0 ? days : DEFAULT_RETENTION_DAYS) * DAY);
    for (let i = table.rows.length - 1; i >= 0; i--) if ((table.rows[i].started || table.rows[i].sys_created_on) < horizon) table.rows.splice(i, 1);
  }

  /** A run that hangs (runtime.hangAfter) makes no write past its point: its transaction stops there until a cancel. */
  beforeWrite() {
    if (this.haltAt === undefined || this.writes.length < this.haltAt) return;
    this.halted = true;
    throw new Error("the transaction hangs here until it is cancelled");
  }

  /** A property write, which a rollback context restores. */
  setProperty(name, to) {
    this.beforeWrite();
    const from = this.properties[name] ?? null;
    this.recordWrite({ op: "setProperty", name, from, to });
    this.note({ op: "setProperty", name, from });
    this.properties[name] = to;
  }

  /** A queued event: an effect after the transaction, which a rollback cannot take back. */
  queueEvent({ name, table, sysId, parm1, parm2 }) {
    this.beforeWrite();
    this.recordWrite({ op: "event", name, table, sysId, parm1, parm2 });
    this.note({ op: "event", name, table, sysId });
  }

  /** A run that records for rollback keeps its writes' before-images in a context. */
  openContext(id) {
    this.context = { id, entries: [] };
    this.contexts.set(id, this.context);
  }

  /** At the run's end, each record's state, to tell a later change from the run's own. */
  closeContext() {
    const context = this.context;
    if (!context) return;
    this.context = null;
    context.finals = new Map();
    const find = this.lookup();
    for (const entry of context.entries) {
      const key = this.contextKey(entry);
      if (key && !context.finals.has(key)) context.finals.set(key, { entry, state: this.stateOf(entry, find) });
    }
  }

  note(entry) {
    this.context?.entries.push(entry);
  }

  contextKey(entry) {
    if (NOT_REVERSIBLE[entry.op]) return undefined;
    return entry.op === "setProperty" ? `property ${entry.name}` : `${entry.table} ${entry.sysId}`;
  }

  /** Rows by table and sys_id, each table indexed once: a bulk write's context reads many records. */
  lookup() {
    const indexes = new Map();
    return (table, sysId) => {
      if (!indexes.has(table)) indexes.set(table, new Map((this.tables.get(table)?.rows ?? []).map((row) => [row.sys_id, row])));
      return indexes.get(table).get(sysId);
    };
  }

  stateOf(entry, find) {
    if (entry.op === "setProperty") return JSON.stringify(this.properties[entry.name] ?? null);
    return JSON.stringify(find(entry.table, entry.sysId) ?? null);
  }

  /**
   * Restores a run's rollback context, newest write first: a row comes back as it was before the run (an inserted one
   * goes), and a property takes its value again. A record or property changed after the run is skipped whole (P7), and
   * what a rollback cannot take back (an event, a schema write) is listed. Its writes are logged with no run.
   */
  rollback(id) {
    const context = this.contexts.get(id);
    if (!context?.finals) throw new Error(`rollback: no finished rollback context ${id}`);
    if (context.rolledBack) throw new Error(`rollback: the context ${id} was rolled back already`);
    context.rolledBack = true;
    const report = { restored: [], skipped: [], notReversible: [] };
    const skipped = new Set();
    const find = this.lookup();
    for (const [key, { entry, state }] of context.finals) {
      // A record of a table dropped since is listed as not reversible below, not as skipped.
      if (entry.op !== "setProperty" && !this.hasTable(entry.table)) continue;
      if (this.stateOf(entry, find) === state) continue;
      skipped.add(key);
      report.skipped.push(entry.op === "setProperty" ? { property: entry.name } : { table: entry.table, sysId: entry.sysId });
    }
    const tag = { rollback: id };
    for (const entry of [...context.entries].reverse()) {
      const where = Object.fromEntries(["name", "table", "sysId", "field"].filter((key) => entry[key]).map((key) => [key, entry[key]]));
      const reason = NOT_REVERSIBLE[entry.op] ?? (entry.op !== "setProperty" && !this.hasTable(entry.table) ? "schema" : undefined);
      if (reason) report.notReversible.push({ op: entry.op, ...where, reason });
      else if (!skipped.has(this.contextKey(entry))) {
        if (entry.op === "setProperty") {
          this.recordWrite({
            op: "setProperty",
            name: entry.name,
            from: this.properties[entry.name] ?? null,
            to: entry.from,
            run: null,
            external: true,
            ...tag,
          });
          if (entry.from === null) delete this.properties[entry.name];
          else this.properties[entry.name] = entry.from;
        } else if (entry.before) this.importRow(entry.table, entry.before, tag);
        else this.removeRow(entry.table, entry.sysId, tag);
        report.restored.push({ op: entry.op, ...where });
      }
    }
    return report;
  }
}
