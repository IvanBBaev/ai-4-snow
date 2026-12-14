import { output } from "./examples.js";

/** @type {import("../../../src/story/report.js").ReportApi} */
export const fake = { report: async () => ({ ...output, command: "story report" }) };
