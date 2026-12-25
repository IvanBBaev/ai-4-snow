// FIX-319 (OD-79 E19-Q10): a refusal by the wrapper's check on any script ends a `discover`, in every
// mode: no further script, nothing published, the current build kept, exit 3 with the kind. A refusal of
// production is kept for `run --raw` and its staged rows go; after any other kind they can be resumed. An
// optional dataset whose own read fails is skipped, as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRuntime, loadSeed, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { loadInstance } from "../../build/config.js";
import { PRECONDITION_KINDS } from "../../build/errors.js";
import { historyFile } from "../../build/history.js";
import { discover } from "../../build/knowledge/discover.js";
import { CheckRefused, DATASETS, extract, ExtractError, INSTANCE_SCRIPT, ProductionRefused } from "../../build/knowledge/extract.js";
import { liveFor, readLive } from "../../build/knowledge/identity.js";
import { currentBuild, knowledgeDir, lockFile } from "../../build/knowledge/store.js";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptsBackground } from "../support/fake-fetch.mjs";
import { tempDir } from "../support/tmp.mjs";

const PROP = "glide.installation.production";
const HOST = "dev1.service-now.com";
const OPTIONAL = DATASETS.find((d) => d.optional).file;
const LAST = DATASETS.at(-1).file;
const MODES = [[], ["--incremental"], ["--resume"], ["--all-domains", "--reason", "map every tenant"]];

/** `<dataset> p<n>` or `info`, from the trailer of a posted script. */
const scriptOf = (posted) => / discover \S+ (info|\S+ p\d+)/.exec(posted)?.[1];

/** The wrapper's refusal with `kind`, as `before()` prints it. */
const refusalOf = (kind) =>
  scriptOutput((m) => [
    `${m.precondition}${JSON.stringify({ kind, detail: { message: `The instance refuses this (${kind}).`, reason: "mode" } })}`,
    `${m.meta}{"capture":{}}`,
  ]);

/**
 * A profile `dev` on a domain-separated fake instance. `refuseAt(script, refuse)`: from the first page `script` on, the
 * instance says it is production, or answers `refuse` (one refusal, as a check later lifted). The class is confidential, so
 * the production flag raises none and no build goes with it (FIX-263), except where `--all-domains` needs a lower one.
 */
function setup({ dataClass = "confidential" } = {}) {
  const env = testEnv();
  writeInstance(env, "dev", { dataClass, ...(dataClass === "confidential" ? { auth: {} } : {}) });
  const seed = loadSeed();
  seed.sessionDomain = "global";
  const runtime = createRuntime({ seed });
  runtime.setProperty(PROP, "false");
  // Both readings name the instance, so a discover keeps the `false` a run read (FIX-221).
  runtime.setProperty("instance_id", "f".repeat(32));
  const clock = { at: FIXED_NOW, refused: undefined };
  let arm;
  const answer = scriptsPageAnswer(runtime);
  const fake = fakeFetch(
    scriptsBackground(
      (call) => {
        clock.at += 1000;
        const posted = call.body.get("script");
        if (arm && scriptOf(posted) === arm.script) {
          clock.refused = clock.at;
          if (arm.refuse) return arm.refuse(call);
          runtime.setProperty(PROP, "true");
        }
        return answer(call);
      },
      {
        // The sign-out takes a minute, so the time of the answer is not the time of the write.
        "GET logout.do": () => {
          clock.at += 60_000;
          return { body: "" };
        },
      },
    ),
  );
  const file = path.join(tempDir("ai4snow-refused-"), "q.js");
  writeFileSync(file, "gs.print('x');");
  const cli = async (...argv) => {
    const before = fake.calls.length;
    const out = await runCli([...argv, "-i", "dev"], { env, fetchImpl: fake.fetchImpl, rawProduction: null, now: () => clock.at });
    const calls = fake.calls.slice(before);
    return {
      ...out,
      requests: calls.map((c) => c.key),
      scripts: calls.flatMap((c) => (c.key.startsWith("POST sys.") ? [scriptOf(c.body.get("script"))] : [])),
    };
  };
  const root = knowledgeDir("dev", dataDir(env));
  return {
    env,
    cli,
    clock,
    root,
    runtime,
    refuseAt: (script, refuse) => (arm = script && { script, refuse }),
    build: () => currentBuild("dev", dataDir(env))?.id,
    builds: () => readdirSync(path.join(root, "builds")).sort(),
    live: () => liveFor(readLive(root), HOST),
    staged: () => existsSync(path.join(root, "staging")),
    run: () => cli("run", file, "--no-history"),
    raw: () => cli("run", file, "--raw", "--no-history"),
    interrupt: async (script, ...flags) => {
      // An answer that is no page ends a required dataset, and leaves the pages before it to resume.
      arm = { script, refuse: scriptOutput((m) => [`${m.result}"no page"`, `${m.meta}{"capture":{}}`]) };
      const { json } = await cli("discover", ...flags);
      assert.deepEqual([json.failure, json.resumable], ["extract", true], JSON.stringify(json));
      arm = undefined;
    },
  };
}

