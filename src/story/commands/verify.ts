// `story verify` (B-902 stub; B-918 fills it).
import { notBuilt } from "../types.js";
import type { StoryCommand } from "../types.js";

export interface VerifyCommandApi {
  run: StoryCommand;
}

export const run: VerifyCommandApi["run"] = () => notBuilt("B-918");
