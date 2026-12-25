// FIX-033: `run` and `check` resolve the knowledge build once. A discover that publishes another
// build while the run is on its way changes nothing the run says of its own, and a build that
// the knowledge rules could not use is a warning that names it, never a silent skip.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveOnce, unreadKnowledge } from "../../build/flags/build.js";
import { LIVE_FILE, STALE_FILE } from "../../build/knowledge/identity.js";
import { LINEAGE_FILE } from "../../build/knowledge/lineage.js";
import { RowIndex } from "../../build/knowledge/row-index.js";
import { BUILDS_DIR, CURRENT_FILE, knowledgeDir, writeKnowledge } from "../../build/knowledge/store.js";
import { assertSchema } from "../support/schema.mjs";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptsBackground } from "../support/fake-fetch.mjs";
import { knowledgeFixture, plausible } from "../support/knowledge.mjs";
import { uninstrumentedEnv } from "../support/timing.mjs";

const DAY = 86_400_000;
const OLD_TAG = "glide-xanadu-07-02-2024__patch1-09-25-2024";
const NEW_TAG = "glide-yokohama-12-18-2024__patch2-03-01-2025";
const HOST = "dev1.service-now.com";
const READ = "var gr = new GlideRecord('incident');\ngr.addQuery('u_fresh', 'x');\ngr.setLimit(1);\ngr.query();\nreturn gr.getRowCount();\n";

const SCOPES = [["0123456789abcdef0123456789abcdef", "x_acme_app", "Acme App", "1.0.0", "Acme", "sys_app", "es_latest", "true"]];
const base = JSON.parse(readFileSync(new URL("../analyzer/kb-mini/extracted.json", import.meta.url), "utf8"));
const kb = ({ tag = OLD_TAG, fields = [], domainSeparated = false, domains } = {}) =>
  plausible({
    ...base,
    info: { ...base.info, instanceName: "dev1", instanceId: "id-1", build: tag, domainSeparated },
    ...(domains ? { domainNames: true } : {}),
    datasets: { ...base.datasets, scopes: SCOPES, fields: [...base.datasets.fields, ...fields], ...(domains ? { domains } : {}) },
  });
const FRESH = ["incident", "u_fresh", "Fresh", "string", "", "40", "0", "0", "1", "0", "global"];

function setup(extracted = kb(), host = HOST) {
  const env = testEnv();
  writeInstance(env, "dev");
  const home = dataDir(env);
  const write = (what, at, on = host) => writeKnowledge("dev", on, what, 1, home, { now: () => new Date(at) }).buildId;
  const build = write(extracted, FIXED_NOW - DAY);
  const root = knowledgeDir("dev", home);
  return { env, home, write, build, root, dir: (id) => path.join(root, BUILDS_DIR, id) };
}

/** An instance on `tag`; `during` runs once, when the first request of the run arrives. */
function instance(tag, during = () => {}, session = {}) {
  const fake = fakeFetch(
    scriptsBackground(
      scriptOutput((m) => [`${m.result}1`, `${m.meta}${JSON.stringify({ capture: {}, build: tag, instanceName: "dev1", instanceId: "id-1", ...session })}`]),
    ),
  );
  let done = false;
  return {
    ...fake,
    fetchImpl: (...args) => {
      if (!done) {
        done = true;
        during();
      }
      return fake.fetchImpl(...args);
    },
  };
}

const run = (ctx, fake, ...args) => runCli(["run", "-", "-i", "dev", ...args], { env: ctx.env, stdin: READ, fetchImpl: fake.fetchImpl });
const check = (ctx, ...args) => runCli(["check", "-", "-i", "dev", ...args], { env: ctx.env, stdin: READ });
const rules = (json) => json.analysis.findings.map((f) => f.rule).filter((rule) => rule.startsWith("KB-UNKNOWN"));

test("a build published during the run: the verdict, kb.build_id, stale and the warnings describe the build the run started with", async () => {
  const ctx = setup();
  let published;
  const fake = instance(NEW_TAG, () => (published = ctx.write(kb({ tag: NEW_TAG, fields: [FRESH], domainSeparated: true }), FIXED_NOW)));
  const { exit, json } = await run(ctx, fake);
  assert.equal(exit, 0);
  assert.notEqual(published, ctx.build);
  assert.equal(readFileSync(path.join(ctx.root, CURRENT_FILE), "utf8").trim(), published);
  // u_fresh is a field of the new build only.
  assert.deepEqual(rules(json), ["KB-UNKNOWN-FIELD"]);
  assert.deepEqual(json.analysis.knowledge, { build: ctx.build, stale: false });
  assert.equal(json.kb.build_id, ctx.build);
  assert.equal(json.kb.stale.reason, "build");
  assert.ok(!(json.warnings ?? []).some((line) => line.includes("domain separated")), "the new build's domain separation is not this run's");
  // STALE.md is about the build on disk, which this instance does not contradict; live.json is the instance's.
  assert.equal(existsSync(path.join(ctx.root, STALE_FILE)), false);
  assert.equal(JSON.parse(readFileSync(path.join(ctx.root, LIVE_FILE), "utf8")).build, NEW_TAG);
});

test("a build published during the run that the instance contradicts gets its own STALE.md; the run's kb stays about its build", async () => {
  const ctx = setup();
  let published;
  const fake = instance(OLD_TAG, () => (published = ctx.write(kb({ tag: NEW_TAG }), FIXED_NOW)));
  const { json } = await run(ctx, fake);
  assert.deepEqual(json.kb, { build_id: ctx.build, stale: false });
  assert.match(readFileSync(path.join(ctx.root, STALE_FILE), "utf8"), new RegExp(`build=${published} stale=build`));
});

test("a first build published during the run is not the run's: its knowledge was missing", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const fake = instance(OLD_TAG, () => writeKnowledge("dev", HOST, kb(), 1, dataDir(env), { now: () => new Date(FIXED_NOW) }));
  const { json } = await run({ env }, fake);
  assert.equal(json.knowledge.status, "missing");
  assert.equal(json.kb, undefined);
  assert.equal(json.warnings, undefined);
});

