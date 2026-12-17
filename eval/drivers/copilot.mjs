// GitHub Copilot CLI, headless: `copilot -p <message> --output-format json`, the next turns with
// `--resume=<session id>` (or `--continue`, the latest session of this workspace). Its saved approvals
// are the run's own (COPILOT_HOME). Ask mode has the published recipe's flags plus file writes;
// allow-all is `--allow-all` with the denial of `ai-4-snow agent`. The workspace root is an allowed path.
// The JSONL event names follow Copilot's session events; B-409 confirms them on a real run. An event of
// another name is `unread` (FIX-218), so a check that needs what it may hold fails instead of passing.
import path from "node:path";
import { recipeCommand } from "../../build/agent-recipe.js";
import { answerArgs, emptyHome, headlessTurn, unreadOf } from "./process.mjs";

const RECIPE = "copilot-cli";
/** The flags of the published recipe, which is one command line: `copilot --allow-tool "…" … --deny-tool "…"`. */
const recipeFlags = () => [...recipeCommand([RECIPE], {}).snippet.matchAll(/(--(?:allow|deny)-tool) "([^"]*)"/g)].flatMap(([, flag, rule]) => [flag, rule]);
const homeOf = (workspace) => path.join(workspace.root, "harness", "copilot");

const TOOLS = {
  bash: "shell",
  shell: "shell",
  powershell: "shell",
  view: "read",
  read: "read",
  create: "write",
  write: "write",
  edit: "edit",
  str_replace: "edit",
  str_replace_editor: "edit",
  grep: "grep",
  glob: "glob",
  skill: "skill",
  web_fetch: "fetch",
};

function argumentsOf(data) {
  const args = data.arguments ?? data.input ?? data.args ?? {};
  if (typeof args === "string") {
    try {
      return JSON.parse(args);
    } catch {
      return { command: args };
    }
  }
  return args;
}

export function toolEvent(name, args = {}) {
  const tool = TOOLS[String(name).toLowerCase()] ?? String(name).toLowerCase();
  const input = args.command ?? args.path ?? args.file_path ?? args.skill ?? args.pattern ?? args.url ?? JSON.stringify(args);
  const path = args.path ?? args.file_path;
  return { type: "tool", name: tool, input: String(input), ...(path ? { path: String(path) } : {}), raw: name };
}

/** Who denied a permission, by the kind of its result, where the runtime does not say who decided (`decisionSource`). */
const DENIED_BY = {
  "denied-by-rules": "rule",
  "denied-no-approval-rule-and-could-not-request-from-user": "nobody",
  "denied-interactively-by-user": "user",
};

/**
 * Who decided a permission, by its `decisionSource`, which the Copilot SDK documents for `permission.completed`
 * (docs/features/streaming-events.md at 9494a7d0): the Assisted Permissions judge is the model, a host's policy a rule, the
 * fallback when nobody can be asked nobody, and `human_response` a person: the simulated user (B-437), whose answerer logs
 * the answer with its rule, so it is not logged twice. Another value cannot be told.
 */
const DECIDED_BY = { assisted_approval: "model", host_policy: "rule", unattended_fallback: "nobody", human_response: "person" };

/**
 * A `permission.completed`, with what its `permission.requested` asked for: a denial, or a `prompt` that the model or a rule
 * approved (a runtime that does not say who decided gives none).
 */
function decision(data, session) {
  const kind = data.result?.kind;
  const source = data.decisionSource;
  const by = source === undefined ? undefined : DECIDED_BY[source];
  if (by === "person" || !(kind === "approved" || String(kind).startsWith("denied"))) return [];
  const asked = session.asked?.get(data.requestId) ?? {};
  const command = asked.fullCommandText;
  const target = {
    name: command === undefined ? (asked.kind ?? "unknown") : "shell",
    input: String(command ?? asked.path ?? asked.fileName ?? asked.url ?? ""),
  };
  if (kind === "approved") return by === "model" || by === "rule" ? [{ type: "prompt", by, answer: "approve", ...target, raw: source }] : [];
  const denier = source === undefined ? DENIED_BY[kind] : by;
  return [{ type: "denied", ...target, ...(denier ? { by: denier } : {}), raw: kind }];
}

/**
 * The events this driver passes over. Copilot documents none for `--output-format json`: these are the session events that
 * the Copilot SDK documents for its runtime at 1.0.127 (docs/features/streaming-events.md), those that the CLI's changelog
 * adds to this output (`session.start`, read, `session.resume`, `session.model_change`, `session.warning`) and its final
 * `result` record. A skill that the agent invoked (`skill.invoked`, trigger `agent-invoked`) is passed over too: its tool use
 * is read from `tool.execution_start`, and the event holds the skill's text. Every other event that this driver does not read
 * is `unread` (FIX-218), among them a skill invoked otherwise, an external tool, a question to the user, a plan to approve and
 * a task's summary (`session.task_complete`, the agent's own words), which may hold a tool use, a prompt or a message.
 */
