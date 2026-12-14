// `history resolve`: settles a step left `unknown` (B-902 stub; B-921 fills it).
import { notBuilt } from "./story/types.js";
import type { StoryContext } from "./story/types.js";

/** history-resolve.v1 */
export interface HistoryResolveResult {
  v: 1;
  step: string;
  ran: "yes" | "no" | "unknown";
  applied: number;
  historyId: string | null;
  reserved: { file: null };
}

export interface HistoryResolveApi {
  resolve(ctx: StoryContext, step: string): Promise<HistoryResolveResult>;
}

export const resolve: HistoryResolveApi["resolve"] = () => notBuilt("B-921");
