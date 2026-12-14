#!/usr/bin/env node
// The review gate (B-120; OD-26 Q31 as amended, OD-38 C16). A change merges only with an
// independent review record when its item's review class is `security` or `contract`, or when its
// diff touches a path listed in docs/review-records/review-paths.txt (FIX and CHORE items too).
// The record, docs/review-records/<ID>.md, follows TEMPLATE.md there: its verdict is `approve`, its
// Reviewer field reads exactly `independent review (not the implementer)`, so it names neither its
// author nor its reviewer, and it carries the branch's current patch-id, so a change after the
// review (a resolved conflict, a later fix) fails until a delta round records the new patch-id.
//
//   node scripts/review-gate.mjs check [--branch <name>] [--base <rev>] [--root <dir>]
//   node scripts/review-gate.mjs patch-id [--branch <name>] [--base <rev>] [--root <dir>]
//   node scripts/review-gate.mjs lint [--root <dir>]
//
// The branch's items: the one its name gives, wp/<id> or wp/<id>-<suffix> (wp/fix-008-r is
// FIX-008; without --branch, the checked-out branch), and every item whose status file the branch
// marks `done`, so a misnamed branch or a pull request from a fork's `main` is checked once it
// marks its item done; a branch that names no item and marks none done is checked for listed paths
// only. Their class and review-paths.txt count as they are on the branch and at its merge base
// with --base (default refs/remotes/origin/main), so a branch cannot lower either for itself. The
// patch-id is `git patch-id --verbatim` of the diff from that merge base to HEAD, without the
// items' status files and records and the generated docs/ROADMAP.md: committing the record and
// `backlog.mjs done` keep it, and so does a clean rebase; every other byte of the diff counts,
// whitespace included, and the diff's options are pinned, so no local git setting changes it.
// `lint`, and `check` of `main` whose HEAD is in the base (a push or a dispatch on main), lint every
// record only; `check` of any other ref whose HEAD is already in the base fails, its review having
// been due before it landed; `check` of a branch lints the records too. Exit 0 passes, 1 fails, 64
// is a usage error.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "..");
// Repository-relative with "/": git reads them so, and path.join() takes them on every OS.
export const RECORDS_DIR = "docs/review-records";
export const PATHS_FILE = `${RECORDS_DIR}/review-paths.txt`;
export const DEFAULT_BASE = "refs/remotes/origin/main";
export const TEMPLATE_VERSION = "review-record v1";
export const CLASSES = ["security", "contract"];
/** A record's Class: the item's review class, as its status file gives it, or the class that needs the record. */
export const RECORD_CLASSES = ["security", "contract", "standard", "global"];
/** The one value of a record's Reviewer field: a record names no tool, model, session or person (the owner's rule). */
export const REVIEWER = "independent review (not the implementer)";

/**
 * The records on main before B-120, which predate the template, by file name without `.md`: the
 * lint holds an item record to the fields every one of them has (item, paths, reviewer, verdict, a
 * table of rounds) until it is rewritten on the template, whose Template field holds it to
 * TEMPLATE.md like every other item record, and a RETRO record to its reviewer, verdict and
 * patch-id, where a new one also has the Reviewer field's one value. The list only shrinks.
 */
export const LEGACY_RECORDS = new Set([
  "B-021",
  "B-122",
  "B-124",
  "B-227",
  "B-229",
  "B-232",
  "B-234",
  "B-250",
  "B-251",
  "B-252",
  "B-253",
  "B-254",
  "B-255",
  "B-257",
  "B-278",
  "B-279",
  "B-287",
  "B-316",
  "B-504",
  "B-902",
  "B-904",
  "B-971",
  "B-975",
  "B-986",
  "B-990",
  "FIX-001",
  "FIX-004",
  "FIX-008",
  "FIX-010",
  "FIX-026",
  "FIX-036",
  "FIX-038",
  "RETRO-18512b3",
  "RETRO-2c6ae2e",
  "RETRO-718692b",
  "RETRO-7ba8d03",
  "RETRO-7cc37a4",
  "RETRO-939dc41",
  "RETRO-aa1cb5b",
  "RETRO-dcef842",
  "RETRO-e5e6fef",
]);

const ITEM_ID = /^(B|FIX|CHORE)-\d{2,3}$/;
const HEX = /^[0-9a-f]+$/;

export class GateError extends Error {}

/**
 * A glob of review-paths.txt as a regular expression over a repository-relative path with `/`:
 * `**` spans any number of folders, `*` and `?` stay within one, `{a,b}` is one of its
 * comma-separated parts.
 */
