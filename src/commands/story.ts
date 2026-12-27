import { EXIT, UsageError } from "../errors.js";
import type { Output } from "../output.js";
import { print, write, type Context, type Handler } from "../cli/context.js";
import { storyExit } from "../cli/exit.js";
import { storyCliContext } from "../cli/story-context.js";

// ---------------------------------------------------------------------------------------------
// The story surface (B-919): lazy rows. Their modules (src/story/**, src/approval/**, src/scratch.ts,
// src/history-resolve.ts) are imported at the point of use, so kb's import closure is unchanged.

type StoryOutput = import("../story/types.js").StoryOutput;

/** `story report`'s form (OD-56 I4-Q22): JSON by default; `--md` prints Markdown unless `--out` takes the report. */
function reportInMarkdown(args: readonly string[]): boolean {
  const end = args.indexOf("--");
  const flags = end === -1 ? args : args.slice(0, end);
  const markdown = flags.includes("--md");
  if (markdown && flags.includes("--json")) throw new UsageError("--md and --json exclude each other", "ai-4-snow story --help");
  return markdown && !flags.some((arg) => arg === "--out" || arg.startsWith("--out="));
}

/**
 * `story report --md`, a Markdown exception to R-01 like kb's views: the verb's `markdown` body (a refusal gets a short
 * document), then `## Next` with the same next and await as the JSON form.
 */
function storyMarkdown(output: StoryOutput, nextSection: (output: StoryOutput) => string): string {
  const body = typeof output.markdown === "string" ? output.markdown : `# ${output.command}\n\n${String(output.message ?? "")}\n`;
  return `${body.trimEnd()}\n\n${nextSection(output)}`;
}

/** `story <verb> …`: the raw arguments go to runStory; without `CliDeps.story` every verb refuses not-built B-930. */
async function storyCommand(ctx: Context, called: { command: string }): Promise<number> {
  const story = await import("../story/cli/index.js");
  const verb = ctx.args[0];
  if (story.VERBS.some((row) => row.verb === verb)) called.command = `story ${verb}`;
  const markdown = verb === "report" && reportInMarkdown(ctx.args);
  const output = await story.runStory(ctx.args, ctx.deps.cwd?.() ?? process.cwd(), ctx.deps.story ?? story.NO_STORY_SEAM, storyCliContext(ctx));
  if (markdown) write(ctx.io.stdout, storyMarkdown(output, story.nextSection));
  else print(ctx, output as unknown as Output);
  const exit = storyExit(output);
  if (exit !== EXIT.ok) write(ctx.io.stderr, `ai-4-snow: ${String(output.message ?? output.failure)}\n`);
  return exit;
}

export const handler: Handler = storyCommand;
