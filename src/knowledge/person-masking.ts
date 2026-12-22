// The conditions a discover on `confidential` stores, masked page by page (B-292), after their secrets:
//
// - The dictionary is the `tables` and `fields` rows of the new build: what this discover read and, for an
//   incremental refresh, the rows of the base build that did not change.
// - `fields` holds conditions itself (the reference qualifiers), and they arrive before the dictionary is complete.
//   They are staged masked as if every field were a person's, and settled once the last page of
//   `fields` is in. Until then, once a page had one that changed, the dataset is held: a resume reads it again from its first page.
// - After an incremental merge the rows of the base build are masked again by the new dictionary. Where a
//   field of theirs was a person's and is none any more, what stood there is gone, and the refresh reads everything.

import { EVERY_FIELD, PERSON_MARKER, strongest, type Compared, type PersonDictionary, type PersonFields } from "../mask/index.js";
import type { DatasetSpec, DatasetState, PageTarget } from "./extract.js";
import { rawRows, type IncrementalPlan } from "./incremental.js";
import { CONDITIONS, DictionaryReader, FIELDS, hierarchyWarnings, rowMasker, TABLES } from "./persons.js";
import { readLines, unescapeTsv, type Staging } from "./staging.js";

/** A condition, or a script in one, of which only the marker is left. */
const MASKED_WHOLE = /(?:^|javascript:)\s*\[REDACTED:person\]\s*(?:$|[\^@])/i;

/** The rows of a raw file of a build, those with a sys_id in `without` left out. */
function* rawRowsOf(file: string, id: number, without: ReadonlySet<string>): Generator<string[]> {
  for (const line of readLines(file)) {
    if (!line) continue;
    const row = line.split("\t").map(unescapeTsv);
    if (!without.has(row[id] ?? "")) yield row;
  }
}

/** Masks the conditions of one discover, page by page. `specs` are the ones it reads (withPersons), `plan` its incremental refresh. */
export class PersonMasking {
  private known: PersonDictionary | undefined;
  /** Held rows as they arrived (their secrets masked), by their place in `fields`: in memory only. */
  private held = new Map<number, string[]>();

  constructor(
    private readonly staging: Staging,
    private readonly specs: DatasetSpec[],
    private readonly plan?: IncrementalPlan,
  ) {}

  private spec(file: string): DatasetSpec | undefined {
    return this.specs.find((spec) => spec.file === file);
  }

  /** The rows of `file` in the new build: of a dataset read from a point in time, the base build's that did not change, then the changed ones. */
  private *rows(spec: DatasetSpec): Generator<string[]> {
    const staged = (): Iterable<string[]> => this.staging.rows(spec.file) ?? [];
    if (spec.since !== undefined && this.plan) {
      const id = spec.fields.indexOf("sys_id");
      const changed = new Set<string>();
      for (const row of staged()) changed.add(row[id] ?? "");
      yield* rawRowsOf(rawRows(this.plan.base, spec.file), id, changed);
    }
    yield* staged();
  }

  /** The dictionary of the new build, read when it is first needed: `tables` and `fields` are staged by then. */
  private dictionary(): PersonDictionary {
    if (this.known) return this.known;
    const reader = new DictionaryReader();
    const [tables, fields] = [this.spec(TABLES), this.spec(FIELDS)];
    if (tables) reader.tables(tables, this.rows(tables));
    if (fields) reader.fields(fields, this.rows(fields));
    return (this.known = reader.done());
  }

  private masker(spec: DatasetSpec): ((row: string[]) => string[]) | undefined {
    const dictionary = Object.hasOwn(CONDITIONS, spec.file) ? this.dictionary() : undefined;
    return dictionary && rowMasker(spec.file, spec.fields, dictionary, dictionary);
  }

  /** `target` with each page's conditions masked before it is stored. */
  target(target: PageTarget): PageTarget {
    return {
      state: (file) => target.state(file),
      skip: (file, reason, missing) => target.skip(file, reason, missing),
      page: (file, rows, state) => {
        const spec = this.spec(file);
        if (!spec || !Object.hasOwn(CONDITIONS, file)) target.page(file, rows, state);
        else if (file === FIELDS) this.holdFields(target, spec, rows, state);
        else {
          const mask = this.masker(spec);
          target.page(file, mask ? rows.map(mask) : rows, state);
        }
      },
    };
  }

