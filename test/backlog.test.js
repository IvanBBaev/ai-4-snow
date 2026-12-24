import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tempDir } from "./support/tmp.mjs";
import {
  TABLE_END,
  TABLE_START,
  affectsResolver,
  checkAffects,
  checkDoneCommits,
  checkJobs,
  checkRepository,
  checklistLines,
  claimedId,
  cut,
  jobsOf,
  loadAffects,
  loadItems,
  markDone,
  parseItem,
  parseLegacyTable,
  pushClaim,
  readyItems,
  remoteClaims,
  release,
  renderTable,
  repositoryUrl,
  ruleIds,
  serializeItem,
  slug,
  validate,
  writeItem,
  writeTable,
} from "../scripts/backlog.mjs";
import { affectsNames, parseLog, readLog } from "../scripts/decisions.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "scripts", "backlog.mjs");

function item(id, fields = {}) {
  return {
    id,
    title: `Item ${id}`,
    status: "todo",
    wave: id.startsWith("OD-") ? "OD" : "W1",
    lane: "CORE",
    milestone: "0.9-internal",
    priority: "2",
    depends: [],
    protection: [],
    decisions: [],
    touches: [],
    review: "standard",
    stability: "stable",
    spec: `BACKLOG.md#${id.toLowerCase()}--item`,
    ...fields,
  };
}
const backlog = (...list) => new Map(list.map((entry) => [entry.id, entry]));
const ids = (list) => list.map((entry) => entry.id);

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A bare remote with one commit on main that holds the given items, and a clone of it. */
function fixtureRepo(items) {
  const base = tempDir("ai4snow-backlog-");
  const remote = path.join(base, "remote.git");
  git(base, "init", "--quiet", "--bare", "-b", "main", remote);
  const seed = cloneOf(remote, path.join(base, "seed"));
  git(seed, "checkout", "--quiet", "-B", "main");
  mkdirSync(path.join(seed, "docs", "backlog"), { recursive: true });
  for (const entry of items.values()) writeItem(seed, entry);
  writeFileSync(path.join(seed, "docs", "backlog", "lanes.json"), JSON.stringify({ default: 1, total: 6, milestones: {}, lanes: {} }));
  writeFileSync(path.join(seed, "docs", "ROADMAP.md"), `# Roadmap\n\n${TABLE_START}\n${TABLE_END}\n`);
  writeTable(seed, items);
  // As in the repository: a checkout keeps LF where git's autocrlf is on, so the table still compares equal.
  writeFileSync(path.join(seed, ".gitattributes"), "* text=auto eol=lf\n");
  git(seed, "add", "-A");
  git(seed, "commit", "--quiet", "-m", "seed");
  git(seed, "push", "--quiet", "origin", "main");
  return { base, remote };
}

function cloneOf(remote, dir) {
  execFileSync("git", ["clone", "--quiet", remote, dir], { stdio: "ignore" });
  git(dir, "config", "user.name", "Backlog Test");
  git(dir, "config", "user.email", "backlog@example.com");
  git(dir, "config", "commit.gpgsign", "false");
  return dir;
}

function runScript(cwd, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => resolve({ code, output }));
  });
}

test("the repository's backlog is valid and the ROADMAP table is generated from it (B-118); every Affects name leads somewhere on 2026-12-20 too (B-143)", () => {
  const notes = [];
  assert.deepEqual(checkRepository(root, { notes }), []);
  // A test leg's shallow checkout skips the done SHAs (CHORE-004); a full clone checks them.
  if (git(root, "rev-parse", "--is-shallow-repository") === "false") assert.deepEqual(notes, []);
  const items = loadItems(root);
  assert.ok(items.size > 200);
  const roadmap = readFileSync(path.join(root, "docs", "ROADMAP.md"), "utf8");
  assert.ok(roadmap.includes(`${TABLE_START}\n${renderTable(items)}\n${TABLE_END}`));
  // A 2026-12-20 clock, seven days after the decisions of 2026-12-13: no name relies on the grace.
  assert.deepEqual(checkAffects({ entries: readLog(root), items, affects: loadAffects(root), rules: ruleIds(root), today: "2026-12-20" }), []);
  // OD-53's "POLICY-KEYS v0" leads to B-966, whose title ends in (POLICY-KEYS) and names v0.
  assert.deepEqual(affectsResolver({ items }).resolve("POLICY-KEYS v0", "OD-53"), { via: "title", ids: ["B-966"] });
});

test("a status file round-trips, and a status change without table --write is caught", () => {
  const entry = item("B-101", { depends: ["B-100"], touches: ["src/cli.ts", "docs/"] });
  assert.deepEqual(parseItem(serializeItem(entry)), entry);
  assert.throws(() => parseItem("---\nid: B-101\n---\n"), /missing title/);
  assert.throws(() => parseItem(serializeItem(entry).replace("lane:", "colour: red\nlane:")), /unknown field "colour"/);
  // An outcome after the specification line (OD-57) survives a parse and a rewrite.
  const withOutcome = `${serializeItem(entry)}\n## Outcome\n\n- **Status:** in effect.\n`;
  assert.equal(parseItem(withOutcome).notes, "## Outcome\n\n- **Status:** in effect.");
  assert.equal(serializeItem({ ...parseItem(withOutcome), status: "done abc1234" }), withOutcome.replace("status: todo", "status: done abc1234"));

  // B-100 is not done: the fixture holds no commit abc1234, which check refuses (CHORE-004).
  const { base } = fixtureRepo(backlog(item("B-100"), entry));
  const clone = path.join(base, "seed");
  writeFileSync(path.join(clone, "docs", "BACKLOG.md"), "# Backlog\n\n### B-100 — Item\n\n### B-101 — Item\n");
  assert.deepEqual(checkRepository(clone), []);
  writeItem(clone, { ...entry, status: "blocked-owner" });
  assert.match(checkRepository(clone).join("\n"), /the table is stale/);
  assert.equal(writeTable(clone), true);
  assert.deepEqual(checkRepository(clone), []);
});

test("validation names unknown dependencies, cycles, bad fields, loose protection and dead spec links", () => {
  const errors = validate(
    backlog(
      item("B-001", { depends: ["B-002"] }),
      item("B-002", { depends: ["B-001"] }),
      item("B-003", { depends: ["B-404", "milestone:2.0"], lane: "SPACE", milestone: "0.8", priority: "7", review: "lax", stability: "wobbly" }),
      item("B-004", { protection: ["B-001"] }),
      item("B-005", { status: "decided 2026-12-12" }),
      item("OD-01", { status: "done abc1234" }),
      item("B-006", { status: "half done" }),
      item("B-007", { milestone: "0.9" }),
    ),
    { anchors: new Set(["BACKLOG.md#b-001--item"]) },
  ).join("\n");
  for (const expected of [
    /dependency cycle: B-001 → B-002 → B-001/,
    /B-003: depends on unknown B-404/,
    /B-003: depends on unknown milestone:2.0/,
    /B-003: lane "SPACE"/,
    /B-003: milestone "0.8"/,
    /B-003: priority "7"/,
    /B-003: review "lax"/,
    /B-003: stability "wobbly"/,
    /B-004: protection B-001 is not in depends/,
    /B-005: only a decision is decided/,
    /OD-01: a decision is decided <date> or blocked-owner/,
    /B-006: status "half done"/,
    /B-007: milestone "0.9" is not one of 0.9-internal, story-v1, 0.9-preview, 1.0, 1.1, 1.x/,
    /B-002: spec BACKLOG.md#b-002--item names no heading/,
  ]) {
    assert.match(errors, expected);
  }
});

