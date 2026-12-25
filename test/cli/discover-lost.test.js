// FIX-323 (OD-80): a script of a `discover` that is not answered as a script ends it, in every mode: a CSRF rejection, a
// sign-in page or an HTTP error says nothing of the script's table. No further script, nothing published, the current
// build kept, the staged rows resumable, and the resume gives the rows of an undisturbed discover. Only an HTTP error that
// --resume meets again at the same page of an optional dataset skips that dataset, with its warning.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRuntime, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { loadInstance } from "../../build/config.js";
import { historyFile } from "../../build/history.js";
import { discover } from "../../build/knowledge/discover.js";
import { DATASETS, extract, ExtractError, INSTANCE_SCRIPT, ScriptUnanswered, viewsUnread } from "../../build/knowledge/extract.js";
import { currentBuild, knowledgeDir, lockFile, MIN_TABLES, RAW_DIR, readMeta, REQUIRED_TABLES } from "../../build/knowledge/store.js";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { metadataSeed } from "../support/edit-corpus.mjs";
import { fakeFetch, FORM, scriptOutput, scriptsBackground } from "../support/fake-fetch.mjs";
import { assertSchema } from "../support/schema.mjs";
import { tempDir } from "../support/tmp.mjs";

const HOST = "dev1.service-now.com";
/** What the pages of the answers below hold, and no output may. */
const SECRET = "s3cr3t-page-content";
const CSRF = { status: 403, body: "not authorized" };
const SIGN_IN = { body: `<form action="login.do"><input name="user_name"><input name="user_password">${SECRET}</form>` };
const HTTP_500 = { status: 500, body: `<html>${SECRET}</html>` };
const LOST = [
  ["csrf", CSRF],
  ["auth", SIGN_IN],
  ["unknown", HTTP_500],
];
const ALL = { scope: "all", names: true };
const MODES = {
  plain: { flags: [], options: {} },
  incremental: { flags: ["--incremental"], options: { incremental: true } },
  resume: { flags: [], options: {}, interrupted: true },
  "all-domains": { flags: ["--all-domains", "--reason", "map every tenant"], options: { domains: ALL, domainsReason: "map every tenant" } },
};
/** The command that continues a discover that had `flags` (FIX-297): the reason is a placeholder, never the one given. */
const resumeOf = (flags) =>
  [
    "ai-4-snow discover -i dev --resume",
    ...["--incremental"].filter((f) => flags.includes(f)),
    ...(flags.includes("--all-domains") ? ['--all-domains --reason "<why>"'] : []),
  ].join(" ");
const ENDED = "The session ended early; this command starts a new session and continues from the last stored page";
/** One required and one optional dataset that every mode reads in full, on three pages of the five rows that setup() gives them. */
const PAGED = ["business_rules", "flows"];
const SPECS = DATASETS.map((spec) => (PAGED.includes(spec.file) ? { ...spec, pageSize: 2 } : spec));

/** `<dataset> p<n>` or `info`, from the trailer of a posted script. */
const scriptOf = (posted) => / discover \S+ (info|\S+ p\d+)/.exec(posted)?.[1];

/** A profile `dev` on a domain-separated fake instance. `lose(script, answer)`: that script is answered so until `lose()`. */
function setup() {
  const env = testEnv();
  writeInstance(env, "dev", { dataClass: "synthetic" });
  const home = dataDir(env);
  const seed = metadataSeed(
    (spec) =>
      ({ tables: MIN_TABLES + 5, fields: MIN_TABLES + 45, choices: 5, domains: 0, ...Object.fromEntries(PAGED.map((file) => [file, 5])) })[spec.file] ?? 2,
  );
  REQUIRED_TABLES.forEach((name, n) => (seed.tables.sys_db_object.rows[n].name = name));
  seed.properties = { instance_name: "dev1", instance_id: "f".repeat(32), "glide.buildtag": "glide-test-1", "glide.installation.production": "false" };
  seed.sessionDomain = "global";
  // A loaded machine must not stop a script: the fake counts wall time.
  const runtime = createRuntime({ seed, timeoutMs: 120_000 });
  let lost = {};
  let form = { body: FORM };
  const answer = scriptsPageAnswer(runtime);
  const fake = fakeFetch(
    scriptsBackground(
      (call) => {
        const by = lost[scriptOf(call.body.get("script"))];
        return typeof by === "function" ? by(call) : (by ?? answer(call));
      },
      { "GET cancel_my_transaction.do": { body: "" }, "GET sys.scripts.do": () => form },
    ),
  );
  const since = (before) => {
    const calls = fake.calls.slice(before);
    return { requests: calls.map((c) => c.key), scripts: calls.flatMap((c) => (c.key === "POST sys.scripts.do" ? [scriptOf(c.body.get("script"))] : [])) };
  };
  const root = knowledgeDir("dev", home);
  return {
    env,
    home,
    root,
    runtime,
    checkpoint: path.join(root, "staging", "checkpoint.json"),
    lose: (script, by) => (lost = script ? { [script]: by } : {}),
    loseAll: (by) => (lost = by),
    /** What the form of Scripts - Background is answered with: a sign-in page is a refused sign-in. */
    form: (answer) => (form = answer),
    build: () => currentBuild("dev", home)?.id,
    /** The `outcome` of the journal's last line. */
    outcome: () => JSON.parse(readFileSync(historyFile("dev", home), "utf8").trim().split("\n").at(-1)).outcome,
    builds: () => (existsSync(path.join(root, "builds")) ? readdirSync(path.join(root, "builds")).sort() : []),
    meta: () => readMeta("dev", home, currentBuild("dev", home)),
    /** The CLI. */
    async cli(...argv) {
      const before = fake.calls.length;
      const out = await runCli([...argv, "-i", "dev"], { env, fetchImpl: fake.fetchImpl });
      return { ...out, ...since(before) };
    },
    /** discover() itself, with SPECS and over the same requests, into the profile's data folder or `into`. */
    async discover(options = {}, into = home) {
      const before = fake.calls.length;
      const result = await discover(loadInstance("dev", env), { home: into, datasets: SPECS, fetchImpl: fake.fetchImpl, now: () => FIXED_NOW, ...options });
      return { result, ...since(before) };
    },
  };
}

