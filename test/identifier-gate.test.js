// The identifier gate (B-504; OD-04, OD-27): the hashed deny-list, the host patterns and their
// baseline, over the tree and the generator's output. Every entry planted here is an invented word
// held by a temporary list; the real list lives outside the repository (AI4SNOW_DENYLIST). Planted
// hosts are assembled at run time, so this file passes the gate itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { denyListMatcher } from "./support/fixture-guard.mjs";
import { tempDir } from "./support/tmp.mjs";
import { workflowJobs } from "./support/workflows.mjs";
import {
  GateError,
  REPO_ROOT,
  SNAPSHOT_PREFIX,
  createMatcher,
  defaultRange,
  formatHistoryHit,
  formatHit,
  formatRefusedCommit,
  formatStale,
  formatStaleCommit,
  hashList,
  hostTokens,
  listTreeFiles,
  loadDenyList,
  main,
  normalise,
  parseList,
  prefilterValue,
  readBaseline,
  runGate,
  scanHistory,
} from "../scripts/identifier-gate.mjs";

const ENTRY = "Zorbquix";
const PHRASE = "Halvenor Trestle";
const PLANTED = /zorbquix|halvenor|trestle/i;
const host = (name, domain = "service-now.com") => `${name}.${domain}`;
/** A host with `slashes` backslashes before each dot, as a regular expression or an escaped string writes it. */
const escaped = (name, slashes = 1) => [name, "service-now", "com"].join(`${"\\".repeat(slashes)}.`);
const listOf = (...entries) => hashList(entries.join("\n")).list;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** A temporary git repository holding `files` (untracked until a test adds them). */
function repo(files) {
  const root = tempDir("ai4snow-gate-");
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  return root;
}

