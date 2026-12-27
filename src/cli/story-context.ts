// What the CLI resolves for the story modules (FIX-235): src/story/** reads no process and no environment of its own, so
// the data folder, an instance's key and the approval key's folder reach a verb only through its StoryContext.
import path from "node:path";
import { profileHost } from "../config.js";
import { instanceKey } from "../identity.js";
import type { StoryCliContext } from "../story/types.js";
import type { Context } from "./context.js";

/** The part of a StoryContext that the CLI resolves, for `story <verb>` and `history resolve`. */
export function storyCliContext(ctx: Pick<Context, "deps" | "home">): StoryCliContext {
  const { env, platform, approvalKeyDir } = ctx.deps;
  return {
    env,
    platform,
    // AI4SNOW_HOME and the like may be relative; a story's folder never is.
    dataDir: path.resolve(ctx.home),
    instanceKey: (instance) => instanceKey(profileHost(instance, env)),
    ...(approvalKeyDir !== undefined ? { approvalKeyDir } : {}),
  };
}
