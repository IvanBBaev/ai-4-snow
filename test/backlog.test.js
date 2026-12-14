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
  affectsResolver,
  checkAffects,
  checkRepository,
  claimedId,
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
  assert.deepEqual(checkRepository(root), []);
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
    { name: "WIDGET-DOCS", kind: "name", listed: true },
    { name: "the widget register", kind: "phrase", listed: true },
    { name: "`widget probe` v2", kind: "phrase", listed: true },
  ]);
  // The log's other shapes: a dotted name, a file name, a "Not filed on `main` yet" list, a list ended by a relative clause.
  const flagged = (affects) => affectsNames(affects).map(({ name, listed }) => `${name}${listed ? "*" : ""}`);
  const shapes =
    "B-901 and CUT-0.9-INTERNAL; DESIGN-NOTES.md; GPL-3.0-or-later; FX-07, -17. Not filed on `main` yet; the train lands them (OD-57): B-902 and B-903. Not filed: the rewrite split from B-509, which is filed the same day.";
  assert.deepEqual(flagged(shapes), ["B-901", "CUT-0.9-INTERNAL", "FX-07", "B-902*", "B-903*", "B-509*", "the rewrite split from B-509*"]);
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
