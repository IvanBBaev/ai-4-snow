// The frame-opening engine (B-902 stub; B-915 fills it).
import { notBuilt } from "../types.js";
import type { FrameRequest, UnsignedFrame } from "../frame.js";
import type { StoryContext } from "../types.js";

export interface FrameOpenApi {
  /**
   * Builds and checks a frame for the person to sign and returns it unsigned. It journals no `frame` line:
   * `story frame open` appends that line once the person has signed the frame and `frame.r<rev>.json` is written
   * (B-915 item 3).
   */
  open(ctx: StoryContext, request: FrameRequest): Promise<UnsignedFrame>;
}

export const open: FrameOpenApi["open"] = () => notBuilt("B-915");
