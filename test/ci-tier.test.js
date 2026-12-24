import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./support/tmp.mjs";
import {
  BRANCH_MACOS,
  CHECK_LEG,
  FLOOR,
  NODES,
  OSES,
  GATED,
  classify,
  coverageLegs,
  gateVerdict,
  legs,
  loadLists,
  main as tierMain,
  plan,
  selectBase,
} from "../scripts/ci-tier.mjs";
import { COVERAGE_SHARDS, TEST_SHARDS, parseShard } from "../scripts/ci-shards.mjs";
import { findGate, main as auditMain, nightlyTested } from "../scripts/ci-audit.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lists = loadLists();
const TOKEN = "ghs_plantedTokenValue0123456789";
const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const DAY = 24 * 60 * 60 * 1000;

const tierOf = (...paths) => classify(paths, lists).tier;
/** The names of test legs as "os node", each leg's shards as one: every shard of it is there, in order. */
function legNames(unit) {
  const names = [...new Set(unit.map((leg) => `${leg.os} ${leg.node}`))];
  const sharded = names.flatMap((name) =>
    name.startsWith("macos") ? [`${name} test:unit undefined`] : Array.from({ length: TEST_SHARDS }, (_, i) => `${name} test:shard ${i + 1}/${TEST_SHARDS}`),
  );
  assert.deepEqual(
    unit.map((leg) => `${leg.os} ${leg.node} ${leg.script} ${leg.shard}`),
    sharded,
  );
  return names;
}
/** The legs the plan picks for these changed paths, as "os node" / "os shells" strings. */
function legsFor(...paths) {
  const found = classify(paths, lists);
  const { test: unit, pack } = legs({ tier: found.tier, platform: found.platform.length > 0, packaging: found.packaging.length > 0 });
  return { test: legNames(unit), pack: pack.map((leg) => `${leg.os} ${leg.shells}`) };
}
const BRANCH = ["ubuntu-latest 26.x", "windows-latest 24.x"];
const PLATFORM = [...BRANCH, `windows-latest ${FLOOR}`, ...(BRANCH_MACOS ? ["macos-latest 24.x"] : [])];
const PACK = ["ubuntu-latest bash,pwsh", "windows-latest bash,pwsh,powershell,cmd"];

/** A stream stand-in that keeps what was written. */
function sink() {
  const chunks = [];
  return { write: (chunk) => chunks.push(String(chunk)), text: () => chunks.join("") };
}

/** A fake GitHub API keyed by path; a number answers with that HTTP status, an Error is thrown. Records each request. */
function fakeGitHub(routes) {
  const calls = [];
  const fetch = async (url, init) => {
    const { pathname } = new URL(url);
    calls.push({ path: pathname, url: String(url), authorization: init?.headers?.authorization });
    const answer = routes[pathname];
    if (answer instanceof Error) throw answer;
    if (answer === undefined || typeof answer === "number") return { ok: false, status: answer ?? 404, json: async () => ({ message: "no" }) };
    return { ok: true, status: 200, json: async () => answer };
  };
  return { fetch, calls };
}
const gateRun = (fields = {}) => ({
  id: 7,
  name: "gate",
  head_sha: SHA_A,
  app: { slug: "github-actions" },
  status: "completed",
  conclusion: "success",
  ...fields,
});
const checkRuns = (...runs) => ({ total_count: runs.length, check_runs: runs });
const checkRunsPath = (sha) => `/repos/o/r/commits/${sha}/check-runs`;

/**
 * A repository with main (A: code, docs, the package file) as refs/remotes/origin/main, and a work
 * branch on top: X changes src/lock.ts, then Y only the item's status file and the ROADMAP.
 */
