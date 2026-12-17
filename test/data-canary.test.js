// The sink register (B-241; OD-36 C8-1, OD-31 C6): secrets planted in an instance's data reach no output and no file of
// the CLI. It mirrors test/canary.test.js, which follows the user's own password.
//
// A fake instance (eval/fake-glide) holds one secret per masking family in every column `discover` reads, in records
// that scripts return, print, queue as messages and throw, and in pages the CLI cannot read. One flow runs every command
// over it and writes every store. Then each entry of the register (test/support/sinks.mjs) is one test: every stdout and
// stderr of its command, or every file of its store, shows no planted secret in any form, and where the sink holds
// instance data a masked value stands in it, so that nothing passes by being empty. A command, a store or a written file
// without an entry fails; so does each of the mutants, where one column or one text is not masked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { commandNames, invocationOf } from "../build/cli.js";
import { storyKey } from "../build/keys.js";
import { DATASETS, datasetsFor, DOMAINS_DATASET } from "../build/knowledge/extract.js";
import { sqliteStatus } from "../build/knowledge/index-db.js";
import { BUILDS_DIR, CURRENT_FILE, currentBuild, knowledgeDir } from "../build/knowledge/store.js";
import { MARKER } from "../build/mask/index.js";
import { ownerOf, STORE_IDS } from "../build/stores.js";
import { createRuntime, hashId, loadSeed, scriptsPageAnswer } from "../eval/fake-glide/index.mjs";
import { REPO_ROOT } from "../scripts/review-gate.mjs";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, platformLine, scriptOutput, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import * as sinks from "./support/sinks.mjs";
import { hits, plantedSeed, unregistered, VAULT } from "./support/sinks.mjs";
import { tempDir } from "./support/tmp.mjs";

const { COMMANDS, FORMATS, KEYED, NAMED, OUT_FILE, PLACED, PLANTS, STORES, whole, WORDS } = sinks;
const everywhere = [...FORMATS, ...PLACED];
const MASKING = JSON.parse(readFileSync(new URL("../build/mask/masking.json", import.meta.url), "utf8"));

// --- the flow ------------------------------------------------------------------------------------------------

const READ = `var gr = new GlideRecord('${VAULT}'); gr.query(); var rows = []; while (gr.next()) { `;
const COUNTS = `var counts = {}, n = 0, filler = new Array(200).join('-'); ${READ}`;
const SCRIPTS = {
  // The instance's records as a result, as objects under their own keys, as names of a count, as log lines and as session messages.
  "rows.js":
    `var counts = {}; ${READ}counts[gr.getValue('u_note')] = 1; var row = { family: gr.getValue('u_family'), note: gr.getValue('u_note') }; var key = gr.getValue('u_under'); ` +
    "if (key) { row[key] = gr.getValue('u_held'); } rows.push(row); " +
    "gs.info(row.note || gr.getValue('u_named')); gs.addErrorMessage(row.note || gr.getValue('u_named')); gs.addInfoMessage('seen: ' + row.note); } rows.push({ counts: counts }); return rows;",
  // Counts by a value, above the cap: the shape shows 30 names, so one half of them at a time, at its top and one level down.
  "first.js": `${COUNTS}if (n < 25) { counts[gr.getValue('u_note')] = filler; } n++; } return counts;`,
  "second.js": `${COUNTS}if (n >= 25) { counts[gr.getValue('u_note')] = filler; } n++; } return { nested: counts, rows: [counts] };`,
  "big.js": `${READ}for (var i = 0; i < 20; i++) { rows.push({ n: i, note: gr.getValue('u_note') }); } } return rows;`,
  "one.js": "return 1;",
  "writes.js": `${READ}gr.deleteRecord(); }`,
  "throws.js": `var gr = new GlideRecord('${VAULT}'); gr.query(); var all = ''; while (gr.next()) { all += gr.getValue('u_note') + ' ' + gr.getValue('u_named') + '\\n'; } throw new Error(all);`,
};
/** A script that holds secrets itself, as a person may write one: the journal keeps it, and `check` quotes its lines. */
const OWN_LINES = [
  ...everywhere.map(({ text }, i) => `var line${i} = ${JSON.stringify(text)};`),
  ...NAMED.map(({ text }, i) => `var named${i} = ${JSON.stringify(text)};`),
  `var password = ${JSON.stringify(KEYED[0].secret)};`,
];
const OWN = [...OWN_LINES, `var gr = new GlideRecord('${VAULT}'); gr.addQuery('u_token', ${JSON.stringify(NAMED[0].secret)}); gr.query();`, "return 1;"].join(
  "\n",
);

