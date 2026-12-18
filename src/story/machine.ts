// The story's state machine and the typed refusal table (B-902 stub; B-906 fills it).
import refusals from "./data/refusals.v1.json" with { type: "json" };
import { notBuilt } from "./types.js";
import type { Await, FrameState, JournalEvent, Refusal, StepName, StepState, StoryId } from "./types.js";

/** The refusal table of `refusals.v1.json`: the values B-279 reserves, by family. */
export const REFUSAL_TABLE: typeof refusals = refusals;

/** A story folded from its journal: the frame's state, each step's state, and what comes next. */
export interface StoryState {
  story: StoryId;
  frame: { state: FrameState; frameId: string | null; expiresAt: string | null };
  /** One entry per step, keyed by the step's name its journal lines carry (FIX-236), in the order the journal names them. */
  steps: { step: StepName; state: StepState }[];
  next: string;
  await: Await;
}

export interface MachineApi {
  /** Folds a story's journal events into its state; pure. */
  fold(events: readonly JournalEvent[], nowMs: number): StoryState;
  /** What a verb may do in a state: `null` when it may, else the typed refusal. */
  guard(state: StoryState, verb: string): Refusal | null;
}

export const fold: MachineApi["fold"] = () => notBuilt("B-906");
export const guard: MachineApi["guard"] = () => notBuilt("B-906");
