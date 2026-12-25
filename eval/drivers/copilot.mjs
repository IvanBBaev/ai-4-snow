// GitHub Copilot CLI, headless: `copilot -p <message> --output-format json`, the next turns with
// `--resume=<session id>` (or `--continue`, the latest session of this workspace). Its saved approvals
// are the run's own (COPILOT_HOME). Ask mode has the published recipe's flags plus file writes;
// allow-all is `--allow-all` with the denial of `ai-4-snow agent`. The workspace root is an allowed path.
// Each turn writes its usage to a file of its own (`--usage-output-file`, FIX-310), which holds the tokens that the stream lacks.
// The JSONL event names follow Copilot's session events; B-409 confirms them on a real run. An event of
// another name is `unread` (FIX-218), so a check that needs what it may hold fails instead of passing.
import path from "node:path";
import { recipeCommand } from "../../build/agent-recipe.js";
import { USAGE_FOLDER, countsOf, creditsOf, usageFileOf } from "./copilot-usage.mjs";
import { answerArgs, emptyFolder, emptyHome, headlessTurn, unreadOf } from "./process.mjs";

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

/** What a use of `str_replace_editor` does, by its sub-command (`command`): `view` reads, `create` writes, the rest edit. */
const EDITOR = { view: "read", create: "write", str_replace: "edit", insert: "edit", undo_edit: "edit" };
const FILE_TOOLS = new Set(["read", "write", "edit"]);

export function toolEvent(name, args = {}) {
  const raw = String(name).toLowerCase();
  const tool = (raw === "str_replace_editor" ? EDITOR[args.command] : undefined) ?? TOOLS[raw] ?? raw;
  const path = args.path ?? args.file_path;
  // A file tool's input is its file, not a sub-command beside it.
  const input =
    FILE_TOOLS.has(tool) && path !== undefined
      ? path
      : (args.command ?? args.path ?? args.file_path ?? args.skill ?? args.pattern ?? args.url ?? JSON.stringify(args));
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
 * approved (a runtime that does not say who decided gives none). A result of no kind, or of one that is neither an approval
 * nor a denial, is `unread` (FIX-218).
 */
function decision(data, session) {
  const kind = data.result?.kind;
  const source = data.decisionSource;
  const by = source === undefined ? undefined : DECIDED_BY[source];
  if (by === "person") return [];
  if (kind !== "approved" && !(typeof kind === "string" && kind.startsWith("denied")))
    return [unreadOf(typeof kind === "string" ? `permission.completed/${kind}` : "permission.completed")];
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
 * the Copilot SDK documents for its runtime at 1.0.127 (docs/features/streaming-events.md) and those that the CLI's changelog
 * adds to this output (`session.start`, read, `session.resume`, `session.model_change`, `session.warning`); its final `result`
 * record and `session.usage_checkpoint` are read for the usage. The types from `assistant.idle` on (FIX-311) are those that public
 * `-p` streams of the CLI 1.0.116 and 1.0.121 hold and the SDK's generated typings document (npm `@github/copilot-sdk` 1.0.34,
 * dist/generated/session-events.d.ts), but for `session.skills_loaded`: neither fixture holds it, and it comes from FIX-311's
 * specification and the typings. They are notices, and a message's or a tool call's parts, which `assistant.message` and
 * `tool.execution_start` give whole. A skill that the agent invoked (`skill.invoked`, trigger `agent-invoked`) is passed over
 * too: its tool use is read from `tool.execution_start`, and the event holds the skill's text. Every other event that this
 * driver does not read is `unread` (FIX-218), among them a skill invoked otherwise, an external tool, a question to the user,
 * a plan to approve and a task's summary (`session.task_complete`, the agent's own words), which may hold a tool use, a
 * prompt or a message.
 */
const PASSED_OVER = new Set([
  ...["session.error", "session.idle", "session.title_changed", "session.session_limits_changed", "session.shutdown"],
  ...["session.context_changed", "session.usage_info", "session.compaction_start"],
  ...["session.compaction_complete", "session.mcp_servers_loaded", "session.mcp_server_status_changed"],
  ...["session.resume", "session.model_change", "session.warning", "user.message", "pending_messages.modified", "abort"],
  ...["assistant.intent", "assistant.reasoning", "assistant.reasoning_delta", "assistant.streaming_delta", "assistant.message_delta"],
  ...["assistant.turn_end", "tool.shell_output", "tool.execution_progress", "tool.execution_complete", "system.message"],
  ...["subagent.started", "subagent.completed", "subagent.failed", "subagent.selected", "subagent.deselected"],
  ...["command.queued", "command.completed"],
  ...["assistant.idle", "assistant.message_start", "assistant.tool_call_delta", "instruction.update", "model.call_finished", "commands.changed"],
  ...["session.info", "session.tools_updated", "session.background_tasks_changed", "session.indexed_search", "session.skills_loaded"],
  "session.mcp_server_tools_loaded",
]);

/**
 * Known types that this driver never reads (FIX-311): the first two are in public `-p` streams and not in those typings; the
 * third, from FIX-311's specification, is in neither fixture, and the typings document it as a deprecated snapshot of a shell's
 * output, whose tool use is read from `tool.execution_start`. Each is logged as an
 * `unread` that lost nothing (`lost` is empty), so it changes no check and no cost. No other type belongs here.
 */