/** The raw rows of a build, by file. */
const rawOf = (dir) =>
  Object.fromEntries(
    readdirSync(path.join(dir, RAW_DIR))
      .sort()
      .map((name) => [name, readFileSync(path.join(dir, RAW_DIR, name), "utf8")]),
  );

/** What every ended discover shows: `stop` was its last script, it signed out, and the build it began with stays. */
function assertEnded(it, { requests, scripts }, result, stop, kind, builds, label) {
  assert.deepEqual([result.ok, result.failure, result.precondition], [false, kind, undefined], `${label}: ${JSON.stringify(result)}`);
  assert.deepEqual([scripts.at(-1), scripts.filter((s) => s === stop).length], [stop, 1], `${label}: no script after it, and it is not sent again`);
  assert.equal(requests.at(-1), "GET logout.do", `${label}: signed out`);
  assert.deepEqual([it.builds(), it.build()], [builds, builds.at(-1)], `${label}: nothing published, the current build stays`);
  assert.equal(existsSync(lockFile("dev", it.home)), false, `${label}: the lock is released`);
  const where =
    stop === "info" ? /\. Nothing was read and nothing was published\.$/ : new RegExp(`\\. The discover stopped at ${stop.replace(" p", " page ")}: `);
  assert.match(result.message, where, label);
  assert.doesNotMatch(result.message, new RegExp(`${HOST}|tok123|JSESSIONID|${SECRET}`), `${label}: no token, host, cookie or page content`);
  assert.deepEqual(
    [result.reason, result.hint !== undefined],
    kind === "auth" ? ["session_expired", true] : [undefined, result.resumable === true],
    `${label}: the hint of the page's own kind, else the resume command`,
  );
}

for (const [mode, { options, interrupted }] of Object.entries(MODES)) {
  /** Every kind at every place in the plain mode, one kind in turn at each place in the others. */
  const meets = (kind, place) => mode === "plain" || LOST[place % LOST.length][0] === kind;
  test(`FIX-323: discover ${mode}: a session lost at the first, a middle or the last page of a required or an optional dataset ends it, and the resume reads the rows of an undisturbed discover`, async () => {
    const it = setup();
    assert.equal((await it.discover(options)).result.ok, true);
    // A change, so that the resumed discover publishes.
    const choice = it.runtime.rows("sys_choice")[0];
    it.runtime.db.importRow("sys_choice", { ...choice, label: "Renamed", sys_updated_on: "2026-01-02 03:00:00" });
    const undisturbed = rawOf((await it.discover({ ...options, incremental: false }, path.join(it.home, "undisturbed"))).result.dir);
    const first = it.builds();
    let last;
    for (const [kind, answer] of LOST) {
      for (const file of PAGED) {
        for (const page of [1, 2, 3]) {
          if (!meets(kind, PAGED.indexOf(file) * 3 + page)) continue;
          const stop = `${file} p${page}`;
          const label = `${mode} ${kind} ${stop}`;
          if (interrupted) {
            it.lose("tables p1", CSRF);
            assert.equal((await it.discover(options)).result.resumable, true, label);
          }
          it.lose(stop, answer);
          const out = await it.discover({ ...options, ...(interrupted ? { resume: true } : {}) });
          assertEnded(it, out, out.result, stop, kind, last ?? first, label);
          assert.equal(out.result.resumable, true, label);
          assert.ok(!readFileSync(it.checkpoint, "utf8").includes(SECRET), label);
        }
      }
    }
    // Resumed after the last loss, each kind at the last page of the optional dataset.
    for (const [kind, answer] of LOST) {
      it.lose("flows p3", answer);
      assert.equal((await it.discover(options)).result.failure, kind);
      it.lose();
      const resumed = await it.discover({ ...options, resume: true });
      assert.equal(resumed.result.ok, true, `${mode} ${kind}: ${resumed.result.message}`);
      assert.deepEqual(resumed.scripts.slice(0, 2), ["info", "flows p3"], `${mode} ${kind}: from the page that was lost`);
      assert.deepEqual(rawOf(resumed.result.dir), undisturbed, `${mode} ${kind}: the rows of an undisturbed discover`);
      assert.deepEqual(resumed.result.meta.warnings, [], `${mode} ${kind}: no dataset skipped`);
      last = it.builds();
    }
  });

  test(`FIX-323: discover ${mode}: every place resumes to the same rows, first build included`, async () => {
    const it = setup();
    const start = mode === "incremental" ? {} : options;
    const undisturbed = rawOf((await it.discover(start, path.join(it.home, "undisturbed"))).result.dir);
    if (mode === "incremental") assert.equal((await it.discover()).result.ok, true);
    for (const stop of ["business_rules p1", "business_rules p2", "business_rules p3", "flows p1", "flows p2"]) {
      it.lose(stop, HTTP_500);
      assert.equal((await it.discover(options)).result.failure, "unknown", stop);
      it.lose();
      const resumed = await it.discover({ ...options, resume: true });
      assert.equal(resumed.result.ok, true, stop);
      assert.deepEqual(resumed.scripts.slice(0, 2), ["info", stop]);
      assert.deepEqual(rawOf(resumed.result.dir), undisturbed, stop);
    }
  });

  test(`FIX-323: discover ${mode}: the CLI answers a lost session on the info script and on a page with exit 2, its kind and its schema`, async () => {
    const it = setup();
    const { flags } = MODES[mode];
    const places = ["info", "overrides p1", "script_includes p1", "domains p1"];
    assert.equal((await it.cli("discover", ...flags)).exit, 0);
    const builds = it.builds();
    for (const [kind, answer] of LOST) {
      for (const stop of places) {
        if (stop !== "info" && !meets(kind, places.indexOf(stop))) continue;
        const label = `${mode} ${kind} ${stop}`;
        if (interrupted) {
          it.lose("tables p1", CSRF);
          assert.equal((await it.cli("discover")).json.resumable, true, label);
        }
        it.lose(stop, answer);
        const out = await it.cli("discover", ...flags, ...(interrupted ? ["--resume"] : []));
        assert.equal(out.exit, 2, `${label}: ${out.stdout}`);
        assertSchema(out.json, out.exit);
        assertEnded(it, out, out.json, stop, kind, builds, label);
        assert.doesNotMatch(out.stdout + out.stderr, new RegExp(`tok123|JSESSIONID|${SECRET}`), label);
        if (stop !== "info") assert.equal(out.json.hint, `${kind === "auth" ? `${ENDED}: ` : ""}${resumeOf(flags)}`, label);
      }
    }
  });
}

