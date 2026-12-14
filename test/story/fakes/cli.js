import { output } from "./examples.js";

/** @type {import("../../../src/story/cli/index.js").StoryCliApi} */
export const fake = { runStory: async () => output };
