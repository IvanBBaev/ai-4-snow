// A signed frame and the context `checkFrame` reads, for the frame's tests and its contract test (B-908).
// The key is a test key made here: it verifies only with the fake transport (QM-11).
import { generateKeyPairSync, sign } from "node:crypto";
import { signedText } from "../../build/canon.js";
import { dataPolicy } from "../../build/policy.js";
import { frame as example } from "../story/fakes/examples.js";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
/** The test key's public half as approval-key.v1 stores it: base64 of its DER SPKI. */
export const PUBLIC_KEY = publicKey.export({ type: "spki", format: "der" }).toString("base64");
export const OTHER_KEY = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64");

/** The frame without its signature, signed again with the test key. */
export function signFrame(frame, key = privateKey) {
  const { signature: _signature, ...unsigned } = frame;
  return { ...unsigned, signature: sign(null, Buffer.from(signedText("frame", unsigned), "utf8"), key).toString("base64") };
}

/** The examples' frame on a PDI host, signed: a `synthetic` PDI, an agent account, `data` and `config`, 8 hours from its opening. */
export const FRAME = signFrame({ ...example, instance: { ...example.instance, host: "dev00000.service-now.com" } });
export const OPENED = Date.parse(FRAME.openedAt);
export const EXPIRES = Date.parse(FRAME.expiresAt);

/** kinds.v1's stages as story-v1 §3 states them (B-949 fills the file). */
export const STAGES = {
  data: "v1",
  config: "v1",
  "schema:add-field": "s2",
  logic: "s2",
  tests: "s2",
  code: "code-1",
};
export const kindStage = (kind) => STAGES[kind] ?? "off";
/** Pairs kinds.v1's rows would never give (a fake of B-949's rows: everything else pairs). */
export const OUTSIDE_PAIRS = new Set(["data sys_user_has_role", "data sys_security_acl", "config sys_script_include"]);
export const KINDS = { kindStage, allows: (kind, table) => !OUTSIDE_PAIRS.has(`${kind} ${table}`) };

/** B-965's table as its spec states it. */
export function roleKinds(role) {
  if (role === "pdi" || role === "dev") return { kinds: "frame", requires: [] };
  if (role === "test") return { kinds: ["data"], requires: ["notifications-off", "authorisation-record"] };
  return { kinds: [], requires: [] };
}

/** The context in which FRAME holds at OPENED: every fact the caller reads, overridable. */
export function context(more = {}) {
  const { policy: policyInput = {}, profile: profileInput = {}, ...rest } = more;
  const profile = { name: FRAME.profile, role: FRAME.envRole, account: FRAME.account, singleUser: false, userShared: false, ...profileInput };
  // B-271's role in the policy: the profile's, `undeclared` for a PDI (add --env has no pdi).
  const role = profile.role === "pdi" || profile.role === null ? "undeclared" : profile.role;
  return {
    purpose: "write",
    transport: "fake",
    env: {},
    key: { keyFp: FRAME.keyFp, publicKey: PUBLIC_KEY, test: true },
    profile,
    policy: dataPolicy({ profile: FRAME.profile, dataClass: "synthetic", protected: false, role, record: "missing", ...policyInput }),
    roleKinds,
    met: [],
    kinds: KINDS,
    journal: { firstOpenedAt: FRAME.openedAt, handles: [] },
    ...rest,
  };
}
