// doctor's profile check, one per profile.

import path from "node:path";
import {
  AmbiguousHostError,
  instancesDir,
  listInstanceNames,
  normalizeBaseUrl,
  parseDataClass,
  parseProtected,
  parseRole,
  parsePerfAllow,
  parseWrites,
  readInstanceFile,
  ticketWaiverOf,
  type Env,
  type ProfileWrites,
} from "../config.js";
import { classState, type ClassState } from "../class-record.js";
import { CliError } from "../errors.js";
import { authorisationText, authorisationView, parseAuthRecord } from "../mandate.js";
import { productionView } from "../production-view.js";
import { ok, warn, fail, message, unreadable, ACCESS_HINT, unreadableInstances, type DoctorCheck } from "./check.js";

/** One profile: parses, host, protection, credential source. The password is only tested for presence. */
export function profileCheck(
  name: string,
  env: Env,
  home: string,
  now: () => number = Date.now,
): { check: DoctorCheck; host?: string; writes?: ProfileWrites } {
  const file = path.join(instancesDir(env), `${name}.env`);
  const at = { instance: name };
  const closed = unreadableInstances(env);
  if (closed) return { check: fail("profile", closed, ACCESS_HINT, at) };
  if (!listInstanceNames(env).includes(name)) {
    const known = listInstanceNames(env);
    return {
      check: fail(
        "profile",
        `no profile "${name}"${known.length ? `; known: ${known.join(", ")}` : ""}`,
        "the user creates it: ai-4-snow add <name> --host <host> --user <user>",
        at,
      ),
    };
  }
  let values: Record<string, string>;
  let isProtected: boolean;
  let state: ClassState;
  let writes: ProfileWrites | undefined;
  let perfAllow: string[] | undefined;
  try {
    values = readInstanceFile(file);
    isProtected = parseProtected(values.SN_PROTECTED, file);
    const { dataClass } = parseDataClass(values.SN_DATA_CLASS, file);
    const authorisation = parseAuthRecord(values, file);
    writes = parseWrites(values.SN_WRITES, file);
    perfAllow = parsePerfAllow(values.SN_PERF_ALLOW, file);
    const declared = { name, dataClass, role: parseRole(values.SN_ENVIRONMENT, file), protected: isProtected };
    state = classState({ ...declared, ...(authorisation ? { authorisation } : {}) }, home, now);
  } catch (error) {
    if (!(error instanceof CliError)) return { check: fail("profile", unreadable(`the instance file ${file}`, error), ACCESS_HINT, at) };
    return { check: fail("profile", message(error), "the user fixes the instance file in their own editor", at) };
  }
  let host: string;
  try {
    host = new URL(normalizeBaseUrl(values.SN_INSTANCE ?? "", { customDomain: /^(1|true|yes)$/i.test(values.SN_CUSTOM_DOMAIN ?? "") })).host;
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    // The message names SN_INSTANCE and never repeats a value that holds user info (FIX-014); a custom domain without a dot
    // or a scheme says how the user writes it (FIX-245).
    const hint = error instanceof AmbiguousHostError && error.hint ? error.hint : "the user fixes SN_INSTANCE in the instance file";
    return { check: fail("profile", message(error), hint, at) };
  }
  const missing = ["SN_USER", "SN_PASSWORD"].filter((key) => !values[key]);
  const protection = values.SN_PROTECTED === undefined ? "protected (SN_PROTECTED missing: protected by default)" : isProtected ? "protected" : "not protected";
  // The waiver (B-227) and the indexed fields (B-273) a person wrote into the profile are always shown.
  const waiver = ticketWaiverOf(values);
  const { dataClass, role } = state;
  const byDefault = values.SN_DATA_CLASS === undefined && dataClass === "confidential" ? " (SN_DATA_CLASS missing: confidential by default)" : "";
  const classed = `class ${dataClass}${byDefault}, role ${role}`;
  const authorisation = authorisationView(state.policy);
  const inForce = {
    ...at,
    dataClass,
    role,
    production: productionView(home, name, host),
    ...(authorisation ? { authorisation } : {}),
    ...(writes ? { writes } : {}),
  };
  const known = { host, ...(writes ? { writes } : {}) };
  const record = authorisation ? `, ${authorisationText(authorisation)}` : "";
  const detail = `${host}, ${protection}, ${classed}${writes ? `, writes ${writes}` : ""}${record}${waiver ? `, ticket waived: ${waiver}` : ""}${perfAllow ? `, indexed by SN_PERF_ALLOW: ${perfAllow.join(", ")}` : ""}, credentials from the instance file`;
  if (missing.length) {
    return {
      check: fail(
        "profile",
        `${detail}; ${missing.join(" and ")} empty`,
        "the user fills it in, in their own editor or terminal; never paste a password into a chat",
        inForce,
      ),
      ...known,
    };
  }
  if (state.warnings.length) {
    const hint = `a person confirms the class and role: ai-4-snow class -i ${name} --lower`;
    return { check: warn("profile", `${detail}; ${state.warnings.join("; ")}`, hint, inForce), ...known };
  }
  // Only a record that is there and does not count is a warning; that `confidential` without one refuses discover is in the detail.
  if (authorisation?.id !== undefined && authorisation.state !== "valid" && state.policy.record !== "not-needed")
    return {
      check: warn("profile", detail, 'a person renews the authorisation record in the profile (README: "The authorisation record")', inForce),
      ...known,
    };
  return { check: ok("profile", detail, inForce), ...known };
}
