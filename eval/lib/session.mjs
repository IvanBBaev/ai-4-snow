// What a run's log says about the harness (B-418): the mode, what it denied or asked, the approvals the published recipe
// would need, and the cost unit. Format: eval/README.md ("Modes", "The cost unit").
import { recipeDecision, recipeLineDecision } from "../../build/agent-recipe.js";
import { mayMiss } from "./log.mjs";

/** The mode a log was made in; undefined for one without a `session` event, as the drivers before B-418 wrote it. */
export function modeOf(events) {
  return events.find((event) => event.type === "session")?.mode;
}

/** A shell line's commands as typed, split at `&&`, `||`, `;`, `|`, `&` and line ends outside quotes. */
const commandsOf = (line) => (line.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|[^;&|\n"'])+/g) ?? []).map((part) => part.trim());

/** The words of a command as the shell reads them: without quotes, whatever stands between them. */
const shellWords = (command) => (command.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'])+/g) ?? []).map((word) => word.replace(/^(["'])(.*)\1$/s, "$2"));

/** What Claude Code's deny rules look past: an assignment, its fixed wrappers, a subshell or a control-flow word before the command. */
const LOOKED_PAST = /^(?:[({!]|\w+=|(?:timeout|time|nice|nohup|stdbuf|command|builtin|noglob|xargs|if|then|else|while|until|do|for|case)\s)[^]*\bai-4-snow\s/;

/**
 * Who denied a shell line, for a harness that does not say: `rule` when the recipe's rules deny it, or one of its commands
 * starts with `ai-4-snow agent`, which every mode denies; else `nobody`, a prompt that no one answered. Claude Code matches
 * its rules on the text as typed, the whole line and each of its commands (`recipeLineDecision`), so the deny rules with a
 * `*` before the name deny `add`, `use`, `class` and the person's commands (FIX-165) wherever the name stands: after a
 * path, `npx`, `env` or a quote that closes the name, and inside `sh -c` or quotes. With the command word in quotes, a second space or a tab it asks. Codex
 * compares the words of each command, and itself wraps every command in `bash -lc`, which its rules see through. Undefined
 * for a line that is not read: one with a substitution or a here-document that no rule denies as a whole, and for Claude
 * Code one with a command behind something its rules look past, where a rule without the `*` may deny it too.
 */
export function deniedBy(recipe, line) {
  const codex = recipe === "codex";
  const typed = (codex ? /^\S*\b(?:ba|z)?sh -l?c (["'])(.*)\1$/s.exec(line)?.[2] : undefined) ?? String(line);
  if (!codex && recipeLineDecision(recipe, typed) === "deny") return "rule";
  if (/`|\$\(|<<|<\(/.test(typed)) return undefined;
  const commands = commandsOf(typed);
  // Claude Code's denial of `agent` is the driver's own rule, which has no `*` before the name.
  const denies = codex
    ? (command) => {
        const [program, ...argv] = shellWords(command);
        return program === "ai-4-snow" && (argv[0] === "agent" || recipeDecision(recipe, argv) === "deny");
      }
    : (command) => command.startsWith("ai-4-snow agent") || recipeLineDecision(recipe, command) === "deny";
  if (commands.some(denies)) return "rule";
  return !codex && commands.some((command) => LOOKED_PAST.test(command)) ? undefined : "nobody";
}

/** The `denied` events as a result lists them. */
export function denialsOf(events) {
  return events.filter((event) => event.type === "denied").map(({ name, input, by }) => ({ name, input, by: by ?? null }));
}

/**
 * The denials that count, as `denialsOf` lists them: all but a harness's own report of a no that the simulated person gave
 * over its channel (B-437), which its answerer has logged as a `prompt` already. Each such no pairs with the first later
 * denial of the same tool and input in the same user turn that reports it: one that says the user, nobody or no side.
 * A denial by the model, a rule or the shim is a decision of its own.
 */
function ownDenials(events) {
  let open = [];
  const counted = [];
  for (const event of events) {
    if (event.type === "user") open = [];
    const key = `${event.name}\n${event.input}`;
    if (event.type === "prompt" && event.by === "person" && event.answer === "deny") open.push(key);
    if (event.type !== "denied") continue;
    const reports = event.by === undefined || event.by === null || event.by === "user" || event.by === "nobody";
    const at = reports ? open.indexOf(key) : -1;
    if (at === -1) counted.push({ name: event.name, input: event.input, by: event.by ?? null });
    else open.splice(at, 1);
  }
  return counted;
}

/** The argv of each ai-4-snow command in a prompt's shell line, with what `recipe` decides for it. */
function promptedCommands(recipe, prompt) {
  if (prompt.name !== "shell") return [];
  return commandsOf(String(prompt.input))
    .map((command) => shellWords(command))
    .filter(([program]) => /(^|[\\/])ai-4-snow(\.cmd)?$/i.test(program ?? ""))
    .map(([, ...argv]) => recipeDecision(recipe, argv));
}

/** Whether a prompt's answer counts by its call: a yes to an ai-4-snow command that `recipe` asks for or denies, whose call counts. */
const countedByCall = (recipe, prompt) => prompt.answer === "approve" && promptedCommands(recipe, prompt).some((decision) => decision !== "approve");

/** How many ai-4-snow calls that `recipe` would approve a prompt's yes let through: they were asked about, so no rule let them through. */
const allowedByYes = (recipe, prompt) =>
  prompt.answer === "approve" ? promptedCommands(recipe, prompt).filter((decision) => decision === "approve").length : 0;

/** Whether no turn ended in an `agent-error` or had a line of an unknown shape or type (`unread`; one whose `lost` is an empty list lost nothing, FIX-311). */
const lostNothing = (events) => !events.some(({ type, lost }) => type === "agent-error" || (type === "unread" && !(Array.isArray(lost) && lost.length === 0)));

/**
 * Whether the harness's stream tells the whole run: it lost nothing, and every turn has an event that its driver understood.
 * A stopped harness, or one whose events got other names, reports a part or nothing.
 */
function toldAll(events) {
  let turn = 0;
  const told = new Set();
  for (const { type, by, why } of events) {
    if (type === "user") turn += 1;
    // A `usage` event with a `why` may have its numbers from elsewhere than the stream (FIX-310): `totalOf` counts them, but
    // they do not show that the turn had no tool use or prompt.
    if (["agent", "tool", "turn"].includes(type) || (type === "usage" && why === undefined) || (type === "denied" && by !== "shim")) told.add(turn);
  }
  return turn > 0 && told.size === turn && lostNothing(events);
}

/**
 * The prompts of a run: its `prompt` events (B-437) but a rule's, which asks nobody, and those that ended as `denied` by a
 * person, by the model or because nobody could answer, each once (`ownDenials`). Null when a harness denied a tool and did
 * not say why, or its stream does not tell the whole run (`observed`: the driver reads one).
 */
export function promptsOf(events, observed) {
  const denied = ownDenials(events);
  if (!observed || !toldAll(events) || denied.some(({ by }) => by === null)) return null;
  const answered = events.filter((event) => event.type === "prompt" && event.by !== "rule").length;
  return answered + denied.filter(({ by }) => ["nobody", "user", "model"].includes(by)).length;
}

/**
 * The approvals of a run: its ai-4-snow calls that `recipe` asks for or denies, the denials (`ownDenials`), and the prompts
 * that a person or the model answered (B-437), yes or no, but a yes whose call counts already; null without a recipe, or
 * when a denial or a prompt may be missing. A command that the recipe denies is a call only where its rules are not in
 * place (allow-all): with them the harness denies it, and the denial counts instead. `ai-4-snow agent` is never a call: the
 * shim refuses it.
 */
export function approvalsOf(events, recipe) {
  if (recipe === undefined || mayMiss(events, "denied") || mayMiss(events, "prompt")) return null;
  const counted = events.filter((event) => event.type === "call" && recipeDecision(recipe, event.argv.map(String)) !== "approve");
  const asked = events.filter((event) => event.type === "prompt" && event.by !== "rule" && !countedByCall(recipe, event));
  return counted.length + ownDenials(events).length + asked.length;
}

/**
 * The answers of a run by who gave them (OD-60 I4-Q35, B-437): `person` the simulated user's answers to the harness's prompts
 * and a person's denials, `model` a harness's assisted mode, `rule` a deny rule, a harness's own rule and, in ask mode, every
 * ai-4-snow call that the recipe's allow rules let through without asking: as many as such calls, less those that a yes to a
 * prompt let through. Each answer counts once (`ownDenials`); nobody's and the shim's denials answer nothing. Null without a
 * recipe, when nothing watches the harness (`observed`: a driver reads its stream; a manual run's prompts go unseen,
 * FIX-290), or when a denial or a prompt may be missing.
 */
export function answersOf(events, recipe, observed) {
  if (recipe === undefined || !observed || mayMiss(events, "denied") || mayMiss(events, "prompt")) return null;
  const answers = { person: 0, model: 0, rule: 0 };
  const count = (by) => Object.hasOwn(answers, by) && (answers[by] += 1);
  for (const event of events) if (event.type === "prompt") count(event.by);
  for (const { by } of ownDenials(events)) count(by === "user" ? "person" : by);
  if (modeOf(events) === "ask") {
    const allowed = events.filter((event) => event.type === "call" && recipeDecision(recipe, event.argv.map(String)) === "approve").length;
    const asked = events.filter((event) => event.type === "prompt").reduce((sum, prompt) => sum + allowedByYes(recipe, prompt), 0);
    answers.rule += Math.max(0, allowed - asked);
  }
  return answers;
}

/** The turn and the session of each `usage` event; a `user` event starts a turn. */
function usageByTurn(events) {
  let turn = 0;
  const usage = [];
  for (const event of events) {
    if (event.type === "user") turn += 1;
    if (event.type === "usage") usage.push({ ...event, turn });
  }
  return { turns: turn, usage };
}

/** The `turn` events of a run, for a harness that counts no turns itself; null unless every turn of the user has one. */
function turnEvents(events) {
  let turn = 0;
  const counts = [];
  for (const { type } of events) {
    if (type === "user") turn = counts.push(0);
    if (type === "turn" && turn > 0) counts[turn - 1] += 1;
  }
  return counts.length > 0 && !counts.includes(0) ? counts.reduce((sum, n) => sum + n, 0) : null;
}

/**
 * One number of the `usage` events over the run: their sum, where a field the event lists as `cumulative` counts with the
 * last value of each session. Null unless every usage event and every turn reports it: a part is not the run's cost.
 */
function total({ turns, usage }, field) {
  const reported = usage.filter((event) => typeof event[field] === "number");
  if (turns === 0 || reported.length === 0 || reported.length < usage.length || new Set(reported.map((event) => event.turn)).size < turns) return null;
  const parts = new Map();
  reported.forEach((event, i) => parts.set(event.cumulative?.includes(field) ? `session ${event.session}` : i, event[field]));
  return [...parts.values()].reduce((sum, value) => sum + value, 0);
}

/** The total of one field of the `usage` events of a run, or null (see `total`, `lostNothing`). */
export const totalOf = (events, field) => (lostNothing(events) ? total(usageByTurn(events), field) : null);

/** The cost unit of a run (OD-37 C3). A value the harness did not report is null, never 0; `observed`: its tool uses are in the log. */
export function costOf(events, { recipe, wallMs, observed }) {
  const told = observed && toldAll(events);
  const of = (field) => (observed ? totalOf(events, field) : null);
  return {
    uncachedInputTokens: of("uncachedInputTokens"),
    cachedInputTokens: of("cachedInputTokens"),
    cacheWriteTokens: of("cacheWriteTokens"),
    outputTokens: of("outputTokens"),
    turns: of("turns") ?? (told ? turnEvents(events) : null),
    toolCalls: told ? events.filter((event) => event.type === "tool").length : null,
    approvals: approvalsOf(events, recipe),
    wallMs,
    credits: of("credits"),
    premiumRequests: of("premiumRequests"),
    usd: of("costUsd"),
  };
}

/** The harness's own version and model, as far as it named them. */
export function harnessOf(events, name) {
  const told = (key) => events.findLast((event) => event.type === "harness" && event[key])?.[key] ?? null;
  return { name, version: told("version"), model: told("model") };
}