/** A page the CLI does not recognise, with this text on it. */
const unknownPage = (text) => ({ body: `<html><body><h1>Portal</h1><p>${text}</p></body></html>` });

/** Runs every command over planted instances and writes every store. `entry`: another build's main, for a mutant; `steps`: some of its steps only. */
async function flow({ entry, steps = Object.keys(STEPS) } = {}) {
  const env = testEnv();
  const cwd = tempDir("ai4snow-sinks-");
  writeInstance(env, "dev");
  writeInstance(env, "sep", { dataClass: "synthetic" });
  writeInstance(env, "other");
  writeInstance(env, "part");
  for (const [name, text] of Object.entries(SCRIPTS)) writeFileSync(path.join(cwd, name), text);
  const ran = [];
  const go = async (argv, { exit = 0, fetchImpl, ...options } = {}) => {
    const result = await runCli(argv, { env, cwd: () => cwd, now: () => Date.now(), fetchImpl, ...(entry ? { entry } : {}), ...options });
    ran.push({ argv, command: nameOf(argv), ...result });
    assert.equal(result.exit, exit, `${argv.join(" ")}: ${result.stdout.slice(0, 2_000)}`);
    return result;
  };
  const instanceOf = (seed) => fakeFetch(scriptsBackground(scriptsPageAnswer(createRuntime({ seed, timeoutMs: 60_000 })))).fetchImpl;
  const { seed, planted } = plantedSeed(loadSeed(), DATASETS);
  const dev = instanceOf(seed);
  const world = { env, cwd, ran, go, planted, dev, seed, instanceOf };
  for (const name of steps) world[name] = await (STEPS[name] ?? PARTS[name])(world);
  return world;
}

/** The command of an argv as the register names it. */
function nameOf(argv) {
  const { command, subcommand } = invocationOf(argv);
  const name = [command, subcommand].filter(Boolean).join(" ");
  return name === "kb pages build" ? "kb pages" : name;
}

/** The file `--out` names. */
const OUT = "rows.json";
const on = (name, ...argv) => [...argv, "-i", name];

