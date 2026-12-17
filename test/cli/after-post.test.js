// B-959: nothing that fails on this machine after the POST changes what the run did, and the run's document goes where
// the class allows by what the run itself reported, whatever the class record still says.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { classFile, readClassRecord, writeClassRecord } from "../../build/class-record.js";
import { readHistory } from "../../build/history.js";
import { currentBuild, writeKnowledge } from "../../build/knowledge/store.js";
import { acquireLock } from "../../build/lock.js";
import { dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptOutput, scriptsBackground } from "../support/fake-fetch.mjs";
import { knowledgeFixture } from "../support/knowledge.mjs";
import { tempDir } from "../support/tmp.mjs";

const READ = "return 1;";
const WRITE = "var gr = new GlideRecord('incident');\ngr.initialize();\ngr.short_description = 'x';\ngr.insert();\nreturn 1;";
const BIG = "x".repeat(40_000);
/** Whether a folder's mode keeps this process out. */
const MODES = process.platform !== "win32" && process.getuid?.() !== 0;

function setup(profile) {
  const env = testEnv();
  const file = writeInstance(env, "dev", profile);
  const cwd = tempDir("ai4snow-after-");
  const script = path.join(cwd, "q.js");
  writeFileSync(script, READ);
  return { env, file, cwd, script, data: dataDir(env), store: path.join(dataDir(env), "out") };
}

/** A run whose instance reports `live` and returns `value`; `during` happens while its POST is answered. */
function run(ctx, { live = {}, value = 1, during = () => undefined, extra = [], ...options } = {}) {
  const page = scriptOutput((m) => [`${m.result}${JSON.stringify(value)}`, `${m.meta}${JSON.stringify({ capture: {}, ...live })}`]);
  const post = (call) => {
    during();
    return page(call);
  };
  return runCli(["run", ctx.script, "-i", "dev", ...extra], {
    env: ctx.env,
    fetchImpl: fakeFetch(scriptsBackground(post)).fetchImpl,
    cwd: () => ctx.cwd,
    ...options,
  });
}

/** What the working folder holds besides the script. */
const left = (ctx) => readdirSync(ctx.cwd).filter((name) => name !== "q.js");
const finished = (ctx) => readHistory("dev", ctx.data).map(({ finished: line }) => [line?.outcome.ok, line?.outcome.ran]);

/** What can happen to a profile while its run is out; each leaves a file that does not read as a profile. */
const PROFILE_GOES = {
  deleted: ({ file }) => rmSync(file),
  malformed: ({ file }) => writeFileSync(file, "SN_INSTANCE=dev1.service-now.com\nSN_DATA_CLASS=public\n"),
  ...(MODES ? { unreadable: ({ file }) => chmodSync(file, 0o000) } : {}),
};

test("B-959: a profile that no longer reads after the POST costs neither the result nor the outcome, for a read and for an approved write", async (t) => {
  if (!MODES) t.diagnostic("no mode 000 here");
  for (const [label, breaks] of Object.entries(PROFILE_GOES))
    for (const write of [false, true])
      for (const extra of [[], ["--out", "x.json"]]) {
        const ctx = setup();
        if (write) writeFileSync(ctx.script, WRITE);
        const flags = write ? ["--write", "--reason", "add the incident"] : [];
        const where = `${label}, ${write ? "write" : "read"} ${extra.join(" ")}`;
        const { exit, json } = await run(ctx, { during: () => breaks(ctx), extra: [...flags, ...extra], approve: write });
        assert.deepEqual([exit, json.command, json.ok, json.ran], [0, "run", true, "yes"], where);
        assert.ok(
          json.warnings.some((one) => one.startsWith('the profile "dev" could not be read after the run, so its class counts as confidential: ')),
          where,
        );
        assert.deepEqual(finished(ctx), [[true, "yes"]], where);
        assert.deepEqual(left(ctx), [], where);
        if (extra.length) {
          assert.equal(path.dirname(json.out), ctx.store, where);
          assert.equal(JSON.parse(readFileSync(json.out, "utf8")).result, 1, where);
        } else assert.equal(json.result, 1, where);
      }
});

const PRODUCTION = { instanceName: "dev1", production: "true" };
const CLONE = { instanceName: "acmeprod" };
const state = (ctx) => path.dirname(classFile(ctx.data, "dev"));

