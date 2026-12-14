// The apply engine: intent, posting, outcome (B-902 stub; B-916 fills it).
import { notBuilt } from "../types.js";
import type { OutcomeResult, StoryContext } from "../types.js";

export interface ApplyResult {
  step: string;
  result: OutcomeResult;
  operations: number;
  applied: number;
  historyId?: string;
}

export interface ApplyEngineApi {
  run(ctx: StoryContext, step: string): Promise<ApplyResult>;
}

export const run: ApplyEngineApi["run"] = () => notBuilt("B-916");
