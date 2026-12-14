import { previewResult } from "./examples.js";

/** @type {import("../../../src/story/preview.js").PreviewApi} */
export const fake = { preview: async () => previewResult };
