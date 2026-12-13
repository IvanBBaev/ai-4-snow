#!/usr/bin/env node
// CI's reader of the GitHub API (B-128; OD-38 C15). A push to main runs only the `audit` job of
// .github/workflows/ci.yml: the pushed tip (github.event.after, the head of the fast-forward) must
// already have a green `gate` check run from its branch's run, so a green SHA is not tested twice
// and the commits under the tip need no run of their own. A tip without one fails the audit, so
// main turns red, and ci.yml's plan tests that tip with the branch tier. The skip check of
// .github/workflows/nightly.yml asks whether main's tip already passed the full matrix in the last
// 7 days. B-119's land script reuses findGate.
//
//   node scripts/ci-audit.mjs --sha <sha>           exit 0 when the commit has a green gate, else 1
//   node scripts/ci-audit.mjs nightly --sha <sha>   whether nightly.yml passed on it lately (exit 0)
//
// A green gate is a check run named `gate`, created by the GitHub Actions app, on exactly that SHA,
// completed with success. Every run of the SHA is read (filter=all), so neither the skipped `gate`
// of the run on main nor a later attempt hides one that passed. The token comes from GITHUB_TOKEN
// only, never from argv, and goes into a request header only, never into output. The repository
// is GITHUB_REPOSITORY (owner/name). The result goes to $GITHUB_OUTPUT (green=true|false, or
// tested=true|false) and, as one line, to $GITHUB_STEP_SUMMARY.
import { appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const GATE = "gate";
export const ACTIONS_APP = "github-actions";
export const NIGHTLY_WORKFLOW = "nightly.yml";
export const NIGHTLY_MAX_AGE_DAYS = 7;
const API_VERSION = "2022-11-28";
const SHA = /^[0-9a-f]{40}$/;
const NAME = /^[\w.-]+$/;
const DAY = 24 * 60 * 60 * 1000;

export class UsageError extends Error {}

/** `owner` and `repo` of "owner/name" (GITHUB_REPOSITORY). */
export function parseRepository(value) {
  const parts = String(value ?? "").split("/");
  if (parts.length !== 2 || !parts.every((part) => NAME.test(part))) throw new UsageError(`GITHUB_REPOSITORY is not "owner/name": ${value ?? "(not set)"}`);
  return { owner: parts[0], repo: parts[1] };
}

/** One GET of the GitHub REST API. The token goes into the Authorization header only; an error names the path and the HTTP status. */
export async function githubGet(apiPath, { token, fetch = globalThis.fetch, api = "https://api.github.com" }) {
  const response = await fetch(`${api.replace(/\/+$/, "")}${apiPath}`, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "ai-4-snow-ci",
      "x-github-api-version": API_VERSION,
    },
  });
  if (!response.ok) throw new Error(`GET ${apiPath.split("?")[0]}: HTTP ${response.status}`);
  return response.json();
}

/** A check run that makes a commit green: `gate`, from GitHub Actions, on exactly `sha`, completed with success. */
export function isGreenGate(run, sha) {
  return run.name === GATE && run.head_sha === sha && run.app?.slug === ACTIONS_APP && run.status === "completed" && run.conclusion === "success";
}

const clean = (value) => String(value ?? "unknown").replace(/[^\w.-]/g, "?");
/** A message on one line, for an annotation or a summary. */
export const oneLine = (text) => String(text).replace(/\s+/g, " ").trim();

/** What the lookup found, in a few words: "no gate check run", or each run's state, with its app and commit when they are not the expected ones. */
export function describeGates(runs, sha) {
  if (runs.length === 0) return "no gate check run";
  return runs
    .map((run) => {
      const notes = [];
      if (run.app?.slug !== ACTIONS_APP) notes.push(`from the app ${clean(run.app?.slug)}`);
      if (run.head_sha !== sha) notes.push(`on ${clean(run.head_sha).slice(0, 12)}`);
      return `gate ${clean(run.status === "completed" ? run.conclusion : run.status)}${notes.length ? ` (${notes.join(", ")})` : ""}`;
    })
    .join("; ");
}

/**
 * The `gate` check runs of one commit and whether one of them is green (isGreenGate). `runs` keeps
 * each run's id, name, head_sha, app slug, status and conclusion. Throws on an API or network
 * error.
 */
export async function findGate({ owner, repo, sha, token, fetch, api }) {
  if (!SHA.test(sha ?? "")) throw new UsageError(`not a full commit sha: ${clean(sha)}`);
  const runs = [];
  for (let page = 1; page <= 10; page++) {
    const body = await githubGet(`/repos/${owner}/${repo}/commits/${sha}/check-runs?check_name=${GATE}&filter=all&per_page=100&page=${page}`, {
      token,
      fetch,
      api,
    });
    const batch = Array.isArray(body?.check_runs) ? body.check_runs : [];
    runs.push(
      ...batch.map((run) => ({
        id: run.id,
        name: run.name,
        head_sha: run.head_sha,
        app: { slug: run.app?.slug },
        status: run.status,
        conclusion: run.conclusion,
      })),
    );
    if (batch.length < 100 || runs.length >= (body.total_count ?? 0)) break;
  }
  return { green: runs.some((run) => isGreenGate(run, sha)), runs, found: describeGates(runs, sha) };
}

