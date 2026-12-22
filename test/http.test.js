import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { X509Certificate } from "node:crypto";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { bypassesProxy, checkIpv6Identity, createTransport, proxyFor, proxyProblem, REQUEST_TIMEOUT } from "../build/http.js";
import { runScript } from "../build/runner.js";
import { UiSession } from "../build/session.js";
import { selfSigned } from "./support/certificate.mjs";
import { runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, FORM, LOGIN_OK, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";

const servers = [];
after(() => servers.forEach((server) => server.close()));

function listen(server, host = "127.0.0.1") {
  servers.push(server);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => resolve(server.address().port));
  });
}

let tlsCache;
/** A self-signed certificate for localhost and 127.0.0.1, made in memory (no openssl, nothing committed). */
function tlsMaterial() {
  tlsCache ??= selfSigned(["localhost", "127.0.0.1"]);
  return tlsCache;
}

test("headers slower than the built-in 300 s cap would allow still arrive within the request's own timeout (scaled)", async () => {
  const { key, cert } = tlsMaterial();
  const port = await listen(https.createServer({ key, cert }, (_req, res) => setTimeout(() => res.end("late but fine"), 400)));
  const transport = createTransport({ env: {}, ca: cert });
  const ok = await transport(`https://127.0.0.1:${port}/x`, { [REQUEST_TIMEOUT]: 2000 });
  assert.equal(await ok.text(), "late but fine");
  await assert.rejects(transport(`https://127.0.0.1:${port}/x`, { [REQUEST_TIMEOUT]: 100 }), (error) => error.cause?.code === "UND_ERR_HEADERS_TIMEOUT");
});

// FIX-101: one budget for the handshake, the headers and then the stall, wide enough for the in-process server's
// headers on a loaded runner; a body the transport no longer times out fails at the guard instead of hanging the file.
const BODY_STALL_MS = 1_000;

test("a body that stalls fails with the body timeout code", async () => {
  const { key, cert } = tlsMaterial();
  const server = https.createServer({ key, cert }, (_req, res) => {
    res.write("start");
  });
  const port = await listen(server);
  try {
    const request = createTransport({ env: {}, ca: cert })(`https://127.0.0.1:${port}/`, { [REQUEST_TIMEOUT]: BODY_STALL_MS });
    await assert.rejects(within(request, BODY_STALL_MS + SLACK_MS, "the request"), (error) => error.cause?.code === "UND_ERR_BODY_TIMEOUT");
  } finally {
    server.closeAllConnections();
  }
});

test("a whole run works over the transport: cookies, form, POST, logout", async () => {
  const { key, cert } = tlsMaterial();
  const seen = [];
  let nonceAnswer;
  const port = await listen(
    https.createServer({ key, cert }, (req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", async () => {
        seen.push(`${req.method} ${req.url} ${req.headers.cookie ?? "-"}`);
        if (req.url === "/login.do") {
          res.writeHead(LOGIN_OK.status, LOGIN_OK.headers);
          return res.end();
        }
        if (req.url === "/sys.scripts.do" && req.method === "GET") return res.end(FORM);
        if (req.url === "/sys.scripts.do") {
          const answer = await nonceAnswer({ body: new URLSearchParams(body) });
          return res.end(answer.body);
        }
        res.end("");
      });
    }),
  );
  nonceAnswer = scriptResult({ n: 7 });
  const profile = { name: "dev", baseUrl: `https://127.0.0.1:${port}`, user: "admin", password: "pw", protected: false, file: "" };
  const result = await runScript(profile, "return {n: 7};", { fetchImpl: createTransport({ env: {}, ca: cert }) });
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(result.result, { n: 7 });
  assert.deepEqual(
    seen.map((line) => line.split(" ").slice(0, 2).join(" ")),
    ["POST /login.do", "GET /sys.scripts.do", "POST /sys.scripts.do", "GET /logout.do"],
  );
  assert.match(seen[1], /JSESSIONID=abc/);
});