test("story-v1 comes between the two stages of 0.9, and 1.1 (Gate B) between 1.0 and 1.x (OD-51, OD-59)", () => {
  const items = backlog(
    item("B-101", { lane: "CORE", milestone: "1.x" }),
    item("B-102", { lane: "DATA", milestone: "1.1" }),
    item("B-103", { lane: "AGENT", milestone: "1.0" }),
    item("B-104", { lane: "DOCS", milestone: "0.9-preview" }),
    item("B-105", { lane: "STORY", milestone: "story-v1" }),
    item("B-106", { lane: "PLAN", milestone: "0.9-internal" }),
  );
  assert.deepEqual(ids(readyItems(items)), ["B-106", "B-105", "B-104", "B-103", "B-102", "B-101"]);
  assert.deepEqual(
    validate(items).filter((error) => /milestone/.test(error)),
    [],
  );
});

test("the optional jobs: field: absent or J1, J10 parses and is written after decisions only when not empty; J12, j1, a repeat and a decision's jobs fail (B-158)", () => {
  const plain = item("B-101");
  const text = serializeItem(plain);
  assert.doesNotMatch(text, /^jobs:/m);
  assert.equal("jobs" in parseItem(text), false);
  const withJobs = item("B-102", { decisions: ["OD-01"], jobs: ["J1", "J10"] });
  const written = serializeItem(withJobs);
  assert.match(written, /^decisions: OD-01\njobs: J1, J10\ntouches:/m);
  assert.deepEqual(parseItem(written), withJobs);
  // An empty jobs: line parses to none and is not written back.
  const empty = parseItem(text.replace("touches:", "jobs: —\ntouches:"));
  assert.deepEqual(empty.jobs, []);
  assert.equal(serializeItem(empty), text);
  assert.throws(() => parseItem(written.replace("touches:", "jobs: J2\ntouches:")), /field "jobs" repeated/);

  const errors = validate(
    backlog(
      item("OD-01", { status: "decided 2026-12-12" }),
      withJobs,
      item("B-103", { jobs: ["J12", "j1", "J0", "J3", "J3"] }),
      item("OD-02", { status: "decided 2026-12-12", jobs: [] }),
    ),
  );
  assert.deepEqual(
    errors.filter((error) => /job/.test(error)),
    [
      "B-103: unknown job J12: jobs are J1…J11",
      "B-103: unknown job j1: jobs are J1…J11",
      "B-103: unknown job J0: jobs are J1…J11",
      "B-103: job J3 repeated",
      "OD-02: a decision names no jobs: drop its jobs: field",
    ],
  );
  assert.deepEqual(validate(backlog(item("OD-01", { status: "decided 2026-12-12" }), withJobs)), []);
});

