// doctor's transport check.

import type { Env } from "../config.js";
import { ok, warn, type DoctorCheck } from "./check.js";

export function transportCheck(env: Env): DoctorCheck {
  const value = env.AI4SNOW_TRANSPORT;
  if (!value) return ok("transport", "ai-4-snow's own HTTPS transport");
  if (value === "fetch") {
    return warn(
      "transport",
      "AI4SNOW_TRANSPORT=fetch: Node's built-in fetch, which ignores HTTPS_PROXY unless Node's own proxy support is on (NODE_USE_ENV_PROXY=1 or --use-env-proxy) and then reads it by Node's rules, outside ai-4-snow's proxy checks, and gives up after 300 s",
      "unset AI4SNOW_TRANSPORT unless you debug the transport",
    );
  }
  return warn("transport", `AI4SNOW_TRANSPORT=${value} is not a known value; the own HTTPS transport is used`, "unset AI4SNOW_TRANSPORT");
}