test("a build published during the run does not change the domain the run names", async () => {
  const domain = "d0000000000000000000000000000002";
  const session = { sessionDomain: domain };
  const ctx = setup(kb({ domainSeparated: true }));
  const apart = await run(
    ctx,
    instance(OLD_TAG, () => ctx.write(kb({ tag: NEW_TAG }), FIXED_NOW), session),
  );
  assert.equal(apart.json.domain?.sysId, domain, "the run's own build is domain separated");
  const plain = setup();
  const { json } = await run(
    plain,
    instance(OLD_TAG, () => plain.write(kb({ tag: NEW_TAG, domainSeparated: true }), FIXED_NOW), session),
  );
  assert.equal(json.domain, undefined, "only the build published meanwhile is");
});

test("run --kb: a build published during the run changes neither the checked build's verdict nor its stale", async () => {
  const ctx = setup();
  const fake = instance(OLD_TAG, () => ctx.write(kb({ tag: NEW_TAG, fields: [FRESH] }), FIXED_NOW));
  const { json } = await run(ctx, fake, "--kb", ctx.build);
  assert.deepEqual(json.analysis.knowledge, { build: ctx.build, stale: false });
  assert.deepEqual(json.kb, { checked: ctx.build, current: true, stale: false });
});

const WRITE =
  "var gr = new GlideRecord('incident');\ngr.addQuery('state', '99');\ngr.setLimit(1);\ngr.query();\nwhile (gr.next()) {\n  gr.setValue('u_fresh', 'x');\n  gr.update();\n}\n";
const REASON = ["--write", "--reason", "test"];
const said = (ctx, file, effect) =>
  `knowledge build ${ctx.build} of instance "dev" is not whole (no ${file}.tsv): ${effect}. Ask the user whether to rebuild it: ai-4-snow discover -i dev`;
const SKIPPED = "the checks that need it were skipped";
const PARTLY = `${SKIPPED} for a script that reads; a write may be refused for a table that exists`;
const damaged = (file, extracted) => {
  const ctx = setup(extracted);
  rmSync(path.join(ctx.dir(ctx.build), `${file}.tsv`));
  return ctx;
};
const judge = (ctx, script, ...args) => runCli(["check", "-", "-i", "dev", ...args], { env: ctx.env, stdin: script });

for (const [file, effect, read, write] of [
  // What each build still finds: in READ, the unknown field u_fresh; in WRITE, it and the choice 99 of state.
  ["tables", PARTLY, [], ["KB-UNKNOWN-TABLE"]],
  ["fields", SKIPPED, [], []],
  ["choices", SKIPPED, ["KB-UNKNOWN-FIELD"], ["KB-UNKNOWN-FIELD"]],
  ["scopes", SKIPPED, ["KB-UNKNOWN-FIELD"], ["KB-CHOICE-VALUE", "KB-UNKNOWN-FIELD"]],
]) {
  test(`a build without ${file}.tsv: check, run and the dry run name it, and only the checks that need it are skipped`, async () => {
    const ctx = damaged(file);
    const warning = said(ctx, file, effect);
    const kbRules = (json) => [...new Set(json.analysis.findings.map((f) => f.rule).filter((rule) => rule.startsWith("KB-")))].sort();
    const checked = await check(ctx);
    assert.equal(checked.exit, 0);
    assertSchema(checked.json, 0);
    assert.deepEqual(checked.json.warnings, [warning]);
    assert.deepEqual(kbRules(checked.json), read);
    assert.equal(checked.json.analysis.knowledge.build, ctx.build);
    assert.deepEqual((await run(ctx, instance(OLD_TAG), "--dry-run")).json.warnings, [warning]);
    const ran = (await run(ctx, instance(OLD_TAG))).json;
    assert.deepEqual(ran.warnings, [warning]);
    assert.deepEqual(ran.kb, { build_id: ctx.build, stale: false });
    // A write is judged by all that is left, with --write or as the analyzer finds it.
    for (const args of [[], REASON]) {
      const judged = await judge(ctx, WRITE, "--all", ...args);
      assert.deepEqual(judged.json.warnings, [warning]);
      assert.deepEqual(kbRules(judged.json), write, args.join(" "));
    }
    const sent = await runCli(["run", "-", "-i", "dev", "--dry-run", ...REASON], { env: ctx.env, stdin: WRITE });
    // Without the fields no table is known to have no script field, so the write is WRITE-CODE (FIX-255).
    assert.equal(sent.exit, write.length || file === "fields" ? 3 : 0, "an unknown name, or fields that cannot be read, refuse the write");
  });
}

// FIX-255: x_acme_wo_rule has a script field that only the knowledge names; x_acme_wo_order has none.
const RULE_TABLE = "x_acme_wo_rule";
const ORDER_TABLE = "x_acme_wo_order";
const insertOf = (table) => `var r = new GlideRecord('${table}');\nr.initialize();\nr.setValue('sys_id', 'x');\nr.insert();\n`;
const readOf = (table) => `var r = new GlideRecord('${table}');\nr.setLimit(1);\nr.query();\nreturn r.getRowCount();\n`;
const codeOf = (json) => json.analysis.findings.filter((f) => f.rule === "WRITE-CODE").map((f) => [f.table, f.action, f.unlock]);
const refusedCode = (table) => [[table, "block", `--allow WRITE-CODE:${table}`]];
const codeMessage = (json) => json.analysis.findings.find((f) => f.rule === "WRITE-CODE")?.message;
const UNREAD_FIELDS = /may have a script field: the fields of the instance's knowledge build could not be read\. .*ai-4-snow discover/;
const fieldsFile = (ctx) => path.join(ctx.dir(ctx.build), "fields.tsv");
const BIN = fileURLToPath(new URL("../../build/bin.js", import.meta.url));
/** Runs `check` in a process of its own with a time limit: a read that waits for a pipe's writer blocks its whole process, where no test timeout ends it. */
function checkInTime(ctx, what, input, ...flags) {
  const child = spawnSync(process.execPath, [BIN, "check", "-", "-i", "dev", ...flags], {
    env: uninstrumentedEnv(ctx.env),
    input,
    timeout: 20_000,
    killSignal: "SIGKILL",
    encoding: "utf8",
  });
  assert.equal(child.error, undefined, `check waits for ${what}`);
  return child;
}
/** Puts a pipe in the place of `file`, then checks a read and a write in time. */
function pipeAt(ctx, file) {
  rmSync(file, { force: true });
  execFileSync("mkfifo", [file]);
  checkInTime(ctx, path.basename(file), readOf(RULE_TABLE));
  checkInTime(ctx, path.basename(file), insertOf(RULE_TABLE), ...REASON);
}
/** index.db could answer for a file that cannot be read: each such case runs with it and without it. */
const UNREAD = [
  ["gone", "no fields.tsv", (ctx) => rmSync(fieldsFile(ctx))],
  ["a folder in its place", "fields.tsv cannot be read", (ctx) => (rmSync(fieldsFile(ctx)), mkdirSync(fieldsFile(ctx)))],
  ...(process.platform === "win32"
    ? []
    : [
        ["a pipe in its place", "fields.tsv cannot be read", (ctx) => pipeAt(ctx, fieldsFile(ctx))],
        ["a link to a device", "fields.tsv cannot be read", (ctx) => (rmSync(fieldsFile(ctx)), symlinkSync("/dev/null", fieldsFile(ctx)))],
      ]),
  // Windows and root read a file of any mode.
  ...(process.platform === "win32" || process.getuid?.() === 0
    ? []
    : [
        ["closed", "fields.tsv cannot be read", (ctx) => chmodSync(fieldsFile(ctx), 0)],
        [
          "closed, without index.db",
          "fields.tsv cannot be read",
          (ctx) => (chmodSync(fieldsFile(ctx), 0), rmSync(path.join(ctx.dir(ctx.build), "index.db"), { force: true })),
        ],
      ]),
];