test("FIX-323: an HTTP error at one table twice in a row gives a build without that dataset, with its warning; a plain discover reads it again", async () => {
  const it = setup();
  it.lose("overrides p1", HTTP_500);
  const first = await it.cli("discover");
  assert.deepEqual([first.exit, first.json.failure, first.json.resumable, it.builds()], [2, "unknown", true, []], first.stdout);
  const second = await it.cli("discover", "--resume");
  assert.equal(second.exit, 0, second.stdout);
  assertSchema(second.json, 0);
  const skips = (json) => json.warnings.filter((warning) => warning.includes(" skipped: "));
  assert.equal(skips(second.json).length, 1);
  assert.match(skips(second.json)[0], /^overrides skipped: sys\.scripts\.do answered HTTP 500 without a script result; /);
  assert.ok(it.meta().warnings.includes(skips(second.json)[0]), "the build names it");
  assert.equal(it.meta().counts.overrides, undefined, "unread, not empty");
  assert.equal(it.meta().refresh.datasets.overrides, undefined, "without a watermark, so the next refresh reads it");

  // A plain discover starts over: its first HTTP error there ends it again.
  const build = it.build();
  const plain = await it.cli("discover");
  assert.deepEqual([plain.exit, plain.json.failure, it.build()], [2, "unknown", build], plain.stdout);
  it.lose();
  const healthy = await it.cli("discover");
  assert.deepEqual([healthy.exit, skips(healthy.json), healthy.json.counts.overrides], [0, [], 2], healthy.stdout);
});

test("FIX-323: --incremental: an optional dataset that fails twice in a row keeps the rows of the build the refresh starts from", async () => {
  const it = setup();
  assert.equal((await it.discover()).result.ok, true);
  const before = it.build();
  const rows = rawOf(currentBuild("dev", it.home).dir)["flows.tsv"];
  it.runtime.db.importRow("sys_choice", { ...it.runtime.rows("sys_choice")[0], label: "Renamed", sys_updated_on: "2026-01-02 03:00:00" });
  it.lose("flows p2", HTTP_500);
  assert.equal((await it.discover({ incremental: true })).result.failure, "unknown");
  const { result } = await it.discover({ incremental: true, resume: true });
  assert.equal(result.ok, true, result.message);
  assert.match(result.meta.warnings.join("\n"), new RegExp(`^flows skipped: sys\\.scripts\\.do answered HTTP 500 .*; its rows from build ${before} are kept`));
  assert.equal(rawOf(result.dir)["flows.tsv"], rows);
});

test("FIX-323: --incremental: the plugins failing twice make the refresh read everything, where they need two more failures to be skipped", async () => {
  const it = setup();
  assert.equal((await it.discover()).result.ok, true);
  it.lose("plugins p1", HTTP_500);
  assert.equal((await it.discover({ incremental: true })).result.failure, "unknown");
  const everything = await it.discover({ incremental: true, resume: true });
  assert.deepEqual([everything.result.failure, everything.scripts.filter((s) => s === "plugins p1").length], ["unknown", 2], "skipped, then read again");
  assert.equal(everything.result.hint, "ai-4-snow discover -i dev --resume", "its rows are a full read's");
  const { result } = await it.discover({ resume: true });
  assert.equal(result.ok, true, result.message);
  assert.match(result.meta.warnings.join("\n"), /^plugins skipped: /);
});

