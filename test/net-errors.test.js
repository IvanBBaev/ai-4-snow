import { test } from "node:test";
import assert from "node:assert/strict";
import { describeNetworkError, networkErrorMessage, stripQuery, stripUrlQueries } from "../build/net-errors.js";
import { probe, runScript } from "../build/runner.js";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";

const profile = { name: "dev", baseUrl: "https://dev.example.test", user: "admin", password: "pw", protected: false };

/** What Node's fetch throws: a TypeError whose cause is the system/TLS error. */
function fetchFailed(code, extra = {}) {
  return new TypeError("fetch failed", { cause: Object.assign(new Error(`cause ${code}`), { code, ...extra }) });
}

const throwing = (error) => () => {
  throw error;
};

test("SELF_SIGNED_CERT_IN_CHAIN under a TypeError gives the code and a NODE_EXTRA_CA_CERTS hint", async () => {
  const result = await runScript(profile, "return 1;", { fetchImpl: throwing(fetchFailed("SELF_SIGNED_CERT_IN_CHAIN")) });
  assert.equal(result.failure, "transport");
  assert.equal(result.ran, "no");
  assert.equal(result.cause.code, "SELF_SIGNED_CERT_IN_CHAIN");
  assert.match(result.cause.hint, /NODE_EXTRA_CA_CERTS/);
  assert.deepEqual(Object.keys(result.cause), ["code", "hint"]);
  assert.match(result.message, /^fetch failed \(SELF_SIGNED_CERT_IN_CHAIN\) during login; the script did not run$/);
});

test("ENOTFOUND gives a DNS/proxy hint and names the syscall and host", async () => {
  const error = fetchFailed("ENOTFOUND", { errno: -3008, syscall: "getaddrinfo", hostname: "dev.example.test" });
  const result = await probe(profile, { fetchImpl: throwing(error) });
  assert.equal(result.cause.code, "ENOTFOUND");
  assert.match(result.cause.hint, /DNS/);
  assert.match(result.cause.hint, /proxy/i);
  assert.match(result.message, /\(ENOTFOUND getaddrinfo dev\.example\.test\)/);
  assert.deepEqual(describeNetworkError(error), {
    code: "ENOTFOUND",
    hint: result.cause.hint,
    errno: -3008,
    syscall: "getaddrinfo",
    hostname: "dev.example.test",
  });
});

test("ECONNREFUSED gives a network/proxy hint; after the POST the cause is kept with ran unknown", async () => {
  const answers = scriptsBackground(throwing(fetchFailed("ECONNREFUSED")));
  const result = await runScript(profile, "return 1;", { fetchImpl: fakeFetch(answers).fetchImpl });
  assert.equal(result.failure, "unknown");
  assert.equal(result.ran, "unknown");
  assert.equal(result.cause.code, "ECONNREFUSED");
  assert.match(result.cause.hint, /Network/);
  assert.match(result.cause.hint, /proxy/i);
});

test("a plain Error with no cause produces no cause key", async () => {
  const result = await runScript(profile, "return 1;", { fetchImpl: throwing(new Error("boom")) });
  assert.equal(result.failure, "transport");
  assert.ok(!("cause" in result));
  assert.equal(describeNetworkError(new Error("boom")), undefined);
  assert.equal(describeNetworkError("text"), undefined);
  const ok = await runScript(profile, "return 1;", { fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
  assert.ok(!("cause" in ok));
});

test("the hinted code wins over an outer code; the walk stops after five levels", () => {
  const inner = Object.assign(new Error("tls"), { code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" });
  const outer = Object.assign(new Error("socket"), { code: "UND_ERR_WHATEVER", cause: inner });
  assert.equal(describeNetworkError(new TypeError("fetch failed", { cause: outer })).code, "UNABLE_TO_GET_ISSUER_CERT_LOCALLY");
  assert.match(describeNetworkError({ code: "EWEIRD" }).hint, /Network error/);
  let deep = { code: "ENOTFOUND" };
  for (let i = 0; i < 5; i++) deep = { cause: deep };
  assert.equal(describeNetworkError(deep), undefined);
});

test("URLs in messages never carry a query string or fragment", async () => {
  assert.equal(stripQuery("login.do?sysparm_goto_url=x&token=s3cret"), "login.do");
  assert.equal(stripQuery("https://dev.example.test/a.do#frag"), "https://dev.example.test/a.do");
  assert.equal(
    stripUrlQueries("GET https://dev.example.test/x.do?user=a&pw=s3cret failed, see http://h.test/y#z."),
    "GET https://dev.example.test/x.do failed, see http://h.test/y",
  );
  const error = new TypeError("fetch failed for https://dev.example.test/login.do?sysparm_ck=s3cret");
  assert.equal(networkErrorMessage(error), "fetch failed for https://dev.example.test/login.do");
  const redirected = await runScript(profile, "return 1;", {
    fetchImpl: fakeFetch(
      scriptsBackground(scriptResult(1), {
        "GET sys.scripts.do": { status: 302, body: "", headers: { location: "https://dev.example.test/login.do?sysparm_ck=s3cret" } },
      }),
    ).fetchImpl,
  });
  assert.equal(redirected.failure, "auth");
  assert.match(redirected.message, /redirected to https:\/\/dev\.example\.test\/login\.do\)/);
  assert.doesNotMatch(redirected.message, /s3cret/);
});
