// The HTTPS transport (B-105): a fetch-compatible function on node:https, so that
// - each request has its own header and body timeouts (the built-in fetch caps both at
//   300 s, whatever --timeout says);
// - HTTPS_PROXY / NO_PROXY work through a CONNECT tunnel, without a runtime dependency;
// - extra CAs can be given (NODE_EXTRA_CA_CERTS works process-wide; `--use-system-ca` on
//   Node >= 23.8 adds the OS store).
// It opens every socket itself, never through an agent, so Node's own environment proxy
// (NODE_USE_ENV_PROXY=1, --use-env-proxy), which routes the requests of its agents by its own
// reading of the proxy variables, never routes one of them: the proxy is proxySetting's alone
// (FIX-043). It returns real Response objects, so the session code does not know which
// transport runs.

import { X509Certificate } from "node:crypto";
import http, { type ClientRequest } from "node:http";
import https from "node:https";
import net, { isIP, type Socket } from "node:net";
import tls from "node:tls";
import type { Env } from "./config.js";
import { ipv6Literal, unbracketed } from "./ipv6.js";
import type { FetchLike } from "./session.js";

export interface TransportOptions {
  env: Env;
  /** Header and body timeout when a request does not carry its own (ms). */
  timeoutMs?: number;
  /** Extra trusted certificates (PEM), e.g. a test server's self-signed certificate. */
  ca?: string | string[];
}

/** Non-standard init field: the per-request header and body timeout in ms. */
export const REQUEST_TIMEOUT = "ai4snowTimeoutMs";

const DEFAULT_TIMEOUT_MS = 125_000;

/** A fetch-style error whose cause carries a code the runner classifies (see causeCodes). */
function fetchError(message: string, code: string): TypeError {
  return new TypeError("fetch failed", { cause: Object.assign(new Error(message), { code }) });
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("This operation was aborted", "AbortError");
}

export interface ProxyRoute {
  host: string;
  port: number;
  /** "user:password" from the proxy URL, for Proxy-Authorization: Basic. */
  auth?: string;
}

/** A NO_PROXY entry as host and port; an IPv6 literal (`[::1]`, `[::1]:8443` or a bare `::1`) as its shortest form. */
function noProxyEntry(entry: string): { ipv6?: string; name: string; port?: string } {
  const bracketed = /^\[([^\]]*)\](?::([^:]*))?$/.exec(entry);
  // Two colons or more outside brackets are an address, never a host and a port: `::1:443` is one address.
  if (bracketed || entry.split(":").length > 2) {
    const ipv6 = ipv6Literal(bracketed ? (bracketed[1] ?? "") : entry);
    return { name: "", ipv6, port: bracketed?.[2] };
  }
  const [name = "", port] = entry.replace(/^\*?\./, ".").split(":");
  return { name: name.replace(/^\./, ""), port };
}

/**
 * NO_PROXY matching: `*`, exact host, domain suffix (`.example.com` or `example.com`), optional
 * `:port`. An IPv6 literal host (`::1`, as `host` or as `[::1]`) is matched only by an entry that
 * names the same address, bracketed or bare, with a port only in brackets (`[::1]:8443`); an
 * entry that does not read as an address, or names no host, matches nothing, and no suffix
 * applies to an address.
 */
