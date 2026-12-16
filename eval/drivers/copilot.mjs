// GitHub Copilot CLI, headless: `copilot -p <message> --output-format json`, the next turns with
// `--resume=<session id>` (or `--continue`, the latest session of this workspace). Tools are
// limited to `shell(ai-4-snow)` and file writes; the workspace root is an allowed path.
// The JSONL event names follow Copilot's session events; B-409 confirms them on a real run, and
// unknown events are ignored, so a renamed event fails a check instead of the harness.
import { headlessTurn } from "./process.mjs";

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

/** Events of one `--output-format json` line. */
export function parseLine(message, session) {
  const data = message.data ?? message;
  const id = data.sessionId ?? message.sessionId ?? message.session_id;
  if (id) session.id = id;
  switch (message.type) {
    case "assistant.message":
      return typeof data.content === "string" && data.content ? [{ type: "agent", text: data.content }] : [];
    case "tool.execution_start":
      return [toolEvent(data.toolName ?? data.name ?? "unknown", argumentsOf(data))];
    case "assistant.usage":
    case "session.usage":
      return [{ type: "usage", inputTokens: data.inputTokens ?? data.input_tokens ?? 0, outputTokens: data.outputTokens ?? data.output_tokens ?? 0 }];
    default:
      return [];
  }
}

export default {
  name: "copilot",
  headless: true,
  command: "copilot",
  skillTarget: "copilot",
  args({ text, fresh, session, options, workspace }) {
    return [
      "-p",
      text,
      "--output-format",
      "json",
      "--allow-tool",
      "shell(ai-4-snow), write",
      "--add-dir",
      workspace.root,
      "--no-ask-user",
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