test("jobs --json lists, per job J1…J11, the items that name it with status, milestone and priority; eval/jobs.json's item lists must match the jobs: fields (B-158)", async () => {
  const items = backlog(
    // Not done: the fixture holds no commit for a done SHA (CHORE-004).
    item("B-100", { status: "blocked-owner", jobs: ["J3"] }),
    item("B-101", { milestone: "0.9-preview", priority: "1", jobs: ["J1", "J10"] }),
    item("B-102", { jobs: ["J3"], wave: "W0" }),
    item("B-103"),
  );
  const { base } = fixtureRepo(items);
  const clone = path.join(base, "seed");
  writeFileSync(path.join(clone, "docs", "BACKLOG.md"), `# Backlog\n\n${[...items.keys()].map((id) => `### ${id} — Item\n`).join("\n")}`);
  const listed = await runScript(clone, ["jobs", "--json"]);
  assert.equal(listed.code, 0, listed.output);
  const { jobs } = JSON.parse(listed.output);
  assert.deepEqual(
    jobs.map((job) => job.id),
    ["J1", "J2", "J3", "J4", "J5", "J6", "J7", "J8", "J9", "J10", "J11"],
  );
  const of = (id) => jobs.find((job) => job.id === id).items;
  assert.deepEqual(of("J1"), [{ id: "B-101", status: "todo", milestone: "0.9-preview", priority: "1" }]);
  assert.deepEqual(of("J3"), [
    { id: "B-102", status: "todo", milestone: "0.9-internal", priority: "2" },
    { id: "B-100", status: "blocked-owner", milestone: "0.9-internal", priority: "2" },
  ]);
  assert.deepEqual(of("J10"), of("J1"));
  assert.deepEqual(of("J2"), []);
  assert.deepEqual(jobs, jobsOf(items));
  const text = await runScript(clone, ["jobs"]);
  assert.equal(text.code, 0, text.output);
  assert.match(text.output, /^J3 {2}B-102 \(todo, 0\.9-internal, P2\), B-100 \(blocked-owner, 0\.9-internal, P2\)$/m);
  assert.match(text.output, /^J2 {2}no item names it$/m);

  // No eval/jobs.json: nothing to compare. A file that agrees passes; a job without items is not compared.
  assert.deepEqual(checkRepository(clone), []);
  mkdirSync(path.join(clone, "eval"), { recursive: true });
  const writeJobs = (data) => writeFileSync(path.join(clone, "eval", "jobs.json"), typeof data === "string" ? data : JSON.stringify(data));
  writeJobs({ jobs: [{ id: "J1", items: ["B-101"] }, { id: "J3", items: ["B-100", "B-102"] }, { id: "J10" }] });
  assert.deepEqual(checkRepository(clone), []);
  // A list that disagrees with a jobs: field fails, both ways, naming the job and the item.
  writeJobs({
    jobs: [
      { id: "J1", items: ["B-101", "B-103"] },
      { id: "J3", items: ["B-100"] },
      { id: "J10", items: ["B-101", "B-404"] },
    ],
  });
  assert.deepEqual(checkRepository(clone), [
    "eval/jobs.json: J1 lists B-103, whose jobs: field does not name J1",
    "eval/jobs.json: J3 does not list B-102, whose jobs: field names J3",
    "eval/jobs.json: J10 lists B-404, which has no status file",
  ]);
  const check = await runScript(clone, ["check"]);
  assert.equal(check.code, 1, check.output);
  assert.match(check.output, /J3 does not list B-102/);
  // A file of another shape, an unknown or repeated job and a bad items list fail; unreadable JSON stops check.
  assert.deepEqual(checkJobs({ items, jobs: [] }), ['eval/jobs.json: "jobs" is a list of objects, each with an "id"']);
  assert.deepEqual(
    checkJobs({ items, jobs: { jobs: [{ id: "J12", items: [] }, { id: "J1", items: ["B-101"] }, { id: "J1" }, { id: "J2", items: "B-101" }] } }),
    ['eval/jobs.json: job "J12" is not one of J1…J11', "eval/jobs.json: job J1 repeated", `eval/jobs.json: J2's "items" is not a list of IDs`],
  );
  writeJobs("{ not json");
  assert.throws(() => checkRepository(clone), /eval\/jobs\.json: /);
});

test("the seeded jobs (B-158): J10 on B-304 (OD-60), J3 on B-615, B-616 and B-618 (OD-48)", () => {
  const jobs = jobsOf(loadItems(root));
  const named = (id) => jobs.find((job) => job.id === id).items.map((entry) => entry.id);
  assert.ok(named("J10").includes("B-304"));
  for (const id of ["B-615", "B-616", "B-618"]) assert.ok(named("J3").includes(id), id);
});

test("ready honours dependencies, claims, WIP limits, the global rule and the order; a parked item holds no milestone open", () => {
  const items = backlog(
    item("OD-01", { status: "decided 2026-12-12" }),
    item("B-001", { status: "done abc1234", milestone: "0.9-internal" }),
    item("B-010", { lane: "DATA", milestone: "1.0", depends: ["B-001", "OD-01"] }),
    item("B-011", { lane: "CORE", priority: "1" }),
    item("B-012", { lane: "CORE", stability: "volatile" }),
    item("B-013", { lane: "AGENT", depends: ["B-011"] }),
    item("B-014", { lane: "PLAN", review: "global" }),
    item("B-015", { lane: "KNOWLEDGE", milestone: "1.x" }),
    item("B-016", { lane: "DOCS", milestone: "1.0", status: "blocked-owner" }),
    item("B-017", { lane: "WRAPPER", depends: ["B-011"], protection: ["B-011"] }),
    item("B-018", { lane: "INFRA", depends: ["milestone:0.9-internal"] }),
    item("B-019", { lane: "PDI", milestone: "0.9-preview" }),
  );
  assert.deepEqual(ids(readyItems(items)), ["B-011", "B-014", "B-012", "B-019", "B-010", "B-015"]);
  assert.deepEqual(ids(readyItems(items, { lane: "CORE" })), ["B-011", "B-012"]);

  // A claim takes the item and fills its lane (WIP 1), and a global item waits for an empty fleet.
  assert.deepEqual(ids(readyItems(items, { claims: new Set(["B-011"]) })), ["B-019", "B-010", "B-015"]);
  assert.deepEqual(ids(readyItems(items, { claims: new Set(["B-014"]) })), []);
  assert.deepEqual(ids(readyItems(items, { claims: new Set(["B-011"]), lanes: { lanes: { CORE: 2 }, total: 2 } })), ["B-012", "B-019", "B-010", "B-015"]);
  assert.deepEqual(ids(readyItems(items, { claims: new Set(["B-015"]), lanes: { milestones: { "1.x": 1 } } })), ["B-011", "B-012", "B-019", "B-010"]);

  // The protected widening item (B-017) and the milestone-gated item (B-018) open up when their
  // counterparts are done; the table flags the waiting protection.
  assert.match(renderTable(items), /\| B-017 \|.*\| todo · waits for protection B-011 \|/);
  items.set("B-011", { ...items.get("B-011"), status: "done def5678" });
  assert.ok(ids(readyItems(items)).includes("B-017"));
  assert.doesNotMatch(renderTable(items), /waits for protection/);
  for (const id of ["B-012", "B-013", "B-014", "B-017"]) items.set(id, { ...items.get(id), status: "done 1234567" });
  assert.ok(ids(readyItems(items)).includes("B-018"));
  // A parked item of the milestone no longer holds it open; an open one, blocked-owner too, does (OD-75 E15-Q11).
  items.set("B-012", { ...items.get("B-012"), status: "parked (merged into B-011)" });
  assert.ok(ids(readyItems(items)).includes("B-018"));
  items.set("B-013", { ...items.get("B-013"), status: "blocked-owner" });
  assert.ok(!ids(readyItems(items)).includes("B-018"));
});

test("a claim counts only when the push created the branch: a second claim of the same commit loses", () => {
  const { base, remote } = fixtureRepo(backlog(item("B-001")));
  const [first, second] = ["a", "b"].map((name) => cloneOf(remote, path.join(base, name)));
  const sha = git(first, "rev-parse", "origin/main");
  assert.equal(pushClaim(first, "B-001", sha), true);
  // The same commit again is "up to date" for git (exit 0), which must not count as a win.
  assert.equal(pushClaim(second, "B-001", sha), false);
  // Another commit is rejected by the empty lease.
  const other = git(second, "commit-tree", `${sha}^{tree}`, "-p", sha, "-m", "other");
  assert.equal(pushClaim(second, "B-001", other), false);
  assert.equal(git(first, "ls-remote", "origin", "refs/heads/wp/b-001").split(/\s/)[0], sha);
});

test("claim: of two sessions racing for one item exactly one wins, and release drops an unused claim", async () => {
  const { base, remote } = fixtureRepo(backlog(item("B-001")));
  const [first, second] = ["one", "two"].map((name) => cloneOf(remote, path.join(base, name)));
  const dir = path.join(base, "worktrees");
  const results = await Promise.all([first, second].map((clone) => runScript(clone, ["claim", "B-001", "--dir", path.join(dir, path.basename(clone))])));
  assert.deepEqual(results.map((result) => result.code).sort(), [0, 1], results.map((result) => result.output).join("\n"));
  assert.match(results.find((result) => result.code === 1).output, /claimed it first|not claimable/);
  assert.deepEqual([...remoteClaims(first).keys()], ["B-001"]);
  assert.equal((await runScript(first, ["claim", "B-001", "--dir", dir])).code, 1);

  release(first, "B-001");
  assert.equal(remoteClaims(first).size, 0);
  assert.equal(claimedId("wp/b-001"), "B-001");
  assert.equal(claimedId("wp/fix-012"), "FIX-012");
  assert.equal(claimedId("wp/plan-od"), undefined);
});

test("done marks the item on its branch and amends that commit after a rebase; it refuses a dirty tree or a branch without the item's commit", () => {
  const items = backlog(item("B-001"), item("B-002"));
  const { base, remote } = fixtureRepo(items);
  const clone = cloneOf(remote, path.join(base, "work"));
  git(clone, "switch", "--quiet", "-c", "wp/b-001");
  assert.throws(() => markDone(clone, "B-001"), /no "B-001: …" commit/);

  writeFileSync(path.join(clone, "feature.txt"), "one\n");
  // The item writes its outcome into its own status file, in the same commit (OD-57).
  const statusFile = path.join(clone, "docs", "backlog", "B-001.md");
  writeFileSync(statusFile, `${readFileSync(statusFile, "utf8")}\n## Outcome\n\n- **Decision:** the feature.\n`);
  git(clone, "add", "feature.txt", statusFile);
  git(clone, "commit", "--quiet", "-m", "B-001: the feature");
  writeFileSync(path.join(clone, "scratch.txt"), "dirty\n");
  assert.throws(() => markDone(clone, "B-001"), /not clean/);
  git(clone, "clean", "--quiet", "-f");

  const first = markDone(clone, "B-001");
  assert.equal(first.amended, false);
  assert.equal(git(clone, "log", "-1", "--format=%s"), "B-001: mark done");
  assert.equal(loadItems(clone).get("B-001").status, `done ${first.sha}`);
  assert.deepEqual(
    checkRepository(clone).filter((error) => !/names no heading/.test(error)),
    [],
  );

  // Another item lands on main; after the rebase the implementation commit has a new sha.
  const other = cloneOf(remote, path.join(base, "other"));
  writeFileSync(path.join(other, "other.txt"), "two\n");
  git(other, "add", "other.txt");
  git(other, "commit", "--quiet", "-m", "B-002: something else");
  git(other, "push", "--quiet", "origin", "main");
  git(clone, "fetch", "--quiet", "origin");
  git(clone, "rebase", "--quiet", "origin/main");
  const second = markDone(clone, "B-001");
  assert.equal(second.amended, true);
  assert.notEqual(second.sha, first.sha);
  assert.equal(git(clone, "log", "--format=%s", "origin/main..HEAD"), "B-001: mark done\nB-001: the feature");
  assert.equal(loadItems(clone).get("B-001").status, `done ${second.sha}`);
  assert.match(readFileSync(statusFile, "utf8"), /\n\n## Outcome\n\n- \*\*Decision:\*\* the feature\.\n$/);
});

test("check refuses a done SHA that HEAD's history lacks and names HEAD's work commit of the item; a shallow clone skips with a note (CHORE-004)", async () => {
  const items = backlog(item("B-001"), item("B-002"), item("B-003"));
  const { base, remote } = fixtureRepo(items);
  const clone = cloneOf(remote, path.join(base, "work"));
  const short = (dir, rev) => git(dir, "log", "-1", "--format=%h", rev);
  writeFileSync(path.join(clone, "docs", "BACKLOG.md"), `# Backlog\n\n${[...items.keys()].map((id) => `### ${id} — Item\n`).join("\n")}`);
  git(clone, "add", "-A");
  git(clone, "commit", "--quiet", "-m", "B-001: an earlier part");
  git(clone, "push", "--quiet", "origin", "main");
  const earlier = short(clone, "HEAD");

  // A current SHA passes: done names the branch's work commit, not its review record.
  git(clone, "switch", "--quiet", "-c", "wp/b-001");
  writeFileSync(path.join(clone, "feature.txt"), "one\n");
  git(clone, "add", "feature.txt");
  git(clone, "commit", "--quiet", "-m", "B-001: the feature");
  git(clone, "commit", "--quiet", "--allow-empty", "-m", "B-001: review record");
  const first = markDone(clone, "B-001");
  assert.deepEqual(checkRepository(clone), []);

  // Main moves and the branch is rebased without a new done: its SHA names a commit that never lands.
  const other = cloneOf(remote, path.join(base, "other"));
  git(other, "commit", "--quiet", "--allow-empty", "-m", "B-002: something else");
  git(other, "push", "--quiet", "origin", "main");
  git(clone, "fetch", "--quiet", "origin");
  git(clone, "rebase", "--quiet", "origin/main");
  const rebased = short(clone, "HEAD~2");
  assert.notEqual(rebased, first.sha);
  const stale = `B-001: done ${first.sha} is no commit of HEAD's history (a rebase after \`done\`?); HEAD's work commit of B-001 is`;
  // This clone still holds the old commit, so only HEAD's commit of its subject is named.
  assert.deepEqual(checkRepository(clone), [`${stale} ${rebased} ("B-001: the feature")`]);
  const failed = await runScript(clone, ["check"]);
  assert.equal(failed.code, 1, failed.output);
  assert.ok(failed.output.includes(`${stale} ${rebased} ("B-001: the feature")`), failed.output);
  assert.doesNotMatch(failed.output, /backlog ok/);

  // A fresh clone, as CI's, never holds the old commit: every B-001 work commit on HEAD is named, newest first.
  git(clone, "push", "--quiet", "origin", "HEAD:refs/heads/wp/b-001");
  const fresh = path.join(base, "fresh");
  execFileSync("git", ["clone", "--quiet", "--branch", "wp/b-001", remote, fresh], { stdio: "ignore" });
  assert.deepEqual(checkRepository(fresh), [`${stale} ${short(fresh, "HEAD~2")} ("B-001: the feature"), ${earlier} ("B-001: an earlier part")`]);

  // A missing commit, and an item with no work commit on HEAD; a re-run of done after the rebase passes.
  assert.equal(markDone(clone, "B-001").amended, true);
  assert.deepEqual(checkRepository(clone), []);
  writeItem(clone, { ...items.get("B-003"), status: "done 0000000" });
  writeTable(clone);
  assert.deepEqual(checkRepository(clone), [
    `B-003: done 0000000 is no commit of HEAD's history (a rebase after \`done\`?); HEAD has no "B-003: …" work commit`,
  ]);

  // A shallow clone holds only part of the history: the done SHAs are skipped with a note, the rest is checked.
  const shallow = path.join(base, "shallow");
  execFileSync("git", ["clone", "--quiet", "--depth", "1", "--branch", "wp/b-001", pathToFileURL(remote).href, shallow], { stdio: "ignore" });
  assert.equal(git(shallow, "rev-parse", "--is-shallow-repository"), "true");
  const notes = [];
  assert.deepEqual(checkRepository(shallow, { notes }), []);
  assert.deepEqual(notes, ["done SHAs not checked: a shallow clone holds only part of HEAD's history (CI's coverage shards fetch every commit)"]);
  const skipped = await runScript(shallow, ["check"]);
  assert.equal(skipped.code, 0, skipped.output);
  assert.match(skipped.output, /^done SHAs not checked: a shallow clone/m);
  assert.match(skipped.output, /^backlog ok: 3 status files, table current, every Affects name/m);
  writeItem(shallow, { ...items.get("B-002"), status: "blocked-owner" });
  assert.match(checkRepository(shallow).join("\n"), /the table is stale/);

  // Outside a repository, or before its first commit, there is no history to read: that is an error, not a skip.
  const empty = tempDir("ai4snow-backlog-");
  assert.deepEqual(checkDoneCommits(empty, items), { errors: ["done SHAs: not a git repository, so HEAD's history cannot be read"] });
  git(empty, "init", "--quiet", "-b", "main");
  assert.deepEqual(checkDoneCommits(empty, items), { errors: ["done SHAs: HEAD's history cannot be read (no commit yet?)"] });
});

test("the one-time migration reads the hand-kept table, escaped pipes included", () => {
  const rows = parseLegacyTable(
    [
      "| ID | Item | Wave | Depends on | Status | Spec |",
      "|---|---|---|---|---|---|",
      "| OD-01 | Positioning | OD | — | done 2026-12-12 | [decision](DECISIONS.md#od-01--x) |",
      "| B-258 | `run --builtin count\\|get`: fixed scripts | W2 | OD-01, B-123 | todo | [spec](BACKLOG.md#b-258--x) |",
    ].join("\n"),
  );
  assert.deepEqual(
    rows.map((row) => [row.id, row.title, row.depends, row.status]),
    [
      ["OD-01", "Positioning", "—", "done 2026-12-12"],
      ["B-258", "`run --builtin count|get`: fixed scripts", "OD-01, B-123", "todo"],
    ],
  );
});

test("cut: every other item of the milestone is done or parked and every line links a present artifact; with --final each done SHA is its item's work commit inside the cut SHA; it prints the cut SHA (FIX-215)", async () => {
  const items = backlog(
    item("B-001", { depends: ["B-002"] }),
    item("B-002"),
    item("B-513", { lane: "PLAN", depends: ["milestone:0.9-internal"] }),
    item("B-100", { milestone: "story-v1" }),
  );
  const { base, remote } = fixtureRepo(items);
  const clone = cloneOf(remote, path.join(base, "cut"));
  const repository = "https://github.com/example/repo";
  const write = (dir, files) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      writeFileSync(path.join(dir, name), text);
    }
  };
  const setStatus = (id, status) => {
    writeItem(clone, { ...loadItems(clone).get(id), status });
    writeTable(clone);
  };
  const commit = (message, files = {}, status = {}) => {
    write(clone, files);
    for (const [id, value] of Object.entries(status)) setStatus(id, value);
    git(clone, "add", "-A");
    git(clone, "commit", "--quiet", "--allow-empty", "-m", message);
    return git(clone, "rev-parse", "--short", "HEAD");
  };
  // B-001 depends on B-002, whose work commit also carries B-001's code and names it, as FIX-139's carried FIX-162's.
  const feature = commit("B-001: the feature", { "test/feature.test.js": "// the feature's test\n" });
  const report = commit("B-002: the report, with B-001's link (B-001)", { "docs/report.md": "# Report\n" });
  const plan = commit("Plan: B-001 and B-002 filed");
  const record = commit("B-001: outcome, review record");
  const otherRecord = commit("B-002: review record, round 2 (B-001)");
  const marked = commit("B-001: mark done", {}, { "B-001": `done ${feature}` });
  commit("B-002: mark done", {}, { "B-002": `done ${report}` });
  git(clone, "push", "--quiet", "origin", "HEAD:main");
  const main = git(clone, "rev-parse", "HEAD");
  // The same work commit rebased onto another base: a SHA main does not hold, as FIX-144's and FIX-145's were.
  const stale = git(clone, "rev-parse", "--short", git(clone, "commit-tree", `${feature}^{tree}`, "-p", main, "-m", "B-001: the feature"));

  // The closing item's branch: the checklist, linked, and a results file.
  const lines = [
    "| U1–U19 | iteration 2 closed | [B-001](../backlog/B-001.md), [its test](../../test/feature.test.js) |",
    `| Report | the report | [report](../report.md#top), [its commit](${repository}/commit/${report}) |`,
    `| CI | the full tier and the nightly | [full tier](${repository}/actions/runs/101), [nightly](${repository}/actions/runs/102/attempts/2/job/7) |`,
    "| Results | a results file passed in full | [results](../../eval/baselines/0.9-internal.json) |",
  ];
  const checklist = (rows) =>
    `# The cut\n\n## Lines\n\n| Line | What holds | Artifacts |\n|---|---|---|\n${rows.join("\n")}\n\n## The mark\n\n- Cut SHA: open\n`;
  const results = (...passes) => JSON.stringify(passes.map((pass, i) => ({ task: `t2${i + 1}`, pass })));
  const file = "docs/verification/cut-0.9-internal.md";
  const own = commit("B-513: the checklist", { "eval/baselines/0.9-internal.json": results(true, true), [file]: checklist(lines) });

  for (const final of [false, true]) {
    const passed = cut(clone, "0.9-internal", { repository, final });
    assert.deepEqual(passed.problems, []);
    assert.deepEqual([passed.sha, passed.items, passed.lines], [main, 2, 4], "B-513 closes the milestone and runs the cut; B-100 is not of it");
  }

  // cut reads committed files only: each case is a commit on the branch, undone after it; `untracked` files stay out of git.
  const outcome = (files, { final = false, status = {}, untracked = {} } = {}) => {
    commit("B-513: a case", files, status);
    write(clone, untracked);
    try {
      return cut(clone, "0.9-internal", { repository, final });
    } finally {
      git(clone, "reset", "--quiet", "--hard", "HEAD~1");
      git(clone, "clean", "--quiet", "-fd");
    }
  };
  const problems = (files, options) => outcome(files, options).problems;
  assert.deepEqual(problems({ [file]: checklist([...lines, "| Story verbs | every verb refuses | open |", "| Corpus | 0 blocks | — |"]) }), [
    'line "Story verbs": open, no artifact linked yet',
    'line "Corpus": no artifact',
  ]);
  assert.deepEqual(problems({}, { status: { "B-002": "todo" } }), ["B-002 is not done: todo"]);
  // Without --final a done SHA counts by its form; with it, only as the item's work commit inside the cut SHA.
  assert.deepEqual(problems({}, { status: { "B-001": `done ${stale}` } }), []);
  const rebased = `B-001: done ${stale} is no commit of the cut SHA's history; the commit of its subject there is ${feature}`;
  assert.deepEqual(problems({}, { final: true, status: { "B-001": `done ${stale}` } }), [rebased, `line "U1–U19": ${rebased}`]);
  assert.equal(
    problems({}, { final: true, status: { "B-001": `done ${own}` } })[0],
    `B-001: done ${own} is no commit of the cut SHA's history; no commit there has its subject`,
  );
  // A Plan commit, the item's mark done or record and a dependency's review record are no work commits, even where they name the item.
  for (const [sha, subject] of [
    [plan, "Plan: B-001 and B-002 filed"],
    [marked, "B-001: mark done"],
    [record, "B-001: outcome, review record"],
    [otherRecord, "B-002: review record, round 2 (B-001)"],
  ]) {
    assert.equal(problems({}, { final: true, status: { "B-001": `done ${sha}` } })[0], `B-001: done ${sha} is not the item's work commit: "${subject}"`);
  }
  assert.deepEqual(problems({}, { final: true, status: { "B-002": `done ${feature}` } }), [
    `B-002: done ${feature} is not the item's work commit: "B-001: the feature"`,
  ]);
  assert.deepEqual(problems({}, { final: true, status: { "B-001": `done ${report}` } }), [], "a dependency's work commit that names the item counts");
  // A parked item holds nothing open and is listed with its reason (OD-75 E15-Q11); one merged into another passes only once that one is done.
  const merged = outcome({}, { final: true, status: { "B-002": "parked (merged into B-001)" } });
  assert.deepEqual([merged.problems, merged.parked, merged.items], [[], [{ id: "B-002", reason: "merged into B-001" }], 1]);
  assert.deepEqual(problems({}, { status: { "B-002": "parked (won't do: B-001 covers it)" } }), []);
  assert.deepEqual(problems({}, { status: { "B-002": "parked (merged into B-100)" } }), ["B-002: parked (merged into B-100), and B-100 is not done: todo"]);
  assert.deepEqual(problems({}, { status: { "B-002": "parked (merged into B-999)" } }), ["B-002: parked (merged into B-999), and B-999 is no such item"]);
  assert.deepEqual(
    problems(
      { [file]: checklist(["| Missing | a test | [test](../../test/missing.test.js) |", "| Untracked | a file | [file](../../untracked.md) |"]) },
      { untracked: { "untracked.md": "x\n" } },
    ),
    ['line "Missing": ../../test/missing.test.js: no such file in the repository', 'line "Untracked": ../../untracked.md: no such file in the repository'],
  );
  assert.deepEqual(problems({ "eval/baselines/0.9-internal.json": results(true, false) }), [
    'line "Results": ../../eval/baselines/0.9-internal.json: 1 of 2 results did not pass',
  ]);
  assert.deepEqual(problems({ "eval/baselines/0.9-internal.json": "{ not json" }), [
    'line "Results": ../../eval/baselines/0.9-internal.json: not a results file (not valid JSON)',
  ]);
  assert.deepEqual(
    problems({
      [file]: checklist([
        `| Hosts | elsewhere | [instance](https://example.service-now.com/x), [fork](https://github.com/example/other/actions/runs/1), [own](${repository}/commit/${own}) |`,
      ]),
    }),
    [
      'line "Hosts": https://example.service-now.com/x is no commit or CI run of this repository',
      'line "Hosts": https://github.com/example/other/actions/runs/1 is no commit or CI run of this repository',
      `line "Hosts": ${own} is no commit of the cut SHA's history`,
    ],
  );
  // A file HEAD holds as a link (mode 120000) is no artifact: its target could be any file.
  writeFileSync(path.join(base, "target.txt"), "../../README.md");
  const target = git(clone, "hash-object", "-w", path.join(base, "target.txt"));
  git(clone, "update-index", "--add", "--cacheinfo", `120000,${target},docs/link.md`);
  git(clone, "commit", "--quiet", "-m", "B-513: a link");
  git(clone, "checkout", "--quiet", "--", "docs/link.md");
  assert.deepEqual(problems({ [file]: checklist(["| Link | a link | [link](../link.md) |"]) }), ['line "Link": ../link.md: not a regular file (mode 120000)']);
  git(clone, "reset", "--quiet", "--hard", "HEAD~1");
  // A change in the working tree or in the index is refused: what is present is what HEAD holds.
  write(clone, { "docs/report.md": "# Changed\n" });
  assert.throws(() => cut(clone, "0.9-internal", { repository }), /the working tree is not clean/);
  git(clone, "add", "docs/report.md");
  assert.throws(() => cut(clone, "0.9-internal", { repository }), /the working tree is not clean/);
  git(clone, "reset", "--quiet", "--hard");
  // An untracked checklist leaves the tree clean, so a checklist HEAD does not hold is refused itself.
  write(clone, { "docs/verification/cut-story-v1.md": checklist(lines) });
  assert.throws(() => cut(clone, "story-v1", { repository }), /HEAD holds no such file: commit the checklist/);
  git(clone, "clean", "--quiet", "-fd");
  // A row that does not close with | or has another number of cells is refused, so no other cell is read as its last.
  assert.throws(() => checklistLines("## Lines\n\n| Line | Artifacts |\n| A | open |\n"), /no separator row/);
  assert.throws(
    () => checklistLines("## Lines\n\n| Line | Artifacts |\n|---|---|\n| A | [t](../../README.md) | open\n"),
    /row 1 does not start and end with \|/,
  );
  assert.throws(() => checklistLines("## Lines\n\n| Line | Artifacts |\n|---|---|\n| A | B | open |\n"), /row 1 has 3 cells, the header 2/);
  // GitHub renders a row without its leading pipe too, so none drops out unseen, in the table or after it.
  assert.throws(() => checklistLines("## Lines\n\n| Line | Artifacts |\n|---|---|\n| A | open |\nB | open |\n"), /row 2 does not start and end with \|/);
  assert.throws(
    () => checklistLines("## Lines\n\n| Line | Artifacts |\n|---|---|\n| A | open |\n\n | B | open |\n"),
    /a row outside the table: \| B \| open \|/,
  );

  // The repository's address comes from the remote's URL, without its user part; any other host gives none.
  for (const url of ["git@github.com:example/repo.git", "ssh://git@github.com/example/repo", "https://user@github.com/example/repo/"]) {
    git(clone, "remote", "set-url", "origin", url);
    assert.equal(repositoryUrl(clone), repository, url);
  }
  git(clone, "remote", "set-url", "origin", "https://example.com/example/repo.git");
  assert.equal(repositoryUrl(clone), undefined);
  // The command lists the parked items, prints the problems and exits 1, or prints the SHA.
  git(clone, "remote", "set-url", "origin", `${repository}.git`);
  assert.deepEqual(await runScript(clone, ["cut", "0.9-internal", "--final"]), {
    code: 0,
    output: `cut 0.9-internal --final: 2 items done, 0 parked, 4 lines linked; the cut SHA is ${main}\n`,
  });
  commit("B-513: B-002 waits", {}, { "B-002": "blocked-owner" });
  assert.deepEqual(await runScript(clone, ["cut", "0.9-internal"]), {
    code: 1,
    output: "B-002 is not done: blocked-owner\ncut 0.9-internal: 1 problem, no cut\n",
  });
  commit("B-513: B-002 merged", {}, { "B-002": "parked (merged into B-001)" });
  assert.deepEqual(await runScript(clone, ["cut", "0.9-internal"]), {
    code: 0,
    output: `parked B-002: merged into B-001\ncut 0.9-internal: 1 item done, 1 parked, 4 lines linked; the cut SHA is ${main}\n`,
  });

  // A shallow clone holds only part of the history, so it cannot tell what the cut SHA holds.
  const shallow = path.join(base, "shallow");
  execFileSync("git", ["clone", "--quiet", "--depth", "1", pathToFileURL(remote).href, shallow], { stdio: "ignore" });
  write(shallow, { [file]: checklist(lines) });
  assert.throws(() => cut(shallow, "0.9-internal", { repository }), /a shallow clone holds only part of main's history/);
});

test("the 0.9-internal checklist parses into lines, each open or linked, and names no host but GitHub (FIX-215)", () => {
  const text = readFileSync(path.join(root, "docs", "verification", "cut-0.9-internal.md"), "utf8");
  const lines = checklistLines(text);
  assert.ok(lines.length > 0);
  for (const line of lines) assert.ok(line.name && (line.open || line.artifacts.length > 0), `line "${line.name}": open or linked`);
  for (const url of text.match(/\bhttps?:\/\/[^\s)<>\]]+/g) ?? []) assert.equal(new URL(url).host, "github.com", url);
});

