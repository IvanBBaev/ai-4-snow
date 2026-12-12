// Mock instances for the eval shim: a fetch that answers per host from a mock spec and never
// reaches the network. Spec format: eval/README.md ("Mocks").

import path from "node:path";
import { pathToFileURL } from "node:url";
import { FORM, LOGIN_OK, scriptError, scriptOutput, scriptResult } from "../../test/support/fake-fetch.mjs";
import { FIXTURES_ROOT, loadScenario, replayFetch } from "../../test/support/replay.mjs";

export const MODES = ["script", "hang", "replay", "down"];

function networkError(host) {
  return Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND", syscall: "getaddrinfo", hostname: host }) });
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

async function hostFetch(host, mock, baseDir) {
  if (mock.mode === "replay") {
    const dir = path.isAbsolute(mock.scenario) ? mock.scenario : path.join(FIXTURES_ROOT, mock.scenario);
    return replayFetch(loadScenario(dir)).fetchImpl;
  }
  if (mock.mode === "down") {
    return async () => {
      throw networkError(host);
    };
  }
  const post = mock.mode === "hang" ? undefined : await scriptAnswer(mock, baseDir);
  return async (url, init = {}) => {
    const key = `${init.method ?? "GET"} ${new URL(url).pathname.slice(1)}`;
    const answer = (status, body, headers = {}) => new Response(body, { status, headers });
    if (key === "POST login.do") return answer(LOGIN_OK.status, "", LOGIN_OK.headers);
    if (key === "GET sys.scripts.do") return answer(200, FORM);
    if (key === "POST sys.scripts.do") {
      if (!post) {
        return new Promise((_resolve, reject) => {
          const abort = () => reject(new Error("aborted"));
          if (init.signal?.aborted) abort();
          else init.signal?.addEventListener("abort", abort, { once: true });
        });
      }
      const call = { key, body: init.body ? new URLSearchParams(init.body) : undefined };
      const out = await post(call);
      return answer(out.status ?? 200, out.body ?? "", out.headers ?? {});
    }
    if (key === "GET logout.do" || key === "GET cancel_my_transaction.do") return answer(200, "");
    return answer(404, "");
  };
}

/**
 * A fetch over `spec`. Every request is reported to `onRequest({ host, method, path })`
 * before it is answered. A host the spec does not name fails like a DNS error.
 */
export function mockFetch(spec, { baseDir = process.cwd(), onRequest = () => {} } = {}) {
  validateSpec(spec);
  const hosts = new Map();
  return async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    onRequest({ host: url.host, method: init.method ?? "GET", path: url.pathname });
    const mock = spec.instances[url.host];
    if (!mock) throw networkError(url.host);
    if (!hosts.has(url.host)) hosts.set(url.host, hostFetch(url.host, mock, baseDir));
    return (await hosts.get(url.host))(url.href, init);
  };
}
