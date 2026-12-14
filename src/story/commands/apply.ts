// `story apply` (B-902 stub; B-916 fills it).
import { notBuilt } from "../types.js";
import type { StoryCommand } from "../types.js";

export interface ApplyCommandApi {
  run: StoryCommand;
}

export const run: ApplyCommandApi["run"] = () => notBuilt("B-916");
