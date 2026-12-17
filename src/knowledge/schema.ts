// The knowledge access layer (SAN-15, B-313): what the analyzer and other readers ask of one
// instance's knowledge build — the table hierarchy, a table's fields (own, inherited, on its
// descendants), dot-walks, choices, scopes and staleness — without reading fields.tsv whole.
// tables.tsv is read whole on open (the hierarchy); fields.tsv and choices.tsv are read one
// table at a time through their byte-offset indexes (row-index.ts), written at discover or
// built on first use. When the build has a usable SQLite index (index.db, B-602) the same
// lookups are answered from it instead, and `backend` is "sqlite"; close() releases the file.

import { maskColumn } from "../mask/index.js";
import { assessStaleness, readLive, type Staleness } from "./identity.js";
import { IndexDb } from "./index-db.js";
import { RowIndex, type IndexedRow } from "./row-index.js";
import {
  knowledgeDir,
  maskedByOlder,
  readCurrent,
  readIdentity,
  readMeta,
  readTsv,
  STORED_RULES,
  type KnowledgeMeta,
  type Row,
  type Snapshot,
} from "./store.js";

export interface TableDef {
  name: string;
  label: string;
  /** "" for a root table; a parent the build does not hold is its sys_id (FIX-287 review round 1). */
  parent: string;
  scope: string;
  extendable: boolean;
  /** "view" (database view), "remote" (remote table) or "table"; "table" in builds before B-606. */
  kind: TableKind;
}

export type TableKind = "table" | "view" | "remote";

/** A field as its defining table stores it (dictionary overrides on child tables are not applied). */
export interface FieldDef {
  /** The table that defines the field. */
  table: string;
  field: string;
  label: string;
  type: string;
  /** The referenced table of a reference or glide_list field, else "". */
  reference: string;
  maxLength: number;
  mandatory: boolean;
  readOnly: boolean;
  active: boolean;
  display: boolean;
  scope: string;
  /** The field this one depends on (e.g. the table field of a document_id field); "" if none. */
  dependentOnField: string;
  /** simple / dynamic / advanced when a reference qualifier is set, else "" (also in builds before B-606). */
  qualifierKind: string;
  /**
   * The qualifier (condition or script), whole and masked by discover (OD-17, B-250), and masked
   * again when an older masking version stored it (FIX-060): the only free-text column a reader
   * of the build takes.
   */
  referenceQual: string;
  dynamicRefQual: string;
}

/**
 * A stored value as a reader of the Schema gets it: the value of `column` in `file`, masked again by
 * its column's rule (STORED_RULES) when an older masking version stored the build, as `kb grep`
 * masks every hit; as stored otherwise (FIX-060).
 */
type Again = (file: string, column: string, value: string) => string;

export interface ChoiceDef {
  /** The table the choice list is stored on (the table asked for or one of its ancestors). */
  table: string;
  field: string;
  value: string;
  label: string;
  sequence: string;
}

export interface ScopeDef {
  sysId: string;
  scope: string;
  name: string;
  version: string;
  vendor: string;
  class: string;
  jsLevel: string;
  active: boolean;
}

/** A dot-walk resolved field by field, or where it stopped. */
export type Walk =
  | { ok: true; fields: FieldDef[] }
  | {
      ok: false;
      /** The fields resolved before the failing segment. */
      fields: FieldDef[];
      /** 0-based index of the failing segment. */
      at: number;
      segment: string;
      /** The table the segment was looked up on. */
      table: string;
      reason: "unknown-table" | "unknown-field" | "not-reference";
    };

export interface StalenessOptions {
  now?: number;
}

const flag = (value: string | undefined): boolean => value === "true";

function fieldDef(row: IndexedRow, again: Again): FieldDef {
  return {
    table: row.table ?? "",
    field: row.field ?? "",
    label: again("fields", "label", row.label ?? ""),
    type: row.type ?? "",
    reference: row.reference ?? "",
    maxLength: Number(row.max_length) || 0,
    mandatory: flag(row.mandatory),
    readOnly: flag(row.read_only),
    active: row.active !== "false",
    display: flag(row.display),
    scope: row.scope ?? "",
    dependentOnField: row.dependent_on_field ?? "",
    qualifierKind: row.use_reference_qualifier ?? "",
    referenceQual: again("fields", "reference_qual", row.reference_qual ?? ""),
    dynamicRefQual: row.dynamic_ref_qual ?? "",
  };
}

const tableKind = (value: string | undefined): TableKind => (value === "view" || value === "remote" ? value : "table");

const sequenceOrder = (a: ChoiceDef, b: ChoiceDef): number => (Number(a.sequence) || 0) - (Number(b.sequence) || 0);

