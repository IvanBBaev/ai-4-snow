// Replays a recorded (or synthetic) scenario through the fake fetch: each request
// the CLI sends must be the next exchange of the scenario, and gets that
// exchange's response. Format and rules: test/fixtures/README.md.
//
//   const replay = replayFetch(loadScenario(dir));
//   await runCli([...], { fetchImpl: replay.fetchImpl });
//   replay.assertComplete();

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fakeFetch, nonceOf } from "./fake-fetch.mjs";

export const FIXTURES_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

/** Form fields whose value changes per run: only their presence is checked. */
export const VOLATILE_FIELDS = Object.freeze(["script", "user_password"]);

const METHODS = new Set(["GET", "POST"]);
const META_FILE = "scenario.json";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Throws a descriptive error unless `value` is a well-formed exchange. */
export function validateExchange(value, where = "exchange") {
  const fail = (why) => {
    throw new Error(`${where}: ${why}`);
  };
  if (!isPlainObject(value)) fail("must be an object");
  const extra = Object.keys(value).filter((key) => !["request", "response", "note"].includes(key));
  if (extra.length) fail(`unknown key(s) ${extra.join(", ")}`);
  const { request, response } = value;
  if (!isPlainObject(request)) fail("request must be an object");
  if (!METHODS.has(request.method)) fail(`request.method must be GET or POST, got ${JSON.stringify(request.method)}`);
  if (typeof request.path !== "string" || !/^\/[^?#\s]*$/.test(request.path)) fail("request.path must be an absolute path without query, e.g. /login.do");
  if (request.form !== undefined) {
    if (!isPlainObject(request.form) || !Object.values(request.form).every((v) => typeof v === "string")) fail("request.form must map field names to strings");
  }
  const extraRequest = Object.keys(request).filter((key) => !["method", "path", "form"].includes(key));
  if (extraRequest.length) fail(`unknown request key(s) ${extraRequest.join(", ")}`);
  if (!isPlainObject(response)) fail("response must be an object");
  if (!Number.isInteger(response.status) || response.status < 200 || response.status > 599) fail("response.status must be an HTTP status 200-599");
  if (!isPlainObject(response.headers)) fail("response.headers must be an object");
  for (const [name, header] of Object.entries(response.headers)) {
    if (name !== name.toLowerCase()) fail(`response header names are lower-case (${name})`);
    const values = Array.isArray(header) ? header : [header];
    if (!values.every((v) => typeof v === "string")) fail(`response.headers.${name} must be a string or an array of strings`);
  }
  if (typeof response.body !== "string") fail("response.body must be a string");
  const extraResponse = Object.keys(response).filter((key) => !["status", "headers", "body"].includes(key));
  if (extraResponse.length) fail(`unknown response key(s) ${extraResponse.join(", ")}`);
  return value;
}

/**
 * Loads a scenario directory: every `*.json` except scenario.json is one exchange,
 * replayed in file-name order; scenario.json holds the metadata.
 */
export function loadScenario(dir) {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json") && f !== META_FILE)
    .sort();
  if (files.length === 0) throw new Error(`${dir}: no exchange files`);
  const exchanges = files.map((file) => {
    const where = path.join(dir, file);
    return { file, ...validateExchange(JSON.parse(readFileSync(where, "utf8")), where) };
  });
  const metaFile = path.join(dir, META_FILE);
  if (!existsSync(metaFile)) throw new Error(`${dir}: missing ${META_FILE}`);
  const meta = JSON.parse(readFileSync(metaFile, "utf8"));
  if (typeof meta.synthetic !== "boolean") throw new Error(`${metaFile}: "synthetic" must be true or false`);
  return { dir, name: path.relative(FIXTURES_ROOT, dir).split(path.sep).join("/"), meta, exchanges };
}

/** Every scenario directory (one holding a scenario.json) under `root`. */
export function listScenarios(root = FIXTURES_ROOT) {
  const found = [];
  const walk = (dir) => {
    const entries = readdirSync(dir).sort();
    if (entries.includes(META_FILE)) found.push(dir);
    for (const entry of entries) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
    }
  };
  if (existsSync(root)) walk(root);
  return found;
}

function requestKey(request) {
  return `${request.method} ${request.path.slice(1)}`;
}

/** Fixture headers ({name: string | string[]}) as pairs, so repeated set-cookie headers survive. */
function headerPairs(headers) {
  return Object.entries(headers).flatMap(([name, value]) => (Array.isArray(value) ? value : [value]).map((v) => [name, v]));
}

/** Differences between the recorded form and the form the CLI sent. */
function formMismatches(expected, actual, volatile) {
  if (!expected) return [];
  if (!actual) return ["no form was sent"];
  const problems = [];
  for (const [name, value] of Object.entries(expected)) {
    if (!actual.has(name)) problems.push(`field ${name} is missing`);
    else if (!volatile.includes(name) && actual.get(name) !== value) {
      problems.push(`field ${name} is ${JSON.stringify(actual.get(name))}, recorded ${JSON.stringify(value)}`);
    }
  }
  return problems;
}

/**
 * A fake fetch that serves `scenario` (from loadScenario, or a plain array of
 * exchanges) in order. Fields listed in a recorded form must be sent with the
 * same value (volatile fields: present); extra sent fields are allowed.
 * Returns the fakeFetch handle plus `mismatches`, `remaining()` and
 * `assertComplete()`.
 */
/**
 * Recorded script answers carry the wrapper markers with this placeholder instead of the
 * recording's random nonce (B-013); replay substitutes the nonce of the script the CLI posts.
 */
export const NONCE_PLACEHOLDER = "{{NONCE}}";

export function replayFetch(scenario, { volatile = VOLATILE_FIELDS } = {}) {
  const exchanges = Array.isArray(scenario) ? scenario : scenario.exchanges;
  exchanges.forEach((e, i) => validateExchange({ request: e.request, response: e.response }, e.file ?? `exchange ${i + 1}`));
  const mismatches = [];
  let cursor = 0;
  const answer = (call) => {
    const next = exchanges[cursor];
    const label = `request ${cursor + 1} (${call.key})`;
    if (!next) {
      mismatches.push(`${label}: the scenario has no more exchanges`);
      return undefined;
    }
    if (requestKey(next.request) !== call.key) {
      mismatches.push(`${label}: expected ${requestKey(next.request)}`);
      return undefined;
    }
    const problems = formMismatches(next.request.form, call.body, volatile);
    if (problems.length) {
      mismatches.push(`${label}: ${problems.join("; ")}`);
      return undefined;
    }
    cursor += 1;
    const body = next.response.body.includes(NONCE_PLACEHOLDER)
      ? next.response.body.split(NONCE_PLACEHOLDER).join(nonceOf(call.body?.get("script")))
      : next.response.body;
    return { status: next.response.status, headers: headerPairs(next.response.headers), body };
  };
  const answers = Object.fromEntries(exchanges.map((e) => [requestKey(e.request), answer]));
  const fake = fakeFetch(answers);
  return {
    ...fake,
    mismatches,
    remaining: () => exchanges.slice(cursor).map((e) => e.file ?? requestKey(e.request)),
    assertComplete() {
      const problems = [
        ...mismatches,
        ...fake.unexpected.filter((key) => !(key in answers)).map((key) => `unexpected request ${key}`),
        ...exchanges.slice(cursor).map((e) => `exchange not replayed: ${e.file ?? requestKey(e.request)}`),
      ];
      if (problems.length) throw new Error(`replay did not match the scenario:\n  ${problems.join("\n  ")}`);
    },
  };
}