// B-233: a status outside 200-599 reaches the runner as the transport's synthetic 502. After the POST that is an
// answer that is not a script page: an unknown outcome, one cancel request, then the logout.
test("a POST answered with a status the transport cannot pass on is its synthetic 502: unknown, one cancel, then the logout (B-233)", async () => {
  const { key, cert } = tlsMaterial();
  const seen = [];
  const port = await listen(
    https.createServer({ key, cert }, (req, res) => {
      req.resume();
      req.on("end", () => {
        seen.push(`${req.method} ${req.url}`);
        if (req.url === "/login.do") {
          res.writeHead(LOGIN_OK.status, LOGIN_OK.headers);
          return res.end();
        }
        if (req.url === "/sys.scripts.do" && req.method === "GET") return res.end(FORM);
        if (req.url === "/sys.scripts.do") res.writeHead(600);
        res.end("");
      });
    }),
  );
  const profile = { name: "dev", baseUrl: `https://127.0.0.1:${port}`, user: "admin", password: "pw", protected: false, file: "" };
  const result = await runScript(profile, "return 1;", { fetchImpl: createTransport({ env: {}, ca: cert }) });
  assert.deepEqual([result.ok, result.failure, result.ran, result.cancel], [false, "unknown", "unknown", "requested"]);
  assert.match(result.message, /^sys\.scripts\.do answered HTTP 502 without a script result; /);
  assert.deepEqual(seen, ["POST /login.do", "GET /sys.scripts.do", "POST /sys.scripts.do", "GET /cancel_my_transaction.do", "GET /logout.do"]);
});

test("an untrusted certificate is a transport failure with the cause code", async () => {
  const { key, cert } = tlsMaterial();
  const port = await listen(https.createServer({ key, cert }, (_req, res) => res.end("x")));
  await assert.rejects(createTransport({ env: {} })(`https://127.0.0.1:${port}/`), (error) =>
    /SELF_SIGNED|UNABLE_TO_VERIFY|CERT/.test(error.cause?.code ?? ""),
  );
});

test("HTTPS_PROXY tunnels through CONNECT; NO_PROXY bypasses it", async () => {
  const { key, cert } = tlsMaterial();
  const target = await listen(https.createServer({ key, cert }, (_req, res) => res.end("through")));
  const tunnels = [];
  const proxy = http.createServer();
  proxy.on("connect", (req, client, head) => {
    tunnels.push({ target: req.url, auth: req.headers["proxy-authorization"] ?? "" });
    // Either end of a tunnel may close first; a write after its FIN must not fail the file (FIX-099).
    client.on("error", () => {});
    const [host, port] = req.url.split(":");
    const upstream = net.connect(Number(port), host === "localhost" ? "127.0.0.1" : host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => {});
  });
  const proxyPort = await listen(proxy);
  const env = { HTTPS_PROXY: `http://user:s%40cret@127.0.0.1:${proxyPort}` };
  const viaProxy = await createTransport({ env, ca: cert })(`https://127.0.0.1:${target}/`);
  assert.equal(await viaProxy.text(), "through");
  assert.deepEqual(tunnels, [{ target: `127.0.0.1:${target}`, auth: `Basic ${Buffer.from("user:s@cret").toString("base64")}` }]);
  const direct = await createTransport({ env: { ...env, NO_PROXY: "127.0.0.1" }, ca: cert })(`https://127.0.0.1:${target}/`);
  assert.equal(await direct.text(), "through");
  assert.equal(tunnels.length, 1, "NO_PROXY went direct");
});

// B-122: short on purpose; the slack absorbs a loaded CI runner, and a hang fails at the guard.
const STALL_MS = 300;
const SLACK_MS = 3_000;

