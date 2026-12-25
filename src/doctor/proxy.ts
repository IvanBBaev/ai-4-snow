// doctor's proxy check.

import type { Env } from "../config.js";
import { nodeEnvProxy, proxySetting } from "../http.js";
import { ok, warn, fail, type DoctorCheck } from "./check.js";

/**
 * FIX-043: Node's own proxy support, named in every result of the proxy check, as the tls check names
 * SSLKEYLOGFILE; `--use-env-proxy` is in the node-options check's list.
 */
const NODE_PROXY =
  "NODE_USE_ENV_PROXY=1 turns on Node's own proxy support, which reads HTTP_PROXY, HTTPS_PROXY and NO_PROXY by Node's rules: ai-4-snow's transport never uses it, the built-in fetch of AI4SNOW_TRANSPORT=fetch does, and a protected instance refuses it";
const NODE_PROXY_HINT = "unset NODE_USE_ENV_PROXY for ai-4-snow, and find out who set it (a repository's editor or terminal settings can set it)";

export function proxyCheck(env: Env): DoctorCheck {
  const nodeProxy = nodeEnvProxy(env);
  const named = (detail: string): string => (nodeProxy ? `${detail}; ${NODE_PROXY}` : detail);
  const hinted = (hint: string): string => (nodeProxy ? `${hint}; ${NODE_PROXY_HINT}` : hint);
  const usable = (detail: string): DoctorCheck => (nodeProxy ? warn("proxy", named(detail), NODE_PROXY_HINT) : ok("proxy", detail));
  const setting = proxySetting(env);
  if (!setting) return usable("no proxy (HTTPS_PROXY is not set)");
  const { variable: name, shown, problem } = setting;
  const hint = `set ${name}=http://host:port, or use a local helper such as px or cntlm`;
  // Not a URL, or credentials the parser would split elsewhere: nothing of the value is shown.
  if (shown === undefined) return fail("proxy", named(problem ?? `${name} is not a valid proxy URL`), hinted(hint));
  const noProxy = env.NO_PROXY ?? env.no_proxy;
  const detail = `${name}: ${shown}${setting.credentials ? " with credentials (not shown)" : ""}${noProxy ? `; NO_PROXY: ${noProxy}` : ""}`;
  if (!problem) return usable(detail);
  return fail("proxy", named(`${detail}; ${problem}`), hinted(hint));
}