export function bypassesProxy(host: string, port: number, noProxy: string | undefined): boolean {
  if (!noProxy) return false;
  const target = host.toLowerCase();
  const targetIpv6 = ipv6Literal(target);
  return noProxy
    .split(/[,\s]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .some((entry) => {
      if (entry === "*") return true;
      const { ipv6, name, port: entryPort } = noProxyEntry(entry);
      if (entryPort && Number(entryPort) !== port) return false;
      if (targetIpv6 !== undefined || ipv6 !== undefined) return ipv6 !== undefined && ipv6 === targetIpv6;
      // An entry with no host name (`.`, `*.`, `:443`, or one that does not read as an address) names nothing.
      if (!name) return false;
      return target === name || target.endsWith(`.${name}`);
    });
}

/** The variables the proxy is read from, in this order: the first one set wins. */
const PROXY_VARIABLES = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"];

const PROXY_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/** The proxy setting as the transport reads it. */
export interface ProxySetting {
  /** The variable it comes from. */
  variable: string;
  /** `scheme://host[:port]`, never the credentials; absent when nothing of the value may be shown. */
  shown?: string;
  /** The value carries a user name or a password (never shown). */
  credentials: boolean;
  /** How to reach an http proxy, the only kind the transport uses. */
  route?: ProxyRoute;
  /** Why the transport cannot use the setting; never contains the value. */
  problem?: string;
}

/**
 * The one parser of the proxy setting, for the transport and the checks before it (FIX-001).
 * Only an http proxy (a plain CONNECT) gets a route: an `https://` proxy would receive the
 * CONNECT and its Basic credentials in clear text, and a `socks5://` one is no http proxy.
 * The credentials are decoded here, so a malformed %-escape is a problem that names the
 * variable, never its value; an IPv6 literal loses its brackets. An `@` that the URL parser does
 * not read as the end of the user info (an unencoded `/`, `?`, `#` or `@` in a user name or
 * password) makes part of the credentials the host: such a value is refused and nothing of it
 * is shown, the host included.
 */
export function proxySetting(env: Env): ProxySetting | undefined {
  const variable = PROXY_VARIABLES.find((key) => env[key]);
  if (variable === undefined) return undefined;
  const raw = env[variable] as string;
  const value = PROXY_SCHEME.test(raw) ? raw : `http://${raw}`;
  const misread = {
    variable,
    credentials: true,
    problem: `${variable} does not read as http://user:password@host:port; percent-encode /, ?, # and @ in its user name and password (%2F, %3F, %23, %40)`,
  };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value.includes("@") ? misread : { variable, credentials: false, problem: `${variable} is not a valid proxy URL` };
  }
  // The scheme holds no `@`: every `@` must end up in the parsed user info, never after it.
  if (value.includes("@") && ((!url.username && !url.password) || `${url.pathname}${url.search}${url.hash}`.includes("@"))) return misread;
  const setting = { variable, shown: `${url.protocol}//${url.host}`, credentials: Boolean(url.username || url.password) };
  if (url.protocol !== "http:") return { ...setting, problem: `${variable} uses ${url.protocol.slice(0, -1)}; only http proxies (CONNECT) are supported` };
  let auth: string | undefined;
  try {
    auth = url.username ? `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}` : undefined;
  } catch {
    return { ...setting, problem: `${variable} has a malformed %-escape in its user name or password (write % as %25)` };
  }
  const host = unbracketed(url.hostname);
  return { ...setting, route: { host, port: Number(url.port || 80), ...(auth ? { auth } : {}) } };
}

const bypassed = (url: URL, env: Env): boolean => bypassesProxy(url.hostname, Number(url.port || 443), env.NO_PROXY ?? env.no_proxy);

/**
 * The proxy for an https URL from HTTPS_PROXY / https_proxy (then HTTP_PROXY), unless NO_PROXY
 * matches. A setting the transport cannot use fails the request before anything is sent; it
 * is never read as another proxy, nor skipped for a direct connection.
 */
export function proxyFor(url: URL, env: Env): ProxyRoute | undefined {
  if (bypassed(url, env)) return undefined;
  const setting = proxySetting(env);
  if (setting?.problem) throw fetchError(setting.problem, "EPROXY");
  return setting?.route;
}

/**
 * The certificate check of an IPv6 host. Node's own takes the address for a host name in several
 * releases of 22, 24 and 26 (FIX-097's Outcome lists them) and refuses every certificate, also one
 * that names it. OpenSSL's check of the same certificate decides instead; Node's refusal keeps its
 * wording and code. The chain is verified as always, before this. Never throws: an exception in
 * this callback would end the process, not the request.
 */
export function checkIpv6Identity(host: string, cert: tls.PeerCertificate): Error | undefined {
  try {
    if (new X509Certificate(cert.raw).checkIP(host) !== undefined) return undefined;
    const refusal = tls.checkServerIdentity(host, cert);
    if (refusal) return refusal;
  } catch {
    /* a certificate that cannot be read names nothing */
  }
  return Object.assign(new Error(`the certificate does not name ${host}`), { code: "ERR_TLS_CERT_ALTNAME_INVALID" });
}

/**
 * What a TLS connection to the instance opens to and checks its certificate against, directly or
 * in a tunnel: its host, a name or an IP alike (FIX-001, FIX-097). SNI carries a host name only;
 * TLS refuses an IP address there (Node 26 throws).
 */
