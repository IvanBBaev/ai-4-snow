// The `story` dispatcher (B-902 stub; B-919 fills it).
import { notBuilt } from "../types.js";
import type { StoryDeps, StoryOutput } from "../types.js";

export interface StoryCliApi {
  /** Runs `ai-4-snow story <verb> …`; the output is the typed envelope of the verb. */
  runStory(argv: readonly string[], cwd: string, deps: StoryDeps): Promise<StoryOutput>;
}

export const runStory: StoryCliApi["runStory"] = () => notBuilt("B-919");