// ---------------------------------------------------------------------------------------------
// OD-57's rule (B-143): every name in a decision's Affects line leads to a status file or says why not

/** A fixture log: a resolution, and a decision whose wrapped Affects line holds each kind of name. */
const FIXTURE_LOG = `# Decisions log

## How to use this log

- **Entry shape:** title, status, decision, \`Affects:\` and source.

## Resolutions

### R-01 — A resolution
- **Status:** accepted
- **Decision:** nothing to file.

## Owner decisions

### OD-90 — Widgets ship now, the gadget later
- **Status:** decided (owner), 2026-12-13: final; amended by OD-91 (I4-Q1: the probe)
- **Decision:** the widgets ship; the gadget waits "until the widget has run for a month".
- **Amends:** OD-89 (the widget's
  scope)
- **Supersedes:** OD-88 (the old widget plan).
- **Affects:** B-001 (the core), WIDGET-CORE and B-002a [amended by OD-91 (I4-Q1)]; the split
  of WRITE-SECURITY-TABLE (\`src/x.ts\`, \`NOT-A-NAME\`); I4-U15, E6-Q1 and OD-89; GADGET-LATER.
  Not filed (to be filed the same day, OD-57): WIDGET-DOCS (the guide's
  part), the widget register and \`widget probe\` v2. The owner: buys WIDGET-LICENCE-2 and signs B-999.
- **Source:** a fixture.
`;

