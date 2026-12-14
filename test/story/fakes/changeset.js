import { changeset } from "./examples.js";

/** @type {import("../../../src/story/changeset.js").ChangeSetApi} */
export const fake = {
  parse: (text) => {
    const parsed = JSON.parse(text);
    if (parsed.ops?.some((/** @type {{ op: string }} */ op) => op.op === "ensure")) throw new Error("ensure is not an operation");
    return parsed.changeset === 1 ? parsed : changeset;
  },
  insertId: (_storyUid, _table, ref) => ref.padEnd(32, "0").slice(0, 32),
};
