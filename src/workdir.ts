// The working folder's `.ai4snow/` (B-238, OD-19 P3, OD-37). The logic lives in src/flags/out.ts, which the
// CLI loads at start; this module is the story modules' typed entry to it.
import { ensureWorkdir } from "./flags/out.js";

export interface WorkdirApi {
  /** `<cwd>/.ai4snow/`, created owner-only with its `.gitignore` (`*`); what already exists stays as it is. */
  workdir(cwd: string): string;
}

export const workdir: WorkdirApi["workdir"] = ensureWorkdir;