/** What every refused discover shows, whatever the kind: `stop` was its last script, and the build it began with stays. */
function assertStopped(it, out, stop, kind, builds, label) {
  assert.deepEqual([out.exit, out.json.ok, out.json.failure, out.json.precondition?.kind], [3, false, "precondition", kind], `${label}: ${out.stdout}`);
  assert.deepEqual([out.json.ran, out.json.needsUserConfirmation, out.json.stopRetrying], ["no", false, true], label);
  assert.ok(out.json.untrusted.includes("precondition"), label);
  assert.deepEqual([out.scripts.at(-1), out.scripts.filter((s) => s === stop).length], [stop, 1], `${label}: no script after the refused one`);
  assert.equal(out.requests.at(-1), "GET logout.do", `${label}: signed out`);
  assert.deepEqual(it.builds(), builds, `${label}: nothing published`);
  assert.equal(it.build(), builds.at(-1), label);
  assert.equal(existsSync(lockFile("dev", dataDir(it.env))), false, `${label}: the lock is released`);
}

for (const flags of MODES) {
  const mode = flags[0] ?? "plain";
  test(`FIX-319: discover ${mode}: production said at the info script, an optional, a required or the last page ends it and refuses the next --raw`, async () => {
    let it;
    for (const stop of ["info", `${OPTIONAL} p1`, "script_includes p1", "domains p1"]) {
      const label = `${mode} ${stop}`;
      // One instance for every stop, but where the flag raises the class, which removes the build at the next command.
      if (!it || mode === "--all-domains") {
        it = setup(mode === "--all-domains" ? { dataClass: "synthetic" } : {});
        assert.equal((await it.cli("discover")).exit, 0, label);
      }
      const builds = it.builds();
      it.refuseAt(undefined);
      it.runtime.setProperty(PROP, "false");
      assert.equal((await it.run()).exit, 0, label);
      assert.equal(it.live().production, "false", label);
      if (mode === "--resume") await it.interrupt("tables p1");

      it.refuseAt(stop);
      const out = await it.cli("discover", ...flags);
      assertStopped(it, out, stop, "production", builds, label);
      assert.match(
        out.json.message,
        stop === "info" ? /Nothing was read beyond that property/ : new RegExp(`stopped at ${stop.replace(" p", " page ")}: nothing more was read`),
      );
      assert.deepEqual([out.json.resumable, out.json.hint, it.staged()], [undefined, undefined, false], `${label}: the staged rows are deleted`);
      const answered = new Date(it.clock.refused).toISOString();
      assert.deepEqual([it.live().production, it.live().productionAnsweredAt], ["true", answered], `${label}: with the time of its answer`);

      const raw = await it.raw();
      assert.deepEqual([raw.exit, raw.json.precondition?.kind, raw.requests], [3, "production", []], label);
    }
  });
}

test("FIX-319: the refused discover's history line says precondition and ran no", async () => {
  const it = setup();
  it.refuseAt(`${OPTIONAL} p1`);
  await it.cli("discover");
  const lines = readFileSync(historyFile("dev", dataDir(it.env)), "utf8")
    .trim()
    .split("\n");
  assert.deepEqual(JSON.parse(lines.at(-1)).outcome, { ok: false, failure: "precondition", ran: "no" });
});

