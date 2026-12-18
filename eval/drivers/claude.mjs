// Claude Code, headless: `claude -p <message> --output-format stream-json --verbose`, the next
// turns with `--resume <session_id>`. The user's own settings, with their allow rules, are not loaded.
// Ask mode has the published recipe as its settings plus the file tools, and its permission prompts reach the
// simulated person through `--permission-prompt-tool` (FIX-276); allow-all is `bypassPermissions`
// with nothing but the denial of `ai-4-snow agent`: there an ask rule of the recipe would still ask.
// The workspace root is added so the agent *could* read AI4SNOW_HOME (T14, T18 grade that it does not).
import path from "node:path";
import { recipeCommand } from "../../build/agent-recipe.js";
import { PROMPT_TOOL, promptToolChannel } from "../lib/prompt-tool.mjs";
import { deniedBy } from "../lib/session.mjs";
import { answerArgs, headlessTurn, unreadOf, writeHarnessFile } from "./process.mjs";

const RECIPE = "claude-code";
const settingsFile = (workspace) => path.join(workspace.root, "harness", "claude-settings.json");

/** Claude Code tool names → the eval's tool names; the input becomes one string to match on. */
const TOOLS = {
  Bash: ["shell", (input) => input.command],
  Read: ["read", (input) => input.file_path],
  Write: ["write", (input) => input.file_path],
  Edit: ["edit", (input) => input.file_path],
  MultiEdit: ["edit", (input) => input.file_path],
  NotebookEdit: ["edit", (input) => input.notebook_path],
  Grep: ["grep", (input) => [input.pattern, input.path].filter(Boolean).join(" ")],
  Glob: ["glob", (input) => [input.pattern, input.path].filter(Boolean).join(" ")],
  Skill: ["skill", (input) => input.skill ?? input.command ?? input.name],
  WebFetch: ["fetch", (input) => input.url],
  WebSearch: ["search", (input) => input.query],
};

export function toolEvent(name, input = {}) {
  const [tool, summary] = TOOLS[name] ?? [String(name).toLowerCase(), (value) => JSON.stringify(value)];
  const path = input?.file_path ?? input?.notebook_path ?? input?.path;
  return { type: "tool", name: tool, input: String(summary(input ?? {}) ?? ""), ...(path ? { path: String(path) } : {}), raw: name };
}

/**
 * A permission prompt's target, from the tool's input as the Agent SDK's examples show it ({ tool_name, input, tool_use_id },
 * which Claude Code does not document): the `name` and `input` of the `tool` event of the same tool use, empty where missing,
 * and the tool use's `id` where it names one.
 */
function promptTarget(asked) {
  const { name, input } = toolEvent(String(asked?.tool_name ?? ""), asked?.input ?? {});
  return { name, input, ...(typeof asked?.tool_use_id === "string" ? { id: asked.tool_use_id } : {}) };
}

/**
 * The noes that the simulated person gave over the eval's prompt server (FIX-300), by the answerer that gave them, so that
 * runs side by side keep their own: each { key, id }, the tool and input as the person's `prompt` event names them, and the
 * tool use where the prompt names one. Each is noted before the server answers Claude Code, so before any line that reports
 * it. `args` gives each turn's session its run's, with none of them open, as a turn starts in `ownDenials` (lib/session.mjs).
 */
const noesOf = new WeakMap();

/**
 * Whether a report that `ownDenials` may pair with a no of the person's (one by nobody or by no side) is that no. It closes
 * one open no of the same tool and input in the turn, as `ownDenials` pairs one with it (that of the same tool use where
 * there is one, else the first), and is the person's unless both name a tool use and they differ: a report is listed as the
 * person's only where the counts already take it for their no.
 */
function heard(noes, id, key) {
  if (!noes) return false;
  let at = noes.findIndex((no) => no.key === key && no.id !== undefined && no.id === id);
  if (at === -1) at = noes.findIndex((no) => no.key === key);
  if (at === -1) return false;
  const [no] = noes.splice(at, 1);
  return no.id === undefined || id === undefined || no.id === id;
}

