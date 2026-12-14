// The check engine behind `story verify` (B-902 stub; B-918 fills it).
import { notBuilt } from "../types.js";
import type { VerifyReport } from "../verify.js";
import type { StoryContext } from "../types.js";

export interface CheckEngineApi {
  run(ctx: StoryContext, step: string): Promise<VerifyReport>;
}

export const run: CheckEngineApi["run"] = () => notBuilt("B-918");
