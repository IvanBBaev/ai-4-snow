// The shared parts of the headless drivers' tests (test/eval/drivers*.test.js, B-418): the stand-in program in place of a
// harness and a run with it, the task of two turns, an account without profiles, and the recipes that `agent recipe` prints.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { DRIVERS, runTask } from "../../eval/drivers/index.mjs";
import { readLog } from "../../eval/lib/log.mjs";
import { NOBODY } from "../../eval/lib/prompt-server.mjs";
import { runCli } from "./cli.mjs";
import "./no-child-coverage.mjs";
import { tempDir } from "./tmp.mjs";

export const HEADLESS = ["claude", "codex", "copilot"];
const AGENT_OF = { claude: "claude-code", codex: "codex", copilot: "copilot-cli" };
export const snippetOf = async (name) => (await runCli(["agent", "recipe", AGENT_OF[name]])).json.snippet;

/** The value of every credential that a test plants in the evaluator's environment: none is a secret. */
export const PLANTED = "planted-not-a-secret";

/**
 * A program in place of a harness: it writes down what it got (of the environment some values, and the names of the
 * variables that hold PLANTED) and plays the next turn of `script.json`: lines to print, { cli: argv },
 * { write: [<variable or ".">, file, text] }, { run: JavaScript }, { exit: code }, { ask: { name, input }, then: { <answer>:
 * [lines] } }, which asks the simulated user over the channel that `--answer-channel <dir>` names (B-437) and prints the
 * lines given for its answer (`approve`, `deny`, or `none` when nobody answers), or { prompt: { tool_name, input }, then },
 * which asks as Claude Code does (FIX-276): it calls the tool that `--permission-prompt-tool` names on the server that
 * `--mcp-config` starts, which it starts at its first prompt and ends with its turn, prints the tool's answer as the text of
 * an assistant message and then the lines given for it (`none`: the server's no for nobody).
 */