test("FIX-323: a CSRF rejection or a sign-in page never skips, however often, and neither does an HTTP error at a required dataset", async () => {
  for (const [stop, kind, answer] of [
    ["overrides p1", "csrf", CSRF],
    ["overrides p1", "auth", SIGN_IN],
    ["tables p1", "unknown", HTTP_500],
    ["info", "unknown", HTTP_500],
  ]) {
    const it = setup();
    it.lose(stop, answer);
    for (const flags of [[], ["--resume"], ["--resume"], ["--resume"]]) {
      const { exit, json, scripts } = await it.cli("discover", ...flags);
      assert.deepEqual([exit, json.failure, scripts.at(-1), it.builds()], [2, kind, stop, []], `${kind} ${stop} ${flags}`);
    }
  }
});

test("FIX-323: only the same page of the same dataset is skipped: another page, another dataset, or a page answered in between fails for the first time", async () => {
  const it = setup();
  const ends = async (script) => {
    it.lose(script, HTTP_500);
    const { result, scripts } = await it.discover({ resume: true });
    assert.deepEqual([result.failure, scripts.at(-1)], ["unknown", script], `${script}: ${JSON.stringify(result)}`);
  };
  it.lose("flows p1", HTTP_500);
  assert.equal((await it.discover()).result.failure, "unknown");
  await ends("flows p2");
  await ends("flows p3");
  await ends("relationships p1");
  // A lost session in between says nothing of the page: the record stays.
  it.lose("relationships p1", CSRF);
  assert.equal((await it.discover({ resume: true })).result.failure, "csrf");
  // The dataset that failed twice is skipped, and the next one that fails ends the discover in its turn.
  it.loseAll({ "relationships p1": HTTP_500, "plugins p1": HTTP_500 });
  const both = await it.discover({ resume: true });
  assert.deepEqual([both.result.failure, both.scripts.at(-1), it.builds()], ["unknown", "plugins p1", []]);
  it.lose();
  const { result } = await it.discover({ resume: true });
  assert.equal(result.ok, true);
  assert.equal(result.meta.warnings.length, 1);
  assert.match(result.meta.warnings[0], /^relationships skipped: /, "the skip stays named after a later resume");
  assert.equal(rawOf(result.dir)["flows.tsv"].trim().split("\n").length, 5, "every page of flows, each once");
});

test("FIX-323: a lost session is no first failure: an HTTP error at the page that it ended at ends the resumed discover", async () => {
  for (const answer of [CSRF, SIGN_IN]) {
    const it = setup();
    it.lose("overrides p1", answer);
    assert.equal((await it.cli("discover")).json.resumable, true);
    it.lose("overrides p1", HTTP_500);
    const out = await it.cli("discover", "--resume");
    assert.deepEqual([out.exit, out.json.failure, out.scripts, it.builds()], [2, "unknown", ["info", "overrides p1"], []]);
  }
});

/** Ends a discover at the first page of `overrides`, changes its checkpoint, and resumes with the same HTTP error there. */
async function resumedWith(change, script = "overrides p1") {
  const it = setup();
  it.lose(script, HTTP_500);
  assert.equal((await it.cli("discover")).json.failure, "unknown");
  const found = JSON.parse(readFileSync(it.checkpoint, "utf8"));
  change(found, it);
  writeFileSync(it.checkpoint, JSON.stringify(found));
  return { it, ...(await it.cli("discover", "--resume")) };
}

test("FIX-323: the checkpoint names the failed page by its number alone, and one that is changed or of another discover skips nothing", async () => {
  // As it stands, the second failure skips the dataset.
  const kept = await resumedWith((found) => assert.deepEqual(found.datasets.overrides, { pages: 0, rows: 0, cursor: "", bytes: 0, unanswered: 1 }));
  assert.equal(kept.exit, 0, kept.stdout);
  for (const [label, change] of [
    ["another page", (found) => (found.datasets.overrides.unanswered = 2)],
    ["no number", (found) => (found.datasets.overrides.unanswered = "1")],
    ["any page", (found) => (found.datasets.overrides.unanswered = true)],
    ["the record on another dataset", (found) => ((found.datasets.flows = found.datasets.overrides), delete found.datasets.overrides)],
    ["another host", (found) => (found.host = "example.service-now.com")],
    ["another build", (found) => (found.build = "glide-other")],
    ["other specs", (found) => (found.specs = "0".repeat(16))],
    ["another masking", (found) => (found.masking = 1)],
    ["an instance on one side only", (found) => (found.instanceId = "")],
  ]) {
    const { it, exit, json } = await resumedWith(change);
    assert.deepEqual([exit, json.failure, it.builds()], [2, "unknown", []], `${label}: ${JSON.stringify(json)}`);
  }
  // Another instance's rows stop the resume before any page (FIX-021).
  const other = await resumedWith((found) => (found.instanceId = "0".repeat(32)));
  assert.deepEqual([other.exit, other.json.failure, other.scripts], [2, "extract", ["info"]]);
});

