// Runs the CLI in-process through main() with captured output, an isolated config
// folder and injected fetch/stdin/clock.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { main } from "../../build/cli.js";
import { dataHome } from "../../build/config.js";
import { readHistory } from "../../build/history.js";
import { POSTED_NONCE } from "../../build/input-hash.js";
import { liveFor, liveRecord, readLive, saveLive } from "../../build/knowledge/identity.js";
import { knowledgeDir } from "../../build/knowledge/store.js";
import { nonceTag } from "../../build/protocol.js";
import { assertOutcome } from "./outcome-invariants.mjs";
import { assertSchema } from "./schema.mjs";
import { tempDir } from "./tmp.mjs";

/** Numbers the key folders that runCli names and never makes. */
let keylessRuns = 0;

export const FIXED_NOW = Date.parse("2026-01-02T03:04:05.000Z");

/**
 * A run's POST as its dry run shows it in `wrapped` (B-017, B-020): exactly three parts differ, each standing once in
 * the POST: its nonce (zeros in the dry run), its run id in the trailer (`<run id>`) and its trailer's tag of that
 * nonce (`n=`, the zeros' tag). A --raw run has neither nonce nor tag.
 */
export function asDryRun(post, runId) {
  const nonce = /"nonce":"([0-9a-f]{32})"/.exec(post)?.[1];
  const parts = [[` run ${runId}`, " run <run id>"]];
  if (nonce) parts.push([nonce, POSTED_NONCE], [` n=${nonceTag(nonce)}`, ` n=${nonceTag(POSTED_NONCE)}`]);
  let form = post;
  for (const [from, to] of parts) {
    assert.equal(post.split(from).length, 2, `${from} stands once in the POST`);
    form = form.replace(from, to);
  }
  return form;
}

/** A fresh env whose AI4SNOW_HOME is an empty temp folder. Never the user's real config. */
export function testEnv(extra = {}) {
  return { AI4SNOW_HOME: tempDir("ai4snow-cli-"), ...extra };
}

/** The data folder (knowledge, history, out) for a test env: AI4SNOW_HOME/data. */
export function dataDir(env) {
  return dataHome(env);
}

/** A complete authorisation record (B-230), valid on FIXED_NOW; `fields` replace its values, undefined drops one. */
export const AUTH = Object.freeze({
  SN_AUTH_OWNER: "Example Owner",
  SN_AUTH_APPROVAL: "approval 17 of the data office",
  SN_AUTH_PURPOSE: "maintain the incident rules",
  SN_AUTH_DATE: "2025-06-01",
  SN_AUTH_EXPIRES: "2026-06-01",
  SN_AUTH_ALLOWS: "",
  SN_AUTH_CLEANUP: "email-off,integrations-redirected",
  SN_AUTH_CLEANUP_DATE: "2025-06-02",
});
export const authLines = (fields = {}) =>
  Object.entries({ ...AUTH, ...fields })
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");

/**
 * Writes a complete instance file into env.AI4SNOW_HOME: `synthetic`, where no command needs an authorisation record,
 * unless `dataClass` says otherwise (`none`: no SN_DATA_CLASS, so confidential). `auth` adds a record (authLines' fields).
 */
export function writeInstance(
  env,
  name,
  {
    host = `${name}1.service-now.com`,
    user = "admin",
    password = "pw",
    protected: isProtected = false,
    customDomain = false,
    dataClass = "synthetic",
    role,
    auth,
  } = {},
) {
  const dir = path.join(env.AI4SNOW_HOME, "instances");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = path.join(dir, `${name}.env`);
  writeFileSync(
    file,
    `SN_INSTANCE=${host}\nSN_USER=${user}\nSN_PASSWORD=${password}\nSN_PROTECTED=${isProtected}\n${customDomain ? "SN_CUSTOM_DOMAIN=true\n" : ""}${dataClass !== "none" ? `SN_DATA_CLASS=${dataClass}\n` : ""}${role ? `SN_ENVIRONMENT=${role}\n` : ""}${auth ? authLines(auth) : ""}`,
  );
  chmodSync(file, 0o600);
  return file;
}

/** A stdout whose reader went away: every write throws EPIPE. */
export const CLOSED_STDOUT = {
  write() {
    throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
  },
};

/**
 * B-931: the argv of a write the user approved after its dry run. The same argv with --dry-run first (it contacts
 * nothing: a request fails the test), then argv with --approve and the approveHash that dry run printed; argv as given
 * when it printed none (a read, a refused write, a usage error).
 */
export async function approvedArgv(argv, { approve: _approve, fetchImpl: _fetchImpl, seams: _seams, stdoutSink: _sink, ...options } = {}) {
  if (options.stdin?.[Symbol.asyncIterator]) throw new Error("approvedArgv: a stdin stream is read once; pass the script as a string");
  const end = argv.indexOf("--");
  const flagsEnd = end === -1 ? argv.length : end;
  const withFlags = (...flags) => [...argv.slice(0, flagsEnd), ...flags, ...argv.slice(flagsEnd)];
  // B-275: a dry run writes its document to --out as a run does, so it takes none here: the file stays the run's, and
  // --out is no part of what approveHash binds.
  const flags = argv.slice(0, flagsEnd);
  const dryFlags = flags.filter((arg, i) => arg !== "--out" && flags[i - 1] !== "--out" && !arg.startsWith("--out="));
  const noRequest = () => {
    throw new Error("approvedArgv: the dry run made a request");
  };
  const dry = await runCli([...dryFlags, "--dry-run", ...argv.slice(flagsEnd)], { ...options, fetchImpl: noRequest });
  return dry.json?.approveHash ? withFlags("--approve", dry.json.approveHash) : argv;
}

