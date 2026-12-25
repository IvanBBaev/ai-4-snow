// Environment roles (B-965): the role of an instance, and the kinds of `kinds.v1` that role allows. The only
// role-to-kind table: the frame's `env-role` check and the matrix in the docs read it, and a source scan refuses a second one
// in the forms it knows (test/environments.test.js).
import { classState, readClassRecord } from "./class-record.js";
import { dataHome, listInstanceNames, loadProfileFlags, profileHost, type Env } from "./config.js";
import { isPdiHost, type LiveSignals } from "./policy.js";
import type { RoleKinds } from "./story/frame.js";
import type { EnvRole, KindName } from "./story/types.js";

export interface EnvironmentsApi {
  /**
   * The role of an instance: the one declared at `add` (the confirmed one, where a person confirmed it), else `pdi` on a
   * PDI host. `null` when there is no such profile, it declares no role, or the record of the confirmed role cannot be used:
   * the profile may say another role than the confirmed one. A profile that cannot be read is an error.
   */
  roleOf(instance: string, env?: Env): EnvRole | null;
  /**
   * The kinds a role allows and what it requires. The role is declared at `add`, never verified: an accident guard.
   * It only narrows: the class, protection and the frame refuse on their own. No role, an unknown one or an instance
   * that says it is production allows no kind.
   */
  kindsFor(role: EnvRole | null | undefined, signals?: Pick<LiveSignals, "production">): RoleKinds;
}

interface Row {
  kinds: "frame" | readonly KindName[];
  requires: readonly ("notifications-off" | "authorisation-record")[];
}

/** OD-45 (D15). `"frame"`: every kind the frame allows. The CHECK read is not a kind: every frame has it. */
const ROLE_KINDS: Readonly<Record<EnvRole, Row>> = {
  pdi: { kinds: "frame", requires: [] },
  dev: { kinds: "frame", requires: [] },
  test: { kinds: ["data"], requires: ["notifications-off", "authorisation-record"] },
  uat: { kinds: [], requires: [] },
  staging: { kinds: [], requires: [] },
  clone: { kinds: [], requires: [] },
};

export const kindsFor: EnvironmentsApi["kindsFor"] = (role, signals) => {
  // Own names only: `constructor` or `__proto__` is no role.
  const row = typeof role === "string" && Object.hasOwn(ROLE_KINDS, role) ? ROLE_KINDS[role] : undefined;
  if (!row || signals?.production === true) return { kinds: [], requires: [] };
  // Copies: a caller cannot change the table.
  return { kinds: row.kinds === "frame" ? "frame" : [...row.kinds], requires: [...row.requires] };
};

export const roleOf: EnvironmentsApi["roleOf"] = (instance, env = process.env) => {
  if (!listInstanceNames(env).includes(instance)) return null;
  const { dataClass, role: declared, protected: isProtected } = loadProfileFlags(instance, env);
  const data = dataHome(env);
  // classState falls back to the profile's role here, with the class at `confidential`; that role could allow more kinds.
  if (readClassRecord(data, instance).state === "bad") return null;
  const { role } = classState({ name: instance, dataClass, role: declared, protected: isProtected }, data);
  if (role !== "undeclared") return role;
  return isPdiHost(profileHost(instance, env)) ? "pdi" : null;
};