test("a build with its fields.tsv: only the table with a script field is WRITE-CODE, and its message is the dictionary's", async () => {
  const ctx = setup();
  const code = await judge(ctx, insertOf(RULE_TABLE), ...REASON);
  assert.equal(code.exit, 3);
  assert.deepEqual(codeOf(code.json), refusedCode(RULE_TABLE));
  assert.match(code.json.analysis.findings.find((f) => f.rule === "WRITE-CODE").message, /changes a table with a script field \(the knowledge's dictionary\)/);
  const data = await judge(ctx, insertOf(ORDER_TABLE), ...REASON);
  assert.deepEqual([data.exit, codeOf(data.json), data.json.warnings], [0, [], undefined]);
});

for (const [name, why, damage] of UNREAD) {
  test(`fields.tsv ${name}: a write of any table is WRITE-CODE for check and run, nothing is sent, and a read keeps its verdict (FIX-255)`, async () => {
    const ctx = setup();
    const whole = await judge(ctx, readOf(RULE_TABLE));
    damage(ctx);
    const warning = `knowledge build ${ctx.build} of instance "dev" is not whole (${why}): ${SKIPPED}. Ask the user whether to rebuild it: ai-4-snow discover -i dev`;
    for (const table of [RULE_TABLE, ORDER_TABLE]) {
      const script = insertOf(table);
      const checked = await judge(ctx, script, ...REASON);
      assert.equal(checked.exit, 3, table);
      assertSchema(checked.json, 3);
      assert.deepEqual(checked.json.warnings, [warning]);
      assert.deepEqual(codeOf(checked.json), refusedCode(table));
      assert.match(checked.json.analysis.findings.find((f) => f.rule === "WRITE-CODE").message, UNREAD_FIELDS);
      // Without --write too: the analyzer finds the write.
      assert.deepEqual(codeOf((await judge(ctx, script)).json), refusedCode(table));

      const fake = instance(OLD_TAG);
      const ran = await runCli(["run", "-", "-i", "dev", ...REASON], { env: ctx.env, stdin: script, fetchImpl: fake.fetchImpl });
      assert.deepEqual([ran.exit, ran.json.failure, fake.calls.length], [3, "blocked", 0], table);
      assert.deepEqual(codeOf(ran.json), refusedCode(table));
      // --force is no approval of it; its own --allow is.
      assert.equal((await judge(ctx, script, ...REASON, "--force")).exit, 3);
      assert.equal((await judge(ctx, script, ...REASON, "--allow", `WRITE-CODE:${table}`)).exit, 0);
    }
    const read = await judge(ctx, readOf(RULE_TABLE));
    assert.deepEqual(
      [read.exit, read.json.decision, read.json.mode, read.json.analysis.findings],
      [0, whole.json.decision, "read", whole.json.analysis.findings],
    );
    assert.deepEqual(read.json.warnings, [warning]);
    const sent = await runCli(["run", "-", "-i", "dev"], { env: ctx.env, stdin: readOf(RULE_TABLE), fetchImpl: instance(OLD_TAG).fetchImpl });
    assert.equal(sent.exit, 0);
  });
}

test(
  "a pipe in the place of a row index: check does not wait for it and reads the rows from the TSV (FIX-255)",
  { skip: process.platform === "win32" },
  async () => {
    const ctx = setup();
    const at = (name) => path.join(ctx.dir(ctx.build), name);
    rmSync(at("index.db"), { force: true });
    pipeAt(ctx, at("fields.idx.json"));
    assert.deepEqual(codeOf((await judge(ctx, insertOf(RULE_TABLE), ...REASON)).json), refusedCode(RULE_TABLE));
    assert.deepEqual(codeOf((await judge(ctx, insertOf(ORDER_TABLE), ...REASON)).json), []);
  },
);

test("a stored row index is taken only while it is newer than its TSV and of its size (CHORE-019)", () => {
  const ctx = setup();
  const dir = ctx.dir(ctx.build);
  const text = readFileSync(fieldsFile(ctx), "utf8");
  // The times are set, so that which check refuses the index is not a matter of how fast the files were written.
  const opened = (tsv, tsvSeconds) => {
    RowIndex.open(dir, "fields");
    writeFileSync(fieldsFile(ctx), tsv);
    utimesSync(fieldsFile(ctx), tsvSeconds, tsvSeconds);
    utimesSync(path.join(dir, "fields.idx.json"), 2000, 2000);
    return RowIndex.open(dir, "fields", false);
  };
  const stored = opened(text, 1000);
  assert.equal(stored.rebuilt, false);
  assert.equal(opened(text, 3000).rebuilt, true, "the TSV is newer");
  const longer = opened(`${text}${text.split("\n").at(-2)}\n`, 1000);
  assert.equal(longer.rebuilt, true, "the TSV has another size");
  assert.equal(longer.size, stored.size + 1);
});

test("RowIndex refuses a TSV that is no regular file, also one put there after it was opened (FIX-255)", { skip: process.platform === "win32" }, () => {
  const ctx = setup();
  const dir = ctx.dir(ctx.build);
  const index = RowIndex.open(dir, "fields", false);
  assert.ok(index.rows(RULE_TABLE).length > 0);
  rmSync(fieldsFile(ctx));
  symlinkSync("/dev/null", fieldsFile(ctx));
  for (const read of [() => index.rows(RULE_TABLE), () => RowIndex.open(dir, "fields", false)]) assert.throws(read, /fields\.tsv is not a regular file/);
  rmSync(fieldsFile(ctx));
  assert.equal(RowIndex.open(dir, "fields", false), undefined);
});

test("a build whose meta counts no field rows does not miss its fields.tsv, gone or unreadable: only its meta.json is named (FIX-255)", async () => {
  for (const damage of [(file) => rmSync(file), (file) => (rmSync(file), mkdirSync(file))]) {
    const ctx = setup();
    const meta = path.join(ctx.dir(ctx.build), "meta.json");
    const stored = JSON.parse(readFileSync(meta, "utf8"));
    writeFileSync(meta, JSON.stringify({ ...stored, counts: { ...stored.counts, fields: 0 } }));
    damage(fieldsFile(ctx));
    const { exit, json } = await judge(ctx, insertOf(RULE_TABLE), ...REASON);
    // Such a meta.json makes the whole build unread, whatever its fields (FIX-318).
    assert.deepEqual([exit, codeOf(json), json.warnings.length], [3, refusedCode(RULE_TABLE), 1]);
    assert.match(codeMessage(json), /could not be read \(the meta\.json of build \S+ cannot be used\)/);
    assert.match(json.warnings[0], /cannot be used \(its meta\.json does not read/);
    // The store takes such a meta for none; resolveOnce itself goes by the count too.
    const build = { id: ctx.build, dir: ctx.dir(ctx.build) };
    const resolved = (fields) => resolveOnce({ home: ctx.home }, "dev", { build, meta: { ...stored, counts: { ...stored.counts, fields } } });
    assert.deepEqual([resolved(0).fieldsUnread, resolved(1).fieldsUnread], [undefined, true]);
  }
});

test("run --kb on a build without fields.tsv, and stale knowledge without it: the write is WRITE-CODE as well (FIX-255)", async () => {
  const ctx = damaged("fields");
  const args = ["run", "-", "-i", "dev", "--dry-run", ...REASON];
  const kbRun = await runCli([...args, "--kb", ctx.build], { env: ctx.env, stdin: insertOf(RULE_TABLE) });
  assert.deepEqual([kbRun.exit, codeOf(kbRun.json)], [3, refusedCode(RULE_TABLE)]);
  writeFileSync(
    path.join(ctx.root, LIVE_FILE),
    JSON.stringify({ format: 1, at: new Date(FIXED_NOW).toISOString(), host: HOST, build: NEW_TAG, instanceName: "dev1", instanceId: "id-1" }),
  );
  const stale = await runCli(args, { env: ctx.env, stdin: insertOf(RULE_TABLE) });
  assert.equal(stale.json.analysis.knowledge.stale, true);
  assert.deepEqual([stale.exit, codeOf(stale.json)], [3, refusedCode(RULE_TABLE)]);
});

test("no fields to miss: an instance without knowledge, and a build of another host, keep the write's verdict (FIX-255)", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  assert.deepEqual(codeOf((await judge({ env }, insertOf(RULE_TABLE), ...REASON)).json), []);
  const other = setup();
  const moved = other.write(kb(), FIXED_NOW, "dev2.service-now.com");
  rmSync(path.join(other.dir(moved), "fields.tsv"));
  assert.deepEqual(codeOf((await judge(other, insertOf(RULE_TABLE), ...REASON)).json), []);
});

// FIX-318: the pointer and the files without which no build can be used. Each way to lose one that the platform can show.
const POSIX = process.platform !== "win32";
const NOT_READ = [
  ["a folder in its place", (file) => (rmSync(file), mkdirSync(file))],
  ...(POSIX ? [["a pipe in its place", (file, ctx) => pipeAt(ctx, file)]] : []),
  ...(POSIX && process.getuid?.() !== 0 ? [["closed", (file) => chmodSync(file, 0)]] : []),
];
const pointer = (ctx) => path.join(ctx.root, CURRENT_FILE);
const inBuild = (name) => (ctx) => path.join(ctx.dir(ctx.build), name);
const ID = "\\d{8}T\\d{6}Z-[0-9a-f]{6}";
const newerMeta = (file) => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), format: 99 }));
/** [the file, how it is lost, the damage, the reason in the message, whether --allow WRITE-CODE:<table> alone lets the write through] */
const LOST = [
  ...NOT_READ.map(([how, damage]) => ["current.txt", how, (ctx) => damage(pointer(ctx), ctx), "its current\\.txt cannot be read"]),
  ["current.txt", "empty", (ctx) => writeFileSync(pointer(ctx), ""), "its current\\.txt cannot be read"],
  ["meta.json", "gone", (ctx) => rmSync(inBuild("meta.json")(ctx)), `build ${ID} has no meta\\.json`],
  ...NOT_READ.map(([how, damage]) => ["meta.json", how, (ctx) => damage(inBuild("meta.json")(ctx), ctx), `the meta\\.json of build ${ID} cannot be used`]),
  ["meta.json", "cut short", (ctx) => writeFileSync(inBuild("meta.json")(ctx), "{"), `the meta\\.json of build ${ID} cannot be used`],
  ["meta.json", "without an object", (ctx) => writeFileSync(inBuild("meta.json")(ctx), "null"), `the meta\\.json of build ${ID} cannot be used`],
  ["the build", "gone", (ctx) => rmSync(ctx.dir(ctx.build), { recursive: true }), `build ${ID} is gone`],
  ["tables.tsv", "gone", (ctx) => rmSync(inBuild("tables.tsv")(ctx)), `build ${ID} has no tables\\.tsv`, false],
  ...NOT_READ.map(([how, damage]) => [
    "tables.tsv",
    how,
    (ctx) => damage(inBuild("tables.tsv")(ctx), ctx),
    `build ${ID} has a tables\\.tsv that cannot be read`,
  ]),
  [
    "tables.tsv",
    "a folder in its place, without index.db",
    (ctx) => (NOT_READ[0][1](inBuild("tables.tsv")(ctx)), rmSync(inBuild("index.db")(ctx), { force: true })),
    `build ${ID} has a tables\\.tsv that cannot be read`,
  ],
];

