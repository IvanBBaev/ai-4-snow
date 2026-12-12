// Makes network failures diagnosable. Node's fetch throws TypeError("fetch failed")
// and hides the real reason (TLS, DNS, refused connection) in its `cause` chain.

/** What the output carries as `cause`: the error code and what to do about it. */
export interface NetworkCause {
  code: string;
  hint: string;
}

export interface NetworkErrorDetail extends NetworkCause {
  errno?: number | string;
  syscall?: string;
  hostname?: string;
}

const MAX_DEPTH = 5;

const PROXY_SETUP = "behind a proxy set HTTPS_PROXY, and NO_PROXY for hosts reached directly";

const TLS_HINT =
  "TLS: the certificate chain is not trusted, often because of corporate TLS inspection; " +
  "set NODE_EXTRA_CA_CERTS=<path to the root CA .pem>, or run Node with --use-system-ca (Node 22.15+)";
const DNS_HINT = `DNS or proxy: the instance host name did not resolve; check the host, VPN and DNS (${PROXY_SETUP})`;
const NETWORK_HINT = `Network or proxy: the instance could not be reached or dropped the connection; check VPN, firewall and proxy (${PROXY_SETUP})`;
const SLOW_HINT = "The instance accepted the request but did not answer before the HTTP client's own timeout";
const OTHER_HINT = "Network error: check the connection to the instance";

const HINTS: Readonly<Record<string, string>> = {
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: TLS_HINT,
  UNABLE_TO_GET_ISSUER_CERT: TLS_HINT,
  SELF_SIGNED_CERT_IN_CHAIN: TLS_HINT,
  DEPTH_ZERO_SELF_SIGNED_CERT: TLS_HINT,
  CERT_HAS_EXPIRED: TLS_HINT,
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: TLS_HINT,
  ENOTFOUND: DNS_HINT,
  EAI_AGAIN: DNS_HINT,
  ECONNREFUSED: NETWORK_HINT,
  ETIMEDOUT: NETWORK_HINT,
  ECONNRESET: NETWORK_HINT,
  EHOSTUNREACH: NETWORK_HINT,
  ENETUNREACH: NETWORK_HINT,
  UND_ERR_CONNECT_TIMEOUT: NETWORK_HINT,
  UND_ERR_SOCKET: NETWORK_HINT,
  UND_ERR_HEADERS_TIMEOUT: SLOW_HINT,
  UND_ERR_BODY_TIMEOUT: SLOW_HINT,
  EPROXY: "Proxy: the HTTPS_PROXY proxy refused or failed the tunnel; check the proxy address, its credentials and NO_PROXY",
};

/** The error and its causes, outermost first, at most MAX_DEPTH links. */
function causeChain(error: unknown): Record<string, unknown>[] {
  const links: Record<string, unknown>[] = [];
  let current: unknown = error;
  while (links.length < MAX_DEPTH && current !== null && typeof current === "object") {
    links.push(current as Record<string, unknown>);
    current = (current as { cause?: unknown }).cause;
  }
  return links;
}

/** Error codes along the `cause` chain (at most 5 levels), outermost first. */
export function causeCodes(error: unknown): string[] {
  return causeChain(error)
    .map((link) => link.code)
    .filter((code): code is string => typeof code === "string");
}

/**
 * The most telling code on the `cause` chain with a hint, plus the errno, syscall
 * and hostname found along the way. Undefined when no link carries a string code.
 */
export function describeNetworkError(error: unknown): NetworkErrorDetail | undefined {
  const links = causeChain(error);
  const coded = links.filter((link) => typeof link.code === "string");
  const link = coded.find((l) => (l.code as string) in HINTS) ?? coded[0];
  if (!link) return undefined;
  const code = link.code as string;
  const pick = (key: "syscall" | "hostname"): string | undefined => {
    const value = [link, ...links].map((l) => l[key]).find((v) => typeof v === "string" && v !== "");
    return value as string | undefined;
  };
  const errno = link.errno;
  const syscall = pick("syscall");
  const hostname = pick("hostname");
  return {
    code,
    hint: HINTS[code] ?? OTHER_HINT,
    ...(typeof errno === "number" || typeof errno === "string" ? { errno } : {}),
    ...(syscall ? { syscall } : {}),
    ...(hostname ? { hostname } : {}),
  };
}

/** A URL (absolute or relative) without its query string or fragment. */
export function stripQuery(url: string): string {
  return url.split(/[?#]/, 1)[0] ?? "";
}

/** Removes the query string and fragment of every absolute URL in a message. */
export function stripUrlQueries(text: string): string {
  return text.replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s?#"'<>]*)[?#][^\s"'<>]*/gi, "$1");
}

/**
 * A one-line description of a thrown error for a failure message: the error's own
 * message plus the code, syscall and hostname from its cause chain, without URL queries.
 */
export function networkErrorMessage(error: unknown, detail: NetworkErrorDetail | undefined = describeNetworkError(error)): string {
  const base = error instanceof Error ? error.message : String(error);
  const extra = detail ? [detail.code, detail.syscall, detail.hostname].filter((part) => part && !base.includes(part)) : [];
  return stripUrlQueries(extra.length > 0 ? `${base} (${extra.join(" ")})` : base);
}
