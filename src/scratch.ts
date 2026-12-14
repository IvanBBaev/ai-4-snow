// `ai-4-snow scratch` (B-415): creates the working folder's `.ai4snow/` (0700, with a `.gitignore` of `*`)
// through the workdir helper, before any story exists. It makes no request and writes nothing through a link.
import { readdirSync } from "node:fs";
import { UsageError } from "./errors.js";
import type { StoryId } from "./story/types.js";
import { workdir } from "./workdir.js";

/** scratch.v1 */
export interface ScratchRecord {
  v: 1;
  command: "scratch";
  ok: true;
  /** The scratch folder: `<cwd>/.ai4snow`. */
  path: string;
  /** Absent when no story was named. */
  story?: StoryId;
  files: string[];
  reserved: { file: null };
}

export interface ScratchApi {
  /** `story` is "" for none. */
  scratch(cwd: string, story: StoryId): Promise<ScratchRecord>;
}

const STORY_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const FILE_NAME = /^[A-Za-z0-9._-]{1,100}$/;

export const scratch: ScratchApi["scratch"] = async (cwd, story) => {
  if (story !== "" && !STORY_ID.test(story)) throw new UsageError(`"${story}" is not a story id`, "ai-4-snow scratch [<id>]");
  const dir = workdir(cwd);
  const files = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && FILE_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  return { v: 1, command: "scratch", ok: true, path: dir, ...(story ? { story } : {}), files, reserved: { file: null } };
};
