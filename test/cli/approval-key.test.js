// `ai-4-snow approval-key init|show` through the CLI (B-913; OD-52 I4-Q7, OD-53 I4-U9, OD-77 E17-Q8), with an injected
// terminal and key folder: the key and its NEW KEY, the generated passphrase shown once, the refusals that ask and write
// nothing, and a static test that no flag or variable reaches the reader or the key's folder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generatePassphrase } from "../../build/approval/cli.js";
import { KEY_FILE, unlock } from "../../build/approval/key.js";
import { terminalProblem, WINDOWS_REFUSAL } from "../../build/approval/terminal.js";
import { UsageError } from "../../build/errors.js";
import { runCli, testEnv } from "../support/cli.mjs";
import { heldTemp, withFaults } from "../support/file-faults.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PASSPHRASE = "the person's own passphrase";
const HOUR = 3_600_000;
const posix = process.platform !== "win32";
const WINDOWS = /on Windows, run ai-4-snow under WSL; B-992 adds the Windows console \(CONIN\$\) before rung-4/;
/**
 * Whether this host's `init` is refused first, as story-v1 refuses it on Windows (WSL; B-992), whatever the terminal: the
 * key's own flows are then skipped there, and run once `init` does. Only Windows may skip: elsewhere they always run.
 */
const refusedFirst =
  process.platform === "win32" && terminalProblem({ platform: process.platform, env: {}, stdinIsTTY: true, readSecret: async () => "" }) === WINDOWS_REFUSAL;
const NO_KEY_HERE = "init is refused on this platform first (story-v1: WSL on Windows; B-992)";

/** The person at their terminal: the answers they type, in order, and the prompts (with the reader's options) they were shown. */
function person(answers) {
  const prompts = [];
  const options = [];
  return {
    prompts,
    options,
    async readSecret(prompt, given) {
      prompts.push(prompt);
      options.push(given);
      return answers.shift() ?? "";
    },
  };
}

/** A terminal of the person's own, which no other process is known to read (sharedScreen: null). */
const ownTerminal = () => testEnv({ TERM: "xterm-256color" });

/** Every file under `dir`, relative. */
function files(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true }).map(String).sort();
}

const keyFolder = () => path.join(tempDir("ai4snow-key-"), "approval");

function init(dir, at, options = {}) {
  const { seams = {}, ...rest } = options;
  return runCli(["approval-key", "init"], {
    stdinIsTTY: true,
    ...rest,
    seams: { approvalKeyDir: dir, ...(at ? { readSecret: at.readSecret } : {}), ...seams },
  });
}

test("init makes the key from a passphrase typed twice: one document with its fingerprint and NEW KEY, the file 0600 in a 0700 folder; show prints it, NEW KEY at 23 h and not at 25 h", async (t) => {
  if (refusedFirst) return t.skip(NO_KEY_HERE);
  // The real clock: NEW KEY also counts from the key file's change time, which the file system sets.
  const t0 = Date.now();
  const dir = keyFolder();
  const at = person([PASSPHRASE, PASSPHRASE]);
  const made = await init(dir, at, { now: () => t0 });
  assert.equal(made.exit, 0, made.stdout);
  assert.deepEqual(made.json, {
    v: 1,
    command: "approval-key init",
    ok: true,
    keyFp: made.json.keyFp,
    createdAt: new Date(t0).toISOString(),
    newKey: true,
    file: path.join(dir, KEY_FILE),
  });
  assert.match(made.json.keyFp, /^SHA256:[A-Za-z0-9_-]{43}$/);
  assert.equal(at.prompts.length, 2);
  assert.deepEqual(at.options, [undefined, undefined], "a typed passphrase is never shown, so no alternate screen");
  assert.ok(!`${made.stdout}${made.stderr}`.includes(PASSPHRASE), "the passphrase is never printed");
  if (posix) assert.deepEqual([statSync(path.join(dir, KEY_FILE)).mode & 0o777, statSync(dir).mode & 0o777], [0o600, 0o700]);
  for (const [hours, fresh] of [
    [23, true],
    [25, false],
  ]) {
    const shown = await runCli(["approval-key", "show", "--pretty"], { now: () => t0 + hours * HOUR, seams: { approvalKeyDir: dir } });
    assert.equal(shown.exit, 0, shown.stdout);
    assert.deepEqual(shown.json, { v: 1, command: "approval-key show", ok: true, keyFp: made.json.keyFp, createdAt: made.json.createdAt, newKey: fresh });
    assert.equal(
      shown.stderr,
      fresh ? "ai-4-snow: NEW KEY: this approval key was made or changed in the last 24 hours; check that you made it\n" : "",
      `${hours} h`,
    );
  }
  assert.ok(await unlock(dir, PASSPHRASE));
});