function instanceTls(hostname: string, ca: TransportOptions["ca"]): tls.ConnectionOptions {
  const host = unbracketed(hostname);
  return {
    host,
    ...(isIP(host) ? {} : { servername: host }),
    ...(isIP(host) === 6 ? { checkServerIdentity: (_name: string, cert: tls.PeerCertificate) => checkIpv6Identity(host, cert) } : {}),
    ...(ca ? { ca } : {}),
  };
}

/** `host:port` for messages, with an IPv6 literal in brackets. */
const hostPort = (host: string, port: number): string => `${isIP(host) === 6 ? `[${host}]` : host}:${port}`;

/**
 * Opens a TLS socket to host:port through the proxy's CONNECT method. Until the TLS handshake is
 * done, an abort of `signal` (the request's deadline or its caller's abort) destroys the CONNECT
 * request, the raw socket and the TLS socket, and rejects with the signal's reason.
 */
function tunnel(route: ProxyRoute, host: string, port: number, ca: TransportOptions["ca"], signal: AbortSignal): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: `${host}:${port}` };
    if (route.auth) headers["Proxy-Authorization"] = `Basic ${Buffer.from(route.auth).toString("base64")}`;
    const request = http.request({
      host: route.host,
      port: route.port,
      method: "CONNECT",
      path: `${host}:${port}`,
      headers,
      // Without it, http's global agent sends the CONNECT, which Node's environment proxy routes through HTTP_PROXY (FIX-043).
      createConnection: () => net.connect({ host: route.host, port: route.port }),
    });
    let raw: Socket | undefined;
    let secure: tls.TLSSocket | undefined;
    let open = true;
    const fail = (error: unknown): void => {
      if (!open) return;
      open = false;
      signal.removeEventListener("abort", onAbort);
      request.destroy();
      raw?.destroy();
      secure?.destroy();
      reject(error);
    };
    const onAbort = (): void => fail(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    request.on("connect", (response, socket) => {
      raw = socket;
      if (response.statusCode !== 200) {
        fail(fetchError(`proxy CONNECT answered HTTP ${response.statusCode}`, "EPROXY"));
        return;
      }
      // Without `host`, TLS would check the certificate against the socket's host, which is the proxy's.
      const connected = tls.connect({ socket, ...instanceTls(host, ca) });
      secure = connected;
      // Kept after the handshake: a late error must not go unhandled before the request takes the socket.
      connected.on("error", fail);
      // Once the request owns the TLS socket, closing it (done, failed or aborted) closes the raw socket too.
      connected.once("close", () => socket.destroy());
      connected.once("secureConnect", () => {
        if (!open) return;
        open = false;
        signal.removeEventListener("abort", onAbort);
        resolve(connected);
      });
    });
    request.on("error", (error) =>
      fail(fetchError(`proxy ${hostPort(route.host, route.port)}: ${error.message}`, (error as NodeJS.ErrnoException).code ?? "EPROXY")),
    );
    request.end();
  });
}

const NO_BODY_STATUS = new Set([101, 204, 205, 304]);

