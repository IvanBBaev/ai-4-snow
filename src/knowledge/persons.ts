// The conditions of the knowledge on `confidential` (B-292; OD-31 C6, OD-66 E6-Q10): which columns hold one,
// and the literals in them that identify a person masked, by src/mask/person-fields.ts. discover masks what
// it stores by the dictionary it reads (person-masking.ts). A build whose rows were kept without that mask,
// read where the class is `confidential` now, is masked as it is read (shownCondition).

import { parseEncodedQuery } from "../analyzer/encoded-query.js";
import { ANY_FIELD, maskPersons, PERSON_MARKER, PersonDictionary, type ConditionKind, type PersonFields } from "../mask/index.js";
import type { DatasetSpec } from "./extract.js";

/** A column that holds a condition. `trigger`: the JSON of triggerTarget (extract.ts), its table and its condition. */
interface ConditionColumn {
  column: string;
  kind: ConditionKind | "trigger";
  /** The table the condition is on, from the row's other columns. */
  table?: (cell: (column: string) => string, dictionary: PersonDictionary | undefined) => string;
}

/** Every column of the datasets that holds a condition (test/person-masking.test.js compares it with the specs). */
export const CONDITIONS: Readonly<Record<string, readonly ConditionColumn[]>> = {
  fields: [
    { column: "reference_qual", kind: "query", table: (cell) => cell("reference") },
    { column: "reference_qual_condition", kind: "query", table: (cell) => cell("reference") },
  ],
  overrides: [
    { column: "reference_qual", kind: "query", table: (cell, dictionary) => dictionary?.reference(cell("name") || cell("base_table"), cell("element")) ?? "" },
  ],
  business_rules: [{ column: "filter_condition", kind: "query", table: (cell) => cell("collection") }],
  ui_actions: [{ column: "condition", kind: "script", table: (cell) => cell("table") }],
  flow_triggers: [{ column: "trigger_inputs", kind: "trigger" }],
  db_view_tables: [{ column: "where_clause", kind: "join" }],
};

/** The specs of a discover that masks what identifies a person. */
export const withPersons = (specs: DatasetSpec[]): DatasetSpec[] =>
  specs.map((spec) => (Object.hasOwn(CONDITIONS, spec.file) ? { ...spec, persons: true as const } : spec));

const parse = parseEncodedQuery;

/** The table of a condition by `dictionary`. */
const tableOf = ({ table }: ConditionColumn, cell: (column: string) => string, dictionary: PersonDictionary | undefined): string =>
  table?.(cell, dictionary) ?? "";

function maskCell({ kind }: ConditionColumn, value: string, table: string, fields: PersonFields): string {
  if (value === "") return value;
  if (kind !== "trigger") return maskPersons(kind, value, { table, fields, parse });
  try {
    const { table: on, condition } = JSON.parse(value) as { table: string; condition: string };
    return JSON.stringify({ table: on, condition: maskPersons("query", condition, { table: on, fields, parse }) });
  } catch {
    return PERSON_MARKER;
  }
}

/** What settles a row that an older dictionary masked (person-masking.ts): called for each condition before it is masked, with its table by both. */
export interface Before {
  dictionary: PersonDictionary;
  at(value: string, now: string, old: string): void;
}

/** A masker of the rows of a dataset with `columns`; the row itself when nothing in it changes. Undefined for a dataset without conditions. */
export function rowMasker(
  file: string,
  columns: readonly string[],
  dictionary: PersonDictionary | undefined,
  fields: PersonFields,
  before?: Before,
): ((row: string[]) => string[]) | undefined {
  const found = (Object.hasOwn(CONDITIONS, file) ? (CONDITIONS[file] ?? []) : []).flatMap((spec) => {
    const at = columns.indexOf(spec.column);
    return at < 0 ? [] : [{ spec, at }];
  });
  if (!found.length) return undefined;
  return (row) => {
    const cell = (column: string): string => row[columns.indexOf(column)] ?? "";
    let out = row;
    for (const { spec, at } of found) {
      const value = row[at] ?? "";
      const table = tableOf(spec, cell, dictionary);
      before?.at(value, table, tableOf(spec, cell, before.dictionary));
      const masked = maskCell(spec, value, table, fields);
      if (masked === value) continue;
      if (out === row) out = [...row];
      out[at] = masked;
    }
    return out;
  };
}

