// The `story` dispatcher (B-919 fills B-902's stub): the verb table with each verb's tier, write class (B-442's column)
// and the item that builds it, the removed verbs, the person's three commands, and the one refusal every command that is
// not built yet answers (not-built.v1). OD-52 (I4-Q7: the person's actions under `story frame`, `story approve` and
// `approval-key`, prefixes no agent verb shares), OD-55 (I4-Q18: `next` and `await` in every output; I4-Q20: the write
// classes), OD-51 (I4-Q4: the seam is injected, never switched on by a variable, a flag or a file). A verb's module is
// loaded at the point of use; this file imports neither cli.ts, output.ts nor the analyzer.

import { parseArgs } from "node:util";
import { UsageError } from "../../errors.js";
import { NotBuiltError } from "../types.js";
import type { Await, ItemId, StoryCommand, StoryDeps, StoryId, StoryOutput } from "../types.js";

/** not-built.v1 (schemas/not-built.v1.json): a command that is not built yet refuses; exit 3, nothing sent, nothing written. */
export interface NotBuiltEnvelope {
  v: 1;
  command: string;
  ok: false;
  /** The story's id: story verbs only, `null` when the arguments name none. */
  story?: StoryId | null;
  failure: "precondition";
  message: string;
  reason: "not-built";
  /** The item that builds it, e.g. `B-915` or `FIX-033`. */
  notBuilt: string;
  ran: "no";
  next: string;
  await: Await;
}

export interface StoryCliApi {
  /**
   * Runs `ai-4-snow story <verb> …`; the output is the typed envelope of the verb. A usage error throws; a verb that is
   * not built yet answers its not-built envelope. `env` is the CLI's environment, which the verb's context carries.
   */
  runStory(argv: readonly string[], cwd: string, deps: StoryDeps, env: Readonly<Record<string, string | undefined>>): Promise<StoryOutput>;
  /** The refusal of `command`, which `item` builds: the same document wherever it is raised. */
  notBuiltEnvelope(command: string, item: string, story?: StoryId | null): NotBuiltEnvelope;
  /** The last section of `story report --md`: `## Next`, then one `key: value` line each for next, who, command, why and until. */
  nextSection(output: Pick<StoryOutput, "next" | "await">): string;
}

/** person: the person's own terminal, denied in every recipe; auto: no request; ask: one POST, the harness asks. */
export type Tier = "person" | "auto" | "ask";
/** B-442's write class: `none`, `ai4snow` (only below the working folder's `.ai4snow/`), `stop-event` (one story's stop state), `other` (no recipe approves it). */
export type WriteClass = "none" | "ai4snow" | "stop-event" | "other";

export interface VerbRow {
  verb: string;
  tier: Tier;
  writeClass: WriteClass;
  /** The item that fills the verb's module under src/story/commands/. */
  item: ItemId;
  /** The usage line after `ai-4-snow `. */
  usage: string;
  summary: string;
  /** The verb's module, loaded at the point of use. */
  load: () => Promise<{ run: StoryCommand }>;
}

