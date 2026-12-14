import { verifyReport } from "./examples.js";

/** @type {import("../../../src/story/verify.js").VerifyApi} */
export const fake = { verify: async (_ctx, step) => ({ ...verifyReport, step }) };