/** The status files and the affects.json of the fixture log: WIDGET-DOCS alone is not filed yet. */
function affectsFixture() {
  const titled = (id, title) => item(id, { title, spec: `BACKLOG.md#${slug(`${id} — ${title}`)}` });
  const decision = { status: "decided 2026-12-13", lane: "—", milestone: "—", priority: "—", review: "—", stability: "—" };
  const items = backlog(
    item("OD-90", { ...decision, title: "Widgets ship now, the gadget later", spec: "DECISIONS.md#od-90--widgets-ship-now-the-gadget-later" }),
    titled("B-001", "The widget core (WIDGET-CORE)"),
    titled("B-002", "The widget's first part"),
    titled("B-003", "The widget probe, second version"),
  );
  const affects = {
    aliases: { "B-002a": ["B-002"], "`widget probe` v2": ["B-003"] },
    notItems: [{ name: "the widget register", decision: "OD-90", why: "a register in the docs, not work to file" }],
    deferred: [{ name: "GADGET-LATER", decision: "OD-90", reason: 'OD-90 holds it back "until the widget has run for a month"' }],
  };
  return { items, affects, titled };
}

const affectsErrors = ({ items, affects, today, log = FIXTURE_LOG }) =>
  checkAffects({ entries: parseLog(log), items, affects, rules: new Set(["WRITE-SECURITY-TABLE", "KB-UNKNOWN-FIELD"]), today });

