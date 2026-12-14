import { card } from "./examples.js";

/** @type {import("../../../src/story/card.js").CardApi} */
export const fake = {
  build: (story, step, frameId) => ({ ...card, story, step, frameId }),
  cardHash: () => "a".repeat(64),
};
