// The apply ledger: which records a step created, for the rollback and the verify (B-902 stub; B-916 fills it).
// It works on the story's journal, so the item that fills it takes a `StoryPlace` (B-916; FIX-235), not the story id alone.
import { notBuilt } from "./types.js";
import type { CardHash, Ref, StoryId, SysId } from "./types.js";

export interface LedgerEntry {
  ref: Ref;
  op: "insert" | "update" | "remove";
  sysId: SysId;
}

export interface LedgerApi {
  record(story: StoryId, step: string, cardHash: CardHash, entries: readonly LedgerEntry[]): Promise<void>;
  entries(story: StoryId, step: string): Promise<LedgerEntry[]>;
}

export const record: LedgerApi["record"] = () => notBuilt("B-916");
export const entries: LedgerApi["entries"] = () => notBuilt("B-916");