function fixtureRepo() {
  const repo = tempDir("ai4snow-ci-tier-");
  const git = (args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const commit = (files, message) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), text);
    }
    git(["add", "-A"]);
    git(["-c", "user.name=CI Test", "-c", "user.email=ci@example.com", "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", message]);
    return git(["rev-parse", "HEAD"]).trim();
  };
  git(["init", "--quiet", "-b", "main"]);
  const A = commit(
    { "README.md": "# r\n", "src/lock.ts": "export {};\n", "src/cli.ts": "export {};\n", "package.json": "{}\n", "docs/ROADMAP.md": "# Roadmap\n" },
    "A",
  );
  git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  git(["checkout", "--quiet", "-b", "wp/b-999"]);
  const X = commit({ "src/lock.ts": "export const x = 1;\n" }, "B-999: change the lock");
  const Y = commit({ "docs/backlog/B-999.md": "done\n", "docs/ROADMAP.md": "# Roadmap\n\nB-999 done\n" }, "B-999: mark done");
  return { repo, git, A, X, Y };
}
const greenAt =
  (...shas) =>
  async (sha) =>
    shas.includes(sha);
const pushTo = (branch, extra = {}) => ({ GITHUB_EVENT_NAME: "push", GITHUB_REF: `refs/heads/${branch}`, ...extra });

test("AC1: documentation only is the docs tier; skills, the sources (recipes, help texts) and schemas never count as documentation", () => {
  assert.equal(
    tierOf("docs/BACKLOG.md", "docs/backlog/B-128.md", "docs/review-records/B-128.md", "README.md", "CONTRIBUTING.md", "test/fixtures/README.md"),
    "docs",
  );
  assert.equal(tierOf("docs/review-records/review-paths.txt"), "docs", "anything under docs/");
  assert.equal(tierOf(), "docs", "an empty diff");
  for (const file of [
    "skills/ai-4-snow/SKILL.md",
    "skills/ai-4-snow/glide-reference.md",
    "src/agent-recipe.ts",
    "src/cli.ts",
    "src/help/run.md",
    "schemas/agent-recipe.v1.json",
    "schemas/README.md",
  ]) {
    assert.equal(tierOf("docs/BACKLOG.md", file), "branch", file);
  }
  assert.equal(tierOf("docsy/notes.md"), "docs", "Markdown anywhere outside the exceptions");
  assert.equal(tierOf("docsy/notes.txt"), "branch");
  assert.equal(tierOf("README.md", "eslint.config.js"), "branch");
});

test("AC1: a platform path adds Windows on the floor (and macOS while BRANCH_MACOS holds), a packaging path the pack smoke on Linux and Windows; else the bare branch tier", () => {
  assert.deepEqual(legsFor("src/cli.ts"), { test: BRANCH, pack: [] });
  assert.deepEqual(legsFor("docs/x.md", "src/runner.ts"), { test: BRANCH, pack: [] });
  for (const file of ["src/lock.ts", "src/knowledge/paths.ts", "src/fs/open.ts", "test/support/isolate.mjs", ".gitattributes"]) {
    assert.deepEqual(legsFor(file).test, PLATFORM, file);
  }
  for (const file of ["test/pack-files.txt", "src/version.ts", "vendor/acorn/acorn.mjs", ".npmrc"]) {
    assert.deepEqual(legsFor(file), { test: BRANCH, pack: PACK }, file);
  }
  for (const file of ["package.json", ".github/workflows/ci.yml", "scripts/ci-tier.mjs", "scripts/pack-smoke.ps1", "tsconfig.json"]) {
    assert.deepEqual(legsFor(file), { test: PLATFORM, pack: PACK }, file);
  }
  assert.deepEqual(legsFor("scripts/pack-smoke/x.txt"), { test: BRANCH, pack: [] }, "* stays inside one name");
  assert.deepEqual(legsFor("docs/x.md"), { test: [], pack: [] });
});

test("CHORE-016: each Windows and Linux leg of a branch is every shard once, a macOS leg and a full-tier leg are whole, and the coverage run is three shards", () => {
  assert.deepEqual([COVERAGE_SHARDS, TEST_SHARDS], [3, 2]);
  assert.deepEqual(coverageLegs(), [
    { index: 1, shard: "1/3" },
    { index: 2, shard: "2/3" },
    { index: 3, shard: "3/3" },
  ]);
  const branch = legs({ tier: "branch", platform: true, macos: true }).test;
  assert.deepEqual(legNames(branch), ["ubuntu-latest 26.x", "windows-latest 24.x", `windows-latest ${FLOOR}`, "macos-latest 24.x"]);
  assert.deepEqual(
    branch.filter((leg) => leg.os === "windows-latest" && leg.node === "24.x").map((leg) => parseShard(leg.shard)),
    [
      { index: 1, total: 2 },
      { index: 2, total: 2 },
    ],
  );
  assert.ok(
    legs({ tier: "full" }).test.every((leg) => !("shard" in leg)),
    "`npm run check` judges its leg's thresholds, so it needs every file",
  );
});

