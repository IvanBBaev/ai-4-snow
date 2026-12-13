// The live test tier (T5): gating, the live and replay targets, and record mode.
// Rules: test/live/README.md. Nothing here runs under `npm test` / `npm run check`:
// the live target is only built when resolveLiveTier() says "ready", which needs
// AI4SNOW_LIVE_INSTANCE *and* the test/live/enable.mjs preload of `npm run test:live`.

import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configHome, loadInstance } from "../../build/config.js";
import { displayPath } from "../../scripts/identifier-gate.mjs";
import { PLACEHOLDER, formatSummary, sanitizeScenario } from "../../scripts/sanitize-fixture.mjs";
import { runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { denyListMatcher, scanText } from "../support/fixture-guard.mjs";
import { loadScenario, replayFetch } from "../support/replay.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "..", "..");
export const LIVE_FIXTURES = path.join(here, "fixtures");

/** Set by test/live/enable.mjs, which only `npm run test:live` preloads. */
export const LIVE_TIER_ENABLED = Symbol.for("ai-4-snow.live-tier");

/** Personal developer instances only (R-27, OD-06). */
export const PDI_HOST = /^dev\d+\.service-now\.com$/;

/** Load limits (reviews/05 §5.4). */
export const MAX_LIVE_SCRIPTS = 30;
export const PACE_MS = 500;

/** Write APIs no live script may contain: the tier is read-only. */
export const WRITE_API =
  /\.(?:insert|update|updateMultiple|deleteRecord|deleteMultiple|setWorkflow|applyChanges|autoSysFields)\s*\(|\bgs\.(?:setProperty|setPreference)\s*\(|\bGlideSysAttachment\b|\bsetValue\s*\(/;

export function liveTierEnabled() {
  return globalThis[LIVE_TIER_ENABLED] === true;
}

function isInside(child, parent) {
  const real = (p) => {
    // The deepest existing ancestor decides (a record dir need not exist yet).
    let probe = path.resolve(p);
    const rest = [];
    while (!existsSync(probe) && path.dirname(probe) !== probe) {
      rest.unshift(path.basename(probe));
      probe = path.dirname(probe);
    }
    return path.join(realpathSync(probe), ...rest);
  };
  const relative = path.relative(real(parent), real(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** Hosts from the allow-list file: one per line, `#` comments, case-insensitive. */
export function readAllowList(file) {
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, "").trim().toLowerCase())
    .filter(Boolean);
}

export function allowListFile(env) {
  return path.resolve(env.AI4SNOW_LIVE_ALLOWLIST?.trim() || path.join(configHome(env), "live-allowlist"));
}

/**
 * Decides whether the live tier may run: { state: "skip", reason } (not asked for, or
 * not started by `npm run test:live`), { state: "refuse", reason } (asked for, but the
 * target is not a safe one), or { state: "ready", profile, host, recordDir? }.
 * Nothing is read from disk until AI4SNOW_LIVE_INSTANCE is set and the tier is enabled.
 */
export function resolveLiveTier({ env = process.env, enabled = liveTierEnabled(), repoRoot = REPO_ROOT } = {}) {
  const name = env.AI4SNOW_LIVE_INSTANCE?.trim();
  if (!name) return { state: "skip", reason: "live tier off: set AI4SNOW_LIVE_INSTANCE=<profile> and run npm run test:live" };
  if (!enabled) return { state: "skip", reason: "live tier off: npm test and npm run check never run it; use npm run test:live" };
  const refuse = (reason) => ({ state: "refuse", reason });
  if (/^pull_request/.test(env.GITHUB_EVENT_NAME ?? "")) return refuse("never on pull requests (forks must not reach the PDI or its secrets)");
  let profile;
  try {
    profile = loadInstance(name, env);
  } catch (error) {
    return refuse(`profile "${name}": ${error instanceof Error ? error.message : String(error)}`);
  }
  if (profile.protected) return refuse(`profile "${name}" is protected (SN_PROTECTED is not false); the live tier runs only on an unprotected PDI`);
  const host = new URL(profile.baseUrl).host.toLowerCase();
  if (!PDI_HOST.test(host))
    return refuse(`profile "${name}" is not a personal developer instance (dev<digits>.service-now.com); fixtures and live runs come from a PDI only (R-27)`);
  const allowList = allowListFile(env);
  if (isInside(allowList, repoRoot)) return refuse(`the allow-list ${allowList} is inside the repository; keep it outside (AI4SNOW_LIVE_ALLOWLIST)`);
  if (!existsSync(allowList)) return refuse(`no allow-list at ${allowList}; add the PDI host there (one host per line) or point AI4SNOW_LIVE_ALLOWLIST at it`);
  if (!readAllowList(allowList).includes(host)) return refuse(`the host of profile "${name}" is not in the allow-list ${allowList}`);
  const ready = { state: "ready", profile, host };
  const record = env.AI4SNOW_RECORD_DIR?.trim();
  if (record) {
    const recordDir = path.resolve(record);
    if (isInside(recordDir, repoRoot))
      return refuse(`AI4SNOW_RECORD_DIR ${recordDir} is inside the repository; record outside it, review, then copy the sanitized files`);
    ready.recordDir = recordDir;
  }
  return ready;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wraps fetch so every exchange is kept (in memory only) in the B-109 fixture shape. */
export function recordingFetch(fetchImpl, exchanges = []) {
  async function recorder(url, init = {}) {
    const response = await fetchImpl(url, init);
    const body = await response.text();
    const request = { method: init.method ?? "GET", path: new URL(url).pathname };
    if (init.body) request.form = Object.fromEntries(new URLSearchParams(String(init.body)));
    const headers = {};
    response.headers.forEach((value, name) => {
      if (name !== "set-cookie") headers[name] = value;
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) headers["set-cookie"] = cookies;
    exchanges.push({ request, response: { status: response.status, headers, body } });
    return new Response(body, { status: response.status, headers: response.headers });
  }
  return { fetchImpl: recorder, exchanges };
}

function exchangeName(exchange, index) {
  const { method, path: page } = exchange.request;
  const name =
    page === "/login.do"
      ? "login"
      : page === "/logout.do"
        ? "logout"
        : page === "/sys.scripts.do"
          ? method === "GET"
            ? "form"
            : "script"
          : page.slice(1).replace(/[^a-z0-9]+/gi, "-");
  return `${String(index + 1).padStart(2, "0")}-${name}.json`;
}

/**
 * Sanitizes a recorded scenario (scripts/sanitize-fixture.mjs) and writes it to
 * `<dir>/<id>/`, plus `<dir>/<id>.summary.txt`. Raw exchanges never reach the disk:
 * if the sanitized text still holds the password, the host, or anything the fixture
 * guard flags, nothing is written and this throws.
 */
export function writeRecording({ dir, id, exchanges, meta, host, user, password, matcher = denyListMatcher() }) {
  const entries = exchanges.map((exchange, i) => ({ name: exchangeName(exchange, i), exchange }));
  const result = sanitizeScenario(entries, { hosts: [host], users: [user], meta });
  const files = [...result.entries.map(({ name, exchange }) => [name, exchange]), ["scenario.json", result.meta]].map(([name, value]) => [
    name,
    `${JSON.stringify(value, null, 2)}\n`,
  ]);
  const problems = [];
  for (const [name, text] of files) {
    // Exchange names come from request paths: shown as the identifier gate prints paths, and a
    // name that holds a deny-list entry is never written.
    const shown = displayPath(name, { matcher });
    if (matcher?.scan(name).length) problems.push(`${shown}: a deny-list entry in the file name`);
    if (password && text.includes(password)) problems.push(`${shown}: the password`);
    if (text.toLowerCase().includes(host.toLowerCase()) && host !== PLACEHOLDER.host) problems.push(`${shown}: the instance host`);
    for (const piece of [text, ...jsonStrings(JSON.parse(text))]) {
      for (const finding of scanText(piece, { matcher })) problems.push(`${shown}: ${finding.rule}`);
    }
  }
  if (problems.length) throw new Error(`recording ${id} not written; the sanitized output still holds:\n  ${[...new Set(problems)].join("\n  ")}`);
  const out = path.join(dir, id);
  mkdirSync(out, { recursive: true });
  for (const [name, text] of files) writeFileSync(path.join(out, name), text);
  const summary = formatSummary(result.summary, `${entries.length} exchange(s) -> ${out}`);
  writeFileSync(path.join(dir, `${id}.summary.txt`), summary);
  return { dir: out, summary, files: files.map(([name]) => name) };
}

function* jsonStrings(value) {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) for (const item of value) yield* jsonStrings(item);
  else if (value && typeof value === "object") for (const item of Object.values(value)) yield* jsonStrings(item);
}

function assertReadOnly(argv, stdin) {
  if (argv[0] === "run" && WRITE_API.test(stdin)) throw new Error("the live tier is read-only: this script calls a write API");
}

/**
 * The live target: every CLI call goes to the PDI through `fetchImpl` (the real fetch
 * by default) with a throw-away config folder holding a copy of the profile. In record
 * mode each scenario's exchanges are sanitized and written to `recordDir`.
 */
export function liveTier(
  config,
  { fetchImpl = (...args) => globalThis.fetch(...args), pace = PACE_MS, maxScripts = MAX_LIVE_SCRIPTS, now = () => new Date() } = {},
) {
  const { profile, host, recordDir } = config;
  const env = testEnv();
  chmodSync(writeInstance(env, profile.name, { host, user: profile.user, password: profile.password, protected: false }), 0o600);
  let calls = 0;
  let scripts = 0;
  return {
    mode: "live",
    open(scenario) {
      const recorder = recordDir ? recordingFetch(fetchImpl) : undefined;
      const runs = [];
      return {
        mode: "live",
        async cli(argv, { stdin = "" } = {}) {
          assertReadOnly(argv, stdin);
          if (argv[0] === "run" && ++scripts > maxScripts) throw new Error(`more than ${maxScripts} scripts in one live run`);
          if (calls++ > 0 && pace > 0) await delay(pace);
          const started = Date.now();
          const result = await runCli([...argv, "-i", profile.name], { env, fetchImpl: recorder?.fetchImpl ?? fetchImpl, stdin, now: () => Date.now() });
          runs.push({ argv, stdin, result });
          return { ...result, elapsedMs: Date.now() - started };
        },
        finish() {
          if (!recorder || runs.length === 0) return undefined;
          const [first] = runs;
          const { ok, failure, ran } = first.result.json ?? {};
          const meta = {
            synthetic: false,
            description: `Live tier: ${scenario.title}`,
            family: null,
            buildTag: null,
            recordedAt: now().toISOString().slice(0, 10),
            live: scenario.id,
            run: { argv: first.argv, stdin: first.stdin },
            expect: { exit: first.result.exit, json: Object.fromEntries(Object.entries({ ok, failure, ran }).filter(([, v]) => v !== undefined)) },
          };
          return writeRecording({ dir: recordDir, id: scenario.id, exchanges: recorder.exchanges, meta, host, user: profile.user, password: profile.password });
        },
      };
    },
  };
}

/**
 * The dry-run target: every CLI call is answered from the scenario's replay fixture
 * (test/live/fixtures/<id>, B-109 format) through the replay harness. `scenario.replay`
 * may `expand` the exchanges, and may `hang` a request key (e.g. "POST /sys.scripts.do"):
 * such a request never reaches the replay (its fixture holds no exchange for it) and is
 * held until the CLI aborts it; `onHang` lets a test advance mocked timers instead of waiting.
 */
export function replayTier({ fixturesRoot = LIVE_FIXTURES } = {}) {
  return {
    mode: "replay",
    open(scenario, { onHang } = {}) {
      const { fixture = scenario.id, expand, hang } = scenario.replay ?? {};
      const loaded = loadScenario(path.join(fixturesRoot, fixture));
      const replay = replayFetch(expand ? expand(loaded.exchanges) : loaded.exchanges);
      const env = testEnv();
      writeInstance(env, "fixture", { host: PLACEHOLDER.host, user: PLACEHOLDER.user, password: PLACEHOLDER.password, protected: false });
      const fetchImpl = (url, init = {}) => {
        const key = `${init.method ?? "GET"} ${new URL(url).pathname}`;
        if (key !== hang) return replay.fetchImpl(url, init);
        return new Promise((resolve, reject) => {
          const { signal } = init;
          if (!signal) return reject(new Error(`${key} hangs, but the CLI sent no abort signal`));
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          onHang?.();
        });
      };
      return {
        mode: "replay",
        async cli(argv, { stdin = "" } = {}) {
          assertReadOnly(argv, stdin);
          const started = Date.now();
          const result = await runCli([...argv, "-i", "fixture"], { env, fetchImpl, stdin });
          return { ...result, elapsedMs: Date.now() - started };
        },
        finish() {
          replay.assertComplete();
        },
      };
    },
  };
}
