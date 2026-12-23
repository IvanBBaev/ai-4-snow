// The Glide API subset of the fake runtime: gs, GlideRecord, GlideAggregate,
// GlideElement, GlideDateTime, GlideUpdateSet and JSUtil, over a Database.
// Records and elements are host objects whose [[Class]] tag reads like Rhino's
// ("[object GlideRecord]"), so code that tells host objects apart (the wrapper's
// replacer) sees them as the platform's. Field access (gr.number, gr.caller_id.name)
// goes through a Proxy; values are strings, as on the platform.

import { formatTime, hashId, toValue } from "./db.mjs";
import { Query, compare, normaliseOperator, sortRows } from "./query.mjs";

const DAY = 86_400_000;
function format(message, args) {
  return String(message).replace(/\{(\d+)\}/g, (whole, i) => (Number(i) < args.length ? String(args[Number(i)]) : whole));
}

/** A Proxy that serves the target's methods first, then `extra(name)` for anything else. */
function hostProxy(target, extra, assign) {
  return new Proxy(target, {
    get(t, prop) {
      if (typeof prop === "symbol" || prop in t) {
        const value = Reflect.get(t, prop, t);
        return typeof value === "function" && prop !== "constructor" ? value.bind(t) : value;
      }
      return extra(prop);
    },
    set(t, prop, value) {
      if (typeof prop === "string" && !(prop in t) && assign?.(prop, value)) return true;
      return Reflect.set(t, prop, value, t);
    },
    has(t, prop) {
      return prop in t || (typeof prop === "string" && extra(prop) !== undefined);
    },
  });
}

/**
 * The Glide globals for one run. `print` receives each printed line (without the
 * "*** Script: " prefix), `realm` holds the run context's Error constructors, and
 * `warnings` collects what the platform would only log (invalid queries).
 */
