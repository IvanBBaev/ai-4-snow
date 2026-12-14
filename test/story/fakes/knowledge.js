/** @type {import("../../../src/story/knowledge.js").StoryKnowledgeApi} */
export const fake = { fresh: async (_ctx, tables) => tables.map((table) => ({ table, fresh: true })) };
