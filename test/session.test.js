import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { probe, runScript } from "../build/runner.js";
import { activeAuthFailure, AUTH_BACKOFF_MS, authFailFile, recordAuthFailure } from "../build/session.js";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { tempDir } from "./support/tmp.mjs";

const profile = { name: "dev", baseUrl: "https://dev1.service-now.com", user: "admin", password: "s3cret-pw", protected: false, file: "" };
const LOGIN_PAGE = { body: '<form action="login.do"><input name="user_password"></form>' };
const REJECTED = scriptsBackground(scriptResult(1), { "POST login.do": LOGIN_PAGE, "GET sys.scripts.do": LOGIN_PAGE });
const T0 = Date.parse("2026-01-02T03:04:05.000Z");
const MINUTE = 60_000;

function session(home, now, extra = {}) {
  return { home, now: () => now, ...extra };
}

test("a failed sign-in writes auth-fail.json under the home folder, without credentials", async () => {
  const home = tempDir("ai4snow-backoff-");
  const result = await runScript(profile, "return 1;", { fetchImpl: fakeFetch(REJECTED).fetchImpl, ...session(home, T0) });
  assert.deepEqual([result.failure, result.reason, result.ran], ["auth", "credentials", "no"]);
  const file = authFailFile(home, "dev");
  assert.equal(file, path.join(home, "state", "dev", "auth-fail.json"));
  const text = readFileSync(file, "utf8");
  assert.deepEqual(JSON.parse(text), { v: 1, at: "2026-01-02T03:04:05.000Z", reason: "credentials" });
  assert.doesNotMatch(text, /s3cret|admin/);
});

test("a second attempt within the window is refused locally and makes zero requests", async () => {
  const home = tempDir("ai4snow-backoff-");
  await runScript(profile, "return 1;", { fetchImpl: fakeFetch(REJECTED).fetchImpl, ...session(home, T0) });
  for (const attempt of [
    (fetchImpl) => runScript(profile, "return 1;", { fetchImpl, ...session(home, T0 + 5 * MINUTE) }),
    (fetchImpl) => probe(profile, { fetchImpl, ...session(home, T0 + 14 * MINUTE) }),
  ]) {
    const instance = fakeFetch({});
    const result = await attempt(instance.fetchImpl);
    assert.deepEqual(instance.calls, []);
    assert.deepEqual([result.ok, result.failure, result.reason, result.ran], [false, "auth", "backoff", "no"]);
    assert.match(result.message, /reason credentials/);
    assert.match(result.message, /did not run/);
    assert.match(result.hint, /README → Authentication/);
    assert.doesNotMatch(`${result.message} ${result.hint}`, /--allow-protected|--retry-auth/);
  }
  // The refusal does not extend the window.
  assert.equal(JSON.parse(readFileSync(authFailFile(home, "dev"), "utf8")).at, "2026-01-02T03:04:05.000Z");
});

test("--retry-auth bypasses the backoff, and a successful sign-in clears it", async () => {
  const home = tempDir("ai4snow-backoff-");
  await runScript(profile, "return 1;", { fetchImpl: fakeFetch(REJECTED).fetchImpl, ...session(home, T0) });
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const result = await runScript(profile, "return 1;", { fetchImpl: instance.fetchImpl, ...session(home, T0 + MINUTE, { retryAuth: true }) });
  assert.equal(result.ok, true);
  assert.deepEqual(instance.log(), ["POST login.do", "GET sys.scripts.do", "POST sys.scripts.do", "GET logout.do"]);
  assert.equal(existsSync(authFailFile(home, "dev")), false);
});

test("the window lasts 15 minutes and is per instance", async () => {
  const home = tempDir("ai4snow-backoff-");
  await runScript(profile, "return 1;", { fetchImpl: fakeFetch(REJECTED).fetchImpl, ...session(home, T0) });
  const other = await probe({ ...profile, name: "qa" }, { fetchImpl: fakeFetch(scriptsBackground(undefined)).fetchImpl, ...session(home, T0 + MINUTE) });
  assert.equal(other.ok, true);
  const later = fakeFetch(scriptsBackground(undefined));
  const result = await probe(profile, { fetchImpl: later.fetchImpl, ...session(home, T0 + AUTH_BACKOFF_MS) });
  assert.equal(result.ok, true);
  assert.equal(later.calls[0].key, "POST login.do");
});

test("an instance failure does not start a backoff; an expired session does not either", async () => {
  const home = tempDir("ai4snow-backoff-");
  const maintenance = await probe(profile, {
    fetchImpl: fakeFetch(scriptsBackground(undefined, { "POST login.do": { status: 503, body: "" } })).fetchImpl,
    ...session(home, T0),
  });
  assert.deepEqual([maintenance.failure, maintenance.reason], ["instance", "maintenance"]);
  const expired = await runScript(profile, "return 1;", { fetchImpl: fakeFetch(scriptsBackground(LOGIN_PAGE)).fetchImpl, ...session(home, T0) });
  assert.deepEqual([expired.failure, expired.reason, expired.ran], ["auth", "session_expired", "no"]);
  assert.equal(existsSync(authFailFile(home, "dev")), false);
});

test("without a home folder there is no backoff (library use)", async () => {
  const first = await runScript(profile, "return 1;", { fetchImpl: fakeFetch(REJECTED).fetchImpl });
  assert.equal(first.reason, "credentials");
  const second = await runScript(profile, "return 1;", { fetchImpl: fakeFetch(REJECTED).fetchImpl });
  assert.equal(second.reason, "credentials");
});

test("an unreadable record is ignored; a clock that went back never blocks longer than one window", () => {
  const home = tempDir("ai4snow-backoff-");
  const file = authFailFile(home, "dev");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "{not json");
  assert.equal(
    activeAuthFailure(home, "dev", () => T0),
    undefined,
  );
  recordAuthFailure(home, "dev", "locked", () => T0);
  assert.equal(activeAuthFailure(home, "dev", () => T0 + 10 * MINUTE).remainingMs, 5 * MINUTE);
  assert.equal(activeAuthFailure(home, "dev", () => T0 - 10 * MINUTE).reason, "locked");
  assert.equal(
    activeAuthFailure(home, "dev", () => T0 - AUTH_BACKOFF_MS),
    undefined,
  );
});

test("an unknown page's excerpt never carries the password", async () => {
  const page = { body: `<p>Unexpected: ${profile.password}</p>` };
  const result = await probe(profile, { fetchImpl: fakeFetch(scriptsBackground(undefined, { "GET sys.scripts.do": page })).fetchImpl });
  assert.equal(result.reason, "unknown");
  assert.equal(result.excerpt, "Unexpected: [redacted]");
});
