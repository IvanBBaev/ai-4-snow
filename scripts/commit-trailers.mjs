#!/usr/bin/env node
// The commit-trailer check (CHORE-002; CONTRIBUTING.md → Authorship): a commit message carries no
// co-author trailer. CI's check job runs it on every run (on main the range is empty; on a pull
// request HEAD is the test merge), for refs/remotes/origin/main..HEAD by its full name, which a
// tag or a branch named origin/main cannot shadow: the commits that main does not have, merges
// included. Commits already on main are outside the range. A message line that starts with
// `Co-authored-by:`, in any case and after any leading white space, is a hit. A hit names the
// commit's short sha and the line's number, never the line; the hits and a failing summary go to
// stderr, a passing one to stdout.
//
//   node scripts/commit-trailers.mjs --range <rev-range>
//
// Exit 0 when no message hits (an empty range passes), 1 on a hit or when git fails, 64 on a usage
// error or a range git cannot resolve.

import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** A message line that starts a co-author trailer: the key in any case, after any leading white space. */
export const CO_AUTHOR = /^\s*co-authored-by\s*:/i;

const USAGE = "usage: node scripts/commit-trailers.mjs --range <rev-range>   (CI: --range refs/remotes/origin/main..HEAD)\n";

/** A failure of the check itself, with its exit code: 64 for a range git cannot resolve, 1 when git fails otherwise. */
export class CheckError extends Error {
  constructor(message, exitCode) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** The 1-based numbers of the lines of `message` that start a co-author trailer. */
export function coAuthorLines(message) {
  return message.split("\n").flatMap((line, i) => (CO_AUTHOR.test(line) ? [i + 1] : []));
}

/** The first line of a failed git command's stderr, else the error's own message. */
function reason(error) {
  const [line] = String(error.stderr ?? "").split("\n");
  return line.trim() || error.message;
}

/**
 * The commits of `range` in `cwd`, merges included, as [{ sha, message }]. Each commit object is
 * read raw (`git cat-file --batch`): `git log`'s %B stops at a NUL byte, which would hide the rest
 * of a message. Replace refs are ignored, so the message read is the commit's own.
 */
export function readMessages(range, { cwd = process.cwd() } = {}) {
  const git = (args, input) => execFileSync("git", ["--no-replace-objects", ...args], { cwd, input, maxBuffer: 1024 ** 3, stdio: ["pipe", "pipe", "pipe"] });
  let list;
  try {
    // `--` ends the revisions, so a path is never taken for one.
    list = git(["rev-list", range, "--"]);
  } catch (error) {
    throw new CheckError(`the range ${range} does not resolve: ${reason(error)}`, 64);
  }
  const shas = list.toString("utf8").split("\n").filter(Boolean);
  if (shas.length === 0) return [];
  let batch;
  try {
    batch = git(["cat-file", "--batch"], `${shas.join("\n")}\n`);
  } catch (error) {
    throw new CheckError(`git cat-file failed: ${reason(error)}`, 1);
  }
  const commits = [];
  let at = 0;
  for (const sha of shas) {
    const eol = batch.indexOf(0x0a, at);
    const header = eol < 0 ? null : /^(\S+) commit (\d+)$/.exec(batch.toString("latin1", at, eol));
    if (header === null || header[1] !== sha) throw new CheckError(`git cat-file did not return the commit ${sha}`, 1);
    const size = Number(header[2]);
    const object = batch.subarray(eol + 1, eol + 1 + size);
    const start = object.indexOf("\n\n");
    commits.push({ sha, message: start < 0 ? "" : object.toString("utf8", start + 2) });
    at = eol + 1 + size + 1;
  }
  return commits;
}

/** Runs the command line; returns the exit code (0 pass, 1 a hit or a git failure, 64 usage or a range git cannot resolve). */
export function main(argv, { cwd = process.cwd(), stdout = process.stdout, stderr = process.stderr } = {}) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { range: { type: "string" }, help: { type: "boolean", short: "h" } } }));
  } catch (error) {
    stderr.write(`commit trailers: ${error.message}\n${USAGE}`);
    return 64;
  }
  if (values.help) {
    stdout.write(USAGE);
    return 0;
  }
  const range = values.range ?? "";
  if (range === "" || range.startsWith("-")) {
    stderr.write(`commit trailers: --range needs a revision range such as refs/remotes/origin/main..HEAD\n${USAGE}`);
    return 64;
  }
  let commits;
  try {
    commits = readMessages(range, { cwd });
  } catch (error) {
    if (!(error instanceof CheckError)) throw error;
    stderr.write(`commit trailers: ${error.message}\n${error.exitCode === 64 ? USAGE : ""}`);
    return error.exitCode;
  }
  let hits = 0;
  for (const { sha, message } of commits) {
    for (const line of coAuthorLines(message)) {
      stderr.write(`commit ${sha.slice(0, 12)}, message line ${line}: a co-author trailer\n`);
      hits++;
    }
  }
  (hits === 0 ? stdout : stderr).write(
    `commit trailers: ${hits === 0 ? "passed" : "FAILED"}: ${commits.length} commit(s) checked in ${range}, ${hits} hit(s)` +
      `${hits === 0 ? "" : "; reword each named commit without that line (CONTRIBUTING.md → Authorship)"}\n`,
  );
  return hits === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
