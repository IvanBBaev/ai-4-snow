/** @type {import("../../../src/kinds/index.js").KindsApi} */
export const fake = {
  kindOf: (op) =>
    (typeof op === "string" ? op : op.table) === "incident"
      ? { kind: "data", stage: "v1", reversibility: "R1" }
      : { kind: "unknown", stage: "off", reversibility: null },
  kindsOf: (changeSet, factsFor) => changeSet.ops.map((op, index) => ({ kind: fake.kindOf(op, factsFor?.(op, index)).kind, table: op.table })),
  validateKinds: (data) => /** @type {import("../../../src/kinds/index.js").KindsData} */ (data),
};
