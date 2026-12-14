// The scratch area of a story (B-902 stub; B-415 fills it).
import { notBuilt } from "./story/types.js";
import type { StoryId } from "./story/types.js";

/** scratch.v1 */
export interface ScratchRecord {
  v: 1;
  story: StoryId;
  files: string[];
  reserved: { file: null };
}

export interface ScratchApi {
  scratch(cwd: string, story: StoryId): Promise<ScratchRecord>;
}

export const scratch: ScratchApi["scratch"] = () => notBuilt("B-415");
