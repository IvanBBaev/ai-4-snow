// The working directory a story runs in (B-902 stub; B-238 fills it).
import { notBuilt } from "./story/types.js";

export interface WorkdirApi {
  /** The directory the story's files live in, created owner-only. */
  workdir(cwd: string): string;
}

export const workdir: WorkdirApi["workdir"] = () => notBuilt("B-238");
