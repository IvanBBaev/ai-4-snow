import { historyResolve } from "./examples.js";

/** @type {import("../../../src/history-resolve.js").HistoryResolveApi} */
export const fake = { resolve: async (_ctx, step) => ({ ...historyResolve, step }) };