export function createGlideApi({ db, print, realm, warnings }) {
  const state = new WeakMap();
  const messages = { info: [], error: [] };
  const fail = (message) => {
    throw new realm.Error(message);
  };
  // Booleans are stored as "true"/"false"; a seed's booleanForm "digit" reads them as "1"/"0" (row R3's form, B-904).
  const shown = (def, value) => (db.booleanForm === "digit" && def?.type === "boolean" ? (value === "true" ? "1" : value === "false" ? "0" : value) : value);
  const canon = (table, field, value) => {
    if (db.field(table, field)?.type !== "boolean") return value;
    return value === "1" ? "true" : value === "0" ? "false" : value;
  };
  const noteInvalid = (query) => {
    for (const reason of query.invalid) {
      const warning = `Invalid query detected: ${reason}`;
      if (!warnings.includes(warning)) warnings.push(warning);
    }
  };

  // --- GlideElement -------------------------------------------------------

  /** An element: `read`/`display` give its value, `write` (records only) sets it. */
  class GlideElement {
    toString() {
      return shown(state.get(this).def, state.get(this).read());
    }
    valueOf() {
      return shown(state.get(this).def, state.get(this).read());
    }
    getDisplayValue() {
      return state.get(this).display();
    }
    getChoiceValue() {
      return state.get(this).display();
    }
    setValue(value) {
      const s = state.get(this);
      if (!s.write) fail(`${s.field} cannot be set through a dot-walked element`);
      s.write(toValue(value));
    }
    setDisplayValue(value) {
      this.setValue(value);
    }
    nil() {
      return state.get(this).read() === "";
    }
    getName() {
      return state.get(this).field;
    }
    getLabel() {
      return state.get(this).def.label;
    }
    getTableName() {
      return state.get(this).table;
    }
    getReferenceTable() {
      return state.get(this).def.reference ?? "";
    }
    getRefRecord() {
      const s = state.get(this);
      const gr = new GlideRecord(s.def.reference ?? "");
      if (s.def.reference && s.read()) gr.get(s.read());
      return gr;
    }
    getED() {
      const { def, field } = state.get(this);
      return {
        getName: () => field,
        getLabel: () => def.label,
        getInternalType: () => def.type,
        getLength: () => def.maxLength,
        isChoiceTable: () => Boolean(def.choices),
        isVirtual: () => Boolean(def.virtual),
        isMandatory: () => Boolean(def.mandatory),
        isReference: () => def.type === "reference",
        getReference: () => def.reference ?? "",
      };
    }
    changes() {
      return false;
    }
    changesTo() {
      return false;
    }
    changesFrom() {
      return false;
    }
  }
  Object.defineProperty(GlideElement.prototype, Symbol.toStringTag, { value: "GlideElement" });

  function element(s) {
    const target = new GlideElement();
    state.set(target, s);
    return hostProxy(target, (prop) => {
      // Dot-walking: a reference element exposes the referenced record's fields.
      if (s.def.type !== "reference" || !db.field(s.def.reference, prop)) return undefined;
      const row = () => (s.read() ? db.findById(s.def.reference, s.read()) : undefined);
      return element({
        table: s.def.reference,
        field: prop,
        def: db.field(s.def.reference, prop),
        read: () => row()?.[prop] ?? "",
        display: () => (row() ? db.displayValue(s.def.reference, row(), prop) : ""),
      });
    });
  }

  // --- Query methods shared by GlideRecord and GlideAggregate ---------------

  class Queryable {
    addQuery(field, op, value) {
      const s = state.get(this);
      if (arguments.length === 1) {
        s.query.addEncoded(field);
        return condition(s, undefined);
      }
      const operator = arguments.length === 2 ? "=" : normaliseOperator(op);
      const raw = arguments.length === 2 ? op : value;
      if (!operator) {
        s.query.invalid.push(`Unknown operator ${op}`);
        return condition(s, undefined);
      }
      return condition(s, s.query.and({ field: String(field), op: operator, value: Array.isArray(raw) ? raw.map(toValue).join(",") : toValue(raw) }));
    }
    addEncodedQuery(encoded) {
      state.get(this).query.addEncoded(encoded);
    }
    addNullQuery(field) {
      return this.addQuery(field, "ISEMPTY", "");
    }
    addNotNullQuery(field) {
      return this.addQuery(field, "ISNOTEMPTY", "");
    }
    addActiveQuery() {
      return this.addQuery("active", "=", "true");
    }
    addInactiveQuery() {
      return this.addQuery("active", "=", "false");
    }
    orderBy(field) {
      state.get(this).query.orderBy(String(field), false);
    }
    orderByDesc(field) {
      state.get(this).query.orderBy(String(field), true);
    }
    setLimit(limit) {
      state.get(this).limit = Number(limit);
    }
    chooseWindow(first, last) {
      state.get(this).window = [Number(first), Number(last)];
    }
    getEncodedQuery() {
      return state.get(this).query.encoded();
    }
    isValid() {
      return db.hasTable(state.get(this).table);
    }
    isValidField(field) {
      return Boolean(db.field(state.get(this).table, field));
    }
    getTableName() {
      return state.get(this).table;
    }
    canRead() {
      return true;
    }
    canWrite() {
      return true;
    }
    canCreate() {
      return true;
    }
    canDelete() {
      return true;
    }
  }

  function condition(s, clause) {
    const self = {
      addOrCondition(field, op, value) {
        if (!clause) return self;
        const operator = arguments.length === 2 ? "=" : normaliseOperator(op);
        const raw = arguments.length === 2 ? op : value;
        if (operator) s.query.or(clause, { field: String(field), op: operator, value: Array.isArray(raw) ? raw.map(toValue).join(",") : toValue(raw) });
        else s.query.invalid.push(`Unknown operator ${op}`);
        return self;
      },
    };
    return self;
  }

  function matching(s) {
    if (!db.hasTable(s.table)) return [];
    const rows = s.query.run(db, s.table);
    noteInvalid(s.query);
    return s.noDomain ? rows : inDomains(s.table, rows);
  }

  /**
   * B-340: on a domain-separated instance a plain query sees only the session's domains and global
   * (db.visibleDomains); queryNoDomain() sees every domain. A record's domain is its sys_domain, a
   * domain's own record (sys_domain) is its sys_id.
   */
  function inDomains(table, rows) {
    const visible = db.visibleDomains();
    if (!visible) return rows;
    if (table === "sys_domain") return rows.filter((row) => visible.has(row.sys_id));
    if (!db.field(table, "sys_domain")) return rows;
    return rows.filter((row) => visible.has(row.sys_domain ?? ""));
  }

  function windowed(s, rows) {
    let out = rows;
    if (s.window) out = out.slice(Math.max(0, s.window[0]), Math.max(0, s.window[1]));
    if (Number.isFinite(s.limit) && s.limit >= 0) out = out.slice(0, s.limit);
    return out;
  }

  // --- GlideRecord ----------------------------------------------------------

  class GlideRecord extends Queryable {
    constructor(table) {
      super();
      const s = {
        table: String(table ?? ""),
        query: new Query(),
        results: null,
        pos: -1,
        cur: null,
        pending: {},
        isNew: false,
        workflow: true,
        autoSys: true,
        abort: false,
        aborted: false,
        error: null,
      };
      state.set(this, s);
      const fieldOf = (prop) => (db.field(s.table, prop) ? prop : undefined);
      return hostProxy(
        this,
        (prop) => (fieldOf(prop) ? recordElement(s, prop) : undefined),
        (prop, value) => {
          if (!fieldOf(prop)) return false;
          s.pending[prop] = canon(s.table, prop, toValue(value));
          return true;
        },
      );
    }
    queryNoDomain(field, value) {
      state.get(this).noDomain = true;
      if (arguments.length >= 2) this.query(field, value);
      else this.query();
    }
    query(field, value) {
      const s = state.get(this);
      if (arguments.length >= 2) this.addQuery(field, value);
      s.results = windowed(s, matching(s));
      s.pos = -1;
      s.cur = null;
      s.pending = {};
      s.isNew = false;
    }
    next() {
      const s = state.get(this);
      if (!s.results) return false;
      s.pos += 1;
      s.pending = {};
      s.isNew = false;
      s.cur = s.results[s.pos] ?? null;
      return s.cur !== null;
    }
    hasNext() {
      const s = state.get(this);
      return Boolean(s.results) && s.pos + 1 < s.results.length;
    }
    getRowCount() {
      return state.get(this).results?.length ?? 0;
    }
    get(field, value) {
      const s = state.get(this);
      let row;
      if (db.hasTable(s.table)) {
        if (arguments.length >= 2) row = db.rows(s.table).find((r) => db.value(s.table, r, field) === toValue(value));
        else {
          const id = toValue(field);
          row = id ? (db.findById(s.table, id) ?? db.findBy(s.table, db.displayField(s.table), id)) : undefined;
        }
      }
      s.results = [];
      s.pos = -1;
      s.cur = row ?? null;
      s.pending = {};
      s.isNew = false;
      return Boolean(row);
    }
    getValue(field) {
      const s = state.get(this);
      const value = shown(db.walk(s.table, undefined, field)?.def, db.value(s.table, view(s), field));
      return value === "" ? null : value;
    }
    setValue(field, value) {
      const s = state.get(this);
      if (db.field(s.table, field)) s.pending[field] = canon(s.table, field, toValue(value));
    }
    getDisplayValue(field) {
      const s = state.get(this);
      const row = view(s);
      if (!row) return "";
      return db.displayValue(s.table, row, field === undefined ? db.displayField(s.table) : field);
    }
    getElement(field) {
      const s = state.get(this);
      return db.walk(s.table, undefined, field) ? recordElement(s, field) : null;
    }
    getUniqueValue() {
      return view(state.get(this))?.sys_id || null;
    }
    getRecordClassName() {
      const s = state.get(this);
      return s.cur?.sys_class_name ?? s.table;
    }
    getClassDisplayValue() {
      const s = state.get(this);
      return db.tables.get(s.cur?.sys_class_name ?? s.table)?.label ?? "";
    }
    getLink() {
      const s = state.get(this);
      return `${s.table}.do?sys_id=${this.getUniqueValue() ?? ""}`;
    }
    isValidRecord() {
      return state.get(this).cur !== null;
    }
    isNewRecord() {
      return state.get(this).isNew;
    }
    getLastErrorMessage() {
      return state.get(this).error;
    }
    setNewGuidValue(id) {
      state.get(this).pending.sys_id = toValue(id);
    }
    setAbortAction(on) {
      state.get(this).abort = Boolean(on);
    }
    isActionAborted() {
      const s = state.get(this);
      return s.abort || s.aborted;
    }
    initialize() {
      const s = state.get(this);
      s.cur = null;
      s.pending = {};
      s.isNew = true;
    }
    newRecord() {
      this.initialize();
      state.get(this).pending.sys_id = hashId("insert", ++db.inserts);
    }
    setWorkflow(on) {
      state.get(this).workflow = Boolean(on);
    }
    autoSysFields(on) {
      state.get(this).autoSys = Boolean(on);
    }
    insert(reason) {
      const s = state.get(this);
      if (!db.hasTable(s.table)) return null;
      const base = s.cur && !s.isNew ? { ...s.cur, sys_id: "" } : {};
      const row = db.insert(
        s.table,
        { ...base, ...s.pending },
        { workflow: s.workflow, aborted: s.abort, reason: reason === undefined ? undefined : toValue(reason) },
      );
      outcome(s);
      if (!row) return null;
      s.cur = row;
      s.pending = {};
      s.isNew = false;
      return row.sys_id;
    }
    update(reason) {
      const s = state.get(this);
      if (s.isNew || !s.cur) return this.insert(reason);
      const row = db.update(s.cur, s.pending, {
        workflow: s.workflow,
        autoSysFields: s.autoSys,
        aborted: s.abort,
        reason: reason === undefined ? undefined : toValue(reason),
      });
      outcome(s);
      if (!row) return null;
      s.pending = {};
      return s.cur.sys_id;
    }
    deleteRecord() {
      const s = state.get(this);
      if (!s.cur) return false;
      const done = db.delete(s.cur, { workflow: s.workflow, aborted: s.abort });
      outcome(s);
      if (done) s.cur = null;
      return done;
    }
    updateMultiple() {
      const s = state.get(this);
      for (const row of windowed(s, matching(s))) {
        db.update(row, { ...s.pending }, { workflow: s.workflow, autoSysFields: s.autoSys, multiple: true, aborted: s.abort });
        outcome(s);
      }
      s.pending = {};
    }
    deleteMultiple() {
      const s = state.get(this);
      for (const row of windowed(s, matching(s))) {
        db.delete(row, { workflow: s.workflow, multiple: true, aborted: s.abort });
        outcome(s);
      }
    }
  }
  Object.defineProperty(GlideRecord.prototype, Symbol.toStringTag, { value: "GlideRecord" });

  /** What the last write did: an abort, or a refusal the platform logs. */
  function outcome(s) {
    s.aborted = db.lastAborted;
    s.error = db.lastError;
    if (db.lastError && !warnings.includes(db.lastError)) warnings.push(db.lastError);
  }

  /** The current row with unsaved changes applied; undefined before next()/get(). */
  function view(s) {
    if (!s.cur && !s.isNew) return undefined;
    const base = s.cur ?? { sys_class_name: s.table };
    return Object.keys(s.pending).length ? { ...base, ...s.pending } : base;
  }

  function recordElement(s, path) {
    const at = db.walk(s.table, undefined, path);
    const leaf = !path.includes(".");
    return element({
      table: at.table,
      field: at.field,
      def: at.def,
      read: () => (view(s) ? db.value(s.table, view(s), path) : ""),
      display: () => (view(s) ? db.displayValue(s.table, view(s), path) : ""),
      write: leaf
        ? (value) => {
            s.pending[path] = canon(s.table, path, value);
          }
        : undefined,
    });
  }

  // --- GlideQuery (its writes only, B-029) ----------------------------------

  // `where`, then `insert`, `update` (the first row it selects) and `updateMultiple`, each given an
  // object of values by field. GlideQuery checks the values before it writes: a field the table
  // lacks, or a value of a choice field that is none of its stored values (a label, say), throws
  // and writes nothing. Provisional: not verified on an instance (verified: false).
  function GlideQuery(table) {
    if (!(this instanceof GlideQuery)) return new GlideQuery(table);
    const s = { table: String(table ?? ""), query: new Query() };
    // A condition's field may be dot-walked (`caller_id.name`): its first segment is checked.
    const named = (field) => {
      if (!db.field(s.table, String(field).split(".")[0])) fail(`Unknown field '${field}' in table '${s.table}'`);
      return String(field);
    };
    const checked = (values) => {
      if (!db.hasTable(s.table)) fail(`Unknown table '${s.table}'`);
      const out = {};
      for (const [field, raw] of Object.entries(values ?? {})) {
        if (field.includes(".")) fail(`A dot-walked field '${field}' cannot be written`);
        const def = db.field(s.table, named(field));
        const value = canon(s.table, field, toValue(raw));
        if (def.choices && value !== "" && !Object.hasOwn(def.choices, value)) fail(`Invalid choice '${value}' for field '${field}' in table '${s.table}'`);
        out[field] = value;
      }
      return out;
    };
    const optional = (row) => ({
      isPresent: () => Boolean(row),
      isEmpty: () => !row,
      get: () => (row ? { ...row } : fail("Optional is empty")),
      orElse: (other) => (row ? { ...row } : other),
    });
    const self = this;
    this.where = function where(field, op, value) {
      const two = arguments.length === 2;
      const operator = two ? "=" : normaliseOperator(op);
      if (!operator) fail(`Unknown operator ${op}`);
      s.query.and({ field: named(field), op: operator, value: toValue(two ? op : value) });
      return self;
    };
    this.insert = (values) => {
      const row = db.insert(s.table, checked(values));
      if (db.lastError) fail(db.lastError);
      return optional(row);
    };
    this.update = (values) => {
      const changes = checked(values);
      const [row] = matching(s);
      return optional(row ? db.update(row, changes) : undefined);
    };
    this.updateMultiple = (values) => {
      const changes = checked(values);
      const rows = matching(s);
      for (const row of rows) db.update(row, { ...changes }, { multiple: true });
      return { rowCount: rows.length };
    };
  }
  Object.defineProperty(GlideQuery.prototype, Symbol.toStringTag, { value: "GlideQuery" });

  // --- GlideAggregate -------------------------------------------------------

  // Grouping follows the platform's API reference: an aggregate's field is "the field to group
  // the results of the aggregation by", so without groupBy() and without setGroup(false) the
  // rows are grouped by every aggregated field (any aggregate, COUNT included), in ascending
  // order of the group values (an empty value first) unless the script orders by that field.
  // One next() then reads the first group only: a MAX without setGroup(false) is the smallest
  // value (B-278, OD-34). orderBy() and orderByDesc() add their field to the groups, unless
  // setGroup(false) (B-031). Provisional (verified: false): from the platform's documentation, not
  // observed on an instance yet. An encoded query's ORDERBY only sorts: nothing says it groups.
  class GlideAggregate extends Queryable {
    constructor(table) {
      super();
      state.set(this, {
        table: String(table ?? ""),
        query: new Query(),
        aggregates: [],
        groupBy: [],
        orderedBy: [],
        group: true,
        by: [],
        groups: null,
        pos: -1,
        orderAggregate: null,
      });
    }
    addAggregate(type, field) {
      state.get(this).aggregates.push({ type: String(type).toUpperCase(), field: field === undefined || field === null ? "" : String(field) });
    }
    groupBy(field) {
      const s = state.get(this);
      if (db.walk(s.table, undefined, String(field))) s.groupBy.push(String(field));
    }
    setGroup(on) {
      const s = state.get(this);
      s.group = Boolean(on);
      if (!on) s.groupBy = [];
    }
    orderBy(field) {
      super.orderBy(field);
      state.get(this).orderedBy.push(String(field));
    }
    orderByDesc(field) {
      super.orderByDesc(field);
      state.get(this).orderedBy.push(String(field));
    }
    orderByAggregate(type, field) {
      state.get(this).orderAggregate = { type: String(type).toUpperCase(), field: field === undefined ? "" : String(field) };
    }
    query() {
      const s = state.get(this);
      const rows = matching(s);
      const implicit = s.group ? [...new Set(s.aggregates.map((a) => a.field).filter((f) => f && db.field(s.table, f)))] : [];
      const ordered = s.group ? s.orderedBy.filter((f) => db.walk(s.table, undefined, f)) : [];
      const by = [...new Set([...(s.groupBy.length ? s.groupBy : implicit), ...ordered])];
      s.by = by;
      const groups = new Map();
      if (by.length === 0) {
        if (db.hasTable(s.table)) groups.set("", { rows });
      } else {
        for (const row of rows) {
          const key = JSON.stringify(by.map((f) => db.value(s.table, row, f)));
          if (!groups.has(key)) groups.set(key, { rows: [] });
          groups.get(key).rows.push(row);
        }
      }
      let list = [...groups.values()];
      if (by.length) {
        const explicit = s.query.order.filter((o) => by.includes(o.field));
        const order = explicit.length ? explicit : by.map((field) => ({ field, desc: false }));
        list = sortRows(
          db,
          s.table,
          list.map((g) => g.rows[0]),
          order,
        ).map((first) => list.find((g) => g.rows[0] === first));
      }
      if (s.orderAggregate) {
        const { type, field } = s.orderAggregate;
        list = list
          .map((g, index) => ({ g, index, v: aggregate(s.table, g.rows, type, field) ?? "" }))
          .sort((a, b) => compare(a.v, b.v) || a.index - b.index)
          .map((entry) => entry.g);
      }
      s.groups = windowed(s, list);
      s.pos = -1;
    }
    next() {
      const s = state.get(this);
      if (!s.groups) return false;
      s.pos += 1;
      return s.pos < s.groups.length;
    }
    hasNext() {
      const s = state.get(this);
      return Boolean(s.groups) && s.pos + 1 < s.groups.length;
    }
    getRowCount() {
      return state.get(this).groups?.length ?? 0;
    }
    getAggregate(type, field) {
      const s = state.get(this);
      const group = s.groups?.[s.pos];
      const wantedType = String(type).toUpperCase();
      const wantedField = field === undefined || field === null ? "" : String(field);
      if (!group || !s.aggregates.some((a) => a.type === wantedType && a.field === wantedField)) return null;
      return aggregate(s.table, group.rows, wantedType, wantedField);
    }
    getValue(field) {
      const s = state.get(this);
      const row = s.groups?.[s.pos]?.rows[0];
      const value = row && s.by.includes(field) ? db.value(s.table, row, field) : "";
      return value === "" ? null : value;
    }
    getDisplayValue(field) {
      const s = state.get(this);
      const row = s.groups?.[s.pos]?.rows[0];
      return row && s.by.includes(field) ? db.displayValue(s.table, row, field) : "";
    }
    getUniqueValue() {
      return null;
    }
  }
  Object.defineProperty(GlideAggregate.prototype, Symbol.toStringTag, { value: "GlideAggregate" });

  function aggregate(table, rows, type, field) {
    const values = field ? rows.map((row) => db.value(table, row, field)).filter((v) => v !== "") : [];
    switch (type) {
      case "COUNT":
        return String(field ? values.length : rows.length);
      case "COUNT(DISTINCT)":
        return String(new Set(values).size);
      case "SUM":
        return String(values.reduce((sum, v) => sum + (Number(v) || 0), 0));
      case "AVG":
        return values.length ? String(values.reduce((sum, v) => sum + (Number(v) || 0), 0) / values.length) : null;
      case "MIN":
      case "MAX": {
        if (!values.length) return null;
        const sorted = [...values].sort(compare);
        return type === "MIN" ? sorted[0] : sorted[sorted.length - 1];
      }
      default:
        return null;
    }
  }

  // --- GlideDateTime, GlideUpdateSet, JSUtil --------------------------------

  const parseTime = (text) => Date.parse(`${String(text).trim().replace(" ", "T")}Z`);

  class GlideDateTime {
    constructor(value) {
      const ms = value === undefined ? db.now : value instanceof GlideDateTime ? state.get(value).ms : parseTime(toValue(value));
      state.set(this, { ms: Number.isFinite(ms) ? ms : db.now });
    }
    getValue() {
      return formatTime(state.get(this).ms);
    }
    getDisplayValue() {
      return this.getValue();
    }
    toString() {
      return this.getValue();
    }
    setValue(value) {
      const ms = parseTime(toValue(value));
      if (Number.isFinite(ms)) state.get(this).ms = ms;
    }
    getNumericValue() {
      return state.get(this).ms;
    }
    addSeconds(seconds) {
      state.get(this).ms += Number(seconds) * 1000;
    }
    addDaysUTC(days) {
      state.get(this).ms += Number(days) * DAY;
    }
    addDaysLocalTime(days) {
      this.addDaysUTC(days);
    }
    compareTo(other) {
      return Math.sign(state.get(this).ms - new GlideDateTime(other).getNumericValue());
    }
    before(other) {
      return this.compareTo(other) < 0;
    }
    after(other) {
      return this.compareTo(other) > 0;
    }
  }
  Object.defineProperty(GlideDateTime.prototype, Symbol.toStringTag, { value: "GlideDateTime" });

  class GlideUpdateSet {
    get() {
      return db.updateSet;
    }
  }

  const isNil = (value) => value === null || value === undefined || toValue(value) === "";
  const JSUtil = { nil: isNil, notNil: (value) => !isNil(value) };

  // --- gs -------------------------------------------------------------------

  const log = (message, ...args) => print(format(toValue(message), args));
  let guids = 0;
  const gs = {
    print: (message) => print(String(message)),
    info: log,
    warn: log,
    error: log,
    log: (message) => print(String(message)),
    debug: () => undefined,
    getProperty(name, fallback) {
      if (db.unreadable.has(String(name))) fail(`Security restricted: the run user cannot read the property '${name}'`);
      return Object.hasOwn(db.properties, name) ? db.properties[name] : fallback === undefined ? null : fallback;
    },
    setProperty(name, value) {
      db.setProperty(String(name), toValue(value));
    },
    getUserName: () => db.user.user_name,
    getUserID: () => db.user.sys_id,
    getUserDisplayName: () => db.user.name ?? db.user.user_name,
    getUser: () => ({ getName: gs.getUserName, getID: gs.getUserID, getDisplayName: gs.getUserDisplayName, hasRole: (role) => gs.hasRole(role) }),
    hasRole(role) {
      if (db.user.user_name === "admin") return true;
      return db.rows("sys_user_has_role").some((r) => r.user === db.user.sys_id && db.findById("sys_user_role", r.role)?.name === role);
    },
    nowDateTime: () => formatTime(db.now),
    nowNoTZ: () => formatTime(db.now),
    now: () => formatTime(db.now).slice(0, 10),
    daysAgo: (days) => formatTime(db.now - Number(days) * DAY),
    nil: isNil,
    tableExists: (table) => db.hasTable(table),
    getMessage: (key, args) => format(toValue(key), Array.isArray(args) ? args : args === undefined ? [] : [args]),
    generateGUID: () => hashId("guid", db.run, ++guids),
    addInfoMessage: (message) => void messages.info.push(toValue(message)),
    addErrorMessage: (message) => void messages.error.push(toValue(message)),
    getInfoMessages: () => [...messages.info],
    getErrorMessages: () => [...messages.error],
    flushMessages() {
      messages.info.length = 0;
      messages.error.length = 0;
    },
    getCurrentApplicationId: () => db.application,
    getCurrentScopeName: () => db.scopeName(),
    setCurrentApplicationId(id) {
      const scope = db.findById("sys_scope", toValue(id)) ?? db.findBy("sys_scope", "scope", toValue(id));
      if (scope) db.application = scope.sys_id;
      return Boolean(scope);
    },
    getPreference: (name, fallback) => (name === "sys_update_set" ? db.updateSet : fallback === undefined ? null : fallback),
    setPreference(name, value) {
      if (name === "sys_update_set") db.setUpdateSet(toValue(value));
    },
    isInteractive: () => false,
    eventQueue(name, record, parm1, parm2) {
      const isRecord = record && typeof record.getTableName === "function" && typeof record.getUniqueValue === "function";
      db.queueEvent({
        name: String(name),
        table: isRecord ? record.getTableName() : "",
        sysId: isRecord ? (record.getUniqueValue() ?? "") : "",
        parm1: toValue(parm1),
        parm2: toValue(parm2),
      });
    },
  };

  // The platform's script include: the table's hierarchy, and drops, which are schema writes.
  function TableUtils(table) {
    if (!(this instanceof TableUtils)) return new TableUtils(table);
    const name = String(table ?? "");
    const list = (names) => {
      const out = new realm.Array(...names);
      for (const [method, fn] of Object.entries({ size: () => names.length, get: (i) => names[i], contains: (item) => names.includes(item) }))
        Object.defineProperty(out, method, { value: fn, enumerable: false });
      return out;
    };
    this.tableExists = () => db.hasTable(name);
    this.getTables = () => {
      const names = [];
      for (let t = db.tables.get(name); t; t = db.tables.get(t.parent)) names.push(t.name);
      return list(names);
    };
    this.getAllExtensions = () => list(db.hasTable(name) ? db.family(name) : []);
    this.drop = () => db.dropTable(name);
    this.dropTableAndSequence = this.drop;
    this.dropColumn = (field) => db.dropColumn(name, String(field));
  }

  // B-340: a domain-separated instance has the domain plugin and a session domain; others have neither.
  const domainApi = {};
  if (db.sessionDomain) {
    gs.getSession = () => ({ getCurrentDomainID: () => db.sessionDomain });
    domainApi.GlidePluginManager = function GlidePluginManager() {
      this.isActive = (id) => String(id) === "com.glide.domain";
    };
  }

  return { gs, GlideRecord, GlideAggregate, GlideQuery, GlideElement, GlideDateTime, GlideUpdateSet, JSUtil, TableUtils, ...domainApi };
}
