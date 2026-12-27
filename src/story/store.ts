// Where a story lives on disk (B-902 stub; B-907 fills it).
import { notBuilt } from "./types.js";
import type { StoryId, StoryPlace } from "./types.js";

export interface StoryStoreApi {
  /** The story's directory, `storyFolder(place, story)`, created owner-only. */
  storyDir(place: StoryPlace, story: StoryId): string;
  /** The ids of an instance's stories. */
  list(place: StoryPlace): Promise<StoryId[]>;
  exists(place: StoryPlace, story: StoryId): Promise<boolean>;
}

export const storyDir: StoryStoreApi["storyDir"] = () => notBuilt("B-907");
export const list: StoryStoreApi["list"] = () => notBuilt("B-907");
export const exists: StoryStoreApi["exists"] = () => notBuilt("B-907");
