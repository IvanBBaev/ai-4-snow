// Knowledge fixtures. writeKnowledge() refuses implausible extractions (B-015), so a
// small hand-written fixture is topped up with sys_user, task and filler tables.
import { readFileSync } from "node:fs";
import { MIN_TABLES } from "../../build/knowledge/store.js";

const table = (name, label) => [`id_${name}`, name, label, "", "global", "0"];
const field = (name) => [name, "u_value", "Value", "string", "", "40", "0", "0", "1", "0", "global"];

/** A copy of `extracted` that passes the invariants: ≥ MIN_TABLES tables, sys_user and task, fields ≥ tables. */
export function plausible(extracted) {
  const tables = [...(extracted.datasets.tables ?? [])];
  const fields = [...(extracted.datasets.fields ?? [])];
  const add = (name, label) => {
    tables.push(table(name, label));
    fields.push(field(name));
  };
  for (const name of ["sys_user", "task"]) if (!tables.some((row) => row[1] === name)) add(name, name);
  for (let i = 1; tables.length < MIN_TABLES; i++) add(`u_filler_${i}`, `Filler ${i}`);
  return { ...extracted, datasets: { ...extracted.datasets, tables, fields } };
}

/** sys_id of a fake instance's row i: zero-padded hex, so code-point order is row order. */
export const fakeSysId = (i) => i.toString(16).padStart(32, "0");

/** The table and the keyset cursor (sys_id after which to start, "" for the first page) of a page script. */
export function pageRequest(script) {
  return {
    table: /var T = "([^"]+)"/.exec(script)[1],
    after: JSON.parse(/ A = ("(?:[^"\\]|\\.)*")/.exec(script)[1]),
    size: Number(/ N = (\d+);/.exec(script)[1]),
  };
}

/**
 * A fake instance's answer to a keyset page script over `rows` (row i has sys_id fakeSysId(i)).
 * Rows shorter than the script's field list get empty trailing values, as fields a fixture
 * predates read on an instance without them.
 */
export function keysetPage(rows, script) {
  const { after, size } = pageRequest(script);
  const arity = JSON.parse(/^var F = (\[.*\]);$/m.exec(script)?.[1] ?? "[]").length;
  const start = after ? parseInt(after, 16) + 1 : 0;
  const page = rows.slice(start, start + size).map((row) => (row.length < arity ? [...row, ...Array(arity - row.length).fill("")] : row));
  const ids = page.length ? { first: fakeSysId(start), last: fakeSysId(start + page.length - 1) } : { first: "", last: "" };
  return { rows: page, ...ids, ...(after ? {} : { count: rows.length }) };
}

/** A committed knowledge fixture, test/fixtures/kb-<name>/extracted.json, made plausible. */
export function knowledgeFixture(name) {
  const file = new URL(`../fixtures/kb-${name}/extracted.json`, import.meta.url);
  return plausible(JSON.parse(readFileSync(file, "utf8")));
}
