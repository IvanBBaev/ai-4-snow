// `kb find`: "which table holds work orders" in one call (reviews/08 §10.2, KNW-11).
// Tokenised AND, word order free, light stemming; exact label first; boosts for custom,
// task/CMDB and stateful tables, penalties for m2m, system, view and import tables.

import { ancestry, byCodePoint, type Knowledge } from "./view.js";
import type { Row } from "./store.js";

export type FindKind = "table" | "field" | "any";

export interface FindOptions {
  limit?: number;
  kind?: FindKind;
}

/** "orders" → "order", "categories" → "category"; short words and "ss" endings stay. */
export function stem(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("us")) return word.slice(0, -1);
  return word;
}

export function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map(stem);
}

const sameSet = (a: string[], b: string[]): boolean => {
  const left = [...new Set(a)].sort();
  const right = [...new Set(b)].sort();
  return left.length === right.length && left.every((value, i) => value === right[i]);
};
const containsAll = (have: string[], want: string[]): boolean => want.every((token) => have.includes(token));

interface Scored {
  name: string;
  row: Row;
  score: number;
}

/** Whether `table` itself defines a field named `field`: index.db's tablesWithField, or the table's own fields on the TSV path. */
export const definesField = (kb: Knowledge, table: string, field: string): boolean =>
  kb.index ? kb.index.tablesWithField(field).has(table) : (kb.fieldsByTable.get(table) ?? []).some((f) => f.field === field);

/** The tables and fields to score: all of them, or index.db's candidates holding every word. */
function candidates(kb: Knowledge, want: string[], kind: FindKind): { tables: Iterable<Row>; fields: Iterable<Row> } {
  if (kb.index) {
    const tables =
      kind === "field"
        ? []
        : kb.index
            .findTables(want)
            .map((name) => kb.tables.get(name))
            .filter((row): row is Row => row !== undefined);
    return { tables, fields: kind === "table" ? [] : kb.index.findFields(want) };
  }
  const all = function* (): Generator<Row> {
    for (const rows of kb.fieldsByTable.values()) yield* rows;
  };
  return { tables: kb.tables.values(), fields: all() };
}

function boost(kb: Knowledge, row: Row): number {
  const name = row.name ?? "";
  let score = 0;
  if (/^(x_|u_)/.test(name) || (row.scope && row.scope !== "global")) score += 20;
  const chain = ancestry(kb, name);
  if (chain.includes("task") || chain.includes("cmdb_ci")) score += 15;
  if (chain.some((t) => definesField(kb, t, "state"))) score += 10;
  if (/m2m/.test(name) || /^(sys_|v_|ts_|imp_)/.test(name) || /_import$/.test(name)) score -= 40;
  return score;
}

/**
 * find's predicate for a table (`query`: the query's tokens, `raw`: the query trimmed and in lower case): its score
 * before the boosts, undefined when the table does not match. Every SQLite prefilter must keep what it accepts (B-630).
 */
export function matchTable(row: Row, query: string[], raw: string): number | undefined {
  // Every test is on token sets, so the order of the words never changes the rank.
  const name = row.name ?? "";
  const label = row.label ?? "";
  const labelTokens = tokens(label);
  const nameTokens = tokens(name.replace(/_/g, " "));
  let base: number | undefined;
  if (sameSet(labelTokens, query)) base = 600;
  else if (name.toLowerCase() === raw || sameSet(nameTokens, query)) base = 500;
  else if (sameSet(labelTokens.slice(0, query.length), query)) base = 400;
  else if (containsAll(labelTokens, query)) base = 300;
  else if (containsAll(nameTokens, query)) base = 200;
  else if (containsAll([...labelTokens, ...nameTokens], query)) base = 150;
  return base;
}

/** find's predicate for a field: its score before the boost of a custom table, undefined when the field does not match (B-630, as matchTable). */
export function matchField(row: Row, want: string[]): number | undefined {
  const labelTokens = tokens(row.label ?? "");
  const fieldTokens = tokens((row.field ?? "").replace(/_/g, " "));
  return sameSet(labelTokens, want) ? 100 : containsAll(labelTokens, want) ? 80 : containsAll(fieldTokens, want) ? 60 : undefined;
}