export function globToRegExp(glob) {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") {
        i++;
        source += "(?:[^/]+/)*";
      } else source += ".*";
    } else if (ch === "*") source += "[^/]*";
    else if (ch === "?") source += "[^/]";
    else if (ch === "{") {
      const end = glob.indexOf("}", i);
      if (end < 0) throw new GateError(`unclosed "{" in the glob ${glob}`);
      const parts = glob.slice(i + 1, end).split(",");
      if (parts.some((part) => part === "" || /[{}*?]/.test(part))) throw new GateError(`a "{…}" in the glob ${glob} holds an empty or wildcard part`);
      source += `(?:${parts.map(escapeRegExp).join("|")})`;
      i = end;
    } else if (ch === "}") throw new GateError(`unopened "}" in the glob ${glob}`);
    else source += escapeRegExp(ch);
  }
  return new RegExp(`^${source}$`);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/** review-paths.txt: one glob and its class per line; blank lines and `#` comments are skipped. */
export function parseReviewPaths(text, file = PATHS_FILE) {
  const rules = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.replace(/#.*$/, "").trim();
    if (line === "") return;
    const [glob, cls, extra] = line.split(/\s+/);
    if (!cls || extra !== undefined || !CLASSES.includes(cls)) {
      throw new GateError(`${file}:${index + 1}: expected "<glob> <class>", the class one of ${CLASSES.join(", ")}`);
    }
    if (glob.startsWith("/") || glob.includes("\\")) throw new GateError(`${file}:${index + 1}: a glob is repository-relative with "/"`);
    rules.push({ glob, cls, re: globToRegExp(glob), line: index + 1 });
  });
  if (rules.length === 0) throw new GateError(`${file}: no review path`);
  return rules;
}

export function readReviewPaths(root = REPO_ROOT) {
  const file = path.join(root, PATHS_FILE);
  if (!existsSync(file)) throw new GateError(`${PATHS_FILE} is missing`);
  return parseReviewPaths(readFileSync(file, "utf8"));
}

/** The listed paths among `paths`, each with the first rule it matches. */
export function listedPaths(paths, rules) {
  const hits = [];
  for (const file of paths) {
    const rule = rules.find((candidate) => candidate.re.test(file));
    if (rule) hits.push({ file, cls: rule.cls, glob: rule.glob });
  }
  return hits;
}

/** The item a branch names: wp/<id> or wp/<id>-<suffix>; null for any other branch. */
export function itemOfBranch(branch) {
  const match = /^wp\/(b|fix|chore)-(\d{2,3})(?:-[a-z0-9][a-z0-9-]*)?$/.exec(branch ?? "");
  return match ? `${match[1].toUpperCase()}-${match[2]}` : null;
}

function git(root, args, input) {
  try {
    // An empty context line keeps its space for the verbatim patch-id; the other diff options are
    // pinned where the diff is made.
    return execFileSync("git", ["-c", "core.quotePath=false", "-c", "diff.suppressBlankEmpty=false", ...args], {
      cwd: root,
      encoding: "utf8",
      input,
      maxBuffer: 256 * 1024 * 1024,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      // GIT_DIFF_OPTS would override the patch-id diff's --unified.
      env: { ...process.env, GIT_DIFF_OPTS: undefined },
    });
  } catch (error) {
    const detail = String(error.stderr || error.message)
      .trim()
      .split("\n")[0];
    throw new GateError(`git ${args[0]} failed: ${detail}`);
  }
}

/** A file's text at a commit, or null when the commit has no such file. */
function fileAt(root, rev, file) {
  try {
    return git(root, ["cat-file", "blob", `${rev}:${file}`]);
  } catch (error) {
    if (error instanceof GateError) return null;
    throw error;
  }
}

function verifyBase(root, base) {
  try {
    execFileSync("git", ["rev-parse", "--verify", "--quiet", `${base}^{commit}`], { cwd: root, stdio: "ignore" });
  } catch {
    throw new GateError(`the base ${base} is not a commit here (fetch main, or pass --base)`);
  }
}

export function mergeBase(root, base) {
  verifyBase(root, base);
  return git(root, ["merge-base", base, "HEAD"]).trim();
}

/** Whether HEAD is the base or behind it (main itself, a claim): nothing of its own to review. */
export function headInBase(root, base) {
  verifyBase(root, base);
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", "HEAD", base], { cwd: root, stdio: "ignore" });
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw new GateError(`git merge-base --is-ancestor HEAD ${base} failed`);
  }
}

