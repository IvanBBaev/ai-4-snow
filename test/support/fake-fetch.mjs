// A scripted fake instance. Answers are keyed by "METHOD page" (e.g. "POST login.do").
// An answer is { status, body, headers }, a function (call) => answer, or an array
// consumed one answer per request. Any other request is recorded in `unexpected`
// and throws, so a test can assert the exact request log.

import { markersFor } from "../../build/protocol.js";

export const LOGIN_OK = { status: 302, body: "", headers: { "set-cookie": "JSESSIONID=abc; Path=/; HttpOnly", location: "welcome.do" } };
export const FORM =
  '<form><textarea name="script"></textarea><input type="hidden" name="sysparm_ck" value="tok123">' +
  '<input type="checkbox" name="record_for_rollback"></form>';

/** The per-run nonce the runner put into the wrapped script it posted. */
export function nonceOf(script) {
  const nonce = script?.match(/"nonce":"([0-9a-f]+)"/)?.[1];
  if (!nonce) throw new Error("the posted script carries no wrapper nonce");
  return nonce;
}

/**
 * An answer of sys.scripts.do whose lines are built from the posted script's markers. `header` is
 * the markup the platform writes between its completion line and the output (its own links).
 */
export function scriptOutput(build, { header = "" } = {}) {
  return (call) => {
    const lines = build(markersFor(nonceOf(call.body?.get("script")))).map((line) =>
      typeof line === "string" ? `*** Script: ${escapeHtml(line)}<BR/>` : `${escapeHtml(line.platform)}<BR/>`,
    );
    return { body: `Script completed in scope global: script${header}<PRE>${lines.join("")}</PRE>` };
  };
}

/** A line for scriptOutput that the platform writes itself, without the print prefix (a business rule's Evaluator: error). */
export function platformLine(text) {
  return { platform: text };
}

/** The meta marker's minimal payload, as the wrapper prints it when no property or message comes back. */
const META = JSON.stringify({ capture: {} });

/** The answer of sys.scripts.do to a script that returned `value` after printing `logs`; the meta marker follows, as the wrapper prints it. */
export function scriptResult(value, logs = []) {
  return scriptOutput((markers) => [...logs, `${markers.result}${JSON.stringify(value)}`, `${markers.meta}${META}`]);
}

/** The answer of sys.scripts.do to a script that threw `error` (wrapper shape) after printing `logs`; the meta marker follows. */
export function scriptError(error, logs = []) {
  return scriptOutput((markers) => [...logs, `${markers.error}${JSON.stringify(error)}`, `${markers.meta}${META}`]);
}

function escapeHtml(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Login, form, one script POST answered with `post`, logout. */
export function scriptsBackground(post, extra = {}) {
  return { "POST login.do": LOGIN_OK, "GET sys.scripts.do": { body: FORM }, "POST sys.scripts.do": post, "GET logout.do": { body: "" }, ...extra };
}

export function fakeFetch(answers) {
  const calls = [];
  const unexpected = [];
  async function fetchImpl(url, init = {}) {
    const method = init.method ?? "GET";
    const page = new URL(url).pathname.slice(1);
    const key = `${method} ${page}`;
    const call = {
      key,
      method,
      page,
      cookie: init.headers?.Cookie,
      userAgent: init.headers?.["User-Agent"],
      body: init.body ? new URLSearchParams(init.body) : undefined,
      signal: init.signal,
    };
    calls.push(call);
    let answer = answers[key];
    if (Array.isArray(answer)) answer = answer.shift();
    if (typeof answer === "function") answer = await answer(call);
    if (!answer) {
      unexpected.push(key);
      throw new Error(`unexpected request: ${key}`);
    }
    return new Response(answer.body ?? "", { status: answer.status ?? 200, headers: new Headers(answer.headers ?? {}) });
  }
  return { fetchImpl, calls, unexpected, log: () => calls.map((c) => c.key) };
}
