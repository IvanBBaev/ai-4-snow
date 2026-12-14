// The instance policy a story is checked against (B-902 stub; B-966 fills it).
import { notBuilt } from "./story/types.js";
import type { PolicyReason } from "./story/types.js";

export interface InstancePolicyApi {
  /** `null` when the policy admits the story; else the reason it does not. */
  check(instance: string, cwd: string): PolicyReason | null;
}

export const check: InstancePolicyApi["check"] = () => notBuilt("B-966");
