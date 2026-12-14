/** @type {import("../../../src/kinds/index.js").KindsApi} */
export const fake = {
  kindOf: (table) => (table === "incident" ? { kind: "data", stage: "v1", reversibility: "R1" } : { kind: "unknown", stage: "off", reversibility: null }),
};