/** Why a class that the run raised is not in its record: [what the run reports, before the run, during it, after it]. */
const LOST = {
  ...(MODES
    ? {
        "a record that cannot be written": [[PRODUCTION, CLONE], (ctx) => chmodSync(state(ctx), 0o500), undefined, (ctx) => chmodSync(state(ctx), 0o700)],
        "no record, and none can be made": [
          [PRODUCTION],
          (ctx) => {
            rmSync(classFile(ctx.data, "dev"));
            chmodSync(state(ctx), 0o500);
          },
          undefined,
          (ctx) => chmodSync(state(ctx), 0o700),
        ],
      }
    : {}),
  "a record whose lock is held": [
    [PRODUCTION],
    (ctx) => (ctx.lock = acquireLock(`${classFile(ctx.data, "dev")}.lock`, { root: ctx.data })),
    undefined,
    (ctx) => ctx.lock.release(),
  ],
  "a record deleted during the run": [[PRODUCTION, CLONE], undefined, (ctx) => rmSync(classFile(ctx.data, "dev"))],
};

test("B-959: a raise that the run reported and no class record holds still keeps the document in the store", async (t) => {
  if (!MODES) t.diagnostic("folder modes keep nobody out here");
  for (const [label, [reports, before, during, after]] of Object.entries(LOST))
    for (const live of reports) {
      const ctx = setup();
      const where = `${label}, ${live.production ? "production" : "a clone"}`;
      const why = live.production ? "the instance says it is production" : "a suspected clone";
      const said = (json) => json.warnings.some((one) => one.startsWith(`this run reported that the class of "dev" goes up (${why})`));
      /** The marks of the confirmed instance first; a run that does not raise the class writes where it is told to. */
      const ready = async () => {
        rmSync(state(ctx), { recursive: true, force: true });
        assert.equal((await run(ctx, { live: { instanceName: "dev1" } })).exit, 0, where);
        before?.(ctx);
      };
      const raising = async (options) => {
        await ready();
        try {
          return await run(ctx, { live, during: () => during?.(ctx), ...options });
        } finally {
          after?.(ctx);
        }
      };
      const named = await raising({ extra: ["--out", "x.json"] });
      assert.deepEqual([named.exit, named.json.ran, path.dirname(named.json.out ?? "")], [0, "yes", ctx.store], where);
      assert.ok(said(named.json), `${where}: ${JSON.stringify(named.json.warnings)}`);
      assert.ok(
        named.json.warnings.some((one) => one.startsWith("--out not written: ") && one.includes(why)),
        where,
      );
      assert.ok(
        named.json.warnings.some((one) => one.startsWith(`a later command may remove ${named.json.out}, `)),
        where,
      );
      const big = await raising({ value: BIG });
      assert.deepEqual([big.exit, path.dirname(big.json.out ?? "")], [0, ctx.store], where);
      // The working folder is no way out when the store takes nothing: the document is printed whole.
      rmSync(ctx.store, { recursive: true });
      writeFileSync(ctx.store, "a file where the folder should be");
      const whole = await raising({ value: BIG });
      assert.deepEqual([whole.exit, whole.json.out, whole.json.result?.length], [0, undefined, BIG.length], where);
      assert.deepEqual(left(ctx), [], where);
    }
});

test("B-959: what a run reports while its profile does not read raises the class all the same", async () => {
  const ctx = setup();
  const profile = readFileSync(ctx.file, "utf8");
  await run(ctx, { live: PRODUCTION, during: () => rmSync(ctx.file) });
  writeFileSync(ctx.file, profile, { mode: 0o600 });
  const { exit, json } = await run(ctx, { extra: ["--out", "x.json"] });
  assert.equal(exit, 64);
  assert.match(json.message, /^the class of "dev" is confidential \(raised from synthetic: the instance says it is production\)/);
});