/** The steps of the flow, in order; each reaches some of the sinks. */
const STEPS = {
  local: async ({ env, cwd, go }) => {
    await go(["use", "dev"]);
    await go(["add", "extra", "--host", "example.service-now.com", "--user", "admin"]);
    await go(on("extra", "class", "--lower"), { stdinIsTTY: true, stdin: "internal\nextra\n" });
    await go(["instances"]);
    await go(["guide"]);
    await go(["scratch"]);
    await go(["migrate"]);
    await go(["agent", "recipe", "claude-code"]);
    await go(["agent", "install", "--project", cwd, "--dry-run"]);
    await go(["agent", "uninstall", "--project", cwd, "--dry-run"]);
    await go(["story", "status"], { exit: 3 });
    await go(["approval-key", "show"], { exit: 64 });
    assert.ok(storyKey(dataDir(env), "dev1", "story-1"), "a story's key, as its creation makes it (B-907)");
  },
  discover: async ({ go, dev }) => {
    await go(on("dev", "discover"), { fetchImpl: dev });
  },
  knowledge: async ({ env, go }) => {
    const build = currentBuild("dev", dataDir(env));
    await go(on("dev", "kb", "status"));
    await go(on("dev", "kb", "path"));
    await go(on("dev", "kb", "pages", "build", "--all"));
    for (const id of pageIds(build.dir)) await go(on("dev", "kb", "page", id));
    await go(on("dev", "kb", "table", VAULT));
    await go(on("dev", "kb", "table", VAULT, "--all"));
    await go(on("dev", "kb", "field", `${VAULT}.u_note`));
    await go(on("dev", "kb", "field", `${VAULT}.u_planted_3`));
    await go(on("dev", "kb", "search", "planted"));
    await go(on("dev", "kb", "search", "vault"));
    await go(on("dev", "kb", "find", "vault"));
    for (const file of readdirSync(build.dir).filter((name) => name.endsWith(".tsv")))
      await go(on("dev", "kb", "grep", ".", "--max", "1000", "--in", file.slice(0, -".tsv".length)));
    await go(on("dev", "kb", "erd", VAULT));
    await go(on("dev", "kb", "process", `${VAULT}.u_state`));
    await go(on("dev", "kb", "logic", VAULT, "--diagrams"));
  },
  run: async ({ cwd, go, dev }) => {
    const reason = ["--reason", NAMED[0].text, "--ticket", FORMATS[0].text];
    await go(on("dev", "run", "rows.js", "--max-stdout", "1048576", ...reason), { fetchImpl: dev });
    await go(on("dev", "run", "rows.js", "--max-stdout", "1048576", "--verbose", "--pretty"), { fetchImpl: dev });
    await go(on("dev", "run", "rows.js", "--out", OUT), { fetchImpl: dev });
    const spilled = await go(on("dev", "run", "big.js"), { fetchImpl: dev });
    assert.equal(spilled.json.truncated, true);
    await go(on("dev", "run", "throws.js"), { fetchImpl: dev, exit: 1 });
    // The platform's own lines, and a result that cannot be read.
    const texts = [...everywhere, ...NAMED].map(({ text }) => text);
    const answered = (build) => fakeFetch(scriptsBackground(scriptOutput(build))).fetchImpl;
    const evaluator = (text) => platformLine(`Evaluator: ${text}`);
    const lines = (m) => [...texts, ...texts.map(platformLine), ...texts.map(evaluator), `${m.result}1`, `${m.meta}{"capture":{}}`];
    const { json: printed } = await go(on("dev", "run", "one.js", "--max-stdout", "1048576"), { fetchImpl: answered(lines) });
    assert.equal(printed.platformLog.length, texts.length);
    for (const text of texts) {
      const { json: failed } = await go(on("dev", "run", "one.js"), { fetchImpl: answered(() => [evaluator(text)]), exit: 1 });
      assert.ok(failed.platformError);
    }
    // The shape of a result above the cap: names that a script took from values.
    for (const name of ["first.js", "second.js"]) {
      const { json: capped } = await go(on("dev", "run", name, "--max-result", "1"), { fetchImpl: dev });
      assert.ok(shows(JSON.stringify(capped.resultCapped.shape)), name);
    }
    // A script the instance refuses to compile: its own lines around the error.
    for (let line = 1; line <= OWN_LINES.length + 1; line += 3) {
      writeFileSync(path.join(cwd, "own.js"), [...OWN_LINES, "return 1;"].join("\n"));
      const compile = JSON.stringify({ kind: "compile", detail: { message: "syntax error", line } });
      const refused = await go(on("dev", "run", "own.js"), { fetchImpl: answered((m) => [`${m.precondition}${compile}`, `${m.meta}{"capture":{}}`]), exit: 1 });
      assert.ok(refused.json.error.source.some(shows), `line ${line}`);
    }
    const broken = scriptOutput((m) => [`${m.result}{"note": ${texts.join(" ")}`, `${m.meta}{"capture":{}}`]);
    await go(on("dev", "run", "one.js"), { fetchImpl: fakeFetch(scriptsBackground(broken)).fetchImpl, exit: 1 });
    // A script that holds secrets itself: sent, and refused.
    writeFileSync(path.join(cwd, "own.js"), OWN);
    await go(on("dev", "run", "own.js"), { fetchImpl: dev });
    await go(on("dev", "run", "own.js", "--dry-run"));
    const { json } = await go(on("dev", "history", "list"));
    for (const { id } of json.entries) await go(on("dev", "history", "show", id));
  },
  check: async ({ cwd, go }) => {
    await go(on("dev", "check", "own.js"));
    // A finding quotes the line it is about, of a script in .ai4snow/ only (OD-37): here a line with a secret that does not parse.
    for (const { text } of NAMED) {
      writeFileSync(path.join(cwd, ".ai4snow", "own.js"), `var ok = 1;\nvar line = '', password = ${JSON.stringify(text)} !;\n`);
      await go(on("dev", "check", path.join(".ai4snow", "own.js")), { exit: 3 });
    }
  },
  probe: async ({ go }) => {
    // A page the CLI does not recognise: an excerpt of it is shown, so each text is on one of its own.
    for (const { text } of [...everywhere, ...NAMED]) {
      const page = fakeFetch(scriptsBackground(undefined, { "GET sys.scripts.do": unknownPage(text) })).fetchImpl;
      await go(on("dev", "probe", "--retry-auth"), { fetchImpl: page, exit: 2 });
    }
    // A page that sends elsewhere: its address is shown without the query, with a credential as its user info or in its path.
    for (const { secret } of whole(everywhere).filter(({ secret }) => !/[\s/]/.test(secret))) {
      for (const location of [`https://svc:${encodeURIComponent(secret)}@sso.example.com/login`, `https://sso.example.com/saml/${secret}`]) {
        const away = fakeFetch(scriptsBackground(undefined, { "GET sys.scripts.do": { status: 302, headers: { location } } })).fetchImpl;
        const { json } = await go(on("dev", "probe", "--retry-auth"), { fetchImpl: away, exit: 2 });
        assert.match(json.message, /redirected to https:\/\//);
      }
    }
    const page = fakeFetch(scriptsBackground(undefined, { "GET sys.scripts.do": unknownPage(everywhere[0].text) })).fetchImpl;
    await go(on("dev", "doctor", "--online", "--retry-auth"), { fetchImpl: page, exit: 64 });
  },
  domains: async ({ go, instanceOf }) => {
    const base = loadSeed();
    const domain = hashId("planted domain");
    base.sessionDomain = domain;
    base.tables.sys_domain = { rows: [{ sys_id: domain, name: "ACME", parent: "", type: "", active: true }] };
    const specs = datasetsFor({ domainSeparated: true, sessionDomain: domain }, DATASETS, { scope: "all", names: true });
    const { seed, planted } = plantedSeed(base, specs);
    await go(on("sep", "discover", "--all-domains", "--reason", NAMED[0].text), { fetchImpl: instanceOf(seed) });
    await go(on("sep", "kb", "table", VAULT, "--all"));
    await go(on("sep", "kb", "grep", ".", "--max", "1000"));
    return planted;
  },
  // The states that write the other stores, as test/policy.test.js reaches them.
  stores: async ({ env, go, dev, seed, instanceOf }) => {
    // The probes above left a failed sign-in behind, which the next command waits for.
    // Every choice is gone, so that the list of builds and the run below name the changed tables; then nothing changed (B-330).
    const first = currentBuild("dev", dataDir(env)).id;
    const changed = instanceOf({ ...seed, tables: { ...seed.tables, sys_choice: { ...seed.tables.sys_choice, rows: [] } } });
    assert.equal((await go(on("dev", "discover", "--incremental", "--retry-auth"), { fetchImpl: changed })).json.published, true);
    assert.equal((await go(on("dev", "discover", "--incremental"), { fetchImpl: changed })).json.unchanged, true);
    const { json: older } = await go(on("dev", "run", "one.js", "--kb", first), { fetchImpl: dev });
    assert.ok(older.kb.changed.tables.length > 0 || older.kb.changed.moreTables, JSON.stringify(older.kb));
    // A build of an older masking, replaced more than an hour ago: the next run deletes and records it (FIX-032).
    const knowledge = knowledgeDir("dev", dataDir(env));
    const replaced = readdirSync(path.join(knowledge, BUILDS_DIR)).find((id) => id !== currentBuild("dev", dataDir(env)).id);
    const meta = path.join(knowledge, BUILDS_DIR, replaced, "meta.json");
    const { masking: _masking, ...unstamped } = JSON.parse(readFileSync(meta, "utf8"));
    writeFileSync(meta, JSON.stringify(unstamped));
    const published = new Date(Date.now() - 61 * 60_000);
    utimesSync(path.join(knowledge, CURRENT_FILE), published, published);
    // A run on another build of the platform: the knowledge is stale.
    const properties = { ...seed.properties, "glide.buildtag": "glide-fake-02-02-2026__patch1-fake", instance_id: "fake-instance-1" };
    await go(on("dev", "run", "one.js"), { fetchImpl: instanceOf({ ...seed, properties }) });
    await go(on("dev", "kb", "table", VAULT));
    // After it: a run on another build voids the capability (FIX-005).
    await go(on("dev", "probe", "--capabilities", "--retry-auth"), { fetchImpl: dev });
    await go(on("dev", "run", "writes.js"), { exit: 3 });
    // A discover whose pages stop being pages after the third: its rows wait to be resumed.
    let posts = 0;
    const malformed = scriptResult(everywhere.map(({ text }) => text));
    const answer = scriptsPageAnswer(createRuntime({ seed, timeoutMs: 60_000 }));
    const failing = fakeFetch(scriptsBackground((call) => (++posts > 4 ? malformed(call) : answer(call)))).fetchImpl;
    await go(on("other", "discover"), { fetchImpl: failing, exit: 2 });
    // An optional dataset that fails keeps the platform's reason, which discover and kb status show.
    for (const { text } of [everywhere[0], ...NAMED]) {
      const broken = scriptOutput(() => [platformLine(`Evaluator: ${text}`)]);
      const partly = fakeFetch(
        scriptsBackground((call) => (/var T = \W+sys_ui_policy\W/.test(call.body.get("script")) ? broken(call) : answer(call))),
      ).fetchImpl;
      const { json } = await go(on("part", "discover"), { fetchImpl: partly });
      assert.ok(
        json.warnings.some((warning) => warning.startsWith("ui_policies skipped") && shows(warning)),
        json.warnings.join("\n"),
      );
      await go(on("part", "kb", "status"));
    }
    const login = { body: '<form action="login.do"><input name="user_password"></form>' };
    await go(on("other", "probe"), {
      fetchImpl: fakeFetch(scriptsBackground(undefined, { "POST login.do": login, "GET sys.scripts.do": login })).fetchImpl,
      exit: 2,
    });
  },
  journal: async ({ go }) => {
    const { json } = await go(on("dev", "history", "list"));
    for (const { id } of json.entries) await go(on("dev", "history", "show", id));
    await go(on("dev", "history", "resolve", json.entries[0].id), { exit: 3 });
    await go(on("other", "history", "purge"), { stdinIsTTY: true });
  },
};

const pageIds = (dir) =>
  Object.keys(JSON.parse(readFileSync(path.join(dir, "pages", "manifest.json"), "utf8")).pages).filter((id) => /redacted|vault|index|planted/i.test(id));

/** The flow runs once, inside the first test that needs it (a temp folder outlives no test file). */
let once;
const theFlow = () => (once ??= flow());

/** Every file below the flow's folders, with the store that owns it; the scripts the flow wrote are left out. */
function written({ env, cwd }) {
  const home = env.AI4SNOW_HOME;
  const list = (dir) =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name));
  const below = (root, file) => path.relative(root, file).split(path.sep).join("/");
  const owned = (location, root, file) => ({ file: below(root, file), path: file, store: ownerOf(location, below(root, file))?.store });
  const data = dataDir(env);
  const isData = (file) => !below(data, file).startsWith("../");
  const ours = new Set([...Object.keys(SCRIPTS), "own.js", ".ai4snow/own.js", ".ai4snow/.gitignore", OUT]);
  return [
    ...list(home).map((file) => (isData(file) ? owned("data", data, file) : owned("config", home, file))),
    ...list(cwd)
      .filter((file) => !ours.has(below(cwd, file)))
      .map((file) => owned("working", cwd, file)),
  ];
}

