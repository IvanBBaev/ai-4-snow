// Environment roles per instance (B-902 stub; B-965 fills it).
import { notBuilt } from "./story/types.js";
import type { EnvRole } from "./story/types.js";

export interface EnvironmentsApi {
  /** The role declared for an instance at `add`; `null` when none was declared. */
  roleOf(instance: string): EnvRole | null;
}

export const roleOf: EnvironmentsApi["roleOf"] = () => notBuilt("B-965");