/** Creates the transport. Requests must be https; redirects are never followed. */
export function createTransport(options: TransportOptions): FetchLike {
  const transport = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.protocol !== "https:") throw fetchError(`only https is supported: ${url.origin}`, "EPROTO");
    const signal = init.signal ?? undefined;
    if (signal?.aborted) throw abortError(signal);
    const timeoutMs = Number((init as Record<string, unknown>)[REQUEST_TIMEOUT] ?? options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const port = Number(url.port || 443);
    const route = proxyFor(url, options.env);
    const headers = new Headers(init.headers);
    const body = typeof init.body === "string" ? init.body : init.body === undefined || init.body === null ? undefined : String(init.body);
    if (body !== undefined) headers.set("Content-Length", String(Buffer.byteLength(body)));

    return new Promise<Response>((resolve, reject) => {
      let settled = false;
      let request: ClientRequest | undefined;
      let tunnelSocket: tls.TLSSocket | undefined;
      // Aborted when the request fails, so that a tunnel still being opened is torn down too.
      const stop = new AbortController();
      const finish = (error: unknown, response?: Response): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (error) {
          stop.abort(error);
          request?.destroy();
          tunnelSocket?.destroy();
          reject(error);
        } else if (response) resolve(response);
      };
      // Started before the CONNECT: one deadline for the tunnel, the TLS handshake and the headers (B-122).
      let timer = setTimeout(() => finish(fetchError(`no response headers within ${Math.round(timeoutMs / 1000)}s`, "UND_ERR_HEADERS_TIMEOUT")), timeoutMs);
      const onAbort = (): void => finish(abortError(signal as AbortSignal));
      signal?.addEventListener("abort", onAbort, { once: true });

      const send = (socket?: tls.TLSSocket): void => {
        tunnelSocket = socket;
        if (settled) {
          socket?.destroy();
          return;
        }
        try {
          const direct = { port, ...instanceTls(url.hostname, options.ca) };
          request = https.request({
            method: init.method ?? "GET",
            host: url.hostname,
            port,
            path: `${url.pathname}${url.search}`,
            headers: Object.fromEntries(headers),
            // No agent, so Node's environment proxy never routes the request (FIX-043): the tunnel's
            // socket, or one opened here; 443 is the default port of the https agent it replaces.
            ...(socket ? { createConnection: () => socket } : { defaultPort: 443, createConnection: () => tls.connect(direct) }),
          });
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          finish(fetchError(error instanceof Error ? error.message : String(error), code ?? "EPROTO"));
          return;
        }
        request.on("error", (error: NodeJS.ErrnoException) => finish(fetchError(error.message, error.code ?? "ECONNRESET")));
        request.on("response", (incoming) => {
          const chunks: Buffer[] = [];
          // From here the timer guards the body: it restarts on every chunk.
          const armBody = (): void => {
            clearTimeout(timer);
            timer = setTimeout(() => finish(fetchError(`the response body stalled for ${Math.round(timeoutMs / 1000)}s`, "UND_ERR_BODY_TIMEOUT")), timeoutMs);
          };
          armBody();
          incoming.on("data", (chunk: Buffer) => {
            chunks.push(chunk);
            armBody();
          });
          incoming.on("error", (error: NodeJS.ErrnoException) => finish(fetchError(error.message, error.code ?? "ECONNRESET")));
          incoming.on("end", () => {
            const responseHeaders = new Headers();
            for (const [name, value] of Object.entries(incoming.headers)) {
              if (value === undefined) continue;
              for (const item of Array.isArray(value) ? value : [value]) responseHeaders.append(name, item);
            }
            const status = incoming.statusCode ?? 0;
            // Response() accepts only 200-599; anything else is reported as a gateway error.
            const usable = status >= 200 && status <= 599 ? status : 502;
            finish(undefined, new Response(NO_BODY_STATUS.has(usable) ? null : Buffer.concat(chunks), { status: usable, headers: responseHeaders }));
          });
        });
        if (body !== undefined) request.write(body);
        request.end();
      };

      if (route) tunnel(route, url.hostname, port, options.ca, stop.signal).then(send).catch(finish);
      else send();
    });
  };
  return transport as FetchLike;
}

/**
 * A proxy setting the transport cannot use (see proxySetting): not a URL, a scheme other than
 * http, or malformed credentials. Checked before any request, like the TLS guard below; with
 * `instance`, a setting NO_PROXY bypasses for it is no problem, since the run never uses it.
 */
export function proxyProblem(env: Env, instance?: URL): string | undefined {
  if (instance && bypassed(instance, env)) return undefined;
  return proxySetting(env)?.problem;
}

/** Refuses a process that disabled TLS verification, unless explicitly allowed (SEC-R-10). */
export function insecureTlsProblem(env: Env): string | undefined {
  if (env.NODE_TLS_REJECT_UNAUTHORIZED !== "0") return undefined;
  if (env.AI4SNOW_ALLOW_INSECURE_TLS === "1") return undefined;
  return "NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate checks for the instance connection";
}