test("B-959: a record that could not take the first marks, and one that went and held a raise, keep the document as a confidential one", async () => {
  const ctx = setup();
  assert.equal((await run(ctx)).exit, 0);
  const lock = acquireLock(`${classFile(ctx.data, "dev")}.lock`, { root: ctx.data });
  const first = await run(ctx, { live: { instanceName: "dev1" }, extra: ["--out", "x.json"] });
  lock.release();
  assert.equal(path.dirname(first.json.out), ctx.store);
  assert.ok(
    first.json.warnings.some((one) => one.startsWith('the class record of "dev" was not brought up to date')),
    JSON.stringify(first.json.warnings),
  );

  assert.equal((await run(ctx, { live: PRODUCTION })).exit, 0);
  assert.equal((await run(ctx)).exit, 0);
  rmSync(ctx.store, { recursive: true });
  writeFileSync(ctx.store, "a file where the folder should be");
  const { exit, json } = await run(ctx, { value: BIG, during: () => rmSync(classFile(ctx.data, "dev")) });
  assert.deepEqual([exit, json.out, json.result.length], [0, undefined, BIG.length]);
  assert.ok(
    json.warnings.some((one) => one.startsWith('the class of "dev" was confidential when this run started')),
    JSON.stringify(json.warnings),
  );
  assert.deepEqual(left(ctx), []);
});

/** The warnings that name a file which a later command may remove. */
const removal = (json) => (json.warnings ?? []).filter((one) => one.startsWith("a later command may remove "));
const mayGo = (file) => `a later command may remove ${file}, because the class went up: read it first`;

test("B-959 (B-271): the document of a run that raised the class is removed by the next one, and the run says to read it first", async () => {
  for (const extra of [["--out", "x.json"], []]) {
    const ctx = setup();
    const before = await run(ctx, { live: { instanceName: "dev1" }, value: BIG });
    assert.deepEqual(removal(before.json), []);
    const { json } = await run(ctx, { live: PRODUCTION, value: BIG, extra });
    assert.deepEqual(removal(json), [mayGo(json.out)]);
    assert.equal(JSON.parse(readFileSync(json.out, "utf8")).result.length, BIG.length);
    const next = await run(ctx, { live: PRODUCTION, value: BIG });
    assert.equal(existsSync(json.out), json.out === next.json.out, "the next run removed it");
    assert.deepEqual(removal(next.json), []);
  }
});

test("B-959 (B-271): the removal is named also when the profile no longer reads, where the run's report raises the class", async () => {
  for (const [live, expected] of [
    [PRODUCTION, true],
    [CLONE, true],
    [{ instanceName: "dev1" }, false],
  ])
    for (const before of [undefined, LOST["a record whose lock is held"]]) {
      const ctx = setup();
      const profile = readFileSync(ctx.file, "utf8");
      assert.equal((await run(ctx, { live: { instanceName: "dev1" } })).exit, 0);
      before?.[1](ctx);
      const { json } = await run(ctx, { live, value: BIG, during: () => rmSync(ctx.file) });
      before?.[3](ctx);
      assert.deepEqual(removal(json), expected ? [mayGo(json.out)] : [], JSON.stringify([live, json.warnings]));
      writeFileSync(ctx.file, profile, { mode: 0o600 });
      if (before) continue;
      const next = await run(ctx, { live });
      assert.deepEqual([next.exit, existsSync(json.out)], [0, !expected], "the next run removed it where it was raised");
    }
  // An instance that was confidential already: nothing goes up.
  const ctx = setup({ dataClass: "confidential" });
  const { json } = await run(ctx, { live: PRODUCTION, value: BIG, during: () => rmSync(ctx.file) });
  assert.deepEqual([path.dirname(json.out), removal(json)], [ctx.store, []]);
});

test("B-959, FIX-263: a person's confirmation of a production instance spares only the warning: the class in force stays confidential, so --out goes only into the store", async () => {
  const confirm = (ctx, fields) => {
    const { record } = readClassRecord(ctx.data, "dev");
    writeClassRecord(ctx.data, "dev", { ...record, confirmedBy: "class", confirmedProduction: true, ...fields });
  };
  const ctx = setup({ dataClass: "internal" });
  assert.equal((await run(ctx, { live: { instanceName: "dev1" } })).exit, 0);
  confirm(ctx);
  // OD-46: the confirmed internal class is not the class in force while the instance says it is production.
  const { exit, json } = await run(ctx, { live: PRODUCTION, extra: ["--out", "x.json"] });
  assert.deepEqual([exit, json.failure], [64, "usage"]);
  assert.match(
    json.message,
    /^the class of "dev" is confidential \(raised from internal: the instance says it is production\), so --out writes only into the store /,
  );
  const gone = await run(ctx, { live: PRODUCTION, value: BIG, during: () => rmSync(ctx.file) });
  assert.deepEqual([path.dirname(gone.json.out), removal(gone.json)], [ctx.store, []], "nothing goes up");

  // Confirmed while the run was out, of the instance that answered: its marks count, not those of the start, so no
  // suspected clone; the confirmed production flag keeps confidential in force, so the document goes into the store.
  for (const marks of [{ instanceName: "acmeprod" }, undefined]) {
    const during = setup();
    assert.equal((await run(during, { live: { instanceName: "dev1" } })).exit, 0);
    const named = await run(during, { live: { ...CLONE, production: "true" }, during: () => confirm(during, { marks }), extra: ["--out", "x.json"] });
    assert.equal(named.exit, 0);
    assert.equal(path.dirname(named.json.out), during.store);
    assert.ok(!(named.json.warnings ?? []).some((one) => one.includes("suspected clone")), JSON.stringify(named.json.warnings));
    assert.deepEqual(left(during), []);
  }
});