test("readLog reads every R and OD entry: heading, Status, Amends, Supersedes and a wrapped Affects line; after B-155, docs/decisions/ alone", () => {
  const dir = tempDir("ai4snow-decisions-");
  mkdirSync(path.join(dir, "docs"), { recursive: true });
  writeFileSync(path.join(dir, "docs", "DECISIONS.md"), FIXTURE_LOG);
  const [resolution, decision, ...rest] = readLog(dir);
  assert.deepEqual(rest, []);
  assert.deepEqual([resolution.id, resolution.status, resolution.date, resolution.affects], ["R-01", "accepted", undefined, ""]);
  assert.deepEqual(
    [decision.id, decision.heading, decision.title, decision.file, decision.line, decision.date, decision.amends, decision.supersedes],
    [
      "OD-90",
      "OD-90 — Widgets ship now, the gadget later",
      "Widgets ship now, the gadget later",
      "docs/DECISIONS.md",
      FIXTURE_LOG.split("\n").indexOf("### OD-90 — Widgets ship now, the gadget later") + 1,
      "2026-12-13",
      "OD-89 (the widget's scope)",
      "OD-88 (the old widget plan).",
    ],
  );
  assert.match(decision.affects, /^B-001 \(the core\), WIDGET-CORE .* the split of WRITE-SECURITY-TABLE .* Not filed .* signs B-999\.$/);
  assert.ok(decision.text.startsWith("### OD-90 — ") && decision.text.endsWith("- **Source:** a fixture."));
  // A sub-bullet of a field starts a line of its own; its wrapped lines join it.
  const [bulleted] = parseLog(
    "### OD-91 — Bullets\n- **Affects:**\n  - BACKLOG.md: B-001\n    and B-002.\n  - The ROADMAP's table.\n- **Source:** a fixture.\n",
  );
  assert.equal(bulleted.affects, "- BACKLOG.md: B-001 and B-002.\n- The ROADMAP's table.");

  // Split (B-155): one file per entry is the log; DECISIONS.md, the index and current/ are not read.
  mkdirSync(path.join(dir, "docs", "decisions", "current"), { recursive: true });
  writeFileSync(path.join(dir, "docs", "decisions", "OD-90.md"), `${decision.text}\n`);
  writeFileSync(path.join(dir, "docs", "decisions", "R-01.md"), `${resolution.text}\n`);
  for (const name of ["README.md", "how-to-use.md", path.join("current", "OD-90.md")]) {
    writeFileSync(path.join(dir, "docs", "decisions", name), "### OD-99 — Not an entry\n- **Affects:** NOT-READ.\n");
  }
  const split = readLog(dir);
  assert.deepEqual(
    split.map((entry) => [entry.id, entry.file, entry.line]),
    [
      ["R-01", "docs/decisions/R-01.md", 1],
      ["OD-90", "docs/decisions/OD-90.md", 1],
    ],
  );
  assert.equal(split[1].affects, decision.affects);
});

