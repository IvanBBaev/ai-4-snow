// Stopping a story (B-902 stub; B-920 fills it).
// It works on the story's journal, so the item that fills it takes a `StoryPlace` (B-920; FIX-235), not the working folder.
import { notBuilt } from "./types.js";
import type { StoppedBy, StoryId } from "./types.js";

export interface StopApi {
  /** Records the stop; every unspent approval is void from then on. */
  stop(cwd: string, story: StoryId, by: StoppedBy, nowMs: number): Promise<void>;
}

export const stop: StopApi["stop"] = () => notBuilt("B-920");
