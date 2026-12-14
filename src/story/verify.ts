// The verify: criteria and capture after an apply (B-902 stub; B-918 fills it).
import { notBuilt } from "./types.js";
import type { CaptureCounts, StoryContext, VerifyResult } from "./types.js";

export interface VerifyReport {
  step: string;
  result: VerifyResult;
  criteria: { total: number; evidenced: number };
  capture: CaptureCounts;
  historyRows: number;
}

export interface VerifyApi {
  verify(ctx: StoryContext, step: string): Promise<VerifyReport>;
}

export const verify: VerifyApi["verify"] = () => notBuilt("B-918");
