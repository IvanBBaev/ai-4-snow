import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MIN_NODE } from "../build/node-guard.js";
import { BRANCH_MACOS, FLOOR, GATED, NODES, OSES, STORY_LEGS, legs } from "../scripts/ci-tier.mjs";
import { tempDir } from "./support/tmp.mjs";
import { jobField, jobNeeds, permissionsAt, workflowJobs } from "./support/workflows.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => readFileSync(path.join(root, ...parts), "utf8");
const workflowsDir = path.join(root, ".github", "workflows");
const workflows = readdirSync(workflowsDir).filter((name) => /\.ya?ml$/.test(name));
const ci = read(".github", "workflows", "ci.yml");
const nightly = read(".github", "workflows", "nightly.yml");
const ciJobs = workflowJobs(ci);
const nightlyJobs = workflowJobs(nightly);

test("source files are checked out with LF line endings on every OS", () => {
  const sources = readdirSync(path.join(root, "src"), { recursive: true }).filter((name) => name.endsWith(".ts"));
  assert.ok(sources.length > 0);
  for (const file of [...sources.map((name) => path.join("src", name)), path.join("skills", "ai-4-snow", "SKILL.md")]) {
    assert.equal(read(file).includes("\r"), false, `${file} contains CR`);
  }
  assert.match(read(".gitattributes"), /^\* text=auto eol=lf$/m);
});