  private holdFields(target: PageTarget, spec: DatasetSpec, rows: string[][], state: DatasetState): void {
    const strict = rowMasker(FIELDS, spec.fields, undefined, EVERY_FIELD);
    const first = state.rows - rows.length;
    const stored = rows.map((row, n) => {
      const masked = strict?.(row) ?? row;
      if (masked !== row) this.held.set(first + n, row);
      return masked;
    });
    // Without a condition that the dictionary may settle, the stored rows are the final ones and a resume goes on after them.
    target.page(FIELDS, stored, this.held.size ? { ...state, held: true } : state);
    if (!state.done || !this.held.size) return;
    const mask = this.masker(spec);
    let at = 0;
    this.staging.rewrite(FIELDS, (row) => {
      const arrived = this.held.get(at++) ?? row;
      return mask?.(arrived) ?? arrived;
    });
    this.held = new Map();
  }

  /**
   * After an incremental merge: masks the merged rows again by the new dictionary. Returns why everything must be read
   * when a field that was a person's by the base build's dictionary is none now: its literal was not kept.
   */
  settleMerged(): { reason: string } | undefined {
    const { plan } = this;
    if (!plan) return undefined;
    const merged = this.specs.filter(
      (spec) => spec.since !== undefined && Object.hasOwn(CONDITIONS, spec.file) && this.staging.rawFile(spec.file) !== undefined,
    );
    const dictionary = [TABLES, FIELDS].some((file) => (this.staging.state(file)?.rows ?? 0) > 0);
    if (!merged.length || !dictionary) return undefined;
    const before = new DictionaryReader();
    const none = new Set<string>();
    const [tables, fields] = [this.spec(TABLES), this.spec(FIELDS)];
    if (tables) before.tables(tables, rawRowsOf(rawRows(plan.base, TABLES), 0, none));
    if (fields) before.fields(fields, rawRowsOf(rawRows(plan.base, FIELDS), 0, none));
    const [old, now] = [before.done(), this.dictionary()];
    /** In the condition at hand, a field or a table that was a person's is none now. */
    let lost = false;
    let gone = false;
    /** Where the condition at hand stands: its table by the new dictionary and by the base build's. */
    let here = { now: "", old: "" };
    /** The tables of the conditions that were masked whole: nothing in one says which field it was for. */
    const whole = new Set<string>();
    const settle = (compared: Compared, before: () => Compared): Compared => {
      if (!compared && before()) lost = true;
      return compared;
    };
    const both: PersonFields = {
      compares: (table, path) =>
        settle(now.compares(table, path), () => strongest(old.compares(table, path), table === here.now && table !== here.old && old.compares(here.old, path))),
      column: (name) => settle(now.column(name), () => old.column(name)),
      named: (name) => now.named(name),
      users: (table) => settle(now.users(table), () => old.users(table)),
    };
    const at = (value: string, table: string, oldTable: string): void => {
      here = { now: table, old: oldTable };
      if (!MASKED_WHOLE.test(value)) return;
      whole.add(table);
      if (table !== oldTable) gone = true;
    };
    for (const spec of merged) {
      const mask = rowMasker(spec.file, spec.fields, now, both, { dictionary: old, at });
      if (!mask) continue;
      this.staging.rewrite(spec.file, (row) => {
        lost = false;
        const masked = mask(row);
        if (lost && row.some((value) => value.includes(PERSON_MARKER))) gone = true;
        return masked;
      });
    }
    if (whole.size && old.narrowedBy(now, whole)) gone = true;
    return gone
      ? { reason: "a field that identified a person does not any more, and the current build keeps no literal that was compared with it" }
      : undefined;
  }

  /** What the new build's dictionary cannot say, for the user. */
  warnings(): string[] {
    return hierarchyWarnings(this.dictionary());
  }

  /**
   * Masks the staged datasets by this build's dictionary, merged ones too: every one when the class went up after the
   * rows were read or the dictionary was read again, or those of `only` (rows carried from the base build).
   */
  maskStaged(only?: ReadonlySet<string>): void {
    for (const spec of this.specs) {
      if (only && !only.has(spec.file)) continue;
      const mask = this.staging.rawFile(spec.file) === undefined ? undefined : this.masker(spec);
      if (mask) this.staging.rewrite(spec.file, mask);
    }
  }
}