/** The datasets that make the dictionary. */
export const TABLES = "tables";
export const FIELDS = "fields";

/** The dictionary that `tables` and `fields` rows make. */
export class DictionaryReader {
  readonly dictionary = new PersonDictionary();
  private readonly names = new Map<string, string>();
  private readonly parents: Array<[string, string]> = [];

  tables(spec: DatasetSpec, rows: Iterable<string[]>): void {
    const [id, name, parent] = ["sys_id", "name", "super_class"].map((field) => spec.fields.indexOf(field)) as [number, number, number];
    for (const row of rows) {
      const table = row[name] ?? "";
      if (!table) continue;
      this.names.set(row[id] ?? "", table);
      this.parents.push([table, row[parent] ?? ""]);
    }
  }

  fields(spec: DatasetSpec, rows: Iterable<string[]>): void {
    const [table, element, type, reference] = ["name", "element", "internal_type", "reference"].map((field) => spec.fields.indexOf(field)) as [
      number,
      number,
      number,
      number,
    ];
    for (const row of rows) this.dictionary.addField(row[table] ?? "", row[element] ?? "", row[type] ?? "", row[reference] ?? "");
  }

  /** Once every table is in: `super_class` names a parent by its sys_id. */
  done(): PersonDictionary {
    for (const [table, parent] of this.parents) this.dictionary.addTable(table, this.names.get(parent) ?? parent);
    return this.dictionary;
  }
}

/** What a discover says once when a table's parents are not all known: a reference to it may be one to a person, and counts as that. Its field's name does not make fields of other tables count. */
export function hierarchyWarnings(dictionary: PersonDictionary): string[] {
  const count = dictionary.incomplete();
  return count
    ? [
        `${count} table(s) that fields refer to are missing in this read, or a table they extend is (or the parents run in a loop): ` +
          "what is compared with a field that refers to one, or with what a path reaches through it, counts as a person's and is masked in the conditions",
      ]
    : [];
}

/** Rows read into memory, with the conditions masked by the dictionary among them (extract()); the warnings of that dictionary. */
export function maskDatasets(specs: DatasetSpec[], datasets: Record<string, string[][]>): string[] {
  const reader = new DictionaryReader();
  for (const spec of specs) {
    if (spec.file === TABLES) reader.tables(spec, datasets[TABLES] ?? []);
    if (spec.file === FIELDS) reader.fields(spec, datasets[FIELDS] ?? []);
  }
  const dictionary = reader.done();
  for (const spec of specs) {
    const mask = rowMasker(spec.file, spec.fields, dictionary, dictionary);
    const rows = datasets[spec.file];
    if (mask && rows) datasets[spec.file] = rows.map(mask);
  }
  return hierarchyWarnings(dictionary);
}

/** The conditions as a build's own .tsv files name their columns (store.ts), by dataset. */
export const SHOWN_CONDITIONS: Readonly<Record<string, Readonly<Record<string, ConditionKind>>>> = {
  fields: { reference_qual: "query" },
  overrides: { reference_qual: "query" },
  business_rules: { filter_condition: "query" },
  ui_actions: { condition: "script" },
  flow_triggers: { condition: "query" },
  db_view_tables: { where_clause: "join" },
};

/**
 * What a condition of a build kept without the mask shows where the class is `confidential` now: every literal masked but
 * the ones that can be nobody's, since no dictionary is read for it. Undefined for a column that holds no condition.
 */
export function shownCondition(file: string, column: string): ((value: string) => string) | undefined {
  const kind = Object.hasOwn(SHOWN_CONDITIONS, file) ? SHOWN_CONDITIONS[file]?.[column] : undefined;
  return kind && ((value) => maskPersons(kind, value, { table: "", fields: ANY_FIELD, parse }));
}