function scoreTable(kb: Knowledge, row: Row, query: string[], raw: string): number | undefined {
  const base = matchTable(row, query, raw);
  return base === undefined ? undefined : base + boost(kb, row);
}

function choiceCount(kb: Knowledge, table: string): number {
  for (const owner of ancestry(kb, table)) {
    const values = kb.choices.get(`${owner}.state`);
    if (values?.length) return values.length;
  }
  return 0;
}

/** The ranked Markdown answer (without the instance tag line, which the CLI adds). */
export function find(kb: Knowledge, query: string, options: FindOptions = {}, instance = "<name>"): string {
  const limit = options.limit ?? 10;
  const kind = options.kind ?? "any";
  const want = tokens(query);
  const raw = query.trim().toLowerCase();
  if (want.length === 0) return `# find "${query}" — no words to search for\n`;

  const scan = candidates(kb, want, kind);
  const tables: Scored[] = [];
  if (kind !== "field") {
    for (const row of scan.tables) {
      const score = scoreTable(kb, row, want, raw);
      if (score !== undefined) tables.push({ name: row.name ?? "", row, score });
    }
    tables.sort((a, b) => b.score - a.score || byCodePoint(a.name, b.name));
  }
  const fields: Array<{ row: Row; score: number }> = [];
  if (kind !== "table") {
    for (const row of scan.fields) {
      const score = matchField(row, want);
      if (score !== undefined) fields.push({ row, score: score + (/^(x_|u_)/.test(row.table ?? "") ? 10 : 0) });
    }
    fields.sort((a, b) => b.score - a.score || byCodePoint(`${a.row.table}.${a.row.field}`, `${b.row.table}.${b.row.field}`));
  }

  const shown = tables.slice(0, limit);
  const lines = [
    `# find "${query}" — ${shown.length} of ${tables.length} table(s)${tables.length > shown.length ? " (refine with more words or --kind)" : ""}`,
  ];
  shown.forEach(({ name, row }, i) => {
    const parent = row.parent ? ` · extends ${row.parent}` : "";
    const scope = row.scope && row.scope !== "global" ? ` · ${row.scope}` : "";
    const states = choiceCount(kb, name);
    const own = kb.fieldsByTable.get(name)?.length ?? 0;
    lines.push(`${i + 1}. ${name} — ${row.label}${parent}${scope}${states ? ` · state[${states}]` : ""} · own ${own} fields`);
  });
  // Tables that share a label are easy to confuse: say so.
  const byLabel = new Map<string, number[]>();
  shown.forEach(({ row }, i) => {
    const key = (row.label ?? "").toLowerCase();
    byLabel.set(key, [...(byLabel.get(key) ?? []), i + 1]);
  });
  for (const [, positions] of byLabel) {
    if (positions.length > 1) {
      const label = shown[(positions[0] ?? 1) - 1]?.row.label ?? "";
      lines.push(`⚠ label "${label}" is shared by ${positions.length} tables (${positions.join(", ")})`);
    }
  }
  if (fields.length) {
    const fieldLimit = kind === "field" ? limit : Math.min(limit, 8);
    const listed = fields.slice(0, fieldLimit).map(({ row }) => `${row.table}.${row.field}${row.reference ? ` (→${row.reference})` : ""}`);
    lines.push(`fields (${fields.length}): ${listed.join(" · ")}${fields.length > fieldLimit ? " · …" : ""}`);
  }
  if (!shown.length && !fields.length) lines.push("nothing found; try fewer or other words");
  const top = shown[0]?.name;
  if (top) lines.push(`next: ai-4-snow kb table ${top} -i ${instance}`);
  else if (fields[0]) lines.push(`next: ai-4-snow kb field ${fields[0].row.table}.${fields[0].row.field} -i ${instance}`);
  return `${lines.join("\n")}\n`;
}