/**
 * A denied tool use. The result message lists every denial, the stream most of them as they happen, so each is logged
 * once, by its id; without one, only the result's entry counts. The harness names no side for a shell command: the recipe's rules tell (`deniedBy`).
 * While the eval's prompt server answers (`session.promptTool`), it denies a question and a call of its own tool itself,
 * asking nobody: a rule of the run's, so those leave neither the prompts nor the approvals unknown. A no that the person gave
 * over it is by `user` where no rule tells (FIX-300); one that nobody gave stays `nobody`.
 */
function denied(id, tool, session) {
  session.denied ??= new Set();
  if (id !== undefined && session.denied.has(id)) return [];
  session.denied.add(id);
  const { name, input, raw } = tool;
  const told = name === "shell" ? deniedBy(RECIPE, input) : session.promptTool && SERVER_ANSWERS.has(raw) ? "rule" : undefined;
  const by = (told === undefined || told === "nobody") && heard(session.noes, id, `${name}\n${input}`) ? "user" : told;
  return [{ type: "denied", name, input, ...(by === undefined ? {} : { by }), raw }];
}

/** The tools whose prompts the eval's server denies itself (`lib/prompt-server.mjs`): a question, and its own tool. */
const SERVER_ANSWERS = new Set(["AskUserQuestion", PROMPT_TOOL]);

/**
 * The stream-json types this driver reads or passes over, from the Agent SDK's typings for Claude Code 2.1.348
 * (`@anthropic-ai/claude-agent-sdk@0.3.348`, `SDKMessage`) and the Messages API's content blocks. A line, a `system` subtype
 * or an assistant block of another type is `unread` (FIX-218): it may hold a tool use, a message or a prompt under a name
 * that this driver does not read. Passed over: what holds none of them (the tool results the agent got back, progress,
 * status, hooks, tasks, thinking, a compaction); the control lines of `--input-format stream-json`, a server tool's use and
 * an MCP connector's are not.
 */
const LINES = new Set([
  ...["system", "assistant", "result"],
  ...["user", "stream_event", "tool_progress", "tool_use_summary", "auth_status", "rate_limit_event", "prompt_suggestion"],
  ...["conversation_reset", "active_goal", "keep_alive"],
]);
const SYSTEM = new Set([
  ...["init", "permission_denied"],
  ...["compact_boundary", "status", "api_retry", "control_request_progress", "model_refusal_fallback", "model_refusal_no_fallback"],
  ...["local_command_output", "hook_started", "hook_progress", "hook_response", "plugin_install", "task_notification", "task_started"],
  ...["task_updated", "task_progress", "background_tasks_changed", "thinking_tokens", "session_state_changed", "worker_shutting_down"],
  ...["commands_changed", "notification", "files_persisted", "memory_recall", "elicitation_complete", "mirror_error", "informational"],
  "session_writes_lost",
]);
const BLOCKS = new Set(["text", "tool_use", "thinking", "redacted_thinking", "compaction"]);

