// What a command may write (B-442, R-09): the vocabulary of `writeClass` in the command registry, the kb
// subcommands and the story verbs. A leaf: it imports nothing, so src/story may use it.

export type WriteClass =
  /** Writes nothing. */
  | "none"
  /** Writes only under the working folder's `.ai4snow/`. */
  | "ai4snow"
  /** Writes only the CLI's own derived caches in its data folder: a build's pages/ (capped) and row indexes. */
  | "cache"
  /** Writes only a story's stop state, which can only stop. */
  | "stop-event"
  /** Writes anything else: no recipe may approve the command. */
  | "other";

/** The classes of the commands a recipe may let an agent run without a prompt (R-09). */
export const APPROVABLE_WRITES: readonly WriteClass[] = ["none", "ai4snow", "cache", "stop-event"];
