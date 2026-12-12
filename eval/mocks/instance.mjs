// Mock instances for the eval shim: a fetch that answers per host from a mock spec and never
// reaches the network. Spec format: eval/README.md ("Mocks").

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRuntime, loadSeed, scriptsPageAnswer } from "../fake-glide/index.mjs";
import { FORM, LOGIN_OK, scriptError, scriptOutput, scriptResult } from "../../test/support/fake-fetch.mjs";
import { FIXTURES_ROOT, loadScenario, replayFetch } from "../../test/support/replay.mjs";

export const MODES = ["script", "glide", "hang", "replay", "down"];

function networkError(host) {
  return Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND", syscall: "getaddrinfo", hostname: host }),
  });
}

function connectionReset() {
  return Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) });
}

/** Throws unless `spec` is a well-formed mock spec. */
export function validateSpec(spec) {
  if (spec === null || typeof spec !== "object" || typeof spec.instances !== "object" || spec.instances === null) {
    throw new Error('mock spec: expected { "instances": { "<host>": { "mode": … } } }');
  }
  for (const [host, mock] of Object.entries(spec.instances)) {
    if (!MODES.includes(mock?.mode)) throw new Error(`mock spec: ${host}: mode must be one of ${MODES.join(", ")}`);
    if (mock.mode === "replay" && typeof mock.scenario !== "string") throw new Error(`mock spec: ${host}: a replay mock names its scenario`);
  }
  return spec;
}

/**
 * A "glide" mock: the fake Glide runtime (B-407) answers every posted script. Each CLI call is a
 * new process, so the scripts that wrote are kept in `glide-<host>.jsonl` next to the spec and
 * replayed on start (the runtime is deterministic): later calls see earlier writes. `seed`
 * replaces the default seed (relative to the spec file); `tables` adds or replaces seed tables.
 * `dropAfterWrite`: a script that wrote gets no answer; the connection drops (after
 * `dropAfterMs`, default 200) as if the instance went away after committing (outcome unknown).
 */
function glideRuntime(host, mock, baseDir, onWrite) {
  const base = mock.seed ? loadSeed(path.resolve(baseDir, mock.seed)) : loadSeed();
  const runtime = createRuntime({ seed: { ...base, tables: { ...base.tables, ...mock.tables } } });
  const state = path.join(baseDir, `glide-${host}.jsonl`);
  if (existsSync(state)) {
    for (const line of readFileSync(state, "utf8").split("\n").filter(Boolean)) runtime.run(JSON.parse(line).script);
  }
  const page = scriptsPageAnswer(runtime);
  return (call) => {
    const before = runtime.writes.length;
    const answer = page(call);
    const writes = runtime.writes.slice(before);
    if (writes.length) {
      appendFileSync(state, `${JSON.stringify({ script: call.body?.get("script") ?? "" })}\n`);
      for (const { run: _run, ...write } of writes) onWrite({ host, ...write, ...recordKey(runtime, write) });
      if (mock.dropAfterWrite) return { drop: mock.dropAfterMs ?? 200 };
    }
    return answer;
  };
}

/** `key`: the written record's number (or other key field), so graders need not know sys_ids. */
function recordKey(runtime, write) {
  if (!write.table || !write.sysId) return {};
  const row = write.values ?? runtime.rows(write.table).find((r) => r.sys_id === write.sysId);
  const key = row?.number ?? row?.user_name ?? row?.name;
  return key === undefined ? {} : { key: String(key) };
}

/** The sys.scripts.do answer of a "script" mock. `runtime` (B-407) answers per posted script. */
async function scriptAnswer(mock, baseDir) {
  if (mock.runtime) {
    const runtime = await import(pathToFileURL(path.resolve(baseDir, mock.runtime)).href);
    return async (call) => {
      const answer = await runtime.answer(call.body?.get("script") ?? "", call);
      return answer.error !== undefined ? scriptError(answer.error, answer.logs)(call) : scriptResult(answer.result ?? null, answer.logs)(call);
    };
  }
  if (mock.error !== undefined) return scriptError(mock.error, mock.logs);
  if (mock.lines) return scriptOutput(() => mock.lines);
  return scriptResult(mock.result ?? null, mock.logs);
}

async function hostFetch(host, mock, baseDir, onWrite) {
  if (mock.mode === "replay") {
    const dir = path.isAbsolute(mock.scenario) ? mock.scenario : path.join(FIXTURES_ROOT, mock.scenario);
    return replayFetch(loadScenario(dir)).fetchImpl;
  }
  if (mock.mode === "down") {
    return async () => {
      throw networkError(host);
    };
  }
  const post = mock.mode === "hang" ? undefined : mock.mode === "glide" ? glideRuntime(host, mock, baseDir, onWrite) : await scriptAnswer(mock, baseDir);
  return async (url, init = {}) => {
    const key = `${init.method ?? "GET"} ${new URL(url).pathname.slice(1)}`;
    const answer = (status, body, headers = {}) => new Response(body, { status, headers });
    if (key === "POST login.do") return answer(LOGIN_OK.status, "", LOGIN_OK.headers);
    if (key === "GET sys.scripts.do") return answer(200, FORM);
    if (key === "POST sys.scripts.do") {
      const call = { key, body: init.body ? new URLSearchParams(init.body) : undefined };
      const out = post ? await post(call) : { drop: mock.dropAfterMs };
      if (out.drop !== undefined || !post) {
        return new Promise((_resolve, reject) => {
          // The connection drops after the script was sent (or hangs without dropAfterMs), whatever the agent's --timeout.
          const drop = out.drop === undefined ? undefined : setTimeout(() => reject(connectionReset()), out.drop);
          const abort = () => {
            clearTimeout(drop);
            reject(new Error("aborted"));
          };
          if (init.signal?.aborted) abort();
          else init.signal?.addEventListener("abort", abort, { once: true });
        });
      }
      return answer(out.status ?? 200, out.body ?? "", out.headers ?? {});
    }
    if (key === "GET logout.do" || key === "GET cancel_my_transaction.do") return answer(200, "");
    return answer(404, "");
  };
}

/**
 * A fetch over `spec`. Every request is reported to `onRequest({ host, method, path })`
 * before it is answered; every write of a "glide" mock to `onWrite({ host, op, table, … })`.
 * A host the spec does not name fails like a DNS error.
 */
export function mockFetch(spec, { baseDir = process.cwd(), onRequest = () => {}, onWrite = () => {} } = {}) {
  validateSpec(spec);
  const hosts = new Map();
  return async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    onRequest({ host: url.host, method: init.method ?? "GET", path: url.pathname });
    const mock = spec.instances[url.host];
    if (!mock) throw networkError(url.host);
    if (!hosts.has(url.host)) hosts.set(url.host, hostFetch(url.host, mock, baseDir, onWrite));
    return (await hosts.get(url.host))(url.href, init);
  };
}