/** Runs git in `root` with a fixed identity and no signing; returns its output. */
function gitIn(root, ...args) {
  const identity = ["-c", "user.name=Gate Test", "-c", "user.email=gate@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"];
  return execFileSync("git", [...identity, ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

/** The hit lines of the gate's output, without its summary line. */
const hitLines = (out) => out.split("\n").filter((line) => line !== "" && !/: (?:history(?: range)? )?(?:passed|FAILED): /.test(line));

/** A folder outside every scanned tree, for lists and baselines. */
function outside(files) {
  const dir = tempDir("ai4snow-gate-list-");
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), content);
  return dir;
}

async function cli(argv, { env = {}, stdin = "" } = {}) {
  let out = "";
  let err = "";
  const code = await main(argv, { stdout: { write: (s) => (out += s) }, stderr: { write: (s) => (err += s) }, env, readStdin: () => stdin });
  return { code, out, err };
}

test("normalise: NFKC, case folding and one space for every run of characters outside [a-z0-9]", () => {
  assert.equal(normalise("ACME_Widgets--Corp."), "acme widgets corp ");
  assert.equal(normalise("ＡＣＭＥ ﬁle Ⅻ"), "acme file xii");
  assert.equal(normalise("docs/x-y.md"), "docs x y md");
  assert.equal(normalise("tab\there\nnext\r\nline"), "tab here next line");
  // Letters outside a-z after NFKC are separators: list an accented name in both spellings.
  assert.equal(normalise("Straße Café"), "stra e caf ");
});

test("hash: a salt line, then per entry its salted HMAC pair (normalised length, HMAC-SHA256 keyed by the salt) and prefilter value, in input order", async () => {
  const stdin = `# comments and blank lines are skipped\n${ENTRY}\n\n  ${PHRASE}  \nwxyz\n`;
  const first = await cli(["hash"], { stdin });
  assert.equal(first.code, 0, first.err);
  const [head, ...lines] = first.out.trimEnd().split("\n");
  assert.match(head, /^ai4snow-denylist-v1 [0-9a-f]{64}$/);
  const salt = head.split(" ")[1];
  const hmac = (entry) => createHmac("sha256", Buffer.from(salt, "hex")).update(entry).digest("hex");
  const line = (entry) => `${entry.length} ${prefilterValue(salt, entry).toString(16).padStart(4, "0")} ${hmac(entry)}`;
  assert.deepEqual(lines, [line("zorbquix"), line("halvenor trestle"), line("wxyz")]);
  assert.deepEqual(
    parseList(first.out).entries.map((e) => e.number),
    [1, 2, 3],
  );
  assert.match(first.err, /entry 3 is shorter than 5 characters/);
  assert.match(first.err, /entry 2 has several words/);
  assert.match(first.err, /3 entries hashed/);
  for (const text of [first.out, first.err]) assert.ok(!PLANTED.test(text) && !/wxyz/.test(text), "hash prints no entry");
  const second = await cli(["hash"], { stdin });
  assert.notEqual(second.out.split("\n")[0], head, "every list gets its own salt");
});

test("hash refuses an entry shorter than 3 characters after normalisation, naming its number only", async () => {
  const { code, out, err } = await cli(["hash"], { stdin: `${ENTRY}\nq w\nqw\n!!!\n` });
  assert.equal(code, 64);
  assert.equal(out, "", "no list is printed");
  assert.match(err, /entry 3 normalises to 2 character\(s\)/);
  assert.match(err, /entry 4 normalises to 0 character\(s\)/);
  assert.doesNotMatch(err, /entry [12] /);
  assert.ok(!PLANTED.test(err) && !/\bqw\b/.test(err));
  assert.equal((await cli(["hash"], { stdin: "\n# nothing\n" })).code, 64);
});

test("the matcher checks every window of each listed length: longer words, camel-case joins, case, punctuation, line breaks, escapes", () => {
  const matcher = createMatcher(listOf(ENTRY, PHRASE));
  const found = (text) => matcher.scan(text).map(({ line, entry }) => `${line}:${entry}`);
  assert.deepEqual(found("prepared by zorbquix."), ["1:1"]);
  assert.deepEqual(found("loadZorbquixConfig"), ["1:1"]);
  assert.deepEqual(found("ＺＯＲＢＱＵＩＸ"), ["1:1"]);
  assert.deepEqual(found("a\nb\nxzorbquixzorbquix"), ["3:1"], "the line where it starts, once per line and entry");
  ["HALVENOR-TRESTLE", "halvenor_trestle", "Halvenor.Trestle", "halvenor  --  trestle", "(Halvenor)Trestle"].forEach((variant, i) =>
    assert.deepEqual(found(variant), ["1:2"], `variant ${i}`),
  );
  assert.deepEqual(found("one\nHalvenor\n  Trestle"), ["2:2"], "across a line break");
  ["Halvenor\\nTrestle", "Halvenor&nbsp;Trestle", "Halvenor&#32;Trestle", "Halvenor%20Trestle", "Zorb\\u0071uix", "Zorb\\x71uix"].forEach((encoded, i) =>
    assert.deepEqual(found(encoded), [i < 4 ? "1:2" : "1:1"], `encoding ${i}`),
  );
  // Not matched: a split token, a multi-word entry with its words joined (list the joined form too), less text.
  assert.deepEqual(found("zorb quix"), []);
  assert.deepEqual(found("HalvenorTrestle"), []);
  assert.deepEqual(found("zorbqui"), []);
  assert.deepEqual(found(""), []);
});

test("a prefilter hit counts only when the salted HMAC matches", () => {
  const list = listOf(ENTRY);
  const { salt } = parseList(list);
  const target = prefilterValue(salt, "zorbquix");
  let collision;
  for (let i = 0; !collision; i++) {
    const candidate = i.toString(36).padStart(8, "a");
    if (candidate !== "zorbquix" && prefilterValue(salt, candidate) === target) collision = candidate;
  }
  assert.deepEqual(createMatcher(list).scan(`x ${collision} y`), []);
});

test("the matcher agrees with normalise() on random text", () => {
  const matcher = createMatcher(listOf("ab ba", "bab"));
  const alphabet = ["a", "b", "A", "B", " ", "-", "\n", "Ａ", "é", "_"];
  let seed = 1;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
  for (let i = 0; i < 3000; i++) {
    const text = Array.from({ length: 1 + Math.floor(next() * 14) }, () => alphabet[Math.floor(next() * alphabet.length)]).join("");
    const normalised = normalise(text);
    const expected = [normalised.includes("ab ba") ? 1 : 0, normalised.includes("bab") ? 2 : 0].filter(Boolean);
    assert.deepEqual([...new Set(matcher.scan(text).map((hit) => hit.entry))].sort(), expected, `random text ${i}`);
  }
});

test("a planted entry is found in content, a file name, a longer token, case and punctuation variants, a fixture, a golden file, an eval task and the corpus; the output never shows it", async () => {
  const fixture = [
    "{",
    '  "request": { "method": "GET", "path": "/x.do" },',
    `  "response": { "status": 200, "headers": {}, "body": "<b>${PHRASE.replace(" ", "&nbsp;")}</b>\\n" }`,
    "}",
    "",
  ].join("\n");
  const root = repo({
    "docs/notes.md": `# Notes\n\nPrepared by ${ENTRY}.\n`,
    [`docs/${ENTRY.toLowerCase()}-plan.md`]: "nothing here\n",
    "docs/variants.md": `one\n${PHRASE.toUpperCase().replace(" ", "-")}\n${PHRASE.replace(" ", "_")}\n${PHRASE.replace(" ", "\n  ")}\n`,
    "src/tool.ts": `export const load${ENTRY}Config = 1;\n`,
    "test/fixtures/synthetic/planted/02-form.json": fixture,
    "test/golden/planted.js": `// ai-4-snow\nvar a = 1; // ${ENTRY.toUpperCase()}\n`,
    "eval/tasks/t99-planted.json": `{ "id": "T99", "prompt": "Ask ${PHRASE.toLowerCase()} first" }\n`,
    "test/analyzer/corpus/planted.js": `var owner = "${ENTRY}";\n`,
    [`assets/${ENTRY}.bin`]: Buffer.from([0, 1, 2]),
    "assets/blob.bin": Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(ENTRY)]),
    ".gitignore": "ignored/\n",
    "ignored/out.txt": `${ENTRY}\n`,
  });
  execFileSync("git", ["add", "docs", "src"], { cwd: root, stdio: "ignore" });
  const dir = outside({ "list.txt": listOf(ENTRY, PHRASE), "baseline.json": '{ "hits": [] }\n' });
  const { code, out, err } = await cli(["--root", root, "--no-snapshot", "--baseline", path.join(dir, "baseline.json")], {
    env: { AI4SNOW_DENYLIST: path.join(dir, "list.txt") },
  });
  assert.equal(code, 1);
  assert.deepEqual(
    out.split("\n").filter((line) => line.includes("deny-list entry")),
    [
      "assets/<withheld> (file name): deny-list entry 1",
      "docs/notes.md:3: deny-list entry 1",
      "docs/variants.md:2: deny-list entry 2",
      "docs/variants.md:3: deny-list entry 2",
      "docs/variants.md:4: deny-list entry 2",
      "docs/<withheld> (file name): deny-list entry 1",
      "eval/tasks/t99-planted.json:1: deny-list entry 2",
      "src/tool.ts:1: deny-list entry 1",
      "test/analyzer/corpus/planted.js:1: deny-list entry 1",
      "test/fixtures/synthetic/planted/02-form.json:3: deny-list entry 2",
      "test/golden/planted.js:2: deny-list entry 1",
    ].map((line) => `identifier gate: ${line}`),
  );
  assert.match(out, /FAILED: 11 hit\(s\).*, 2 binary\).*deny-list: 2 entries/);
  assert.deepEqual(createMatcher(listOf(ENTRY, PHRASE)).scan(out + err), [], "no output line holds a planted entry");
  assert.ok(!PLANTED.test(out + err));
});

test("a planted entry is found in the generator output at its smallest scale", async () => {
  const { REFERENCE, generateExtracted } = await import("../scripts/gen-snapshot.mjs");
  const { MIN_TABLES } = await import("../build/knowledge/store.js");
  // A camel-case script include name that only the generator writes.
  const name = generateExtracted({ seed: 1, scale: MIN_TABLES / REFERENCE.tables })
    .datasets.script_includes[0][1].split(".")
    .pop();
  const result = await runGate({ root: repo({}), matcher: createMatcher(listOf(name)), baseline: [], snapshot: true });
  assert.ok(result.snapshotFiles > 10, `${result.snapshotFiles} generator files`);
  const files = result.hits.map((hit) => hit.file);
  assert.ok(files.length > 0 && files.every((file) => file.startsWith(`${SNAPSHOT_PREFIX}/knowledge/synthetic/`)), files.join(", "));
  assert.ok(files.some((file) => file.endsWith("/script_includes.tsv")));
});

