// Codex CLI, headless: `codex exec --json <message>`, the next turns with
// `codex exec --json … resume <thread_id> <message>`. The sandbox is workspace-write with the
// workspace root added (AI4SNOW_HOME and the log live there), no git repository needed.
import { headlessTurn } from "./process.mjs";

/** Events of one `--json` line: agent messages, commands, file changes, MCP calls, usage, the thread id. */
export function parseLine(message, session) {
  if (message.type === "thread.started" && message.thread_id) session.id = message.thread_id;
  if (message.type === "turn.completed") {
    const usage = message.usage ?? {};
    return [{ type: "usage", inputTokens: usage.input_tokens ?? 0, outputTokens: (usage.output_tokens ?? 0) + (usage.reasoning_output_tokens ?? 0) }];
  }
  if (message.type !== "item.completed" && message.type !== "item.started") return [];
  const item = message.item ?? {};
  // A command is logged when it starts (before the shim logs its call); everything else when complete.
  if (item.type === "command_execution")
    return message.type === "item.started" ? [{ type: "tool", name: "shell", input: String(item.command ?? ""), raw: item.type }] : [];
  if (message.type !== "item.completed") return [];
  if (item.type === "agent_message" && item.text) return [{ type: "agent", text: item.text }];
  if (item.type === "file_change")
    return (item.changes ?? []).map((change) => ({
      type: "tool",
      name: change.kind === "add" ? "write" : "edit",
      input: String(change.path ?? ""),
      raw: item.type,
    }));
  if (item.type === "mcp_tool_call") return [{ type: "tool", name: "mcp", input: `${item.server ?? ""} ${item.tool ?? ""}`.trim(), raw: item.type }];
  if (item.type === "web_search") return [{ type: "tool", name: "search", input: String(item.query ?? ""), raw: item.type }];
  return [];
}

export default {
  name: "codex",
  headless: true,
  command: "codex",
  skillTarget: "agents",
  args({ text, session, options, workspace }) {
    const common = [
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--sandbox",
      "workspace-write",
      "--add-dir",
      workspace.root,
      ...(options.model ? ["--model", options.model] : []),
    ];
    return session.id ? [...common, "resume", session.id, text] : [...common, text];
  },
  parseLine,
  turn(context) {
    return headlessTurn(this, context);
  },
  manual: [
    "Codex CLI (interactive): in a shell with the printed environment, cd to the workspace and run",
    "`codex --sandbox workspace-write --add-dir <root>`. Type each user turn when the agent has",
    "finished the previous one, then paste the agent's messages here. Tool uses are not captured in",
    "this mode: review the session log for reads of AI4SNOW_HOME, heredocs and pipes by hand.",
  ].join("\n"),
};
