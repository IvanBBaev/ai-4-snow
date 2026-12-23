// The writes that reach the records a record's references name (B-946 review round 1). Pure: no I/O.
//
// `updateWithReferences()` and `insertWithReferences()` write the referenced records too, so a field
// set through a dot-walk before one (`gr.x.f = v`) is a write of the table the reference points at.
// The never rule notes here every field the script sets, with the record's table and the references
// it goes through, and every place that names one of the two methods. At the end of the walk each
// such field of a record that may be the written one is judged: by its table, where the run's
// knowledge resolves each reference; and by its name alone, against the fields the list's rows name
// (fail closed), unless that knowledge is current and holds both the table and the field, as is one whose name the analyzer cannot read. A field on the record itself, and a
// field no row names through a reference the run cannot resolve, count for nothing here.
//
// The fields are the script's, not one record's: a record of another table is told apart by its
// table, one of the same table is not.

import { neverFieldNameHits, normalizeNeverName, type NeverHit, type NeverPlace, type NeverTableMatcher } from "../../never/index.js";
import type { Position } from "../types.js";
import { isUntyped, type AbstractValue } from "../values.js";

/** The methods that write the referenced records, and what they do to one. */
export const REFERENCE_METHODS: ReadonlySet<string> = new Set(["insertWithReferences", "updateWithReferences"]);
export const REFERENCE_OPS = ["insert", "update"] as const;

export interface ReferenceSite {
  readonly position: Position;
  readonly what: string;
  /** The tables of the records it may run on; null for one the analyzer cannot type. */
  readonly tables: ReadonlyArray<string | null>;
  /** A method the analyzer cannot name, which may be one of the two: only a field it reads counts there. */
  readonly guessed?: true;
}

interface SetField {
  /** The record's table; null for one the analyzer cannot type. */
  readonly table: string | null;
  /** The references from the record to the field's own; undefined for a value whose path is not known. */
  readonly path: readonly string[] | undefined;
  /** The field; undefined for a name the analyzer cannot read. */
  readonly name: string | undefined;
}

/** What a site writes through references. */
export interface ReferencedWrite {
  readonly site: ReferenceSite;
  /** The tables the knowledge resolves, with the fields set there (undefined: one it cannot name). */
  readonly tables: ReadonlyMap<string, ReadonlySet<string | undefined>>;
  /** Where the knowledge does not settle it: the row's hit, and the listed fields the script sets (none: a field it cannot name). */
  readonly open: ReadonlyArray<{ readonly hit: NeverHit<NeverTableMatcher>; readonly fields: readonly string[] }>;
}

export class ReferenceWrites {
  private readonly place: NeverPlace;
  private readonly sites: ReferenceSite[] = [];
  private readonly fields = new Map<string, SetField>();

  constructor(place: NeverPlace) {
    this.place = place;
  }

  site(site: ReferenceSite): void {
    this.sites.push(site);
  }

  /** True once a place names one of the two methods, or may. */
  get any(): boolean {
    return this.sites.length > 0;
  }

  /** True once the script sets a field through a reference, or one that may be. */
  get sets(): boolean {
    return this.fields.size > 0;
  }

  /** `name` set on a value: a record (`gr.f`, `setValue('r.f', v)`), a reference's element (`gr.r.f`), or one the analyzer cannot type. */
  set(values: readonly AbstractValue[], name: string | undefined): void {
    const parts = name?.split(".").map(normalizeNeverName);
    for (const v of values) {
      if (v.kind === "GR") this.add(v.table, parts && parts.slice(0, -1), parts?.at(-1));
      else if (v.kind === "Element") this.add(v.table, [...segments(v), ...(parts ?? []).slice(0, -1)], parts?.at(-1));
      if (isUntyped(v)) this.add(null, undefined, parts?.at(-1));
    }
  }

  /** An element's own setter (`gr.r.f.setValue(v)`), or the element handed to code that may run one. */
  element(values: readonly AbstractValue[]): void {
    for (const v of values) {
      if (v.kind !== "Element") continue;
      const path = segments(v);
      this.add(v.table, path.slice(0, -1), path.at(-1));
    }
  }

  private add(table: string | null, path: readonly string[] | undefined, name: string | undefined): void {
    // A field of the record itself: no reference is written.
    if (path !== undefined && path.length === 0 && name !== undefined) return;
    const own = table === null ? null : normalizeNeverName(table);
    const key = JSON.stringify([own, path ?? null, name ?? null]);
    if (!this.fields.has(key)) this.fields.set(key, { table: own, path, name });
  }

  /** The table at the end of a field's references, by the run's knowledge; undefined where it does not resolve one. */
  private target({ table, path }: SetField): string | undefined {
    if (table === null || path === undefined || path.length === 0) return undefined;
    let at: string | undefined = table;
    for (const segment of path) {
      at = segment.startsWith("ref_") ? segment.slice("ref_".length) : this.place.references?.(at, segment);
      if (at === undefined) return undefined;
    }
    return at;
  }

  /** Whether the knowledge alone judges a field: it is current, and holds the referenced table and the field (a field with no name read: the table). */
  private settled({ name }: SetField, target: string | undefined): boolean {
    return target !== undefined && this.place.holds?.(target, name) === true;
  }

  judge(): ReferencedWrite[] {
    if (this.sites.length === 0 || this.fields.size === 0) return [];
    const judged = [...this.fields.values()].map((field) => {
      const target = this.target(field);
      return { field, target, hits: this.settled(field, target) ? [] : neverFieldNameHits(field.name, REFERENCE_OPS, this.place) };
    });
    // The sites of the same tables write the same, however many the script has.
    const known = new Map<string, Omit<ReferencedWrite, "site">>();
    return this.sites.flatMap((site) => {
      const on = [...new Set(site.tables.map((table) => (table === null ? null : normalizeNeverName(table))))].sort();
      const key = JSON.stringify([on, site.guessed === true]);
      let written = known.get(key);
      if (!written) {
        const tables = new Map<string, Set<string | undefined>>();
        const open = new Map<string, { hit: NeverHit<NeverTableMatcher>; fields: Set<string> }>();
        for (const { field, target, hits } of judged) {
          if (field.table !== null && !on.includes(null) && !on.includes(field.table)) continue;
          if (site.guessed && field.name === undefined) continue;
          if (target !== undefined) {
            const fields = tables.get(target) ?? new Set();
            fields.add(field.name);
            tables.set(target, fields);
          }
          for (const hit of hits) {
            const row = open.get(hit.row.rule) ?? { hit, fields: new Set<string>() };
            if (field.name !== undefined) row.fields.add(field.name);
            open.set(hit.row.rule, row);
          }
        }
        written = { tables, open: [...open.values()].map(({ hit, fields }) => ({ hit, fields: [...fields] })) };
        known.set(key, written);
      }
      return written.tables.size > 0 || written.open.length > 0 ? [{ site, ...written }] : [];
    });
  }
}

/** An element's path, a dotted name in it (`getElement('r.f')`) split. */
const segments = (v: Extract<AbstractValue, { kind: "Element" }>): string[] => v.path.flatMap((part) => part.split(".")).map(normalizeNeverName);
