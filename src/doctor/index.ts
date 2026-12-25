// The checks of `doctor` (B-123): the registry that fixes their order, and the run over it. A check is a module of this
// folder and its place here.

import { listInstanceNames, resolveInstanceName } from "../config.js";
// Type only: approval/ is loaded at the point of use (B-919).
import type * as ApprovalKeyFile from "../approval/key-file.js";
import { packageVersion } from "../version.js";
import { warn, fail, ACCESS_HINT, guarded, unreadableInstances, type DoctorCheck, type DoctorOutput, type DoctorInputs } from "./check.js";
import { nodeCheck } from "./node.js";
import { nodeOptionsCheck } from "./node-options.js";
import { foldersCheck } from "./folders.js";
import { layoutCheck } from "./layout.js";
import { permissionsCheck } from "./permissions.js";
import { keysCheck } from "./keys.js";
import { approvalKeyCheck, localKeyFp } from "./approval-key.js";
import { tlsCheck } from "./tls.js";
import { caCheck } from "./ca.js";
import { proxyCheck } from "./proxy.js";
import { transportCheck } from "./transport.js";
import { shadowingCheck } from "./shadowing.js";
import { skillChecks } from "./skill.js";
import { defaultCheck } from "./default.js";
import { profileCheck } from "./profile.js";
import { policyCheck } from "./policy.js";
import { authCheck } from "./auth.js";
import { knowledgeCheck } from "./knowledge.js";
import { probeCheck } from "./probe.js";

/** What the local checks are given: the inputs, and what more than one step of the run needs. */
export interface LocalInputs extends DoctorInputs {
  execArgv: readonly string[];
  /** The tls check, made before the others: the probe needs its status. */
  tls: DoctorCheck;
  approvalKeys: typeof ApprovalKeyFile;
}

/** The local checks, in the order of the output. */
export const LOCAL_CHECKS: readonly (readonly [check: string, run: (inputs: LocalInputs) => DoctorCheck | DoctorCheck[]])[] = [
  ["node", ({ nodeVersion, platform }) => nodeCheck(nodeVersion, platform)],
  ["node-options", ({ env, execArgv }) => nodeOptionsCheck(env, execArgv)],
  ["folders", ({ env, platform, cwd }) => foldersCheck(env, platform, cwd)],
  ["layout", ({ env, platform }) => layoutCheck(env, platform)],
  ["permissions", ({ env, platform, readAcl }) => permissionsCheck(env, platform, readAcl)],
  ["keys", ({ env, platform, home }) => keysCheck(env, platform, home)],
  ["approval-key", ({ approvalKeys, approvalKeyDir, platform, now, readAcl }) => approvalKeyCheck(approvalKeys, approvalKeyDir, platform, now(), readAcl)],
  ["tls", ({ tls }) => tls],
  ["ca", ({ env, platform, execArgv }) => caCheck(env, { platform, execArgv })],
  ["proxy", ({ env }) => proxyCheck(env)],
  ["transport", ({ env }) => transportCheck(env)],
  ["shadowing", ({ env, platform, cwd }) => shadowingCheck(env, platform, cwd)],
  ["skill", ({ env, platform, cwd }) => skillChecks(env, platform, cwd)],
  ["default", ({ env }) => defaultCheck(env)],
];

/** Runs every check; `probe` (with `instance`) adds the online one. */
export async function runDoctor(inputs: DoctorInputs): Promise<DoctorOutput> {
  const { env, now, home } = inputs;
  // -i names a profile, by the rule every command applies (no path, no ".."), before anything is read: else exit 64 (FIX-023).
  if (inputs.instance !== undefined) resolveInstanceName(inputs.instance, env);
  const tls = tlsCheck(env);
  const execArgv = inputs.execArgv ?? [];
  const approvalKeys = await import("../approval/key-file.js");
  const local: LocalInputs = { ...inputs, execArgv, tls, approvalKeys };
  const keyFp = localKeyFp(approvalKeys, inputs);
  const checks: DoctorCheck[] = LOCAL_CHECKS.flatMap(([check, run]) => guarded(check, () => run(local)));
  const closed = unreadableInstances(env);
  const known = closed ? [] : listInstanceNames(env);
  const names = inputs.instance !== undefined ? [inputs.instance] : known;
  if (!names.length)
    checks.push(
      closed
        ? fail("profile", closed, ACCESS_HINT)
        : warn("profile", "no instances configured", "the user creates one: ai-4-snow add <name> --host <host> --user <user>"),
    );
  let profileOk = false;
  for (const name of names) {
    const profile = profileCheck(name, env, home, now);
    checks.push(profile.check);
    // A name without a profile: its sign-in record and knowledge are not read (FIX-023).
    if (known.includes(name))
      checks.push(authCheck(name, home, now), knowledgeCheck(name, profile.host, home, now), policyCheck(name, profile.host, profile.writes, keyFp, home));
    profileOk = profile.check.status !== "fail";
  }
  if (inputs.probe && inputs.instance !== undefined) checks.push(await probeCheck(inputs, inputs.instance, profileOk, tls.status !== "fail"));
  return {
    v: 1,
    command: "doctor",
    ok: !checks.some((c) => c.status === "fail"),
    ...(inputs.instance !== undefined ? { instance: inputs.instance } : {}),
    version: packageVersion(),
    online: Boolean(inputs.probe),
    checks,
  };
}
