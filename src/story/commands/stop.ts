// `story stop` (B-902 stub; B-920 fills it).
import { notBuilt } from "../types.js";
import type { StoryCommand } from "../types.js";

export interface StopCommandApi {
  run: StoryCommand;
}

export const run: StopCommandApi["run"] = () => notBuilt("B-920");
