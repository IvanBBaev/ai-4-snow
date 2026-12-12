// Knowledge fixtures. writeKnowledge() refuses implausible extractions (B-015), so a
// small hand-written fixture is topped up with sys_user, task and filler tables.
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