/** Every path the branch adds, changes or removes since the merge base (both sides of a rename). */
export function changedPaths(root, from) {
  return git(root, ["diff", "--name-only", "--no-renames", "-z", from, "HEAD"]).split("\0").filter(Boolean);
}

const statusField = (text) => /^status:[ \t]*(\S.*)$/m.exec(text ?? "")?.[1].trim() ?? null;
const isDone = (status) => /^done\b/.test(status ?? "");

/**
 * The items the branch marks done: each docs/backlog/<ID>.md among the changed `paths` whose
 * `status:` is `done …` at HEAD and was not `done …` at the merge base. A `done <a>` corrected to
 * `done <b>` marks nothing.
 */
export function doneItems(root, from, paths) {
  const ids = [];
  for (const file of paths) {
    const id = /^docs\/backlog\/((?:B|FIX|CHORE)-\d{2,3})\.md$/.exec(file)?.[1];
    if (!id) continue;
    if (isDone(statusField(fileAt(root, "HEAD", file))) && !isDone(statusField(fileAt(root, from, file)))) ids.push(id);
  }
  return ids;
}

/** The branch's items: the one its name gives, and every one it marks done. */
export function branchItems(root, branch, from, paths = changedPaths(root, from)) {
  return [...new Set([itemOfBranch(branch), ...doneItems(root, from, paths)].filter(Boolean))];
}

/** The pathspecs the patch-id leaves out: the items' status files and records, and the generated table. */
export function excludedFromPatchId(ids) {
  const files = ["docs/ROADMAP.md"];
  for (const id of [ids].flat().filter(Boolean)) files.push(`docs/backlog/${id}.md`, `${RECORDS_DIR}/${id}.md`);
  return files;
}

/**
 * The branch's patch-id against `from` (40 hex), or null when nothing but the excluded files
 * changed. `--verbatim`: every byte of the changed lines, their context and the file names counts,
 * whitespace included; only line numbers do not. The diff's shape is pinned (prefixes, algorithm,
 * context, hunk joining, empty context lines), so the reviewer's git configuration and CI's give
 * one patch-id.
 */
export function patchId(root, from, ids) {
  const diff = git(root, [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--binary",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--diff-algorithm=myers",
    "--indent-heuristic",
    "--unified=3",
    "--inter-hunk-context=0",
    from,
    "HEAD",
    "--",
    ".",
    ...excludedFromPatchId(ids).map((file) => `:(exclude,literal)${file}`),
  ]);
  if (diff.trim() === "") return null;
  const out = git(root, ["patch-id", "--verbatim"], diff).trim();
  return out.split(/\s+/)[0] || null;
}

const reviewField = (text) => /^review:[ \t]*([a-z-]+)/m.exec(text ?? "")?.[1] ?? null;

/** The `review:` field of the item's status file, or null. */
export function itemReviewClass(root, id) {
  const file = path.join(root, "docs", "backlog", `${id}.md`);
  if (!existsSync(file)) return null;
  return reviewField(readFileSync(file, "utf8"));
}

/** The `review:` field of the item's status file at a commit, or null. */
export function itemReviewClassAt(root, rev, id) {
  return reviewField(fileAt(root, rev, `docs/backlog/${id}.md`));
}

/** The rules of review-paths.txt at a commit; none when it has no valid list. */
export function reviewPathsAt(root, rev) {
  const text = fileAt(root, rev, PATHS_FILE);
  if (text === null) return [];
  try {
    return parseReviewPaths(text, `${PATHS_FILE} at ${rev}`);
  } catch (error) {
    if (error instanceof GateError) return [];
    throw error;
  }
}

/**
 * A record's `- **Label:** value` fields (continuation lines joined) and its table of rounds, the
 * first table whose header begins with `Round`.
 */
export function parseRecord(text) {
  const fields = new Map();
  const lines = text.split(/\r?\n/);
  let last = null;
  for (const line of lines) {
    const field = /^- \*\*([A-Za-z][A-Za-z -]*?):\*\*[ \t]*(.*)$/.exec(line);
    if (field) {
      last = field[1].toLowerCase();
      if (!fields.has(last)) fields.set(last, field[2].trim());
      else last = null;
    } else if (last && /^ {2,}\S/.test(line)) fields.set(last, `${fields.get(last)} ${line.trim()}`.trim());
    else last = null;
  }
  const cells = (line) =>
    line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
  let rounds = null;
  for (let i = 0; i < lines.length; i++) {
    if (!/^\|\s*Round\s*\|/i.test(lines[i])) continue;
    const header = cells(lines[i]).map((cell) => cell.toLowerCase());
    if (!/^\|?\s*:?-{3,}/.test(lines[i + 1] ?? "")) break;
    rounds = { header, rows: [] };
    for (let j = i + 2; j < lines.length && /^\|/.test(lines[j]); j++) rounds.rows.push(cells(lines[j]));
    break;
  }
  return { fields, rounds };
}

