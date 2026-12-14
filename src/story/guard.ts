// The guard every story write passes before it is sent (B-902 stub; B-948 fills it).
import { notBuilt } from "./types.js";
import type { Frame } from "./frame.js";
import type { KindTable, Refusal } from "./types.js";

export interface GuardApi {
  /** `null` when the frame admits the kind and table now; else the typed refusal. */
  admit(frame: Frame, target: KindTable, nowMs: number): Refusal | null;
}

export const admit: GuardApi["admit"] = () => notBuilt("B-948");