for (const [file, how, damage, why, allowed = true] of LOST) {
  test(`${file} ${how}: a write of any table is WRITE-CODE for check and run, nothing is sent, and a read keeps its verdict (FIX-318)`, async () => {
    const ctx = setup();
    const whole = await judge(ctx, readOf(RULE_TABLE));
    damage(ctx);
    const message = new RegExp(
      `may have a script field: the instance's knowledge could not be read \\(${why}\\)\\. Ask the user whether to rebuild it with ai-4-snow discover`,
    );
    for (const table of [RULE_TABLE, ORDER_TABLE]) {
      const script = insertOf(table);
      const checked = await judge(ctx, script, ...REASON);
      assert.equal(checked.exit, 3, table);
      assertSchema(checked.json, 3);
      assert.deepEqual(codeOf(checked.json), refusedCode(table));
      assert.match(codeMessage(checked.json), message);
      assert.deepEqual(codeOf((await judge(ctx, script)).json), refusedCode(table), "without --write the analyzer finds the write");
      assert.equal((await judge(ctx, script, ...REASON, "--force")).exit, 3, "--force is no approval of it");
      assert.equal((await judge(ctx, script, ...REASON, "--allow", `WRITE-CODE:${table}`)).exit, allowed ? 0 : 3);

      const fake = instance(OLD_TAG);
      const ran = await runCli(["run", "-", "-i", "dev", ...REASON], { env: ctx.env, stdin: script, fetchImpl: fake.fetchImpl });
      assert.deepEqual([ran.exit, ran.json.failure, fake.calls.length], [3, "blocked", 0], table);
      assert.deepEqual(codeOf(ran.json), refusedCode(table));
    }
    const read = await judge(ctx, readOf(RULE_TABLE));
    assert.deepEqual(
      [read.exit, read.json.decision, read.json.mode, read.json.analysis.findings],
      [0, whole.json.decision, "read", whole.json.analysis.findings],
    );
    const sent = await runCli(["run", "-", "-i", "dev"], { env: ctx.env, stdin: readOf(RULE_TABLE), fetchImpl: instance(OLD_TAG).fetchImpl });
    assert.equal(sent.exit, 0);
  });
}