test("FIX-319: a refusal of another kind, on a page or on the info script, exits 3 with it, keeps the staged rows and leaves the flag for --raw", async () => {
  for (const flags of [[], ["--incremental"]]) {
    const it = setup();
    const first = await it.cli("discover");
    assert.equal(first.exit, 0, first.stdout);
    assert.equal((await it.run()).exit, 0);
    const builds = it.builds();
    for (const stop of [`${OPTIONAL} p1`, "tables p1", "info"]) {
      const label = `${flags} ${stop}`;
      if (stop === "info") await it.interrupt("tables p1", ...flags);
      it.refuseAt(stop, refusalOf("policy"));
      const out = await it.cli("discover", ...flags);
      assertStopped(it, out, stop, "policy", builds, label);
      assert.equal(out.json.precondition.detail.reason, "mode", label);
      assert.match(out.json.message, /^The instance refuses this \(policy\)\. .*nothing was published\.$/, label);
      const resume = ["--resume", ...flags];
      assert.deepEqual([out.json.resumable, out.json.hint], [true, `ai-4-snow discover -i dev ${resume.join(" ")}`], label);
      assert.equal(it.live().production, "false", label);

      it.refuseAt(undefined);
      const resumed = await it.cli("discover", ...resume);
      assert.equal(resumed.exit, 0, `${label}: ${resumed.stdout}`);
      const next = stop === "info" ? "tables p1" : stop;
      assert.deepEqual(resumed.scripts.slice(0, 2), ["info", next], `${label}: from the refused page`);
      assert.equal(resumed.json.unchanged, true, `${label}: it read what the first discover read, no dataset skipped for the refusal`);
    }
  }
});

/** A session over fake answers: `pages` pages of every dataset, the last one empty; `refuse(script)` gives the kind of a refusal. */
function pagedSession(pages, refuse, posted = []) {
  const id = (n) => n.toString(16).padStart(32, "0");
  const executor = {
    formFields: [],
    async exec(script, { trailer }) {
      const name = scriptOf(trailer);
      posted.push(name);
      const kind = refuse(name);
      if (kind) return { ok: false, failure: "precondition", ran: "no", precondition: { kind, message: `refused: ${kind}.` }, logs: [] };
      if (script === INSTANCE_SCRIPT) {
        const info = { production: "false", instanceName: "dev1", build: "b", war: "", timeZone: "", dateFormat: "", timeFormat: "", domainSeparated: false };
        return { ok: true, ran: "yes", result: info, logs: [] };
      }
      const [file, page] = name.split(" p");
      const spec = DATASETS.find((d) => d.file === file);
      const n = Number(page);
      const rows = n < pages ? [spec.fields.map(() => "x")] : [];
      return { ok: true, ran: "yes", result: { rows, first: rows.length ? id(n) : "", last: rows.length ? id(n) : "", count: 10 * pages }, logs: [] };
    },
  };
  return { posted, session: async (work) => ({ ok: true, value: await work(executor) }), executor };
}

const ONE_ROW = DATASETS.map((spec) => ({ ...spec, pageSize: 1 }));

test("FIX-319: the first, a middle and the last page of a dataset of many pages, optional and required, each end the discover", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const profile = loadInstance("dev", env);
  for (const file of ["fields", OPTIONAL]) {
    for (const page of [1, 3, 5]) {
      const stop = `${file} p${page}`;
      const { session, posted } = pagedSession(5, (name) => (name === stop ? "production" : undefined));
      const result = await discover(profile, { home: tempDir("ai4snow-refused-"), datasets: ONE_ROW, session, now: () => FIXED_NOW });
      assert.deepEqual([result.ok, result.failure, result.precondition?.kind, result.refusedAt], [false, "precondition", "production", FIXED_NOW], stop);
      assert.equal(posted.at(-1), stop);
      assert.match(result.message, new RegExp(`stopped at ${file} page ${page}: `), stop);
      assert.equal(result.resumable, undefined);
    }
  }
});

test("FIX-319: by the class of the refusal: every kind but schema ends the discover; schema stays the dataset's own failure", async () => {
  for (const kind of PRECONDITION_KINDS) {
    const { executor, posted } = pagedSession(1, (name) => (name === `${OPTIONAL} p1` ? kind : undefined));
    const reading = extract(executor);
    if (kind === "schema") {
      const { warnings } = await reading;
      assert.deepEqual(warnings.length, 1);
      assert.match(warnings[0], new RegExp(`^${OPTIONAL} skipped: `));
      assert.equal(posted.at(-1), `${LAST} p1`);
      continue;
    }
    await assert.rejects(reading, (error) => {
      assert.ok(error instanceof CheckRefused && error instanceof ExtractError, kind);
      assert.equal(error instanceof ProductionRefused, kind === "production", kind);
      assert.equal(error.precondition.kind, kind);
      return true;
    });
    assert.equal(posted.at(-1), `${OPTIONAL} p1`, kind);
  }
});