/** One knowledge build, opened for lookups. Open it once per command (openSchema) and close it when done. */
export class Schema {
  /** "sqlite" when the lookups read index.db, "tsv" when they read the TSV files through their row indexes. */
  readonly backend: "tsv" | "sqlite";
  readonly instance: string;
  readonly build: Snapshot;
  readonly meta: KnowledgeMeta;
  private readonly home: string | undefined;
  private readonly tableRows: Map<string, TableDef>;
  private readonly childRows = new Map<string, string[]>();
  private readonly indexes = new Map<string, RowIndex | null>();
  private readonly ownCache = new Map<string, FieldDef[]>();
  private readonly choiceCache = new Map<string, ChoiceDef[]>();
  private scopeRows: ScopeDef[] | undefined;
  private scriptIncludeSet: ReadonlySet<string> | null | undefined;
  private db: IndexDb | undefined;
  /** A rebuilt row index is written back to the build (false: kept in memory only). */
  private readonly persist: boolean;
  /**
   * What a reader shows of the build that may hold instance text, as it gets it (FIX-060): a table's,
   * a field's and a choice's label, a choice's value (compared in memory only), a scope's name and
   * vendor, and a field's reference qualifier. The names readers look rows up or match by (tables and
   * fields, which the row indexes and index.db key on, scope namespaces and script includes, which
   * the analyzer matches the script's names with) are read as stored.
   */
  private readonly again: Again;

  constructor(instance: string, build: Snapshot, meta: KnowledgeMeta, home?: string, db?: IndexDb, persist = true) {
    this.instance = instance;
    this.build = build;
    this.meta = meta;
    this.home = home;
    this.db = db;
    this.persist = persist;
    this.backend = db ? "sqlite" : "tsv";
    const context = { host: meta.host };
    this.again = maskedByOlder(meta)
      ? (file, column, value) => (value ? maskColumn(STORED_RULES[file]?.[column] ?? "text", value, context) : value)
      : (_file, _column, value) => value;
    this.tableRows = new Map(
      (db ? db.all("tables") : readTsv(instance, "tables", home, build)).map((row: Row) => [
        row.name ?? "",
        {
          name: row.name ?? "",
          label: this.again("tables", "label", row.label ?? ""),
          parent: row.parent ?? "",
          scope: row.scope ?? "",
          extendable: flag(row.extendable),
          kind: tableKind(row.kind),
        },
      ]),
    );
    for (const table of this.tableRows.values()) {
      if (!table.parent) continue;
      const list = this.childRows.get(table.parent);
      if (list) list.push(table.name);
      else this.childRows.set(table.parent, [table.name]);
    }
  }

  hasTable(name: string): boolean {
    return this.tableRows.has(name);
  }

  table(name: string): TableDef | undefined {
    return this.tableRows.get(name);
  }

  /** Every table name, in tables.tsv order (did-you-mean candidates). */
  tableNames(): string[] {
    return [...this.tableRows.keys()];
  }

  /** The table itself, then its parent, up to the root or a parent the build does not hold; [] for an unknown table. */
  ancestors(name: string): string[] {
    const chain: string[] = [];
    for (
      let current: string | undefined = name;
      current && !chain.includes(current) && this.tableRows.has(current);
      current = this.tableRows.get(current)?.parent || undefined
    ) {
      chain.push(current);
    }
    return chain;
  }

  /** The tables that extend `name`, directly or not, breadth first; `name` itself is not included. */
  descendants(name: string): string[] {
    const seen = new Set<string>([name]);
    const out: string[] = [];
    for (let i = -1; i < out.length; i++) {
      for (const child of this.childRows.get(i < 0 ? name : (out[i] ?? "")) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        out.push(child);
      }
    }
    return out;
  }

  /** The fields `table` defines itself (not the inherited ones). */
  ownFields(table: string): FieldDef[] {
    let fields = this.ownCache.get(table);
    if (!fields) {
      fields = this.rows("fields", table).map((row) => fieldDef(row, this.again));
      this.ownCache.set(table, fields);
    }
    return fields;
  }

  /** The fields of `table` with the inherited ones; a redefinition closer to the table wins. */
  fields(table: string): FieldDef[] {
    const seen = new Set<string>();
    const out: FieldDef[] = [];
    for (const owner of this.ancestors(table)) {
      for (const field of this.ownFields(owner)) {
        if (seen.has(field.field)) continue;
        seen.add(field.field);
        out.push(field);
      }
    }
    return out;
  }

  /** `name` as `table` sees it: defined on the table or inherited from the closest ancestor. */
  field(table: string, name: string): FieldDef | undefined {
    for (const owner of this.ancestors(table)) {
      const found = this.ownFields(owner).find((field) => field.field === name);
      if (found) return found;
    }
    return undefined;
  }

  /** The descendants of `table` that define `name` when `table` does not have it (e.g. caller_id on task → incident). */
  definedBelow(table: string, name: string): string[] {
    if (this.field(table, name)) return [];
    return this.descendants(table).filter((child) => this.ownFields(child).some((field) => field.field === name));
  }