/**
 * Risky node flags (SEC-R-10, OD-30): they weaken, log or replace TLS verification, the CA store or
 * the OpenSSL setup (`--tls-keylog` writes the session keys to a file, so a captured sign-in can be
 * decrypted; `--use-openssl-ca` trusts OpenSSL's store, whose file and folder SSL_CERT_FILE and
 * SSL_CERT_DIR choose; `--openssl-config` and `--openssl-shared-config` load an OpenSSL
 * configuration, which can load a provider module), load or run code (`--watch` reruns it, though
 * node removes it from the process it reruns, where WATCH_REPORT_DEPENDENCIES shows watch mode
 * instead; a config file, every spelling of `--config-file`, sets node flags through its
 * `nodeOptions` while node's command line shows only the config file), or open the process to a
 * debugger, or write its memory or environment to disk: a heap snapshot (Node's `--heapsnapshot-*`,
 * V8's `--heap-snapshot-on-oom` and `--heap-snapshot-on-gc`, a startup snapshot from
 * `--build-snapshot`) or a core dump from `--abort-on-uncaught-exception` where core dumps are on,
 * the password with it, or a diagnostic report from `--report-on-signal`,
 * `--report-uncaught-exception`, `--report-on-fatalerror` or `--report-on-process-timeout`, the
 * environment with it (FIX-017), or route its requests through a proxy by Node's own reading of the
 * proxy variables, outside proxySetting's checks (`--use-env-proxy`, FIX-043: it never routes the
 * transport, which opens its own sockets, but the built-in fetch of AI4SNOW_TRANSPORT=fetch follows it).
 * One list: `doctor` warns about these (and fails on `--tls-keylog`, FIX-017), and a protected
 * instance refuses them, in NODE_OPTIONS and on node's own command line. It is conservative;
 * NODE_EXTRA_CA_CERTS stays the way to trust a CA.
 */
export const RISKY_NODE_FLAG =
  /^(?:--tls-.+|--openssl-.+|--use-openssl-ca|--use-bundled-ca|--insecure-http-parser|--security-revert|-r|--require|--import|--loader|--experimental-loader|--(?:experimental-)?(?:default-)?config-file|-e|--eval|-p|--print|--snapshot-blob|--build-snapshot.*|--watch.*|--inspect.*|--debug-port|--heapsnapshot-.+|--heap-snapshot-.+|--abort-on-uncaught-exception|--report-on-signal|--report-uncaught-exception|--report-on-fatalerror|--report-on-process-timeout|--use-env-proxy)$/;

/**
 * A protected instance also refuses `--use-system-ca`, which replaces the CA store with the
 * system's; elsewhere it is a way to trust a CA (doctor's `ca` check, the TLS error's hint).
 */
const refusedOnProtected = (name: string): boolean => name === "--use-system-ca" || RISKY_NODE_FLAG.test(name);

/**
 * A flag's names as Node reads it: `--name` before any `=`, `_` read as `-`. A single-dash token
 * longer than a short flag reads both ways, failing closed: as Node's short flag (`-rfile` is
 * `-r`) and as the V8 flag a single dash also names (`-heap_snapshot_on_oom` is
 * `--heap-snapshot-on-oom`, V8 reading `_` as `-`).
 */
function flagNames(token: string): string[] {
  const name = (token.split("=")[0] as string).replace(/_/g, "-");
  if (token.startsWith("--")) return [name];
  return name.length > 2 ? [token.slice(0, 2), `-${name}`] : [name];
}

/** The flag names on node's own command line (`process.execArgv`), read as in NODE_OPTIONS; values are never kept. */
export function commandFlagNames(execArgv: readonly string[]): string[] {
  return execArgv.filter((arg) => /^--?[A-Za-z]/.test(arg)).flatMap(flagNames);
}

/**
 * The flag names in NODE_OPTIONS, split as Node splits it (spaces; double quotes with backslash
 * escapes), read as flagNames reads them. Values are never kept.
 */
export function nodeOptionNames(raw: string | undefined): string[] {
  const tokens: string[] = [];
  let token = "";
  let quoted = false;
  let started = false;
  const text = raw ?? "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted && c === "\\" && i + 1 < text.length) {
      token += text[++i];
    } else if (c === '"') {
      quoted = !quoted;
      started = true;
    } else if (!quoted && /\s/.test(c)) {
      if (started) tokens.push(token);
      token = "";
      started = false;
    } else {
      token += c;
      started = true;
    }
  }
  if (started) tokens.push(token);
  return tokens.filter((t) => /^--?[A-Za-z]/.test(t)).flatMap(flagNames);
}

/**
 * Node 22 and 24 read a node config file named by any process argument that starts with
 * `--experimental-config-file` or `--experimental-default-config-file`, the script's own
 * arguments included (Node 26 stops at the script); its `nodeOptions` then set node flags that
 * show neither in `execArgv` nor in NODE_OPTIONS. `--config-file` too, should a Node read it there.
 */
