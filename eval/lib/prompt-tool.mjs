// Claude Code's channel to the simulated person (FIX-276): the eval's MCP server (`prompt-server.mjs`) serves the tool that
// `--permission-prompt-tool` names, and its calls reach the answerer over a file channel (`fileChannel`, lib/user.mjs).
// Format: eval/README.md ("Who answers a prompt").
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { personEnv } from "./person.mjs";
import { SERVER, TOOL } from "./prompt-server.mjs";
import { fileChannel } from "./user.mjs";

/** The server's program. */
export const PROMPT_SERVER = path.join(import.meta.dirname, "prompt-server.mjs");
/** The full name of its tool, as `--permission-prompt-tool` takes it. */
export const PROMPT_TOOL = `mcp__${SERVER}__${TOOL}`;

/**
 * Why the server that `argv` starts does not list its tool: it is started with no more of the environment than Node needs,
 * initialized and asked for its tools as Claude Code would, and killed then. Resolves undefined when it lists the tool within
 * `timeoutMs`.
 */
function preflight([command, ...args], timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { env: personEnv(), stdio: "pipe", windowsHide: true });
    } catch (error) {
      return resolve(`did not start: ${error.message}`);
    }
    let stdout = "";
    let stderr = "";
    const end = (why) => {
      clearTimeout(timer);
      child.kill("SIGKILL");
      resolve(why);
    };
    const timer = setTimeout(() => end(`did not list its tool within ${timeoutMs} ms`), timeoutMs);
    const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    child.on("error", (error) => end(`did not start: ${error.message}`));
    child.on("close", (code, signal) => {
      // Its error, or its last word; never Node's banner.
      const lines = stderr
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.startsWith("Node.js v"));
      const said = lines.find((line) => /^\w*Error\b/.test(line)) ?? lines.at(-1);
      end(`ended (${signal ?? `exit code ${code}`}) before it listed its tool${said ? `: ${said}` : ""}`);
    });
    child.stdin.on("error", () => {});
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr = `${stderr}${chunk}`.slice(-2000)));
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
      for (let at = stdout.indexOf("\n"); at !== -1; at = stdout.indexOf("\n")) {
        const line = stdout.slice(0, at);
        stdout = stdout.slice(at + 1);
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          return end("printed a line that is not JSON-RPC");
        }
        if (message?.id === 1 && message.error) return end(`refused initialize: ${message.error.message}`);
        if (message?.id === 1) {
          send({ method: "notifications/initialized" });
          send({ id: 2, method: "tools/list", params: {} });
        }
        if (message?.id === 2) return end(message.result?.tools?.some((tool) => tool?.name === TOOL) ? undefined : `does not list ${TOOL}`);
      }
    });
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: SERVER, version: "1.0.0" } } });
  });
}

/** Removes the channel's folder. One that stays is named and ends nothing, as a run's folder that stays. */
function remove(folder) {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  } catch (error) {
    process.stderr.write(`the folder of a prompt channel stays: ${error.message}\n`);
  }
}

/**
 * The channel over which Claude Code's permission prompts reach the answerer. In a folder of its own in the system's temporary
 * folder, outside the run's, it writes the MCP configuration that starts `server` (its argv; the eval's own server by default)
 * with the channel's folder, and checks that the server lists its tool within `timeoutMs`. `args("claude")` are the flags
 * that name both; `serve` is the file channel's, with each prompt's target through `normalize`; `close()` removes the folder.
 * A server that fails the check leaves no folder, and the channel has no flags and says `why`.
 */
export async function promptToolChannel({ server = [process.execPath, PROMPT_SERVER], normalize = (target) => target, timeoutMs = 10_000 } = {}) {
  let folder;
  let why;
  try {
    folder = mkdtempSync(path.join(tmpdir(), "ai4snow-prompts-"));
    const dir = path.join(folder, "channel");
    const config = path.join(folder, "mcp.json");
    const channel = fileChannel(dir);
    const settings = JSON.stringify({ mcpServers: { [SERVER]: { type: "stdio", command: server[0], args: [...server.slice(1), dir] } } });
    writeFileSync(config, settings);
    why = await preflight([...server, dir], timeoutMs);
    if (why === undefined)
      return {
        args: (name) => (name === "claude" ? ["--mcp-config", config, "--permission-prompt-tool", PROMPT_TOOL] : undefined),
        serve(answerer, turn) {
          // Each turn's harness reads the configuration anew: it is written again, so one changed meanwhile starts nothing else.
          mkdirSync(dir, { recursive: true });
          writeFileSync(config, settings);
          return channel.serve({ answer: (target, at) => answerer.answer(normalize(target), at) }, turn);
        },
        close: () => remove(folder),
        why: undefined,
      };
  } catch (error) {
    why = `could not be set up: ${error.message}`;
  }
  if (folder !== undefined) remove(folder);
  return { args: () => undefined, why: `the prompt server ${why}` };
}