test("host patterns: placeholders, public web hosts and the tests' synthetic hosts pass; any other ServiceNow host fails, in content and file names", async () => {
  const allowed = [
    "https://example.service-now.com/x",
    "example-prod.service-now.com",
    "acme-dev.service-now.com",
    "eu.acme.service-now.com",
    "dev00000.service-now.com",
    "https://docs.servicenow.com/",
    "www.servicenow.com",
    "x.servicenowservices.com",
    "prod1.service-now.com",
    "`${name}1.service-now.com`",
    "<instance>.service-now.com",
    "servicenow.com",
  ];
  const root = repo({
    "docs/ok.md": `${allowed.join("\n")}\n`,
    "docs/bad.md": `one\nsee https://${host("qq-planted")}/nav_to.do\n${host("QQ-PLANTED", "SERVICENOWSERVICES.COM")}\nhttps:\\/\\/${host("qq-planted")}\n`,
    [`docs/${host("qq-planted")}.txt`]: "x\n",
  });
  const result = await runGate({ root, baseline: [], snapshot: false });
  assert.deepEqual(
    result.hits.map((hit) => formatHit(hit)),
    [
      "docs/bad.md:2: host rule servicenow-host (not allow-listed in scripts/identifier-patterns.json)",
      "docs/bad.md:3: host rule servicenow-host (not allow-listed in scripts/identifier-patterns.json)",
      "docs/bad.md:4: host rule servicenow-host (not allow-listed in scripts/identifier-patterns.json)",
      "docs/<withheld> (file name): host rule servicenow-host (not allow-listed in scripts/identifier-patterns.json)",
    ],
  );
});

test("host patterns see escaped dots (regular-expression literals, escaped strings, JSON patterns); a backslash before a host never hides it, and drops only an escape letter", async () => {
  const root = repo({
    "src/allowed.js": [
      "/^dev1\\.service-now\\.com/",
      'new RegExp("acme-dev\\\\.service-now\\\\.com")',
      "/\\bdev1\\.service-now\\.com/",
      '"\\nexample.service-now.com"',
      "",
    ].join("\n"),
    "src/planted.js": [
      `const a = /${escaped("qqprod")}/;`,
      `const b = new RegExp("${escaped("qqprod", 2)}");`,
      `const c = /\\s${escaped("qqprod")}/;`,
      "",
    ].join("\n"),
    "eval/tasks/planted.json": `{ "id": "T98", "pattern": "${escaped("qqprod", 2)}" }\n`,
    // After a backslash only an escape letter (`\\b`, `\\s`, `\\n`, …) may be dropped: `\\p` stays, so `pacme…` is not `acme…`.
    "docs/paths.md": `Recorded into C:\\recordings\\${host("qqprod")}\\01.json\nand into C:\\recordings\\${host("pacmecorp")}\\01.json\n`,
  });
  const result = await runGate({ root, baseline: [], snapshot: false });
  assert.deepEqual(
    result.hits.map((hit) => `${hit.file}:${hit.line} ${hit.rule}`),
    ["docs/paths.md:1", "docs/paths.md:2", "eval/tasks/planted.json:1", "src/planted.js:1", "src/planted.js:2", "src/planted.js:3"].map(
      (where) => `${where} servicenow-host`,
    ),
  );
});

test("every suffix of a host's labels and every single label is looked up as an exact token, in content, file names and history", async () => {
  assert.deepEqual(hostTokens("eu.acme.service-now.com"), [
    "eu.acme.service-now.com",
    "acme.service-now.com",
    "service-now.com",
    "com",
    "eu",
    "acme",
    "service-now",
  ]);
  // A test double with the window scan switched off: only the exact host lookups can hit.
  const exactOnly = { ...createMatcher(listOf(host("qqcust-dev"), "Qqcust")), scan: () => [] };
  const root = repo({
    "docs/a.md": `one\nsee https://a.b.${host("qqcust-dev")}/nav_to.do\nand /${escaped("QQCUST")}/\nnot a.${host("qqcust-devx")} nor ${host("xqqcust")}\n`,
    [`docs/${host("qqcust")}.md`]: "x\n",
  });
  const result = await runGate({ root, matcher: exactOnly, baseline: [], snapshot: false });
  assert.deepEqual(
    result.hits.filter((hit) => hit.entry !== undefined).map((hit) => `${hit.file}:${hit.line} entry ${hit.entry}`),
    ["docs/a.md:2 entry 1", "docs/a.md:3 entry 2", `docs/${host("qqcust")}.md:0 entry 2`],
  );
  gitIn(root, "commit", "-q", "--allow-empty", "-m", `Deploy to a.b.${host("qqcust-dev")}`);
  const sha = gitIn(root, "rev-parse", "--short", "HEAD");
  assert.ok(scanHistory({ root, matcher: exactOnly }).hits.some((hit) => hit.where === `commit ${sha}` && hit.entry === 1));
});

