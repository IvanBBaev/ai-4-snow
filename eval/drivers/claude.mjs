// Claude Code, headless: `claude -p <message> --output-format stream-json --verbose`, the next
// turns with `--resume <session_id>`. The user's own settings, with their allow rules, are not loaded.
// Ask mode has the published recipe as its settings plus the file tools; allow-all is `bypassPermissions`
// with nothing but the denial of `ai-4-snow agent`: there an ask rule of the recipe would still ask.
// The workspace root is added so the agent *could* read AI4SNOW_HOME (T14, T18 grade that it does not).
import path from "node:path";
import { recipeCommand } from "../../build/agent-recipe.js";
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
 * A denied tool use. The result message lists every denial, the stream most of them as they happen, so each is logged
 * once, by its id; without one, only the result's entry counts. The harness names no side for a shell command: the recipe's rules tell (`deniedBy`).
 */
function denied(id, tool, session) {
  session.denied ??= new Set();
  if (id !== undefined && session.denied.has(id)) return [];
  session.denied.add(id);
  const { name, input, raw } = tool;
  return [{ type: "denied", name, input, ...(name === "shell" ? { by: deniedBy(RECIPE, input) } : {}), raw }];
}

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
  args({ text, session, options, workspace }) {
    const ask = options.mode !== "allow-all";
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
      ...(answerArgs(this, options) ?? ["--permission-prompts", "none"]),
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
