// CHORE-002: the commit-trailer check (scripts/commit-trailers.mjs) refuses a commit of the range
// whose message has a line that starts with `Co-authored-by:`, in any case and after any leading
// white space, naming the commit and the line, never the line's text. Every message is planted in
// a throwaway repository under the temp folder with plumbing (`git commit-tree`), so no hook runs.
// Its refs/remotes/origin/main is a commit whose own message carries a trailer, as older commits on
// main may: the range leaves it out, so every case that passes shows that too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "./support/tmp.mjs";

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "commit-trailers.mjs");
const RANGE = "refs/remotes/origin/main..HEAD";
const NAME = "Example Person";
const EMAIL = "person@example.com";
const TRAILER = `Co-authored-by: ${NAME} <${EMAIL}>`;

/** Runs git in `dir` with `input` on stdin; returns its output without the final newline. */
const git = (dir, args, input) => execFileSync("git", args, { cwd: dir, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();

/** A commit of the empty tree with `message` on `parents`, made with plumbing: no hook runs. */
const commit = (dir, message, parents) => git(dir, ["commit-tree", git(dir, ["write-tree"]), ...parents.flatMap((sha) => ["-p", sha]), "-F", "-"], message);

/** Commits `message` on the branch (merging `merged` into it, if any) and moves the branch there. */
function onBranch(dir, message, merged = []) {
  const sha = commit(dir, message, [git(dir, ["rev-parse", "HEAD"]), ...merged]);
  git(dir, ["update-ref", "HEAD", sha]);
  return sha;
}

/** A throwaway repository whose branch `work` is at refs/remotes/origin/main, a commit whose message carries a trailer. */
function repo() {
  const dir = tempDir("ai4snow-trailers-");
  git(dir, ["init", "-q", "-b", "work"]);
  git(dir, ["config", "user.name", "Trailer Test"]);
  git(dir, ["config", "user.email", "trailer-test@example.com"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  const main = commit(dir, `An old commit on main\n\n${TRAILER}\n`, []);
  git(dir, ["update-ref", "refs/remotes/origin/main", main]);
  git(dir, ["update-ref", "HEAD", main]);
  return dir;
}

/** Runs the check in `dir` as CI does; no run ever prints the planted trailer's name or email. */
function check(dir, args = ["--range", RANGE]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: "utf8" });
  assert.doesNotMatch(stdout + stderr, /example person|person@example\.com/i, "the output never holds the trailer's value");
  return { code: status, stdout, stderr };
}

const hit = (sha, line) => `commit ${sha.slice(0, 12)}, message line ${line}: a co-author trailer`;
const hitLines = (stderr) => stderr.split("\n").filter((line) => /^commit [0-9a-f]+, /.test(line));
const passed = (commits) => `commit trailers: passed: ${commits} commit(s) checked in ${RANGE}, 0 hit(s)\n`;

test("a commit of the range whose message has a co-author trailer fails, naming the commit and the line; reworded without it, the branch passes (AC 1)", () => {
  const dir = repo();
  onBranch(dir, "Prepare the change\n");
  const planted = onBranch(dir, `Add a file\n\nWhy the file is needed.\n\n${TRAILER}\n`);
  const failed = check(dir);
  assert.equal(failed.code, 1, failed.stderr);
  assert.deepEqual(hitLines(failed.stderr), [hit(planted, 5)]);
  assert.match(failed.stderr, /^commit trailers: FAILED: 2 commit\(s\) checked in refs\/remotes\/origin\/main\.\.HEAD, 1 hit\(s\); reword /m);
  assert.equal(failed.stdout, "");

  git(dir, ["update-ref", "HEAD", `${planted}~1`]);
  onBranch(dir, "Add a file\n\nWhy the file is needed.\n");
  const reworded = check(dir);
  assert.equal(reworded.code, 0, reworded.stderr);
  assert.equal(reworded.stdout, passed(2));
  assert.equal(reworded.stderr, "");
});

test("a lower-case trailer, a title-case one, an indented one, one with white space before the colon, one in a merge commit and one after a NUL byte fail too, each naming its commit and line", () => {
  const nulAfterSubject = (dir) => {
    // Only a raw object holds a NUL byte (git refuses one in a message): `git log`'s %B would stop there.
    const person = "Trailer Test <trailer-test@example.com> 1700000000 +0000";
    const object = `tree ${git(dir, ["write-tree"])}\nparent ${git(dir, ["rev-parse", "HEAD"])}\nauthor ${person}\ncommitter ${person}\n\n`;
    const sha = git(dir, ["hash-object", "-t", "commit", "-w", "--literally", "--stdin"], `${object}Add a file\0 and more\n\n${TRAILER}\n`);
    git(dir, ["update-ref", "HEAD", sha]);
    return sha;
  };
  for (const [what, plant, line] of [
    ["lower case", (dir) => onBranch(dir, `Add a file\n\nco-authored-by: ${NAME} <${EMAIL}>\n`), 3],
    ["title case", (dir) => onBranch(dir, `Add a file\n\nCo-Authored-By: ${NAME} <${EMAIL}>\n`), 3],
    ["indented", (dir) => onBranch(dir, `Add a file\n\nA body line.\n \t Co-authored-by: ${NAME} <${EMAIL}>\n`), 4],
    ["space before the colon", (dir) => onBranch(dir, `Add a file\n\nCo-authored-by : ${NAME} <${EMAIL}>\n`), 3],
    ["a merge", (dir) => onBranch(dir, `Merge a side branch\n\n${TRAILER}\n`, [commit(dir, "A side branch\n", [git(dir, ["rev-parse", "HEAD"])])]), 3],
    ["after a NUL byte", nulAfterSubject, 3],
  ]) {
    const dir = repo();
    const sha = plant(dir);
    const result = check(dir);
    assert.equal(result.code, 1, `${what}: ${result.stderr}`);
    assert.deepEqual(hitLines(result.stderr), [hit(sha, line)], what);
  }
});

test("the trailer's words inside a sentence pass, and so does a Signed-off-by: trailer (AC 2)", () => {
  for (const message of [
    "Explain the rule\n\nCI refuses a Co-authored-by: line in a new commit's message.\n",
    `Add a file\n\nSigned-off-by: ${NAME} <${EMAIL}>\n`,
  ]) {
    const dir = repo();
    onBranch(dir, message);
    const result = check(dir);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.stdout, passed(1));
    assert.equal(result.stderr, "");
  }
});

test("an empty range passes, HEAD at refs/remotes/origin/main or behind it: a claim's branch, or a run on main, though main's commits carry a trailer (AC 3)", () => {
  const dir = repo();
  const at = check(dir);
  assert.equal(at.code, 0, at.stderr);
  assert.equal(at.stdout, passed(0));
  assert.equal(at.stderr, "");
  git(dir, ["update-ref", "refs/remotes/origin/main", commit(dir, `A newer commit on main\n\n${TRAILER}\n`, [git(dir, ["rev-parse", "HEAD"])])]);
  const behind = check(dir);
  assert.equal(behind.code, 0, behind.stderr);
  assert.equal(behind.stdout, passed(0));
});

test("on a pull request, HEAD is the test merge, detached: the range is the branch's commits and the merge commit, not main's newer commits", () => {
  const dir = repo();
  const branch = onBranch(dir, "Add a file\n");
  const main = commit(dir, `A newer commit on main\n\n${TRAILER}\n`, [git(dir, ["rev-parse", "refs/remotes/origin/main"])]);
  git(dir, ["update-ref", "refs/remotes/origin/main", main]);
  const testMerge = (head) => git(dir, ["update-ref", "--no-deref", "HEAD", commit(dir, `Merge ${head} into ${main}\n`, [main, head])]);

  testMerge(branch);
  const clean = check(dir);
  assert.equal(clean.code, 0, clean.stderr);
  assert.equal(clean.stdout, passed(2));
  const planted = commit(dir, `Add another file\n\n${TRAILER}\n`, [branch]);
  testMerge(planted);
  const failed = check(dir);
  assert.equal(failed.code, 1, failed.stderr);
  assert.deepEqual(hitLines(failed.stderr), [hit(planted, 3)]);
});

test("a range git cannot resolve is a usage error (exit 64), and so is a missing range or one that would be an option", () => {
  const dir = repo();
  const unknown = check(dir, ["--range", "refs/remotes/origin/missing..HEAD"]);
  assert.equal(unknown.code, 64);
  assert.match(unknown.stderr, /^commit trailers: the range refs\/remotes\/origin\/missing\.\.HEAD does not resolve: \S/);
  assert.match(unknown.stderr, /^usage: node scripts\/commit-trailers\.mjs --range <rev-range>/m);
  assert.equal(unknown.stdout, "");
  for (const args of [[], ["--range=--all"]]) assert.equal(check(dir, args).code, 64, args.join(" "));
});