const shows = (text) => text.includes(MARKER);
const none = (where, text) => assert.deepEqual(hits(text), [], `a planted secret shows in ${where}`);

// --- the register --------------------------------------------------------------------------------------------

test("B-241: every command, store and written file has an entry in the sink register", async () => {
  const world = await theFlow();
  assert.deepEqual(unregistered({ commands: commandNames(), stores: STORE_IDS, files: written(world) }), []);
});

test("B-241: the register's own check finds a command, a store and a file without an entry, and an entry of neither", () => {
  const complete = { commands: ["run"], stores: ["spill"], files: [{ file: "out/a.json", store: "spill" }] };
  const register = { commands: { run: { proof: true } }, stores: { spill: { none: "a reason" } } };
  assert.deepEqual(unregistered(complete, register), []);
  const lacks = (change, changed = {}) => unregistered({ ...complete, ...change }, { ...register, ...changed });
  assert.deepEqual(lacks({ commands: ["run", "export"] }), ["the command export has no entry in the sink register"]);
  assert.deepEqual(lacks({ stores: ["spill", "values"] }), ["the store values has no entry in the sink register"]);
  assert.deepEqual(lacks({ files: [{ file: "debug.log", store: undefined }] }), ["no registered store owns the file debug.log"]);
  assert.deepEqual(lacks({ commands: [] }), ["the sink register names the command run, which does not exist"]);
  assert.deepEqual(lacks({}, { stores: { spill: { none: "" } } }), ["the store spill has no entry in the sink register"]);
});

