#!/usr/bin/env node
// CI's plan and verdict (B-128, B-159; OD-38 C15, refined by OD-57 I4-U15). `plan` sorts the
// paths a push changes into a tier and picks the legs of .github/workflows/ci.yml; `gate` decides
// the one check that sums a run up, the check B-119 reads and GitHub can require on main.
//
// The base of the diff: for a pull request, the merge base with its base branch; on a merge train
// (train/**), always the merge base with origin/main, so its tier is of the whole train; on any other
// branch, the newest first-parent ancestor of HEAD (HEAD excluded, at most 50, above the merge
// base with origin/main) whose `gate` passed (scripts/ci-audit.mjs), else that merge base; on main,
// the newest such ancestor, else none, and then every tracked path counts. When the check runs
// cannot be read: the merge base, so more testing, never less. An empty diff is `docs`.
//
// The tiers, with the globs of scripts/ci-paths.json:
//   docs    every changed path is documentation: only the static checks (`check`) and the coverage run
//           (`coverage` in shards and `coverage-merge`), on Linux with the floor Node version
//   branch  anything else: also the unit tests on Linux 26.x and Windows 24.x. A platform path adds
//           Windows on the floor, and macOS 24.x while BRANCH_MACOS holds (OD-71 turned it off, and
//           only a new decision entry turns it back on: OD-73, E13-Q1); a packaging path adds the
//           pack smoke on Linux and Windows. A Windows or Linux leg runs as two shards (CHORE-016).
//   full    a merge train or a dispatch: every OS with every Node version running `npm run check`
//           (with the perf tests), and every pack smoke
// The branch and full tiers also run the story tests (test/story/**) on every OS with Node 24.x.
// A train whose whole diff is documentation is `docs`; every other train is `full`, one without a
// merge base or without a change included (B-159).
// On main (ci.yml plans there only when the audit found no green gate) the tier is at least branch,
// and a dispatched tier only ever raises the tier the paths need.
//
// `critical` is true when a changed path matches a glob that docs/review-records/review-paths.txt marks
// `story-critical` (B-121), at HEAD or at the base, so a push that takes a mark away still counts. A
// list that cannot be read or parsed makes it true. A `mutants` job runs only on it (B-151).
//
//   node scripts/ci-tier.mjs plan [--tier auto|branch|full]   the plan as JSON; $GITHUB_OUTPUT
//                                    gets tier, platform, packaging, critical, floor, coverage, test,
//                                    story and pack
//   node scripts/ci-tier.mjs gate    the verdict on NEEDS (toJSON(needs)): exit 0 or 1. It names the
//                                    tier, also as an annotation of its check run, where `checks: read`
//                                    reads it (B-119)
//
// GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_BASE_REF and GITHUB_REPOSITORY describe the run; CI_TIER is
// the dispatched tier. GITHUB_TOKEN (`checks: read`) is read from the environment only and never
// printed; without it the base is the merge base.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { appendSummary, findGate, oneLine, parseRepository, setOutput, UsageError } from "./ci-audit.mjs";
import { COVERAGE_SHARDS, TEST_SHARDS } from "./ci-shards.mjs";
import { CLASSES as REVIEW_CLASSES, PATHS_FILE, globToRegExp as reviewGlob } from "./review-gate.mjs";

/** The declared Node floor (package.json engines, src/node-guard.ts MIN_NODE; OD-25): its one place in ci.yml's plan. */
export const FLOOR = "22.13.0";
export const NODES = [FLOOR, "22.x", "24.x", "26.x"];
export const OSES = ["ubuntu-latest", "windows-latest", "macos-latest"];
export const TIERS = ["docs", "branch", "full"];
/** The tiers a dispatch can ask for; `auto` takes the paths' own tier. */
export const DISPATCH_TIERS = ["auto", "branch", "full"];
/** The shells of the pack smoke on each OS (scripts/pack-smoke.mjs). */
export const SHELLS = { "ubuntu-latest": "bash,pwsh", "windows-latest": "bash,pwsh,powershell,cmd", "macos-latest": "bash,zsh,pwsh" };
/** The leg of the `check` and `coverage` jobs: static checks and the coverage run once, on every tier. */
export const CHECK_LEG = { os: "ubuntu-latest", node: FLOOR };
const BRANCH_LEGS = [
  { os: "ubuntu-latest", node: "26.x" },
  { os: "windows-latest", node: "24.x" },
];
const PLATFORM_LEGS = [
  { os: "windows-latest", node: FLOOR },
  { os: "macos-latest", node: "24.x" },
];
/**
 * Whether a branch's platform path also adds the macOS leg. OD-71 (E11-Q1) takes macOS off the
 * branch gates, and the 0.9-internal cut does not bring it back (OD-73, E13-Q1): it runs in the
 * nightly (also every 4 hours while this is false), in every full-tier dispatch and on the cut SHA.
 * Only a new decision entry sets it back to true.
 */