test("a build that a newer version wrote: a write is WRITE-CODE, and its message names the upgrade before discover (FIX-318)", async () => {
  const ctx = setup();
  newerMeta(inBuild("meta.json")(ctx));
  const { exit, json } = await judge(ctx, insertOf(ORDER_TABLE), ...REASON);
  assert.deepEqual([exit, codeOf(json)], [3, refusedCode(ORDER_TABLE)]);
  assert.match(codeMessage(json), /\(a newer version of ai-4-snow wrote build \S+\)\. Ask the user to upgrade ai-4-snow first, or else .*ai-4-snow discover/);
});

test("current.txt is gone, or a complete build takes the named one's place: writes are judged by that build, as a whole one (FIX-318)", async () => {
  const whole = setup();
  const expected = codeMessage((await judge(whole, insertOf(RULE_TABLE), ...REASON)).json);
  for (const lose of [
    (ctx) => rmSync(pointer(ctx)),
    (ctx) => rmSync(path.join(ctx.dir(ctx.write(kb({ fields: [FRESH] }), FIXED_NOW)), "meta.json")),
    (ctx) => rmSync(ctx.dir(ctx.write(kb({ fields: [FRESH] }), FIXED_NOW)), { recursive: true }),
  ]) {
    const ctx = setup();
    lose(ctx);
    const data = await judge(ctx, insertOf(ORDER_TABLE), ...REASON);
    assert.deepEqual([data.exit, codeOf(data.json)], [0, []]);
    assert.equal(codeMessage((await judge(ctx, insertOf(RULE_TABLE), ...REASON)).json), expected);
  }
});

test("a build that takes the named one's place and cannot be used either: the write is WRITE-CODE (FIX-318)", async () => {
  for (const [damage, why] of [
    [(ctx) => writeFileSync(inBuild("meta.json")(ctx), "{"), /could not be read \(build \S+ is gone\)/],
    [(ctx) => rmSync(inBuild("tables.tsv")(ctx)), /could not be read \(build \S+ has no tables\.tsv\)/],
  ]) {
    const ctx = setup();
    rmSync(ctx.dir(ctx.write(kb({ fields: [FRESH] }), FIXED_NOW)), { recursive: true });
    damage(ctx);
    assert.match(codeMessage((await judge(ctx, insertOf(ORDER_TABLE), ...REASON)).json), why);
  }
  // The only build left is of another host, and the lost one was this host's.
  const ctx = setup();
  const foreign = ctx.write(kb(), FIXED_NOW, "dev2.service-now.com");
  const own = ctx.write(kb({ fields: [FRESH] }), FIXED_NOW + DAY);
  rmSync(ctx.dir(ctx.build), { recursive: true, force: true });
  rmSync(ctx.dir(own), { recursive: true });
  const { json } = await judge(ctx, insertOf(ORDER_TABLE), ...REASON);
  assert.match(json.warnings[1], new RegExp(`^knowledge build ${foreign} .* describes another host`));
  assert.match(codeMessage(json), new RegExp(`could not be read \\(build ${own} is gone\\)`));
});