test("B-241: every credential format of the masking has a planted secret, and the finder knows each in every form", () => {
  const formats = [...MASKING.tokens, ...MASKING.text].map(({ id }) => id);
  assert.deepEqual([...new Set(FORMATS.map(({ family }) => family))].sort(), [...new Set(formats)].sort());
  for (const { family, secret } of PLANTS) {
    const bytes = Buffer.from(secret, "utf8");
    const forms = {
      raw: secret,
      "in JSON": JSON.stringify({ a: secret }),
      "in JSON in JSON": JSON.stringify(JSON.stringify([secret])),
      "in a URL": `https://h/x?a=${encodeURIComponent(secret)}`,
      "in a form": new URLSearchParams({ a: secret }).toString(),
      ...Object.fromEntries(
        ["", "x", "xy"].map((before) => [`in base64 after ${before.length}`, Buffer.from(`${before}${secret} and more`).toString("base64")]),
      ),
      "in base64url": Buffer.from(`{"a":"${secret}"}`).toString("base64url"),
      "in a file of bytes": Buffer.concat([Buffer.from([0, 255, 1]), bytes, Buffer.from([0])]),
      "in UTF-16": Buffer.from(secret, "utf16le"),
    };
    for (const [form, text] of Object.entries(forms)) assert.ok(hits(text).includes(family), `${family} ${form}`);
  }
  assert.deepEqual(hits(JSON.stringify({ note: MARKER, sys_id: "0123456789abcdef".repeat(2) })), []);
});

