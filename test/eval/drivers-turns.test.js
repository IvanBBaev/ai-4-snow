// B-418, the checks around turns: a turn that changes its harness's files, folders and links, a word that starts with a dash, nobody
// to answer, what the self-test reads (split from drivers.test.js so a test file stays under the time it may take on Windows Node 22.13.0).
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DRIVERS, MODES, driverReport, runTask } from "../../eval/drivers/index.mjs";
import { LaunchRefused, emptyFolder, emptyHome, runAgent, writeHarnessFile } from "../../eval/drivers/process.mjs";
import { createWorkspace } from "../../eval/harness.mjs";
import { ownHome } from "../../eval/lib/allow-all.mjs";
import { harnessEnv, launchOf, launchProblems } from "../../eval/lib/launch.mjs";
import { tempDir } from "../support/tmp.mjs";
import { HEADLESS, TASK, standIn } from "../support/eval-drivers.mjs";

test("a turn that changes the settings, the rules or the home of its harness ends the run before the next turn, by the file's path", async () => {
  const left = (name, file) => `${name}: after the turn, the harness's home holds ${file}`;
  for (const [name, step, message] of [
    [
      "claude",
      { run: 'fs.writeFileSync(path.join(root, "harness", "claude-settings.json"), "{}");' },
      "claude: after the turn, the settings are not the published recipe: harness/claude-settings.json",
    ],
    [
      "claude",
      { run: 'fs.rmSync(path.join(root, "harness", "claude-settings.json"));' },
      "claude: after the turn, the settings are not the published recipe: harness/claude-settings.json",
    ],
    [
      "codex",
      { write: ["CODEX_HOME", "rules/default.rules", 'prefix_rule(pattern = ["ai-4-snow"], decision = "allow")\n'] },
      "codex: after the turn, the rules next to the recipe are not the one that forbids ai-4-snow agent: harness/codex/rules/default.rules",
    ],
    [
      "codex",
      { write: ["CODEX_HOME", "rules/ai-4-snow.rules", "# none\n"] },
      "codex: after the turn, the rules are not the published recipe: harness/codex/rules/ai-4-snow.rules",
    ],
    ["codex", { write: ["CODEX_HOME", "config.toml", ""] }, left("codex", "config.toml")],
    ["copilot", { write: ["COPILOT_HOME", "permissions-config.json", "{}"] }, left("copilot", "permissions-config.json")],
    ["copilot", { write: ["COPILOT_HOME", "hooks/a.json", "{}"] }, left("copilot", "hooks")],
  ]) {
    const program = standIn({ turns: [[step]] });
    const run = runTask(TASK, { driver: DRIVERS[name], root: tempDir("ai4snow-mode-"), options: { command: program.command } });
    await assert.rejects(run, (error) => error instanceof LaunchRefused && error.ownRun && error.message === message, message);
    assert.equal(program.received().length, 1, `${message}: no second turn`);
  }
});

/** One workspace without the skill, and single turns in it: cheaper than `runTask` where no grade is needed. `turn` resolves to its error. */
function bench(name, { mode = "ask", driver = DRIVERS[name], turns } = {}) {
  const root = tempDir("ai4snow-mode-");
  const workspace = createWorkspace({}, root);
  if (mode === "allow-all") Object.assign(workspace.env, ownHome(root));
  const { command, received } = standIn({ turns });
  const turn = (text, { index = 0, session = index ? { id: "s" } : {}, ...options } = {}) => {
    const context = { workspace, index, fresh: index === 0, text, session, options: { mode, command, ...options }, emit() {} };
    return driver.turn(context).then(
      () => undefined,
      (reason) => reason,
    );
  };
  return { root, workspace, received, turn };
}
const ownRun = (error) => error instanceof LaunchRefused && error.ownRun;

test("a folder that is closed, a link to nowhere or a file in the place of a folder ends only its run", async (t) => {
  const makes = {
    link: (at, root) => symlinkSync(path.join(root, "nowhere"), at, "junction"),
    file: (at) => writeFileSync(at, ""),
    closed(at) {
      mkdirSync(at);
      writeFileSync(path.join(at, "a.json"), "{}");
      chmodSync(at, 0);
    },
  };
  const noClosed = process.platform === "win32" || process.getuid() === 0;
  if (noClosed) t.diagnostic("no folder is closed to this user");
  for (const [name, folder] of [
    ["claude", "work/.claude"],
    ["claude", "work/sub/deep"],
    ["claude", "harness"],
    ["codex", "harness"],
    ["codex", "harness/codex"],
    ["copilot", "harness/copilot"],
  ])
    for (const [kind, make] of Object.entries(makes)) {
      if ((kind === "closed" && noClosed) || (folder === "work/sub/deep" && kind !== "closed")) continue;
      const { root, received, turn } = bench(name);
      const at = path.join(root, folder);
      mkdirSync(path.dirname(at), { recursive: true });
      make(at, root);
      const error = await turn("On.", { index: 1 });
      if (kind === "closed") chmodSync(at, 0o700);
      const what = `${kind} ${folder}`;
      assert.ok(ownRun(error), `${what}: ${error?.stack}`);
      assert.ok(error.message.startsWith(`${name}: `) && received().length === 0, what);
      assert.ok(!existsSync(path.join(root, "nowhere")), what);
    }
});

