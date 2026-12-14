// `story report` (B-902 stub; B-955 fills it).
import { notBuilt } from "../types.js";
import type { StoryCommand } from "../types.js";

export interface ReportCommandApi {
  run: StoryCommand;
}

export const run: ReportCommandApi["run"] = () => notBuilt("B-955");