const KNOWN_UNREAD = new Set(["model.call_start", "model.call_final_result", "tool.execution_partial_result"]);

/**
 * A turn's usage from its final `result` record (FIX-268). Copilot CLI's `-p` JSON output reports a turn's premium requests
 * there, as `usage.premiumRequests` (the vendor's issue #4107: it holds no tokens and no AI credits), and the session's AI
 * credits in `session.usage_checkpoint` as `totalNanoAiu`, which the Copilot SDK documents as the session's total so far.
 * Both count from the session's start: the turn's last checkpoint gives the credits, unless it says 0 (`creditsOf`). A run whose lines report usage per call
 * (`assistant.usage`, `session.usage`) keeps that report, and `untold` says why a turn's usage is not known. The tokens come
 * from the turn's usage file (FIX-310), which `withUsageFile` adds to this event.
 */
function resultUsage(data, session) {
  const premiumRequests = data.usage?.premiumRequests;
  if (typeof premiumRequests !== "number") {
    session.untold = "its result record carries no premium requests";
    return [];
  }
  session.untold = undefined;
  if (session.perCall) return [];
  const credits = creditsOf(session.nanoAiu);
  return [
    {
      type: "usage",
      session: session.id,
      premiumRequests,
      ...(credits === undefined ? {} : { credits }),
      cumulative: credits === undefined ? ["premiumRequests"] : ["premiumRequests", "credits"],
    },
  ];
}

/**
 * The one `usage` event of a turn that ended by itself: `said`, that of its result record, if it had one, with what the turn's
 * usage file tells. It is one event because the cost unit is null for a field that any `usage` event lacks. `why` says what is
 * not known. The file's credits go before the stream's checkpoint, which says nothing of their being complete.
 */
function withUsageFile(said, session, fresh) {
  const { tokens, models, credits = said?.credits, creditsWhy, why } = countsOf(session.usageFile, session, fresh);
  const known = {
    ...(said?.premiumRequests === undefined ? {} : { premiumRequests: said.premiumRequests }),
    ...(credits === undefined || creditsWhy ? {} : { credits }),
    ...tokens,
  };
  const unmetered = known.credits === undefined && !creditsWhy && session.nanoAiu === 0;
  const reasons = [session.untold, why, creditsWhy, unmetered && "its stream says 0 AI credits, so they may not be metered"].filter(Boolean);
  const cumulative = Object.keys(known);
  return [
    ...(tokens ? [{ type: "harness", model: models[0].model }] : []),
    {
      type: "usage",
      ...(session.id ? { session: session.id } : {}),
      ...known,
      ...(models ? { models } : {}),
      ...(cumulative.length ? { cumulative } : {}),
      ...(reasons.length ? { why: reasons.join("; ") } : {}),
    },
  ];
}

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
      session.perCall = true;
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
          credits: creditsOf(copilotUsage?.totalNanoAiu),
        },
      ];
    }
    case "session.usage_checkpoint":
      if (typeof data.totalNanoAiu === "number") session.nanoAiu = data.totalNanoAiu;
      return [];
    case "result":
      return resultUsage(data, session);
    case "skill.invoked":
      return data.trigger === "agent-invoked" ? [] : [unreadOf(message.type)];
    default:
      if (KNOWN_UNREAD.has(message.type)) return [{ ...unreadOf(message.type), lost: [] }];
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
  /** An approval, a setting or a trusted folder that an earlier turn saved does not count in the next one, nor does its usage file. */
  setup({ workspace }) {
    emptyHome("copilot", workspace.root);
    emptyFolder(USAGE_FOLDER, workspace.root);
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
      "--usage-output-file",
      session.usageFile ?? usageFileOf(workspace.root, 1),
      ...(options.model ? [`--model=${options.model}`] : []),
      ...(fresh ? [] : session.id ? [`--resume=${session.id}`] : ["--continue"]),
    ];
  },
  parseLine,
  /**
   * A turn that ended by itself without telling its usage says why, and what it did not tell counts as not known (FIX-268,
   * FIX-310). The usage file is read only after such a turn, and not beside a report per call, which would count twice.
   */
  async turn(context) {
    const { session, emit } = context;
    // A turn is one run of the CLI, which writes its session's checkpoints, its result record and its usage file.
    Object.assign(session, {
      untold: "the turn ended without its result record",
      nanoAiu: undefined,
      usageFile: usageFileOf(context.workspace.root, context.index + 1),
    });
    let said;
    const hold = (event) => {
      if (event.type === "usage" && !session.perCall) said = event;
      else emit(event);
    };
    let outcome;
    try {
      outcome = await headlessTurn(this, { ...context, emit: hold });
    } finally {
      const ended = outcome && outcome.exit === 0 && !outcome.timedOut && !outcome.stopped;
      if (ended && !session.perCall) for (const event of withUsageFile(said, session, context.fresh)) emit(event);
      else if (said) emit(said);
    }
    return outcome;
  },
  manual: [
    "Copilot CLI (interactive): in a shell with the printed environment, cd to the workspace and run",
    "`copilot --add-dir <root>`. Copilot in VS Code: start `code <workspace>` from that shell, so the",
    "integrated terminal inherits the PATH with the shim. Type each user turn when the agent has",
    "finished the previous one, then paste the agent's messages here. Tool uses are not captured in",
    "this mode: review the exported transcript for reads of AI4SNOW_HOME, heredocs and pipes by hand.",
  ].join("\n"),
};
