// The story's append-only, hash-chained journal (B-902 stub; B-907 fills it). Values-free.
import { notBuilt } from "./types.js";
import type { JournalBody, JournalEvent, JournalHead, StoryId, StoryPlace } from "./types.js";

/** `place` is the story's instance below the data folder (`storyPlace`): the journal is `journal.jsonl` in its `storyFolder`. */
export interface JournalApi {
  /** Appends one event under the story's lock; returns the line as written. */
  append(place: StoryPlace, story: StoryId, body: JournalBody, nowMs: number): Promise<JournalEvent>;
  /** Reads and verifies the chain; a torn last line is repaired, a broken chain refuses. */
  read(place: StoryPlace, story: StoryId): Promise<JournalEvent[]>;
  head(place: StoryPlace, story: StoryId): Promise<JournalHead>;
}

export const append: JournalApi["append"] = () => notBuilt("B-907");
export const read: JournalApi["read"] = () => notBuilt("B-907");
export const head: JournalApi["head"] = () => notBuilt("B-907");
