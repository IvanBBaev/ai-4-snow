// B-316 (OD-20 P5, R-09): no `kb` command reaches the instance; `discover` is the only way in.
// - Every way out to the network is a trap from before the CLI's modules load to the end of the
//   file. Every kb subcommand (KB_SUBCOMMANDS) and every other command an agent may auto-approve
//   runs over the knowledge in each state; it fails on any call it makes, also one it leaves to run
//   after it returned, and the file fails on any call that no command's own check saw.
// - A static test over build/: what each knowledge module but discover.js loads, and the ways a
//   module it loads could reach the network without importing a network module.
// - B-442 (R-09): every command, and every kb subcommand, runs in folders of its own; what changed in the home,
//   config, data, temp and working folders must fit the row's write class, and the class must be one its cases need.
// - The gates every discover mode shares, one row per mode.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { hostname } from "node:os";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { Linter } from "eslint";
import { tempDir } from "./support/tmp.mjs";
import { changes, classProblems, outsideClass, snapshot } from "./support/writes.mjs";

/** Every way a command could reach the network. */
const NETWORK = [
  ["fetch", globalThis, "fetch"],
  ["http.request", http, "request"],
  ["http.get", http, "get"],
  ["https.request", https, "request"],
  ["https.get", https, "get"],
  ["net.connect", net, "connect"],
  ["net.createConnection", net, "createConnection"],
  ["net.Socket#connect", net.Socket.prototype, "connect"],
  ["tls.connect", tls, "connect"],
];
/** Every call a trap caught: the trap and what was running. */
const caught = [];
let running = "the import of the CLI's modules";
const trap = (name) =>
  function () {
    caught.push({ trap: name, during: running });
    throw new Error(`network call while the network is trapped: ${name}`);
  };
const originals = NETWORK.map(([, target, key]) => target[key]);
for (const [name, target, key] of NETWORK) target[key] = trap(name);
syncBuiltinESMExports();

// The CLI's modules load only now, with the traps in place, so a call made while they load is caught too.
const { KB_SUBCOMMANDS } = await import("../build/cli.js");
const { COMMANDS } = await import("../build/commands/index.js");
const { KB_WRITES } = await import("../build/cli/kb-usage.js");
const { RECIPE_AGENTS, recipeCommand } = await import("../build/agent-recipe.js");
const { appendHistory, historyFile } = await import("../build/history.js");
const { createTransport } = await import("../build/http.js");
const { DATASETS } = await import("../build/knowledge/extract.js");
const { LIVE_FILE } = await import("../build/knowledge/identity.js");
const { BUILDS_DIR, CURRENT_FILE, currentBuild, knowledgeDir, lockFile, writeKnowledge } = await import("../build/knowledge/store.js");
const { packageVersion } = await import("../build/version.js");
const { dataDir, runCli, testEnv, writeInstance } = await import("./support/cli.mjs");
const { fakeFetch, scriptResult, scriptsBackground } = await import("./support/fake-fetch.mjs");
const { keysetPage, knowledgeFixture, pageRequest, plausible } = await import("./support/knowledge.mjs");
const atLoad = caught.splice(0);
running = "no command";

/** Lets what a command left behind run: queued promises, timers due now and immediates, twice over. */
async function settle() {
  for (let round = 0; round < 2; round++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setImmediate(resolve));
  }
}

after(async () => {
  running = "the end of the file";
  await settle();
  try {
    assert.deepEqual(
      caught.map(({ trap: name, during }) => `${name} during ${during}`),
      [],
      "network calls that no command's own check saw",
    );
  } finally {
    NETWORK.forEach(([, target, key], i) => (target[key] = originals[i]));
    syncBuiltinESMExports();
  }
});

/**
 * Runs `work(fetchImpl)` as `label` with a trap as the fetch it is handed, lets what the work
 * leaves behind run, and resolves to its result and the traps it hit.
 */
async function trapped(label, work) {
  const start = caught.length;
  running = label;
  try {
    const result = await work(trap("fetchImpl"));
    await settle();
    return { result, calls: caught.slice(start).map((call) => call.trap) };
  } finally {
    caught.splice(start);
    running = "no command";
  }
}

test("loading the CLI's modules reaches for no network", () => {
  assert.deepEqual(atLoad, []);
});

test("the traps catch every way out, also a call made after the work returned", async () => {
  const host = "example.service-now.com";
  const url = `https://${host}/login.do`;
  /** A call made later by work that has already returned, which swallows the trap's error. */
  const later = (call) => () => {
    try {
      call();
    } catch {
      /* the trap recorded it */
    }
  };
  const { calls } = await trapped("the trap self-test", async (fetchImpl) => {
    for (const attempt of [
      () => fetch(url),
      () => fetchImpl(url),
      () => http.request(`http://${host}/`),
      () => http.get(`http://${host}/`),
      () => https.request(url),
      () => https.get(url),
      () => net.connect(443, host),
      () => net.createConnection(443, host),
      () => new net.Socket().connect(443, host),
      () => tls.connect(443, host),
      () => createTransport({ env: {} })(url),
    ])
      await assert.rejects(async () => attempt());
    queueMicrotask(later(() => fetchImpl(url)));
    setTimeout(
      later(() => https.request(url)),
      0,
    );
    setImmediate(later(() => net.connect(443, host)));
  });
  const [direct, late] = [calls.slice(0, 11), calls.slice(11)];
  assert.deepEqual(direct, [NETWORK[0][0], "fetchImpl", ...NETWORK.slice(1).map(([name]) => name), "https.request"]);
  assert.deepEqual(late.sort(), ["fetchImpl", "https.request", "net.connect"]);
});

const DEV = { profile: "acme-dev", host: "acme-dev.service-now.com" };
const FIXTURE = knowledgeFixture(DEV.profile);
const TAKEN = Date.parse("2026-01-01T00:00:00.000Z");
const DAY = 86_400_000;
const SCRIPT = path.join(tempDir("ai4snow-offline-"), "count.js");
writeFileSync(
  SCRIPT,
  "var ga = new GlideAggregate('x_acme_wo_order');\nga.addQuery('u_vendor_ref', 'V1');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;\n",
);

/** Every kb subcommand, read over the acme-dev fixture; each subcommand of KB_SUBCOMMANDS needs at least one row. */
const KB_ROWS = [
  ["status"],
  ["path"],
  ["table", "x_acme_wo_order"],
  ["table", "x_acme_wo_order", "--part", "fields"],
  ["table", "x_acme_wo_order", "--all"],
  ["page", "index"],
  ["page", "tables/x_acme_wo_order.fields"],
  ["page", "diagrams/x_acme_wo_order.inheritance"],
  ["page", "integrations/index"],
  ["pages", "build"],
  ["search", "vendor"],
  ["grep", "vendor"],
  ["find", "vendor"],
  ["field", "x_acme_wo_order.u_vendor_ref"],
  ["erd", "x_acme_wo_order"],
  ["erd", "x_acme_wo"],
  ["process", "x_acme_wo_order.u_priority"],
  ["logic", "x_acme_wo_order", "--diagrams"],
].map((args) => ["kb", ...args, "-i", DEV.profile]);

