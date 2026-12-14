// What to do next, from a story's state (B-902 stub; B-906 fills it).
import { notBuilt } from "./types.js";
import type { StoryState } from "./machine.js";
import type { Await } from "./types.js";

export interface NextApi {
  /** The one `next` command line and the `await` of a state. */
  next(state: StoryState): { next: string; await: Await };
}

export const next: NextApi["next"] = () => notBuilt("B-906");