/**
 * Whether nightly.yml passed its full matrix on `sha` (on main) less than `maxAgeDays` ago. A run
 * that skipped its matrix succeeds too, so a run counts only when one of its `check (…)` jobs
 * passed: otherwise an unchanged main would skip for ever. Throws on an API or network error.
 */
export async function nightlyTested({ owner, repo, sha, token, fetch, api, now = Date.now(), workflow = NIGHTLY_WORKFLOW, maxAgeDays = NIGHTLY_MAX_AGE_DAYS }) {
  if (!SHA.test(sha ?? "")) throw new UsageError(`not a full commit sha: ${clean(sha)}`);
  const client = { token, fetch, api };
  const body = await githubGet(`/repos/${owner}/${repo}/actions/workflows/${workflow}/runs?branch=main&status=success&head_sha=${sha}&per_page=30`, client);
  for (const run of Array.isArray(body?.workflow_runs) ? body.workflow_runs : []) {
    const age = now - Date.parse(run.run_started_at ?? run.created_at);
    if (run.head_sha !== sha || !(age < maxAgeDays * DAY)) continue;
    const { jobs } = await githubGet(`/repos/${owner}/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`, client);
    if ((Array.isArray(jobs) ? jobs : []).some((job) => String(job.name).startsWith("check (") && job.conclusion === "success")) {
      return {
        tested: true,
        reason: `nightly run ${clean(run.id)} passed the full matrix on ${sha.slice(0, 12)} ${(Math.max(age, 0) / DAY).toFixed(1)} days ago`,
      };
    }
  }
  return { tested: false, reason: `no nightly run passed the full matrix on ${sha.slice(0, 12)} in the last ${maxAgeDays} days` };
}

/** Appends `key=value` to $GITHUB_OUTPUT when it is set. */
export function setOutput(env, key, value) {
  if (/[\r\n]/.test(value)) throw new Error(`the output ${key} must be one line`);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

/** Appends one line to $GITHUB_STEP_SUMMARY when it is set. */
export function appendSummary(env, line) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
}

const USAGE = "usage: node scripts/ci-audit.mjs [nightly] --sha <40-character sha> (GITHUB_TOKEN and GITHUB_REPOSITORY from the environment)";

export async function main(argv, { env = process.env, fetch = globalThis.fetch, out = process.stdout, err = process.stderr, now = Date.now() } = {}) {
  const print = (stream, line) => stream.write(`${line}\n`);
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { sha: { type: "string" } } });
    const [command = "gate", ...rest] = positionals;
    if (rest.length > 0 || !["gate", "nightly"].includes(command)) throw new UsageError(USAGE);
    const sha = values.sha ?? "";
    if (!SHA.test(sha)) throw new UsageError(`--sha needs a full 40-character commit sha; ${USAGE}`);
    const { owner, repo } = parseRepository(env.GITHUB_REPOSITORY);
    if (!env.GITHUB_TOKEN) throw new UsageError("GITHUB_TOKEN is not set");
    const client = { owner, repo, sha, token: env.GITHUB_TOKEN, fetch, api: env.GITHUB_API_URL || undefined };

    if (command === "nightly") {
      let result;
      try {
        result = await nightlyTested({ ...client, now });
      } catch (error) {
        print(err, `::warning::the nightly runs could not be read (${oneLine(error.message)}): the matrix runs`);
        result = { tested: false, reason: "the nightly runs could not be read" };
      }
      setOutput(env, "tested", String(result.tested));
      print(out, `nightly: ${result.reason}: ${result.tested ? "the matrix is skipped" : "the matrix runs"}`);
      appendSummary(env, `Nightly: ${result.reason}; ${result.tested ? "the matrix is skipped" : "the matrix runs"}.`);
      return 0;
    }

    let result;
    try {
      result = await findGate(client);
    } catch (error) {
      result = { green: false, found: `the check runs could not be read (${oneLine(error.message)})` };
    }
    setOutput(env, "green", String(result.green));
    if (result.green) {
      print(out, `audit: ${sha} has a green gate`);
      appendSummary(env, `Audit: main's tip ${sha} has a green gate from its branch; nothing else runs.`);
      return 0;
    }
    print(
      err,
      `::error::main's tip ${sha} has no green gate: ${result.found}. Main is red until a branch whose gate passed lands; this run tests the tip with the branch tier.`,
    );
    appendSummary(env, `Audit FAILED: main's tip ${sha} has no green gate (${result.found}); this run tests it with the branch tier.`);
    return 1;
  } catch (error) {
    if (error instanceof UsageError || String(error?.code).startsWith("ERR_PARSE_ARGS")) {
      print(err, `ci-audit: ${error.message}`);
      return 2;
    }
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