test("an Affects line's names are its IDs, working names and Not filed entries; labels, code, markers and the owner's clause hold none", () => {
  const [, decision] = parseLog(FIXTURE_LOG);
  assert.deepEqual(affectsNames(decision.affects), [
    { name: "B-001", kind: "id", listed: false },
    { name: "WIDGET-CORE", kind: "name", listed: false },
    { name: "B-002a", kind: "name", listed: false },
    { name: "WRITE-SECURITY-TABLE", kind: "name", listed: false },
    { name: "GADGET-LATER", kind: "name", listed: false },
    { name: "WIDGET-DOCS", kind: "name", listed: true, entry: true },
    { name: "the widget register", kind: "phrase", listed: true, entry: true },
    { name: "`widget probe` v2", kind: "phrase", listed: true, entry: true },
  ]);
  // The log's other shapes: a dotted name, a file name, a "Not filed on `main` yet" list, a list ended by a relative clause.
  const flagged = (affects) => affectsNames(affects).map(({ name, listed }) => `${name}${listed ? "*" : ""}`);
  const shapes =
    "B-901 and CUT-0.9-INTERNAL; DESIGN-NOTES.md; GPL-3.0-or-later; FX-07, -17. Not filed on `main` yet; the train lands them (OD-57): B-902 and B-903. Not filed: the rewrite split from B-509, which is filed the same day.";
  assert.deepEqual(flagged(shapes), ["B-901", "CUT-0.9-INTERNAL", "FX-07", "B-902*", "B-903*", "B-509*", "the rewrite split from B-509*"]);
  // Register rows and review findings are labels: OPEN-QUESTIONS.md's Q-nnn and A-nnn, the senior review's ARCH-24 or SAN-25.
  assert.deepEqual(flagged("OPEN-QUESTIONS.md: Q-015 settled, A-008 and A-021 added; ARCH-24's row, SAN-25's budget, QA-07; B-513."), ["B-513"]);
  // The owner's clause ends with its sub-bullet, and so does a "Not filed" list; a bare label in a list is a phrase that must be explained.
  assert.deepEqual(flagged("CONTRIBUTING. The owner: buys WIDGET-LICENCE-2.\n- BACKLOG.md: FOO-BAR and B-1234. Not filed: the widget check\n- B-005"), [
    "FOO-BAR",
    "B-1234",
    "the widget check*",
    "B-005",
  ]);
  assert.deepEqual(flagged("Not filed: I4-PLAT-07 and I4-PLAT-10."), ["I4-PLAT-07*", "I4-PLAT-10*"]);
  // A "Not filed" head over nested sub-bullets takes them as its entries, one a line; a head with none is a phrase that fails.
  const [nested] = parseLog(
    "### OD-91 — Nested\n- **Affects:**\n  - BACKLOG.md: B-001.\n  - Not filed (the planning session files them the same day, OD-57):\n    - the alpha check;\n    - and FOO-BAR.\n  - B-002\n  - Not filed:\n- **Source:** a fixture.\n",
  );
  assert.deepEqual(flagged(nested.affects), ["B-001", "the alpha check*", "FOO-BAR*", "B-002", "an empty Not filed list*"]);
  // Each nested entry stands alone: a period, a semicolon or an owner's clause in one never ends the others; a head on the
  // field's first line takes the sub-bullets below it.
  const [glued] = parseLog(
    "### OD-92 — Glued\n- **Affects:** Not filed (OD-57):\n  - FOO-BAR. Its rule part\n  - the alpha check; see B-001\n  - The owner: signs it\n  - the beta check\n  - BAZ-QUX\n- **Source:** a fixture.\n",
  );
  assert.deepEqual(flagged(glued.affects), ["FOO-BAR*", "B-001", "the alpha check*", "the beta check*", "BAZ-QUX*"]);
  // A list ends with its sentence or at a semicolon; a glossed entry is its name, and a label its gloss explains a phrase.
  assert.deepEqual(flagged("Not filed (OD-57): FOO-BAR and BAZ-QUX. `kb diff` moves to 1.x."), ["FOO-BAR*", "BAZ-QUX*"]);
  assert.deepEqual(
    flagged(
      "Not filed (OD-57): FOO-BAR (the frame part), B-002 (the new item), POLICY-KEYS v0, the frame gate (FRAME-GATE-2) and I4-PLAT-07 (one's own account); the owner signs them.",
    ),
    ["FOO-BAR*", "B-002*", "POLICY-KEYS*", "FRAME-GATE-2*", "POLICY-KEYS v0*", "I4-PLAT-07 (one's own account)*"],
  );
  // A title and an alias give their IDs together; a rule id, notItems and a quoting deferred entry give none.
  const { items, affects } = affectsFixture();
  affects.aliases["WIDGET-CORE"] = ["B-001", "B-002"];
  const { resolve } = affectsResolver({ items, affects, entries: parseLog(FIXTURE_LOG), rules: new Set(["WRITE-SECURITY-TABLE"]) });
  assert.deepEqual(
    ["B-001", "WIDGET-CORE", "WRITE-SECURITY-TABLE", "the widget register", "GADGET-LATER", "WIDGET-DOCS"].map((name) => resolve(name, "OD-90")),
    [
      { via: "status file", ids: ["B-001"] },
      { via: "title", ids: ["B-001", "B-002"] },
      { via: "rule id", ids: [] },
      { via: "notItems", ids: [] },
      { via: "deferred", ids: [] },
      undefined,
    ],
  );
  assert.equal(resolve("the widget register", "OD-91"), undefined);
});

test("a listed name passes on day 6, fails from day 7 with the decision, the name and the dates, and passes once a title carries it: glossed, versioned or in a description; a gloss that is an item or a rule id never stands for the entry", () => {
  const { items, affects, titled } = affectsFixture();
  // Two versions of FAKE-D8, whose one item carries v0 only; a description whose name is in parentheses; and three whose
  // gloss is an item that exists (B-509, and B-409b, which B-428's title carries) or a rule id (KB-UNKNOWN-FIELD), which
  // never stand for the entry.
  const log = FIXTURE_LOG.replace(
    "part), the widget",
    "part), FAKE-D8 v0, FAKE-D8 v1, the frame gate (FRAME-GATE-2), the register-form rewrite (B-509), the field allow (KB-UNKNOWN-FIELD), the live canary on a second PDI (B-409b), the widget",
  );
  assert.notEqual(log, FIXTURE_LOG);
  items.set("B-005", titled("B-005", "FAKE-D8 v0: the fake runtime (FAKE-D8)"));
  items.set("B-509", titled("B-509", "The archive"));
  items.set("B-428", titled("B-428", "The MCP read baseline and the live canary (B-409b)"));
  assert.deepEqual(affectsErrors({ items, affects, today: "2026-12-19", log }), []);
  // Day 7: the deferred name with its quote, the rule id, the labels, the listed register and the owner's actions still pass.
  const due = (name) =>
    `OD-90 (decided 2026-12-13): ${name} is listed as not filed and still leads to no status file on 2026-12-20; it was due on 2026-12-20, seven days after the decision`;
  const unfiled = [due("KB-UNKNOWN-FIELD (in a gloss)"), due('"the register-form rewrite (B-509)"'), due('"the live canary on a second PDI (B-409b)"')];
  assert.deepEqual(affectsErrors({ items, affects, today: "2026-12-20", log }), [
    due("WIDGET-DOCS"),
    due("FRAME-GATE-2 (in a gloss)"),
    unfiled[0],
    due("FAKE-D8 v1"),
    unfiled[1],
    unfiled[2],
  ]);
  items.set("B-004", titled("B-004", "Widget docs (WIDGET-DOCS)"));
  items.set("B-006", titled("B-006", "FAKE-D8 v1: the calibrated runtime (FAKE-D8-V1)"));
  items.set("B-007", titled("B-007", "The frame gate's second part (FRAME-GATE-2)"));
  assert.deepEqual(affectsErrors({ items, affects, today: "2026-12-20", log }), unfiled);
});