test("every workflow action is pinned to a full commit SHA with its version in a comment", () => {
  assert.deepEqual(workflows.filter((name) => ["ci.yml", "nightly.yml"].includes(name)).sort(), ["ci.yml", "nightly.yml"]);
  let pinned = 0;
  for (const name of workflows) {
    for (const line of readFileSync(path.join(workflowsDir, name), "utf8").split("\n")) {
      const uses = /^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/.exec(line);
      if (!uses || uses[1].startsWith("./")) continue;
      assert.match(uses[1], /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${name}: ${line.trim()}`);
      assert.match(uses[2], /^\s+#\s*v\d/, `${name}: ${line.trim()} lacks a version comment`);
      pinned++;
    }
  }
  assert.ok(pinned > 0);
});

test("the licence is GPL-3.0-or-later in LICENSE, package.json and the README, and the tarball carries it (OD-69, B-501)", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.license, "GPL-3.0-or-later");
  assert.ok(pkg.files.includes("LICENSE"));
  assert.match(read("LICENSE"), /^\s+GNU GENERAL PUBLIC LICENSE\n\s+Version 3, 29 June 2007\n/);
  assert.ok(read("LICENSE").includes("END OF TERMS AND CONDITIONS"), "the full GPL v3 text");
  const readme = read("README.md");
  assert.ok(readme.includes(`Copyright (C) 2026 ${pkg.author.replace(/ <.*>$/, "")}.`), "the README's notice names the package author");
  assert.match(readme, /either version 3 of the\nLicense, or \(at your option\) any later version \(`GPL-3\.0-or-later`/);
});

test("the Node floor agrees across engines, the runtime guard, CI's plan and the nightly matrix", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.engines.node, ">=22.13");
  assert.ok(MIN_NODE.startsWith("22.13."), MIN_NODE);
  assert.match(pkg.packageManager, /^npm@\d+\.\d+\.\d+$/);
  assert.equal(FLOOR, MIN_NODE);
  assert.match(nightly, new RegExp(`^ +node: \\['${MIN_NODE.replaceAll(".", "\\.")}', `, "m"));
  // Outside its comments, ci.yml names no floor of its own: the plan's legs and its floor output do.
  assert.doesNotMatch(ci.replace(/(^|\s)#.*$/gm, "$1"), /\b22\.13\b/);
  assert.match(ci, /^ {10}node-version: \$\{\{ needs\.plan\.outputs\.floor \}\}$/m);
});

test("CI runs on work branches before merge, runs on main are never cancelled, and neither are nightly runs (OD-26, U19)", () => {
  assert.match(ci, /^\s+branches: \[main, 'wp\/\*\*', 'train\/\*\*'\]$/m);
  assert.match(ci, /^\s+cancel-in-progress: \$\{\{ github\.ref != 'refs\/heads\/main' \}\}$/m);
  // A shared group on main would cancel a pending run whenever a newer one is queued (U19).
  const group = /^concurrency:\n\s+group: (.+)$/m.exec(ci)?.[1];
  assert.equal(group, "ci-${{ github.ref }}${{ github.ref == 'refs/heads/main' && format('-{0}', github.sha) || '' }}");
  assert.doesNotMatch(ci, /^\s+queue:/m, "queue: max with cancel-in-progress is a workflow validation error");
  assert.match(nightly, /^concurrency:\n {2}group: nightly-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: false$/m);
  assert.match(nightly, /^on:\n {2}schedule:\n {4}- cron: '\d+ \d+ \* \* \*'\n(?: {4}- cron: '\d+ \*\/4 \* \* \*'\n)? {2}workflow_dispatch:\n\n/m);
  // OD-71: the nightly also runs every 4 hours exactly while macOS is off the branch gates.
  assert.equal(/^ {4}- cron: '\d+ \*\/4 \* \* \*'$/m.test(nightly), !BRANCH_MACOS, "the 4-hourly nightly and BRANCH_MACOS change together (OD-71)");
  // The limits of OD-71 as OD-75 (E15-Q14) and OD-77 (E17-Q3) amend them: 45 minutes for a macOS leg that runs `check`,
  // 15 for a macOS `test:unit` leg; 50 for a Windows leg and 35 for a Linux leg (CHORE-013); 50 for the check job
  // and for every leg of the nightly's check, as OD-79 (E19-Q8) amends them (CHORE-014).
  assert.equal(
    jobField(ciJobs.get("test"), "timeout-minutes"),
    "${{ matrix.os == 'macos-latest' && matrix.script == 'check' && 45 || matrix.os == 'windows-latest' && 50 || matrix.os == 'macos-latest' && matrix.script == 'test:unit' && 15 || 35 }}",
  );
  assert.equal(jobField(ciJobs.get("check"), "timeout-minutes"), "50", "CHORE-014: the check job's limit (OD-79, E19-Q8)");
  // CHORE-016: the split jobs keep the whole runs' limits until 20 runs of data bring them down (CHORE-018).
  assert.equal(jobField(ciJobs.get("coverage"), "timeout-minutes"), "50");
  assert.equal(jobField(ciJobs.get("coverage-merge"), "timeout-minutes"), "15");
  // The 45 follows the leg's script, so the plan must keep giving every full-tier macOS leg `check` and a branch's a whole `test:unit`.
  const macosScripts = (plan) => [...new Set(plan.test.filter((leg) => leg.os === "macos-latest").map((leg) => leg.script))];
  assert.deepEqual(macosScripts(legs({ tier: "full" })), ["check"]);
  assert.deepEqual(macosScripts(legs({ tier: "branch", platform: true, macos: true })), ["test:unit"]);
});

test("a claim push (a new wp/** branch without commits) runs no CI job, every other push does, a new train/** branch without commits too (B-118, B-159)", () => {
  const claim =
    "!(github.event_name == 'push' && github.event.created && toJSON(github.event.commits) == '[]' && !startsWith(github.ref, 'refs/heads/train/'))";
  const mainPush = "github.event_name == 'push' && github.ref == 'refs/heads/main'";
  assert.equal(jobField(ciJobs.get("audit"), "if"), `\${{ ${mainPush} }}`, "the audit runs on a push to main only, never on a claim");
  assert.equal(jobField(ciJobs.get("plan"), "if"), `\${{ !cancelled() && ${claim} && !(${mainPush} && needs.audit.outputs.green == 'true') }}`);
  // Every other job runs only after the plan ran: it needs the plan (or check, which needs it) and checks the result itself.
  const guards = {
    check: "${{ !cancelled() && needs.plan.result == 'success' }}",
    coverage: "${{ !cancelled() && needs.plan.result == 'success' }}",
    "coverage-merge": "${{ !cancelled() && needs.coverage.result == 'success' }}",
    test: "${{ !cancelled() && needs.plan.result == 'success' && needs.plan.outputs.test != '[]' }}",
    story: "${{ !cancelled() && needs.plan.result == 'success' && needs.plan.outputs.story != '[]' }}",
    "pack-smoke": "${{ !cancelled() && needs.check.result == 'success' && needs.plan.outputs.pack != '[]' }}",
    review: "${{ !cancelled() && needs.plan.result == 'success' }}",
    gate: `\${{ !cancelled() && needs.plan.result != 'skipped' && !(${mainPush}) }}`,
  };
  // The mutants job (B-151) has its own test below.
  assert.deepEqual([...ciJobs.keys()].filter((id) => id !== "mutants").sort(), ["audit", "plan", ...Object.keys(guards)].sort());
  for (const [id, guard] of Object.entries(guards)) {
    assert.equal(jobField(ciJobs.get(id), "if"), guard, id);
    assert.ok(jobNeeds(ciJobs.get(id)).includes("plan"), `${id} needs the plan`);
  }
  // A claim's head is main's, which the review job fails on any branch but main (B-120): it runs only once the plan ran, and the plan skips a claim.
  assert.deepEqual(jobNeeds(ciJobs.get("review")), ["plan"]);
  assert.match(jobField(ciJobs.get("review"), "if"), /needs\.plan\.result == 'success'/);
  assert.doesNotMatch(ci, /always\(\)/);
});

test("the legs of each tier: ci.yml takes its matrices and floor from the plan and skips an empty one; nightly.yml runs the full matrix (B-128)", () => {
  const check = ciJobs.get("check");
  assert.equal(jobField(check, "runs-on"), "ubuntu-latest");
  assert.doesNotMatch(check, /^ {4}strategy:/m, "the static checks run once");
  // The build is for the perf tests and the identifier gate's range, which test:coverage left it for before CHORE-016.
  assert.match(
    check,
    /^ {6}- run: npm run typecheck\n {6}- run: npm run lint\n {6}- run: npm run format:check\n(?: {6}#.*\n)* {6}- run: npm run build\n {6}- name: Perf/m,
  );
  assert.ok(check.indexOf("- run: npm run build\n") < check.indexOf("- name: Identifier gate history range\n"));
  assert.match(check, /^ {6}- run: npm audit signatures$/m);
  for (const once of ["npm run typecheck", "npm run lint", "npm run format:check", "npm audit signatures", "scripts/commit-trailers.mjs", "--history --range"])
    assert.equal(ci.split("\n").filter((line) => /^ +(?:- )?run: /.test(line) && line.includes(once)).length, 1, `${once} runs once`);
  assert.match(check, /^ {6}- name: Perf tests \(full tier\)\n {8}if: needs\.plan\.outputs\.tier == 'full'\n {8}run: npm run test:perf$/m);
  assert.match(check, /^ {10}fetch-depth: 0$/m);
  for (const [id, output] of [
    ["coverage", "coverage"],
    ["test", "test"],
    ["story", "story"],
    ["pack-smoke", "pack"],
  ]) {
    // The whole block: an `exclude` would drop a shard, or a leg, with the job still green.
    const strategy = /^ {4}strategy:\n(?: {5,}.*\n)*/m.exec(ciJobs.get(id))?.[0];
    const include = `\${{ fromJSON(needs.plan.outputs.${output}) }}`;
    assert.equal(strategy, `    strategy:\n      fail-fast: false\n      matrix:\n        include: ${include}\n`, id);
    assert.match(ciJobs.get("plan"), new RegExp(`^ {6}${output}: \\$\\{\\{ steps\\.plan\\.outputs\\.${output} \\}\\}$`, "m"), id);
    assert.equal(jobField(ciJobs.get(id), "runs-on"), id === "coverage" ? "ubuntu-latest" : "${{ matrix.os }}", id);
  }
  assert.match(ciJobs.get("test"), /^ {6}- run: npm run \$\{\{ matrix\.script \}\}$/m);
  assert.match(ciJobs.get("pack-smoke"), /^ {6}- run: npm run pack:smoke -- --shells '\$\{\{ matrix\.shells \}\}'$/m);

  // nightly.yml: the full tier's legs, every one running `npm run check`. The macOS legs are a job
  // of their own, at most two at a time, with check's environment and steps (FIX-052).
  const matrix = (job, key) =>
    new RegExp(`^ {8}${key}: \\[(.+)\\]$`, "m")
      .exec(nightlyJobs.get(job))?.[1]
      .split(", ")
      .map((value) => value.replace(/^'|'$/g, ""));
  assert.deepEqual([...matrix("check", "os"), ...matrix("check-macos", "os")].sort(), [...OSES].sort());
  assert.deepEqual(matrix("check-macos", "os"), ["macos-latest"]);
  assert.deepEqual(matrix("check", "node"), NODES);
  assert.deepEqual(matrix("check-macos", "node"), NODES);
  assert.match(nightlyJobs.get("check"), /^ {4}env: &check-env\n/m);
  assert.match(nightlyJobs.get("check"), /^ {4}steps: &check-steps\n/m);
  assert.match(nightlyJobs.get("check"), /^ {6}- run: npm run check\n/m);
  assert.match(nightlyJobs.get("check-macos"), /^ {6}max-parallel: 2$/m);
  assert.equal(jobField(nightlyJobs.get("check-macos"), "timeout-minutes"), "45", "OD-71's limit for a macOS leg, kept after the cut (OD-77, E17-Q3)");
  assert.equal(
    jobField(nightlyJobs.get("check"), "timeout-minutes"),
    "50",
    "CHORE-014: 50 for a Windows and a Linux leg, as the check job runs coverage and perf (OD-79, E19-Q8)",
  );
  assert.match(nightlyJobs.get("check-macos"), /^ {4}env: \*check-env\n {4}steps: \*check-steps\n?$/m);
  assert.equal(jobField(nightlyJobs.get("check-macos"), "name"), jobField(nightlyJobs.get("check"), "name"));
  const pack = [...nightlyJobs.get("pack-smoke").matchAll(/^ {10}- \{ os: ([\w-]+), shells: '([\w,]+)' \}$/gm)].map(([, os, shells]) => ({ os, shells }));
  assert.deepEqual(
    pack.sort((a, b) => a.os.localeCompare(b.os)),
    legs({ tier: "full" }).pack.sort((a, b) => a.os.localeCompare(b.os)),
  );
});

/** The steps of a job, each the lines from its `- ` on, without comments. */
const stepsOf = (job) =>
  job
    .slice(job.indexOf("\n    steps:\n") + "\n    steps:\n".length)
    .replace(/^ *#.*\n/gm, "")
    .split(/\n(?= {6}- )/)
    .map((step) => step.trimEnd());

test("CHORE-016: a shard gets its number from the matrix, and its report reaches the merge, or a job fails", () => {
  const coverage = stepsOf(ciJobs.get("coverage"));
  assert.deepEqual(coverage.slice(-2), [
    "      - run: npm run test:coverage:shard\n        env:\n          AI4SNOW_DENYLIST_REQUIRED: ${{ vars.AI4SNOW_DENYLIST_REQUIRED }}\n          TEST_SHARD: ${{ matrix.shard }}",
    [
      "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
      "        with:",
      "          name: coverage-shard-${{ matrix.index }}",
      "          path: coverage/",
      "          if-no-files-found: error",
      "          overwrite: true",
      "          retention-days: 1",
    ].join("\n"),
  ]);
  assert.match(ciJobs.get("coverage"), /^ {10}fetch-depth: 0$/m, "any shard may hold the history tests");
  assert.match(ciJobs.get("coverage"), /^ {6}fail-fast: false$/m);
  // The floor's Node in the shards and in the merge, which refuses another's report.
  for (const id of ["check", "coverage", "coverage-merge"]) assert.match(ciJobs.get(id), /^ {10}node-version: \$\{\{ needs\.plan\.outputs\.floor \}\}$/m, id);

  assert.deepEqual(jobNeeds(ciJobs.get("coverage-merge")), ["plan", "coverage"]);
  // The ratchet (B-130) holds on Linux with the floor's Node only, and compares the branch with main.
  assert.equal(jobField(ciJobs.get("coverage-merge"), "runs-on"), "ubuntu-latest");
  assert.match(ciJobs.get("coverage-merge"), /^ {10}fetch-depth: 0$/m);
  assert.deepEqual(stepsOf(ciJobs.get("coverage-merge")).slice(2), [
    "      - run: npm ci --ignore-scripts",
    "      - run: npm run build",
    [
      "      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2",
      "        with:",
      "          pattern: coverage-shard-*",
      "          path: ${{ runner.temp }}/coverage-shards",
    ].join("\n"),
    '      - run: node scripts/coverage.mjs merge "$RUNNER_TEMP/coverage-shards"',
  ]);

  const unit = ciJobs.get("test");
  assert.equal(
    stepsOf(unit).at(-1),
    "      - run: npm run ${{ matrix.script }}\n        env:\n          AI4SNOW_DENYLIST_REQUIRED: ${{ vars.AI4SNOW_DENYLIST_REQUIRED }}\n          TEST_SHARD: ${{ matrix.shard }}",
  );
  assert.equal(jobField(unit, "name"), "test (${{ matrix.os }}, Node ${{ matrix.node }}${{ matrix.shard && format(', {0}', matrix.shard) || '' }})");
  // A step or a job that may fail would leave its job green.
  for (const name of workflows) assert.doesNotMatch(read(".github", "workflows", name), /continue-on-error/, name);
  // scripts/ci-audit.mjs knows a nightly that ran by its `check (` jobs.
  for (const id of ["check", "check-macos"]) assert.ok(jobField(nightlyJobs.get(id), "name").startsWith("check ("), id);
  assert.doesNotMatch(nightly, /shard/i, "the nightly's legs are whole");
});

test("every action is GitHub's own", () => {
  for (const name of workflows) {
    for (const [, action] of read(".github", "workflows", name).matchAll(/^\s*(?:- )?uses: (\S+)/gm)) assert.match(action, /^actions\/[\w-]+@/, name);
  }
});

test("both history checks run on every run, with no condition, the commit trailers right after the identifier gate's range (CHORE-002)", () => {
  const steps = ciJobs.get("check").split(/\n(?= {6}- )/);
  const at = (name) => steps.findIndex((step) => step.startsWith(`      - name: ${name}\n`));
  assert.equal(at("Commit trailers"), at("Identifier gate history range") + 1);
  // A test of the ref compares ignoring case, so it would skip a branch named Main too; on main the range is empty.
  assert.doesNotMatch(steps[at("Identifier gate history range")], /^ {8}if:/m);
  assert.deepEqual(
    steps[at("Commit trailers")].split("\n").filter((line) => !/^\s*#/.test(line)),
    ["      - name: Commit trailers", "        run: node scripts/commit-trailers.mjs --range refs/remotes/origin/main..HEAD"],
  );
});

test("the gate needs every job but the audit and sums the run up; the plan needs the audit's verdict", () => {
  assert.deepEqual(jobNeeds(ciJobs.get("gate")).sort(), [...ciJobs.keys()].filter((id) => id !== "gate" && id !== "audit").sort());
  assert.deepEqual(
    [...GATED].sort(),
    jobNeeds(ciJobs.get("gate"))
      .filter((id) => id !== "plan")
      .sort(),
    "the jobs whose absence fails the verdict",
  );
  assert.doesNotMatch(ciJobs.get("gate"), /^ {4}name:/m, "its check run is named gate");
  assert.match(ciJobs.get("gate"), /^ {10}NEEDS: \$\{\{ toJSON\(needs\) \}\}\n {8}run: node scripts\/ci-tier\.mjs gate$/m);
  assert.deepEqual(jobNeeds(ciJobs.get("plan")), ["audit"]);
  assert.match(ciJobs.get("audit"), /^ {6}green: \$\{\{ steps\.audit\.outputs\.green \}\}$/m);
  assert.match(ciJobs.get("audit"), /^ {10}SHA: \$\{\{ github\.event\.after \}\}\n {8}run: node scripts\/ci-audit\.mjs --sha "\$SHA"$/m);
});

test("the story job: three OSes with Node 24.x, 3 minutes for its test step, summed up by the gate (B-159)", () => {
  const story = ciJobs.get("story");
  assert.deepEqual(STORY_LEGS, [
    { os: "ubuntu-latest", node: "24.x" },
    { os: "windows-latest", node: "24.x" },
    { os: "macos-15-intel", node: "24.x" },
  ]);
  assert.deepEqual(jobNeeds(story), ["plan"]);
  assert.match(story, /^ {10}node-version: \$\{\{ matrix\.node \}\}$/m);
  assert.match(story, /\n {6}- run: npm run test:story\n {8}timeout-minutes: 3\n(?:\n| {2}#.*\n)*$/, "its last step");
  assert.ok(Number(jobField(story, "timeout-minutes")) > 3, "the job's limit leaves the step its 3 minutes");
  assert.doesNotMatch(story, /^ {8}if:/m, "no step of it is left out");
  assert.ok(jobNeeds(ciJobs.get("gate")).includes("story"));
});

/** What is wrong with a workflow's `mutants` job (B-151): nothing without one. */
function mutantsProblems(text) {
  const jobs = workflowJobs(text);
  const job = jobs.get("mutants");
  if (job === undefined) return [];
  const problems = [];
  const guard = jobField(job, "if") ?? "";
  if (!/^\$\{\{ .+ \}\}$/.test(guard) || guard.includes("||") || !/ && needs\.plan\.outputs\.critical == 'true'(?= && | \}\}$)/.test(guard))
    problems.push("it does not run only on the critical flag");
  if (!jobNeeds(job).includes("plan")) problems.push("it does not need the plan");
  if (!jobNeeds(jobs.get("gate") ?? "").includes("mutants")) problems.push("the gate does not need it");
  return problems;
}

test("the plan hands on the critical flag, and a mutants job, when there is one, runs only on it (B-159, B-151)", () => {
  assert.match(ciJobs.get("plan"), /^ {6}critical: \$\{\{ steps\.plan\.outputs\.critical \}\}$/m);
  assert.deepEqual(mutantsProblems(ci), []);
  const planted = (guard, needs = "[plan, mutants]") =>
    `x: y\njobs:\n  mutants:\n    needs: plan\n${guard ? `    if: ${guard}\n` : ""}    runs-on: ubuntu-latest\n  gate:\n    needs: ${needs}\n`;
  const good = "${{ !cancelled() && needs.plan.result == 'success' && needs.plan.outputs.critical == 'true' }}";
  assert.deepEqual(mutantsProblems(planted(good)), []);
  for (const guard of [
    "",
    "${{ !cancelled() && needs.plan.result == 'success' }}",
    good.replace("== 'true'", "!= 'true'"),
    good.replace(" }}", " || github.ref == 'refs/heads/main' }}"),
  ])
    assert.deepEqual(mutantsProblems(planted(guard)), ["it does not run only on the critical flag"], guard);
  assert.deepEqual(mutantsProblems(planted(good, "plan")), ["the gate does not need it"]);
});

test("the review job checks the pushed branch or the pull request's head against main, with every commit (B-120)", () => {
  const review = ciJobs.get("review");
  assert.match(review, /^ {10}fetch-depth: 0$/m);
  assert.match(
    review,
    /^ {6}- env:\n {10}REF_NAME: \$\{\{ github\.head_ref \|\| github\.ref_name \}\}\n {8}run: node scripts\/review-gate\.mjs check --branch "\$REF_NAME"$/m,
  );
});

test("workflows are read-only: contents: read for the workflow, checks: read only for the plan and the audit, actions: read only for the nightly skip check", () => {
  for (const name of workflows) {
    const text = read(".github", "workflows", name);
    assert.deepEqual(permissionsAt(text, 0), ["contents: read"], name);
    if (name === "release.yml") continue; // its write permissions are pinned per job below
    assert.doesNotMatch(text, /: write\b|write-all|read-all/, name);
  }
  const jobPermissions = (jobs) => Object.fromEntries([...jobs].map(([id, job]) => [id, permissionsAt(job, 4)]).filter(([, granted]) => granted !== null));
  assert.deepEqual(jobPermissions(ciJobs), { audit: ["contents: read", "checks: read"], plan: ["contents: read", "checks: read"] });
  assert.deepEqual(jobPermissions(nightlyJobs), { fresh: ["contents: read", "actions: read"] });
  assert.equal(jobField(nightlyJobs.get("fresh"), "if"), "${{ github.event_name == 'schedule' }}");
  for (const id of ["check", "check-macos", "pack-smoke"])
    assert.equal(jobField(nightlyJobs.get(id), "if"), "${{ !cancelled() && needs.fresh.outputs.tested != 'true' }}", id);
  // The token reaches the scripts through the environment only.
  for (const text of [ci, nightly]) {
    for (const line of text.split("\n").filter((l) => /github\.token/.test(l))) assert.match(line, /^ +(GITHUB_TOKEN|TOKEN): \$\{\{ github\.token \}\}$/);
  }
});

/** The workflows in `dir` with a trigger that lets a fork's pull request or comment run with the repository's secrets. */
function forkUnsafeWorkflows(dir) {
  return readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .filter((name) => /\b(?:pull_request_target|workflow_run|issue_comment)\b/.test(readFileSync(path.join(dir, name), "utf8").replace(/(^|\s)#.*$/gm, "$1")))
    .sort();
}

test("no workflow runs on pull_request_target, workflow_run or issue_comment, so a fork's pull request or comment never gets a secret (OD-39, B-504)", () => {
  assert.deepEqual(forkUnsafeWorkflows(workflowsDir), []);
  const planted = tempDir("ai4snow-workflows-");
  writeFileSync(path.join(planted, "target.yml"), "on:\n  pull_request_target:\n    types: [opened]\n");
  writeFileSync(path.join(planted, "after-ci.yaml"), "on:\n  workflow_run:\n    workflows: [CI]\n    types: [completed]\n");
  writeFileSync(path.join(planted, "comments.yml"), "on:\n  issue_comment:\n    types: [created]\n");
  writeFileSync(path.join(planted, "safe.yml"), "# never pull_request_target, workflow_run or issue_comment here\non: [push, pull_request]\n");
  assert.deepEqual(forkUnsafeWorkflows(planted), ["after-ci.yaml", "comments.yml", "target.yml"]);
});

test("installs never run package scripts", () => {
  assert.match(read(".npmrc"), /^ignore-scripts=true$/m);
  assert.match(ci, /^\s*- run: npm ci --ignore-scripts$/m);
  for (const name of workflows) {
    for (const line of read(".github", "workflows", name)
      .split("\n")
      .filter((l) => /\bnpm (ci|install)\b/.test(l)))
      assert.match(line, /^\s*- run: npm ci --ignore-scripts$/, name);
  }
});

test("release.yml publishes only a pushed tag, in the release environment, and only its last two jobs can write (OD-82)", () => {
  const release = read(".github", "workflows", "release.yml").replace(/^ *#.*\n/gm, "");
  const jobs = workflowJobs(release);
  // Everything above the jobs, so no workflow-level env or trigger can be added.
  assert.equal(
    release.slice(0, release.indexOf("\njobs:\n")),
    [
      "name: Release\n",
      "on:\n  push:\n    tags: ['v*']\n  workflow_dispatch:\n",
      "permissions:\n  contents: read\n",
      "concurrency:\n  group: release-${{ github.ref }}\n  cancel-in-progress: false\n",
    ].join("\n"),
  );
  // Each job's own keys, in full: an added `if`, `env` or permission fails here.
  const head = (id) => jobs.get(id).slice(0, jobs.get(id).indexOf("    steps:\n"));
  assert.deepEqual([...jobs.keys()], ["build", "publish", "github-release"]);
  assert.equal(head("build"), "    runs-on: ubuntu-latest\n    timeout-minutes: 15\n    permissions:\n      contents: read\n      checks: read\n");
  assert.equal(
    head("publish"),
    "    needs: build\n    if: ${{ github.event_name == 'push' }}\n    runs-on: ubuntu-latest\n    timeout-minutes: 10\n    environment: release\n    permissions:\n      contents: read\n      id-token: write\n",
  );
  assert.equal(head("github-release"), "    needs: publish\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    permissions:\n      contents: write\n");
  assert.deepEqual(
    release.split("\n").filter((line) => /\bsecrets\b/i.test(line)),
    ["          NPM_TOKEN: ${{ secrets.NPM_TOKEN }}"],
  );
  assert.equal(release.match(/\bnpm publish\b/g).length, 1);
  const step = (id, name) => stepsOf(jobs.get(id)).find((text) => text.startsWith(`      - name: ${name}\n`));
  assert.equal(
    step("build", "The commit is on main and has a green gate"),
    [
      "      - name: The commit is on main and has a green gate",
      "        env:",
      "          GITHUB_TOKEN: ${{ github.token }}",
      "        run: |",
      '          git merge-base --is-ancestor "$GITHUB_SHA" refs/remotes/origin/main',
      '          node scripts/ci-audit.mjs --sha "$GITHUB_SHA"',
    ].join("\n"),
  );
  assert.equal(
    step("build", "The tag, the version and the changelog agree"),
    [
      "      - name: The tag, the version and the changelog agree",
      "        run: |",
      "          version=$(node -p \"require('./package.json').version\")",
      '          [ "$(node build/bin.js --version)" = "$version" ]',
      '          grep -qF "## [$version] - " CHANGELOG.md',
      '          if [ "$GITHUB_EVENT_NAME" = push ]; then [ "$GITHUB_REF_NAME" = "v$version" ]; fi',
    ].join("\n"),
  );
  // The job that holds the token and the OIDC identity, in full: its steps, their inputs and nothing after them. Only an
  // action's SHA and version are free (every action is pinned by SHA, above).
  const publish = jobs.get("publish");
  assert.equal(
    publish
      .slice(publish.indexOf("    steps:\n"))
      .replace(/@[0-9a-f]{40} # v[\d.]+$/gm, "")
      .trimEnd(),
    [
      "    steps:",
      "      - uses: actions/download-artifact",
      "        with:",
      "          name: release-dist",
      "          path: dist",
      "      - uses: actions/setup-node",
      "        with:",
      "          node-version: 24.x",
      "      - name: Publish",
      "        env:",
      "          NPM_TOKEN: ${{ secrets.NPM_TOKEN }}",
      "        run: |",
      "          cd dist",
      "          sha256sum --check SHA256SUMS",
      '          if [ -n "$NPM_TOKEN" ]; then npm config set //registry.npmjs.org/:_authToken "$NPM_TOKEN"; fi',
      '          case "$GITHUB_REF_NAME" in *-*) tag=next ;; *) tag=latest ;; esac',
      '          npm publish ./*.tgz --provenance --access public --tag "$tag"',
    ].join("\n"),
  );
  // No other job, however its key is written: workflowJobs folds one it does not recognise into the job before it.
  assert.deepEqual(release.slice(release.indexOf("\njobs:\n") + 7).match(/^ {0,3}\S.*$/gm), ["  build:", "  publish:", "  github-release:"]);
});