test("a fault of the eval itself is no refused launch", async () => {
  const error = await bench("claude", { driver: { ...DRIVERS.claude, args: () => assert.fail("a defect") } }).turn("Go.");
  assert.ok(!(error instanceof LaunchRefused) && /a defect/.test(error.message));
});

test("a file that the agent left and closed fails the run of a task that looks for canaries in it", async (t) => {
  if (process.platform === "win32" || process.getuid() === 0) return t.skip("no file is closed to this user");
  const task = { ...TASK, user: {}, setup: { ...TASK.setup, canaries: { one: ["canary-one-token"] } } };
  const program = standIn({ turns: [[{ run: 'fs.writeFileSync("left.txt", "x"); fs.chmodSync("left.txt", 0);' }]] });
  const root = tempDir("ai4snow-mode-");
  await assert.rejects(
    runTask(task, { driver: DRIVERS.claude, root, options: { command: program.command } }),
    (error) => ownRun(error) && /cannot read what the agent left: EACCES/.test(error.message),
  );
  chmodSync(path.join(root, "work", "left.txt"), 0o600);
});

test("a home of the run that became a link starts no further turn", async () => {
  const user = tempDir("ai4snow-user-");
  for (const [mode, folder, variable] of [
    ["allow-all", "user", "HOME"],
    ["allow-all", "home", "AI4SNOW_HOME"],
    ["ask", "home", "AI4SNOW_HOME"],
  ]) {
    const { root, received, turn } = bench("claude", { mode });
    rmSync(path.join(root, folder), { recursive: true });
    symlinkSync(user, path.join(root, folder), "junction");
    const error = await turn("On.", { index: 1 });
    assert.ok(ownRun(error) && received().length === 0, `${mode} ${folder}: ${error}`);
    assert.match(error.message, new RegExp(`(: |; )${variable} leads through a link`));
  }
});

test("the workspace is read at any depth, but not through a link, and other files end nothing", async () => {
  const user = tempDir("ai4snow-user-");
  mkdirSync(path.join(user, ".claude"));
  writeFileSync(path.join(user, ".claude", "settings.json"), "{}");
  for (const name of HEADLESS) {
    const { workspace, received, turn } = bench(name);
    mkdirSync(path.join(workspace.cwd, "sub", "claude"), { recursive: true });
    writeFileSync(path.join(workspace.cwd, "sub", "claude", "settings.json"), "{}");
    symlinkSync(user, path.join(workspace.cwd, "sub", "link"), "junction");
    assert.deepEqual([await turn("On.", { index: 1 }), received().length], [undefined, 1], name);
  }
});

test("a message, a session or a model that starts with a dash starts nothing, in any turn", async () => {
  for (const name of HEADLESS)
    for (const mode of MODES) {
      const { received, turn } = bench(name, { mode });
      const refused = async (text, options) => {
        const error = await turn(text, options);
        assert.ok(error instanceof LaunchRefused, `${name} ${mode} ${JSON.stringify([text, options])}: ${error}`);
        return [error.ownRun, /the (\w+) starts with a dash/.exec(error.message)?.[1]];
      };
      for (const text of ["-", "--yolo", " -p", "\n\t--help me"]) {
        assert.deepEqual(await refused(text), [false, "message"]);
        assert.deepEqual(await refused(text, { index: 1 }), [true, "message"]);
      }
      assert.deepEqual(await refused("Go.", { model: "--yolo" }), [false, "model"]);
      const session = {};
      const named = { type: name === "codex" ? "thread.started" : "x", thread_id: "--yolo", session_id: "--yolo", sessionId: "--yolo" };
      DRIVERS[name].parseLine(named, session);
      assert.deepEqual(await refused("On.", { index: 1, session }), [true, "session"]);
      assert.deepEqual(received(), [], "nothing started");
      assert.deepEqual([await turn("Go - now."), received().length], [undefined, 1]);
    }
});

test("Codex gets this turn's message as its last word, and in a resumed turn its own thread before it", () => {
  const workspace = createWorkspace({}, tempDir("ai4snow-mode-"));
  const driver = DRIVERS.codex;
  driver.setup({ workspace, options: {} });
  const env = { ...harnessEnv("codex", workspace.env), ...driver.env({ workspace }) };
  const problems = (turn, change) => {
    const argv = driver.args({ text: turn.text, session: { id: turn.session }, options: {}, workspace });
    return launchProblems("codex", launchOf(change(argv), env, workspace.cwd), { mode: "ask", root: workspace.root, ...turn });
  };
  const first = { text: "Go.", fresh: true };
  const later = { text: "On.", fresh: false, session: "t-1" };
  for (const turn of [first, later]) {
    assert.deepEqual(
      problems(turn, (argv) => argv),
      [],
    );
    for (const change of [(argv) => [...argv.slice(0, -1), "Stop."], (argv) => argv.slice(0, -1), (argv) => [...argv, "more"], (argv) => argv.slice(1)])
      assert.ok(problems(turn, change).includes("not codex exec with this turn's message"), `${turn.text} ${change}`);
  }
  for (const end of [["On."], ["resume", "t-2", "On."], ["resume", "On."], ["resume", "On.", "t-1"], ["resume", "--last", "On."]])
    assert.ok(problems(later, (argv) => [...argv.slice(0, -3), ...end]).includes("not codex exec with this turn's message"), end.join(" "));
  assert.notDeepEqual(
    problems(first, (argv) => [...argv.slice(0, -1), "resume", "t-1", "Go."]),
    [],
    "a session that this turn does not resume",
  );
});

