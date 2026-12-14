// The card: what the person reads and signs (B-902 stub; B-912 fills it).
import { notBuilt } from "./types.js";
import type { ChangeSet } from "./changeset.js";
import type { PreviewResult } from "./preview.js";
import type { CardHash, FrameId, KindName, StoryId } from "./types.js";

/** card.v1 */
export interface Card {
  v: 1;
  story: StoryId;
  step: string;
  frameId: FrameId;
  kind: KindName;
  operations: number;
  dependsOn: string[];
  changeSetHash: string;
  lines: string[];
  reserved: { file: null };
}

export interface CardApi {
  /** Builds the card from a preview; refuses `input: card-too-large` over the limits. */
  build(story: StoryId, step: string, frameId: FrameId, changeSet: ChangeSet, preview: PreviewResult): Card;
  /** `H("card", the card)`. */
  cardHash(card: Card): CardHash;
}

export const build: CardApi["build"] = () => notBuilt("B-912");
export const cardHash: CardApi["cardHash"] = () => notBuilt("B-912");