test("the legs of each tier: docs runs no test leg, branch the unit tests, full every OS and Node version with `npm run check` and every pack smoke", () => {
  assert.deepEqual(legs({ tier: "docs", platform: true, packaging: true }), { test: [], pack: [] });
  const branch = legs({ tier: "branch", platform: true, packaging: true });
  assert.deepEqual(legNames(branch.test), PLATFORM);
  assert.ok(!branch.pack.some((leg) => leg.os === "macos-latest"), "the macOS pack smoke is for the full tier and the nightly run");
  const full = legs({ tier: "full" });
  assert.equal(full.test.length, OSES.length * NODES.length - 1);
  assert.ok(full.test.every((leg) => leg.script === "check"));
  assert.ok(!full.test.some((leg) => leg.os === CHECK_LEG.os && leg.node === CHECK_LEG.node), "the check job is that leg");
  assert.equal(new Set(full.test.map((leg) => `${leg.os} ${leg.node}`)).size, full.test.length);
  assert.deepEqual(
    full.pack.map((leg) => `${leg.os} ${leg.shells}`),
    [...PACK, "macos-latest bash,zsh,pwsh"],
  );
  assert.deepEqual(CHECK_LEG, { os: "ubuntu-latest", node: FLOOR });
});

test("OD-71, kept after the 0.9-internal cut (OD-73, E13-Q1): a branch's platform path adds Windows on the floor and no macOS leg; the full tier keeps every macOS leg", () => {
  const names = (picked) => legNames(picked.test);
  assert.deepEqual(
    names(legs({ tier: "branch", platform: true })),
    [...BRANCH, `windows-latest ${FLOOR}`],
    "only a new decision entry returns macOS to the branch gates (OD-73, E13-Q1)",
  );
  assert.deepEqual(names(legs({ tier: "branch", platform: true, macos: true })), [...BRANCH, `windows-latest ${FLOOR}`, "macos-latest 24.x"]);
  assert.deepEqual(
    legs({ tier: "full" })
      .test.filter((leg) => leg.os === "macos-latest")
      .map((leg) => leg.node),
    NODES,
  );
});

test("the base is the newest ancestor with a green gate, else the merge base; a failed lookup stops at the merge base", async () => {
  const asked = [];
  const lookup =
    (...green) =>
    async (sha) => {
      asked.push(sha);
      return green.includes(sha);
    };
  assert.deepEqual(await selectBase({ ancestors: ["c3", "c2", "c1"], mergeBase: "m", isGreen: lookup("c2", "c1") }), {
    base: "c2",
    reason: "the newest ancestor with a green gate",
  });
  assert.deepEqual(asked, ["c3", "c2"]);
  assert.equal((await selectBase({ ancestors: ["c3", "c2", "c1"], mergeBase: "m", isGreen: lookup() })).base, "m");
  const failing = async (sha) => {
    if (sha === "c2") throw new Error("GET /repos/o/r/commits/c2/check-runs: HTTP 502");
    return sha === "c1";
  };
  const failed = await selectBase({ ancestors: ["c3", "c2", "c1"], mergeBase: "m", isGreen: failing });
  assert.equal(failed.base, "m", "never a green ancestor behind a failed lookup");
  assert.match(failed.reason, /^the merge base: the gate lookup failed \(.*HTTP 502\)$/);
  assert.deepEqual(await selectBase({ ancestors: ["c1"], mergeBase: "m", isGreen: null }), {
    base: "m",
    reason: "the merge base: no gate lookup without GITHUB_TOKEN and GITHUB_REPOSITORY",
  });
  assert.equal((await selectBase({ ancestors: ["c1"], mergeBase: null, isGreen: lookup() })).base, null);
});

