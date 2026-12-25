// doctor's probe check, the online one (`--online -i <name>`).

import { loadInstance } from "../config.js";
import { proxyProblem } from "../http.js";
import { ok, fail, type DoctorCheck, type DoctorInputs } from "./check.js";
import { keylogSource } from "./node-options.js";

export async function probeCheck(inputs: DoctorInputs, name: string, profileOk: boolean, tlsOk: boolean): Promise<DoctorCheck> {
  const at = { instance: name };
  if (!profileOk) return fail("probe", "not probed: the profile is not usable", "fix the profile first", at);
  if (!tlsOk) return fail("probe", "not probed: certificate checks are off", "fix the tls check first", at);
  // This process logs its TLS keys too: a sign-in would put the password's session into the file.
  const keylog = keylogSource(inputs.env, inputs.execArgv ?? []);
  if (keylog) return fail("probe", `not probed: ${keylog}`, "fix the node-options check first", at);
  const profile = loadInstance(name, inputs.env);
  // As run and probe: never through a proxy setting the transport refuses (NO_PROXY may bypass it).
  if (proxyProblem(inputs.env, new URL(profile.baseUrl))) return fail("probe", "not probed: the proxy setting is not usable", "fix the proxy check first", at);
  const result = await (inputs.probe as NonNullable<DoctorInputs["probe"]>)(profile);
  if ("stopped" in result) return fail("probe", `not probed: ${result.stopped}`, result.hint, at);
  if (result.ok) return ok("probe", `signed in and opened Scripts - Background in ${result.durationMs} ms; nothing ran`, at);
  const what = `${result.failure ?? "failed"}${result.reason ? ` (${result.reason})` : ""}: ${result.message ?? ""}`.trim();
  return fail("probe", what, result.hint ?? result.cause?.hint ?? `ai-4-snow probe -i ${name}`, at);
}
