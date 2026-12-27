// The instance a story verb works on (FIX-081) and where its stories live (FIX-235). The instance is resolved as every
// command resolves it, from the verb's `-i` and the CLI's environment that its context carries. The verb calls it itself,
// so a stub still refuses `not-built` first. It names no process: the environment comes in through the context (B-903).

import path from "node:path";
import { resolveInstanceName } from "../config.js";
import type { StoryContext, StoryId, StoryPlace } from "./types.js";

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

/**
 * Where the stories of `instance` live, from what the CLI resolved. `instance` is the name `storyInstance` gave for the
 * verb's own strict parse, never the context's early read of `-i`.
 */
export function storyPlace(ctx: Pick<StoryContext, "dataDir" | "instanceKey">, instance: string): StoryPlace {
  return { dataDir: ctx.dataDir, instanceKey: ctx.instanceKey(instance) };
}

/** An instance key and a story id as src/keys.ts takes them: never a separator, `.` or `..`. */
const KEY_NAME = /^[a-z0-9_][a-z0-9_-]{0,63}$/;
const STORY_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** A story's folder, `<dataDir>/stories/<instanceKey>/<storyId>`: its journal, cards, approvals and frame revisions (B-907). Makes nothing. */
export function storyFolder(place: StoryPlace, story: StoryId): string {
  if (!path.isAbsolute(place.dataDir)) throw new TypeError("a story's data folder is an absolute path");
  if (!KEY_NAME.test(place.instanceKey)) throw new TypeError(`"${place.instanceKey}" is not an instance key`);
  if (!STORY_ID.test(story)) throw new TypeError(`"${story}" is not a story id`);
  return path.join(place.dataDir, "stories", place.instanceKey, story);
}