test("AC1: a record-and-status commit on top of a green SHA is docs; otherwise the branch's code counts; main and a dispatch never lower the tier", async () => {
  const { git, A, X, Y } = fixtureRepo();
  const docs = await plan({ env: pushTo("wp/b-999"), git, lists, isGreen: greenAt(X) });
  assert.deepEqual(
    { tier: docs.tier, base: docs.base, test: docs.test, pack: docs.pack, paths: docs.paths },
    { tier: "docs", base: X, test: [], pack: [], paths: 2 },
  );

  const code = await plan({ env: pushTo("wp/b-999"), git, lists, isGreen: greenAt() });
  assert.deepEqual([code.tier, code.base, code.platform, code.packaging, legNames(code.test)], ["branch", A, true, false, PLATFORM]);
  assert.match(
    code.summary,
    /^CI tier branch \(not documentation: src\/lock\.ts\); base [0-9a-f]{12}, the merge base: no green gate on the 1 nearest ancestor\(s\); 3 changed path\(s\); /,
  );

  const greenTip = await plan({ env: pushTo("wp/b-999"), git, lists, isGreen: greenAt(Y, X) });
  assert.equal(greenTip.base, X, "HEAD itself is never the base");

  // A push to main whose tip had no green gate: at least the branch tier, and no merge-base stop.
  const main = await plan({ env: pushTo("main"), git, lists, isGreen: greenAt(X) });
  assert.deepEqual([main.tier, main.base, main.platform], ["branch", X, false]);
  assert.match(main.summary, /^CI tier branch \(main gets at least the branch tier\); /);
  const untested = await plan({ env: pushTo("main"), git, lists, isGreen: greenAt() });
  assert.deepEqual([untested.base, untested.paths, untested.platform, untested.packaging], [null, 6, true, true], "every tracked path");

  const raised = await plan({ env: pushTo("wp/b-999", { GITHUB_EVENT_NAME: "workflow_dispatch", CI_TIER: "branch" }), git, lists, isGreen: greenAt(X) });
  assert.deepEqual([raised.tier, legNames(raised.test)], ["branch", BRANCH]);
  const full = await plan({ env: pushTo("wp/b-999"), git, lists, tier: "full", isGreen: greenAt(X) });
  assert.deepEqual([full.tier, full.test.length, full.pack.length], ["full", 11, 3]);
  await assert.rejects(plan({ env: pushTo("wp/b-999", { CI_TIER: "docs" }), git, lists, isGreen: greenAt() }), /unknown tier "docs"/);

  const pull = await plan({
    env: { GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/9/merge", GITHUB_BASE_REF: "main" },
    git,
    lists,
    isGreen: () => assert.fail("a pull request diffs against the merge base, without a lookup"),
  });
  assert.deepEqual([pull.tier, pull.base], ["branch", A]);

  git(["update-ref", "-d", "refs/remotes/origin/main"]);
  const lost = await plan({ env: pushTo("wp/b-999"), git, lists, isGreen: greenAt() });
  assert.deepEqual([lost.base, lost.tier, lost.platform, lost.packaging], [null, "branch", true, true], "no merge base: every tracked path");
});

test("plan writes one-line outputs and a one-line summary for the workflow, and the token reaches no output", async () => {
  const { git, X } = fixtureRepo();
  const dir = tempDir("ai4snow-ci-out-");
  const env = {
    ...pushTo("wp/b-999"),
    GITHUB_REPOSITORY: "o/r",
    GITHUB_TOKEN: TOKEN,
    GITHUB_OUTPUT: path.join(dir, "output"),
    GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
  };
  const { fetch, calls } = fakeGitHub({ [checkRunsPath(X)]: checkRuns(gateRun({ head_sha: X })) });
  const [out, err] = [sink(), sink()];
  assert.equal(await tierMain(["plan"], { env, git, fetch, lists, out, err }), 0);
  const outputs = Object.fromEntries(
    readFileSync(env.GITHUB_OUTPUT, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  assert.deepEqual(outputs, {
    tier: "docs",
    platform: "false",
    packaging: "false",
    floor: FLOOR,
    coverage: JSON.stringify(coverageLegs()),
    test: "[]",
    pack: "[]",
  });
  const summary = readFileSync(env.GITHUB_STEP_SUMMARY, "utf8");
  assert.match(
    summary,
    /^CI tier docs \(every changed path is documentation\); base [0-9a-f]{12}, the newest ancestor with a green gate; 2 changed path\(s\); the static checks and the coverage run only\.\n$/,
  );
  assert.equal(JSON.parse(out.text()).tier, "docs");
  assert.deepEqual(
    calls.map((call) => [call.path, call.authorization]),
    [[checkRunsPath(X), `Bearer ${TOKEN}`]],
  );
  for (const text of [out.text(), err.text(), summary, readFileSync(env.GITHUB_OUTPUT, "utf8")]) assert.ok(!text.includes(TOKEN));
  assert.equal(await tierMain(["plan", "--tier", "most"], { env: { ...env, GITHUB_OUTPUT: "", GITHUB_STEP_SUMMARY: "" }, git, fetch, lists, out, err }), 2);
});

test("the gate passes only if the plan passed and every other job passed or was left out by the plan", async () => {
  const plan = (test, pack, result = "success") => ({ result, outputs: { tier: "branch", test, pack } });
  const others = { coverage: { result: "success" }, "coverage-merge": { result: "success" }, review: { result: "success" } };
  const needs = (planned, check, unit, pack) => ({
    plan: planned,
    check: { result: check },
    ...others,
    test: { result: unit },
    "pack-smoke": { result: pack },
  });
  const table = [
    [plan("[{}]", "[{}]"), "success", "success", "success", true],
    [plan("[]", "[]"), "success", "skipped", "skipped", true],
    [plan("[{}]", "[]"), "success", "success", "skipped", true],
    [plan("[{}]", "[{}]"), "failure", "success", "skipped", false],
    [plan("[{}]", "[]"), "success", "failure", "skipped", false],
    [plan("[{}]", "[]"), "success", "cancelled", "skipped", false],
    [plan("[{}]", "[]"), "success", "skipped", "skipped", false],
    [plan("[{}]", "[{}]"), "success", "success", "skipped", false],
    [plan("[]", "[]"), "skipped", "skipped", "skipped", false],
    [plan("[]", "[]", "failure"), "skipped", "skipped", "skipped", false],
  ];
  for (const [planned, check, unit, pack, pass] of table) {
    assert.equal(gateVerdict(needs(planned, check, unit, pack)).pass, pass, JSON.stringify([planned, check, unit, pack]));
  }
  assert.deepEqual(gateVerdict(needs(plan("[{}]", "[]"), "success", "skipped", "skipped")).rows, [
    "plan: success",
    "check: success",
    "coverage: success",
    "coverage-merge: success",
    "test: skipped, but the plan wanted it",
    "pack-smoke: skipped, left out by the plan",
    "review: success",
  ]);
  assert.equal(gateVerdict({}).pass, false);

  // CHORE-016: the coverage shards and their merge are on every tier, so the plan never leaves one out; a job that the gate's
  // `needs` does not name was not waited for.
  for (const planned of [plan("[]", "[]"), plan("[{}]", "[{}]")]) {
    const good = planned.outputs.test === "[]" ? needs(planned, "success", "skipped", "skipped") : needs(planned, "success", "success", "success");
    assert.equal(gateVerdict(good).pass, true);
    for (const job of ["check", "coverage", "coverage-merge", "review"]) {
      for (const result of ["failure", "cancelled", "skipped", undefined])
        assert.equal(gateVerdict({ ...good, [job]: { result } }).pass, false, `${job} ${result}`);
    }
    for (const job of GATED) {
      const { [job]: _left, ...rest } = good;
      const { pass, rows } = gateVerdict(rest);
      assert.equal(pass, false, `without ${job}`);
      assert.ok(rows.includes(`${job}: missing`), rows.join("; "));
    }
  }

  const run = async (value) => {
    const [out, err] = [sink(), sink()];
    const code = await tierMain(["gate"], { env: value === undefined ? {} : { NEEDS: JSON.stringify(value) }, out, err });
    return { code, err: err.text() };
  };
  assert.equal((await run(needs(plan("[]", "[]"), "success", "skipped", "skipped"))).code, 0);
  const failed = await run(needs(plan("[{}]", "[]"), "success", "failure", "skipped"));
  assert.equal(failed.code, 1);
  assert.match(
    failed.err,
    /^::error::gate failed: plan: success; check: success; coverage: success; coverage-merge: success; test: failure; pack-smoke: skipped, left out by the plan; review: success\n$/,
  );
  assert.equal((await run()).code, 2);
});

test("every source file that names the OS or file-system specifics is a platform path, and every listed file exists", () => {
  const OS_SPECIFIC = /process\.platform|\bwin32\b|icacls|symlink|chmod|LOCALAPPDATA|XDG_/;
  const sources = readdirSync(path.join(root, "src"), { recursive: true })
    .map((name) => `src/${String(name).split(path.sep).join("/")}`)
    .filter((file) => file.endsWith(".ts"));
  const specific = sources.filter((file) => OS_SPECIFIC.test(readFileSync(path.join(root, file), "utf8")));
  assert.ok(specific.length >= 10, specific.join(", "));
  assert.deepEqual(
    specific.filter((file) => classify([file], lists).platform.length === 0),
    [],
    "add these to platform in scripts/ci-paths.json",
  );
  const raw = JSON.parse(readFileSync(path.join(root, "scripts", "ci-paths.json"), "utf8"));
  for (const key of ["notDocs", "platform", "packaging"]) {
    for (const glob of raw[key].filter((entry) => !/[*?]/.test(entry))) assert.ok(existsSync(path.join(root, glob)), `${key}: ${glob} does not exist`);
  }
});

test("AC3: a green gate on the pushed tip passes; none, a failed, cancelled, skipped or running one, another SHA's or another app's fails", async () => {
  const cases = [
    [checkRuns(gateRun()), true],
    [checkRuns(), false],
    [checkRuns(gateRun({ conclusion: "failure" })), false],
    [checkRuns(gateRun({ conclusion: "cancelled" })), false],
    [checkRuns(gateRun({ conclusion: "skipped" })), false],
    [checkRuns(gateRun({ status: "in_progress", conclusion: null })), false],
    [checkRuns(gateRun({ head_sha: SHA_B })), false],
    [checkRuns(gateRun({ app: { slug: "some-other-app" } })), false],
    [checkRuns(gateRun({ name: "gate (old)" })), false],
    [checkRuns(gateRun({ id: 1, conclusion: "failure" }), gateRun({ id: 2 })), true],
    [checkRuns(gateRun({ id: 1 }), gateRun({ id: 3, conclusion: "skipped" })), true],
  ];
  for (const [body, green] of cases) {
    const { fetch } = fakeGitHub({ [checkRunsPath(SHA_A)]: body });
    assert.equal((await findGate({ owner: "o", repo: "r", sha: SHA_A, token: TOKEN, fetch })).green, green, JSON.stringify(body.check_runs));
  }
  const { fetch } = fakeGitHub({ [checkRunsPath(SHA_A)]: checkRuns(gateRun({ conclusion: "failure" }), gateRun({ app: { slug: "x\n::set-output" } })) });
  assert.equal((await findGate({ owner: "o", repo: "r", sha: SHA_A, token: TOKEN, fetch })).found, "gate failure; gate success (from the app x???set-output)");
});

test("AC3: the audit reads the pushed tip only, so a two-commit push with a gate run only on its final SHA passes; without one, main turns red", async () => {
  const dir = tempDir("ai4snow-ci-audit-");
  let runs = 0;
  const audit = async (sha, routes, extra = {}) => {
    const env = { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: path.join(dir, `output-${++runs}`), ...extra };
    const { fetch, calls } = fakeGitHub(routes);
    const [out, err] = [sink(), sink()];
    const code = await auditMain(["--sha", sha], { env, fetch, out, err });
    const output = existsSync(env.GITHUB_OUTPUT) ? readFileSync(env.GITHUB_OUTPUT, "utf8") : "";
    for (const text of [out.text(), err.text(), output]) assert.ok(!text.includes(TOKEN), "the token is never printed");
    return { code, output, out: out.text(), err: err.text(), calls };
  };
  const twoCommits = { [checkRunsPath(SHA_A)]: checkRuns(), [checkRunsPath(SHA_B)]: checkRuns(gateRun({ head_sha: SHA_B })) };
  const landed = await audit(SHA_B, twoCommits);
  assert.deepEqual([landed.code, landed.output, landed.out], [0, "green=true\n", `audit: ${SHA_B} has a green gate\n`]);
  assert.deepEqual(
    landed.calls.map((call) => [call.path, call.authorization]),
    [[checkRunsPath(SHA_B), `Bearer ${TOKEN}`]],
  );
  assert.match(landed.calls[0].url, /\?check_name=gate&filter=all&per_page=100&page=1$/, "every run of the SHA, so a skipped gate on main hides nothing");

  const red = await audit(SHA_A, twoCommits);
  assert.deepEqual([red.code, red.output], [1, "green=false\n"]);
  assert.match(red.err, new RegExp(`^::error::main's tip ${SHA_A} has no green gate: no gate check run\\. `));

  const down = await audit(SHA_B, { [checkRunsPath(SHA_B)]: 502 });
  assert.deepEqual([down.code, down.output], [1, "green=false\n"]);
  assert.match(down.err, /no green gate: the check runs could not be read \(GET \/repos\/o\/r\/commits\/b+\/check-runs: HTTP 502\)/);

  assert.equal((await audit("abc123", twoCommits)).code, 2, "a short sha");
  assert.equal((await audit(SHA_B, twoCommits, { GITHUB_TOKEN: "" })).code, 2, "no token");
  assert.equal((await audit(SHA_B, twoCommits, { GITHUB_REPOSITORY: "o" })).code, 2, "no repository");
});

test("the nightly skip check: a run that passed the matrix on this SHA in the last 7 days skips; a run that skipped its own matrix, an older one or none does not", async () => {
  const now = Date.parse("2026-12-20T03:17:00Z");
  const runsPath = "/repos/o/r/actions/workflows/nightly.yml/runs";
  const jobsPath = (id) => `/repos/o/r/actions/runs/${id}/jobs`;
  const run = (id, daysAgo, sha = SHA_A) => ({ id, head_sha: sha, run_started_at: new Date(now - daysAgo * DAY).toISOString() });
  const skipped = {
    jobs: [
      { name: "skip check", conclusion: "success" },
      { name: `check (ubuntu-latest, Node ${FLOOR})`, conclusion: "skipped" },
    ],
  };
  const tested = {
    jobs: [
      { name: `check (ubuntu-latest, Node ${FLOOR})`, conclusion: "success" },
      { name: "pack smoke (ubuntu-latest)", conclusion: "success" },
    ],
  };
  const ask = (routes) => nightlyTested({ owner: "o", repo: "r", sha: SHA_A, token: TOKEN, now, ...fakeGitHub(routes) });

  const fresh = await ask({ [runsPath]: { workflow_runs: [run(3, 1), run(2, 2), run(1, 9)] }, [jobsPath(3)]: skipped, [jobsPath(2)]: tested });
  assert.equal(fresh.tested, true, fresh.reason);
  assert.match(fresh.reason, /^nightly run 2 passed the full matrix on a{12} 2\.0 days ago$/);
  const stale = await ask({
    [runsPath]: { workflow_runs: [run(3, 1), run(2, 7.5), run(1, 9)] },
    [jobsPath(3)]: skipped,
    [jobsPath(2)]: tested,
    [jobsPath(1)]: tested,
  });
  assert.equal(stale.tested, false, "a chain of skips never extends the 7 days");
  assert.equal((await ask({ [runsPath]: { workflow_runs: [run(4, 1, SHA_B)] }, [jobsPath(4)]: tested })).tested, false, "another SHA's run");
  assert.equal((await ask({ [runsPath]: { workflow_runs: [] } })).tested, false);

  const dir = tempDir("ai4snow-ci-nightly-");
  const env = { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: "o/r", GITHUB_OUTPUT: path.join(dir, "output") };
  const [out, err] = [sink(), sink()];
  const { fetch } = fakeGitHub({ [runsPath]: 403 });
  assert.equal(await auditMain(["nightly", "--sha", SHA_A], { env, fetch, out, err, now }), 0);
  assert.equal(readFileSync(env.GITHUB_OUTPUT, "utf8"), "tested=false\n", "an API error runs the matrix");
  assert.match(err.text(), /^::warning::the nightly runs could not be read \(GET .*: HTTP 403\): the matrix runs\n$/);
  assert.ok(!(out.text() + err.text()).includes(TOKEN));
});
