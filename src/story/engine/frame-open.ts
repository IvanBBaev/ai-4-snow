// The frame-opening engine (B-902 stub; B-915 fills it).
import { notBuilt } from "../types.js";
import type { Frame } from "../frame.js";
import type { StoryContext } from "../types.js";

export interface FrameOpenApi {
  /** Builds, checks and journals a frame for the person to sign; returns it unsigned. */
  open(ctx: StoryContext, request: Omit<Frame, "v" | "signature" | "reserved" | "keyFp" | "prevFrameId" | "revision">): Promise<Frame>;
}

export const open: FrameOpenApi["open"] = () => notBuilt("B-915");