test("B-241: the secrets are planted in every column discover reads, the domains' too", async () => {
  const world = await theFlow();
  const columns = (specs) => specs.flatMap((spec) => spec.fields.filter((field) => field !== "sys_id").map((field) => `${spec.file}.${field}`)).sort();
  assert.deepEqual([...world.planted].sort(), columns(DATASETS));
  assert.deepEqual([...world.domains].sort(), columns(datasetsFor({ domainSeparated: true }, DATASETS, { scope: "all", names: true })));
  assert.ok([...world.domains].some((column) => column.startsWith(`${DOMAINS_DATASET.file}.`)));
});

for (const [command, { proof }] of Object.entries(COMMANDS)) {
  test(`B-241: no planted secret in the output of ${command}`, async () => {
    const runs = (await theFlow()).ran.filter((run) => run.command === command);
    assert.ok(runs.length > 0, "the flow runs it");
    for (const { argv, stdout, stderr } of runs) {
      none(`the stdout of ${argv.join(" ")}`, stdout);
      none(`the stderr of ${argv.join(" ")}`, stderr);
    }
    if (proof)
      assert.ok(
        runs.some(({ stdout }) => shows(stdout)),
        "a masked value stands in its stdout: the instance's data reached it",
      );
  });
}

for (const [store, { proof }] of Object.entries(STORES)) {
  test(`B-241: no planted secret in the files of the store ${store}`, async (t) => {
    if (store === "index-db" && !sqliteStatus().sqlite) return t.skip("this Node.js has no node:sqlite");
    const files = written(await theFlow()).filter((file) => file.store === store);
    assert.ok(files.length > 0, "the flow writes it");
    const texts = files.map((file) => ({ ...file, bytes: readFileSync(file.path) }));
    for (const { file, bytes } of texts) none(file, bytes);
    if (proof)
      assert.ok(
        texts.some(({ bytes }) => shows(bytes.toString("latin1"))),
        "a masked value stands in one of them",
      );
    if (store === "index-db") for (const file of files.filter(({ file }) => file.endsWith("index.db"))) assertIndexClean(file.path);
  });
}