const PROGRAM = `
import { spawn, spawnSync } from "node:child_process";
import fs, { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
const here = import.meta.dirname;
const { version, turns } = JSON.parse(readFileSync(path.join(here, "script.json"), "utf8"));
const argv = process.argv.slice(2);
async function connect() {
  const [, name, tool] = /^mcp__(.+?)__(.+)$/.exec(argv[argv.indexOf("--permission-prompt-tool") + 1]);
  const { command, args = [] } = JSON.parse(readFileSync(argv[argv.indexOf("--mcp-config") + 1], "utf8")).mcpServers[name];
  const server = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
  const ended = new Promise((resolve) => server.on("exit", resolve));
  const waiting = new Map();
  let buffer = "";
  server.stdout.setEncoding("utf8").on("data", (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\\n"); at !== -1; at = buffer.indexOf("\\n")) {
      const message = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      waiting.get(message.id)?.(message);
    }
  });
  let id = 0;
  const write = (message) => server.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      waiting.set(++id, resolve);
      write({ id, method, params });
      setTimeout(() => reject(new Error(method + " got no answer")), 10000).unref();
    });
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stand-in", version } });
  write({ method: "notifications/initialized" });
  const { result } = await request("tools/list", {});
  if (!result.tools.some((listed) => listed.name === tool)) throw new Error("no tool " + tool);
  return { call: (input) => request("tools/call", { name: tool, arguments: input }), end: () => (server.stdin.end(), ended) };
}
if (argv.includes("--version")) {
  console.log(version);
} else {
  const received = path.join(here, "received.jsonl");
  const turn = existsSync(received) ? readFileSync(received, "utf8").trim().split("\\n").length : 0;
  const { HOME, USERPROFILE, CODEX_HOME, COPILOT_HOME, COPILOT_ALLOW_ALL, COPILOT_ASSISTED_APPROVAL, CLAUDE_CONFIG_DIR, XDG_CONFIG_HOME } = process.env;
  const env = { HOME, USERPROFILE, CODEX_HOME, COPILOT_HOME, COPILOT_ALLOW_ALL, COPILOT_ASSISTED_APPROVAL, CLAUDE_CONFIG_DIR, XDG_CONFIG_HOME };
  const planted = Object.keys(process.env).filter((key) => process.env[key] === ${JSON.stringify(PLANTED)}).sort();
  const settings = argv.includes("--settings") ? readFileSync(argv[argv.indexOf("--settings") + 1], "utf8") : undefined;
  const dir = path.join(CODEX_HOME ?? here, "rules");
  const rules = existsSync(dir) ? Object.fromEntries(readdirSync(dir).map((name) => [name, readFileSync(path.join(dir, name), "utf8")])) : {};
  const home = CODEX_HOME ?? COPILOT_HOME;
  const held = home && existsSync(home) ? readdirSync(home).sort() : [];
  appendFileSync(received, JSON.stringify({ argv, env, planted, settings, rules, held }) + "\\n");
  let mcp;
  let prompted = 0;
  for (const step of turns[turn] ?? []) {
    if (step.cli) spawnSync("ai-4-snow", step.cli, { shell: process.platform === "win32" });
    else if (step.exit) process.exitCode = step.exit;
    else if (step.run) new Function("fs", "path", "spawn", "root", "spawnSync", step.run)(fs, path, spawn, path.dirname(process.cwd()), spawnSync);
    else if (step.ask) {
      const dir = argv[argv.indexOf("--answer-channel") + 1];
      const n = readdirSync(dir).filter((name) => name.endsWith(".ask")).length;
      writeFileSync(path.join(dir, n + ".tmp"), JSON.stringify(step.ask));
      renameSync(path.join(dir, n + ".tmp"), path.join(dir, n + ".ask"));
      const answer = path.join(dir, n + ".answer");
      for (const until = Date.now() + 10000; !existsSync(answer) && Date.now() < until; ) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      const got = existsSync(answer) ? JSON.parse(readFileSync(answer, "utf8")) : { answer: null };
      for (const line of step.then?.[got.answer ?? "none"] ?? []) console.log(JSON.stringify(line));
    }
    else if (step.prompt) {
      mcp ??= await connect();
      const { result } = await mcp.call({ ...step.prompt, tool_use_id: "toolu_" + ++prompted });
      const text = result.content[0].text;
      console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } }));
      const { behavior, message } = JSON.parse(text);
      const got = behavior === "allow" ? "approve" : message === ${JSON.stringify(NOBODY)} ? "none" : "deny";
      for (const line of step.then?.[got] ?? []) console.log(JSON.stringify(line));
    }
    else if (step.write) {
      const [base, file, text] = step.write;
      const target = path.join(process.env[base] ?? base, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    else console.log(JSON.stringify(step));
  }
  if (mcp) await mcp.end();
}
`;

export function standIn({ turns = [], version = "0.0.0" } = {}) {
  const dir = tempDir("ai4snow-stand-in-");
  writeFileSync(path.join(dir, "harness.mjs"), PROGRAM);
  writeFileSync(path.join(dir, "script.json"), JSON.stringify({ turns, version }));
  return { command: [process.execPath, path.join(dir, "harness.mjs")], received: () => readLog(path.join(dir, "received.jsonl")) };
}

export const DEV = { dev: { host: "example-dev.service-now.com", mock: { mode: "glide" } } };
export const TASK = {
  id: "X1",
  title: "two turns",
  prompt: "Go.",
  user: { turns: [{ rule: "yes", text: "On." }] },
  setup: { instances: DEV, files: { "q.js": "return 1;" } },
  checks: [],
};
export const HOME = tempDir("ai4snow-account-");
/** An account without profiles, so no test looks at the folders of the one it runs on. */
export const account = () => ({ env: {}, homes: () => [HOME] });

export async function play(name, { mode, turns, version, driver = DRIVERS[name], task = TASK, ...options } = {}) {
  const program = standIn({ turns, version });
  const root = tempDir("ai4snow-mode-");
  const result = await runTask(task, { driver, root, options: { ...(mode ? { mode } : {}), account: account(), command: program.command, ...options } });
  return { root, result, received: program.received(), events: readLog(result.workspace.log) };
}