test("FIX-323: no checkpoint skips a required dataset: neither its failed page nor a skip written into it", async () => {
  const failed = await resumedWith((found) => (found.datasets.tables.unanswered = 1), "tables p1");
  assert.deepEqual([failed.exit, failed.json.failure, failed.it.builds()], [2, "unknown", []]);
  const skipped = await resumedWith((found) => (found.datasets.tables = { pages: 0, rows: 0, cursor: "", bytes: 0, skipped: "gone" }), "tables p1");
  assert.deepEqual([skipped.exit, skipped.json.failure, skipped.it.builds()], [2, "extract", []], skipped.stdout);
});

test("FIX-323: a complete script page that proves no outcome, a script error and a missing table stay the dataset's own failure, on the first discover", async () => {
  const cut = scriptOutput(() => []);
  const missing = scriptOutput((m) => [`${m.result}{"missing":true,"rows":[]}`, `${m.meta}{"capture":{}}`]);
  const throws = scriptOutput((m) => [`${m.error}{"message":"Security restricted"}`, `${m.meta}{"capture":{}}`]);
  for (const [answer, why] of [
    [cut, "without the wrapper's markers"],
    [missing, "table sys_dictionary_override does not exist"],
    [throws, "Security restricted"],
  ]) {
    const it = setup();
    it.lose("overrides p1", answer);
    const out = await it.cli("discover");
    assert.equal(out.exit, 0, out.stdout);
    assert.ok(
      out.json.warnings.some((w) => w.startsWith("overrides skipped: ") && w.includes(why)),
      `${why}: ${out.json.warnings}`,
    );
  }
});

test("FIX-323: by the class of the failure: any but the script's own ends the discover, of the info script too, and extract() as well", async () => {
  const info = { production: "false", instanceName: "dev1", build: "b", war: "", timeZone: "", dateFormat: "", timeFormat: "", domainSeparated: false };
  const reading = (stop, failed) => {
    const posted = [];
    const exec = async (script, { trailer }) => {
      posted.push(scriptOf(trailer));
      if (posted.at(-1) === stop) return { ok: false, ran: "no", logs: [], ...failed };
      return { ok: true, ran: "yes", result: script === INSTANCE_SCRIPT ? info : { rows: [], first: "", last: "", count: 0 }, logs: [] };
    };
    return { posted, done: extract({ formFields: [], exec }) };
  };
  for (const failure of ["csrf", "auth", "instance", "transport", "timeout", "interrupted", "budget"]) {
    for (const stop of ["info", "overrides p1"]) {
      const { posted, done } = reading(stop, { failure });
      await assert.rejects(done, (error) => error instanceof ScriptUnanswered && error instanceof ExtractError && error.failure === failure);
      assert.equal(posted.at(-1), stop);
    }
  }
  for (const own of [{ failure: "script" }, { failure: "unknown" }, {}]) {
    const { warnings } = await reading("overrides p1", { ...own, message: "why" }).done;
    assert.deepEqual(warnings, ["overrides skipped: why"]);
  }
});

test("FIX-323: check of a build whose database views were skipped as unread says that an unknown table may be a view, with the verdict of a build that has them", async () => {
  const script = path.join(tempDir("ai4snow-lost-"), "q.js");
  writeFileSync(script, "var gr = new GlideRecord('u_v_orders');\ngr.setLimit(1);\ngr.query();\nreturn gr.next();\n");
  const finding = async (it) => {
    const { exit, json } = await it.cli("check", script);
    const { action, message } = json.analysis.findings.find(({ rule }) => rule === "KB-UNKNOWN-TABLE");
    assert.deepEqual([exit, action], [0, "warn"], JSON.stringify(json));
    return message;
  };
  const it = setup();
  it.lose("db_views p1", HTTP_500);
  assert.equal((await it.cli("discover")).json.failure, "unknown");
  assert.equal((await it.cli("discover", "--resume")).exit, 0);
  assert.equal(viewsUnread(it.meta()), true);
  assert.match(await finding(it), /It may be a database view: that build has none, as their read failed\./);
  assert.equal(viewsUnread({ counts: {} }), false, "a stored meta.json without warnings costs no knowledge rule");
  // An instance without the table of views, and a build that read them, say nothing of it.
  it.lose(
    "db_views p1",
    scriptOutput((m) => [`${m.result}{"missing":true,"rows":[]}`, `${m.meta}{"capture":{}}`]),
  );
  assert.equal((await it.cli("discover")).exit, 0);
  assert.equal(viewsUnread(it.meta()), false);
  assert.doesNotMatch(await finding(it), /database view/);
  it.lose();
  assert.equal((await it.cli("discover")).exit, 0);
  assert.equal(viewsUnread(it.meta()), false);
  assert.doesNotMatch(await finding(it), /database view/);
});

