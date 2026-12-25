// doctor's tls check: certificate checks and TLS key logging.

import type { Env } from "../config.js";
import { insecureTlsProblem } from "../http.js";
import { ok, warn, fail, type DoctorCheck } from "./check.js";

/**
 * Certificate checks, and SSLKEYLOGFILE (FIX-017): an OpenSSL 3.5 or later built with key
 * logging writes the keys of every TLS connection to the file it names, and so does a Node built
 * against such a shared OpenSSL. Named, never its value; a warning, as the official Node builds
 * checked ignore it.
 */
export function tlsCheck(env: Env): DoctorCheck {
  const keylog = env.SSLKEYLOGFILE
    ? "SSLKEYLOGFILE is set: a Node whose OpenSSL (3.5 or later) was built with key logging, such as one built against the system's OpenSSL, writes the keys of every TLS connection to that file, and a protected instance refuses it"
    : undefined;
  const keylogHint = "unset SSLKEYLOGFILE unless you debug TLS on purpose, and find out who set it (a repository's editor or terminal settings can set it)";
  const named = (detail: string): string => (keylog ? `${detail}; ${keylog}` : detail);
  const hinted = (hint: string): string => (keylog ? `${hint}; ${keylogHint}` : hint);
  if (env.NODE_TLS_REJECT_UNAUTHORIZED !== "0") {
    return keylog ? warn("tls", named("certificate checks are on"), keylogHint) : ok("tls", "certificate checks are on");
  }
  if (insecureTlsProblem(env)) {
    return fail(
      "tls",
      named("NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate checks; run, probe and discover refuse to start"),
      hinted("unset NODE_TLS_REJECT_UNAUTHORIZED; to trust a corporate CA, set NODE_EXTRA_CA_CERTS to its PEM file"),
    );
  }
  return warn(
    "tls",
    named(
      "certificate checks are off (NODE_TLS_REJECT_UNAUTHORIZED=0, allowed by AI4SNOW_ALLOW_INSECURE_TLS=1): anyone on the network path can read the password",
    ),
    hinted("unset both and trust the proxy's CA with NODE_EXTRA_CA_CERTS"),
  );
}
