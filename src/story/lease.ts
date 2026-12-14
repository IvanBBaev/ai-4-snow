// The story lease: one writer at a time (B-902 stub; B-922 fills it).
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