test("a damaged build of another host, or of another instance, is judged as before: no write turns WRITE-CODE (FIX-318)", async () => {
  const OTHER = "dev2.service-now.com";
  const instanceOf = (id) =>
    JSON.stringify({ format: 1, at: new Date(FIXED_NOW + DAY).toISOString(), host: HOST, build: OLD_TAG, instanceName: "dev1", instanceId: id });
  const damages = [
    ["whole", () => {}],
    ["no tables.tsv", (ctx) => rmSync(inBuild("tables.tsv")(ctx))],
    ["a folder for tables.tsv", (ctx) => (rmSync(inBuild("tables.tsv")(ctx)), mkdirSync(inBuild("tables.tsv")(ctx)))],
    ["no meta.json", (ctx) => rmSync(inBuild("meta.json")(ctx))],
    ["a newer meta.json", (ctx) => newerMeta(inBuild("meta.json")(ctx))],
    ["no meta.json and no instance.json", (ctx) => ["meta.json", "instance.json"].forEach((name) => rmSync(inBuild(name)(ctx)))],
    ["no folder", (ctx) => rmSync(ctx.dir(ctx.build), { recursive: true })],
    ["a folder for current.txt", (ctx) => (rmSync(pointer(ctx)), mkdirSync(pointer(ctx)))],
  ];
  for (const [what, damage] of damages) {
    const moved = setup(kb(), OTHER);
    damage(moved);
    const clone = setup();
    writeFileSync(path.join(clone.root, LIVE_FILE), instanceOf("id-2"));
    damage(clone);
    for (const [kind, ctx] of [
      ["host", moved],
      ["instance", clone],
    ]) {
      const { exit, json } = await judge(ctx, insertOf(RULE_TABLE), ...REASON);
      assert.deepEqual([exit, codeOf(json)], [0, []], `another ${kind}, ${what}`);
    }
    // The same damage where the last run met the build's own instance.
    if (what === "whole") continue;
    const same = setup();
    writeFileSync(path.join(same.root, LIVE_FILE), instanceOf("id-1"));
    damage(same);
    assert.deepEqual(codeOf((await judge(same, insertOf(ORDER_TABLE), ...REASON)).json), refusedCode(ORDER_TABLE), what);
  }
});

test("a build without a usable meta.json is another instance's only where something dates it before the last run (FIX-318)", async () => {
  const cut = "{";
  const ownId = JSON.stringify({ identity: { instanceId: "id-1" } });
  const dated = JSON.stringify({ identity: { instanceId: "id-1" }, discoveredAt: new Date(FIXED_NOW - DAY).toISOString() });
  // [meta.json, whether instance.json is left, when the last run met instance id-2, whether the build counts as another's]
  for (const [meta, identity, at, another] of [
    // instance.json alone names the instance and the time.
    [cut, true, FIXED_NOW + DAY, true],
    [cut, true, FIXED_NOW - 2 * DAY, false],
    // meta.json alone names the instance: without a time, no run is known to be later.
    [ownId, false, FIXED_NOW + DAY, false],
    [dated, false, FIXED_NOW + DAY, true],
    // Nothing names the instance, with a time and without one.
    [JSON.stringify({ discoveredAt: new Date(FIXED_NOW - DAY).toISOString() }), false, FIXED_NOW + DAY, false],
    [cut, false, FIXED_NOW + DAY, false],
  ]) {
    const ctx = setup();
    writeFileSync(inBuild("meta.json")(ctx), meta);
    if (!identity) rmSync(inBuild("instance.json")(ctx));
    rmSync(path.join(ctx.root, LINEAGE_FILE));
    writeFileSync(
      path.join(ctx.root, LIVE_FILE),
      JSON.stringify({ format: 1, at: new Date(at).toISOString(), host: HOST, build: OLD_TAG, instanceName: "dev1", instanceId: "id-2" }),
    );
    const { exit, json } = await judge(ctx, insertOf(ORDER_TABLE), ...REASON);
    assert.deepEqual([exit, codeOf(json)], another ? [0, []] : [3, refusedCode(ORDER_TABLE)], `${meta} ${identity} ${new Date(at).toISOString()}`);
    if (!another) assert.match(codeMessage(json), /\(the meta\.json of build \S+ cannot be used\)/);
  }
});

test("a host that gives no instance key shows no build to be another's: the damaged build counts as unread (FIX-318)", () => {
  const ctx = setup();
  writeFileSync(inBuild("meta.json")(ctx), "{");
  const context = { home: ctx.home };
  const resolved = resolveOnce(context, "dev", undefined);
  const unread = { id: ctx.build, why: `the meta.json of build ${ctx.build} cannot be used` };
  assert.deepEqual(unreadKnowledge(context, "dev", "---", resolved, false), unread);
  assert.deepEqual(unreadKnowledge(context, "dev", HOST, resolved, false), unread);
  assert.equal(unreadKnowledge(context, "dev", "dev2.service-now.com", resolved, false), undefined, "a host with another key does");
});

test("current.txt cannot be read and a build here was this host's: the write is WRITE-CODE, though the build taken is another host's (FIX-318)", async () => {
  const ctx = setup();
  ctx.write(kb(), FIXED_NOW, "dev2.service-now.com");
  writeFileSync(pointer(ctx), "");
  for (const gone of [false, true]) {
    // Once its folder is gone, builds.jsonl still lists it.
    if (gone) rmSync(ctx.dir(ctx.build), { recursive: true });
    assert.match(codeMessage((await judge(ctx, insertOf(ORDER_TABLE), ...REASON)).json), /could not be read \(its current\.txt cannot be read\)/);
  }
});

test("current.txt cannot be read: a build on disk that builds.jsonl does not list counts, and so does a folder without any build (FIX-318)", async () => {
  const unread = async (ctx, what) =>
    assert.match(codeMessage((await judge(ctx, insertOf(ORDER_TABLE), ...REASON)).json) ?? "", /could not be read \(its current\.txt cannot be read\)/, what);
  const ctx = setup();
  const foreign = ctx.write(kb(), FIXED_NOW, "dev2.service-now.com");
  const list = path.join(ctx.root, LINEAGE_FILE);
  const lines = readFileSync(list, "utf8")
    .split("\n")
    .filter((line) => line.includes(`"id":"${foreign}"`));
  assert.equal(lines.length, 1);
  writeFileSync(list, `${lines[0]}\n`);
  writeFileSync(pointer(ctx), "");
  await unread(ctx, "this host's build is on disk only");

  const none = setup();
  rmSync(path.join(none.root, BUILDS_DIR), { recursive: true });
  rmSync(path.join(none.root, LINEAGE_FILE));
  writeFileSync(pointer(none), "");
  await unread(none, "no build at all");
});

