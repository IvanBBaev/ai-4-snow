import { journalEvent } from "./examples.js";

/** @type {import("../../../src/story/journal.js").JournalApi} */
export const fake = {
  append: async () => /** @type {any} */ (journalEvent),
  read: async () => [/** @type {any} */ (journalEvent)],
  head: async () => ({ seq: journalEvent.seq, h: journalEvent.h }),
};