test("B-241: no planted secret in a file named with --out", async () => {
  const { cwd } = await theFlow();
  const text = readFileSync(path.join(cwd, OUT), "utf8");
  none(OUT, text);
  assert.ok(OUT_FILE.proof && shows(text));
});

/** index.db's full-text tables keep lower-cased words, compressed by their prefixes, which no scan of its bytes finds: each planted word is looked up. */
function assertIndexClean(file) {
  const { DatabaseSync } = sqliteStatus().sqlite;
  const db = new DatabaseSync(file);
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE sql LIKE '%fts5%'").all();
    assert.ok(tables.length > 0, "index.db has full-text tables");
    let found = 0;
    for (const { name } of tables) {
      const find = db.prepare(`SELECT count(*) AS n FROM "${name}" WHERE "${name}" MATCH ?`);
      const count = (word) => find.get(`"${word}"*`).n;
      for (const word of WORDS) assert.equal(count(word), 0, `${path.basename(file)}, ${name}: ${word}`);
      found += count("vault") + count("redacted");
    }
    assert.ok(found > 0, "the lookup finds a word that is there");
  } finally {
    db.close();
  }
}

// --- the mutants ---------------------------------------------------------------------------------------------

/** One place of the built CLI where masking is taken out, the steps that reach it and where the register must find it. */
const MUTANTS = [
  {
    name: "a column that discover stores unmasked",
    file: "knowledge/extract.js",
    from: "row.map((value, index) => storedValue(",
    to: 'row.map((value, index) => spec.fields[index] === "condition" ? value : storedValue(',
    steps: ["discover"],
    finds: ({ texts }) => texts("raw"),
  },
  {
    name: "a result's strings",
    file: "redact.js",
    from: "const result = redactValue(run.result, context);",
    to: "const result = { value: run.result, redactions: 0 };",
    steps: ["rows"],
    finds: ({ ran }) => ran.map(({ stdout }) => stdout),
  },
  {
    name: "the name of the update set",
    file: "redact.js",
    from: "name: line(record.name)",
    to: "name: record.name",
    steps: ["rows"],
    finds: ({ ran }) => ran.map(({ stdout }) => stdout),
  },
  {
    name: "the names in a result",
    file: "redact.js",
    from: "const names = entries.map(([key]) => name(key));",
    to: "const names = entries.map(([key]) => key);",
    steps: ["rows"],
    finds: ({ ran }) => ran.map(({ stdout }) => stdout),
  },
];
/** Steps of a mutant that the flow has as a part of a larger one. */
const PARTS = { rows: async ({ go, dev }) => void (await go(on("dev", "run", "rows.js", "--max-stdout", "1048576"), { fetchImpl: dev })) };

for (const { name, file, from, to, steps, finds } of MUTANTS) {
  test(`B-241: a mutant that does not mask ${name} is caught`, async () => {
    const root = tempDir("ai4snow-mutant-");
    for (const part of ["build", "vendor", "schemas", "skills", "package.json"]) cpSync(path.join(REPO_ROOT, part), path.join(root, part), { recursive: true });
    const mutated = path.join(root, "build", ...file.split("/"));
    const source = readFileSync(mutated, "utf8");
    assert.equal(source.split(from).length, 2, "the mutant's place stands once in the build");
    writeFileSync(mutated, source.replace(from, to));
    const { main: entry } = await import(pathToFileURL(path.join(root, "build", "cli.js")).href);
    const world = await flow({ entry, steps });
    const texts = (store) =>
      written(world)
        .filter((one) => one.store === store)
        .map((one) => readFileSync(one.path));
    assert.notDeepEqual(finds({ ...world, texts }).flatMap(hits), []);
  });
}
