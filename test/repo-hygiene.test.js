import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MIN_NODE } from "../build/node-guard.js";
import { BRANCH_MACOS, FLOOR, NODES, OSES, legs } from "../scripts/ci-tier.mjs";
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
  assert.equal(pkg.private, true);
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
  assert.match(ci, /^\s+branches: \[main, 'wp\/\*\*'\]$/m);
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
  // The 45 follows the leg's script, so the plan must keep giving every full-tier macOS leg `check` and a branch's `test:unit`.
  const macosScripts = (plan) => [...new Set(plan.test.filter((leg) => leg.os === "macos-latest").map((leg) => leg.script))];
  assert.deepEqual(macosScripts(legs({ tier: "full" })), ["check"]);
  assert.deepEqual(macosScripts(legs({ tier: "branch", platform: true, macos: true })), ["test:unit"]);
});

test("a claim push (a new wp/** branch without commits) runs no CI job, every other push does (B-118)", () => {
  const claim = "!(github.event_name == 'push' && github.event.created && toJSON(github.event.commits) == '[]')";
  const mainPush = "github.event_name == 'push' && github.ref == 'refs/heads/main'";
  assert.equal(jobField(ciJobs.get("audit"), "if"), `\${{ ${mainPush} }}`, "the audit runs on a push to main only, never on a claim");
  assert.equal(jobField(ciJobs.get("plan"), "if"), `\${{ !cancelled() && ${claim} && !(${mainPush} && needs.audit.outputs.green == 'true') }}`);
  // Every other job runs only after the plan ran: it needs the plan (or check, which needs it) and checks the result itself.
  const guards = {
    check: "${{ !cancelled() && needs.plan.result == 'success' }}",
    test: "${{ !cancelled() && needs.plan.result == 'success' && needs.plan.outputs.test != '[]' }}",
    "pack-smoke": "${{ !cancelled() && needs.check.result == 'success' && needs.plan.outputs.pack != '[]' }}",
    review: "${{ !cancelled() && needs.plan.result == 'success' }}",
    gate: `\${{ !cancelled() && needs.plan.result != 'skipped' && !(${mainPush}) }}`,
  };
  assert.deepEqual([...ciJobs.keys()].sort(), ["audit", "plan", ...Object.keys(guards)].sort());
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
  assert.doesNotMatch(check, /^ {4}strategy:/m, "static checks and coverage run once");
  assert.match(check, /^ {6}- run: npm run typecheck\n {6}- run: npm run lint\n {6}- run: npm run format:check\n {6}- run: npm run test:coverage\n/m);
  assert.match(check, /^ {6}- name: Perf tests \(full tier\)\n {8}if: needs\.plan\.outputs\.tier == 'full'\n {8}run: npm run test:perf$/m);
  assert.match(check, /^ {10}fetch-depth: 0$/m);
  for (const [id, output] of [
    ["test", "test"],
    ["pack-smoke", "pack"],
  ]) {
    assert.match(ciJobs.get(id), new RegExp(`^ {8}include: \\$\\{\\{ fromJSON\\(needs\\.plan\\.outputs\\.${output}\\) \\}\\}$`, "m"), id);
    assert.equal(jobField(ciJobs.get(id), "runs-on"), "${{ matrix.os }}", id);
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
  assert.doesNotMatch(ciJobs.get("gate"), /^ {4}name:/m, "its check run is named gate");
  assert.match(ciJobs.get("gate"), /^ {10}NEEDS: \$\{\{ toJSON\(needs\) \}\}\n {8}run: node scripts\/ci-tier\.mjs gate$/m);
  assert.deepEqual(jobNeeds(ciJobs.get("plan")), ["audit"]);
  assert.match(ciJobs.get("audit"), /^ {6}green: \$\{\{ steps\.audit\.outputs\.green \}\}$/m);
  assert.match(ciJobs.get("audit"), /^ {10}SHA: \$\{\{ github\.event\.after \}\}\n {8}run: node scripts\/ci-audit\.mjs --sha "\$SHA"$/m);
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