const field = (record, ...labels) => {
  for (const label of labels) {
    const value = record.fields.get(label);
    if (value !== undefined && value !== "") return value;
  }
  return null;
};

/** A field's value without Markdown code marks. */
const plain = (value) => (value ?? "").replace(/`/g, "").trim();

/** The 40-hex patch-id a record's field states, or null. */
export function recordPatchId(value) {
  return /\b[0-9a-f]{40}\b/.exec(plain(value))?.[0] ?? null;
}

/** A record from before B-120 that has not been rewritten on the template, by its file name without `.md`. */
const isLegacy = (stem, record) => LEGACY_RECORDS.has(stem) && !field(record, "template");

/** The template's fields, in its order: a record on the template has these and no others. */
export const TEMPLATE_FIELDS = ["Template", "Item", "Class", "Paths", "Reviewer", "Reviewed commit", "Reviewed patch-id", "Verdict"];
/** A field that would name an author or a reviewer: Implementer and its like, Author and Co-author, Reviewers, "… by" and "…-by". */
const NAMING_FIELD = /^(?:co-?)?(?:implement|author)|^reviewers\b|[\s-]by$/i;

/**
 * The owner's rule, for every record that is not legacy: the Reviewer field's one value, and no
 * field that names an author or a reviewer; on the template (`allowed`), no field beyond its own.
 */
function namesNoOne(record, allowed) {
  const problems = [];
  const reviewer = field(record, "reviewer");
  if (reviewer === null) problems.push(`no Reviewer field (it reads "${REVIEWER}")`);
  else if (reviewer !== REVIEWER) problems.push(`the Reviewer field must read exactly "${REVIEWER}": a record names no tool, model, session or person`);
  for (const key of record.fields.keys()) {
    const label = key.replace(/^./, (first) => first.toUpperCase());
    if (NAMING_FIELD.test(key))
      problems.push(`the ${label} field would name an author or a reviewer: drop it (a record names no tool, model, session or person)`);
    else if (allowed && !allowed.some((name) => name.toLowerCase() === key)) problems.push(`the ${label} field is not on the template (${allowed.join(", ")})`);
  }
  return problems;
}

/** Problems of one file in docs/review-records/, by its name and text. */
export function lintRecord(name, text) {
  if (name === "README.md" || name === "TEMPLATE.md" || name === "review-paths.txt") return [];
  const problems = [];
  const record = parseRecord(text);
  const need = (labels, what = labels[0]) => {
    if (!field(record, ...labels)) problems.push(`no ${what} field`);
  };
  const retro = /^(RETRO-[0-9a-f]{7,40})\.md$/.exec(name);
  if (retro) {
    if (isLegacy(retro[1], record)) need(["reviewer", "reviewers"], "Reviewer");
    else problems.push(...namesNoOne(record));
    need(["verdict"], "Verdict");
    if (!recordPatchId(field(record, "reviewed patch-id"))) problems.push("no Reviewed patch-id of 40 hex");
    return problems;
  }
  const id = /^(.+)\.md$/.exec(name)?.[1];
  if (!id || !ITEM_ID.test(id)) return ["not a record name (<ID>.md, RETRO-<sha>.md, README.md, TEMPLATE.md, review-paths.txt)"];
  const verdict = plain(field(record, "verdict"))
    .split(/[\s,.;]+/)[0]
    .toLowerCase();
  if (isLegacy(id, record)) {
    need(["item"], "Item");
    need(["paths"], "Paths");
    need(["reviewer", "reviewers"], "Reviewer");
    if (!field(record, "verdict")) problems.push("no Verdict field");
    if (!record.rounds || record.rounds.rows.length === 0) problems.push("no table of rounds");
    return problems;
  }
  if (plain(field(record, "template")) !== TEMPLATE_VERSION) problems.push(`no "Template: ${TEMPLATE_VERSION}" field (copy TEMPLATE.md)`);
  const item = plain(field(record, "item"));
  if (!item.startsWith(id)) problems.push(`the Item field does not start with ${id}`);
  const cls = plain(field(record, "class")).split(/[\s,.;(]+/)[0];
  if (!RECORD_CLASSES.includes(cls)) problems.push(`the Class field is not one of ${RECORD_CLASSES.join(", ")}`);
  need(["paths"], "Paths");
  problems.push(...namesNoOne(record, TEMPLATE_FIELDS));
  const commit = plain(field(record, "reviewed commit")).split(/\s+/)[0];
  if (!/^[0-9a-f]{7,40}$/.test(commit)) problems.push("the Reviewed commit field holds no commit sha");
  const reviewed = recordPatchId(field(record, "reviewed patch-id"));
  if (!reviewed) problems.push("no Reviewed patch-id of 40 hex");
  if (verdict !== "approve" && verdict !== "changes") problems.push("the Verdict field is neither approve nor changes");
  const rounds = record.rounds;
  const at = rounds ? rounds.header.indexOf("patch-id") : -1;
  if (!rounds || rounds.rows.length === 0) problems.push("no table of rounds");
  else if (at < 0 || !["findings", "resolution"].every((column) => rounds.header.includes(column))) {
    problems.push("the table of rounds lacks a Patch-id, Findings or Resolution column");
  } else {
    rounds.rows.forEach((row, index) => {
      const cell = plain(row[at]);
      if (!(cell.length >= 7 && HEX.test(cell))) problems.push(`round ${index + 1}: its Patch-id is not 7 to 40 hex`);
    });
    const lastCell = plain(rounds.rows.at(-1)[at]);
    if (reviewed && HEX.test(lastCell) && lastCell.length >= 7 && !reviewed.startsWith(lastCell)) {
      problems.push("the last round's Patch-id is not the Reviewed patch-id: add a delta round for it");
    }
  }
  return problems;
}

/** Problems of every file in docs/review-records/, each prefixed with its file name. */
export function lintRecords(root = REPO_ROOT) {
  const dir = path.join(root, RECORDS_DIR);
  const problems = [];
  try {
    readReviewPaths(root);
  } catch (error) {
    if (!(error instanceof GateError)) throw error;
    problems.push(error.message);
  }
  if (!existsSync(dir)) return [...problems, `${RECORDS_DIR} is missing`];
  for (const name of readdirSync(dir).sort()) {
    for (const problem of lintRecord(name, readFileSync(path.join(dir, name), "utf8"))) problems.push(`${name}: ${problem}`);
  }
  return problems;
}

/**
 * The branch's verdict: its items, whether it needs records, why, and its problems, each naming
 * its item; the records' lint problems come with it. `rules` is the branch's review-paths.txt;
 * the merge base's list counts too, and so does each item's class there, so a branch cannot lower
 * either for itself. A listed path needs the record of every item of the branch.
 */
export function checkBranch({ root = REPO_ROOT, branch, base = DEFAULT_BASE, rules = readReviewPaths(root) } = {}) {
  const from = mergeBase(root, base);
  const changed = changedPaths(root, from);
  const ids = branchItems(root, branch, from, changed);
  const listed = listedPaths(changed, [...rules, ...reviewPathsAt(root, from)]);
  const reasons = [];
  const classed = [];
  for (const id of ids) {
    const cls = itemReviewClass(root, id);
    const before = itemReviewClassAt(root, from, id);
    if (CLASSES.includes(cls)) reasons.push(`${id}'s review class is ${cls}`);
    else if (CLASSES.includes(before)) reasons.push(`${id}'s review class is ${before} at the merge base`);
    else continue;
    classed.push(id);
  }
  if (listed.length > 0) {
    const shown = listed.slice(0, 3).map((hit) => `${hit.file} (${hit.cls})`);
    reasons.push(`it changes ${listed.length} listed path(s): ${shown.join(", ")}${listed.length > 3 ? ", …" : ""}`);
  }
  const label = ids.join(", ") || branch || "(no branch)";
  const result = { ids, label, needed: reasons.length > 0, reasons, problems: [], patchId: null };
  if (!result.needed) return result;
  if (ids.length === 0) {
    result.problems.push(
      `${label}: branch ${branch || "(none)"} names no item and marks none done, so nothing can carry the review record its listed paths need; work on wp/<id>`,
    );
    return result;
  }
  result.patchId = patchId(root, from, ids);
  for (const id of listed.length > 0 ? ids : classed) {
    for (const problem of recordProblems(root, id, result.patchId)) result.problems.push(`${id}: ${problem}`);
  }
  return result;
}