test("current.txt is a link to nothing: it is there and cannot be read, with a complete build and without one (FIX-318)", { skip: !POSIX }, async () => {
  for (const left of [true, false]) {
    const ctx = setup();
    rmSync(pointer(ctx));
    symlinkSync(path.join(ctx.root, "nowhere"), pointer(ctx));
    if (!left) rmSync(path.join(ctx.root, BUILDS_DIR), { recursive: true });
    const { exit, json } = await judge(ctx, insertOf(ORDER_TABLE), ...REASON);
    assert.equal(exit, 3);
    assert.match(codeMessage(json), /could not be read \(its current\.txt cannot be read\)/);
  }
});

test("the lost named build is another host's: this host's build taken in its place counts as unread when damaged, and as before when whole (FIX-318)", async () => {
  const folder = (file) => (rmSync(file), mkdirSync(file));
  for (const [damage, why] of [
    [() => {}, undefined],
    [(ctx) => folder(inBuild("tables.tsv")(ctx)), /\(build \S+ has a tables\.tsv that cannot be read\)/],
    [(ctx) => rmSync(inBuild("tables.tsv")(ctx)), /\(build \S+ has no tables\.tsv\)/],
    [(ctx) => writeFileSync(inBuild("meta.json")(ctx), "{"), /\(the meta\.json of build \S+ cannot be used\)/],
    [(ctx) => newerMeta(inBuild("meta.json")(ctx)), /\(a newer version of ai-4-snow wrote build \S+\)\. Ask the user to upgrade/],
  ]) {
    const ctx = setup();
    rmSync(ctx.dir(ctx.write(kb(), FIXED_NOW, "dev2.service-now.com")), { recursive: true });
    damage(ctx);
    const { exit, json } = await judge(ctx, insertOf(ORDER_TABLE), ...REASON);
    assert.deepEqual([exit, codeOf(json)], why ? [3, refusedCode(ORDER_TABLE)] : [0, []], String(why));
    if (why) assert.match(codeMessage(json), why);
  }
});

test("run --kb, and stale knowledge, on a build whose tables.tsv or meta.json cannot be used: the write is WRITE-CODE as well (FIX-318)", async () => {
  for (const name of ["tables.tsv", "meta.json"]) {
    const ctx = setup();
    const file = inBuild(name)(ctx);
    rmSync(file);
    mkdirSync(file);
    const args = ["run", "-", "-i", "dev", "--dry-run", ...REASON];
    const kbRun = await runCli([...args, "--kb", ctx.build], { env: ctx.env, stdin: insertOf(ORDER_TABLE) });
    assert.deepEqual([kbRun.exit, codeOf(kbRun.json)], [3, refusedCode(ORDER_TABLE)], name);
    writeFileSync(
      path.join(ctx.root, LIVE_FILE),
      JSON.stringify({ format: 1, at: new Date(FIXED_NOW).toISOString(), host: HOST, build: NEW_TAG, instanceName: "dev1", instanceId: "id-1" }),
    );
    const stale = await runCli(args, { env: ctx.env, stdin: insertOf(ORDER_TABLE) });
    assert.deepEqual([stale.exit, codeOf(stale.json)], [3, refusedCode(ORDER_TABLE)], name);
  }
});

test("a pipe in the place of any file of the knowledge: check does not wait for it (FIX-318)", { skip: !POSIX }, () => {
  const inRoot = [CURRENT_FILE, LIVE_FILE, STALE_FILE, LINEAGE_FILE, "capabilities.json", "confirmed.json", "deleted-builds.json"];
  const files = ["meta", "instance"].map((name) => `${name}.json`);
  const rows = ["tables", "fields", "choices", "scopes", "script_includes", "domains"].map((name) => `${name}.tsv`);
  const index = ["index.db", "index.db-journal", "index.db-wal", "index.db-shm", "fields.idx.json", "choices.idx.json"];
  for (const name of [...inRoot, ...files, ...rows, ...index]) {
    const ctx = setup();
    const file = inRoot.includes(name) ? path.join(ctx.root, name) : inBuild(name)(ctx);
    // The row indexes are read where index.db does not answer.
    if (name.endsWith(".idx.json")) rmSync(inBuild("index.db")(ctx), { force: true });
    rmSync(file, { force: true });
    execFileSync("mkfifo", [file]);
    checkInTime(ctx, name, WRITE, ...REASON, "--scope", "x_acme_app");
  }
});

test("a build without script_includes.tsv is named, and its names are unknown, not missing", async () => {
  const ctx = damaged("script_includes", knowledgeFixture("acme-dev"));
  const { json } = await judge(ctx, "var h = new x_acme_app.Helper();\nreturn h.run();\n");
  assert.deepEqual(json.warnings, [said(ctx, "script_includes", SKIPPED)]);
  assert.equal(json.analysis.knowledge.build, ctx.build);
});

test("a build without tables.tsv: a script that only reads is still refused for its table with --write, as any write", async () => {
  const ctx = damaged("tables");
  assert.deepEqual(rules((await judge(ctx, READ)).json), []);
  const { exit, json } = await judge(ctx, READ, ...REASON);
  assert.equal(exit, 3);
  assert.deepEqual(rules(json), ["KB-UNKNOWN-TABLE"]);
});

test("a build without tables.tsv: a name that no table can have still blocks a script that reads", async () => {
  const ctx = damaged("tables");
  const { exit, json } = await judge(ctx, "var gr = new GlideRecord('Incident Task');\ngr.setLimit(1);\ngr.query();\nreturn gr.next();\n");
  assert.equal(exit, 3);
  assert.deepEqual(rules(json), ["KB-UNKNOWN-TABLE"]);
});