export const BRANCH_MACOS = false;
const PACK_OSES = ["ubuntu-latest", "windows-latest"];
export const MAX_ANCESTORS = 50;
/** The refs of the merge trains (B-119). */
const TRAIN_REF = "refs/heads/train/";
/** The legs of the `story` job (OD-57, I4-U15): the only macOS leg of a branch gate. */
// macOS on Intel here: GitHub's arm64 runners were not acquired for hours on 2026-12-26 (CHORE-023), and
// a story leg that never starts keeps the gate red. The nightly still runs the story tests on arm64.
export const STORY_LEGS = ["ubuntu-latest", "windows-latest", "macos-15-intel"].map((os) => ({ os, node: "24.x" }));
/** The mark of a story-critical path in review-paths.txt (B-121). */
export const CRITICAL_MARK = "story-critical";
/** The jobs whose matrix the plan sets, and the plan output that holds it: an empty one is skipped, and the gate accepts that. */
export const PLANNED = { test: "test", story: "story", "pack-smoke": "pack" };
/** Every job the gate sums up. One that `needs` does not name was not waited for, so the gate fails (CHORE-016). */
export const GATED = ["check", "coverage", "coverage-merge", "test", "story", "pack-smoke", "review"];

/**
 * A glob of ci-paths.json as a regular expression over a slash-separated path: `**` spans folders
 * (a leading `**` and slash also match none), `*` and `?` stay inside one name.
 */