/** What the item's record lacks for the branch's current patch-id. */
function recordProblems(root, id, current) {
  const file = path.join(root, RECORDS_DIR, `${id}.md`);
  if (!existsSync(file))
    return [`no review record ${RECORDS_DIR}/${id}.md (copy TEMPLATE.md; its Reviewed patch-id is ${current ?? "none: the diff is empty"})`];
  const text = readFileSync(file, "utf8");
  const record = parseRecord(text);
  const problems = isLegacy(id, record) ? [`${id}.md is a record from before B-120; rewrite it on TEMPLATE.md`] : lintRecord(`${id}.md`, text);
  const verdict = plain(field(record, "verdict"))
    .split(/[\s,.;]+/)[0]
    .toLowerCase();
  if (verdict !== "approve") problems.push(`the record's verdict is ${verdict || "missing"}, not approve`);
  const reviewed = recordPatchId(field(record, "reviewed patch-id"));
  if (reviewed && current && reviewed !== current) {
    problems.push(`the record reviewed patch-id ${reviewed}, but the branch's is now ${current}: a delta round must review the change`);
  }
  return problems;
}

const USAGE = `usage: node scripts/review-gate.mjs check [--branch <name>] [--base <rev>] [--root <dir>]
       node scripts/review-gate.mjs patch-id [--branch <name>] [--base <rev>] [--root <dir>]
       node scripts/review-gate.mjs lint [--root <dir>]
`;