/**
 * FIX-139: `--raw` runs only where the last wrapped run read production as false, so a test that runs `--raw` gets
 * that cache for the instance it names (-i). `rawProduction: null` leaves the cache as it is, for the tests of the refusal.
 */
function primeRawProduction(env, argv, value, at) {
  const name = argv[argv.indexOf("-i") + 1];
  const file = path.join(env.AI4SNOW_HOME, "instances", `${name}.env`);
  if (argv.indexOf("-i") === -1 || !existsSync(file)) return;
  const host = /^SN_INSTANCE=(.+)$/m.exec(readFileSync(file, "utf8"))?.[1]?.trim();
  if (!host) return;
  const root = knowledgeDir(name, dataHome(env));
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const existing = liveFor(readLive(root), host);
  saveLive(root, existing ? { ...existing, production: value } : liveRecord(host, at, undefined, undefined, value));
}

/** Runs the CLI; with `approve: true` a write runs as the user approved its dry run (approvedArgv). */
export async function runCli(argv, options = {}) {
  if (options.approve) return runCli(await approvedArgv(argv, options), { ...options, approve: false });
  return runOnce(argv, options);
}

async function runOnce(
  argv,
  {
    env = testEnv(),
    fetchImpl,
    stdin = "",
    stdinIsTTY = false,
    now = () => FIXED_NOW,
    platform = process.platform,
    stdoutSink,
    stderrIsTTY = false,
    validate = true,
    cwd,
    execArgv,
    invariants = true,
    story,
    seams = {},
    entry = main,
    rawProduction = "false",
  } = {},
) {
  if (rawProduction && argv.includes("--raw")) primeRawProduction(env, argv, rawProduction, now());
  // B-279: the POSTs of sys.scripts.do and their answers, for the outcome invariants.
  const posts = [];
  const inner = fetchImpl ?? ((...args) => fetch(...args));
  const recording = async (url, init = {}) => {
    const isScript = (init.method ?? "GET") === "POST" && new URL(url).pathname.endsWith("/sys.scripts.do");
    const post = isScript ? { script: init.body ? (new URLSearchParams(init.body).get("script") ?? undefined) : undefined, text: "" } : undefined;
    if (post) posts.push(post);
    const response = await inner(url, init);
    if (post) {
      post.status = response.status;
      post.text = await response.clone().text();
    }
    return response;
  };
  let stdout = "";
  let stderr = "";
  const io = {
    stdout: stdoutSink ?? { write: (chunk) => ((stdout += chunk), true) },
    stderr: { write: (chunk) => ((stderr += chunk), true) },
    // A string or Buffer is piped as one chunk; an async iterable is used as is.
    stdin: stdin?.[Symbol.asyncIterator] ? stdin : Readable.from(stdin.length === 0 ? [] : [Buffer.from(stdin)]),
    stdinIsTTY,
    stdoutIsTTY: false,
    stderrIsTTY,
  };
  // execArgv: node's own flags as bin.ts passes them; none unless a test gives some (never the runner's).
  // story and seams: the CliDeps seams only tests inject (B-919), e.g. { story: { transport, signer, person, clock } }.
  // invokedAs: as bin.ts sets it when the shell runs `ai-4-snow …` (FIX-085); a test gives another through seams.
  // approvalKeyDir: a folder that is not there, so that no test reads the person's pinned key folder (B-913); a test
  // gives its own through seams.
  const deps = {
    fetchImpl: recording,
    now,
    env,
    platform,
    invokedAs: { name: "ai-4-snow", ownBin: false },
    approvalKeyDir: path.join(tmpdir(), `ai4snow-no-approval-key-${process.pid}-${++keylessRuns}`),
    ...(cwd ? { cwd } : {}),
    ...(execArgv ? { execArgv } : {}),
    ...(story ? { story } : {}),
    ...seams,
  };
  // entry: another build's main (B-241's mutants).
  const exit = await entry(argv, io, deps);
  let json;
  try {
    json = JSON.parse(stdout);
  } catch {
    json = undefined;
  }
  // Contract: every JSON document validates against its schema (B-003).
  if (json !== undefined && validate) assertSchema(json, exit);
  if (json !== undefined && invariants) {
    let journal;
    if (json.command === "run" && json.historyFile && json.instance) {
      const finished = readHistory(json.instance, dataDir(env)).at(-1)?.finished;
      if (finished) journal = finished.outcome;
    }
    assertOutcome({ argv, exit, json, posts, journal });
  }
  return { exit, stdout, stderr, json, env };
}
