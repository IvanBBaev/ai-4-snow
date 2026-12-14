import { createHash } from "node:crypto";

/** @type {import("../../../src/input-hash.js").InputHashApi} */
export const fake = { inputHash: (inputs) => createHash("sha256").update(JSON.stringify(inputs)).digest("hex") };
