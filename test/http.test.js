import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { readFileSync } from "node:fs";
import path from "node:path";
import { bypassesProxy, createTransport, proxyFor, proxyProblem, REQUEST_TIMEOUT } from "../build/http.js";
import { runScript } from "../build/runner.js";
import { UiSession } from "../build/session.js";
import { runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, FORM, LOGIN_OK, scriptResult } from "./support/fake-fetch.mjs";
import { tempDir } from "./support/tmp.mjs";

const hasOpenssl = spawnSync("openssl", ["version"]).status === 0;
const skip = hasOpenssl ? false : "openssl is needed to make a test certificate";

/** A self-signed certificate for localhost, made at test time (nothing committed). */
function certificate() {
  const dir = tempDir("ai4snow-tls-");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      path.join(dir, "key.pem"),
      "-out",
      path.join(dir, "cert.pem"),
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  return { key: readFileSync(path.join(dir, "key.pem"), "utf8"), cert: readFileSync(path.join(dir, "cert.pem"), "utf8") };
}

const servers = [];
after(() => servers.forEach((server) => server.close()));

function listen(server) {
  servers.push(server);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

let tlsCache;
function tlsMaterial() {
  tlsCache ??= certificate();
  return tlsCache;
}

test("headers slower than the built-in 300 s cap would allow still arrive within the request's own timeout (scaled)", { skip }, async () => {
  const { key, cert } = tlsMaterial();
  const port = await listen(https.createServer({ key, cert }, (_req, res) => setTimeout(() => res.end("late but fine"), 400)));
  const transport = createTransport({ env: {}, ca: cert });
  const ok = await transport(`https://127.0.0.1:${port}/x`, { [REQUEST_TIMEOUT]: 2000 });
  assert.equal(await ok.text(), "late but fine");
  await assert.rejects(transport(`https://127.0.0.1:${port}/x`, { [REQUEST_TIMEOUT]: 100 }), (error) => error.cause?.code === "UND_ERR_HEADERS_TIMEOUT");
});

test("a body that stalls fails with the body timeout code", { skip }, async () => {
  const { key, cert } = tlsMaterial();
  const port = await listen(
    https.createServer({ key, cert }, (_req, res) => {
      res.write("start");
    }),
  );
  await assert.rejects(
    createTransport({ env: {}, ca: cert })(`https://127.0.0.1:${port}/`, { [REQUEST_TIMEOUT]: 150 }),
    (error) => error.cause?.code === "UND_ERR_BODY_TIMEOUT",
  );
});

test("a whole run works over the transport: cookies, form, POST, logout", { skip }, async () => {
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

test("an untrusted certificate is a transport failure with the cause code", { skip }, async () => {
  const { key, cert } = tlsMaterial();
  const port = await listen(https.createServer({ key, cert }, (_req, res) => res.end("x")));
  await assert.rejects(createTransport({ env: {} })(`https://127.0.0.1:${port}/`), (error) =>
    /SELF_SIGNED|UNABLE_TO_VERIFY|CERT/.test(error.cause?.code ?? ""),
  );
});

test("HTTPS_PROXY tunnels through CONNECT; NO_PROXY bypasses it", { skip }, async () => {
  const { key, cert } = tlsMaterial();
  const target = await listen(https.createServer({ key, cert }, (_req, res) => res.end("through")));
  const tunnels = [];
  const proxy = http.createServer();
  proxy.on("connect", (req, client, head) => {
    tunnels.push({ target: req.url, auth: req.headers["proxy-authorization"] ?? "" });
    const [host, port] = req.url.split(":");
    const upstream = net.connect(Number(port), host === "localhost" ? "127.0.0.1" : host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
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

test("a host given as an IP address connects without SNI, and a request that cannot start rejects cleanly", { skip }, async () => {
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

test("only http(s) proxy URLs are usable: another scheme or a bad URL is a config problem", () => {
  assert.equal(proxyProblem({}), undefined);
  assert.equal(proxyProblem({ HTTPS_PROXY: "proxy.corp:3128" }), undefined);
  assert.equal(proxyProblem({ https_proxy: "http://proxy.corp:3128" }), undefined);
  assert.match(proxyProblem({ HTTPS_PROXY: "socks5://proxy.corp:1080" }), /socks5; only http proxies/);
  assert.match(proxyProblem({ HTTP_PROXY: "http://[bad" }), /not a valid proxy URL/);
  assert.equal(proxyFor(new URL("https://a.example.com"), { HTTPS_PROXY: "socks5h://p:1080" }).host, "p");
});

test("a socks proxy setting exits 64 before any request", async () => {
  const env = testEnv({ HTTPS_PROXY: "socks5://proxy.example.com:1080" });
  writeInstance(env, "dev");
  const instance = fakeFetch({});
  const { exit, json } = await runCli(["probe", "-i", "dev"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(exit, 64);
  assert.equal(json.failure, "config");
  assert.match(json.message, /socks5/);
  assert.deepEqual(instance.calls, []);
});