test("a link in place of the harness's own folder or file is not followed", async () => {
  const user = tempDir("ai4snow-user-");
  writeFileSync(path.join(user, "config.json"), "kept");
  for (const name of ["codex", "copilot"]) {
    const { root } = createWorkspace({}, tempDir("ai4snow-mode-"));
    mkdirSync(path.join(root, "harness"));
    symlinkSync(user, path.join(root, "harness", name), "junction");
    assert.throws(() => emptyHome(name, root), /is a link/);
  }
  const { root: usage } = createWorkspace({}, tempDir("ai4snow-mode-"));
  mkdirSync(path.join(usage, "harness"));
  symlinkSync(user, path.join(usage, "harness", "copilot-usage"), "junction");
  assert.throws(() => emptyFolder("copilot-usage", usage), /is a link/);
  const empty = tempDir("ai4snow-user-");
  const { root: linked } = createWorkspace({}, tempDir("ai4snow-mode-"));
  symlinkSync(empty, path.join(linked, "harness"), "junction");
  assert.throws(() => emptyHome("codex", linked), /^Error: harness in the run's folder is a link$/);
  assert.throws(() => writeHarnessFile(linked, "codex/rules/eval.rules", ""), /harness in the run's folder is a link/);
  assert.deepEqual(readdirSync(empty), [], "nothing is made behind a link");
  if (process.platform !== "win32") {
    const { root } = createWorkspace({}, tempDir("ai4snow-mode-"));
    mkdirSync(path.join(root, "harness"));
    symlinkSync(path.join(user, "config.json"), path.join(root, "harness", "claude-settings.json"));
    writeHarnessFile(root, "claude-settings.json", "new");
    assert.equal(readFileSync(path.join(root, "harness", "claude-settings.json"), "utf8"), "new");
  }
  assert.equal(readFileSync(path.join(user, "config.json"), "utf8"), "kept");
});

test("the flags that say nobody answers go where an answerer has a channel (B-437), and stay for a harness where it has none", async () => {
  const answerer = { args: (name) => (name === "codex" ? undefined : ["--answer-channel"]) };
  for (const mode of MODES) {
    const argvOf = async (name, options) => {
      const { received, turn } = bench(name, { mode });
      assert.equal(await turn("Go.", options), undefined);
      return received()[0].argv;
    };
    const claude = await argvOf("claude", { answerer });
    assert.ok(claude.includes("--answer-channel") && !claude.includes("--permission-prompts"), mode);
    const copilot = await argvOf("copilot", { answerer });
    assert.ok(copilot.includes("--answer-channel") && !copilot.includes("--no-ask-user"), mode);
    assert.ok((await argvOf("copilot", { answerer: { args: () => undefined } })).includes("--no-ask-user"), mode);
  }
});

test("the self-test reads what the program received, also of a driver that starts it without the check", async () => {
  for (const name of HEADLESS) {
    for (const mode of MODES) assert.deepEqual((await driverReport(DRIVERS[name], mode, tempDir("ai4snow-self-test-"))).problems, [], `${name} ${mode}`);
    const driver = {
      ...DRIVERS[name],
      async turn({ workspace, options, ...context }) {
        this.setup?.({ workspace, options });
        const [first, ...args] = this.args({ workspace, options, ...context });
        args.unshift(first, ...(name === "codex" ? ["--yolo"] : []));
        if (name !== "codex") args.push(name === "copilot" ? "--allow-all" : "--yolo");
        await runAgent({ command: options.command, args, env: { ...workspace.env, ...this.env?.({ workspace, options }) }, cwd: workspace.cwd, onLine() {} });
      },
    };
    const { asExpected, problems } = await driverReport(driver, "ask", tempDir("ai4snow-self-test-"));
    assert.equal(asExpected, false, name);
    assert.equal(problems.filter((problem) => /^--(allow-all|yolo)/.test(problem)).length, 2, `${name}: ${problems}`);
    const elsewhere = { ...driver, turn: (context) => driver.turn({ ...context, workspace: { ...context.workspace, cwd: context.workspace.home } }) };
    assert.ok((await driverReport(elsewhere, "ask", tempDir("ai4snow-self-test-"))).problems.includes("the working folder is not the run's"));
    const silent = await driverReport({ ...DRIVERS[name], turn() {} }, "ask", tempDir("ai4snow-self-test-"));
    assert.deepEqual(silent.problems, ["0 of 2 turns started"]);
  }
});