function currentBranch(root) {
  const name = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  return name === "HEAD" ? "" : name;
}

export async function main(argv, io = {}) {
  const { stdout = process.stdout, stderr = process.stderr } = io;
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        branch: { type: "string" },
        base: { type: "string" },
        root: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    stderr.write(`${error.message}\n${USAGE}`);
    return 64;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    stdout.write(USAGE);
    return 0;
  }
  const [command = "check", ...rest] = positionals;
  if (!["check", "patch-id", "lint"].includes(command) || rest.length > 0 || (command === "lint" && (values.branch || values.base))) {
    stderr.write(USAGE);
    return 64;
  }
  const root = path.resolve(values.root ?? REPO_ROOT);
  const say = (line) => stdout.write(`review gate: ${line}\n`);
  try {
    const base = values.base ?? DEFAULT_BASE;
    const branchName = () => values.branch ?? currentBranch(root);
    if (command === "patch-id") {
      const branch = branchName();
      const from = mergeBase(root, base);
      const ids = branchItems(root, branch, from);
      if (ids.length === 0) {
        stderr.write(
          `review gate: branch ${branch || "(none)"} names no item and marks none done, so no record can take its patch-id; pass --branch wp/<id>\n`,
        );
        return 64;
      }
      const value = patchId(root, from, ids);
      stdout.write(`${value ?? "none: the diff is empty"}\n`);
      return value ? 0 : 1;
    }
    const lint = lintRecords(root);
    for (const problem of lint) say(problem);
    const summary = () => say(lint.length === 0 ? "passed: every record and review-paths.txt lint clean" : `FAILED: ${lint.length} lint problem(s)`);
    // `lint` reads no git, so it also runs on a tree without one.
    if (command === "lint") {
      summary();
      return lint.length === 0 ? 0 : 1;
    }
    const branch = branchName();
    if (headInBase(root, base)) {
      // A push or a dispatch on main has nothing of its own to review. On any other ref, a head
      // already on main has landed: its review was due on its branch, so no green gate comes from here.
      if (branch === "main") {
        summary();
        return lint.length === 0 ? 0 : 1;
      }
      const head = git(root, ["rev-parse", "--short", "HEAD"]).trim();
      say(`FAILED: ${branch || "(no branch)"}: its head ${head} is already on ${base}: its review was due on its branch, before it landed`);
      return 1;
    }
    const result = checkBranch({ root, branch, base });
    for (const problem of result.problems) say(problem);
    const ok = lint.length === 0 && result.problems.length === 0;
    const scope = result.needed ? `a record is needed (${result.reasons.join("; ")})` : "no record is needed (no security or contract class, no listed path)";
    say(`${ok ? "passed" : "FAILED"}: ${result.label}: ${scope}${result.patchId ? `; patch-id ${result.patchId}` : ""}`);
    return ok ? 0 : 1;
  } catch (error) {
    if (!(error instanceof GateError)) throw error;
    stderr.write(`review gate: ${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
