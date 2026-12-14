/** @type {import("../../../src/story/guard.js").GuardApi} */
export const fake = {
  admit: (frame, target) => (frame.kinds[target.kind]?.includes(target.table) ? null : { kind: "precondition", reason: "scope" }),
};
