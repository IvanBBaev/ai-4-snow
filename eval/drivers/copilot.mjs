// GitHub Copilot CLI, headless: `copilot -p <message> --output-format json`, the next turns with
// `--resume=<session id>` (or `--continue`, the latest session of this workspace). Its saved approvals
// are the run's own (COPILOT_HOME). Ask mode has the published recipe's flags plus file writes;
// allow-all is `--allow-all` with the denial of `ai-4-snow agent`. The workspace root is an allowed path.
// The JSONL event names follow Copilot's session events; B-409 confirms them on a real run, and
// unknown events are ignored, so a renamed event fails a check instead of the harness.
import path from "node:path";
import { recipeCommand } from "../../build/agent-recipe.js";
import { answerArgs, emptyHome, headlessTurn } from "./process.mjs";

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

/** Who denied a permission, by the kind of its result; another kind has no side in the log. */
const DENIED_BY = {
  "denied-by-rules": "rule",
  "denied-no-approval-rule-and-could-not-request-from-user": "nobody",
  "denied-interactively-by-user": "user",
};

/** A `permission.completed` that denied, with what its `permission.requested` asked for. */
function denial(data, session) {
  const kind = data.result?.kind;
  if (!String(kind).startsWith("denied")) return [];
  const asked = session.asked?.get(data.requestId) ?? {};
  const command = asked.fullCommandText;
  const input = String(command ?? asked.path ?? asked.fileName ?? asked.url ?? "");
  const by = DENIED_BY[kind];
  return [{ type: "denied", name: command === undefined ? (asked.kind ?? "unknown") : "shell", input, ...(by ? { by } : {}), raw: kind }];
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
      return denial(data, session);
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
    default:
      return [];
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