/** The v1 story verbs (OD-52 I4-Q7, OD-55 I4-Q20); `scratch`, `approval-key` and `history resolve` are rows of src/commands/index.ts. */
export const VERBS: readonly VerbRow[] = [
  {
    verb: "frame",
    tier: "person",
    writeClass: "other",
    item: "B-915",
    usage: "story frame <id> open|resume|close [--widen]",
    summary: "Open, resume or close the story's frame, signed in the person's own terminal; --widen opens a new revision",
    load: () => import("../commands/frame.js"),
  },
  {
    verb: "approve",
    tier: "person",
    writeClass: "other",
    item: "B-914",
    usage: 'story approve <id> [--card <hash>] [--decide <step> --as applied|failed|accepted|rolled-back --reason "…"]',
    summary: "Print the stored card, then sign it, or sign a decision, in the person's own terminal",
    load: () => import("../commands/approve.js"),
  },
  {
    verb: "new",
    tier: "auto",
    writeClass: "ai4snow",
    item: "B-906",
    usage: "story new <id>",
    summary: "Write a plan with its criteria and a change-set template into .ai4snow/stories/<id>/; no request",
    load: () => import("../commands/new.js"),
  },
  {
    verb: "status",
    tier: "auto",
    writeClass: "none",
    item: "B-906",
    usage: "story status [<id>]",
    summary: "The story's state, budget and what needs repair, with next and await; offline, reads only",
    load: () => import("../commands/status.js"),
  },
  {
    verb: "report",
    tier: "auto",
    writeClass: "ai4snow",
    item: "B-955",
    usage: "story report <id> [--md|--json] [--rollback] [--out <file>]",
    summary: "The story's report from its journal (--md: Markdown ending in ## Next; --out only into .ai4snow/); no request",
    load: () => import("../commands/report.js"),
  },
  {
    verb: "stop",
    tier: "auto",
    writeClass: "stop-event",
    item: "B-920",
    usage: "story stop <id> [--reason <text>]",
    summary: "Stop the story: a local stop state the session's holder obeys; anyone may, no request",
    load: () => import("../commands/stop.js"),
  },
  {
    verb: "preview",
    tier: "ask",
    writeClass: "other",
    item: "B-911",
    usage: "story preview <id> --changes <file>",
    summary: "One read-only POST: preview a change set and store its card for the person's signature",
    load: () => import("../commands/preview.js"),
  },
  {
    verb: "apply",
    tier: "ask",
    writeClass: "other",
    item: "B-916",
    usage: "story apply <id> --card <hash>",
    summary: "One POST: apply a card the person signed",
    load: () => import("../commands/apply.js"),
  },
  {
    verb: "verify",
    tier: "ask",
    writeClass: "other",
    item: "B-918",
    usage: "story verify <id>",
    summary: "One read-only POST: the read-back, capture, execution history and the evidence per criterion",
    load: () => import("../commands/verify.js"),
  },
];

/** Verbs the v1 surface removed (OD-52 I4-Q7, OD-55 I4-Q18): each exits 64 naming what to do instead. */
export const REMOVED: ReadonlyMap<string, string> = new Map([
  ["audit", "story verify"],
  ["rollback", "story report --rollback"],
  ["show", "story status"],
  ["resume", "story frame <id> resume"],
  ["plan", "write the change set, then story preview"],
  ["extend", "story frame <id> open --widen"],
  ["narrow", "story frame <id> open --widen"],
  ["widen", "story frame <id> open --widen"],
  ["wait", "end the turn, then story status"],
]);

/**
 * The person's commands (OD-52 I4-Q7): no agent verb shares these prefixes, the agent recipes deny them where the
 * harness can, and the CLI refuses anything before them (exit 64), so no order of the arguments slips past a prefix rule.
 */
export const PERSON_ONLY = ["story frame", "story approve", "approval-key"] as const;

/** The go for rung 1 (B-930): until a change in code records it, no story verb runs without a test seam. */
const RUNG_1_GO: ItemId = "B-930";