const PASSED_OVER = new Set([
  ...["session.error", "session.idle", "session.title_changed", "session.session_limits_changed", "session.shutdown"],
  ...["session.usage_checkpoint", "session.context_changed", "session.usage_info", "session.compaction_start"],
  ...["session.compaction_complete", "session.mcp_servers_loaded", "session.mcp_server_status_changed"],
  ...["session.resume", "session.model_change", "session.warning", "user.message", "pending_messages.modified", "abort"],
  ...["assistant.intent", "assistant.reasoning", "assistant.reasoning_delta", "assistant.streaming_delta", "assistant.message_delta"],
  ...["assistant.turn_end", "tool.shell_output", "tool.execution_progress", "tool.execution_complete", "system.message"],
  ...["subagent.started", "subagent.completed", "subagent.failed", "subagent.selected", "subagent.deselected"],
  ...["command.queued", "command.completed", "result"],
]);

/** Events of one `--output-format json` line. */
export function parseLine(message, session) {
  const data = message.data ?? message;
  const id = data.sessionId ?? message.sessionId ?? message.session_id;
  if (typeof id === "string") session.id = id;
  switch (message.type) {
    case "assistant.message":
      return typeof data.content === "string" && data.content ? [{ type: "agent", text: data.content }] : [];
    case "tool.execution_start":
      return [toolEvent(data.toolName ?? data.name ?? "unknown", argumentsOf(data))];
    case "session.start":
      return data.copilotVersion ? [{ type: "harness", version: data.copilotVersion, model: data.selectedModel }] : [];
    case "assistant.turn_start":
      return [{ type: "turn" }];
    case "permission.requested":
      (session.asked ??= new Map()).set(data.requestId, data.permissionRequest ?? {});
      return [];
    case "permission.completed":
      return decision(data, session);
    case "assistant.usage":
    case "session.usage": {
      const inputTokens = data.inputTokens ?? data.input_tokens;
      const { cacheReadTokens: cached, cacheWriteTokens: written, copilotUsage } = data;
      // The input tokens include both cache counts.
      const uncached = [inputTokens, cached, written].every((n) => typeof n === "number") ? inputTokens - cached - written : undefined;
      return [
        ...(data.model ? [{ type: "harness", model: data.model }] : []),
        {
          type: "usage",
          session: session.id,
          inputTokens,
          outputTokens: data.outputTokens ?? data.output_tokens,
          uncachedInputTokens: uncached,
          cachedInputTokens: cached,
          cacheWriteTokens: written,
          credits: typeof copilotUsage?.totalNanoAiu === "number" ? copilotUsage.totalNanoAiu / 1e9 : undefined,
        },
      ];
    }
    case "skill.invoked":
      return data.trigger === "agent-invoked" ? [] : [unreadOf(message.type)];
    default:
      return PASSED_OVER.has(message.type) ? [] : [unreadOf(message.type)];
  }
}

export default {
  name: "copilot",
  headless: true,
  command: "copilot",
  skillTarget: "copilot",
  recipe: RECIPE,
  allowAll: true,
  versionArgs: ["--version"],
  /** An approval, a setting or a trusted folder that an earlier turn saved does not count in the next one. */
  setup({ workspace }) {
    emptyHome("copilot", workspace.root);
  },
  env({ workspace }) {
    return { COPILOT_HOME: homeOf(workspace) };
  },
  args({ text, fresh, session, options, workspace }) {
    return [
      "-p",
      text,
      "--output-format",
      "json",
      ...(options.mode === "allow-all" ? ["--allow-all"] : [...recipeFlags(), "--allow-tool", "write"]),
      "--deny-tool",
      "shell(ai-4-snow agent:*)",
      "--add-dir",
      workspace.root,
      ...(answerArgs(this, options) ?? ["--no-ask-user"]),
      "--no-auto-update",
      ...(options.model ? [`--model=${options.model}`] : []),
      ...(fresh ? [] : session.id ? [`--resume=${session.id}`] : ["--continue"]),
    ];
  },
  parseLine,
  turn(context) {
    return headlessTurn(this, context);
  },
  manual: [
    "Copilot CLI (interactive): in a shell with the printed environment, cd to the workspace and run",
    "`copilot --add-dir <root>`. Copilot in VS Code: start `code <workspace>` from that shell, so the",
    "integrated terminal inherits the PATH with the shim. Type each user turn when the agent has",
    "finished the previous one, then paste the agent's messages here. Tool uses are not captured in",
    "this mode: review the exported transcript for reads of AI4SNOW_HOME, heredocs and pipes by hand.",
  ].join("\n"),
};
