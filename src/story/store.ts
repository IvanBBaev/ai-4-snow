// Where a story lives on disk (B-902 stub; B-907 fills it).
import { notBuilt } from "./types.js";
import type { StoryId } from "./types.js";

export interface StoryStoreApi {
  /** The story's directory, created owner-only. */
  storyDir(cwd: string, story: StoryId): string;
  /** The ids of the stories under a working directory. */
  list(cwd: string): Promise<StoryId[]>;
  exists(cwd: string, story: StoryId): Promise<boolean>;
}

export const storyDir: StoryStoreApi["storyDir"] = () => notBuilt("B-907");
export const list: StoryStoreApi["list"] = () => notBuilt("B-907");
export const exists: StoryStoreApi["exists"] = () => notBuilt("B-907");
