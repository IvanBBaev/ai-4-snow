// doctor's default check: the instance a command takes without -i.

import path from "node:path";
import { configHome, defaultInstanceName, listInstanceNames, type Env } from "../config.js";
import { ok, fail, entryAt, unreadable, ACCESS_HINT, unreadableInstances, type DoctorCheck } from "./check.js";

export function defaultCheck(env: Env): DoctorCheck {
  const source = env.AI4SNOW_INSTANCE?.trim() ? "AI4SNOW_INSTANCE" : "ai-4-snow use";
  const closed = unreadableInstances(env);
  if (closed) return fail("default", closed, ACCESS_HINT);
  const file = path.join(configHome(env), "default");
  let name: string | undefined;
  try {
    // A link that loops is no file to defaultInstanceName.
    if (source !== "AI4SNOW_INSTANCE") entryAt(file);
    name = defaultInstanceName(env);
  } catch (error) {
    return fail("default", unreadable(`the file ${file}`, error), ACCESS_HINT);
  }
  if (!name) return ok("default", "no default instance: commands need -i <name>");
  if (!listInstanceNames(env).includes(name)) {
    return fail(
      "default",
      `the default instance "${name}" (from ${source}) has no profile`,
      `the user picks another one: ai-4-snow use <name>${source === "AI4SNOW_INSTANCE" ? ", or unset AI4SNOW_INSTANCE" : ""}`,
    );
  }
  return ok("default", `default instance "${name}" (from ${source})`);
}
