// `story status` (B-902 stub; B-906 fills it).
import { notBuilt } from "../types.js";
import type { StoryCommand } from "../types.js";

export interface StatusApi {
  run: StoryCommand;
}

export const run: StatusApi["run"] = () => notBuilt("B-906");