test("a key whose maker wrote a createdAt a week back still shows NEW KEY, in show and in doctor, by its file's change time", async (t) => {
  if (refusedFirst) return t.skip(NO_KEY_HERE);
  const t0 = Date.now();
  const dir = keyFolder();
  assert.equal((await init(dir, person([PASSPHRASE, PASSPHRASE]), { now: () => t0 - 7 * 24 * HOUR })).exit, 0);
  const shown = await runCli(["approval-key", "show"], { now: () => t0, seams: { approvalKeyDir: dir } });
  assert.deepEqual([shown.exit, shown.json.createdAt, shown.json.newKey], [0, new Date(t0 - 7 * 24 * HOUR).toISOString(), true]);
  const doctor = await runCli(["doctor"], { now: () => t0, seams: { approvalKeyDir: dir } });
  const check = doctor.json.checks.find((c) => c.check === "approval-key");
  assert.equal(check.status, "ok");
  assert.match(check.detail, /^the approval key SHA256:\S+, made \S+; NEW KEY: made or changed in the last 24 hours/);
  const later = await runCli(["approval-key", "show"], { now: () => t0 + 25 * HOUR, seams: { approvalKeyDir: dir } });
  assert.equal(later.json.newKey, false);
});

test("Enter alone generates a passphrase, shown once in the reader's own prompt and typed back, never on stdout or stderr; one typed back wrong makes no key", async (t) => {
  if (refusedFirst) return t.skip(NO_KEY_HERE);
  const dir = keyFolder();
  const prompts = [];
  const given = [];
  const shownIn = (prompt) => /^ {4}(\S+)$/m.exec(prompt)?.[1];
  const readSecret = async (prompt, options) => {
    prompts.push(prompt);
    given.push(options);
    return prompts.length === 1 ? "" : shownIn(prompt);
  };
  const made = await init(dir, null, { env: ownTerminal(), seams: { readSecret } });
  assert.equal(made.exit, 0, made.stdout);
  assert.match(prompts[0], /Enter alone generates one/);
  assert.deepEqual(given, [undefined, { alternateScreen: true }], "only the prompt that shows it goes on the alternate screen");
  const generated = shownIn(prompts[1]);
  assert.match(generated, /^[0-9a-hjkmnp-tv-z]{4}(?:-[0-9a-hjkmnp-tv-z]{4}){4}$/);
  assert.ok(!`${made.stdout}${made.stderr}`.includes(generated));
  assert.ok(await unlock(dir, generated));
  const other = keyFolder();
  const wrong = await init(other, person(["", "not the one shown"]), { env: ownTerminal() });
  assert.deepEqual([wrong.exit, wrong.json.failure], [64, "input"]);
  assert.match(wrong.json.message, /not the generated one: no key was made/);
  assert.deepEqual(files(other), []);
  assert.equal(generatePassphrase(new Uint8Array(13)), "0000-0000-0000-0000-0000");
  assert.equal(generatePassphrase(new Uint8Array(13).fill(255)), "zzzz-zzzz-zzzz-zzzz-zzzz");
});

test("init refuses with stdin piped, without a reader (the CLI tests inject none), under CI or GITHUB_ACTIONS, and on Windows with a reason that names WSL and B-992: nothing is asked or written", async () => {
  for (const [what, options, why] of [
    ["stdin piped", { stdinIsTTY: false }, /stdin is not a terminal/],
    ["no reader", { noReader: true }, /no terminal reader/],
    ["CI", { env: testEnv({ CI: "true" }) }, /CI or GITHUB_ACTIONS is set/],
    ["GITHUB_ACTIONS", { env: testEnv({ GITHUB_ACTIONS: "true" }) }, /CI or GITHUB_ACTIONS is set/],
    ["Windows", { platform: "win32" }, WINDOWS],
  ]) {
    const { noReader, ...rest } = options;
    const env = rest.env ?? testEnv();
    const dir = keyFolder();
    const at = person([PASSPHRASE, PASSPHRASE]);
    const before = files(env.AI4SNOW_HOME);
    const refused = await init(dir, noReader ? null : at, { ...rest, env });
    assert.deepEqual([refused.exit, refused.json.failure], [64, "usage"], what);
    // Where the platform is refused, that refusal comes first, whatever else holds.
    assert.match(refused.json.message, refusedFirst ? WINDOWS : why, what);
    assert.match(refused.json.message, /nothing was written$/, what);
    assert.deepEqual(at.prompts, [], what);
    assert.equal(existsSync(dir), false, what);
    assert.deepEqual(files(env.AI4SNOW_HOME), before, what);
  }
});

