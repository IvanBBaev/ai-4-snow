import { scratchRecord } from "./examples.js";

/** @type {import("../../../src/scratch.js").ScratchApi} */
export const fake = { scratch: async (_cwd, story) => ({ ...scratchRecord, story }) };