/** The other commands an agent may run without a prompt (R-09): what the recipes approve, and doctor --offline. */
const READ_ROWS = [
  ["instances"],
  ["guide"],
  ["guide", "glide"],
  ["scratch"],
  ["check", SCRIPT, "-i", DEV.profile],
  ["doctor", "--offline"],
  ["doctor", "--offline", "-i", DEV.profile],
];

test("every kb subcommand has a row, and so has every command a recipe approves without a prompt", () => {
  assert.deepEqual([...new Set(KB_ROWS.map((argv) => argv[1]))].sort(), [...KB_SUBCOMMANDS].sort(), "a kb subcommand without a row");
  const approved = new Set(RECIPE_AGENTS.flatMap((agent) => recipeCommand([agent], {}).approve));
  assert.ok(approved.has("kb"));
  for (const command of [...approved].filter((c) => c !== "kb"))
    assert.ok(
      READ_ROWS.some(([name]) => name === command),
      `${command} has no row`,
    );
  assert.ok(READ_ROWS.some((argv) => argv[0] === "doctor" && argv.includes("--offline") && argv.includes("-i")));
});

/** A build of the acme-dev fixture, taken at TAKEN. */
const build = (env) => writeKnowledge(DEV.profile, DEV.host, FIXTURE, 1, dataDir(env), { now: () => new Date(TAKEN) });

/** live.json as a run a day after the build leaves it when its marker reported `seen` (B-312). */
function laterRun(env, seen) {
  const { build: platformBuild, instanceName, instanceId } = FIXTURE.info;
  const live = { format: 1, at: new Date(TAKEN + DAY).toISOString(), host: DEV.host, build: platformBuild, instanceName, instanceId, ...seen };
  writeFileSync(path.join(knowledgeDir(DEV.profile, dataDir(env)), LIVE_FILE), JSON.stringify(live));
}

/** The layout before builds (B-107), instance.json (B-301) and meta v2 (B-305): flat files in the instance's folder. */
function flatten(env) {
  const root = knowledgeDir(DEV.profile, dataDir(env));
  const { dir } = currentBuild(DEV.profile, dataDir(env));
  const meta = JSON.parse(readFileSync(path.join(dir, "meta.json"), "utf8"));
  const { buildId: _b, platformBuild: _p, release: _r, identity: _i, domainSeparated: _d, datasetHashes: _h, refresh: _f, info, ...rest } = meta;
  const { instanceId: _id, dictCount: _c, dictUpdated: _u, domainSeparated: _ds, sessionDomain: _s, ...v1Info } = info;
  for (const name of readdirSync(dir)) if (/^(INDEX\.md|[a-z_]+\.tsv)$/.test(name)) copyFileSync(path.join(dir, name), path.join(root, name));
  writeFileSync(path.join(root, "meta.json"), JSON.stringify({ ...rest, format: 1, info: { ...v1Info, discoveredBy: "admin" } }));
  rmSync(path.join(root, BUILDS_DIR), { recursive: true });
  rmSync(path.join(root, CURRENT_FILE));
}

/** Removes the row indexes and index.db of the current build: a reader works from the TSVs. */
function dropIndexes(env) {
  const { dir } = currentBuild(DEV.profile, dataDir(env));
  for (const name of readdirSync(dir)) if (/\.idx\.json$|^index\.db/.test(name)) rmSync(path.join(dir, name));
}

/** An env whose home, config, data, working and temp folders are empty folders of their own, next to each other. */
function sandbox() {
  const base = tempDir("ai4snow-offline-");
  const roots = Object.fromEntries(["home", "config", "data", "cwd", "tmp"].map((name) => [name, path.join(base, name)]));
  for (const folder of Object.values(roots)) mkdirSync(folder, { mode: 0o700 });
  return { HOME: roots.home, AI4SNOW_HOME: roots.config, AI4SNOW_DATA: roots.data };
}
function rootsOf(env) {
  const [cwd, tmp] = ["cwd", "tmp"].map((name) => path.join(path.dirname(env.HOME), name));
  return { home: env.HOME, config: env.AI4SNOW_HOME, data: env.AI4SNOW_DATA, cwd, tmp };
}

/** The variables that os.tmpdir() reads, on POSIX and on Windows. */
const TEMP_VARIABLES = ["TMPDIR", "TMP", "TEMP"];
/**
 * What no class counts: on Windows the CLI reads a file's access list through a folder it creates in the temp folder and
 * removes again (src/acl.ts), which shows as the temp folder's own time. A file left in it counts.
 */
const isAclFolder = (key) => process.platform === "win32" && key === "tmp";

/** A fresh copy of a prepared sandbox, so each command meets the state as prepared (no pages cached). */
function copyOf(template) {
  const env = sandbox();
  const [from, to] = [rootsOf(template), rootsOf(env)];
  for (const name of Object.keys(from)) cpSync(from[name], to[name], { recursive: true, preserveTimestamps: true });
  return env;
}

/**
 * Runs one CLI command with the network trapped, in its sandbox's home, working and temp folder; fails on any call it
 * makes, also one it leaves to run later. `changed`: what it left changed in the sandbox's folders.
 * `around` runs the command itself, without the comparison of the folders.
 */
