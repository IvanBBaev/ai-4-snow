import { frame } from "./examples.js";

/** @type {import("../../../src/story/engine/frame-open.js").FrameOpenApi} */
export const fake = { open: async () => ({ ...frame, signature: undefined }) };