const CONFIG_FILE_ARGUMENT = /^--(?:experimental-)?(?:default-)?config-file/;

/** Node's own environment proxy turned on by its variable: Node reads `NODE_USE_ENV_PROXY=1` only (FIX-043). */
export const nodeEnvProxy = (env: Env): boolean => env.NODE_USE_ENV_PROXY === "1";

/**
 * Why this process may not talk to a protected instance (OD-30), or undefined: certificate
 * checks switched off or allowed off, a flag from the list above in NODE_OPTIONS or in
 * `execArgv` (node's own command line, `process.execArgv`), one of the command's own arguments
 * (`args`) naming a config file, SSLKEYLOGFILE, to which a Node whose OpenSSL was built with
 * key logging (a system OpenSSL can be) writes every TLS connection's keys, watch mode, which
 * reruns the command without a new confirmation (FIX-017; bin.ts refuses it first), or
 * NODE_USE_ENV_PROXY=1, which, like `--use-env-proxy` in the list, turns on Node's own proxy
 * support (FIX-043). Exit 64.
 */
export function protectedTransportProblem(
  env: Env,
  execArgv: readonly string[] = [],
  args: readonly string[] = [],
): { message: string; hint: string } | undefined {
  const tls = [
    ...(env.AI4SNOW_ALLOW_INSECURE_TLS === "1" ? ["AI4SNOW_ALLOW_INSECURE_TLS=1"] : []),
    ...(env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ? ["NODE_TLS_REJECT_UNAUTHORIZED=0"] : []),
  ];
  const refused = (names: string[]): string[] => [...new Set(names.filter(refusedOnProtected))];
  const options = refused(nodeOptionNames(env.NODE_OPTIONS));
  const command = refused(commandFlagNames(execArgv));
  const operands = [...new Set(args.flatMap((arg) => CONFIG_FILE_ARGUMENT.exec(arg)?.[0] ?? []))];
  const keylog = Boolean(env.SSLKEYLOGFILE);
  const watched = env.WATCH_REPORT_DEPENDENCIES !== undefined;
  const proxied = nodeEnvProxy(env);
  if (!tls.length && !options.length && !command.length && !operands.length && !keylog && !watched && !proxied) return undefined;
  const risk = "(code loaded into the process, a debugger, its memory or environment written to disk, weaker TLS, or Node's own proxy)";
  const parts = [
    ...(tls.length ? [`${tls.join(" and ")} (certificate checks stay on there)`] : []),
    ...(keylog ? ["SSLKEYLOGFILE (a Node whose OpenSSL was built with key logging writes every TLS connection's keys to that file)"] : []),
    ...(watched ? ["watch mode (WATCH_REPORT_DEPENDENCIES: node reruns the command whenever a watched file changes, without a new confirmation)"] : []),
    ...(proxied ? ["NODE_USE_ENV_PROXY=1 (Node's own proxy support, which reads the proxy variables by its own rules, outside ai-4-snow's proxy checks)"] : []),
    ...(options.length ? [`NODE_OPTIONS with ${options.join(", ")} ${risk}`] : []),
    ...(command.length ? [`node started with ${command.join(", ")} ${risk}`] : []),
    ...(operands.length
      ? [`an argument starting with ${operands.join(", ")} (Node 22 and 24 then read a node config file, whose nodeOptions set node flags)`]
      : []),
  ];
  const without = [
    ...tls.map((t) => t.split("=")[0]),
    ...(keylog ? ["SSLKEYLOGFILE (unset it for that command)"] : []),
    ...(watched ? ["watch mode (node's --watch or --watch-path)"] : []),
    ...(proxied ? ["NODE_USE_ENV_PROXY (unset it for that command)"] : []),
    ...(options.length ? ["those NODE_OPTIONS flags"] : []),
    ...(command.length ? ["those node flags (run ai-4-snow itself)"] : []),
    ...(operands.length ? ["that argument (name the script file otherwise)"] : []),
  ];
  return {
    message: `A protected instance refuses ${parts.join(", and ")}; nothing was sent.`,
    hint: `run it without ${without.join(", ")}; to trust a corporate CA, set NODE_EXTRA_CA_CERTS to its PEM file`,
  };
}
