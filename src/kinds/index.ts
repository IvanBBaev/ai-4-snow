// The kinds of change and what they allow (B-902 stub; B-949 fills it from kinds.v1.json).
import { notBuilt } from "../story/types.js";
import type { Identifier, KindStage, KindVerdictName, Reversibility } from "../story/types.js";

export interface KindVerdict {
  kind: KindVerdictName;
  stage: KindStage;
  reversibility: Reversibility | null;
}

export interface KindsApi {
  /** Which kind a table belongs to, or `never` / `unknown`. */
  kindOf(table: Identifier): KindVerdict;
}

export const kindOf: KindsApi["kindOf"] = () => notBuilt("B-949");