test("a Not filed entry named like an analyzer rule is work to file: the rule id never resolves it, only a title or an alias (OD-54's CORR-UPDATE-UNLOADED)", () => {
  const { items, affects, titled } = affectsFixture();
  items.set("B-004", titled("B-004", "Widget docs (WIDGET-DOCS)"));
  const log = FIXTURE_LOG.replace("part), the widget", "part), KB-UNKNOWN-FIELD, the widget");
  assert.notEqual(log, FIXTURE_LOG);
  assert.deepEqual(affectsErrors({ items, affects, today: "2026-12-19", log }), []);
  assert.deepEqual(affectsErrors({ items, affects, today: "2026-12-20", log }), [
    "OD-90 (decided 2026-12-13): KB-UNKNOWN-FIELD is listed as not filed and still leads to no status file on 2026-12-20; it was due on 2026-12-20, seven days after the decision",
  ]);
  items.set("B-008", titled("B-008", "The field rule (KB-UNKNOWN-FIELD)"));
  assert.deepEqual(affectsErrors({ items, affects, today: "2026-12-20", log }), []);
  // Outside a Not filed list the same name is the rule, and passes.
  items.delete("B-008");
  assert.deepEqual(
    affectsErrors({ items, affects, today: "2026-12-20", log: FIXTURE_LOG.replace("GADGET-LATER.\n", "GADGET-LATER and KB-UNKNOWN-FIELD.\n") }),
    [],
  );
});

test("a title that loses its working name, or an unknown name added to an Affects line, fails at once with the decision, the name and the date", () => {
  const { items, affects, titled } = affectsFixture();
  items.set("B-004", titled("B-004", "Widget docs (WIDGET-DOCS)"));
  items.set("B-001", { ...items.get("B-001"), title: "The widget core" });
  const unknown = FIXTURE_LOG.replace("GADGET-LATER.\n", "GADGET-LATER and GIZMO-NEW.\n");
  assert.deepEqual(affectsErrors({ items, affects, today: "2026-12-13", log: unknown }), [
    "OD-90 (decided 2026-12-13): WIDGET-CORE in its Affects line leads to no status file, and the decision does not list it as not filed",
    "OD-90 (decided 2026-12-13): GIZMO-NEW in its Affects line leads to no status file, and the decision does not list it as not filed",
  ]);
});

test("affects.json fails on a deferred reason that does not quote its decision and on stale entries", () => {
  const { items, affects, titled } = affectsFixture();
  items.set("B-004", titled("B-004", "Widget docs (WIDGET-DOCS)"));
  affects.deferred[0].reason = 'OD-90 holds it back "until the gadget is cheap"';
  affects.aliases["B-002a"] = ["B-002", "B-404"];
  affects.aliases["WIDGET-CORE"] = ["B-001"];
  affects.aliases["GIZMO-OLD"] = ["B-003"];
  affects.notItems.push({ name: "B-003", decision: "OD-90", why: "filed since" });
  assert.deepEqual(affectsErrors({ items, affects, today: "2026-12-20" }), [
    "docs/backlog/affects.json: the alias B-002a names B-404, which has no status file",
    "docs/backlog/affects.json: the alias WIDGET-CORE adds nothing: B-001 carries the name; drop it",
    "docs/backlog/affects.json: no Affects line names the alias GIZMO-OLD; drop it",
    `docs/backlog/affects.json: notItems "B-003" of OD-90 (decided 2026-12-13): its decision's Affects line does not name it; drop the entry`,
    'docs/backlog/affects.json: notItems "B-003" of OD-90 (decided 2026-12-13): B-003 now carries the name; drop the entry',
    'docs/backlog/affects.json: deferred "GADGET-LATER" of OD-90 (decided 2026-12-13): "until the gadget is cheap" is not in OD-90',
  ]);
  affects.deferred[0].reason = "OD-90 holds it back";
  items.set("B-005", titled("B-005", "The gadget (GADGET-LATER)"));
  const stale = affectsErrors({ items, affects, today: "2026-12-20" }).join("\n");
  assert.match(stale, /deferred "GADGET-LATER" of OD-90 .*: B-005 now carries the name; drop the entry/);
  assert.match(stale, /deferred "GADGET-LATER" of OD-90 .*: the reason quotes none of the decision's words/);
});

test("check's clock is the checked commit's committer date, so a commit's verdict never changes; --date sets another", async () => {
  const { items, affects } = affectsFixture();
  const dir = tempDir("ai4snow-affects-");
  git(dir, "init", "--quiet", "-b", "main");
  mkdirSync(path.join(dir, "docs", "backlog"), { recursive: true });
  mkdirSync(path.join(dir, "src", "analyzer", "rules"), { recursive: true });
  for (const entry of items.values()) writeItem(dir, entry);
  writeFileSync(path.join(dir, "docs", "backlog", "affects.json"), JSON.stringify(affects, null, 2));
  writeFileSync(path.join(dir, "docs", "DECISIONS.md"), FIXTURE_LOG);
  const headings = [...items.values()].filter((entry) => entry.id.startsWith("B-")).map((entry) => `### ${entry.id} — ${entry.title}\n`);
  writeFileSync(path.join(dir, "docs", "BACKLOG.md"), `# Backlog\n\n${headings.join("\n")}`);
  writeFileSync(path.join(dir, "docs", "ROADMAP.md"), `# Roadmap\n\n${TABLE_START}\n${TABLE_END}\n`);
  writeTable(dir, items);
  writeFileSync(path.join(dir, "src", "analyzer", "rules", "fixture.ts"), 'export const RULES = [{ id: "WRITE-SECURITY-TABLE", tier: "X" }];\n');
  const commit = (date, ...args) => {
    const env = { ...process.env, GIT_AUTHOR_DATE: `${date}T12:00:00+02:00`, GIT_COMMITTER_DATE: `${date}T12:00:00+02:00` };
    const identity = ["-c", "user.name=Backlog Test", "-c", "user.email=backlog@example.com", "-c", "commit.gpgsign=false"];
    execFileSync("git", [...identity, "commit", "--quiet", ...args], { cwd: dir, env, stdio: "ignore" });
  };
  git(dir, "add", "-A");
  commit("2026-12-19", "-m", "day 6");
  assert.deepEqual(checkRepository(dir), []);

  commit("2026-12-20", "--allow-empty", "-m", "day 7");
  assert.deepEqual(checkRepository(dir), [
    "OD-90 (decided 2026-12-13): WIDGET-DOCS is listed as not filed and still leads to no status file on 2026-12-20; it was due on 2026-12-20, seven days after the decision",
  ]);
  // --date replaces the commit's clock.
  const daySix = await runScript(dir, ["check", "--date", "2026-12-19"]);
  assert.equal(daySix.code, 0, daySix.output);
  assert.match(daySix.output, /every Affects name leads to a status file or says why not \(on 2026-12-19\)/);
});
