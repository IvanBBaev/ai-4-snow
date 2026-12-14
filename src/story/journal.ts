// The story's append-only, hash-chained journal (B-902 stub; B-907 fills it). Values-free.
import { notBuilt } from "./types.js";
import type { JournalBody, JournalEvent, JournalHead, StoryId } from "./types.js";

export interface JournalApi {
  /** Appends one event under the story's lock; returns the line as written. */
  append(story: StoryId, body: JournalBody, nowMs: number): Promise<JournalEvent>;
  /** Reads and verifies the chain; a torn last line is repaired, a broken chain refuses. */
  read(story: StoryId): Promise<JournalEvent[]>;
  head(story: StoryId): Promise<JournalHead>;
}

export const append: JournalApi["append"] = () => notBuilt("B-907");
export const read: JournalApi["read"] = () => notBuilt("B-907");
export const head: JournalApi["head"] = () => notBuilt("B-907");