const HELP_HINT = "ai-4-snow story --help";
const MAX_TEXT = 200;
const STORY_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const clip = (text: string): string => (text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT - 1)}…`);
const quoted = (text: string): string => JSON.stringify(text.length > 64 ? `${text.slice(0, 64)}…` : text);

export const notBuiltEnvelope: StoryCliApi["notBuiltEnvelope"] = (command, item, story) => ({
  v: 1,
  command,
  ok: false,
  ...(story === undefined ? {} : { story }),
  failure: "precondition",
  message: `not built yet: ${item} fills this module`,
  reason: "not-built",
  notBuilt: item,
  ran: "no",
  next: clip(`${command} is not built yet (${item}): tell the user, and make one approved change at a time with ai-4-snow run`),
  await: { who: "person", command: null, why: clip(`not built yet: ${item} fills ${command}`), until: null },
});

export const nextSection: StoryCliApi["nextSection"] = (output) => {
  const line = (key: string, value: string | null): string => `${key}: ${value === null ? "null" : value.replace(/[\r\n]+/g, " ")}`;
  const { who, command, why, until } = output.await;
  return ["## Next", "", line("next", output.next), line("who", who), line("command", command), line("why", why), line("until", until), ""].join("\n");
};

const refuse = (): never => {
  throw new NotBuiltError(RUNG_1_GO);
};

/** Stands in for `CliDeps.story` where a context needs a seam and none is injected (`history resolve`): every method refuses B-930. */
export const NO_STORY_SEAM: StoryDeps = Object.freeze({
  transport: Object.freeze({ post: refuse }),
  signer: Object.freeze({ fingerprint: refuse, sign: refuse }),
  person: Object.freeze({ readSecret: refuse, readLine: refuse }),
  clock: Object.freeze({ now: refuse, sleep: refuse }),
});

const SEAM_METHODS: Readonly<Record<keyof StoryDeps, readonly string[]>> = {
  transport: ["post"],
  signer: ["fingerprint", "sign"],
  person: ["readSecret", "readLine"],
  clock: ["now", "sleep"],
};

/** The injected seam when all four members and their methods are there; never the placeholder. */
function completeSeam(deps: StoryDeps | undefined): StoryDeps | undefined {
  if (typeof deps !== "object" || deps === null || deps === NO_STORY_SEAM) return undefined;
  const members = deps as unknown as Record<string, unknown>;
  for (const [member, methods] of Object.entries(SEAM_METHODS)) {
    const value = members[member] as Record<string, unknown> | null | undefined;
    if (typeof value !== "object" || value === null || !methods.every((method) => typeof value[method] === "function")) return undefined;
  }
  return deps;
}

/** The story a verb's arguments name first, or null. */
function storyIdOf(args: readonly string[]): StoryId | null {
  const first = args[0];
  return first !== undefined && STORY_ID.test(first) ? first : null;
}

/**
 * The instance a verb names with `-i`/`--instance`, read as every command reads it (node:util's parseArgs with the CLI's
 * option: `-iprod`, `--instance=prod`, the last one wins, nothing after `--`): undefined when it names none, "" when its
 * name is missing. A value that is not a name (`-i=prod` gives "=prod") is refused when the verb resolves it.
 */
function instanceOf(args: readonly string[]): string | undefined {
  const { values } = parseArgs({ args: [...args], options: { instance: { type: "string", short: "i" } }, strict: false, allowPositionals: true });
  const named = values.instance;
  return named === undefined ? undefined : typeof named === "string" ? named : "";
}

const refusal = (command: string, item: string, story: StoryId | null): StoryOutput => ({ ...notBuiltEnvelope(command, item, story), story });

export const runStory: StoryCliApi["runStory"] = async (argv, cwd, deps, env) => {
  const [verb, ...args] = argv;
  if (verb === undefined || verb === "") throw new UsageError("story needs a verb: ai-4-snow story <verb> …", HELP_HINT);
  if (verb.startsWith("-")) throw new UsageError(`the verb comes first, right after "story": ${quoted(verb)} is not a verb`, HELP_HINT);
  const instead = REMOVED.get(verb);
  if (instead !== undefined) throw new UsageError(`"story ${verb}" was removed; instead: ${instead}`, HELP_HINT);
  const row = VERBS.find((entry) => entry.verb === verb);
  if (row === undefined) throw new UsageError(`unknown story verb ${quoted(verb)}`, HELP_HINT);
  const command = `story ${row.verb}`;
  const story = storyIdOf(args);
  const seam = completeSeam(deps);
  if (seam === undefined) return refusal(command, RUNG_1_GO, story);
  try {
    const { run } = await row.load();
    return await run({ instance: instanceOf(args), cwd, storyId: story, deps: seam, env }, args);
  } catch (error) {
    if (error instanceof NotBuiltError) return refusal(command, error.notBuilt, story);
    throw error;
  }
};

/** What `story --help` prints after the options: every verb with its tier and item, then the removed verbs. */
export const STORY_HELP = [
  "",
  'The refusal is one document: reason "not-built", notBuilt naming the item that builds the verb, next and await;',
  'nothing is sent or written. The verb comes right after "story". "story frame", "story approve" and "approval-key"',
  "are the person's own commands: nothing may come before them (exit 64); agent recipes deny them where the harness can.",
  "",
  "Verbs (tier: person = the person's own terminal; auto = no request; ask = one POST, the agent's harness asks):",
  ...VERBS.flatMap((row) => [`  ai-4-snow ${row.usage}`, `      ${row.tier}, ${row.item}: ${row.summary}`]),
  "",
  // The removed verb stands alone: the help never pairs a retired name with `story` (docs/claims.md, C-24f).
  "Removed verbs after `story` (exit 64):",
  ...[...REMOVED].map(([verb, instead]) => `  ${verb.padEnd(16)}instead: ${instead}`),
  "",
].join("\n");