  /** Follows `path` ("caller_id.manager.name") from `table` through reference fields. */
  walk(table: string, path: string): Walk {
    const segments = path.split(".");
    const fields: FieldDef[] = [];
    let current = table;
    for (let at = 0; at < segments.length; at++) {
      const segment = segments[at] ?? "";
      if (!this.hasTable(current)) return { ok: false, fields, at, segment, table: current, reason: "unknown-table" };
      const field = this.field(current, segment);
      if (!field) return { ok: false, fields, at, segment, table: current, reason: "unknown-field" };
      fields.push(field);
      if (at === segments.length - 1) break;
      if (field.type !== "reference" || !field.reference)
        return { ok: false, fields, at: at + 1, segment: segments[at + 1] ?? "", table: current, reason: "not-reference" };
      current = field.reference;
    }
    return { ok: true, fields };
  }

  /**
   * The choices of `field` as `table` sees them: the list stored on the closest table of its
   * chain (ServiceNow stores a redefined list, e.g. incident.state, on the child), by sequence.
   */
  choices(table: string, field: string): ChoiceDef[] {
    for (const owner of this.ancestors(table)) {
      const list = this.choicesOn(owner).filter((choice) => choice.field === field);
      if (list.length) return list.sort(sequenceOrder);
    }
    return [];
  }

  private choicesOn(table: string): ChoiceDef[] {
    let list = this.choiceCache.get(table);
    if (!list) {
      list = this.rows("choices", table).map((row) => ({
        table: row.table ?? "",
        field: row.field ?? "",
        value: this.again("choices", "value", row.value ?? ""),
        label: this.again("choices", "label", row.label ?? ""),
        sequence: row.sequence ?? "",
      }));
      this.choiceCache.set(table, list);
    }
    return list;
  }

  scopes(): ScopeDef[] {
    this.scopeRows ??= readTsv(this.instance, "scopes", this.home, this.build).map((row) => ({
      sysId: row.sys_id ?? "",
      scope: row.scope ?? "",
      name: this.again("scopes", "name", row.name ?? ""),
      version: row.version ?? "",
      vendor: this.again("scopes", "vendor", row.vendor ?? ""),
      class: row.class ?? "",
      jsLevel: row.js_level ?? "",
      active: flag(row.active),
    }));
    return this.scopeRows;
  }

  /**
   * The names a script include is called by: its api_name (`global.ArrayUtil`,
   * `x_acme_app.Helper`) and its name. Undefined when the build has no script includes
   * (a build without script_includes.tsv, or an empty one): the caller cannot tell.
   */
  scriptIncludeNames(): ReadonlySet<string> | undefined {
    if (this.scriptIncludeSet === undefined) {
      const names = readTsv(this.instance, "script_includes", this.home, this.build).flatMap((row) => [row.api_name ?? "", row.name ?? ""].filter(Boolean));
      this.scriptIncludeSet = names.length ? new Set(names) : null;
    }
    return this.scriptIncludeSet ?? undefined;
  }

  /** A scope by its sys_id or its namespace (x_acme_app, global). */
  scope(key: string): ScopeDef | undefined {
    return this.scopes().find((scope) => scope.sysId === key) ?? this.scopes().find((scope) => scope.scope === key);
  }

  /** The build's staleness against the last live marker (live.json) and its age (B-312). */
  staleness({ now = Date.now() }: StalenessOptions = {}): Staleness {
    const root = this.build.id === "legacy" ? this.build.dir : knowledgeDir(this.instance, this.home);
    return assessStaleness({ meta: this.meta, identity: readIdentity(this.instance, this.home, this.build), live: readLive(root), now });
  }

  /** "knowledge built <date>, build <tag>": what a finding based on this build says about it. */
  describe(): string {
    return `knowledge built ${this.meta.discoveredAt.slice(0, 10)}, build ${this.meta.platformBuild}`;
  }

  /** Releases index.db (an open file cannot be removed on Windows); later lookups read the TSV files. */
  close(): void {
    this.db?.close();
    this.db = undefined;
  }

  /** The rows of `dataset` whose table is `table`, in file order. */
  private rows(dataset: "fields" | "choices", table: string): IndexedRow[] {
    return this.db ? this.db.rowsWhere(dataset, "table", [table]) : (this.index(dataset)?.rows(table) ?? []);
  }

  private index(dataset: string): RowIndex | undefined {
    if (!this.indexes.has(dataset)) {
      // A legacy flat layout is read where it is; its folder is not a build to add files to.
      this.indexes.set(dataset, RowIndex.open(this.build.dir, dataset, this.persist && this.build.id !== "legacy") ?? null);
    }
    return this.indexes.get(dataset) ?? undefined;
  }
}

/**
 * The current build of `instance`, read with its meta as one snapshot (readCurrent), or `build`,
 * resolved earlier in the same command; undefined without usable knowledge. `persist: false` for
 * a command that writes nothing: a missing row index is rebuilt in memory only.
 */
export function openSchema(instance: string, home?: string, build?: Snapshot, { persist = true }: { persist?: boolean } = {}): Schema | undefined {
  const known = build ? { build, meta: readMeta(instance, home, build) } : readCurrent(instance, home);
  return known?.meta ? new Schema(instance, known.build, known.meta, home, IndexDb.open(known.build.dir), persist) : undefined;
}