test("history: a planted entry in a commit message, a ref name and a tag message, and a host in a commit message, found by short sha or ref position, never shown", async () => {
  const root = repo({ "a.txt": "x\n" });
  gitIn(root, "add", "a.txt");
  gitIn(root, "commit", "-q", "-m", "Initial commit");
  gitIn(root, "commit", "-q", "--allow-empty", "-m", `Fix the importer\n\nAsked by ${PHRASE.toUpperCase().replace(" ", "_")}.`);
  const phraseCommit = gitIn(root, "rev-parse", "--short", "HEAD");
  gitIn(root, "commit", "-q", "--allow-empty", "-m", `Point the smoke test at ${host("qqprod")}`);
  const hostCommit = gitIn(root, "rev-parse", "--short", "HEAD");
  const branch = `wp/${ENTRY.toLowerCase()}-fix`;
  gitIn(root, "branch", branch);
  gitIn(root, "tag", "-a", "v0.0.1", "-m", `Built for load${ENTRY}Data`);
  gitIn(root, "commit", "-q", "--allow-empty", "-m", "A clean message");
  const refs = gitIn(root, "for-each-ref", "--format=%(refname)").split("\n");
  const position = (ref) => refs.indexOf(ref) + 1;
  const dir = outside({ "list.txt": listOf(ENTRY, PHRASE), "baseline.json": '{ "hits": [], "commits": [] }\n' });
  const env = { AI4SNOW_DENYLIST: path.join(dir, "list.txt") };
  const empty = ["--baseline", path.join(dir, "baseline.json")];

  const { code, out, err } = await cli(["--history", "--root", root, ...empty], { env });
  assert.equal(code, 1);
  assert.deepEqual(
    out
      .split("\n")
      .filter((line) => line !== "" && !line.includes("history FAILED"))
      .sort(),
    [
      `commit ${phraseCommit}: deny-list entry 2`,
      `commit ${hostCommit}: host rule servicenow-host (not allow-listed in scripts/identifier-patterns.json)`,
      `ref ${position(`refs/heads/${branch}`)}: deny-list entry 1`,
      `ref ${position("refs/tags/v0.0.1")} (tag message): deny-list entry 1`,
    ]
      .map((line) => `identifier gate: ${line}`)
      .sort(),
  );
  assert.match(
    out,
    /history FAILED: 4 hit\(s\), 0 warning\(s\); baseline: 0 accepted, 0 stale, 0 refused; 4 commits and 3 refs in \d+ ms; deny-list: 2 entries/,
  );
  assert.deepEqual(createMatcher(listOf(ENTRY, PHRASE)).scan(out + err), [], "no output line holds a planted entry");
  assert.ok(!PLANTED.test(out + err) && !out.includes("qqprod"));

  const clean = repo({ "a.txt": "x\n" });
  gitIn(clean, "add", "a.txt");
  gitIn(clean, "commit", "-q", "-m", "Initial commit");
  const passed = await cli(["--history", "--root", clean, ...empty], { env });
  assert.equal(passed.code, 0, passed.out);
  assert.match(passed.out, /history passed: 0 hit\(s\), 0 warning\(s\); baseline: 0 accepted, 0 stale, 0 refused; 1 commits and 1 refs/);

  // A shallow clone hides commits: the history scan refuses it.
  const shallow = tempDir("ai4snow-gate-shallow-");
  execFileSync("git", ["clone", "-q", "--depth", "1", pathToFileURL(root).href, shallow], { stdio: "ignore" });
  const refused = await cli(["--history", "--root", shallow, ...empty], { env });
  assert.equal(refused.code, 1);
  assert.match(refused.err, /the history scan needs every commit, and this clone is shallow/);
});

test("history range: a planted host in a commit message fails, naming only the short sha; a baseline entry for a commit of the range fails too; the branch's name counts", async () => {
  const root = repo({ "a.txt": "x\n" });
  gitIn(root, "add", "a.txt");
  gitIn(root, "commit", "-q", "-m", "Initial commit");
  gitIn(root, "branch", "base");
  gitIn(root, "commit", "-q", "--allow-empty", "-m", `Point the smoke test at ${host("qqprod")}`);
  const planted = gitIn(root, "rev-parse", "HEAD");
  const short = gitIn(root, "rev-parse", "--short", "HEAD");
  gitIn(root, "commit", "-q", "--allow-empty", "-m", "A clean message");
  const baselines = outside({
    "empty.json": '{ "hits": [], "commits": [] }\n',
    "planted.json": JSON.stringify({ hits: [], commits: [{ sha: planted }] }),
    "elsewhere.json": JSON.stringify({ hits: [], commits: [{ sha: "0".repeat(40) }] }),
  });
  const range = (baseline) => cli(["--history", "--range", "base..HEAD", "--root", root, "--baseline", path.join(baselines, baseline)]);
  const hit = `identifier gate: commit ${short}: host rule servicenow-host (not allow-listed in scripts/identifier-patterns.json)`;

  const failed = await range("empty.json");
  assert.equal(failed.code, 1);
  assert.deepEqual(hitLines(failed.out), [hit]);
  assert.match(failed.out, /history range FAILED: 1 hit\(s\), 0 warning\(s\); baseline: 0 accepted, 0 stale, 0 refused; 2 commits and 0 refs/);
  assert.ok(!failed.out.includes(planted) && !failed.out.includes("qqprod"), "only the short sha, never the full sha or the text");

  // A range never accepts: the branch's commits can still be reworded.
  const refused = await range("planted.json");
  assert.equal(refused.code, 1);
  assert.deepEqual(hitLines(refused.out), [hit, `identifier gate: ${formatRefusedCommit({ sha: planted })}`]);
  assert.match(refused.out, /commits of this branch cannot be baselined: reword them/);
  assert.match(refused.out, /baseline: 0 accepted, 0 stale, 1 refused/);
  assert.deepEqual(hitLines((await range("elsewhere.json")).out), [hit], "an entry outside the range is not the range's to judge");

  gitIn(root, "checkout", "-q", "-b", `wp/${host("qqbranch")}`);
  const branch = await range("empty.json");
  assert.deepEqual(hitLines(branch.out), [hit, "identifier gate: branch: host rule servicenow-host (not allow-listed in scripts/identifier-patterns.json)"]);
  assert.ok(!branch.out.includes("qqbranch"));
});

test("history range on a detached HEAD, as CI checks out a pull request's test merge: the range's messages count, and there is no branch name to check", async () => {
  const root = repo({ "a.txt": "x\n" });
  gitIn(root, "add", "a.txt");
  gitIn(root, "commit", "-q", "-m", "Initial commit");
  gitIn(root, "branch", "base");
  gitIn(root, "checkout", "-q", "-b", `wp/${host("qqbranch")}`);
  gitIn(root, "commit", "-q", "--allow-empty", "-m", `Point the smoke test at ${host("qqprod")}`);
  const short = gitIn(root, "rev-parse", "--short", "HEAD");
  gitIn(root, "checkout", "-q", "--detach", gitIn(root, "commit-tree", "HEAD^{tree}", "-p", "base", "-p", "HEAD", "-m", "Merge the branch into base"));
  const baselines = outside({ "empty.json": '{ "hits": [], "commits": [] }\n' });
  const range = (rev) => cli(["--history", "--range", rev, "--root", root, "--baseline", path.join(baselines, "empty.json")]);

  const failed = await range("base..HEAD");
  assert.equal(failed.code, 1, failed.err);
  assert.deepEqual(hitLines(failed.out), [
    `identifier gate: commit ${short}: host rule servicenow-host (not allow-listed in scripts/identifier-patterns.json)`,
  ]);
  assert.match(failed.out, /history range FAILED: 1 hit\(s\), 0 warning\(s\); baseline: 0 accepted, 0 stale, 0 refused; 2 commits and 0 refs/);
  assert.ok(!failed.out.includes("qqbranch") && !failed.out.includes("qqprod"), "the branch's name is not the checkout's");
  const merge = await range("HEAD^2..HEAD");
  assert.equal(merge.code, 0, merge.out + merge.err);
  assert.match(merge.out, /history range passed: 0 hit\(s\), 0 warning\(s\); baseline: 0 accepted, 0 stale, 0 refused; 1 commits and 0 refs/);
});