async function offline(argv, env, { around = (work) => work(), ...options } = {}) {
  const roots = rootsOf(env);
  const cwd = process.cwd();
  const own = { HOME: roots.home, ...Object.fromEntries(TEMP_VARIABLES.map((name) => [name, roots.tmp])) };
  const outer = Object.keys(own).map((name) => [name, process.env[name]]);
  const before = snapshot(roots);
  Object.assign(process.env, own);
  process.chdir(roots.cwd);
  try {
    const { result, calls } = await trapped(argv.join(" "), (fetchImpl) => around(() => runCli(argv, { env, fetchImpl, cwd: () => roots.cwd, ...options })));
    assert.deepEqual(calls, [], `${argv.join(" ")} reached for the network`);
    return { ...result, changed: changes(before, snapshot(roots)).filter((key) => !isAclFolder(key)) };
  } finally {
    process.chdir(cwd);
    for (const [name, value] of outer) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** The write class of a command line: its kb subcommand's, else its command's. Doctor's is that of --online: its offline form writes nothing. */
const classOf = (argv) => {
  if (argv[0] === "kb") return KB_WRITES[argv[1]];
  if (argv[0] === "doctor" && !argv.includes("--online")) return "none";
  return COMMANDS.find((command) => command.name === argv[0]).writeClass;
};
/** Fails when a command of STATES changed what its class does not allow. */
const assertClass = (argv, changed, state) =>
  assert.deepEqual(outsideClass(classOf(argv), changed), [], `${state}: ${argv.join(" ")} (${classOf(argv)}) changed`);

/**
 * The states of the knowledge: what the kb views answer in each ("ok": exit 0, else the failure of
 * their exit 64; `kb status` always answers) and what doctor's knowledge check says. Each command
 * gets its own copy of the prepared state, except where reading leaves it as it was (`shared`).
 */
const STATES = [
  { state: "missing", prepare: () => {}, kb: "knowledge", doctor: "ok" },
  { state: "current, no pages cached", prepare: build, kb: "ok", doctor: "ok" },
  {
    state: "current, pages cached",
    prepare: async (env) => {
      build(env);
      for (const argv of KB_ROWS) assert.equal((await offline(argv, env)).exit, 0, argv.join(" "));
      assert.ok(existsSync(path.join(currentBuild(DEV.profile, dataDir(env)).dir, "pages", "tables", "x_acme_wo_order.md")), "the card is cached");
    },
    shared: true,
    kb: "ok",
    doctor: "ok",
  },
  {
    // What a build of an older version, or a discarded index, leaves: the reader rebuilds the row indexes.
    state: "current, no index files",
    prepare: (env) => {
      build(env);
      dropIndexes(env);
    },
    kb: "ok",
    doctor: "ok",
  },
  {
    state: "stale (build)",
    prepare: (env) => {
      build(env);
      laterRun(env, { build: "glide-yokohama-12-18-2024__patch0" });
    },
    kb: "ok",
    doctor: "warn",
  },
  {
    state: "stale (identity)",
    prepare: (env) => {
      build(env);
      laterRun(env, { instanceId: "f".repeat(32) });
    },
    kb: "knowledge",
    doctor: "warn",
  },
  {
    state: "legacy layout",
    prepare: (env) => {
      build(env);
      flatten(env);
    },
    kb: "ok",
    // The old layout keeps no pages, and kb does not move it (B-442).
    refused: ["pages"],
    untouched: true,
    doctor: "warn",
  },
];

for (const { state, prepare, shared, kb, refused = [], untouched, doctor } of STATES) {
  test(`no kb command and no other auto-approved command reaches the network or writes outside its class: knowledge ${state}`, async () => {
    const template = sandbox();
    writeInstance(template, DEV.profile, { host: DEV.host });
    await prepare(template);
    const envFor = () => (shared ? template : copyOf(template));
    for (const argv of KB_ROWS) {
      const { exit, json, stdout, changed } = await offline(argv, envFor());
      assertClass(argv, changed, state);
      if (untouched) assert.deepEqual(changed, [], `${state}: ${argv.join(" ")} changed the layout`);
      const answers = (kb === "ok" && !refused.includes(argv[1])) || argv[1] === "status";
      assert.equal(exit, answers ? 0 : 64, `${state}: ${argv.join(" ")}: ${stdout.slice(0, 300)}`);
      if (!answers) assert.equal(json.failure, "knowledge", argv.join(" "));
      if (argv[1] === "status") assert.equal(json.status, state === "missing" ? "missing" : "ready");
    }
    for (const argv of READ_ROWS) {
      const { exit, json, stdout, changed } = await offline(argv, envFor());
      assertClass(argv, changed, state);
      if (argv[0] === "doctor") {
        assert.deepEqual([json.command, json.online], ["doctor", false]);
        assert.ok(exit === 0 || exit === 64, `${state}: ${argv.join(" ")} exit ${exit}`);
        const check = json.checks.find((c) => c.check === "knowledge" && c.instance === DEV.profile);
        assert.equal(check?.status, doctor, `${state}: ${argv.join(" ")}: ${JSON.stringify(check)}`);
      } else assert.equal(exit, 0, `${state}: ${argv.join(" ")}: ${stdout.slice(0, 300)}`);
    }
  });
}

test("only a listed kb subcommand runs: any other is a usage error before anything is read", async () => {
  // An old layout, which stays as it is.
  const configured = sandbox();
  writeInstance(configured, DEV.profile, { host: DEV.host });
  build(configured);
  flatten(configured);
  for (const env of [sandbox(), configured]) {
    for (const argv of [["kb"], ["kb", "foo"], ["kb", "export", "x_acme_wo_order"]]) {
      const { exit, json, changed } = await offline([...argv, "-i", DEV.profile], env);
      assert.equal(exit, 64, argv.join(" "));
      assert.deepEqual(changed, [], argv.join(" "));
      assert.deepEqual([json.command, json.failure], ["kb", "usage"], argv.join(" "));
      assert.match(json.message, /^usage: kb status \| kb path \| /);
    }
  }
});

/**
 * Runs `work` while the `at`-th access of a flat .tsv file of the old layout moves that layout into a build first, as a
 * discover or a run of another process does. `moved` is called when it does.
 */
async function migratedAt(at, env, work, moved) {
  const root = knowledgeDir(DEV.profile, dataDir(env));
  const hooked = ["existsSync", "openSync"];
  const real = hooked.map((name) => fs[name]);
  const restore = () => {
    hooked.forEach((name, i) => (fs[name] = real[i]));
    syncBuiltinESMExports();
  };
  let seen = 0;
  hooked.forEach((name, i) => {
    fs[name] = (file, ...rest) => {
      if (typeof file === "string" && path.dirname(file) === root && file.endsWith(".tsv") && ++seen === at) {
        restore();
        moved();
        assert.notEqual(currentBuild(DEV.profile, dataDir(env)).id, "legacy");
      }
      return real[i](file, ...rest);
    };
  });
  syncBuiltinESMExports();
  try {
    return await work();
  } finally {
    restore();
  }
}

/** offline() with the old layout moved at that access of the command; `moved`: whether it came that far. */
async function offlineMovedAt(at, argv, env) {
  let moved = false;
  const result = await offline(argv, env, { around: (work) => migratedAt(at, env, work, () => (moved = true)) });
  return { result, moved };
}

test("a kb command whose old layout another command moves into a build while it reads answers from that build, once (B-442)", async () => {
  const template = configured();
  flatten(template);
  const built = configured();
  const body = (stdout) => stdout.slice(stdout.indexOf("\n") + 1).replaceAll(currentBuild(DEV.profile, dataDir(built)).id, "<build>");
  for (const args of [
    ["table", "x_acme_wo_order"],
    ["field", "x_acme_wo_order.u_vendor_ref"],
    ["find", "vendor"],
    ["search", "vendor"],
    ["grep", "vendor"],
    ["logic", "x_acme_wo_order"],
  ]) {
    const argv = ["kb", ...args, ...ON];
    const expected = await offline(argv, built);
    assert.equal(expected.exit, 0, argv.join(" "));
    let at = 1;
    for (; ; at++) {
      const env = copyOf(template);
      const { result, moved } = await offlineMovedAt(at, argv, env);
      if (!moved) break;
      assert.equal(result.exit, 0, `${argv.join(" ")}, moved at access ${at}: ${result.stdout.slice(0, 300)}`);
      const id = currentBuild(DEV.profile, dataDir(env)).id;
      assert.equal(
        result.stdout.slice(result.stdout.indexOf("\n") + 1).replaceAll(id, "<build>"),
        body(expected.stdout),
        `${argv.join(" ")}, moved at access ${at}`,
      );
    }
    assert.ok(at > 1, `${argv.join(" ")} read the old layout`);
  }
  const env = copyOf(template);
  const { result, moved } = await offlineMovedAt(1, ["kb", "table", "x_acme_missing", ...ON], env);
  assert.deepEqual([moved, result.exit, result.json?.failure], [true, 64, "knowledge"], "an unknown table is still not found");
});

// B-442 (R-09): each row's write class against what its cases change. A kb subcommand's cases are its KB_ROWS over a
// build without index files; every other command's are below, in the form that contacts nothing. Only doctor's --online
// signs in, to a fake instance.

/** A synthetic instance with a current build and one record in its history. */
function configured({ dataClass = "synthetic" } = {}) {
  const env = sandbox();
  writeInstance(env, DEV.profile, { host: DEV.host, dataClass });
  build(env);
  appendHistory(DEV.profile, { id: "20260101-000000-abcdef", at: new Date(TAKEN).toISOString(), instance: DEV.profile, script: "return 1;" }, dataDir(env));
  return env;
}
const ON = ["-i", DEV.profile];
/** Every command but kb: its command lines, each with the exit code it ends with and what it needs (B-442). */
const WRITE_CASES = {
  check: [{ argv: ["check", SCRIPT, ...ON] }, { argv: ["check", SCRIPT] }],
  migrate: [
    {
      argv: ["migrate"],
      prepare: (env) => {
        const old = path.join(env.AI4SNOW_HOME, "out");
        mkdirSync(old);
        writeFileSync(path.join(old, "old.txt"), "x");
      },
    },
  ],
  story: [
    { argv: ["story", "status", "t1"], exit: 3 },
    { argv: ["story", "stop", "t1"], exit: 3 },
  ],
  "approval-key": [
    { argv: ["approval-key", "show"], exit: 64 },
    { argv: ["approval-key", "init"], key: true, stdinIsTTY: true, stderrIsTTY: true },
  ],
  scratch: [{ argv: ["scratch"] }, { argv: ["scratch", "t1"] }],
  doctor: [
    { argv: ["doctor"] },
    { argv: ["doctor", ...ON] },
    { argv: ["doctor", "--offline", ...ON] },
    { argv: ["doctor", ...ON, "--online"], fetchImpl: fakeFetch(scriptsBackground(undefined)).fetchImpl },
  ],
  instances: [{ argv: ["instances"] }],
  guide: [{ argv: ["guide"] }, { argv: ["guide", "glide"] }],
  agent: [{ argv: ["agent", "recipe", "claude-code"] }, { argv: ["agent", "install", "claude"] }],
  add: [{ argv: ["add", "acme-test", "--host", "acme-test.service-now.com", "--user", "u"], stdin: "pw\n" }],
  class: [{ argv: ["class", ...ON, "--lower"], dataClass: "internal", stdinIsTTY: true, stdin: `synthetic\n${DEV.profile}\n` }],
  use: [{ argv: ["use", DEV.profile] }],
  // Without an instance each refuses before it sends anything.
  probe: [{ argv: ["probe"], exit: 64 }],
  discover: [{ argv: ["discover"], exit: 64 }],
  history: [{ argv: ["history", "list", ...ON] }, { argv: ["history", "purge", ...ON], stdinIsTTY: true }],
  run: [{ argv: ["run", SCRIPT, "--dry-run", ...ON] }, { argv: ["run", SCRIPT], exit: 64 }],
};

/** What each case of `cases` changed, each in a sandbox of its own. */
async function changedBy(cases) {
  const found = [];
  for (const { argv, exit = 0, dataClass, prepare, key, ...options } of cases) {
    const env = configured({ dataClass });
    prepare?.(env);
    const seams = key ? { approvalKeyDir: path.join(env.HOME, "keys"), readSecret: async () => "correct horse battery staple" } : {};
    const result = await offline(argv, env, { ...options, seams });
    // On Windows doctor may report the access list of the temp folder the profile is in.
    const exits = argv[0] === "doctor" && process.platform === "win32" ? [0, 64] : [exit];
    assert.ok(exits.includes(result.exit), `exit ${result.exit}: ${argv.join(" ")}: ${result.stdout.slice(0, 300)}${result.stderr.slice(0, 300)}`);
    found.push(result.changed);
  }
  return found;
}

const APPROVED = new Set(RECIPE_AGENTS.flatMap((agent) => recipeCommand([agent], {}).approve));

test("every command's write class is what its cases change, and a recipe approves only what R-09 allows (B-442)", async () => {
  assert.deepEqual(
    Object.keys(WRITE_CASES).filter((name) => !COMMANDS.some((command) => command.name === name)),
    [],
    "a case of no command",
  );
  const problems = [];
  for (const { name, writeClass, requests } of COMMANDS.filter((command) => command.name !== "kb"))
    problems.push(...classProblems({ name, writeClass, requests, approved: APPROVED.has(name) }, await changedBy(WRITE_CASES[name] ?? [])));
  assert.deepEqual(problems, []);
});

test("doctor writes only with --online, and there what no narrower class allows (B-442)", async () => {
  const found = await changedBy(WRITE_CASES.doctor);
  for (const [i, { argv }] of WRITE_CASES.doctor.entries()) {
    if (!argv.includes("--online")) assert.deepEqual(found[i], [], argv.join(" "));
    else {
      assert.ok(
        found[i].some((key) => key.startsWith("data/history/")),
        `${argv.join(" ")}: ${found[i]}`,
      );
      for (const narrow of ["none", "ai4snow", "cache", "stop-event"]) assert.ok(outsideClass(narrow, found[i]).length > 0, narrow);
    }
  }
});

test("every kb subcommand's write class is what its rows change, and kb's class covers them all (B-442)", async () => {
  const { writeClass, requests } = COMMANDS.find((command) => command.name === "kb");
  const problems = [];
  const all = [];
  for (const sub of KB_SUBCOMMANDS) {
    const cases = [];
    for (const argv of KB_ROWS.filter((row) => row[1] === sub)) {
      const env = configured();
      dropIndexes(env);
      cases.push((await offline(argv, env)).changed);
    }
    problems.push(...classProblems({ name: `kb ${sub}`, writeClass: KB_WRITES[sub], requests, approved: APPROVED.has("kb") }, cases));
    all.push(...cases);
  }
  problems.push(...classProblems({ name: "kb", writeClass, requests, approved: APPROVED.has("kb") }, all));
  assert.deepEqual(problems, []);
});

test("a row whose class is wrong, missing or unproven fails, on real writes (B-442)", async () => {
  /** What `work` changes in a sandbox with a build. */
  const written = async (work) => {
    const env = configured();
    const roots = rootsOf(env);
    const before = snapshot(roots);
    await work({ ...roots, build: currentBuild(DEV.profile, dataDir(env)).dir });
    return [changes(before, snapshot(roots))];
  };
  const page = ({ build: dir }) => {
    mkdirSync(path.join(dir, "pages", "tables"), { recursive: true });
    writeFileSync(path.join(dir, "pages", "tables", "x.md"), "x");
  };
  const inCache = await written(page);
  const scratch = await written(({ cwd }) => mkdirSync(path.join(cwd, ".ai4snow")));
  const problems = (writeClass, cases, more = {}) => classProblems({ name: "toy", writeClass, requests: false, approved: true, ...more }, cases);
  // The rows that hold.
  assert.deepEqual(problems("cache", inCache), []);
  assert.deepEqual(problems("ai4snow", scratch), []);
  assert.deepEqual(problems("none", [[]]), []);
  // Approved, but `other`, or a command that sends requests; without a class; without a case.
  const inHome = await written(({ home }) => writeFileSync(path.join(home, "x"), "x"));
  assert.deepEqual(problems("other", inHome), ["toy: a recipe approves what R-09 does not"]);
  assert.deepEqual(problems("other", inHome, { approved: false }), []);
  assert.deepEqual(problems("none", [[]], { requests: true }), ["toy: a recipe approves what R-09 does not"]);
  assert.deepEqual(problems(undefined, [[]]), ["toy: no write class"]);
  assert.deepEqual(problems("none", []), ["toy: no case"]);
  assert.deepEqual(problems("none", undefined), ["toy: no case"]);
  // A class wider than the cases need.
  assert.deepEqual(problems("cache", [[]]), ["toy: no case needs cache"]);
  assert.deepEqual(problems("ai4snow", [[]]), ["toy: no case needs ai4snow"]);
  assert.deepEqual(problems("other", inCache, { approved: false }), ["toy: no case needs other"]);
  // Each write a `cache` row may not make, and one in `none` and `ai4snow`.
  const outside = {
    "the home folder": ({ home }) => writeFileSync(path.join(home, "x"), "x"),
    "the config": ({ config }) => appendFileSync(path.join(config, "instances", `${DEV.profile}.env`), "\n"),
    "a file of the build": ({ build: dir }) => appendFileSync(path.join(dir, "tables.tsv"), "x"),
    "a file removed": ({ build: dir }) => rmSync(path.join(dir, "INDEX.md")),
    "a new link": ({ data, home }) => symlinkSync(home, path.join(data, "link")),
    "the working folder": ({ cwd }) => mkdirSync(path.join(cwd, ".ai4snow")),
    "a file created and removed again": ({ data }) => {
      writeFileSync(path.join(data, "x"), "x");
      rmSync(path.join(data, "x"));
    },
    "a file in the temp folder": ({ tmp }) => writeFileSync(path.join(tmp, "x"), "x"),
    "a file created in the temp folder and removed again": ({ tmp }) => {
      writeFileSync(path.join(tmp, "x"), "x");
      rmSync(path.join(tmp, "x"));
    },
  };
  for (const [what, work] of Object.entries(outside)) {
    const cases = await written((roots) => (page(roots), work(roots)));
    assert.match(problems("cache", cases).join("\n"), /^toy: cache does not allow \S+$/, what);
  }
  assert.ok(problems("none", inCache).length > 0);
  assert.ok(problems("ai4snow", inCache).length > 0);
  // No verb that stops a story is built, so no file is a stop event yet.
  assert.ok(problems("stop-event", scratch).length > 0);
});

// The static half (OD-20 P5): over the compiled modules, what each knowledge module but discover.js
// loads, and the ways a module it loads could reach the network without importing a network module.

const BUILD = fileURLToPath(new URL("../build/", import.meta.url));
/** The modules that sign in or open a connection: the runner, the session and the HTTPS transport. */
const TRANSPORT = ["runner.js", "session.js", "http.js"];
/** Node's network modules, with or without "node:". */
const NETWORK_MODULES = /^(node:)?(http|https|http2|net|tls|dgram)$/;
/** node:module, whose createRequire loads any module without an import. */
const MODULE_LOADER = /^(node:)?module$/;
/** Globals that reach the network or load modules: a free reference to one, or reading it from the global object, is a hit. */
const NETWORK_GLOBALS = ["fetch", "WebSocket", "EventSource", "require"];

/** The specifiers the module being verified imports, re-exports or imports dynamically ("<computed>" for a computed name). */
let imported = [];
const importsRule = {
  meta: { type: "suggestion", schema: [] },
  create: () => ({
    ImportDeclaration: (node) => imported.push(node.source.value),
    ExportNamedDeclaration: (node) => node.source && imported.push(node.source.value),
    ExportAllDeclaration: (node) => imported.push(node.source.value),
    ImportExpression: (node) => imported.push(node.source.type === "Literal" && typeof node.source.value === "string" ? node.source.value : "<computed>"),
  }),
};

/** getBuiltinModule passes only as `<object>.getBuiltinModule("<name>")` with one literal name that is neither a network module nor node:module. */
const getBuiltinModuleRule = {
  meta: { type: "problem", schema: [] },
  create(context) {
    const check = (node) => {
      const member = node.parent;
      const call = member?.parent;
      const called =
        member?.type === "MemberExpression" && member.property === node && !member.computed && call?.type === "CallExpression" && call.callee === member;
      const [name, ...more] = called ? call.arguments : [];
      const literal = name?.type === "Literal" && typeof name.value === "string" && more.length === 0;
      if (!(literal && !NETWORK_MODULES.test(name.value) && !MODULE_LOADER.test(name.value)))
        context.report({ node: called ? call : node, message: "getBuiltinModule" });
    };
    return {
      'Identifier[name="getBuiltinModule"]': check,
      'Literal[value="getBuiltinModule"]': check,
      'TemplateElement[value.cooked="getBuiltinModule"]': check,
    };
  },
};

const linter = new Linter({ configType: "flat" });
const STATIC_CHECKS = [
  {
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
    plugins: { b316: { rules: { imports: importsRule, "get-builtin-module": getBuiltinModuleRule } } },
    rules: {
      "b316/imports": "error",
      // ESLint's scope analysis: a reference that no declaration in the module binds.
      "no-restricted-globals": ["error", ...NETWORK_GLOBALS],
      "no-restricted-properties": ["error", ...["globalThis", "global", "self"].flatMap((object) => NETWORK_GLOBALS.map((property) => ({ object, property })))],
      "b316/get-builtin-module": "error",
    },
  },
];

const analysed = new Map();

/** One compiled module: the specifiers it loads, and the source of each network global or getBuiltinModule use in it. */
function analyse(file) {
  if (!analysed.has(file)) {
    const text = readFileSync(file, "utf8");
    imported = [];
    // Comments stay in the build: an eslint-disable or rule comment there must not switch a check off.
    const messages = linter.verify(text, STATIC_CHECKS, { filename: path.basename(file), allowInlineConfig: false });
    const fatal = messages.find((message) => message.fatal);
    assert.equal(fatal, undefined, `${file}: ${fatal?.message}`);
    const lines = text.split("\n");
    const source = ({ line, column, endLine, endColumn }) => lines[line - 1].slice(column - 1, endLine === line ? endColumn - 1 : undefined);
    analysed.set(file, { specifiers: imported, uses: messages.map(source) });
  }
  return analysed.get(file);
}

/**
 * Everything `file` loads, directly or through the other modules under `root` (paths relative to
 * `root`, or package and built-in names), and the network globals and getBuiltinModule uses in
 * those modules, as "<module>: <source>".
 */
function importClosure(root, file) {
  const local = new Set();
  const other = new Set();
  const uses = [];
  const pending = [file];
  while (pending.length) {
    const next = pending.pop();
    if (local.has(next)) continue;
    local.add(next);
    if (!/\.m?js$/.test(next)) continue;
    const found = analyse(next);
    uses.push(...found.uses.map((use) => `${path.relative(root, next).split(path.sep).join("/")}: ${use}`));
    for (const spec of found.specifiers) {
      if (spec.startsWith(".")) pending.push(path.resolve(path.dirname(next), spec));
      else other.add(spec);
    }
  }
  return { modules: [...[...local].map((f) => path.relative(root, f).split(path.sep).join("/")), ...other], uses };
}

/**
 * For each module under <root>/knowledge/ other than discover.js: the transport, discover.js,
 * network modules, node:module and computed imports it loads, then the network globals and
 * getBuiltinModule uses in what it loads.
 */
function waysOut(root) {
  const found = {};
  for (const name of readdirSync(path.join(root, "knowledge"), { recursive: true })) {
    const module = `knowledge/${String(name).split(path.sep).join("/")}`;
    if (!module.endsWith(".js") || module === "knowledge/discover.js") continue;
    const { modules, uses } = importClosure(root, path.join(root, module));
    const hits = [
      ...modules.filter(
        (m) => TRANSPORT.includes(m) || m === "knowledge/discover.js" || NETWORK_MODULES.test(m) || MODULE_LOADER.test(m) || m === "<computed>",
      ),
      ...uses,
    ];
    if (hits.length) found[module] = hits;
  }
  return found;
}

test("in build/, nothing a knowledge module but discover.js loads can reach the network; discover.js opens the session (static)", () => {
  assert.deepEqual(waysOut(BUILD), {});
  // The walk finds the one way in: discover.js loads the runner, the session and the transport, and opens the session.
  const discover = path.join(BUILD, "knowledge", "discover.js");
  const { modules } = importClosure(BUILD, discover);
  for (const module of TRANSPORT) assert.ok(modules.includes(module), module);
  assert.ok(analyse(discover).specifiers.includes("../runner.js"));
  assert.match(readFileSync(discover, "utf8"), /\bwithExecutor\(/);
  // The checks see real code: the session falls back to the global fetch.
  assert.ok(analyse(path.join(BUILD, "session.js")).uses.includes("fetch"));
});

test("the static test catches each way a module could reach the network without importing a network module", () => {
  const root = tempDir("ai4snow-fake-build-");
  const files = {
    "runner.js": 'import "./session.js";\nexport const withExecutor = () => 1;\n',
    "session.js": 'import "./http.js";\n',
    "http.js": 'import https from "node:https";\nexport default https;\n',
    "util.js": "export const go = (url) => fetch(url);\n",
    "knowledge/discover.js": 'import { withExecutor } from "../runner.js";\nwithExecutor();\n',
    // Imports, also through another module, re-exported, dynamic or computed.
    "knowledge/view.js": 'import { helper } from "./helper.js";\nexport const v = helper;\n',
    "knowledge/helper.js": 'export { withExecutor as helper } from "../runner.js";\n',
    "knowledge/pages/lazy.js": 'export const load = () => import("../../session.js");\n',
    "knowledge/raw.js": 'import * as tls from "node:tls";\nexport { tls };\n',
    "knowledge/computed.js": 'const name = "../runner.js";\nexport const load = () => import(name);\n',
    "knowledge/uses-discover.js": 'export * from "./discover.js";\n',
    // A loader without an import of the loaded module.
    "knowledge/required.js":
      'import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\nexport const h = load("../http.js");\n',
    "knowledge/created.js": 'import module from "node:module";\nexport const h = module.createRequire(import.meta.url)("node:https");\n',
    "knowledge/aliased.js": 'const { getBuiltinModule: g } = process;\nexport const socket = g("node:net");\n',
    "knowledge/builtin.js": 'export const socket = process.getBuiltinModule("node:net");\n',
    "knowledge/builtin-loader.js": 'export const r = process.getBuiltinModule("node:module").createRequire(import.meta.url)("../runner.js");\n',
    "knowledge/builtin-computed.js": 'const name = "node:" + "net";\nexport const socket = process.getBuiltinModule(name);\n',
    "knowledge/free-require.js": 'export const h = require("../http.js");\n',
    // Network globals, also in a module that a knowledge module loads.
    "knowledge/bare-fetch.js": "export const go = (url) => fetch(url);\n",
    "knowledge/sockets.js": "export const open = (url) => [new WebSocket(url), new EventSource(url)];\n",
    "knowledge/global-fetch.js": "export const go = (url) => globalThis.fetch(url);\n",
    "knowledge/shared.js": 'export { go } from "../util.js";\n',
    // ESLint comments in the module change nothing.
    "knowledge/disabled-line.js": "// eslint-disable-next-line no-restricted-globals\nexport const go = (url) => fetch(url);\n",
    "knowledge/disabled-file.js":
      '/* eslint-disable */\n/* eslint no-restricted-properties: "off" */\n/* global WebSocket */\n' +
      'export const socket = process.getBuiltinModule("node:net");\nexport const go = (url) => globalThis.fetch(url);\nexport const open = (url) => new WebSocket(url);\n',
    // Passes: no network module, a local named fetch, SQLite by its literal name.
    "knowledge/clean.js": 'import { readFileSync } from "node:fs";\nimport data from "./packs.json" with { type: "json" };\nexport { readFileSync, data };\n',
    "knowledge/packs.json": "{}\n",
    "knowledge/local-fetch.js": "export function go(fetch, url) {\n  return fetch(url);\n}\n",
    "knowledge/sqlite.js": 'export const sqlite = process.getBuiltinModule("node:sqlite");\n',
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  assert.deepEqual(waysOut(root), {
    "knowledge/view.js": ["runner.js", "session.js", "http.js", "node:https"],
    "knowledge/helper.js": ["runner.js", "session.js", "http.js", "node:https"],
    "knowledge/pages/lazy.js": ["session.js", "http.js", "node:https"],
    "knowledge/raw.js": ["node:tls"],
    "knowledge/computed.js": ["<computed>"],
    "knowledge/uses-discover.js": ["knowledge/discover.js", "runner.js", "session.js", "http.js", "node:https"],
    "knowledge/required.js": ["node:module"],
    "knowledge/created.js": ["node:module"],
    "knowledge/aliased.js": ["knowledge/aliased.js: getBuiltinModule"],
    "knowledge/builtin.js": ['knowledge/builtin.js: process.getBuiltinModule("node:net")'],
    "knowledge/builtin-loader.js": ['knowledge/builtin-loader.js: process.getBuiltinModule("node:module")'],
    "knowledge/builtin-computed.js": ["knowledge/builtin-computed.js: process.getBuiltinModule(name)"],
    "knowledge/free-require.js": ["knowledge/free-require.js: require"],
    "knowledge/bare-fetch.js": ["knowledge/bare-fetch.js: fetch"],
    "knowledge/sockets.js": ["knowledge/sockets.js: WebSocket", "knowledge/sockets.js: EventSource"],
    "knowledge/global-fetch.js": ["knowledge/global-fetch.js: globalThis.fetch"],
    "knowledge/shared.js": ["util.js: fetch"],
    "knowledge/disabled-line.js": ["knowledge/disabled-line.js: fetch"],
    "knowledge/disabled-file.js": [
      'knowledge/disabled-file.js: process.getBuiltinModule("node:net")',
      "knowledge/disabled-file.js: globalThis.fetch",
      "knowledge/disabled-file.js: WebSocket",
    ],
  });
});

// discover is the only way in: every mode passes the same gates.

const KNOWLEDGE = plausible({
  info: { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "" },
  warnings: [],
  datasets: {
    tables: [["t1", "incident", "Incident", "", "global", "0"]],
    fields: [["incident", "number", "Number", "string", "", "40", "0", "0", "1", "1", "global"]],
  },
});

/** A fake instance that answers the instance info script and pages through KNOWLEDGE, with B-802 watermarks. */
function pagingInstance() {
  return fakeFetch(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      if (script.includes("glide.sys.default.tz")) return scriptResult(KNOWLEDGE.info)(call);
      const { file } = DATASETS.find((d) => d.table === pageRequest(script).table);
      return scriptResult(keysetPage(KNOWLEDGE.datasets[file] ?? [], script, { updated: "2026-11-01 10:00:00" }))(call);
    }),
  );
}

/** The history lines of an instance, without B-252's `scrubbed` marker line, which readers skip. */
const historyLines = (env, name) => {
  const file = historyFile(name, dataDir(env));
  return existsSync(file)
    ? readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .filter((line) => line.kind !== "scrubbed")
    : [];
};

const REASON = ["--reason", "map the incident tables"];
const TICKET = ["--ticket", "CHG0001"];
const CONFIRMED = ["--allow-protected", ...REASON, ...TICKET];
const PROTECTED = { protected: true };

/** The value of `flag` in `flags`, or null. */
const flagValue = (flags, flag) => (flags.includes(flag) ? flags[flags.indexOf(flag) + 1] : null);
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The ways to run a discover. Every mode passes every gate below; a new mode (--check, --table,
 * --code) adds a row. `prepare` gives the mode what it reads from (an incremental needs a build).
 */
const DISCOVER_MODES = [
  { mode: "full", argv: [], refresh: "full" },
  {
    mode: "incremental",
    argv: ["--incremental"],
    refresh: "incremental",
    prepare: async (env, name, flags) =>
      assert.equal((await runCli(["discover", "-i", name, ...flags], { env, fetchImpl: pagingInstance().fetchImpl })).exit, 0),
  },
];

/**
 * The gates every discover mode shares, as built (B-011, B-105, B-107, B-211, B-215, B-257, R-24).
 * Each row differs from a discover that runs in one thing (the profile, the flags, the
 * environment or a held lock); a new gate (B-227's ticket and write-ahead on protected profiles)
 * adds a row, which every mode then passes.
 */
const DISCOVER_GATES = [
  {
    gate: "a protected profile without the user's confirmation is refused",
    profile: PROTECTED,
    flags: [...REASON, ...TICKET],
    exit: 3,
    failure: "protected",
    history: ["blocked"],
    then: ({ json }) => {
      assert.equal(json.needsUserConfirmation, true);
      // B-227: the same message asks for the ticket, unless the profile waives it.
      assert.match(
        json.message,
        /^Instance "prod" is protected\. Ask the user to confirm in chat that the read-only metadata scan may run on prod, and for the ticket \(change or incident\) it belongs to\./,
      );
    },
  },
  {
    gate: "the confirmation without --reason is a usage error",
    profile: PROTECTED,
    flags: ["--allow-protected", ...TICKET],
    exit: 64,
    failure: "usage",
    history: [],
    then: ({ json }) => assert.match(json.message, /needs --reason "<why the run is needed>"$/),
  },
  {
    gate: "the confirmation from CI is refused",
    profile: PROTECTED,
    env: { CI: "true" },
    flags: CONFIRMED,
    exit: 3,
    failure: "protected",
    history: ["blocked"],
  },
  { gate: "TLS verification turned off is refused", env: { NODE_TLS_REJECT_UNAUTHORIZED: "0" }, exit: 64, failure: "config", history: [] },
  // B-227 (OD-30): a protected profile needs a real ticket, a secure transport and its history line first.
  {
    gate: "a confirmed discover on a protected profile without --ticket is a usage error",
    profile: PROTECTED,
    flags: ["--allow-protected", ...REASON],
    exit: 64,
    failure: "usage",
    history: [],
  },
  {
    gate: "a placeholder ticket is a usage error",
    profile: PROTECTED,
    flags: ["--allow-protected", ...REASON, "--ticket", "N/A - no ticket"],
    exit: 64,
    failure: "usage",
    history: [],
  },
  {
    gate: "the insecure-TLS override is refused on a protected profile",
    profile: PROTECTED,
    env: { AI4SNOW_ALLOW_INSECURE_TLS: "1" },
    flags: CONFIRMED,
    exit: 64,
    failure: "config",
    history: [],
  },
  {
    gate: "a risky NODE_OPTIONS flag is refused on a protected profile",
    profile: PROTECTED,
    env: { NODE_OPTIONS: "--inspect" },
    flags: CONFIRMED,
    exit: 64,
    failure: "config",
    history: [],
  },
  {
    gate: "on a protected profile a history line that cannot be written stops the discover before any request",
    profile: PROTECTED,
    setup: (env) => {
      const folder = path.join(dataDir(env), "history");
      rmSync(folder, { recursive: true, force: true });
      mkdirSync(dataDir(env), { recursive: true });
      writeFileSync(folder, "a file where the history folder belongs");
    },
    flags: CONFIRMED,
    exit: 2,
    failure: "io",
    history: [],
  },
  {
    gate: "another discover holds the lock: busy, and the lock stays its holder's",
    lock: { pid: process.pid, host: hostname(), startedAt: new Date().toISOString() },
    exit: 2,
    failure: "busy",
    history: ["started", "finished"],
    then: ({ json, lines, env, name, lock }) => {
      assert.equal(json.startedAt, lock.startedAt);
      assert.deepEqual(lines[1].outcome, { ok: false, failure: "busy", ran: "no" });
      assert.deepEqual(JSON.parse(readFileSync(lockFile(name, dataDir(env)), "utf8")), lock);
    },
  },
  { gate: "a discover runs between a started line, written before the first request, and a finished line", exit: 0, history: ["started", "finished"] },
  {
    gate: "a confirmed discover on a protected profile runs, with its reason and ticket",
    profile: PROTECTED,
    flags: CONFIRMED,
    exit: 0,
    history: ["started", "finished"],
  },
];

for (const { mode, argv, refresh, prepare } of DISCOVER_MODES) {
  for (const gate of DISCOVER_GATES) {
    test(`discover (${mode}): ${gate.gate}`, async () => {
      // The traps stay in place: the fake instance is the only way out.
      running = `discover (${mode}): ${gate.gate}`;
      const isProtected = Boolean(gate.profile?.protected);
      const name = isProtected ? "prod" : "dev";
      const flags = gate.flags ?? [];
      const env = testEnv();
      writeInstance(env, name, gate.profile);
      await prepare?.(env, name, isProtected ? CONFIRMED : []);
      const before = historyLines(env, name).length;
      gate.setup?.(env, name);
      if (gate.lock) {
        mkdirSync(knowledgeDir(name, dataDir(env)), { recursive: true });
        writeFileSync(lockFile(name, dataDir(env)), JSON.stringify(gate.lock));
      }
      const instance = pagingInstance();
      let atFirstRequest;
      const fetchImpl = (...args) => ((atFirstRequest ??= historyLines(env, name).slice(before)), instance.fetchImpl(...args));
      const out = await runCli(["discover", "-i", name, ...argv, ...flags], { env: { ...env, ...gate.env }, fetchImpl });
      assert.equal(out.exit, gate.exit, out.stdout);
      assert.ok(!`${out.stdout}${out.stderr}`.includes("allow-protected"), "no output names the protected flag");
      const lines = historyLines(env, name).slice(before);
      assert.deepEqual(
        lines.map((line) => line.kind),
        gate.history,
      );
      // Every line names the command, the instance and the flags; a started line also the reason and ticket.
      const recorded = { command: "discover", instance: name, flags: { allowProtected: flags.includes("--allow-protected") } };
      const why = { reason: flagValue(flags, "--reason"), ticket: flagValue(flags, "--ticket") };
      for (const line of lines.filter((l) => l.kind === "blocked")) {
        assert.deepEqual({ command: line.command, instance: line.instance, flags: line.flags, failure: line.failure }, { ...recorded, failure: gate.failure });
      }
      for (const line of lines.filter((l) => l.kind === "started")) {
        assert.deepEqual(
          { command: line.command, instance: line.instance, flags: line.flags, reason: line.reason, ticket: line.ticket },
          { ...recorded, ...why },
        );
      }
      if (gate.exit !== 0) {
        assert.equal(out.json.failure, gate.failure);
        assert.deepEqual(instance.calls, [], "nothing was sent");
      } else {
        assert.equal(out.json.refresh.mode, refresh);
        const [started, finished] = lines;
        assert.deepEqual(atFirstRequest, [started], "the started line is written before the first request");
        assert.deepEqual([finished.id, finished.outcome], [started.id, { ok: true, ran: "yes" }]);
        const posted = instance.calls.filter((call) => call.key === "POST sys.scripts.do").map((call) => call.body.get("script"));
        const suffix = `${why.reason ? ` reason: ${why.reason}` : ""}${why.ticket ? ` ticket: ${why.ticket}` : ""}`;
        const trailer = (kind, tail) =>
          new RegExp(`^// ai-4-snow ${escapeRegExp(`${packageVersion()} discover ${started.id}`)} ${kind}${escapeRegExp(tail)}$`, "m");
        // The reason and the ticket are posted once (B-276), on the info script; the page scripts carry the id only.
        const withWhy = posted.filter((script) => trailer("info", suffix).test(script));
        assert.ok(posted.length > 1 && withWhy.length === 1, "the discover's reason and ticket are posted once");
        assert.ok(
          posted.every((script) => script === withWhy[0] || trailer("[a-z_]+ p\\d+", "").test(script)),
          "every other posted script carries the discover's id and no reason",
        );
      }
      gate.then?.({ ...out, lines, env, name, lock: gate.lock });
    });
  }
}

test("discover --refresh is a usage error that names --incremental; no alias, nothing sent or written", async () => {
  running = "discover --refresh";
  for (const flags of [["--refresh"], ["--refresh=true"], ["--incremental", "--refresh"]]) {
    const env = testEnv();
    writeInstance(env, "dev");
    const instance = fakeFetch({});
    const { exit, json } = await runCli(["discover", "-i", "dev", ...flags], { env, fetchImpl: instance.fetchImpl });
    assert.equal(exit, 64, flags.join(" "));
    assert.deepEqual([json.command, json.failure], ["discover", "usage"]);
    assert.equal(
      json.message,
      "discover has no --refresh: --incremental reads only the rows changed since the current build, and code metadata in full (a plain discover reads everything)",
    );
    assert.equal(json.hint, "ai-4-snow discover -i <name> --incremental");
    assert.deepEqual(instance.calls, []);
    assert.equal(existsSync(historyFile("dev", dataDir(env))), false);
  }
  assert.doesNotMatch((await runCli(["discover", "--help"])).stdout, /refresh/);
});
