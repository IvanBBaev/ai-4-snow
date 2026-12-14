/** @type {import("../../../src/story/lease.js").LeaseApi} */
export const fake = { acquire: async (_cwd, story) => ({ story, release: async () => undefined }) };
