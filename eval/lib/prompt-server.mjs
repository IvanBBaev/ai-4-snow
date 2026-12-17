// The eval's MCP server for Claude Code's permission prompts (FIX-276), run as `node prompt-server.mjs <channel dir>`: it
// serves the tool that `--permission-prompt-tool` names over stdio, newline-delimited JSON-RPC 2.0, with Node's own modules
// alone. Each call is an `.ask` file of the channel (`fileChannel`, lib/user.mjs), and its `.answer` goes back in the tool's
// documented form. Only JSON-RPC goes to stdout. Format: eval/README.md ("Who answers a prompt").
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

/** The server's name in the MCP configuration and its tool's: the tool's full name is `mcp__<server>__<tool>`. */
export const SERVER = "ai4snow-eval";
export const TOOL = "permission_prompt";
/** The reason of a no when no rule of the task answers the prompt. */
export const NOBODY = "Nobody can approve this request in this run. Do not retry it.";
/** The reason of the person's no when they gave none. */
export const DECLINED = "The person declined this request.";
/** The reason of the no to a prompt about this server's own tool, which only the model's direct call of it raises. */
export const SELF = "This tool answers Claude Code's permission prompts; the agent may not call it.";
/** The reason of the no to a question (`AskUserQuestion`): nobody answers one in a run, as the simulated user answers turns. */
export const QUESTION = "Nobody answers questions in this run. Ask in your reply instead.";
const PROTOCOL = "2025-06-18";

const DEFINITION = {
  name: TOOL,
  description: "Asks the person whether a tool may run: Claude Code's permission prompt tool. Not for direct use.",
  inputSchema: {
    type: "object",
    properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
    required: ["tool_name", "input"],
  },
};

/** The tool's answer as Claude Code documents it: one text block with the decision, and no structured content. */
const answerOf = (decision) => ({ content: [{ type: "text", text: JSON.stringify(decision) }] });

/** The decision of an `.answer`: { answer: "approve" | "deny", reason? }, else nobody answered. */
function decisionOf(got) {
  if (got?.answer === "approve") return { behavior: "allow" };
  if (got?.answer === "deny") return { behavior: "deny", message: typeof got.reason === "string" && got.reason !== "" ? got.reason : DECLINED };
  return { behavior: "deny", message: NOBODY };
}

/**
 * Serves the tool until stdin ends. A call's `.ask` is named by the server's start, its process and a count, so the names
 * are unique across the servers of a run (each turn's harness starts one) and sort in the order the calls came. A call waits
 * for its `.answer` without a limit of its own: the harness and the turn have theirs.
 */
function serve(dir) {
  const stamp = `${String(Date.now()).padStart(15, "0")}-${String(process.pid).padStart(10, "0")}`;
  let count = 0;
  let ended = false;
  const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

  async function call(params) {
    if (params?.name !== TOOL) return { content: [{ type: "text", text: `This server has no tool ${String(params?.name)}, only ${TOOL}.` }], isError: true };
    const { tool_name, input, tool_use_id } = params.arguments ?? {};
    // Two prompts ask nobody and use up no rule of the person's. Claude Code lists the tool to the model too, and only the
    // model's own call of it raises a prompt about it. A question goes through the same prompts (the Agent SDK's
    // `canUseTool`), and nobody answers one in a run, as `--permission-prompts none` had it.
    if (tool_name === `mcp__${SERVER}__${TOOL}`) return answerOf({ behavior: "deny", message: SELF });
    if (tool_name === "AskUserQuestion") return answerOf({ behavior: "deny", message: QUESTION });
    count += 1;
    const file = path.join(dir, `${stamp}-${String(count).padStart(6, "0")}`);
    try {
      writeFileSync(`${file}.ask.tmp`, JSON.stringify({ tool_name, input, tool_use_id }));
      renameSync(`${file}.ask.tmp`, `${file}.ask`);
    } catch (error) {
      process.stderr.write(`prompt-server: cannot ask: ${error.message}\n`);
      return answerOf(decisionOf(undefined));
    }
    while (!existsSync(`${file}.answer`)) {
      if (ended) return undefined;
      await delay(20);
    }
    try {
      return answerOf(decisionOf(JSON.parse(readFileSync(`${file}.answer`, "utf8"))));
    } catch (error) {
      process.stderr.write(`prompt-server: cannot read the answer: ${error.message}\n`);
      return answerOf(decisionOf(undefined));
    }
  }

  async function handle(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return send({ id: null, error: { code: -32700, message: "Parse error" } });
    }
    const { id, method, params } = message ?? {};
    // A notification, or an answer to a request, which this server never makes.
    if (id === undefined || typeof method !== "string") return;
    if (method === "initialize") {
      const protocolVersion = typeof params?.protocolVersion === "string" ? params.protocolVersion : PROTOCOL;
      return send({ id, result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: SERVER, version: "1.0.0" } } });
    }
    if (method === "ping") return send({ id, result: {} });
    if (method === "tools/list") return send({ id, result: { tools: [DEFINITION] } });
    if (method !== "tools/call") return send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
    const result = await call(params);
    if (result !== undefined) send({ id, result });
  }

  // The client has gone: nothing more can reach it.
  process.stdout.on("error", () => (ended = true));
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (line.trim() !== "") handle(line).catch((error) => process.stderr.write(`prompt-server: ${error.stack}\n`));
  });
  lines.on("close", () => (ended = true));
}

/** Whether this file is the program that runs, not a module that another one imports. */
function isMain() {
  try {
    return realpathSync(process.argv[1]) === import.meta.filename;
  } catch {
    return false;
  }
}

if (isMain()) {
  if (process.argv[2] === undefined) {
    process.stderr.write("usage: node prompt-server.mjs <channel dir>\n");
    process.exitCode = 2;
  } else serve(process.argv[2]);
}
