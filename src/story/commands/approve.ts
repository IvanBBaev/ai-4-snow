// `story approve` (B-902 stub; B-914 fills it).
import { notBuilt } from "../types.js";
import type { StoryCommand } from "../types.js";

export interface ApproveCommandApi {
  run: StoryCommand;
}

export const run: ApproveCommandApi["run"] = () => notBuilt("B-914");