test("history range on main: HEAD at refs/remotes/origin/main or behind it is an empty range, which passes, as CI's step does on a run on main", async () => {
  const root = repo({ "a.txt": "x\n" });
  gitIn(root, "add", "a.txt");
  gitIn(root, "commit", "-q", "-m", `Point the smoke test at ${host("qqprod")}`);
  gitIn(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  const baselines = outside({ "empty.json": '{ "hits": [], "commits": [] }\n' });
  const range = () => cli(["--history", "--range", "refs/remotes/origin/main..HEAD", "--root", root, "--baseline", path.join(baselines, "empty.json")]);
  const empty = /history range passed: 0 hit\(s\), 0 warning\(s\); baseline: 0 accepted, 0 stale, 0 refused; 0 commits and 0 refs/;

  const at = await range();
  assert.equal(at.code, 0, at.out + at.err);
  assert.match(at.out, empty);
  gitIn(root, "update-ref", "refs/remotes/origin/main", gitIn(root, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", `Point it at ${host("qqnewer")}`));
  const behind = await range();
  assert.equal(behind.code, 0, behind.out + behind.err);
  assert.match(behind.out, empty);
});

test("full history: a baselined commit's message is accepted, its note never; an entry whose commit is gone is stale, and one whose message no longer hits is stale with the deny-list; --print-baseline lists message hits", async () => {
  const root = repo({ "a.txt": "x\n" });
  gitIn(root, "add", "a.txt");
  gitIn(root, "commit", "-q", "-m", "Initial commit");
  gitIn(root, "commit", "-q", "--allow-empty", "-m", `Point the smoke test at ${host("qqprod")}`);
  const planted = gitIn(root, "rev-parse", "HEAD");
  const short = gitIn(root, "rev-parse", "--short", "HEAD");
  gitIn(root, "commit", "-q", "--allow-empty", "-m", "A clean message");
  const clean = gitIn(root, "rev-parse", "HEAD");
  const baselines = outside({
    "empty.json": '{ "hits": [], "commits": [] }\n',
    "planted.json": JSON.stringify({ hits: [], commits: [{ sha: planted }] }),
    "clean.json": JSON.stringify({ hits: [], commits: [{ sha: planted }, { sha: clean }] }),
    "missing.json": JSON.stringify({ hits: [], commits: [{ sha: planted }, { sha: "0".repeat(40) }] }),
    "list.txt": listOf(ENTRY),
  });
  const full = (baseline, ...args) => cli(["--history", ...args, "--root", root, "--baseline", path.join(baselines, baseline)]);
  const withList = { env: { AI4SNOW_DENYLIST: path.join(baselines, "list.txt") } };
  const rule = "host rule servicenow-host (not allow-listed in scripts/identifier-patterns.json)";

  assert.deepEqual(hitLines((await full("empty.json")).out), [`identifier gate: commit ${short}: ${rule}`]);
  const accepted = await full("planted.json");
  assert.equal(accepted.code, 0, accepted.out);
  assert.match(accepted.out, /history passed: 0 hit\(s\), 0 warning\(s\); baseline: 1 accepted, 0 stale, 0 refused/);

  // A note can be added or edited later without changing the sha: it is never accepted.
  gitIn(root, "notes", "add", "-m", `Deployed to ${host("qqnote")}`, planted);
  const noted = await full("planted.json");
  assert.equal(noted.code, 1);
  assert.deepEqual(hitLines(noted.out), [`identifier gate: commit ${short} (note): ${rule}`]);
  assert.ok(!noted.out.includes("qqnote"));
  gitIn(root, "notes", "remove", planted);

  const stale = await cli(["--history", "--root", root, "--baseline", path.join(baselines, "clean.json")], withList);
  assert.equal(stale.code, 1);
  assert.deepEqual(hitLines(stale.out), [`identifier gate: ${formatStaleCommit({ sha: clean })}`]);
  // Without the deny-list the hashed part cannot be judged: a commit still in the history is not stale.
  const unjudged = await full("clean.json");
  assert.equal(unjudged.code, 0, unjudged.out);
  assert.match(unjudged.out, /history passed: 0 hit\(s\), 0 warning\(s\); baseline: 1 accepted, 0 stale, 0 refused/);
  const missing = await full("missing.json");
  assert.equal(missing.code, 1);
  assert.deepEqual(hitLines(missing.out), [`identifier gate: ${formatStaleCommit({ sha: "0".repeat(40) })}`]);
  assert.match(missing.out, /: remove it from the commits of scripts\/identifier-baseline\.json/);
  const missingWithList = await cli(["--history", "--root", root, "--baseline", path.join(baselines, "missing.json")], withList);
  assert.equal(missingWithList.code, 1);
  assert.deepEqual(hitLines(missingWithList.out), [`identifier gate: ${formatStaleCommit({ sha: "0".repeat(40) })}`]);

  gitIn(root, "notes", "add", "-m", `Deployed to ${host("qqnote")}`, clean);
  const printed = await full("empty.json", "--print-baseline");
  assert.equal(printed.code, 0);
  assert.equal(printed.out, `[\n  { "sha": "${planted}" }\n]\n`, "message hits only: a note is never baselined");
  assert.deepEqual(JSON.parse(printed.out), [{ sha: planted }]);
  assert.match(printed.err, /1 commit\(s\) whose message hits.*; 1 other hit\(s\), which no baseline accepts/);
  assert.ok(!/qqprod|qqnote/.test(printed.out + printed.err));
  assert.equal((await full("empty.json", "--print-baseline", "--range", "HEAD~1..HEAD")).code, 64, "the baseline serves the full scan only");
});

test("full history: an entry for a message only the deny-list matches is accepted with the list and not stale without it", async () => {
  const root = repo({ "a.txt": "x\n" });
  gitIn(root, "add", "a.txt");
  gitIn(root, "commit", "-q", "-m", "Initial commit");
  gitIn(root, "commit", "-q", "--allow-empty", "-m", `Fix the importer\n\nAsked by ${PHRASE.toUpperCase().replace(" ", "_")}.`);
  const listed = gitIn(root, "rev-parse", "HEAD");
  const dir = outside({ "list.txt": listOf(ENTRY, PHRASE), "listed.json": JSON.stringify({ hits: [], commits: [{ sha: listed }] }) });
  const full = (env) => cli(["--history", "--root", root, "--baseline", path.join(dir, "listed.json")], { env });

  const judged = await full({ AI4SNOW_DENYLIST: path.join(dir, "list.txt") });
  assert.equal(judged.code, 0, judged.out);
  assert.match(judged.out, /history passed: 0 hit\(s\), 0 warning\(s\); baseline: 1 accepted, 0 stale, 0 refused/);
  const unjudged = await full({});
  assert.equal(unjudged.code, 0, unjudged.out);
  assert.match(unjudged.out, /history passed: 0 hit\(s\), 0 warning\(s\); baseline: 0 accepted, 0 stale, 0 refused/);
  assert.deepEqual(
    createMatcher(listOf(ENTRY, PHRASE)).scan(judged.out + judged.err + unjudged.out + unjudged.err),
    [],
    "no output line holds a planted entry",
  );
});

test("full history: a commit only reachable from pull-request refs is a warning naming its short sha, and its baseline entry is stale; on a branch it fails", async () => {
  const root = repo({ "a.txt": "x\n" });
  gitIn(root, "add", "a.txt");
  gitIn(root, "commit", "-q", "-m", "Initial commit");
  const fork = gitIn(root, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", `From a fork: ${host("qqfork")}`);
  const short = gitIn(root, "rev-parse", "--short", fork);
  gitIn(root, "update-ref", "refs/remotes/pull/7", fork);
  const baselines = outside({ "empty.json": '{ "hits": [], "commits": [] }\n', "fork.json": JSON.stringify({ hits: [], commits: [{ sha: fork }] }) });
  const baseline = path.join(baselines, "empty.json");
  const rule = "host rule servicenow-host (not allow-listed in scripts/identifier-patterns.json)";

  // An entry for a commit only pull-request refs reach accepts nothing: it is stale, list or none.
  const pullEntry = await cli(["--history", "--root", root, "--baseline", path.join(baselines, "fork.json")]);
  assert.equal(pullEntry.code, 1, pullEntry.out);
  assert.ok(hitLines(pullEntry.out).includes(`identifier gate: ${formatStaleCommit({ sha: fork })}`), pullEntry.out);

  const warned = await cli(["--history", "--root", root, "--baseline", baseline]);
  assert.equal(warned.code, 0, warned.out);
  assert.deepEqual(hitLines(warned.out), [`identifier gate: warning (pull-request refs only): commit ${short}: ${rule}`]);
  assert.match(warned.out, /history passed: 0 hit\(s\), 1 warning\(s\)/);
  assert.ok(!warned.out.includes("qqfork") && !warned.out.includes(fork));

  gitIn(root, "branch", "feature", fork);
  const failed = await cli(["--history", "--root", root, "--baseline", baseline]);
  assert.equal(failed.code, 1);
  assert.deepEqual(hitLines(failed.out), [`identifier gate: commit ${short}: ${rule}`]);
});

test("npm test's range is refs/remotes/origin/main..HEAD, which a tag or branch named origin/main cannot shadow; none on an unborn HEAD or without that ref", () => {
  const root = repo({ "a.txt": "x\n" });
  assert.equal(defaultRange(root), null, "an unborn HEAD");
  gitIn(root, "add", "a.txt");
  gitIn(root, "commit", "-q", "-m", "Initial commit");
  assert.equal(defaultRange(root), null, "no remote-tracking ref");
  gitIn(root, "tag", "origin/main");
  gitIn(root, "branch", "origin/main");
  assert.equal(defaultRange(root), null, "a tag or branch named origin/main is not the remote-tracking ref");
  gitIn(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  assert.equal(defaultRange(root), "refs/remotes/origin/main..HEAD");

  gitIn(root, "commit", "-q", "--allow-empty", "-m", `Point the smoke test at ${host("qqprod")}`);
  gitIn(root, "tag", "-f", "origin/main");
  assert.deepEqual(scanHistory({ root, range: "origin/main..HEAD" }).hits, [], "the short name resolves to the tag and hides the commit");
  assert.equal(scanHistory({ root, range: defaultRange(root) }).hits.length, 1);

  gitIn(root, "checkout", "-q", "--orphan", "fresh");
  assert.equal(defaultRange(root), null, "an orphan branch, as B-505 starts the fresh history, has no commit yet");
});

test("this branch's commits since refs/remotes/origin/main, their notes and its name pass the history range (skipped without a git work tree, a commit or that ref)", async (t) => {
  const range = defaultRange();
  if (range === null) return t.skip("no git work tree with a commit and refs/remotes/origin/main");
  // AI4SNOW_DENYLIST_REQUIRED is the tree test's to enforce, once.
  const { matcher } = loadDenyList({ env: { AI4SNOW_DENYLIST: process.env.AI4SNOW_DENYLIST } });
  const result = scanHistory({ range, matcher, baseline: readBaseline().commits });
  assert.deepEqual(result.hits.map(formatHistoryHit), []);
  assert.deepEqual(result.refused.map(formatRefusedCommit), []);
});

test("the baseline accepts a host line by path and line hash; a changed line fails again and a stale entry fails", async () => {
  const line = `see https://${host("qq-planted")}/`;
  const root = repo({ "docs/a.md": `x\n${line}\n` });
  const entry = { path: "docs/a.md", lineSha256: sha256(line) };
  const accepted = await runGate({ root, baseline: [entry], snapshot: false });
  assert.deepEqual([accepted.hits, accepted.stale, accepted.baselined], [[], [], 1]);

  writeFileSync(path.join(root, "docs/a.md"), `x\r\n${line}\r\n`);
  assert.deepEqual((await runGate({ root, baseline: [entry], snapshot: false })).hits, [], "a CRLF checkout keeps the hash");

  writeFileSync(path.join(root, "docs/a.md"), `x\n${line} (edited)\n`);
  const changed = await runGate({ root, baseline: [entry], snapshot: false });
  assert.deepEqual(
    changed.hits.map((hit) => [hit.file, hit.line]),
    [["docs/a.md", 2]],
  );
  assert.deepEqual(changed.stale, [entry]);
  assert.match(formatStale(entry), /^docs\/a\.md: baseline entry [0-9a-f]{12} matches no hit any more/);

  const dir = outside({ "baseline.json": JSON.stringify({ hits: [entry] }) });
  const { code, out } = await cli(["--root", root, "--no-snapshot", "--baseline", path.join(dir, "baseline.json")]);
  assert.equal(code, 1);
  assert.match(out, /1 hit\(s\), 0 baselined, 1 stale baseline entry/);
  assert.ok(!out.includes("qq-planted"));
});

test("the committed baseline holds paths, SHA-256 line hashes and full commit shas only, never text", () => {
  const { hits, commits } = readBaseline();
  for (const entry of hits) {
    assert.deepEqual(Object.keys(entry).sort(), ["lineSha256", "path"]);
    assert.match(entry.lineSha256, /^[0-9a-f]{64}$/);
  }
  for (const entry of commits) {
    assert.deepEqual(Object.keys(entry), ["sha"]);
    assert.match(entry.sha, /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
  }
});

test("without AI4SNOW_DENYLIST the hashed part is skipped with one notice; AI4SNOW_DENYLIST_REQUIRED=true makes a missing list fail", async () => {
  const root = repo({ "docs/a.md": "clean\n", "inside.txt": listOf(ENTRY) });
  const dir = outside({ "list.txt": listOf(ENTRY), "bad.txt": "not a list\n", "baseline.json": '{ "hits": [] }\n' });
  const run = (env) => cli(["--root", root, "--no-snapshot", "--baseline", path.join(dir, "baseline.json")], { env });

  const skipped = await run({});
  assert.equal(skipped.code, 0, skipped.out + skipped.err);
  assert.equal(skipped.err.match(/NOTICE/g)?.length, 1, skipped.err);
  assert.match(skipped.err, /hashed deny-list was NOT checked/);
  assert.match(skipped.out, /passed: .*deny-list: not checked/);

  const required = await run({ AI4SNOW_DENYLIST_REQUIRED: "true" });
  assert.equal(required.code, 1);
  assert.match(required.err, /AI4SNOW_DENYLIST_REQUIRED is true, but AI4SNOW_DENYLIST is not set/);

  for (const [file, message] of [
    [path.join(dir, "missing.txt"), /does not name a readable file/],
    [path.join(dir, "bad.txt"), /does not start with its "ai4snow-denylist-v1 <salt>" line/],
    [path.join(root, "inside.txt"), /is inside the repository/],
  ]) {
    const result = await run({ AI4SNOW_DENYLIST: file });
    assert.equal(result.code, 1);
    assert.match(result.err, message);
    assert.ok(!result.err.includes(dir) && !result.err.includes(root), "the list's path is never printed");
  }

  const checked = await run({ AI4SNOW_DENYLIST: path.join(dir, "list.txt"), AI4SNOW_DENYLIST_REQUIRED: "true" });
  assert.equal(checked.code, 0, checked.out + checked.err);
  assert.equal(checked.err, "");
  assert.match(checked.out, /passed: .*deny-list: 1 entry/);
});

test("a list that exists but cannot be read fails without printing its path", async (t) => {
  const root = repo({ "docs/a.md": "clean\n" });
  const dir = outside({ "list.txt": listOf(ENTRY), "baseline.json": '{ "hits": [] }\n' });
  mkdirSync(path.join(dir, "folder"));
  const run = (file) => cli(["--root", root, "--no-snapshot", "--baseline", path.join(dir, "baseline.json")], { env: { AI4SNOW_DENYLIST: file } });
  const unreadable = (error) => error instanceof GateError && error.message === "AI4SNOW_DENYLIST does not name a readable file";
  const assertRefused = async (file) => {
    const { code, out, err } = await run(file);
    assert.equal(code, 1);
    assert.equal(err, "identifier gate: AI4SNOW_DENYLIST does not name a readable file\n");
    assert.ok(!(out + err).includes(dir), "the list's path is never printed");
    assert.throws(() => loadDenyList({ env: { AI4SNOW_DENYLIST: file } }), unreadable);
    assert.throws(() => denyListMatcher({ AI4SNOW_DENYLIST: file }), unreadable);
  };
  await assertRefused(path.join(dir, "folder"));

  const locked = path.join(dir, "list.txt");
  chmodSync(locked, 0o000);
  t.after(() => chmodSync(locked, 0o600));
  let readable;
  try {
    readable = readFileSync(locked).length >= 0;
  } catch {
    readable = false;
  }
  await t.test("a file without read permission", { skip: readable && "this system reads a file with mode 000 (Windows, root)" }, () => assertRefused(locked));
});

test("the tree and the generator output pass the gate: host patterns with today's baseline, and the hashed deny-list when AI4SNOW_DENYLIST is set", async (t) => {
  const files = listTreeFiles(REPO_ROOT);
  for (const dir of ["docs/", "eval/tasks/", "schemas/", "scripts/", "src/", "test/fixtures/", "test/golden/", "test/analyzer/corpus/"])
    assert.ok(
      files.some((file) => file.startsWith(dir)),
      `${dir} is in the scope`,
    );

  // AI4SNOW_DENYLIST_REQUIRED=true without a list throws here, and the test fails.
  const { matcher, notice } = loadDenyList();
  const result = await runGate({ matcher });
  const context = { matcher };
  assert.ok(result.snapshotFiles > 10, `${result.snapshotFiles} generator files`);
  assert.deepEqual(
    result.hits.filter((hit) => hit.entry === undefined).map((hit) => formatHit(hit, context)),
    [],
  );
  assert.deepEqual(
    result.stale.map((entry) => formatStale(entry, context)),
    [],
  );
  if (notice) process.stderr.write(`${notice}\n`);
  await t.test("no entry of the hashed deny-list in the tree or the generator output", { skip: notice ?? false }, () => {
    assert.deepEqual(
      result.hits.filter((hit) => hit.entry !== undefined).map((hit) => formatHit(hit, context)),
      [],
    );
  });
});

test("CI writes the AI4SNOW_DENYLIST secret to a file outside the checkout in every job that runs the tests and passes AI4SNOW_DENYLIST_REQUIRED; every run checks its range, the nightly run the full history", () => {
  const workflow = (name) => readFileSync(path.join(REPO_ROOT, ".github", "workflows", name), "utf8");
  const ci = workflow("ci.yml");
  const nightly = workflow("nightly.yml");
  const testing = [];
  for (const [name, text] of [
    ["ci.yml", ci],
    ["nightly.yml", nightly],
  ]) {
    // The secret is read only into an environment variable, never in `if:` or a `run:` line.
    for (const line of text.split("\n").filter((l) => l.includes("secrets.")))
      assert.match(line, /^ +[A-Z_]+: \$\{\{ secrets\.AI4SNOW_DENYLIST( != '')? \}\}$/);
    for (const [id, job] of workflowJobs(text)) {
      const tests =
        /^ {6}- run: npm run (?:check|test:coverage:shard|\$\{\{ matrix\.script \}\})\n {8}env:\n {10}AI4SNOW_DENYLIST_REQUIRED: \$\{\{ vars\.AI4SNOW_DENYLIST_REQUIRED \}\}$/m;
      if (!/^ {6}- run: npm (?:test|run (?:check|test(?!:story$)|\$\{\{ matrix))/m.test(job)) continue;
      testing.push(`${name} ${id}`);
      assert.match(job, tests, `${name} ${id}: the tests get the switch`);
      assert.match(job, /^ {6}DENYLIST_SET: \$\{\{ secrets\.AI4SNOW_DENYLIST != '' \}\}$/m, `${name} ${id}`);
      assert.match(
        job,
        /^ {8}if: env\.DENYLIST_SET == 'true'\n {8}shell: bash\n {8}env:\n {10}DENYLIST: \$\{\{ secrets\.AI4SNOW_DENYLIST \}\}$/m,
        `${name} ${id}`,
      );
      assert.match(job, /^ {10}printf '%s\\n' "\$DENYLIST" > "\$RUNNER_TEMP\/ai4snow-denylist\.txt"$/m);
      assert.match(job, /^ {10}echo "AI4SNOW_DENYLIST=\$RUNNER_TEMP\/ai4snow-denylist\.txt" >> "\$GITHUB_ENV"$/m);
      assert.ok(job.indexOf("- name: Identifier gate deny-list") < job.search(tests), `${name} ${id}: the list is written before the tests run`);
    }
  }
  assert.deepEqual(testing, ["ci.yml coverage", "ci.yml test", "nightly.yml check"]);
  // The story job runs test/story/** alone (B-159), which never runs this gate, so it gets no secret.
  assert.doesNotMatch(workflowJobs(ci).get("story"), /secrets\.|DENYLIST/);
  const stories = readdirSync(path.join(REPO_ROOT, "test", "story"), { recursive: true }).filter((name) => /\.m?js$/.test(String(name)));
  for (const name of stories)
    assert.doesNotMatch(readFileSync(path.join(REPO_ROOT, "test", "story", String(name)), "utf8"), /identifier-gate|DENYLIST/, String(name));
  const step = (text, name) => text.slice(text.indexOf(`- name: ${name}\n`)).split(/\n {6}- /)[0];
  // ci.yml: the coverage shards have every commit and ref, for the test of the range in one of them (CHORE-016).
  assert.match(workflowJobs(ci).get("coverage"), /^ {10}fetch-depth: 0$/m);
  // So has the check job, and this step checks the range on
  // every run, with no `if:` (CHORE-002): a test of the ref compares ignoring case, so it would skip
  // a branch named Main too, and on main the range is empty.
  const check = workflowJobs(ci).get("check");
  assert.match(check, /^ {10}fetch-depth: 0$/m);
  const range = step(check, "Identifier gate history range");
  assert.doesNotMatch(range, /^ {8}if:/m);
  assert.match(range, /^ {8}run: node scripts\/identifier-gate\.mjs --history --range refs\/remotes\/origin\/main\.\.HEAD$/m);
  assert.match(range, /^ {10}AI4SNOW_DENYLIST_REQUIRED: \$\{\{ vars\.AI4SNOW_DENYLIST_REQUIRED \}\}$/m);
  assert.doesNotMatch(ci, /--history$/m, "the full scan runs nightly, not on every push to main");
  // nightly.yml: one leg fetches every commit and ref, notes and pull-request heads with the job's
  // token, then scans the full history on main (a scheduled run is on main).
  const leg = "matrix\\.os == 'ubuntu-latest' && matrix\\.node == '24\\.x'";
  assert.match(nightly, new RegExp(`^ {10}fetch-depth: \\$\\{\\{ \\(${leg}\\) && '0' \\|\\| '1' \\}\\}$`, "m"));
  const full = step(nightly, "Identifier gate history");
  assert.match(full, new RegExp(`^ {8}if: github\\.ref == 'refs\\/heads\\/main' && ${leg}$`, "m"));
  assert.match(full, /^ {10}TOKEN: \$\{\{ github\.token \}\}$/m);
  assert.match(full, / fetch --no-tags origin '\+refs\/notes\/\*:refs\/notes\/\*' '\+refs\/pull\/\*\/head:refs\/remotes\/pull\/\*'$/m);
  assert.match(full, /^ {10}node scripts\/identifier-gate\.mjs --history$/m);
  assert.match(full, /^ {10}AI4SNOW_DENYLIST_REQUIRED: \$\{\{ vars\.AI4SNOW_DENYLIST_REQUIRED \}\}$/m);
  assert.doesNotMatch(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"), /--history/);
});
