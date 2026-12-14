// `story frame` (B-902 stub; B-915 fills it).
import { notBuilt } from "../types.js";
import type { StoryCommand } from "../types.js";

export interface FrameCommandApi {
  run: StoryCommand;
}

export const run: FrameCommandApi["run"] = () => notBuilt("B-915");