export function globToRegExp(glob) {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      source += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

/** The lists of scripts/ci-paths.json, each glob compiled. */
export function loadLists(file = new URL("./ci-paths.json", import.meta.url)) {
  const raw = JSON.parse(readFileSync(file, "utf8"));
  const lists = {};
  for (const key of ["docs", "notDocs", "platform", "packaging"]) {
    if (!Array.isArray(raw[key]) || !raw[key].every((glob) => typeof glob === "string" && glob !== ""))
      throw new Error(`ci-paths.json: "${key}" must be a list of globs`);
    lists[key] = raw[key].map(globToRegExp);
  }
  return lists;
}

const matches = (file, globs) => globs.some((glob) => glob.test(file));

/** The tier the paths need on their own (`docs` or `branch`), the paths that are not documentation, and those behind each flag. */
export function classify(paths, lists) {
  const code = paths.filter((file) => !matches(file, lists.docs) || matches(file, lists.notDocs));
  return {
    tier: code.length === 0 ? "docs" : "branch",
    code,
    platform: paths.filter((file) => matches(file, lists.platform)),
    packaging: paths.filter((file) => matches(file, lists.packaging)),
  };
}

/** `total` shards as the numbers of a matrix leg; `index` names a coverage shard's artifact. */
const shards = (total) => Array.from({ length: total }, (_, i) => ({ index: i + 1, shard: `${i + 1}/${total}` }));

/** The matrix of the `coverage` job, the same on every tier: scripts/coverage.mjs merge asks for a report of each. */
export const coverageLegs = () => shards(COVERAGE_SHARDS);

/** A leg of the unit tests: in shards on Linux and Windows, whole on macOS. */
const unitLegs = (leg) =>
  leg.os === "macos-latest" ? [{ ...leg, script: "test:unit" }] : shards(TEST_SHARDS).map(({ shard }) => ({ ...leg, script: "test:shard", shard }));

/**
 * The matrices (GitHub `include` lists) of the `test`, `story` and `pack-smoke` jobs; `check` and `coverage` run on
 * every tier. `story` says whether there are story tests.
 */
export function legs({ tier, platform = false, packaging = false, story = false, macos = BRANCH_MACOS }) {
  const pack = (oses) => oses.map((os) => ({ os, shells: SHELLS[os] }));
  const stories = story && tier !== "docs" ? STORY_LEGS : [];
  if (tier === "full") {
    const test = OSES.flatMap((os) => NODES.map((node) => ({ os, node, script: "check" })));
    return { test: test.filter((leg) => leg.os !== CHECK_LEG.os || leg.node !== CHECK_LEG.node), story: stories, pack: pack(OSES) };
  }
  if (tier === "docs") return { test: [], story: stories, pack: [] };
  const platformLegs = PLATFORM_LEGS.filter((leg) => macos || leg.os !== "macos-latest");
  return {
    test: [...BRANCH_LEGS, ...(platform ? platformLegs : [])].flatMap(unitLegs),
    story: stories,
    pack: packaging ? pack(PACK_OSES) : [],
  };
}

/**
 * The base of the diff: the newest of `ancestors` (newest first) whose gate is green, else
 * `mergeBase` (null: none, every tracked path counts). A failed lookup ends the search at the
 * merge base: more testing, never less.
 */
export async function selectBase({ ancestors, mergeBase, isGreen }) {
  const fallback = (why) => ({ base: mergeBase, reason: `${mergeBase ? "the merge base" : "no base, so every tracked path counts"}: ${why}` });
  if (!isGreen) return fallback("no gate lookup without GITHUB_TOKEN and GITHUB_REPOSITORY");
  for (const sha of ancestors) {
    let green;
    try {
      green = await isGreen(sha);
    } catch (error) {
      return fallback(`the gate lookup failed (${oneLine(error.message)})`);
    }
    if (green) return { base: sha, reason: "the newest ancestor with a green gate" };
  }
  return fallback(ancestors.length === 0 ? "no ancestor to look up" : `no green gate on the ${ancestors.length} nearest ancestor(s)`);
}

function runGit(args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

function tryGit(git, args) {
  try {
    return git(args).trim() || null;
  } catch {
    return null;
  }
}

/** The base of this checkout's diff (see the header): { base, reason }. */
export async function chooseBase({ event, ref, baseRef, git = runGit, isGreen }) {
  if (event === "pull_request") {
    const mergeBase = baseRef ? tryGit(git, ["merge-base", "HEAD", `refs/remotes/origin/${baseRef}`]) : null;
    return {
      base: mergeBase,
      reason: mergeBase ? `the merge base with ${baseRef}: a pull request` : "no base, so every tracked path counts: a pull request without a merge base",
    };
  }
  const mergeBase = ref === "refs/heads/main" ? null : tryGit(git, ["merge-base", "HEAD", "refs/remotes/origin/main"]);
  if (ref?.startsWith(TRAIN_REF)) {
    const reason = mergeBase ? "the merge base with main: a merge train" : "no base, so every tracked path counts: a merge train without a merge base";
    return { base: mergeBase, reason };
  }
  const list = tryGit(git, ["rev-list", "--first-parent", `--max-count=${MAX_ANCESTORS + 1}`, mergeBase ? `${mergeBase}..HEAD` : "HEAD"]);
  const ancestors = (list ?? "").split("\n").filter(Boolean).slice(1);
  return selectBase({ ancestors, mergeBase, isGreen });
}

/** The paths changed between `base` and HEAD, renames as a deletion and an addition; without a base, every tracked path. */
export function changedPaths(git, base) {
  const out = base ? git(["diff", "--name-only", "--no-renames", "-z", base, "HEAD"]) : git(["ls-files", "-z"]);
  return out.split("\0").filter(Boolean);
}

/** The globs that review-paths.txt marks story-critical, compiled. Throws on a line it does not know. */
export function criticalGlobs(text) {
  const globs = [];
  for (const raw of text.split(/\r?\n/)) {
    const [glob, ...words] = raw.replace(/#.*$/, "").trim().split(/\s+/);
    if (glob === "") continue;
    if (words.length === 0 || !words.every((word) => word === CRITICAL_MARK || REVIEW_CLASSES.includes(word)))
      throw new Error(`${PATHS_FILE}: a line is not "<glob> <class>", with or without ${CRITICAL_MARK}`);
    const compiled = reviewGlob(glob);
    if (words.includes(CRITICAL_MARK)) globs.push(compiled);
  }
  return globs;
}

/** Whether `paths` touch a story-critical path, by the list at HEAD and at `base`: { critical, why }. A list that cannot be read is a yes. */
export function criticalPaths({ git, base, paths }) {
  try {
    const globs = [...new Set(["HEAD", base])].filter(Boolean).flatMap((rev) => criticalGlobs(git(["show", `${rev}:${PATHS_FILE}`])));
    const hits = paths.filter((file) => matches(file, globs));
    return { critical: hits.length > 0, why: some(hits) };
  } catch {
    return { critical: true, why: `${PATHS_FILE} could not be read` };
  }
}

/** Whether HEAD's tree has a story test, so the `story` job has something to run. */
const hasStoryTests = (git) =>
  git(["ls-files", "-z", "--", "test/story"])
    .split("\0")
    .some((file) => file.endsWith(".test.js"));

const higher = (a, b) => (TIERS.indexOf(a) >= TIERS.indexOf(b) ? a : b);
const some = (paths) => `${paths.slice(0, 3).join(", ")}${paths.length > 3 ? `, … ${paths.length} in all` : ""}`;

function parseTier(value) {
  const tier = value === undefined || value === "" ? "auto" : value;
  if (!DISPATCH_TIERS.includes(tier)) throw new UsageError(`unknown tier "${oneLine(tier)}" (one of ${DISPATCH_TIERS.join(", ")})`);
  return tier;
}

/** The gate lookup of this run, or null without a token or a repository. */
function gateLookup(env, fetch) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPOSITORY) return null;
  const { owner, repo } = parseRepository(env.GITHUB_REPOSITORY);
  return async (sha) => (await findGate({ owner, repo, sha, token: env.GITHUB_TOKEN, fetch, api: env.GITHUB_API_URL || undefined })).green;
}

/** The plan of this run: the tier, its flags and matrices, the base and a one-line summary. */
export async function plan({
  env = process.env,
  git = runGit,
  fetch = globalThis.fetch,
  lists = loadLists(),
  tier: requested,
  isGreen = gateLookup(env, fetch),
} = {}) {
  const forced = parseTier(requested ?? env.CI_TIER);
  const main = env.GITHUB_REF === "refs/heads/main";
  const { base, reason } = await chooseBase({ event: env.GITHUB_EVENT_NAME, ref: env.GITHUB_REF, baseRef: env.GITHUB_BASE_REF, git, isGreen });
  const paths = changedPaths(git, base);
  const found = classify(paths, lists);
  // A train is tested in full once, at its tip. Without a base or a change there is nothing to sort, so that is full too.
  const wholeTrain = env.GITHUB_REF?.startsWith(TRAIN_REF) === true && (found.tier !== "docs" || !base || paths.length === 0);
  const minimum = forced === "full" || wholeTrain ? "full" : forced === "branch" || main ? "branch" : "docs";
  const tier = higher(found.tier, minimum);
  const platform = found.platform.length > 0;
  const packaging = found.packaging.length > 0;
  const { critical, why: criticalWhy } = criticalPaths({ git, base, paths });
  let why;
  if (wholeTrain) why = found.tier === "docs" ? "a merge train whose changes cannot be sorted" : `a merge train, not documentation: ${some(found.code)}`;
  else if (tier !== found.tier) why = tier === forced ? `dispatched with tier ${forced}` : "main gets at least the branch tier";
  else if (tier === "docs") why = paths.length === 0 ? "nothing changed" : "every changed path is documentation";
  else why = `not documentation: ${some(found.code)}`;
  const flag = (on, files) => (on ? `yes (${some(files)})` : "no");
  const runs =
    tier === "full"
      ? "every OS with every Node version, every pack smoke"
      : tier === "docs"
        ? "the static checks and the coverage run only"
        : `platform legs: ${flag(platform, found.platform)}; pack smoke: ${flag(packaging, found.packaging)}`;
  const summary = `CI tier ${tier} (${why}); base ${base ? base.slice(0, 12) : "none"}, ${reason}; ${paths.length} changed path(s); ${runs}; story-critical paths: ${critical ? `yes (${criticalWhy})` : "no"}.`;
  return {
    tier,
    platform,
    packaging,
    critical,
    floor: FLOOR,
    coverage: coverageLegs(),
    ...legs({ tier, platform, packaging, story: hasStoryTests(git) }),
    base,
    reason,
    paths: paths.length,
    summary,
  };
}

/**
 * The gate's verdict on `toJSON(needs)`: it passes only if `plan` passed and every other job
 * passed, or was skipped because the plan left it out (its matrix empty). A job skipped for any
 * other reason (its dependency failed, the plan wanted it) fails the gate, and so does a job of
 * GATED that `needs` does not name, and a plan without a known tier. The rows name the tier.
 */
export function gateVerdict(needs) {
  const plan = needs?.plan;
  const tier = TIERS.includes(plan?.outputs?.tier) ? plan.outputs.tier : null;
  let pass = plan?.result === "success" && tier !== null;
  const rows = [`tier: ${tier ?? "unknown"}`, `plan: ${plan?.result ?? "missing"}`];
  for (const job of new Set([...GATED, ...Object.keys(needs ?? {})])) {
    if (job === "plan") continue;
    const result = needs?.[job]?.result ?? "missing";
    const leftOut = plan?.result === "success" && Object.hasOwn(PLANNED, job) && plan.outputs?.[PLANNED[job]] === "[]";
    if (result === "success") rows.push(`${job}: success`);
    else if (result === "skipped" && leftOut) rows.push(`${job}: skipped, left out by the plan`);
    else {
      pass = false;
      rows.push(`${job}: ${result}${result === "skipped" ? ", but the plan wanted it" : ""}`);
    }
  }
  return { pass, tier, rows };
}

const USAGE = "usage: node scripts/ci-tier.mjs plan [--tier auto|branch|full] | gate (with NEEDS set to toJSON(needs))";

export async function main(
  argv,
  { env = process.env, git = runGit, fetch = globalThis.fetch, out = process.stdout, err = process.stderr, lists, isGreen } = {},
) {
  const print = (stream, line) => stream.write(`${line}\n`);
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { tier: { type: "string" } } });
    const [command, ...rest] = positionals;
    if (rest.length > 0) throw new UsageError(USAGE);
    if (command === "plan") {
      const result = await plan({ env, git, fetch, tier: values.tier, ...(lists ? { lists } : {}), ...(isGreen !== undefined ? { isGreen } : {}) });
      print(out, JSON.stringify(result, null, 2));
      for (const [key, value] of Object.entries({
        tier: result.tier,
        platform: result.platform,
        packaging: result.packaging,
        critical: result.critical,
        floor: result.floor,
      }))
        setOutput(env, key, String(value));
      setOutput(env, "coverage", JSON.stringify(result.coverage));
      setOutput(env, "test", JSON.stringify(result.test));
      setOutput(env, "story", JSON.stringify(result.story));
      setOutput(env, "pack", JSON.stringify(result.pack));
      appendSummary(env, result.summary);
      return 0;
    }
    if (command === "gate" && values.tier === undefined) {
      let needs;
      try {
        needs = JSON.parse(env.NEEDS ?? "");
      } catch {
        throw new UsageError(`NEEDS does not hold toJSON(needs); ${USAGE}`);
      }
      const { pass, tier, rows } = gateVerdict(needs);
      for (const row of rows) print(out, row);
      appendSummary(env, `Gate ${pass ? "passed" : "FAILED"}: ${rows.join("; ")}.`);
      print(out, `::notice title=CI tier::${tier ?? "unknown"}`);
      if (pass) return 0;
      print(err, `::error::gate failed: ${rows.join("; ")}`);
      return 1;
    }
    throw new UsageError(USAGE);
  } catch (error) {
    if (error instanceof UsageError || String(error?.code).startsWith("ERR_PARSE_ARGS")) {
      print(err, `ci-tier: ${error.message}`);
      return 2;
    }
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
