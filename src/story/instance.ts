// The instance a story verb works on (FIX-081), resolved as every command resolves it, from the verb's `-i` and the
// CLI's environment that its context carries. The verb calls it itself, so a stub still refuses `not-built` first. It
// names no process: the environment comes in through the context (B-903).

import { resolveInstanceName } from "../config.js";
import type { StoryContext } from "./types.js";

/**
 * The verb's `-i`, else `AI4SNOW_INSTANCE` or the `use` default in the context's environment, through config's
 * `resolveInstanceName`: an empty name, or none configured, is refused with its ConfigError. A context without an
 * environment is refused too, so the process's own never stands in for it.
 *
 * A verb parses its own arguments strictly first, with `-i`/`--instance` declared, refuses an unknown option, and
 * passes its own parse's `-i` here (`storyInstance({ instance: values.instance, env: ctx.env })`), so the early read
 * never chooses the instance. The context's `instance` is the dispatcher's early read, which lets unknown options pass:
 * a mistyped flag (`-I prod`, `--inst prod`) names no instance there, and the attached value of a verb's short option
 * (`-cimg`) can read as one (`mg`).
 */
export function storyInstance(ctx: Pick<StoryContext, "instance" | "env">): string {
  if (typeof ctx.env !== "object" || ctx.env === null) throw new TypeError("a story verb's context carries no environment: its instance is not resolved");
  return resolveInstanceName(ctx.instance, ctx.env);
}
