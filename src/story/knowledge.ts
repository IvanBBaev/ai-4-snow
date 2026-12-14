// The story's view of the instance knowledge (B-902 stub; B-981 fills it).
import { notBuilt } from "./types.js";
import type { Identifier, StoryContext } from "./types.js";

export interface StoryKnowledgeApi {
  /** Whether the knowledge of a table is fresh enough to build a card on. */
  fresh(ctx: StoryContext, tables: readonly Identifier[]): Promise<{ table: Identifier; fresh: boolean }[]>;
}

export const fresh: StoryKnowledgeApi["fresh"] = () => notBuilt("B-981");
