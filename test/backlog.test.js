import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./support/tmp.mjs";
import {
  TABLE_END,
  TABLE_START,
  checkRepository,
  claimedId,
  loadItems,
  markDone,
  parseItem,
  parseLegacyTable,
  pushClaim,
  readyItems,
  remoteClaims,
  release,
  renderTable,
  serializeItem,
  validate,
  writeItem,
  writeTable,
} from "../scripts/backlog.mjs";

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

test("the repository's backlog is valid and the ROADMAP table is generated from it (B-118)", () => {
  assert.deepEqual(checkRepository(root), []);
  const items = loadItems(root);
  assert.ok(items.size > 200);
  const roadmap = readFileSync(path.join(root, "docs", "ROADMAP.md"), "utf8");
  assert.ok(roadmap.includes(`${TABLE_START}\n${renderTable(items)}\n${TABLE_END}`));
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

  const { base } = fixtureRepo(backlog(item("B-100", { status: "done abc1234" }), entry));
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

test("ready honours dependencies, claims, WIP limits, the global rule and the order", () => {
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
