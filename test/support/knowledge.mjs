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

/** The script's own text from a posted page: the wrapper carries it as a string in the run's literal (B-279). */
export function bodyOf(posted) {
  const literal = /,"body":("(?:[^"\\]|\\.)*")\}/.exec(posted);
  return literal ? JSON.parse(literal[1]) : posted;
}

/** The table and the keyset cursor (sys_id after which to start, "" for the first page) of a page script. */
export function pageRequest(posted) {
  const script = bodyOf(posted);
  return {
    table: /var T = "([^"]+)"/.exec(script)[1],
    after: JSON.parse(/ A = ("(?:[^"\\]|\\.)*")/.exec(script)[1]),
    size: Number(/ N = (\d+);/.exec(script)[1]),
  };
}

/**
 * A fake instance's answer to a keyset page script over `rows` (row i has sys_id fakeSysId(i)).
 * Rows shorter than the script's field list get empty trailing values, as fields a fixture
 * predates read on an instance without them; an empty sys_id column gets the row's sys_id.
 * With `updated` (B-802), the first page reports it as the latest sys_updated_on, and every
 * sys_id column holds the row's sys_id, as on an instance (merges go by that column).
 */
export function keysetPage(rows, posted, { updated } = {}) {
  const script = bodyOf(posted);
  const { after, size } = pageRequest(script);
  const fields = JSON.parse(/^var F = (\[.*\]);$/m.exec(script)?.[1] ?? "[]");
  const arity = fields.length;
  const id = fields.indexOf("sys_id");
  const start = after ? parseInt(after, 16) + 1 : 0;
  const page = rows.slice(start, start + size).map((row, i) => {
    const full = row.length < arity ? [...row, ...Array(arity - row.length).fill("")] : row;
    return id >= 0 && (!full[id] || updated) ? full.with(id, fakeSysId(start + i)) : full;
  });
  const ids = page.length ? { first: fakeSysId(start), last: fakeSysId(start + page.length - 1) } : { first: "", last: "" };
  return { rows: page, ...ids, ...(after ? {} : { count: rows.length, ...(updated ? { updated } : {}) }) };
}

/** A committed knowledge fixture, test/fixtures/kb-<name>/extracted.json, made plausible. */
export function knowledgeFixture(name) {
  const file = new URL(`../fixtures/kb-${name}/extracted.json`, import.meta.url);
  return plausible(JSON.parse(readFileSync(file, "utf8")));
}