test("init refuses while a key exists, before any prompt; a passphrase under 16 characters, or two that differ, make no key", async (t) => {
  if (refusedFirst) return t.skip(NO_KEY_HERE);
  const dir = keyFolder();
  assert.equal((await init(dir, person([PASSPHRASE, PASSPHRASE]))).exit, 0);
  const kept = readFileSync(path.join(dir, KEY_FILE), "utf8");
  const again = person([PASSPHRASE, PASSPHRASE]);
  const refused = await init(dir, again);
  assert.deepEqual([refused.exit, refused.json.failure], [64, "config"]);
  assert.match(refused.json.message, /an approval key exists already/);
  assert.match(refused.json.hint, /removed by hand, then `ai-4-snow approval-key init` runs again \(v1 has no rotate\)/);
  assert.deepEqual(again.prompts, []);
  assert.equal(readFileSync(path.join(dir, KEY_FILE), "utf8"), kept);
  for (const [what, answers, why] of [
    ["short", ["fifteen chars!!"], /fewer than 16 characters: no key was made/],
    ["differ", [PASSPHRASE, `${PASSPHRASE}!`], /the two passphrases differ: no key was made/],
  ]) {
    const other = keyFolder();
    const result = await init(other, person(answers));
    assert.deepEqual([result.exit, result.json.failure], [64, "input"], what);
    assert.match(result.json.message, why, what);
    assert.deepEqual(files(other), [], what);
  }
});

test("FIX-322: init exits 0 with the key's document when its temporary file cannot be removed, and names that file on stderr", async (t) => {
  if (refusedFirst) return t.skip(NO_KEY_HERE);
  const dir = keyFolder();
  const made = await withFaults({ remove: heldTemp("EPERM") }, () => init(dir, person([PASSPHRASE, PASSPHRASE]), { env: ownTerminal() }));
  assert.equal(made.exit, 0, made.stdout);
  assert.equal(made.json.file, path.join(dir, KEY_FILE));
  const temp = files(dir).find((name) => name !== KEY_FILE);
  assert.ok(made.stderr.includes(`ai-4-snow: warning: the temporary file ${path.join(dir, temp)} could not be removed: `), made.stderr);
  assert.ok(await unlock(dir, PASSPHRASE));
});

