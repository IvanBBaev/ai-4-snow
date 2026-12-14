// The preview engine: one read-only run (B-902 stub; B-911 fills it).
import { notBuilt } from "../types.js";
import type { ChangeSet } from "../changeset.js";
import type { PreviewResult } from "../preview.js";
import type { StoryContext } from "../types.js";

export interface PreviewEngineApi {
  run(ctx: StoryContext, changeSet: ChangeSet): Promise<PreviewResult>;
}

export const run: PreviewEngineApi["run"] = () => notBuilt("B-911");
