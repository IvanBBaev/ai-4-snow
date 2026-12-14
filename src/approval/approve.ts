// The approval: the person signs one card (B-902 stub; B-914 fills it).
import { notBuilt } from "../story/types.js";
import type { Card } from "../story/card.js";
import type { SignedLine, StoryContext } from "../story/types.js";

/** approval.v1: the signed line and its signature. */
export interface Approval {
  v: 1;
  line: SignedLine;
  signature: string;
}

export interface ApproveApi {
  /** Shows the card, reads the person's signature, returns the approval. */
  approve(ctx: StoryContext, card: Card): Promise<Approval>;
  /** Whether an approval is still good for a card at a time (30 minutes, one use). */
  valid(approval: Approval, card: Card, nowMs: number): boolean;
}

export const approve: ApproveApi["approve"] = () => notBuilt("B-914");
export const valid: ApproveApi["valid"] = () => notBuilt("B-914");
