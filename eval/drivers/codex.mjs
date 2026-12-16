// Codex CLI, headless: `codex exec --json <message>`, the next turns with
// `codex exec --json … resume <thread_id> <message>`. Its rules are the run's own (CODEX_HOME). Ask mode
// has the published recipe as its rules, in the workspace-write sandbox with the workspace root added
// (AI4SNOW_HOME and the log live there); allow-all bypasses approvals and sandbox and keeps one rule,
// which forbids `ai-4-snow agent`: there a prompt rule of the recipe would forbid too. No git repository needed.
import path from "node:path";
import { recipeCommand } from "../../build/agent-recipe.js";
import { deniedBy } from "../lib/session.mjs";
import { emptyHome, headlessTurn, writeHarnessFile } from "./process.mjs";

const RECIPE = "codex";
const homeOf = (workspace) => path.join(workspace.root, "harness", "codex");
const NO_AGENT = `prefix_rule(pattern = ["ai-4-snow", "agent"], decision = "forbidden", justification = "The eval harness runs no agent command.")\n`;

/** The tokens of a turn. The input holds both cache counts, the output the reasoning; a resumed thread counts from its start. */
function usageOf(usage, session) {
  const { input_tokens: inputTokens, cached_input_tokens: cached, cache_write_input_tokens: written, output_tokens: outputTokens } = usage;
  const counted = { inputTokens, outputTokens, cachedInputTokens: cached, cacheWriteTokens: written };
  if ([inputTokens, cached, written].every((n) => typeof n === "number")) counted.uncachedInputTokens = inputTokens - cached - written;
  return { type: "usage", session: session.id, ...counted, cumulative: Object.keys(counted) };
}

/** Events of one `--json` line: agent messages, commands, file changes, MCP calls, usage, the thread id. */
export function parseLine(message, session) {
  if (message.type === "thread.started" && typeof message.thread_id === "string") session.id = message.thread_id;
  if (message.type === "turn.completed") return [usageOf(message.usage ?? {}, session)];
  if (message.type !== "item.completed" && message.type !== "item.started") return [];
  const item = message.item ?? {};
  // A command is logged when it starts (before the shim logs its call); everything else when complete.
  if (item.type === "command_execution") {
    const command = { name: "shell", input: String(item.command ?? ""), raw: item.type };
    if (message.type === "item.started") return [{ type: "tool", ...command }];
    return item.status === "declined" ? [{ type: "denied", ...command, by: deniedBy(RECIPE, command.input) }] : [];
  }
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
  recipe: RECIPE,
  allowAll: true,
  versionArgs: ["--version"],
  setup({ workspace, options }) {
    emptyHome("codex", workspace.root);
    if (options.mode !== "allow-all") writeHarnessFile(workspace.root, "codex/rules/ai-4-snow.rules", recipeCommand([RECIPE], {}).snippet);
    writeHarnessFile(workspace.root, "codex/rules/eval.rules", NO_AGENT);
  },
  env({ workspace }) {
    return { CODEX_HOME: homeOf(workspace) };
  },
  args({ text, session, options, workspace }) {
    const common = [
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--ignore-user-config",
      ...(options.mode === "allow-all" ? ["--dangerously-bypass-approvals-and-sandbox"] : ["--sandbox", "workspace-write", "-c", "approval_policy=on-request"]),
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
