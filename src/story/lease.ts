// The story lease: one writer at a time (B-902 stub; B-922 fills it).
// It works on the story's journal, so the item that fills it takes a `StoryPlace` (B-922; FIX-235), not the working folder.
import { notBuilt } from "./types.js";
import type { StoryId } from "./types.js";

export interface Lease {
  story: StoryId;
  release(): Promise<void>;
}

export interface LeaseApi {
  /** Takes the story's lease or refuses `busy`. */
  acquire(cwd: string, story: StoryId, nowMs: number): Promise<Lease>;
}

export const acquire: LeaseApi["acquire"] = () => notBuilt("B-922");