test("a harness marker warns on stderr and init goes on", async (t) => {
  if (refusedFirst) return t.skip(NO_KEY_HERE);
  const dir = keyFolder();
  const made = await init(dir, person([PASSPHRASE, PASSPHRASE]), { env: testEnv({ CLAUDECODE: "1" }) });
  assert.equal(made.exit, 0, made.stdout);
  assert.match(made.stderr, /^ai-4-snow: warning: CLAUDECODE is set: an agent's harness may be running this terminal/);
});

test("with AI4SNOW_HOME, XDG_CONFIG_HOME and XDG_DATA_HOME set, the key stays in its folder and never under them", async (t) => {
  if (refusedFirst) return t.skip(NO_KEY_HERE);
  const dir = keyFolder();
  const env = testEnv({ XDG_CONFIG_HOME: tempDir("ai4snow-xdg-"), XDG_DATA_HOME: tempDir("ai4snow-xdg-") });
  assert.equal((await init(dir, person([PASSPHRASE, PASSPHRASE]), { env })).exit, 0);
  assert.deepEqual(files(dir), [KEY_FILE]);
  for (const name of ["AI4SNOW_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME"]) assert.ok(!files(env[name]).some((file) => file.includes("approval")), name);
});

test("show without a key refuses (exit 64) and says how the person makes one; it reads no terminal", async () => {
  const shown = await runCli(["approval-key", "show"], { seams: { approvalKeyDir: keyFolder(), readSecret: async () => assert.fail("no prompt") } });
  assert.deepEqual([shown.exit, shown.json.failure], [64, "config"]);
  assert.match(shown.json.message, /no approval key yet/);
  assert.match(shown.json.hint, /ai-4-snow approval-key init/);
});

test("no passphrase is generated where another process may read the screen (a multiplexer, WezTerm, kitty, an editor's terminal, a harness, no TERM): Enter alone makes no key", async (t) => {
  if (refusedFirst) return t.skip(NO_KEY_HERE);
  for (const [what, extra, why] of [
    ["tmux", { TMUX: "/tmp/tmux-501/default,1,0" }, /tmux runs this terminal/],
    ["GNU screen", { STY: "1.pts-0.host" }, /GNU screen runs this terminal/],
    ["Zellij", { ZELLIJ: "0" }, /Zellij runs this terminal/],
    ["WezTerm", { WEZTERM_PANE: "3" }, /a WezTerm pane/],
    ["kitty", { KITTY_WINDOW_ID: "1" }, /a kitty window/],
    ["VS Code", { TERM_PROGRAM: "vscode" }, /an editor's terminal \(TERM_PROGRAM is vscode\)/],
    ["Zed", { TERM_PROGRAM: "zed" }, /an editor's terminal \(TERM_PROGRAM is zed\)/],
    ["a JetBrains IDE", { TERMINAL_EMULATOR: "JetBrains-JediTerm" }, /a JetBrains TERMINAL_EMULATOR/],
    ["a harness", { CLAUDECODE: "1" }, /CLAUDECODE is set/],
    ["no TERM", { TERM: undefined }, /no alternate screen is known/],
    ["a dumb TERM", { TERM: "dumb" }, /no alternate screen is known/],
  ]) {
    const env = { ...ownTerminal(), ...extra };
    for (const [name, value] of Object.entries(env)) if (value === undefined) delete env[name];
    const dir = keyFolder();
    const at = person([""]);
    const refused = await init(dir, at, { env });
    assert.deepEqual([refused.exit, refused.json.failure], [64, "input"], what);
    assert.match(refused.json.message, /^no passphrase was typed, and none is generated here: /, what);
    assert.match(refused.json.message, why, what);
    assert.match(refused.json.hint, /types a passphrase of their own, of at least 16 characters/, what);
    assert.equal(at.prompts.length, 1, what);
    assert.doesNotMatch(at.prompts[0], /generates/, `${what}: generation is not offered`);
    assert.equal(existsSync(dir), false, what);
  }
});

test("init with a reader that finds no controlling terminal refuses (exit 64) before anything is written", async (t) => {
  if (refusedFirst) return t.skip(NO_KEY_HERE);
  const dir = keyFolder();
  const readSecret = async () => {
    throw new UsageError("no controlling terminal: the passphrase is read only from the person's own terminal");
  };
  const refused = await init(dir, null, { seams: { readSecret } });
  assert.deepEqual([refused.exit, refused.json.failure], [64, "usage"]);
  assert.match(refused.json.message, /no controlling terminal/);
  assert.equal(existsSync(dir), false);
});

test("a static test: no flag or variable reaches the reader or the key's folder", () => {
  const read = (file) => readFileSync(path.join(root, file), "utf8");
  // The code, without its comments, which may name what the code never reads.
  const code = (file) =>
    read(file)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
  for (const name of ["passphrase", "terminal", "cli", "key", "key-file", "sign"])
    assert.doesNotMatch(code(`src/approval/${name}.ts`), /process\.(?:env|argv|execArgv|stdin)\b/, name);
  assert.doesNotMatch(read("src/approval/cli.ts"), /passphrase\.js/, "the verb never loads a terminal reader of its own");
  const bin = read("src/bin.ts");
  assert.deepEqual(
    [...bin.matchAll(/readSecret[^\n]*/g)].map(([line]) => line),
    ['readSecret: (prompt, options) => import("./approval/passphrase.js").then(({ readPassphrase }) => readPassphrase(prompt, options)),'],
    "bin.ts wires the reader once, to the terminal reader",
  );
  assert.doesNotMatch(bin, /approvalKeyDir/, "only tests give the key's folder");
  const cli = read("src/commands/index.ts");
  const row = cli.slice(cli.indexOf('name: "approval-key"'), cli.indexOf('name: "scratch"'));
  assert.match(row, /load: \(\) => import\("\.\/approval-key\.js"\)/, "the row is read to its end");
  assert.match(row, /maxArgs: 0,\s+options: \[\],\s+raw: true,/);
  const module = read("src/commands/approval-key.ts");
  assert.match(module, /approvalKeyDir/);
  for (const text of [row, module]) assert.doesNotMatch(text, /values\.|process\./);
  const pinned = /export function defaultKeyDir[\s\S]*?\n}\n/.exec(read("src/approval/key-file.ts"))[0];
  assert.doesNotMatch(pinned, /env|XDG|AI4SNOW_|homedir\(/);
});