test("B-959: a record that went and was made again during the run does not hide the clone that the run met", async () => {
  const ctx = setup();
  assert.equal((await run(ctx, { live: { instanceName: "dev1" } })).exit, 0);
  const remake = () => {
    const { marks: _marks, ...fresh } = readClassRecord(ctx.data, "dev").record;
    writeClassRecord(ctx.data, "dev", fresh);
  };
  const { json } = await run(ctx, { live: CLONE, during: remake, extra: ["--out", "x.json"] });
  assert.equal(path.dirname(json.out), ctx.store);
  assert.ok(
    json.warnings.some((one) => one.startsWith('this run reported that the class of "dev" goes up (a suspected clone)')),
    JSON.stringify(json.warnings),
  );
  assert.deepEqual(left(ctx), []);
});

test("B-959: the warning of an unrecorded raise is true for a small result too, which is only printed", async () => {
  const ctx = setup();
  assert.equal((await run(ctx, { live: { instanceName: "dev1" } })).exit, 0);
  const { json } = await run(ctx, { live: PRODUCTION, during: () => rmSync(classFile(ctx.data, "dev")) });
  assert.deepEqual([json.result, json.out, existsSync(ctx.store)], [1, undefined, false]);
  assert.equal(
    json.warnings.at(-1),
    'this run reported that the class of "dev" goes up (the instance says it is production), and its class record does not hold that: ' +
      "a file with this run's document goes only where confidential allows, but the next command starts from synthetic. Tell the user",
  );
});

test("B-959: a working folder that is gone after the POST costs the --out file, not the result", async () => {
  const ctx = setup();
  let gone = false;
  const cwd = () => {
    if (gone) throw Object.assign(new Error("ENOENT: no such file or directory, uv_cwd"), { code: "ENOENT" });
    return ctx.cwd;
  };
  const during = () => (gone = true);
  const named = await run(ctx, { during, cwd, extra: ["--out", "x.json"] });
  assert.deepEqual([named.exit, path.dirname(named.json.out), named.json.warnings], [0, ctx.store, ["--out not written: ENOENT"]]);
  gone = false;
  rmSync(ctx.store, { recursive: true });
  writeFileSync(ctx.store, "a file where the folder should be");
  const big = await run(ctx, { during, cwd, value: BIG });
  assert.deepEqual([big.exit, big.json.out, big.json.result.length], [0, undefined, BIG.length]);
  assert.equal(big.json.warnings.at(-1), "spill not written: ENOENT");
});

test("B-959: knowledge that no longer reads after the POST costs the domain's name, not the result", { skip: !MODES }, async () => {
  const ctx = setup();
  const fixture = { ...knowledgeFixture("acme-ds"), domainNames: true };
  const [, acme] = fixture.datasets.domains.map(([sysId]) => sysId);
  writeKnowledge("dev", "dev1.service-now.com", fixture, 1, ctx.data);
  const { dir } = currentBuild("dev", ctx.data);
  const { exit, json } = await run(ctx, { live: { sessionDomain: acme }, during: () => chmodSync(path.join(dir, "domains.tsv"), 0o000) });
  assert.deepEqual([exit, json.ran, json.result, json.domain], [0, "yes", 1, undefined]);
  assert.ok(json.warnings.includes("session domain not named: EACCES"), JSON.stringify(json.warnings));
  assert.deepEqual(finished(ctx), [[true, "yes"]]);
});
