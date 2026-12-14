/** @type {import("../../../src/story/guard.js").GuardApi} */
export const fake = {
  admit: (frame, target) => (frame.kinds.includes(target.kind) && frame.tables.includes(target.table) ? null : { kind: "precondition", reason: "scope" }),
};