test("check --scope: an unknown scope is refused, also without tables.tsv; without scopes.tsv none is called unknown", async () => {
  for (const [file, exit] of [
    [undefined, 64],
    ["tables", 64],
    ["scopes", 0],
  ]) {
    const ctx = file ? damaged(file) : setup();
    const checked = await judge(ctx, "return 1;\n", "--scope", "x_acme_nowhere");
    assert.equal(checked.exit, exit, file);
    if (exit === 64) assert.match(checked.stderr + JSON.stringify(checked.json ?? ""), /x_acme_nowhere is not in the knowledge/);
    else assert.deepEqual(checked.json.warnings, [said(ctx, file, SKIPPED)]);
  }
});

test("the build current.txt names lost its meta.json or its folder: check says which, and names the older build it took", async () => {
  for (const [lose, why] of [
    [(dir) => rmSync(path.join(dir, "meta.json")), "has no meta.json"],
    [(dir) => rmSync(dir, { recursive: true }), "is gone"],
  ]) {
    const ctx = setup();
    const current = ctx.write(kb({ fields: [FRESH] }), FIXED_NOW);
    lose(ctx.dir(current));
    const lost = `knowledge build ${current} of instance "dev" ${why}: the newest complete build, ${ctx.build}, was taken in its place. Ask the user whether to rebuild it: ai-4-snow discover -i dev`;
    const { json } = await check(ctx);
    assertSchema(json, 0);
    assert.deepEqual(json.warnings, [lost]);
    assert.equal(json.analysis.knowledge.build, ctx.build);
    // The older build is not whole either: both are named.
    rmSync(path.join(ctx.dir(ctx.build), "choices.tsv"));
    assert.deepEqual((await check(ctx)).json.warnings, [lost, said(ctx, "choices", SKIPPED)]);
  }
});

test("the only build without meta.json, or with one that does not read or is of another format: check says that nothing was checked against it", async () => {
  const UNUSABLE = "cannot be used (its meta.json does not read, or another version of ai-4-snow wrote it)";
  for (const [damage, why] of [
    [(file) => rmSync(file), "has no meta.json"],
    [(file) => writeFileSync(file, "{"), UNUSABLE],
    [(file) => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), format: 99 })), UNUSABLE],
  ]) {
    const ctx = setup();
    damage(path.join(ctx.dir(ctx.build), "meta.json"));
    const { exit, json } = await check(ctx);
    assert.equal(exit, 0);
    assert.equal(json.warnings?.length, 1, why);
    assert.ok(json.warnings[0].startsWith(`knowledge build ${ctx.build} of instance "dev" ${why}: the script was not checked`), json.warnings[0]);
    assert.equal(json.analysis.knowledge, undefined);
  }
});

test("run --kb on a replaced build whose meta.json does not read goes by its line in builds.jsonl; without the line it exits 64 (B-330)", async () => {
  const ctx = setup();
  const current = ctx.write(kb({ tag: NEW_TAG }), FIXED_NOW);
  writeFileSync(path.join(ctx.dir(ctx.build), "meta.json"), "{");
  const { exit, json } = await run(ctx, instance(OLD_TAG), "--kb", ctx.build);
  assert.equal(exit, 0);
  assertSchema(json, 0);
  assert.equal(json.knowledge, undefined);
  // The two builds hold the same rows; the run is judged against the current one, which the instance's tag contradicts.
  const { stale, ...checked } = json.kb;
  assert.deepEqual([checked, stale.reason], [{ checked: ctx.build, current: false, build_id: current, changed: false }, "build"]);
  assert.match(json.warnings[0], new RegExp(`^knowledge build ${ctx.build} is no longer the current one .* ${current}, which holds the same rows`));
  assert.equal(JSON.parse(readFileSync(path.join(ctx.root, LIVE_FILE), "utf8")).build, OLD_TAG);
  assert.match(readFileSync(path.join(ctx.root, STALE_FILE), "utf8"), new RegExp(`build=${current} stale=build`));

  rmSync(path.join(ctx.root, LINEAGE_FILE));
  const fake = instance(OLD_TAG);
  const unproven = await run(ctx, fake, "--kb", ctx.build);
  assert.equal(unproven.exit, 64);
  assert.match(unproven.json.message, new RegExp(`^knowledge build ${ctx.build} is not shown to be of the instance`));
});

test("the approval's input carries the warnings of the knowledge, for check and for run", async () => {
  const ctx = damaged("choices");
  for (const args of [["check"], ["run", "--dry-run"]]) {
    const seen = [];
    await runCli([args[0], "-", "-i", "dev", ...args.slice(1)], { env: ctx.env, stdin: READ, seams: { observeApproval: (input) => seen.push(input) } });
    assert.deepEqual(
      seen.map((input) => input.warnings),
      [[said(ctx, "choices", SKIPPED)]],
      args[0],
    );
  }
});

test("check says why a whole build was not used: another host, or an instance it no longer matches", async () => {
  const other = setup();
  const moved = other.write(kb(), FIXED_NOW, "dev2.service-now.com");
  assert.match(
    (await check(other)).json.warnings[0],
    new RegExp(`^knowledge build ${moved} .* describes another host than the profile points at: the script was not checked`),
  );
  const clone = setup();
  writeFileSync(
    path.join(clone.root, LIVE_FILE),
    JSON.stringify({ format: 1, at: new Date(FIXED_NOW).toISOString(), host: HOST, build: OLD_TAG, instanceName: "dev1", instanceId: "id-2" }),
  );
  assert.match((await check(clone)).json.warnings[0], new RegExp(`^knowledge build ${clone.build} .* no longer matches the instance`));
});

test("no warning without a build, with a whole one, or for another build's leftovers; check writes nothing", async () => {
  const none = testEnv();
  writeInstance(none, "dev");
  assert.equal((await check({ env: none })).json.warnings, undefined);
  const ctx = setup(knowledgeFixture("acme-dev"));
  const files = () => readdirSync(ctx.root, { recursive: true }).map(String).sort();
  // A build whose deletion began, beside the current one (prune).
  mkdirSync(ctx.dir("20200101T000000Z-abcdef"));
  const before = files();
  assert.equal((await check(ctx)).json.warnings, undefined);
  assert.deepEqual(files(), before);
});
