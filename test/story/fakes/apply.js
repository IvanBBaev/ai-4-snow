/** @type {import("../../../src/story/engine/apply.js").ApplyEngineApi} */
export const fake = { run: async (_ctx, step) => ({ step, result: "applied", operations: 3, applied: 3 }) };