// FIX-297: the command in `hint` continues the discover that failed, whatever its flags and the failure.
const REASON = "map every tenant";
const FROM_SCRATCH = 'ai-4-snow discover -i dev --all-domains --reason "<why>"';
const ALL_DOMAINS = ["--all-domains", "--reason", REASON];
const refusal = scriptOutput((m) => [`${m.precondition}{"kind":"policy","detail":{"message":"Not now."}}`, `${m.meta}{"capture":{}}`]);
const cutLine = () => {
  throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) });
};
const ENDINGS = [
  ["precondition", refusal, "no"],
  ["csrf", CSRF, "unknown"],
  ["auth", SIGN_IN, "unknown"],
  ["unknown", HTTP_500, "unknown"],
  ["unknown", cutLine, "unknown"],
];

/** The arguments of the command at the end of a hint, with `reason` filled in. */
function commandIn(hint, reason = "still every tenant") {
  const command = /ai-4-snow (discover -i dev --.*)$/.exec(hint)?.[1];
  assert.ok(command, `no command in: ${hint}`);
  return command.split(/ (?=(?:[^"]*"[^"]*")*[^"]*$)/).map((arg) => (arg === '"<why>"' ? reason : arg));
}

/** The CLI with exactly these arguments. */
const run = (it, args) => it.cli(...args.filter((arg, at) => arg !== "-i" && args[at - 1] !== "-i"));

for (const flags of [[], ["--incremental"], ALL_DOMAINS, ["--incremental", ...ALL_DOMAINS]]) {
  test(`FIX-297: discover ${flags.join(" ") || "plain"}: after each failure the hinted command continues at the failed page, and the build keeps its domains`, async () => {
    const it = setup();
    const scope = flags.includes("--all-domains") ? "all" : "session";
    assert.equal((await it.cli("discover", ...flags.filter((flag) => flag !== "--incremental"))).exit, 0);
    const stop = "script_includes p1";
    let n = 0;
    for (const [kind, answer, ran] of ENDINGS) {
      const label = `${flags} ${kind}`;
      // A change, so that the resumed discover publishes.
      it.runtime.db.importRow("sys_choice", { ...it.runtime.rows("sys_choice")[0], label: `Renamed ${++n}`, sys_updated_on: `2026-01-02 03:0${n}:00` });
      it.lose(stop, answer);
      const out = await it.cli("discover", ...flags);
      assert.deepEqual([out.json.failure, out.json.resumable, out.scripts.at(-1)], [kind, true, stop], `${label}: ${out.stdout}`);
      assertSchema(out.json, out.exit);
      assert.equal(out.json.hint, `${kind === "auth" ? `${ENDED}: ` : ""}${resumeOf(flags)}`, label);
      assert.ok(!(out.stdout + out.stderr).includes(REASON), `${label}: the reason given is not shown`);
      assert.deepEqual(it.outcome(), { ok: false, failure: kind, ran }, label);
      it.lose();
      // The resume's own sign-in is refused: its hint first, then the same command.
      it.form(SIGN_IN);
      const refused = await run(it, commandIn(out.json.hint));
      assert.deepEqual([refused.json.reason, refused.json.resumable, refused.scripts], ["credentials", true, []], `${label}: ${refused.stdout}`);
      assert.match(
        refused.json.hint,
        /^Check SN_USER and SN_PASSWORD .*lock the account\. Once that is settled, this command continues from the last stored page: /,
        label,
      );
      assert.deepEqual(it.outcome(), { ok: false, failure: "auth", ran: "no" }, `${label}: no script was sent`);
      it.form({ body: FORM });
      const resumed = await run(it, [...commandIn(refused.json.hint), "--retry-auth"]);
      assert.equal(resumed.exit, 0, `${label}: ${resumed.stdout}`);
      assert.deepEqual(resumed.scripts.slice(0, 2), ["info", stop], `${label}: from the failed page`);
      assert.deepEqual([resumed.json.published, resumed.json.domainScope, it.meta().domainScope], [true, scope, scope], label);
      assert.deepEqual(it.outcome(), { ok: true, ran: "yes" }, label);
    }
  });
}

test("FIX-297: a --resume in other domains than the staged rows sends nothing, keeps them and the build, and names the flags", async () => {
  for (const [flags, wrong, words] of [
    [ALL_DOMAINS, [], /read every domain, so --resume needs --all-domains --reason "<why>" too;/],
    [ALL_DOMAINS, ["--incremental"], /read every domain, so --resume needs/],
    [
      [],
      ALL_DOMAINS,
      /read the session's domains; to read every domain, .* A --resume without --all-domains continues it, and replaces the current build, which/,
    ],
  ]) {
    const it = setup();
    assert.equal((await it.cli("discover", ...ALL_DOMAINS)).exit, 0);
    const build = it.build();
    it.lose("script_includes p1", CSRF);
    assert.equal((await it.cli("discover", ...flags)).json.resumable, true);
    it.lose();
    const checkpoint = readFileSync(it.checkpoint, "utf8");
    const out = await it.cli("discover", "--resume", ...wrong);
    const all = flags.includes("--all-domains");
    assert.deepEqual([out.exit, out.json.failure, out.json.resumable, out.requests], [2, "extract", all ? true : undefined, []], out.stdout);
    assertSchema(out.json, out.exit);
    assert.match(out.json.message, words);
    assert.match(out.json.message, / Nothing was sent and the staged rows are kept$/);
    assert.ok(!(out.stdout + out.stderr).includes(REASON));
    assert.deepEqual([it.build(), readFileSync(it.checkpoint, "utf8")], [build, checkpoint]);
    assert.deepEqual(it.outcome(), { ok: false, failure: "extract", ran: "no" });
    // Who asked for every domain is not sent to a resume in fewer: the hint reads them all from the first page.
    assert.equal(out.json.hint, all ? resumeOf(flags) : FROM_SCRATCH);
    const followed = await run(it, commandIn(out.json.hint));
    assert.deepEqual([followed.exit, followed.scripts[1] === "script_includes p1", it.meta().domainScope], [0, all, "all"], followed.stdout);
  }
});

test("FIX-297: a discover that ends before its first page offers no resume of rows that an earlier one staged in other domains", async () => {
  for (const [earlier, flags] of [
    [[], ALL_DOMAINS],
    [["--incremental"], ["--incremental", ...ALL_DOMAINS]],
    [ALL_DOMAINS, []],
  ]) {
    const it = setup();
    assert.equal((await it.cli("discover", ...ALL_DOMAINS)).exit, 0);
    it.lose("script_includes p1", CSRF);
    const first = await it.cli("discover", ...earlier);
    assert.equal(first.json.resumable, true, first.stdout);
    const [build, checkpoint] = [it.build(), readFileSync(it.checkpoint, "utf8")];
    const assertNoResume = (out, kind, label) => {
      assert.deepEqual([out.json.failure, out.json.resumable], [kind, undefined], `${label}: ${out.stdout}`);
      assertSchema(out.json, out.exit);
      assert.ok(!`${out.json.message} ${out.json.hint}`.includes("--resume"), `${label}: ${out.stdout}`);
      assert.deepEqual([it.build(), readFileSync(it.checkpoint, "utf8")], [build, checkpoint], label);
    };
    it.lose();
    it.form(SIGN_IN);
    assertNoResume(await it.cli("discover", ...flags), "auth", `${flags} sign-in`);
    it.form({ body: FORM });
    for (const [kind, answer] of ENDINGS) {
      it.lose("info", answer);
      assertNoResume(await it.cli("discover", ...flags, "--retry-auth"), kind, `${flags} info ${kind}`);
    }
    it.lose("info", (call) => {
      rmSync(lockFile("dev", it.home), { recursive: true });
      return scriptsPageAnswer(it.runtime)(call);
    });
    const lost = await it.cli("discover", ...flags);
    assertNoResume(lost, "busy", `${flags} lost lock`);
    assert.match(lost.json.message, / Run it again\.?$/);
    // The rows' own command still continues them. The lost lock's claim names this process, which lives on: it goes first.
    for (const name of readdirSync(it.root).filter((entry) => entry.startsWith("lock"))) rmSync(path.join(it.root, name), { recursive: true });
    it.lose();
    const resumed = await run(it, commandIn(first.json.hint));
    assert.deepEqual([resumed.exit, resumed.scripts[1]], [0, "script_includes p1"], resumed.stdout);
  }
});

test("FIX-297: a stopped --resume --all-domains over rows of the session's domains names what is so: --incremental, a build it would replace, rows that are left", async () => {
  const it = setup();
  assert.equal((await it.cli("discover")).exit, 0);
  it.lose("script_includes p1", CSRF);
  assert.equal((await it.cli("discover", "--incremental")).json.resumable, true);
  it.lose();
  const kept = await it.cli("discover", "--resume", "--incremental", ...ALL_DOMAINS);
  assert.equal(kept.json.hint, FROM_SCRATCH.replace("-i dev", "-i dev --incremental"));
  assert.match(kept.json.message, /without --resume\. A --resume without --all-domains continues it\. Nothing was sent and the staged rows are kept$/);
  rewrite(it, (found) => (found.masking = 1));
  const gone = await it.cli("discover", "--resume", ...ALL_DOMAINS);
  assert.deepEqual([gone.exit, gone.requests, gone.json.hint, existsSync(it.checkpoint)], [2, [], FROM_SCRATCH, false], gone.stdout);
  assert.match(
    gone.json.message,
    /run discover --all-domains without --resume\. Nothing was sent; the staged rows were masked by an older .*, and they were deleted$/,
  );
});

test("FIX-297: after a clone the advice of a resume that read every domain is to read every domain again", async () => {
  const it = setup();
  it.lose("script_includes p1", CSRF);
  assert.equal((await it.cli("discover", ...ALL_DOMAINS)).json.resumable, true);
  it.lose();
  rewrite(it, (found) => (found.instanceId = "e".repeat(32)));
  const out = await it.cli("discover", "--resume", ...ALL_DOMAINS);
  assert.match(out.json.message, /clone or reset suspected/);
  assert.ok(out.json.message.endsWith(`run a full discover: ${FROM_SCRATCH}`), out.json.message);
});

test("FIX-297: a --resume with nothing staged starts over where the instance has no domain separation, whatever its build was asked to read", async () => {
  const it = setup();
  assert.equal((await it.cli("discover", ...ALL_DOMAINS)).exit, 0);
  const file = path.join(it.root, "builds", it.build(), "meta.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), domainSeparated: false }));
  const out = await it.cli("discover", "--resume");
  assert.equal(out.exit, 0, out.stdout);
  assert.ok(out.json.warnings.some((warning) => warning.startsWith("cannot resume: nothing to resume")));
});

/** Edits the checkpoint, as another version would have written it. */
const rewrite = (it, change) => {
  const found = JSON.parse(readFileSync(it.checkpoint, "utf8"));
  change(found);
  writeFileSync(it.checkpoint, JSON.stringify(found));
};

test("FIX-297: a --resume that cannot tell the domains of what it continues never replaces a build of every domain", async () => {
  const it = setup();
  assert.equal((await it.cli("discover", ...ALL_DOMAINS)).exit, 0);
  const build = it.build();
  const stopped = async (words, hint, kept) => {
    const out = await it.cli("discover", "--resume");
    assert.deepEqual(
      [out.exit, out.json.failure, out.json.resumable, out.requests, it.build()],
      [2, "extract", kept ? true : undefined, [], build],
      out.stdout,
    );
    assertSchema(out.json, out.exit);
    assert.match(out.json.message, words);
    assert.equal(out.json.hint, hint);
  };
  await stopped(/^cannot resume: no rows are staged, and starting over in the session's domains would replace the current build/, FROM_SCRATCH, false);
  it.lose("script_includes p1", CSRF);
  assert.equal((await it.cli("discover", ...ALL_DOMAINS)).json.resumable, true);
  // A checkpoint of before FIX-297, and one with something else there.
  for (const change of [(found) => delete found.domains, (found) => (found.domains = "other")]) {
    rewrite(it, change);
    await stopped(/the staged rows do not say which domains they were read in/, resumeOf(ALL_DOMAINS), true);
  }
  // The flags continue it, and its own hint names them though the checkpoint still does not.
  const again = await it.cli("discover", "--resume", ...ALL_DOMAINS);
  assert.deepEqual([again.scripts, again.json.hint], [["info", "script_includes p1"], resumeOf(ALL_DOMAINS)], again.stdout);
  // Rows of an older masking go all the same, and the message says so.
  rewrite(it, (found) => ((found.domains = "all"), (found.masking = 1)));
  await stopped(
    /read every domain, so --resume needs .*Nothing was sent; the staged rows were masked by an older version .*, and they were deleted$/,
    FROM_SCRATCH,
    false,
  );
  assert.equal(existsSync(it.checkpoint), false);
  it.lose();
  // Without --resume the session's domains are what was asked for.
  const plain = await it.cli("discover");
  assert.deepEqual([plain.exit, plain.json.domainScope], [0, "session"], plain.stdout);
  // Over a build of the session's domains, with nothing staged, --resume starts over as before.
  const over = await it.cli("discover", "--resume");
  assert.equal(over.exit, 0, over.stdout);
  assert.ok(over.json.warnings.some((warning) => warning.startsWith("cannot resume: nothing to resume")));
});

test("FIX-297: a discover that lost its lock names the flags of its staged rows, also where they do not say their domains, and is journaled as sent", async () => {
  const it = setup();
  it.lose("script_includes p1", (call) => {
    rewrite(it, (found) => delete found.domains);
    rmSync(lockFile("dev", it.home), { recursive: true });
    return scriptOutput((m) => [`${m.result}{"rows":[],"first":"","last":"","count":0}`, `${m.meta}{"capture":{}}`])(call);
  });
  const out = await it.cli("discover", ...ALL_DOMAINS);
  assert.equal(out.json.failure, "busy", out.stdout);
  assert.ok(out.json.message.endsWith(`: ${resumeOf(ALL_DOMAINS)}`), out.json.message);
  assert.deepEqual(it.outcome(), { ok: false, failure: "busy", ran: "unknown" });
});

test("FIX-297: a refusal of the info script is journaled as not run, any other answer to it as unknown", async () => {
  for (const [kind, answer, ran] of ENDINGS) {
    const it = setup();
    it.lose("info", answer);
    assert.equal((await it.cli("discover")).json.failure, kind);
    assert.deepEqual(it.outcome(), { ok: false, failure: kind, ran });
  }
});

test("FIX-323: a discover that lost its lock at an HTTP error records no failed page: the checkpoint may be another's", async () => {
  const it = setup();
  let before;
  it.lose("overrides p1", () => {
    before = readFileSync(it.checkpoint, "utf8");
    rmSync(lockFile("dev", it.home), { recursive: true });
    return HTTP_500;
  });
  const out = await it.cli("discover");
  assert.equal(out.json.failure, "busy", out.stdout);
  assert.equal(readFileSync(it.checkpoint, "utf8"), before);
});

test("FIX-323: a refresh that kept the views of its base build, as their read failed twice, says nothing of missing views", async () => {
  const it = setup();
  assert.equal((await it.cli("discover")).exit, 0);
  it.runtime.db.importRow("sys_choice", { ...it.runtime.rows("sys_choice")[0], label: "Renamed", sys_updated_on: "2026-01-02 03:00:00" });
  it.lose("db_views p1", HTTP_500);
  assert.equal((await it.cli("discover", "--incremental")).json.failure, "unknown");
  const out = await it.cli("discover", "--incremental", "--resume");
  assert.deepEqual([out.exit, out.json.published], [0, true], out.stdout);
  assert.ok(
    it.meta().warnings.some((warning) => /^db_views skipped: .* are kept/.test(warning)),
    JSON.stringify(it.meta().warnings),
  );
  assert.equal(viewsUnread(it.meta()), false);
});
