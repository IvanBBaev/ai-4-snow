// The story report (B-902 stub; B-955 fills it). Values-free.
import { notBuilt } from "./types.js";
import type { StoryId, StoryOutput } from "./types.js";

export interface ReportApi {
  report(cwd: string, story: StoryId): Promise<StoryOutput>;
}

export const report: ReportApi["report"] = () => notBuilt("B-955");
