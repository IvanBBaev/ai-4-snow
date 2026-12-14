// The budget, folded from the journal (B-902 stub; B-922 fills it).
import { notBuilt } from "./types.js";
import type { Budget, BudgetCounters, JournalEvent, Refusal } from "./types.js";

export interface BudgetApi {
  counters(events: readonly JournalEvent[]): BudgetCounters;
  /** `null` when the next write fits; else `failure: budget`. */
  admit(limits: Budget, used: BudgetCounters, next: { records: number; scriptPosts: number }): Refusal | null;
}

export const counters: BudgetApi["counters"] = () => notBuilt("B-922");
export const admit: BudgetApi["admit"] = () => notBuilt("B-922");
