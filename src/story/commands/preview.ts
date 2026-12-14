// `story preview` (B-902 stub; B-911 fills it).
import { notBuilt } from "../types.js";
import type { StoryCommand } from "../types.js";

export interface PreviewCommandApi {
  run: StoryCommand;
}

export const run: PreviewCommandApi["run"] = () => notBuilt("B-911");