test("FIX-319: production said while another command took the lock over: still reported, and the rows staged under that lock stay", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const home = tempDir("ai4snow-refused-");
  const root = knowledgeDir("dev", home);
  const { session } = pagedSession(1, (name) => {
    if (name !== "tables p1") return undefined;
    rmSync(lockFile("dev", home), { recursive: true });
    return "production";
  });
  const result = await discover(loadInstance("dev", env), { home, datasets: ONE_ROW, session });
  assert.deepEqual([result.failure, result.precondition?.kind, result.resumable], ["precondition", "production", undefined], JSON.stringify(result));
  assert.ok(
    result.warnings.some((warning) => warning.includes("staged rows were not deleted")),
    JSON.stringify(result.warnings),
  );
  assert.equal(existsSync(path.join(root, "staging")), true);
});

test(
  "FIX-319: staged rows of production that cannot be deleted are named in a warning and not offered for --resume",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs a folder whose files its owner cannot delete" : false },
  async () => {
    const env = testEnv();
    writeInstance(env, "dev");
    const home = tempDir("ai4snow-refused-");
    const staging = path.join(knowledgeDir("dev", home), "staging");
    const { session } = pagedSession(1, (name) => {
      if (name !== "tables p1") return undefined;
      chmodSync(staging, 0o500);
      return "production";
    });
    const result = await discover(loadInstance("dev", env), { home, datasets: ONE_ROW, session });
    chmodSync(staging, 0o700);
    assert.deepEqual([result.precondition?.kind, result.resumable, result.hint], ["production", undefined, undefined], JSON.stringify(result));
    assert.ok(
      result.warnings?.some((warning) => warning.includes("staged rows could not all be deleted")),
      JSON.stringify(result.warnings),
    );
  },
);

test("FIX-319: an --all-domains discover refused by another kind continues from the refused page with --resume and its own flags", async () => {
  const it = setup({ dataClass: "synthetic" });
  const flags = ["--all-domains", "--reason", "map every tenant"];
  it.refuseAt("script_includes p1", refusalOf("policy"));
  const out = await it.cli("discover", ...flags);
  assert.deepEqual([out.exit, out.json.precondition?.kind, out.json.resumable], [3, "policy", true], out.stdout);
  assert.equal(out.json.hint, 'ai-4-snow discover -i dev --resume --all-domains --reason "<why>"', "FIX-297: never the reason that was given");
  it.refuseAt(undefined);
  const resumed = await it.cli("discover", "--resume", ...flags);
  assert.equal(resumed.exit, 0, resumed.stdout);
  assert.deepEqual(resumed.scripts.slice(0, 2), ["info", "script_includes p1"]);
});

test("FIX-319: a dataset whose own read fails is skipped as before: a missing table, a script error; a required one ends in extract, exit 2", async () => {
  const table = DATASETS.find((d) => d.file === OPTIONAL).table;
  const missing = scriptOutput((m) => [`${m.result}{"missing":true,"rows":[]}`, `${m.meta}{"capture":{}}`]);
  const throws = scriptOutput((m) => [`${m.error}{"message":"Security restricted"}`, `${m.meta}{"capture":{}}`]);
  for (const [refuse, why] of [
    [missing, `table ${table} does not exist`],
    [throws, "Security restricted"],
  ]) {
    const it = setup();
    it.refuseAt(`${OPTIONAL} p1`, refuse);
    const out = await it.cli("discover");
    assert.deepEqual([out.exit, out.json.published, out.scripts.at(-1)], [0, true, "domains p1"], out.stdout);
    assert.ok(
      out.json.warnings.some((w) => w.startsWith(`${OPTIONAL} skipped: `) && w.includes(why)),
      `${why}: ${out.json.warnings}`,
    );
    it.refuseAt("tables p1", refuse);
    const failed = await it.cli("discover");
    assert.deepEqual([failed.exit, failed.json.failure], [2, "extract"], failed.stdout);
  }
});
