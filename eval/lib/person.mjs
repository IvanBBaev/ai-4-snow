// Person actions (B-437): a command that the simulated user runs as the person, in a process of its own that the agent does
// not share. That process calls the built CLI's `main(argv, io, deps)`, and its seams (the task's mocks, the CLI's home, its
// working folder) come in `deps`, sent over IPC alone: no variable, flag or file that the agent's process can read carries
// them. The action's argv, input and output stay in this process's memory; the log gets a `person` event with the action's
// name and its exit code. Format: eval/README.md ("Tasks", "The log").
import { fork } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appendEvent } from "./log.mjs";

const RUNNER = fileURLToPath(new URL("./person-run.mjs", import.meta.url));
/** The built CLI, whose `main` the person's process calls. */
export const CLI_MODULE = fileURLToPath(new URL("../../build/cli.js", import.meta.url));
/** How long a person's command may take. */
const LIMIT_MS = 60_000;

/** The variables Node needs to start a process: none of the eval's, the CLI's or the agent's. */
const KEPT = /^(PATH|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|PATHEXT|TEMP|TMP|TMPDIR)$/i;
/** The environment of a process that its starter stops: it writes no coverage file (CHORE-015; `undefined`, as Node adds the variable where it is missing). */
export const personEnv = (env = process.env) => ({ ...Object.fromEntries(Object.entries(env).filter(([key]) => KEPT.test(key))), NODE_V8_COVERAGE: undefined });

/**
 * Runs `person.argv` (its stdin: `person.stdin`) as the person, with the task's mocks and the profiles of the workspace's CLI
 * home. Its working folder and its data (history, knowledge, files it writes out: `AI4SNOW_DATA`) are a folder of its own in
 * the system's temporary folder, outside the run's folder, which the agent's file tools reach, and it is removed when the
 * action has ended. Resolves { exit, stdout, stderr } to the caller alone and logs { type: "person", ts, rule, turn, action,
 * exit }. `cli`: the module whose `main` the process calls (a test's stand-in).
 */
export function runPerson(person, { workspace, rule, turn, cli = CLI_MODULE, limitMs = LIMIT_MS }) {
  const cwd = mkdtempSync(path.join(tmpdir(), "ai4snow-person-"));
  const message = {
    cli: pathToFileURL(cli).href,
    argv: person.argv,
    stdin: person.stdin,
    env: { AI4SNOW_HOME: workspace.home, AI4SNOW_DATA: path.join(cwd, "data") },
    cwd,
    mock: JSON.parse(readFileSync(workspace.mock, "utf8")),
    baseDir: path.dirname(workspace.mock),
  };
  const child = fork(RUNNER, [], { cwd, env: personEnv(), execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const done = new Promise((resolve, reject) => {
    let result;
    const timer = setTimeout(() => child.kill("SIGKILL"), limitMs);
    child.once("message", (value) => {
      result = value;
      child.kill();
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      if (!result) return reject(new Error(`the person's process for "${person.action}" ended without an answer (${signal ?? `exit ${code}`})`));
      appendEvent(workspace.log, { type: "person", ts: new Date().toISOString(), ...(rule ? { rule } : {}), turn, action: person.action, exit: result.exit });
      resolve(result);
    });
    child.send(message);
  });
  // Whatever the action did, its folder goes with it: nothing of its run stays behind.
  return done.finally(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));
}