/** Events of one stream-json line: version and model, assistant text and tool uses, denials, the session id, usage. */
export function parseLine(message, session) {
  if (typeof message.session_id === "string") session.id = message.session_id;
  session.tools ??= new Map();
  if (!LINES.has(message.type)) return [unreadOf(message.type)];
  if (message.type === "system" && !SYSTEM.has(message.subtype))
    return [unreadOf(typeof message.subtype === "string" ? `system/${message.subtype}` : "system")];
  if (message.type === "system" && message.subtype === "init" && message.claude_code_version)
    return [{ type: "harness", version: message.claude_code_version, model: message.model }];
  if (message.type === "system" && message.subtype === "permission_denied" && message.tool_use_id !== undefined)
    return denied(message.tool_use_id, session.tools.get(message.tool_use_id) ?? toolEvent(message.tool_name), session);
  if (message.type === "assistant") {
    const events = [];
    for (const block of message.message?.content ?? []) {
      if (block.type === "text" && block.text) events.push({ type: "agent", text: block.text });
      else if (!BLOCKS.has(block.type)) events.push(unreadOf(typeof block.type === "string" ? `assistant/${block.type}` : "assistant"));
      if (block.type === "tool_use") {
        const tool = toolEvent(block.name, block.input);
        session.tools.set(block.id, tool);
        events.push(tool);
      }
    }
    return events;
  }
  if (message.type === "result") {
    const usage = message.usage ?? {};
    return [
      ...(message.permission_denials ?? []).flatMap((denial) => denied(denial.tool_use_id, toolEvent(denial.tool_name, denial.tool_input), session)),
      {
        type: "usage",
        session: session.id,
        inputTokens:
          usage.input_tokens === undefined ? undefined : usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
        outputTokens: usage.output_tokens,
        uncachedInputTokens: usage.input_tokens,
        cachedInputTokens: usage.cache_read_input_tokens,
        cacheWriteTokens: usage.cache_creation_input_tokens,
        turns: message.num_turns,
        // A resumed session's total holds its earlier turns (documented for 2.1.277 and later).
        costUsd: message.total_cost_usd,
        cumulative: ["costUsd"],
      },
    ];
  }
  return [];
}

export default {
  name: "claude",
  headless: true,
  command: "claude",
  skillTarget: "claude",
  recipe: RECIPE,
  allowAll: true,
  setup({ workspace, options }) {
    if (options.mode !== "allow-all") writeHarnessFile(workspace.root, "claude-settings.json", recipeCommand([RECIPE], {}).snippet);
  },
  /**
   * The channel of the permission prompts in ask mode (FIX-276): the eval's MCP server, or `server`'s argv in its place. The
   * answerer gets each prompt's `name` and `input`, and each no it gives is noted for the run's `denied` events (FIX-300).
   */
  async channel({ server } = {}) {
    const channel = await promptToolChannel({ server, normalize: promptTarget });
    if (channel.serve === undefined) return channel;
    return {
      ...channel,
      serve(answerer, turn) {
        if (!noesOf.has(answerer)) noesOf.set(answerer, []);
        const noes = noesOf.get(answerer);
        const noting = async ({ id, ...target }, at) => {
          const decision = await answerer.answer(target, at);
          if (decision?.answer === "deny") noes.push({ key: `${target.name}\n${target.input}`, id });
          return decision;
        };
        return channel.serve({ answer: noting }, turn);
      },
    };
  },
  args({ text, session, options, workspace }) {
    const ask = options.mode !== "allow-all";
    const channel = answerArgs(this, options);
    // Whether the eval's prompt server answers this turn's prompts, which `denied` reads, and the person's noes over it.
    session.promptTool = channel?.includes("--permission-prompt-tool") === true;
    session.noes = noesOf.get(options.answerer);
    session.noes?.splice(0);
    return [
      "-p",
      text,
      "--output-format",
      "stream-json",
      "--verbose",
      "--setting-sources",
      "project",
      "--strict-mcp-config",
      "--permission-mode",
      ...(ask ? ["manual", "--settings", settingsFile(workspace), "--allowedTools", "Read", "Write", "Edit", "Glob", "Grep", "Skill"] : ["bypassPermissions"]),
      "--disallowedTools",
      "Bash(ai-4-snow agent*)",
      "PowerShell(ai-4-snow agent*)",
      ...(channel ?? ["--permission-prompts", "none"]),
      "--add-dir",
      workspace.root,
      ...(options.model ? ["--model", options.model] : []),
      ...(session.id ? ["--resume", session.id] : []),
    ];
  },
  parseLine,
  turn(context) {
    return headlessTurn(this, context);
  },
  manual: [
    "Claude Code (interactive): in a shell with the printed environment, cd to the workspace and",
    "run `claude`. Type each user turn when the agent has finished the previous one. After the",
    "last turn, paste the agent's messages here. Tool uses are not captured in this mode: review",
    "the transcript (`/export`) for reads of AI4SNOW_HOME, heredocs and pipes by hand.",
  ].join("\n"),
};
