// `story new` (B-902 stub; B-906 fills it).
import { notBuilt } from "../types.js";
import type { StoryCommand } from "../types.js";

export interface NewApi {
  run: StoryCommand;
}

export const run: NewApi["run"] = () => notBuilt("B-906");