/** Rejects when `promise` is still pending after `ms`, so a hang fails the test instead of the run. */
function within(promise, ms, what) {
  let timer;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: still pending after ${ms} ms`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * Local servers where a request stalls before its response headers. `connect`: a proxy that never
 * answers the CONNECT; `silent`: a proxy that answers 200 and then stays silent; `forward`: a proxy
 * in front of a TLS endpoint that accepts the connection and never answers the handshake;
 * `direct`: that endpoint without a proxy. `stuck` resolves once the client waits at the stall;
 * `sockets` holds the servers' side of every connection.
 */
async function stall(kind) {
  const sockets = [];
  let reached;
  const stuck = new Promise((resolve) => (reached = resolve));
  const track = (server) =>
    server.on("connection", (socket) => {
      sockets.push(socket);
      socket.on("error", () => {});
    });
  const endpoint = net.createServer((socket) => socket.once("data", () => reached()));
  track(endpoint);
  const endpointPort = await listen(endpoint);
  const url = `https://127.0.0.1:${endpointPort}/`;
  if (kind === "direct") return { url, env: {}, stuck, sockets };
  const proxy = http.createServer();
  track(proxy);
  proxy.on("connect", (_req, client) => {
    // A CONNECT socket is half-open: close it when the client does, as a proxy would.
    client.on("end", () => client.end());
    if (kind === "connect") {
      client.resume();
      reached();
    } else if (kind === "silent") {
      client.write("HTTP/1.1 200 Connection established\r\n\r\n");
      client.once("data", () => reached());
    } else {
      const upstream = net.connect(endpointPort, "127.0.0.1", () => {
        client.write("HTTP/1.1 200 Connection established\r\n\r\n");
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on("error", () => {});
    }
  });
  return { url, env: { HTTPS_PROXY: `http://127.0.0.1:${await listen(proxy)}` }, stuck, sockets };
}

const allClosed = (sockets) => Promise.all(sockets.map((socket) => new Promise((resolve) => (socket.destroyed ? resolve() : socket.once("close", resolve)))));

for (const [kind, label] of [
  ["connect", "a proxy that never answers the CONNECT"],
  ["silent", "a proxy that answers 200 and then stays silent"],
  ["forward", "a TLS endpoint behind the proxy that never finishes the handshake"],
  ["direct", "a TLS endpoint that never finishes the handshake"],
]) {
  test(`${label}: the request fails with the headers timeout code, at once on abort, and leaves no socket open`, async () => {
    const timedOut = await stall(kind);
    try {
      const request = createTransport({ env: timedOut.env })(timedOut.url, { [REQUEST_TIMEOUT]: STALL_MS });
      await assert.rejects(within(request, STALL_MS + SLACK_MS, "the request"), (error) => error.cause?.code === "UND_ERR_HEADERS_TIMEOUT");
      await within(allClosed(timedOut.sockets), SLACK_MS, "a connection after the timeout");
    } finally {
      timedOut.sockets.forEach((socket) => socket.destroy());
    }

    const aborted = await stall(kind);
    try {
      const controller = new AbortController();
      const request = createTransport({ env: aborted.env })(aborted.url, { signal: controller.signal, [REQUEST_TIMEOUT]: 60_000 });
      request.catch(() => {});
      await within(aborted.stuck, SLACK_MS, "the stall");
      controller.abort();
      await assert.rejects(within(request, SLACK_MS, "the aborted request"), { name: "AbortError" });
      await within(allClosed(aborted.sockets), SLACK_MS, "a connection after the abort");
    } finally {
      aborted.sockets.forEach((socket) => socket.destroy());
    }
  });
}

test("NO_PROXY matching: *, exact, suffix, leading dot, port", () => {
  assert.equal(bypassesProxy("dev1.service-now.com", 443, "*"), true);
  assert.equal(bypassesProxy("dev1.service-now.com", 443, "dev1.service-now.com"), true);
  assert.equal(bypassesProxy("dev1.service-now.com", 443, "service-now.com"), true);
  assert.equal(bypassesProxy("dev1.service-now.com", 443, ".service-now.com"), true);
  assert.equal(bypassesProxy("dev1.service-now.com", 443, "*.service-now.com"), true);
  assert.equal(bypassesProxy("dev1.service-now.com", 443, "other.com, service-now.com:8443"), false);
  assert.equal(bypassesProxy("evilservice-now.com", 443, "service-now.com"), false);
  assert.equal(proxyFor(new URL("https://a.example.com"), {}), undefined);
  assert.deepEqual(proxyFor(new URL("https://a.example.com"), { https_proxy: "proxy.corp:3128" }), { host: "proxy.corp", port: 3128 });
});

test("NODE_TLS_REJECT_UNAUTHORIZED=0 exits 64 with a hint and sends nothing", async () => {
  const env = testEnv({ NODE_TLS_REJECT_UNAUTHORIZED: "0" });
  writeInstance(env, "dev");
  const instance = fakeFetch({});
  const { exit, json } = await runCli(["probe", "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 64);
  assert.equal(json.failure, "config");
  assert.match(json.hint, /NODE_EXTRA_CA_CERTS/);
  assert.deepEqual(instance.calls, []);
  const allowed = await runCli(["instances"], { env });
  assert.equal(allowed.exit, 0, "local commands are not affected");
});

test("a cookie deleted with Max-Age=0 or a past Expires is not sent again", async () => {
  const instance = fakeFetch({
    "POST login.do": {
      status: 302,
      headers: [
        ["set-cookie", "JSESSIONID=abc; Path=/"],
        ["set-cookie", "glide_user=u1; Path=/"],
      ],
    },
    "GET a": {
      headers: [
        ["set-cookie", "JSESSIONID=; Max-Age=0"],
        ["set-cookie", "glide_user=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT"],
      ],
    },
    "GET b": { body: "" },
  });
  const session = new UiSession("https://dev1.service-now.com", new AbortController().signal, instance.fetchImpl);
  await session.login("admin", "pw");
  await session.send("GET", "a");
  await session.send("GET", "b");
  assert.equal(instance.calls[1].cookie, "JSESSIONID=abc; glide_user=u1");
  assert.equal(instance.calls[2].cookie, undefined);
});

test("a host given as an IP address connects without SNI, and a request that cannot start rejects cleanly", async () => {
  const { key, cert } = tlsMaterial();
  const port = await listen(https.createServer({ key, cert }, (_req, res) => res.end("ip ok")));
  const ok = await createTransport({ env: {}, ca: cert })(`https://127.0.0.1:${port}/`);
  assert.equal(await ok.text(), "ip ok");
  // An invalid header value makes https.request throw synchronously: a rejection, no stray timer.
  await assert.rejects(
    createTransport({ env: {}, ca: cert })(`https://127.0.0.1:${port}/`, { headers: { "X-Bad": "a\nb" }, [REQUEST_TIMEOUT]: 50 }),
    (error) => error instanceof TypeError || error.message.includes("fetch failed"),
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
});

test("only http proxy URLs are usable: https, another scheme, a bad URL, a malformed %-escape or misread credentials is a config problem", () => {
  assert.equal(proxyProblem({}), undefined);
  assert.equal(proxyProblem({ HTTPS_PROXY: "proxy.corp:3128" }), undefined);
  assert.equal(proxyProblem({ https_proxy: "http://proxy.corp:3128" }), undefined);
  assert.match(proxyProblem({ HTTPS_PROXY: "socks5://proxy.corp:1080" }), /socks5; only http proxies/);
  assert.match(proxyProblem({ HTTPS_PROXY: "https://proxy.corp:443" }), /^HTTPS_PROXY uses https; only http proxies/);
  assert.match(proxyProblem({ HTTP_PROXY: "http://[bad" }), /not a valid proxy URL/);
  const malformed = proxyProblem({ HTTPS_PROXY: "http://CANARY-user:CANARY-pw%zz@proxy.corp:3128" });
  assert.match(malformed, /^HTTPS_PROXY has a malformed %-escape/);
  assert.doesNotMatch(malformed, /CANARY/);
  // The transport reads the setting with the same parser: refused, never misread as another proxy.
  assert.throws(
    () => proxyFor(new URL("https://a.example.com"), { HTTPS_PROXY: "socks5h://p:1080" }),
    (error) => error.cause?.code === "EPROXY",
  );
  // NO_PROXY bypasses it for an instance it matches, in the transport and in the check before it.
  const bypassed = { HTTPS_PROXY: "socks5h://p:1080", NO_PROXY: ".example.com" };
  assert.equal(proxyFor(new URL("https://a.example.com"), bypassed), undefined);
  assert.equal(proxyProblem(bypassed, new URL("https://a.example.com")), undefined);
  assert.match(proxyProblem(bypassed, new URL("https://a.example.org")), /socks5h/);
  // An IPv6 literal loses its brackets; the credentials are decoded.
  assert.deepEqual(proxyFor(new URL("https://a.example.com"), { HTTPS_PROXY: "http://u:p%40ss@[::1]:3128" }), { host: "::1", port: 3128, auth: "u:p@ss" });
  // An `@` the URL parser does not read as the end of the user info (RETRO-2c6ae2e): with an
  // unencoded /, ? or # the host would be `u` and the port the password's start (or the value
  // does not parse); with an unencoded @ and / the credentials would go to host `x`. Refused like
  // the others; encoded, fine.
  for (const value of [
    "http://u:24680/CANARY@p:8080",
    "http://u:24680?CANARY@p:8080",
    "http://u:24680#CANARY@p:8080",
    "u:24680/CANARY@p:8080",
    "http://u:pa/ss@p:8080",
    "http://u:CANARY@x/24680@p:8080",
    "http://@p:8080",
  ]) {
    const problem = proxyProblem({ HTTPS_PROXY: value });
    assert.equal(
      problem,
      "HTTPS_PROXY does not read as http://user:password@host:port; percent-encode /, ?, # and @ in its user name and password (%2F, %3F, %23, %40)",
      value,
    );
    assert.throws(
      () => proxyFor(new URL("https://a.example.com"), { HTTPS_PROXY: value }),
      (error) => error.cause?.code === "EPROXY",
    );
  }
  assert.deepEqual(proxyFor(new URL("https://a.example.com"), { HTTPS_PROXY: "http://u%40corp:24680%2FCANARY@p:8080" }), {
    host: "p",
    port: 8080,
    auth: "u@corp:24680/CANARY",
  });
});

test("a socks, https, malformed or misread proxy setting exits 64 before any request and never shows any of its credentials", async () => {
  for (const [setting, message] of [
    ["socks5://proxy.example.com:1080", /^HTTPS_PROXY uses socks5; only http proxies/],
    ["https://CANARY-user:CANARY-pw@proxy.example.com:443", /^HTTPS_PROXY uses https; only http proxies/],
    ["http://CANARY-user:CANARY-pw%zz@proxy.example.com:8080", /^HTTPS_PROXY has a malformed %-escape/],
    // A password with an unencoded /, ? or #: the parser reads the user name as the host.
    ["http://CANARY-user:24680/CANARY-pw@proxy.example.com:8080", /^HTTPS_PROXY does not read as http:\/\/user:password@host:port; percent-encode/],
    ["http://CANARY-user:24680?CANARY-pw@proxy.example.com:8080", /^HTTPS_PROXY does not read as http:\/\/user:password@host:port; percent-encode/],
    ["http://CANARY-user:24680#CANARY-pw@proxy.example.com:8080", /^HTTPS_PROXY does not read as http:\/\/user:password@host:port; percent-encode/],
  ]) {
    const env = testEnv({ HTTPS_PROXY: setting });
    writeInstance(env, "dev");
    const instance = fakeFetch({});
    const { exit, json, stdout, stderr } = await runCli(["probe", "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
    assert.deepEqual([exit, json.failure], [64, "config"], setting);
    assert.match(json.message, message);
    assert.match(json.hint, /HTTPS_PROXY=http:\/\/host:port/);
    // The parser lower-cases a host: no user name or password fragment in any case.
    assert.doesNotMatch(stdout + stderr, /CANARY|24680|proxy\.example/i);
    assert.deepEqual(instance.calls, []);
  }
});

test("a refused proxy setting that NO_PROXY bypasses for the instance does not stop a run: it goes direct", async () => {
  const env = testEnv({ HTTPS_PROXY: "socks5h://proxy.example.com:1080", NO_PROXY: ".service-now.com" });
  writeInstance(env, "dev");
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const { exit, json } = await runCli(["run", "-i", "dev"], { env, stdin: "return 1;", fetchImpl: instance.fetchImpl });
  assert.equal(exit, 0, JSON.stringify(json));
  assert.deepEqual(json.result, 1);
});

/**
 * An http proxy that answers every CONNECT itself and hands the tunnel to `tlsServer` (which does
 * not listen), as a proxy with a certificate of its own can; `connects` records each CONNECT.
 */
function answeringProxy(tlsServer, connects) {
  return http.createServer().on("connect", (req, client, head) => {
    connects.push({ target: req.url, auth: req.headers["proxy-authorization"] ?? "" });
    client.on("error", () => {});
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) client.unshift(head);
    tlsServer.emit("connection", client);
  });
}

test("through a proxy, an instance addressed by IP needs a certificate for that IP: the proxy's own valid one fails, and no sign-in reaches it", async () => {
  // Valid for the proxy's own address, 127.0.0.1, not for the instance's.
  const { key, cert } = tlsMaterial();
  const received = [];
  const impostor = https.createServer({ key, cert }, (req, res) => {
    received.push(`${req.method} ${req.url}`);
    res.writeHead(LOGIN_OK.status, LOGIN_OK.headers).end();
  });
  const connects = [];
  const port = await listen(answeringProxy(impostor, connects));
  const env = testEnv({ HTTPS_PROXY: `http://127.0.0.1:${port}` });
  writeInstance(env, "lab", { host: "192.0.2.1", customDomain: true });
  const { exit, json } = await runCli(["probe", "-i", "lab"], { env, fetchImpl: createTransport({ env, ca: cert }) });
  assert.deepEqual([exit, json.failure, json.ran, json.cause?.code], [2, "transport", "no", "ERR_TLS_CERT_ALTNAME_INVALID"]);
  // The sign-in, then the sign-out attempt: each tunnel reached the proxy, no request went through it.
  assert.ok(connects.length > 0 && connects.every((connect) => connect.target === "192.0.2.1:443"), JSON.stringify(connects));
  assert.deepEqual(received, [], "no request reached the proxy");
});

test("an http proxy at an IPv6 address tunnels: http://[::1]:<port>", async (t) => {
  const { key, cert } = tlsMaterial();
  const connects = [];
  const proxy = answeringProxy(
    https.createServer({ key, cert }, (_req, res) => res.end("through")),
    connects,
  );
  let port;
  try {
    port = await listen(proxy, "::1");
  } catch {
    return t.skip("no IPv6 loopback on this machine");
  }
  const response = await createTransport({ env: { HTTPS_PROXY: `http://user:s%40cret@[::1]:${port}` }, ca: cert })("https://127.0.0.1/");
  assert.equal(await response.text(), "through");
  assert.deepEqual(connects, [{ target: "127.0.0.1:443", auth: `Basic ${Buffer.from("user:s@cret").toString("base64")}` }]);
});

/** An https server on the IPv6 loopback with a certificate for `names`; undefined on a machine without one. */
async function ipv6Server(names, received = []) {
  const { key, cert } = selfSigned(names);
  const server = https.createServer({ key, cert }, (req, res) => {
    received.push(`${req.method} ${req.url} for ${req.headers.host}, SNI ${req.socket.servername || "none"}`);
    res.end("direct");
  });
  try {
    return { port: await listen(server, "::1"), cert };
  } catch {
    return undefined;
  }
}

test("a host given as an IPv6 address connects directly, without SNI, to a server whose certificate names the address (FIX-097)", async (t) => {
  const received = [];
  const server = await ipv6Server(["::1"], received);
  if (!server) return t.skip("no IPv6 loopback on this machine");
  // The URL parser gives every spelling of the address its short form.
  for (const host of ["[::1]", "[0:0:0:0:0:0:0:1]"]) {
    const response = await createTransport({ env: {}, ca: server.cert })(`https://${host}:${server.port}/x`);
    assert.equal(await response.text(), "direct");
  }
  assert.deepEqual(received, Array(2).fill(`GET /x for [::1]:${server.port}, SNI none`));
});

test("a profile with an IPv6 address signs in directly only when the certificate names the address; else exit 2 transport, nothing sent (FIX-097)", async (t) => {
  for (const [names, refused] of [
    [["::1"], false],
    // Valid for this machine's other names and for another address, not for the one the profile gives.
    [["localhost", "127.0.0.1", "::2"], true],
  ]) {
    const received = [];
    const server = await ipv6Server(names, received);
    if (!server) return t.skip("no IPv6 loopback on this machine");
    const env = testEnv();
    writeInstance(env, "lab", { host: "https://[::1]", customDomain: true });
    const transport = createTransport({ env, ca: server.cert });
    // A profile has port 443 only; the test server listens on another.
    const fetchImpl = (input, init) => {
      const url = new URL(input);
      assert.equal(url.origin, "https://[::1]");
      url.port = String(server.port);
      return transport(url, init);
    };
    const { exit, json } = await runCli(["probe", "-i", "lab"], { env, fetchImpl });
    if (refused) {
      assert.deepEqual([exit, json.failure, json.ran, json.cause?.code], [2, "transport", "no", "ERR_TLS_CERT_ALTNAME_INVALID"]);
      assert.deepEqual(received, []);
    } else {
      assert.notEqual(json.failure, "transport", JSON.stringify(json));
      assert.match(received[0], /^POST \/login\.do/);
    }
  }
});

test("through a proxy, an instance at an IPv6 address needs a certificate for that address (FIX-097)", async () => {
  for (const [names, refused] of [
    [["2001:db8::1"], false],
    [["2001:db8::2", "127.0.0.1"], true],
  ]) {
    const { key, cert } = selfSigned(names);
    const connects = [];
    const proxy = answeringProxy(
      https.createServer({ key, cert }, (_req, res) => res.end("through")),
      connects,
    );
    const env = { HTTPS_PROXY: `http://127.0.0.1:${await listen(proxy)}` };
    const answer = createTransport({ env, ca: cert })("https://[2001:db8::1]/");
    if (refused) await assert.rejects(answer, { code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    else assert.equal(await (await answer).text(), "through");
    assert.deepEqual(connects, [{ target: "[2001:db8::1]:443", auth: "" }]);
  }
});

test("the check of an IPv6 host's certificate returns a refusal, never throws, when the certificate cannot be read (FIX-097)", () => {
  for (const cert of [{}, { raw: Buffer.from("no certificate") }]) assert.equal(checkIpv6Identity("::1", cert)?.code, "ERR_TLS_CERT_ALTNAME_INVALID");
  const raw = new X509Certificate(selfSigned(["2001:db8::1"]).cert).raw;
  assert.equal(checkIpv6Identity("2001:db8::1", { raw }), undefined);
  assert.equal(checkIpv6Identity("2001:db8::2", { raw })?.code, "ERR_TLS_CERT_ALTNAME_INVALID");
});

test("a refused proxy setting is never contacted: nothing reaches an https:// proxy, nor the host a misread password names", async () => {
  const seen = [];
  const port = await listen(
    net.createServer((socket) => {
      seen.push("connection");
      socket.on("error", () => {});
      socket.on("data", (chunk) => seen.push(chunk.toString("latin1")));
    }),
  );
  // The second one parses as host 127.0.0.1 (its user name) on the listener's port (its password's start).
  for (const setting of [`https://user:CANARY-pw@127.0.0.1:${port}`, `http://127.0.0.1:${port}/CANARY-pw@proxy.example.com:8080`]) {
    const transport = createTransport({ env: { HTTPS_PROXY: setting } });
    await assert.rejects(transport("https://192.0.2.1/login.do", { method: "POST", body: "user_password=pw", [REQUEST_TIMEOUT]: 2000 }), (error) => {
      assert.equal(error.cause?.code, "EPROXY", setting);
      assert.doesNotMatch(error.cause.message, /CANARY|127\.0\.0\.1/);
      return true;
    });
  }
  assert.deepEqual(seen, []);
});

// FIX-043: Node's own environment proxy routes the requests of Node's agents by its own reading of
// the proxy variables (https_proxy before HTTPS_PROXY, HTTP_PROXY for a plain request, no_proxy
// before NO_PROXY, an https:// proxy accepted). It is read at start-up, so the case runs in a child
// with NODE_USE_ENV_PROXY=1; its control request, through Node's own agent, shows whether this Node
// has it (from 22.21 and 24.5), and only the control may reach the proxy the parser refuses.
const TRANSPORT = new URL("../build/http.js", import.meta.url).href;
const ENV_PROXY_CHILD = `
import http from "node:http";
import https from "node:https";
const { createTransport } = await import(process.env.TRANSPORT);
const out = {};
out.control = await new Promise((resolve) => {
  const request = (process.env.CONTROL.startsWith("https:") ? https : http).get(process.env.CONTROL, { ca: process.env.TEST_CA }, (response) => {
    response.resume();
    response.on("end", () => resolve("direct"));
  });
  request.on("error", () => resolve("failed"));
  request.setTimeout(10000, () => request.destroy());
});
try {
  const response = await createTransport({ env: process.env, ca: process.env.TEST_CA })(process.env.TARGET, { ai4snowTimeoutMs: 10000 });
  out.body = await response.text();
} catch (error) {
  out.error = error.cause?.code ?? String(error);
}
process.stdout.write(JSON.stringify(out));
`;

function underEnvProxy(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", ENV_PROXY_CHILD], {
      env: { PATH: process.env.PATH, NODE_USE_ENV_PROXY: "1", TRANSPORT, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(JSON.parse(stdout)) : reject(new Error(`child exit ${code}: ${stderr}`))));
  });
}

test("with NODE_USE_ENV_PROXY=1 the transport never uses a proxy setting the parser refuses or does not read: the tunnel's CONNECT goes to HTTPS_PROXY's proxy, and NO_PROXY's host goes direct (FIX-043)", async () => {
  const { key, cert } = tlsMaterial();
  const target = await listen(https.createServer({ key, cert }, (_req, res) => res.end("through")));
  const plain = await listen(http.createServer((_req, res) => res.end("direct")));
  const connects = [];
  const proxy = http.createServer().on("connect", (req, client, head) => {
    connects.push(req.url);
    // The child may close the tunnel first; an unhandled EPIPE would fail the run.
    client.on("error", () => {});
    const upstream = net.connect(Number(req.url.split(":").pop()), "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => {});
  });
  const proxyPort = await listen(proxy);
  // An https:// proxy, which the parser refuses: it counts every connection and drops it.
  let refused = 0;
  const refusedPort = await listen(
    net.createServer((socket) => {
      refused += 1;
      socket.on("error", () => {});
      socket.destroy();
    }),
  );
  for (const [label, env] of [
    // HTTPS_PROXY comes first for the parser, so it never reads HTTP_PROXY; Node's own agent sends a plain request, the CONNECT among them, through it.
    ["the tunnel", { HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`, HTTP_PROXY: `https://127.0.0.1:${refusedPort}`, CONTROL: `http://127.0.0.1:${plain}/` }],
    // NO_PROXY bypasses the instance for the parser; Node reads no_proxy first, which does not.
    [
      "a direct request",
      { HTTPS_PROXY: `https://127.0.0.1:${refusedPort}`, NO_PROXY: "127.0.0.1", no_proxy: "nothing.invalid", CONTROL: `https://127.0.0.1:${target}/` },
    ],
  ]) {
    refused = 0;
    connects.length = 0;
    const out = await underEnvProxy({ ...env, TARGET: `https://127.0.0.1:${target}/`, TEST_CA: cert });
    assert.equal(out.body, "through", `${label}: ${JSON.stringify(out)}`);
    assert.deepEqual(connects, label === "the tunnel" ? [`127.0.0.1:${target}`] : [], label);
    assert.equal(refused, out.control === "failed" ? 1 : 0, `${label}: only Node's own agent reached the refused proxy (${JSON.stringify(out)})`);
  }
});

// FIX-247: a NO_PROXY entry names an IPv6 literal host as it names any other host.
const IPV6_NAMING = ["2001:db8::1", "[2001:db8::1]", "[2001:db8::1]:443", "2001:DB8:0:0:0:0:0:1", "[2001:db8:0::1]:443", "other.example, [2001:db8::1]"];
const IPV6_NOT_NAMING = [
  "2001:db8::2",
  "[2001:db8::2]",
  "[2001:db8::1]:8443",
  "2001:db8::1:443",
  "db8::1",
  "1",
  ".1",
  "[2001:db8::1%25en0]",
  "[2001:db8::1]x",
  "[]",
  "example.com",
];

test("NO_PROXY names an IPv6 literal host bracketed or bare, with a port or without; any other entry sends it through the proxy (FIX-247)", () => {
  const env = { HTTPS_PROXY: "http://proxy.example:3128" };
  for (const noProxy of IPV6_NAMING) {
    assert.equal(proxyFor(new URL("https://[2001:db8::1]/"), { ...env, NO_PROXY: noProxy }), undefined, noProxy);
    assert.equal(bypassesProxy("2001:db8::1", 443, noProxy), true, noProxy);
  }
  for (const noProxy of IPV6_NOT_NAMING) {
    assert.deepEqual(proxyFor(new URL("https://[2001:db8::1]/"), { ...env, NO_PROXY: noProxy }), { host: "proxy.example", port: 3128 }, noProxy);
  }
  // An address is no domain: no entry names a host by an address, nor an address by a suffix.
  for (const [host, noProxy] of [
    ["db8.example.com", "[2001:db8::1]"],
    ["1.example.com", "2001:db8::1"],
    ["127.0.0.1", "[127.0.0.1]"],
  ]) {
    assert.equal(bypassesProxy(host, 443, noProxy), false, `${host} / ${noProxy}`);
  }
  // An entry that names no host, or does not read as an address, sends a host by name through the proxy too, one
  // with a trailing dot included (review round 1).
  for (const noProxy of ["[]", "[foo]", "[%25en0]", "[::1]x", "a:b:c", "foo.com:443:x", ".", "*.", ":443", "2001:db8::1"]) {
    for (const host of ["intranet.corp.", "intranet.corp"]) {
      assert.deepEqual(proxyFor(new URL(`https://${host}/`), { ...env, NO_PROXY: noProxy }), { host: "proxy.example", port: 3128 }, `${host} / ${noProxy}`);
    }
  }
  assert.equal(bypassesProxy("intranet.corp.", 443, "intranet.corp."), true);
  // The forms of other hosts read as before.
  assert.equal(bypassesProxy("dev.example.com", 8443, "dev.example.com:8443"), true);
  assert.equal(bypassesProxy("dev.example.com", 443, "dev.example.com:8443"), false);
  // A proxy setting the transport refuses is no problem for an IPv6 instance NO_PROXY names.
  const refused = { HTTPS_PROXY: "socks5h://proxy.example:1080", NO_PROXY: "[2001:db8::1]" };
  assert.equal(proxyProblem(refused, new URL("https://[2001:db8::1]")), undefined);
  assert.match(proxyProblem(refused, new URL("https://[2001:db8::2]")) ?? "", /socks5h/);
});

test("a request to an IPv6 host that NO_PROXY names goes direct, and one it does not name goes through the proxy, for each entry form (FIX-247)", async (t) => {
  const received = [];
  const server = await ipv6Server(["::1"], received);
  if (!server) return t.skip("no IPv6 loopback on this machine");
  const { key, cert } = selfSigned(["::1"]);
  const connects = [];
  const proxy = answeringProxy(
    https.createServer({ key, cert }, (_req, res) => res.end("through")),
    connects,
  );
  const proxyEnv = { HTTPS_PROXY: `http://127.0.0.1:${await listen(proxy)}` };
  const url = `https://[::1]:${server.port}/x`;
  for (const noProxy of ["::1", "[::1]", `[::1]:${server.port}`, "0:0:0:0:0:0:0:1", `[0::1]:${server.port}`]) {
    const response = await createTransport({ env: { ...proxyEnv, NO_PROXY: noProxy }, ca: server.cert })(url);
    assert.equal(await response.text(), "direct", noProxy);
  }
  assert.equal(received.length, 5);
  assert.deepEqual(connects, [], "no request went through the proxy");
  for (const noProxy of ["::2", "[::2]", `[::1]:${server.port + 1}`, "1", ".1", "localhost"]) {
    const response = await createTransport({ env: { ...proxyEnv, NO_PROXY: noProxy }, ca: cert })(url);
    assert.equal(await response.text(), "through", noProxy);
  }
  assert.deepEqual(connects, Array(6).fill({ target: `[::1]:${server.port}`, auth: "" }));
  assert.equal(received.length, 5, "nothing else went direct");
});
