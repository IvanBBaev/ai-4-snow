// The shared parts of the headless drivers' tests (test/eval/drivers*.test.js, B-418): the stand-in program in place of a
// harness and a run with it, the task of two turns, an account without profiles, and the recipes that `agent recipe` prints.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { DRIVERS, runTask } from "../../eval/drivers/index.mjs";
import { readLog } from "../../eval/lib/log.mjs";
import { runCli } from "./cli.mjs";
import { tempDir } from "./tmp.mjs";

export const HEADLESS = ["claude", "codex", "copilot"];
const AGENT_OF = { claude: "claude-code", codex: "codex", copilot: "copilot-cli" };
export const snippetOf = async (name) => (await runCli(["agent", "recipe", AGENT_OF[name]])).json.snippet;

/** The value of every credential that a test plants in the evaluator's environment: none is a secret. */
export const PLANTED = "planted-not-a-secret";

/**
 * A program in place of a harness: it writes down what it got (of the environment some values, and the names of the
 * variables that hold PLANTED) and plays the next turn of `script.json`: lines to print, { cli: argv },
 * { write: [<variable or ".">, file, text] }, { run: JavaScript } or { exit: code }.
 */
const PROGRAM = `
import { spawn, spawnSync } from "node:child_process";
import fs, { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
const here = import.meta.dirname;
const { version, turns } = JSON.parse(readFileSync(path.join(here, "script.json"), "utf8"));
const argv = process.argv.slice(2);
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
  for (const step of turns[turn] ?? []) {
    if (step.cli) spawnSync("ai-4-snow", step.cli, { shell: process.platform === "win32" });
    else if (step.exit) process.exitCode = step.exit;
    else if (step.run) new Function("fs", "path", "spawn", "root", step.run)(fs, path, spawn, path.dirname(process.cwd()));
    else if (step.write) {
      const [base, file, text] = step.write;
      const target = path.join(process.env[base] ?? base, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    else console.log(JSON.stringify(step));
  }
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
  replies: [{ text: "On." }],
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
