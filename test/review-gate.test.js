// The review gate (B-120; OD-26 Q31 as amended, OD-38 C16) on temporary git repositories: when a
// branch needs a review record, what the record must carry, its patch-id through the record, a
// `done`, a rebase and a later fix, and the lint of the records. The repositories hold the real
// review-paths.txt, and the records are filled in from the real TEMPLATE.md. The last tests
// lint the repository's own list and records and hold the list against src/, so `npm test` does both on
// every branch and nightly on main.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { tempDir } from "./support/tmp.mjs";
import {
  GateError,
  LEGACY_RECORDS,
  PATHS_FILE,
  RECORDS_DIR,
  REPO_ROOT,
  REVIEWER,
  TEMPLATE_FIELDS,
  globToRegExp,
  itemOfBranch,
  lintRecords,
  listedPaths,
  main,
  parseReviewPaths,
  readReviewPaths,
} from "../scripts/review-gate.mjs";

const PATHS = readFileSync(path.join(REPO_ROOT, PATHS_FILE), "utf8");
const TEMPLATE = readFileSync(path.join(REPO_ROOT, RECORDS_DIR, "TEMPLATE.md"), "utf8");

/** Runs git in `root` with a fixed identity, no signing, no line-ending conversion and no editor; returns its output. */
function gitIn(root, ...args) {
  const config = ["user.name=Gate Test", "user.email=gate@example.com", "commit.gpgsign=false", "tag.gpgsign=false", "core.autocrlf=false"];
  return execFileSync("git", [...config.flatMap((pair) => ["-c", pair]), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, GIT_EDITOR: "true" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function write(root, files) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
}

/** Writes `files` and commits every change on the checked-out branch. */
function commit(root, message, files = {}) {
  write(root, files);
  gitIn(root, "add", "-A");
  gitIn(root, "commit", "-q", "--allow-empty", "-m", message);
}

const numbered = (count, word) => Array.from({ length: count }, (_, i) => `${word} ${i + 1}\n`).join("");
/** `text` with its line `n` (1-based) replaced. */
const withLine = (text, n, line) =>
  text
    .split("\n")
    .with(n - 1, line)
    .join("\n");
const REDACT = numbered(30, "rule");
const GUIDE = numbered(10, "guide");

const statusFile = (id, review, status = "todo") => `---\nid: ${id}\ntitle: A test item\nstatus: ${status}\nreview: ${review}\n---\n`;

/** A repository whose main holds the real review-paths.txt, a masking module, a guide and the skill; HEAD on `branch` when given. */
function repo(branch) {
  const root = tempDir("ai4snow-review-");
  gitIn(root, "init", "-q", "--initial-branch=main");
  commit(root, "Initial commit", {
    [PATHS_FILE]: PATHS,
    [`${RECORDS_DIR}/README.md`]: "# Review records\n",
    "docs/ROADMAP.md": "# Roadmap\n",
    "docs/guide.md": GUIDE,
    "skills/ai-4-snow/SKILL.md": numbered(10, "skill"),
    "src/redact.ts": REDACT,
    "src/unrelated.ts": numbered(5, "unrelated"),
  });
  if (branch) gitIn(root, "checkout", "-q", "-b", branch);
  return root;
}

async function gate(root, ...argv) {
  let out = "";
  let err = "";
  const code = await main([...argv, "--root", root], { stdout: { write: (s) => (out += s) }, stderr: { write: (s) => (err += s) } });
  return { code, out, err };
}

const check = (root, branch) => gate(root, "check", "--branch", branch, "--base", "main");

async function patchIdOf(root, branch) {
  const { code, out } = await gate(root, "patch-id", "--branch", branch, "--base", "main");
  assert.equal(code, 0, out);
  assert.match(out, /^[0-9a-f]{40}\n$/);
  return out.trim();
}

/**
 * A record filled in from TEMPLATE.md: by default an approving independent review of `patchId`,
 * in one round; `rounds` lists each round's patch-id and findings. `reviewer` replaces the
 * Reviewer field's value, and `implementer` adds the Implementer field the template no longer has.
 */
function record(id, patchId, options = {}) {
  const { cls = "security (it changes src/redact.ts)", reviewer = REVIEWER, implementer, verdict = "approve", rounds = [[patchId, "none"]] } = options;
  const values = new Map([
    ["Item", `${id} — Mask more`],
    ["Class", cls],
    ["Paths", "`src/redact.ts`"],
    ["Reviewer", reviewer],
    ["Reviewed commit", "0123abc"],
    ["Reviewed patch-id", `\`${patchId}\``],
    ["Verdict", verdict],
  ]);
  const lines = [];
  let filled = false;
  for (const line of TEMPLATE.replace(/<!--[\s\S]*?-->\n?/, "").split("\n")) {
    const label = /^- \*\*([^*]+):\*\*/.exec(line)?.[1];
    if (label !== undefined) {
      filled = values.has(label);
      lines.push(filled ? `- **${label}:** ${values.get(label)}` : line);
      if (label === "Reviewer" && implementer !== undefined) lines.push(`- **Implementer:** ${implementer}`);
    } else if (filled && /^ {2}\S/.test(line)) {
      // The placeholder's continuation line.
    } else if (/^\| 1 /.test(line)) {
      lines.push(...rounds.map(([pid, findings], i) => `| ${i + 1} | ${pid.slice(0, 12)} | ${findings} | — |`));
    } else {
      filled = false;
      lines.push(line.replaceAll("<ID>", id));
    }
  }
  return lines.join("\n");
}

/** A record in the form used before B-120, as B-257's: item, paths, reviewer, verdict, rounds. */
const legacyRecord = (id, extra = []) =>
  [
    `# ${id} — review record`,
    "",
    ...extra,
    `- **Item:** ${id} — An older change`,
    "- **Paths:** `src/redact.ts`",
    "- **Reviewer:** an independent review, 2026-12-13",
    "- **Verdict:** approve, round 1",
    "",
    "| Round | Findings | Resolution |",
    "|---|---|---|",
    "| 1 | None. | approve |",
    "",
  ].join("\n");

/** A RETRO record: a retroactive review of commit `sha`, by default with the Reviewer field's one value. */
const retroRecord = (sha, patchId, { reviewer = REVIEWER, extra = [] } = {}) =>
  [
    `# RETRO-${sha} — retroactive review record`,
    "",
    `- **Commit:** \`${sha}\` — An older commit`,
    ...(patchId ? [`- **Reviewed patch-id:** \`${patchId}\` (\`git patch-id --stable\`)`] : []),
    ...(reviewer === null ? [] : [`- **Reviewer:** ${reviewer}`]),
    ...extra,
    "- **Verdict:** changes, round 1: the findings below",
    "",
    "| # | Severity | Finding | Today and where it is handled |",
    "|---|---|---|---|",
    "| 1 | low | A finding. | still live: FIX-002 |",
    "",
  ].join("\n");

test("AC1: a change to src/redact.ts in a FIX item fails without a record, with a reviewer named in it (the implementer, or any other than the template's phrase), with an Implementer field, with `changes` last or with a stale patch-id; an approving record of the independent review passes, and after a later fix it fails until a delta round carries the new patch-id", async () => {
  const branch = "wp/fix-901";
  const root = repo(branch);
  const fixed10 = withLine(REDACT, 10, "masked 10");
  commit(root, "FIX-901: Mask rule 10", { "docs/backlog/FIX-901.md": statusFile("FIX-901", "standard"), "src/redact.ts": fixed10 });
  const reviewed = await patchIdOf(root, branch);

  let run = await check(root, branch);
  assert.equal(run.code, 1);
  assert.ok(run.out.includes(`FIX-901: no review record docs/review-records/FIX-901.md (copy TEMPLATE.md; its Reviewed patch-id is ${reviewed})`), run.out);
  assert.match(run.out, /FAILED: FIX-901: a record is needed \(it changes 1 listed path\(s\): src\/redact\.ts \(security\)\)/);

  const failsWith = async (text, problem, why) => {
    commit(root, "FIX-901: review record", { "docs/review-records/FIX-901.md": text });
    const result = await check(root, branch);
    assert.equal(result.code, 1, why);
    assert.ok(result.out.includes(`review gate: FIX-901: ${problem}`), `${why}:\n${result.out}`);
  };
  const named = `the Reviewer field must read exactly "${REVIEWER}": a record names no tool, model, session or person`;
  await failsWith(record("FIX-901", reviewed, { reviewer: "the implementer" }), named, "the implementer as reviewer");
  await failsWith(record("FIX-901", reviewed, { reviewer: `${REVIEWER}, round 1` }), named, "anything beside the phrase");
  await failsWith(
    record("FIX-901", reviewed, { implementer: "the implementation" }),
    "the Implementer field would name an author or a reviewer: drop it (a record names no tool, model, session or person)",
    "an Implementer field",
  );
  await failsWith(record("FIX-901", reviewed, { verdict: "changes" }), "the record's verdict is changes, not approve", "changes last");
  const stale = `${reviewed.slice(0, 39)}${reviewed.endsWith("0") ? "1" : "0"}`;
  await failsWith(
    record("FIX-901", stale),
    `the record reviewed patch-id ${stale}, but the branch's is now ${reviewed}: a delta round must review the change`,
    "a stale patch-id",
  );
  assert.equal(await patchIdOf(root, branch), reviewed, "the record is outside the patch-id");

  commit(root, "FIX-901: review record", { "docs/review-records/FIX-901.md": record("FIX-901", reviewed) });
  run = await check(root, branch);
  assert.equal(run.code, 0, run.out);
  assert.equal(run.out, `review gate: passed: FIX-901: a record is needed (it changes 1 listed path(s): src/redact.ts (security)); patch-id ${reviewed}\n`);

  commit(root, "FIX-901: Mask rule 20 too", { "src/redact.ts": withLine(fixed10, 20, "masked 20") });
  const later = await patchIdOf(root, branch);
  assert.notEqual(later, reviewed);
  run = await check(root, branch);
  assert.equal(run.code, 1);
  assert.ok(run.out.includes(`the record reviewed patch-id ${reviewed}, but the branch's is now ${later}: a delta round must review the change`), run.out);
  // The reviewed fields moved on without a round that reviewed the change.
  await failsWith(
    record("FIX-901", later, { rounds: [[reviewed, "none"]] }),
    "the last round's Patch-id is not the Reviewed patch-id: add a delta round for it",
    "no delta round",
  );
  commit(root, "FIX-901: review record, delta round", {
    "docs/review-records/FIX-901.md": record("FIX-901", later, {
      rounds: [
        [reviewed, "none"],
        [later, "none: rule 20 masked the same way"],
      ],
    }),
  });
  run = await check(root, branch);
  assert.equal(run.code, 0, run.out);
});

test("AC2: a clean rebase keeps the patch-id and still passes; a conflict resolution that changes the diff fails until a delta round", async () => {
  const branch = "wp/fix-902";
  const root = repo(branch);
  commit(root, "FIX-902: Mask rule 10", { "src/redact.ts": withLine(REDACT, 10, "masked 10") });
  const reviewed = await patchIdOf(root, branch);
  commit(root, "FIX-902: review record", { "docs/review-records/FIX-902.md": record("FIX-902", reviewed) });
  assert.equal((await check(root, branch)).code, 0);

  // main changes an unrelated file, and adds lines far above the change, which only shifts its line numbers.
  const moved = `rule 0a\nrule 0b\n${REDACT}`;
  gitIn(root, "checkout", "-q", "main");
  commit(root, "Unrelated", { "src/unrelated.ts": "unrelated\n", "src/redact.ts": moved });
  gitIn(root, "checkout", "-q", branch);
  gitIn(root, "rebase", "-q", "main");
  assert.equal(await patchIdOf(root, branch), reviewed, "a clean rebase keeps the patch-id");
  let run = await check(root, branch);
  assert.equal(run.code, 0, run.out);

  // main changes the changed line itself; the resolution keeps the branch's line.
  gitIn(root, "checkout", "-q", "main");
  commit(root, "Conflicting", { "src/redact.ts": withLine(moved, 12, "renamed 10") });
  gitIn(root, "checkout", "-q", branch);
  assert.throws(() => gitIn(root, "rebase", "main"), "the rebase stops on the conflict");
  write(root, { "src/redact.ts": withLine(moved, 12, "masked 10") });
  gitIn(root, "add", "src/redact.ts");
  gitIn(root, "rebase", "--continue");
  const resolved = await patchIdOf(root, branch);
  assert.notEqual(resolved, reviewed);
  run = await check(root, branch);
  assert.equal(run.code, 1);
  assert.ok(run.out.includes(`the record reviewed patch-id ${reviewed}, but the branch's is now ${resolved}`), run.out);

  commit(root, "FIX-902: review record, delta round", {
    "docs/review-records/FIX-902.md": record("FIX-902", resolved, {
      rounds: [
        [reviewed, "none"],
        [resolved, "none: the resolution keeps the masking"],
      ],
    }),
  });
  run = await check(root, branch);
  assert.equal(run.code, 0, run.out);
});

test("AC3: a docs-only change needs no record; a skills/** change does", async () => {
  const branch = "wp/fix-903";
  const root = repo(branch);
  commit(root, "FIX-903: Explain the guide", {
    "docs/backlog/FIX-903.md": statusFile("FIX-903", "standard"),
    "docs/guide.md": withLine(GUIDE, 3, "clearer"),
    "CHANGELOG.md": "# Changelog\n",
  });
  let run = await check(root, branch);
  assert.equal(run.code, 0, run.out);
  assert.equal(run.out, "review gate: passed: FIX-903: no record is needed (no security or contract class, no listed path)\n");

  commit(root, "FIX-903: And the skill", { "skills/ai-4-snow/SKILL.md": withLine(numbered(10, "skill"), 3, "clearer") });
  run = await check(root, branch);
  assert.equal(run.code, 1);
  assert.match(run.out, /FIX-903: no review record docs\/review-records\/FIX-903\.md/);
  assert.match(run.out, /a record is needed \(it changes 1 listed path\(s\): skills\/ai-4-snow\/SKILL\.md \(contract\)\)/);
});

test("AC4: the lint on main fails a record without the template's fields; a legacy-listed record passes with its older fields until it takes the template's; a RETRO record needs its patch-id", async () => {
  assert.ok(LEGACY_RECORDS.has("FIX-008") && LEGACY_RECORDS.has("FIX-010") && !LEGACY_RECORDS.has("FIX-904"));
  const pid = "0123456789abcdef0123456789abcdef01234567";
  const root = repo();
  commit(root, "Records", {
    "docs/review-records/FIX-008.md": legacyRecord("FIX-008"),
    "docs/review-records/FIX-010.md": legacyRecord("FIX-010", ["- **Template:** review-record v1"]),
    "docs/review-records/FIX-904.md": legacyRecord("FIX-904"),
    "docs/review-records/FIX-905.md": TEMPLATE,
    "docs/review-records/FIX-906.md": record("FIX-906", pid),
    "docs/review-records/FIX-913.md": record("FIX-913", pid).replaceAll("\n", "\r\n"),
    "docs/review-records/FIX-917.md": record("FIX-917", pid, { cls: "standard (no listed path)" }),
    "docs/review-records/RETRO-1234567.md": retroRecord("1234567"),
    "docs/review-records/RETRO-89abcde.md": retroRecord("89abcde", pid),
    "docs/review-records/notes.md": "# Notes\n",
  });
  const run = await gate(root, "check", "--branch", "main", "--base", "main");
  assert.equal(run.code, 1);
  const problems = run.out.split("\n").filter(Boolean);
  const of = (name) => problems.filter((line) => line.startsWith(`review gate: ${name}: `)).map((line) => line.slice(`review gate: ${name}: `.length));
  const older = [
    "the Class field is not one of security, contract, standard, global",
    `the Reviewer field must read exactly "${REVIEWER}": a record names no tool, model, session or person`,
    "the Reviewed commit field holds no commit sha",
    "no Reviewed patch-id of 40 hex",
    "the table of rounds lacks a Patch-id, Findings or Resolution column",
  ];
  assert.deepEqual(of("FIX-904.md"), ['no "Template: review-record v1" field (copy TEMPLATE.md)', ...older]);
  assert.deepEqual(of("FIX-008.md"), [], "a legacy record keeps its older fields");
  assert.deepEqual(of("FIX-010.md"), older, "a legacy record with the Template field is held to the template");
  assert.ok(of("FIX-905.md").includes("no Reviewed patch-id of 40 hex"), "an unfilled copy of the template fails");
  assert.deepEqual(of("FIX-906.md"), [], "a record filled in from the template passes");
  assert.deepEqual(of("FIX-913.md"), [], "with CRLF line ends too");
  assert.deepEqual(of("FIX-917.md"), [], "a record of a voluntary review names its item's class, standard");
  assert.deepEqual(of("RETRO-1234567.md"), ["no Reviewed patch-id of 40 hex"]);
  assert.deepEqual(of("RETRO-89abcde.md"), []);
  assert.deepEqual(of("notes.md"), ["not a record name (<ID>.md, RETRO-<sha>.md, README.md, TEMPLATE.md, review-paths.txt)"]);
  assert.equal(problems.at(-1), `review gate: FAILED: ${problems.length - 1} lint problem(s)`);

  // `lint` gives the same verdict and reads no git: here, a copy outside any repository.
  const copy = tempDir("ai4snow-review-lint-");
  cpSync(path.join(root, "docs"), path.join(copy, "docs"), { recursive: true });
  const lint = await gate(copy, "lint");
  assert.equal(lint.code, 1, lint.err);
  assert.equal(lint.out, run.out);
});

test("committing the record, then a `done` of the item's status file and docs/ROADMAP.md, keeps the patch-id; another item's status file does not", async () => {
  const branch = "wp/fix-907";
  const root = repo(branch);
  commit(root, "FIX-907: Mask rule 5", { "docs/backlog/FIX-907.md": statusFile("FIX-907", "security"), "src/redact.ts": withLine(REDACT, 5, "masked 5") });
  const work = gitIn(root, "rev-parse", "--short", "HEAD");
  const reviewed = await patchIdOf(root, branch);
  commit(root, "FIX-907: review record", { "docs/review-records/FIX-907.md": record("FIX-907", reviewed) });
  commit(root, "FIX-907: mark done", {
    "docs/backlog/FIX-907.md": statusFile("FIX-907", "security", `done ${work}`),
    "docs/ROADMAP.md": `# Roadmap\n\n| FIX-907 | done ${work} |\n`,
  });
  assert.equal(await patchIdOf(root, branch), reviewed);
  const run = await check(root, branch);
  assert.equal(run.code, 0, run.out);

  commit(root, "FIX-907: plan FIX-908", { "docs/backlog/FIX-908.md": statusFile("FIX-908", "standard") });
  assert.notEqual(await patchIdOf(root, branch), reviewed);
});

test("an item whose class is security needs a record even for a docs-only change, and lowering the class on its own branch does not lift that", async () => {
  const branch = "wp/b-998";
  const root = repo();
  commit(root, "Plan B-998", { "docs/backlog/B-998.md": statusFile("B-998", "security") });
  gitIn(root, "checkout", "-q", "-b", branch);
  commit(root, "B-998: Explain the masking", { "docs/guide.md": withLine(GUIDE, 2, "the masking, explained") });
  let run = await check(root, branch);
  assert.equal(run.code, 1);
  assert.match(run.out, /FAILED: B-998: a record is needed \(B-998's review class is security\); patch-id [0-9a-f]{40}\n$/);

  commit(root, "B-998: Lower the class", { "docs/backlog/B-998.md": statusFile("B-998", "standard") });
  run = await check(root, branch);
  assert.equal(run.code, 1);
  assert.match(run.out, /a record is needed \(B-998's review class is security at the merge base\)/);

  commit(root, "B-998: review record", { "docs/review-records/B-998.md": record("B-998", await patchIdOf(root, branch)) });
  run = await check(root, branch);
  assert.equal(run.code, 0, run.out);
});

test("review-paths.txt at the merge base counts too: a branch that drops src/redact.ts and the list's own line still needs a record", async () => {
  const branch = "wp/fix-909";
  const root = repo(branch);
  const loosened = PATHS.split("\n")
    .filter((line) => !/^(?:src\/\{redact,|docs\/review-records\/review-paths\.txt )/.test(line))
    .join("\n");
  assert.equal(PATHS.split("\n").length - loosened.split("\n").length, 2);
  commit(root, "FIX-909: Loosen the list", { [PATHS_FILE]: loosened, "src/redact.ts": withLine(REDACT, 7, "masked 7") });
  const run = await check(root, branch);
  assert.equal(run.code, 1);
  assert.match(
    run.out,
    /a record is needed \(it changes 2 listed path\(s\): docs\/review-records\/review-paths\.txt \(security\), src\/redact\.ts \(security\)\)/,
  );
});

test("a later branch of an item with a legacy record (wp/fix-008-r) fails until the record is rewritten on the template", async () => {
  const branch = "wp/fix-008-r";
  const root = repo();
  commit(root, "FIX-008: review record", { "docs/review-records/FIX-008.md": legacyRecord("FIX-008") });
  gitIn(root, "checkout", "-q", "-b", branch);
  commit(root, "FIX-008: Mask rule 8", { "src/redact.ts": withLine(REDACT, 8, "masked 8") });
  let run = await check(root, branch);
  assert.equal(run.code, 1);
  assert.ok(run.out.includes("review gate: FIX-008: FIX-008.md is a record from before B-120; rewrite it on TEMPLATE.md"), run.out);

  commit(root, "FIX-008: review record", { "docs/review-records/FIX-008.md": record("FIX-008", await patchIdOf(root, branch)) });
  run = await check(root, branch);
  assert.equal(run.code, 0, run.out);
});

test("a branch that names no item (wp/plan-x) passes on docs only, fails on a listed path and has no patch-id", async () => {
  const branch = "wp/plan-x";
  const root = repo(branch);
  commit(root, "Plan: explain the guide", { "docs/guide.md": withLine(GUIDE, 4, "planned") });
  let run = await check(root, branch);
  assert.equal(run.code, 0, run.out);
  assert.equal(run.out, "review gate: passed: wp/plan-x: no record is needed (no security or contract class, no listed path)\n");

  commit(root, "Plan: and the masking", { "src/redact.ts": withLine(REDACT, 3, "masked 3") });
  run = await check(root, branch);
  assert.equal(run.code, 1);
  assert.ok(
    run.out.includes(
      "review gate: wp/plan-x: branch wp/plan-x names no item and marks none done, so nothing can carry the review record its listed paths need; work on wp/<id>",
    ),
    run.out,
  );
  const patch = await gate(root, "patch-id", "--branch", branch, "--base", "main");
  assert.equal(patch.code, 64);
  assert.equal(patch.out, "");
  assert.equal(patch.err, "review gate: branch wp/plan-x names no item and marks none done, so no record can take its patch-id; pass --branch wp/<id>\n");
});

test("a misnamed branch is checked through the item it marks done: a security item fails without a record and passes with one", async () => {
  for (const branch of ["wp/b238", "wp/B-238", "wp/b-238/x"]) {
    assert.equal(itemOfBranch(branch), null, branch);
    const root = repo();
    commit(root, "Plan B-238", { "docs/backlog/B-238.md": statusFile("B-238", "security") });
    gitIn(root, "checkout", "-q", "-b", branch);
    commit(root, "B-238: Explain the masking", { "docs/guide.md": withLine(GUIDE, 5, "the masking, explained") });
    const work = gitIn(root, "rev-parse", "--short", "HEAD");
    commit(root, "B-238: mark done", { "docs/backlog/B-238.md": statusFile("B-238", "security", `done ${work}`) });
    let run = await check(root, branch);
    assert.equal(run.code, 1, branch);
    assert.ok(run.out.includes("review gate: B-238: no review record docs/review-records/B-238.md"), `${branch}:\n${run.out}`);
    assert.match(run.out, /FAILED: B-238: a record is needed \(B-238's review class is security\)/, branch);

    commit(root, "B-238: review record", { "docs/review-records/B-238.md": record("B-238", await patchIdOf(root, branch)) });
    run = await check(root, branch);
    assert.equal(run.code, 0, `${branch}:\n${run.out}`);
  }
});

test("HEAD in the base only lints on main; on any other branch it fails, as its review was due before it landed; a pull-request-like run from a branch named main that marks a security item done fails", async () => {
  const root = repo();
  commit(root, "Plan B-238", { "docs/backlog/B-238.md": statusFile("B-238", "security") });
  gitIn(root, "branch", "upstream");
  let run = await gate(root, "check", "--branch", "main", "--base", "upstream");
  assert.equal(run.code, 0, run.out);
  assert.equal(run.out, "review gate: passed: every record and review-paths.txt lint clean\n");
  // A branch run of a SHA already on main: main fast-forwarded before the job checked it out, or a re-run after landing.
  const head = gitIn(root, "rev-parse", "--short", "HEAD");
  for (const branch of ["wp/b-238", "wp/plan-x"]) {
    run = await gate(root, "check", "--branch", branch, "--base", "upstream");
    assert.equal(run.code, 1, branch);
    assert.equal(run.out, `review gate: FAILED: ${branch}: its head ${head} is already on upstream: its review was due on its branch, before it landed\n`);
  }

  // A fork's main, ahead of the base: a docs-only change by no item needs nothing, until its commits mark B-238 done.
  commit(root, "B-238: Explain the masking", { "docs/guide.md": withLine(GUIDE, 6, "the masking, explained") });
  run = await gate(root, "check", "--branch", "main", "--base", "upstream");
  assert.equal(run.code, 0, run.out);
  const work = gitIn(root, "rev-parse", "--short", "HEAD");
  commit(root, "B-238: mark done", { "docs/backlog/B-238.md": statusFile("B-238", "security", `done ${work}`) });
  run = await gate(root, "check", "--branch", "main", "--base", "upstream");
  assert.equal(run.code, 1);
  assert.match(run.out, /FAILED: B-238: a record is needed \(B-238's review class is security\)/);

  commit(root, "A broken record", { "docs/review-records/FIX-911.md": legacyRecord("FIX-911") });
  run = await gate(root, "check", "--branch", "main", "--base", "main");
  assert.equal(run.code, 1);
  assert.match(run.out, /^review gate: FIX-911\.md: no "Template: review-record v1" field/m);
  assert.match(run.out, /^review gate: FAILED: \d+ lint problem\(s\)\n$/m);
});

test("a whitespace-only change inside a line on a listed path changes the patch-id, so the record before it is stale", async () => {
  const branch = "wp/fix-913";
  const root = repo(branch);
  commit(root, "FIX-913: Mask API keys", { "src/redact.ts": withLine(REDACT, 10, "const SECRET = /api key/;") });
  const reviewed = await patchIdOf(root, branch);
  commit(root, "FIX-913: review record", { "docs/review-records/FIX-913.md": record("FIX-913", reviewed) });
  assert.equal((await check(root, branch)).code, 0);

  commit(root, "FIX-913: One space less", { "src/redact.ts": withLine(REDACT, 10, "const SECRET = /apikey/;") });
  const later = await patchIdOf(root, branch);
  assert.notEqual(later, reviewed);
  const run = await check(root, branch);
  assert.equal(run.code, 1);
  assert.ok(run.out.includes(`the record reviewed patch-id ${reviewed}, but the branch's is now ${later}: a delta round must review the change`), run.out);
});

test("a rename out of a listed path needs a record", async () => {
  const branch = "wp/fix-914";
  const root = repo(branch);
  gitIn(root, "mv", "src/redact.ts", "src/other.ts");
  commit(root, "FIX-914: Rename the masking");
  const run = await check(root, branch);
  assert.equal(run.code, 1);
  assert.match(run.out, /FAILED: FIX-914: a record is needed \(it changes 1 listed path\(s\): src\/redact\.ts \(security\)\)/);
});

test("a branch that marks two items done needs both records when it touches a listed path", async () => {
  const branch = "wp/fix-915";
  const root = repo(branch);
  commit(root, "FIX-915: Mask rule 6", { "docs/backlog/FIX-915.md": statusFile("FIX-915", "standard"), "src/redact.ts": withLine(REDACT, 6, "masked 6") });
  const work = gitIn(root, "rev-parse", "--short", "HEAD");
  commit(root, "FIX-915: mark done, and FIX-916", {
    "docs/backlog/FIX-915.md": statusFile("FIX-915", "standard", `done ${work}`),
    "docs/backlog/FIX-916.md": statusFile("FIX-916", "standard", `done ${work}`),
  });
  const reviewed = await patchIdOf(root, branch);
  commit(root, "FIX-915: review record", { "docs/review-records/FIX-915.md": record("FIX-915", reviewed) });
  let run = await check(root, branch);
  assert.equal(run.code, 1);
  assert.ok(run.out.includes("review gate: FIX-916: no review record docs/review-records/FIX-916.md"), run.out);
  assert.match(run.out, /FAILED: FIX-915, FIX-916: a record is needed \(it changes 1 listed path\(s\): src\/redact\.ts \(security\)\)/);

  commit(root, "FIX-916: review record", { "docs/review-records/FIX-916.md": record("FIX-916", reviewed) });
  run = await check(root, branch);
  assert.equal(run.code, 0, run.out);
});

test("a corrected done sha marks nothing: a Plan-like commit that only rewrites done shas needs no record and has no item", async () => {
  const branch = "wp/plan-z";
  const root = repo();
  commit(root, "B-996 and FIX-996 done", {
    "docs/backlog/B-996.md": statusFile("B-996", "security", "done 1111111"),
    "docs/backlog/FIX-996.md": statusFile("FIX-996", "security", "done 2222222"),
  });
  gitIn(root, "checkout", "-q", "-b", branch);
  commit(root, "Plan: done shas name main's commits", {
    "docs/backlog/B-996.md": statusFile("B-996", "security", "done 3333333"),
    "docs/backlog/FIX-996.md": statusFile("FIX-996", "security", "done 4444444"),
  });
  const run = await check(root, branch);
  assert.equal(run.code, 0, run.out);
  assert.equal(run.out, "review gate: passed: wp/plan-z: no record is needed (no security or contract class, no listed path)\n");
  assert.equal((await gate(root, "patch-id", "--branch", branch, "--base", "main")).code, 64, "no item, so no patch-id");
});

test("a new RETRO record has the Reviewer field's one value and no field that names an author or a reviewer; only the RETRO records on main before B-120 keep their older form", async () => {
  const pid = "0123456789abcdef0123456789abcdef01234567";
  const onMain = readdirSync(path.join(REPO_ROOT, RECORDS_DIR)).map((name) => name.replace(/\.md$/, ""));
  const legacy = [...LEGACY_RECORDS].filter((stem) => stem.startsWith("RETRO-"));
  assert.ok(legacy.length > 0);
  for (const stem of legacy) assert.ok(onMain.includes(stem), `${stem} is on main`);

  const root = tempDir("ai4snow-review-retro-");
  write(root, {
    [PATHS_FILE]: PATHS,
    [`${RECORDS_DIR}/RETRO-abcdef1.md`]: retroRecord("abcdef1", pid),
    [`${RECORDS_DIR}/RETRO-abcdef2.md`]: retroRecord("abcdef2", pid, { reviewer: "an independent review, 2026-12-14" }),
    [`${RECORDS_DIR}/RETRO-abcdef3.md`]: retroRecord("abcdef3", pid, { extra: ["- **Implementer:** the implementation"] }),
    [`${RECORDS_DIR}/RETRO-abcdef4.md`]: retroRecord("abcdef4", pid, { reviewer: null }),
    [`${RECORDS_DIR}/RETRO-abcdef5.md`]: retroRecord("abcdef5", pid, {
      extra: [
        "- **Reviewers:** two reviews",
        "- **Author:** the implementation",
        "- **Implemented by:** the implementation",
        "- **Reviewed-by:** a review",
        "- **Co-authored-by:** the implementation",
        "- **Written-by:** the implementation",
        "- **Co-author:** the implementation",
      ],
    }),
    [`${RECORDS_DIR}/${legacy[0]}.md`]: retroRecord(legacy[0].slice("RETRO-".length), pid, { reviewer: "an independent review, 2026-12-13" }),
  });
  const run = await gate(root, "lint");
  assert.equal(run.code, 1);
  const naming = (label) => `the ${label} field would name an author or a reviewer: drop it (a record names no tool, model, session or person)`;
  assert.deepEqual(run.out.split("\n").filter(Boolean), [
    `review gate: RETRO-abcdef2.md: the Reviewer field must read exactly "${REVIEWER}": a record names no tool, model, session or person`,
    `review gate: RETRO-abcdef3.md: ${naming("Implementer")}`,
    `review gate: RETRO-abcdef4.md: no Reviewer field (it reads "${REVIEWER}")`,
    ...["Reviewers", "Author", "Implemented by", "Reviewed-by", "Co-authored-by", "Written-by", "Co-author"].map(
      (label) => `review gate: RETRO-abcdef5.md: ${naming(label)}`,
    ),
    "review gate: FAILED: 10 lint problem(s)",
  ]);
});

test("a record on the template has its eight fields and no other: a field that names an author or a reviewer, or any field beyond the template's, fails", async () => {
  const pid = "0123456789abcdef0123456789abcdef01234567";
  const plus = (id, ...lines) => record(id, pid).replace(/^(- \*\*Verdict:\*\*.*)$/m, (verdict) => [verdict, ...lines].join("\n"));
  const root = tempDir("ai4snow-review-fields-");
  write(root, {
    [PATHS_FILE]: PATHS,
    [`${RECORDS_DIR}/FIX-918.md`]: plus("FIX-918", "- **Reviewers:** two reviews"),
    [`${RECORDS_DIR}/FIX-919.md`]: plus("FIX-919", "- **Author:** the implementation"),
    [`${RECORDS_DIR}/FIX-920.md`]: plus("FIX-920", "- **Notes:** a round was skipped"),
    [`${RECORDS_DIR}/FIX-921.md`]: record("FIX-921", pid),
  });
  const run = await gate(root, "lint");
  assert.equal(run.code, 1);
  assert.deepEqual(run.out.split("\n").filter(Boolean), [
    "review gate: FIX-918.md: the Reviewers field would name an author or a reviewer: drop it (a record names no tool, model, session or person)",
    "review gate: FIX-919.md: the Author field would name an author or a reviewer: drop it (a record names no tool, model, session or person)",
    `review gate: FIX-920.md: the Notes field is not on the template (${TEMPLATE_FIELDS.join(", ")})`,
    "review gate: FAILED: 3 lint problem(s)",
  ]);
});

test("the patch-id does not depend on the local diff configuration or GIT_DIFF_OPTS", async () => {
  const branch = "wp/fix-912";
  const root = repo();
  // Blank lines next to the changes, which diff.suppressBlankEmpty would print without their space.
  const spaced = withLine(withLine(REDACT, 9, ""), 21, "");
  commit(root, "Space the rules", { "src/redact.ts": spaced });
  gitIn(root, "checkout", "-q", "-b", branch);
  commit(root, "FIX-912: Mask rules 10 and 20", { "src/redact.ts": withLine(withLine(spaced, 10, "masked 10"), 20, "masked 20"), "src/unrelated.ts": "" });
  const pinned = await patchIdOf(root, branch);
  for (const [key, value] of [
    ["diff.context", "8"],
    ["diff.interHunkContext", "10"],
    ["diff.algorithm", "histogram"],
    ["diff.indentHeuristic", "false"],
    ["diff.noprefix", "true"],
    ["diff.mnemonicPrefix", "true"],
    ["diff.renames", "copies"],
    ["diff.suppressBlankEmpty", "true"],
  ])
    gitIn(root, "config", key, value);
  assert.equal(await patchIdOf(root, branch), pinned);
  const saved = process.env.GIT_DIFF_OPTS;
  process.env.GIT_DIFF_OPTS = "--unified=6";
  try {
    assert.equal(await patchIdOf(root, branch), pinned);
  } finally {
    if (saved === undefined) delete process.env.GIT_DIFF_OPTS;
    else process.env.GIT_DIFF_OPTS = saved;
  }
});

test("globToRegExp: ** spans folders, * and ? stay within one, {a,b} is one of its parts", () => {
  const matches = (glob, file) => globToRegExp(glob).test(file);
  assert.ok(matches("src/analyzer/**", "src/analyzer/rules/kb.ts") && matches("src/analyzer/**", "src/analyzer/index.ts"));
  assert.ok(!matches("src/analyzer/**", "src/analyzer.ts") && !matches("src/analyzer/**", "lib/src/analyzer/x.ts"));
  assert.ok(matches("src/**/x.ts", "src/x.ts") && matches("src/**/x.ts", "src/a/b/x.ts"), "**/ also matches no folder");
  assert.ok(matches("src/*.ts", "src/redact.ts") && !matches("src/*.ts", "src/knowledge/store.ts"));
  assert.ok(matches("src/?.ts", "src/a.ts") && !matches("src/?.ts", "src/ab.ts") && !matches("src?x.ts", "src/x.ts"));
  assert.ok(matches("src/{redact,config}.ts", "src/config.ts") && matches("src/{redact,config}.ts", "src/redact.ts"));
  assert.ok(!matches("src/{redact,config}.ts", "src/history.ts") && !matches("src/{redact,config}.ts", "src/redactconfig.ts"));
  assert.ok(!matches("src/redact.ts", "src/redactxts"), "a dot is a dot");
  for (const bad of ["src/{redact.ts", "src/redact}.ts", "src/{a,}.ts", "src/{a,*}.ts"]) assert.throws(() => globToRegExp(bad), GateError, bad);
});

test("parseReviewPaths: one glob and its class per line, comments and blank lines skipped; any other line is an error naming it", () => {
  const rules = parseReviewPaths("# a comment\n\nsrc/redact.ts   security  # why\r\nschemas/** contract\n");
  assert.deepEqual(
    rules.map(({ glob, cls, line }) => ({ glob, cls, line })),
    [
      { glob: "src/redact.ts", cls: "security", line: 3 },
      { glob: "schemas/**", cls: "contract", line: 4 },
    ],
  );
  for (const [text, message] of [
    ["src/redact.ts\n", /^docs\/review-records\/review-paths\.txt:1: expected "<glob> <class>", the class one of security, contract$/],
    ["src/redact.ts standard\n", /:1: expected "<glob> <class>"/],
    ["\nsrc/redact.ts security extra\n", /:2: expected "<glob> <class>"/],
    ["/src/redact.ts security\n", /:1: a glob is repository-relative with "\/"$/],
    ["src\\redact.ts security\n", /:1: a glob is repository-relative/],
    ["src/{redact.ts security\n", /unclosed "\{" in the glob src\/\{redact\.ts/],
    ["# only a comment\n\n", /review-paths\.txt: no review path$/],
  ])
    assert.throws(
      () => parseReviewPaths(text),
      (error) => error instanceof GateError && message.test(error.message),
      JSON.stringify(text),
    );
});

test("itemOfBranch: wp/<id> and wp/<id>-<suffix> name the item; any other branch none", () => {
  assert.equal(itemOfBranch("wp/b-120"), "B-120");
  assert.equal(itemOfBranch("wp/fix-008-r"), "FIX-008");
  assert.equal(itemOfBranch("wp/chore-001-retry-2"), "CHORE-001");
  for (const branch of ["wp/plan-e4", "main", "wp/b-120-", "wp/B-120", "wp/b-1200", "feature/b-120", "wp/od-26", "", undefined]) {
    assert.equal(itemOfBranch(branch), null, String(branch));
  }
});

test("the repository's own review-paths.txt and records lint clean, and the list holds the review paths of B-120's spec and the enforcement chain", () => {
  assert.deepEqual(lintRecords(REPO_ROOT), []);
  const rules = readReviewPaths(REPO_ROOT);
  const classOf = (file) => listedPaths([file], rules)[0]?.cls ?? null;
  const security = [
    "src/analyzer/rules/kb.ts",
    "vendor/acorn/acorn.mjs",
    ...["redact", "config", "history", "paths", "lock", "http", "session", "net-errors"].map((name) => `src/${name}.ts`),
    "src/knowledge/identity.ts",
    "src/knowledge/paths.ts",
    "src/agent-recipe.ts",
    "src/agent-install.ts",
    "src/knowledge/extract.ts",
    "src/policy.ts",
    ...["mask", "mask-broken", "mask/rules", "history-view", "history-clean", "history-resolve"].map((name) => `src/${name}.ts`),
    ...["keys", "input-hash", "node-guard"].map((name) => `src/${name}.ts`),
    ...["write-ahead", "out", "add", "all-domains", "approve"].map((name) => `src/flags/${name}.ts`),
    ...["grep", "view", "domains", "pages/core", "pages/mermaid", "pages/flow", "pages/objects", "pages/policies", "pages/table"].map(
      (name) => `src/knowledge/${name}.ts`,
    ),
    "src/fs/atomic.ts",
    PATHS_FILE,
    "scripts/review-gate.mjs",
    ".github/workflows/ci.yml",
    ".github/workflows/nightly.yml",
    "scripts/ci-tier.mjs",
    "scripts/ci-audit.mjs",
    "test/repo-hygiene.test.js",
    "test/review-gate.test.js",
  ];
  const contract = [
    ...["protocol", "reason", "page", "script-input", "output", "untrusted", "errors", "runner", "bin"].map((name) => `src/${name}.ts`),
    "schemas/run.v1.json",
    ...["store", "index-db", "staging", "incremental"].map((name) => `src/knowledge/${name}.ts`),
    "skills/ai-4-snow/SKILL.md",
    "src/doctor.ts",
    "src/doctor/checks.ts",
    "src/flags/timeout.ts",
    "src/rollback-handles.ts",
    "src/horizon-defaults.json",
    "test/golden/instance.js",
    "scripts/coverage-floors.json",
  ];
  for (const file of security) assert.equal(classOf(file), "security", file);
  for (const file of contract) assert.equal(classOf(file), "contract", file);
  for (const file of ["docs/BACKLOG.md", "README.md", "src/cli.ts", "test/redact.test.js", `${RECORDS_DIR}/B-257.md`]) assert.equal(classOf(file), null, file);
});

/** Modules the test below finds that need no line of their own in review-paths.txt, and why. */
const NO_REVIEW_PATH = {
  "src/cli.ts": "B-120 leaves the command line off the list as a whole, though it calls redact.ts for what a run prints",
  "src/flags/not-built.ts": "refuses whatever no item has built yet, and nothing else",
  "src/knowledge/discover.ts": "takes the masking's version number only; its scripts and its reading of rows are in extract.ts",
  "src/rollback-text.ts": "the sentences about a rollback, and which of them a failed write gets",
  "src/version.ts": "the package's version",
};

/** The files of the repository that a module's `text` imports or re-exports from, by path; types alone do not count. */
function importsOf(file, text) {
  const found = new Set();
  const visit = (node) => {
    const declares = ts.isImportDeclaration(node) || ts.isExportDeclaration(node);
    const typesOnly = ts.isImportDeclaration(node) ? node.importClause?.isTypeOnly : ts.isExportDeclaration(node) && node.isTypeOnly;
    const calls = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
    const from = declares ? node.moduleSpecifier : calls ? node.arguments[0] : undefined;
    if (from && !typesOnly && ts.isStringLiteralLike(from) && from.text.startsWith(".")) {
      found.add(path.posix.join(path.posix.dirname(file), from.text).replace(/\.js$/, ".ts"));
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
  return [...found];
}

const SOURCES = readdirSync(path.join(REPO_ROOT, "src"), { recursive: true })
  .map((name) => `src/${name.split(path.sep).join("/")}`)
  .filter((file) => file.endsWith(".ts"))
  .sort()
  .map((file) => ({ file, imports: importsOf(file, readFileSync(path.join(REPO_ROOT, file), "utf8")) }));

/** The modules that mask. */
const MASKING = /^src\/(?:mask[^/]*|mask\/.+|redact)\.ts$/;

/** The files the list does not hold though a `security` module imports them or they import the masking, each with the reason. */
function unlisted(rules) {
  const classOf = (file) => listedPaths([file], rules)[0]?.cls;
  const missing = {};
  const add = (file, why) => {
    if (!classOf(file)) (missing[file] ??= []).push(why);
  };
  for (const { file, imports } of SOURCES) {
    if (classOf(file) === "security") for (const imported of imports) add(imported, `imported by ${file}`);
    for (const imported of imports) if (MASKING.test(imported)) add(file, `imports ${imported}`);
  }
  return missing;
}

test("FIX-137: every file that a security module of src/ imports, and every module that imports the masking, is in review-paths.txt, or is named here with the reason why not", () => {
  const missing = unlisted(readReviewPaths(REPO_ROOT));
  const unnamed = Object.fromEntries(Object.entries(missing).filter(([file]) => !Object.hasOwn(NO_REVIEW_PATH, file)));
  assert.deepEqual(unnamed, {}, `add to ${PATHS_FILE}: ${JSON.stringify(unnamed)}`);
  for (const file of Object.keys(NO_REVIEW_PATH)) assert.ok(missing[file], `${file} needs no exception any more: drop it from NO_REVIEW_PATH`);
});

test("FIX-137: without their lines, a part of the masking, the history's keys, a data file and a module that masks are each found", () => {
  const without = parseReviewPaths(
    PATHS.replace("src/mask*.ts ", "src/mask.ts ")
      .split("\n")
      .filter((line) => !/^src\/(keys\.ts|masking\.json|knowledge\/\{grep,view,domains\}\.ts) /.test(line))
      .join("\n"),
  );
  const missing = unlisted(without);
  assert.ok(missing["src/mask-broken.ts"].includes("imported by src/mask.ts"));
  assert.ok(missing["src/keys.ts"].includes("imported by src/history.ts"));
  assert.ok(missing["src/masking.json"].includes("imported by src/mask.ts"));
  assert.deepEqual(missing["src/knowledge/grep.ts"], ["imports src/mask.ts"]);
});

test("FIX-137: importsOf reads the forms of import an ES module has, and no import of types alone", () => {
  const forms = {
    'import { a } from "./x.js";': ["src/a/x.ts"],
    "import { a } from './x.js';": ["src/a/x.ts"],
    'import {\n  a, // the key; never "printed"\n  b,\n} from "../x.js";': ["src/x.ts"],
    'import "./x.js";': ["src/a/x.ts"],
    'import x, { type Y } from "./x.js";': ["src/a/x.ts"],
    'import data from "../x.json" with { type: "json" };': ["src/x.json"],
    'export { a } from "./x.js";\nexport * from "./y.js";': ["src/a/x.ts", "src/a/y.ts"],
    'const x = async () => (await import(/* late */ "./x.js")).a;': ["src/a/x.ts"],
    "const x = import(`./x.js`);": ["src/a/x.ts"],
    'import type { A } from "./x.js";\nexport type { B } from "./y.js";\nlet c: import("./z.js").C;': [],
    'import fs from "node:fs";\n// import { a } from "./x.js";\nconst text = \'import { a } from "./x.js";\';': [],
  };
  for (const [text, want] of Object.entries(forms)) assert.deepEqual(importsOf("src/a/m.ts", text), want, text);
});
