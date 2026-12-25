import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, UsageError } from "../errors.js";
import { packageVersion } from "../version.js";
import { write, type Handler } from "../cli/context.js";

/** The guide: SKILL.md and, next to it, its topic files. */
const GUIDE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "skills", "ai-4-snow");
/** Topics whose name is not their file's name without `.md`. */
const GUIDE_TOPIC_NAMES = new Map([["glide-reference.md", "glide"]]);

/**
 * `guide <topic>`'s topics, by name, sorted: every Markdown file next to SKILL.md (B-919), so a
 * new topic file (B-410's) needs no edit here. A topic is looked up among these names only and
 * never joined to a path as typed.
 */
function guideTopics(): Map<string, string> {
  const files = readdirSync(GUIDE_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== "SKILL.md")
    .map((entry) => entry.name);
  const topics = files.map((file): [string, string] => [GUIDE_TOPIC_NAMES.get(file) ?? file.slice(0, -".md".length), file]);
  return new Map(topics.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export const handler: Handler = (ctx) => {
  const topic = ctx.args[0];
  let file = "SKILL.md";
  if (topic !== undefined) {
    const topics = guideTopics();
    const listed = topics.get(topic);
    if (listed === undefined) throw new UsageError(`unknown guide topic "${topic}"`, `ai-4-snow guide [${[...topics.keys()].join("|")}]`);
    file = listed;
  }
  write(ctx.io.stdout, `<!-- ai-4-snow v${packageVersion()} -->\n${readFileSync(path.join(GUIDE_DIR, file), "utf8")}`);
  return EXIT.ok;
};
