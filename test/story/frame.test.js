// B-908: frame.v1 — checkFrame's table (class × role × protected × CI × account × kind × cadence), the validator's
// cross-field rules and reserved fields, the key and the signature, the life and the horizon on a fake clock, the
// revision chain and compareRevision, the never list in the frame's validator, and the frame reasons in one list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateKeyPairSync } from "node:crypto";
import { H } from "../../build/canon.js";
import { FRAME_REASONS } from "../../build/errors.js";
import { dataPolicy, frameCell } from "../../build/policy.js";
import { FRAME_REFUSALS } from "../../build/story/types.js";
import { checkFrame, compareRevision, frameId, horizon, MAX_HANDLES, validateFrame, verify } from "../../build/story/frame.js";
import { NEVER_LIST, isTableMatcher } from "../../build/never/index.js";
import { context, DAY, EXPIRES, FRAME, HOUR, KINDS, kindStage, OPENED, OTHER_KEY, PUBLIC_KEY, signFrame } from "../support/frame.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SECOND = 1000;
const SYS_ID = "0123456789abcdef".repeat(2);
const iso = (ms) => new Date(ms).toISOString();
const reason = (refusal) => (refusal === null ? null : `${refusal.kind}:${refusal.reason}`);
const kinds = KINDS;
/** A PDI host as policy.ts's isPdiHost reads it: one's own account needs one. */
const PDI = { ...FRAME.instance, host: "dev00000.service-now.com" };
const problemsOf = (value) => {
  const result = validateFrame(value, kinds);
  return result.ok ? [] : result.problems.map((p) => p.reason);
};

// ---------------------------------------------------------------------------------------------
// AC1: the table

const CLASSES = ["synthetic", "internal", "confidential"];
const ROLES = ["pdi", "dev", "test", "uat", "staging", "clone"];
const KIND_SETS = [
  { data: ["x_acme_story_item"] },
  { data: ["x_acme_story_item"], config: ["sys_choice"] },
  { config: ["sys_choice"] },
  { logic: ["sys_script"] },
  { code: ["sys_script_include"] },
];
const ACCOUNTS = [
  { name: "agent", account: "agent", singleUser: false, userShared: false },
  { name: "agent-shared", account: "agent", singleUser: false, userShared: true },
  { name: "own-single", account: "own", singleUser: true, userShared: false },
  { name: "own-not-single", account: "own", singleUser: false, userShared: false },
];
const CI = [
  { name: "local", env: {}, transport: "real" },
  { name: "fake", env: {}, transport: "fake" },
  { name: "CI", env: { CI: "true" }, transport: "real" },
  { name: "GITHUB_ACTIONS", env: { GITHUB_ACTIONS: "true" }, transport: "real" },
  { name: "CI=false", env: { CI: "false" }, transport: "real" },
  { name: "CI-fake", env: { CI: "true", GITHUB_ACTIONS: "true" }, transport: "fake" },
];

/** What the decisions say, written apart from the module: the expected refusal of one cell. */
function expected({ cls, role, protect, ci, account, kindSet, cadence }) {
  if (cadence !== "step") return "frame:cadence";
  if (ci.transport === "real" && Object.values(ci.env).some((v) => v !== "")) return "frame:ci";
  if (protect) return "frame:protected";
  if (cls !== "synthetic") return "frame:class-not-enabled";
  if (account.account === "own" ? !(role === "pdi" && account.singleUser) : account.userShared) return "frame:account";
  const allowed = role === "pdi" || role === "dev" ? null : role === "test" ? ["data"] : [];
  if (allowed && !Object.keys(kindSet).every((k) => allowed.includes(k))) return "frame:env-role";
  if (Object.keys(kindSet).some((k) => kindStage(k) !== "v1")) return "frame:kind-not-enabled";
  return null;
}

test("AC1: the table over class × role × protected × CI × account × kind × cadence gives the expected refusal, never looser than the class", () => {
  const signed = new Map();
  let cells = 0;
  let admitted = 0;
  for (const cls of CLASSES)
    for (const role of ROLES)
      for (const account of ACCOUNTS)
        for (const [k, kindSet] of KIND_SETS.entries())
          for (const cadence of ["step", "phase"]) {
            const key = `${cls}/${role}/${account.account}/${k}/${cadence}`;
            if (!signed.has(key)) {
              const channels = Object.fromEntries(Object.keys(kindSet).map((x) => [x, "signature"]));
              signed.set(key, signFrame({ ...FRAME, instance: PDI, class: cls, envRole: role, account: account.account, kinds: kindSet, channels, cadence }));
            }
            const frame = signed.get(key);
            for (const protect of [false, true])
              for (const ci of CI) {
                const ctx = context({
                  env: ci.env,
                  transport: ci.transport,
                  key: { keyFp: FRAME.keyFp, publicKey: PUBLIC_KEY, test: ci.transport === "fake" },
                  profile: { role, account: account.account, singleUser: account.singleUser, userShared: account.userShared },
                  policy: { dataClass: cls, protected: protect, record: "valid" },
                  met: ["notifications-off", "authorisation-record"],
                });
                const want = expected({ cls, role, protect, ci, account, kindSet, cadence });
                const got = checkFrame(frame, ctx, OPENED + HOUR);
                assert.equal(reason(got), want, `${key} protected=${protect} ${ci.name} ${account.name}`);
                cells += 1;
                if (got === null) {
                  admitted += 1;
                  // Never looser than the class alone (policy.ts's frame cell).
                  assert.equal(frameCell(ctx.policy).on, true);
                  assert.equal(ctx.policy.dataClass, "synthetic");
                }
              }
          }
  assert.equal(cells, 3 * 6 * 4 * 5 * 2 * 2 * 6);
  assert.ok(admitted > 0);
});

test("AC1: a live signal that raises the class refuses as the class does; the policy's frame cell says why", () => {
  for (const signals of [{ production: true }, { clone: true }, { domainSeparated: true }]) {
    const ctx = context({ policy: { signals } });
    assert.equal(reason(checkFrame(FRAME, ctx, OPENED)), "frame:class-not-enabled", JSON.stringify(signals));
    const cell = frameCell(ctx.policy);
    assert.equal(cell.on, false);
    assert.equal(cell.refusal.failure, "class");
    assert.match(cell.refusal.message, /raised from synthetic/);
  }
  // The profile's class in force differs from the frame's.
  assert.equal(reason(checkFrame(signFrame({ ...FRAME, class: "internal" }), context(), OPENED)), "frame:class-not-enabled");
  const protectedCell = frameCell(dataPolicy({ profile: "p", dataClass: "synthetic", protected: true, role: "dev", record: "missing" }));
  assert.deepEqual([protectedCell.on, protectedCell.refusal.failure, protectedCell.refusal.exit], [false, "protected", 3]);
  assert.equal(frameCell(dataPolicy({ profile: "p", dataClass: "synthetic", protected: false, role: "undeclared", record: "missing" })).on, true);
});

test("the role: declared at add and equal to the frame's; a test role needs both requirements; no role is no frame", () => {
  const onTest = signFrame({ ...FRAME, envRole: "test", kinds: { data: ["x_acme_story_item"] }, channels: { data: "signature" } });
  const met = ["notifications-off", "authorisation-record"];
  assert.equal(checkFrame(onTest, context({ profile: { role: "test" }, met }), OPENED), null);
  assert.equal(reason(checkFrame(onTest, context({ profile: { role: "test" }, met: ["notifications-off"] }), OPENED)), "frame:env-role");
  assert.equal(reason(checkFrame(FRAME, context({ profile: { role: null } }), OPENED)), "frame:env-role");
  assert.equal(reason(checkFrame(FRAME, context({ profile: { role: "dev" } }), OPENED)), "frame:env-role");
  // The policy's role (B-271's) says the same as the profile's: `undeclared` for a PDI.
  assert.equal(reason(checkFrame(FRAME, context({ policy: { role: "test" } }), OPENED)), "frame:env-role");
  // A declared PDI on a host that is not one (B-965: `pdi` is B-229's host pattern), whatever the account.
  for (const host of ["acme.example.test", "dev00000.service-now.com.example.test", "dev123.service-now.com"])
    assert.equal(reason(checkFrame(signFrame({ ...FRAME, instance: { ...FRAME.instance, host } }), context(), OPENED)), "frame:env-role", host);
  assert.equal(reason(checkFrame(FRAME, context({ policy: { role: "dev" } }), OPENED)), "frame:env-role");
  // B-965 not built (its stub throws): the frame refuses.
  const notBuilt = () => {
    throw new Error("not built");
  };
  assert.equal(reason(checkFrame(FRAME, context({ roleKinds: notBuilt }), OPENED)), "frame:env-role");
});

test("the account and the profile: the declared account is the frame's, and the profile is the frame's", () => {
  assert.equal(reason(checkFrame(FRAME, context({ profile: { account: "own" } }), OPENED)), "frame:account");
  assert.equal(reason(checkFrame(FRAME, context({ profile: { account: null } }), OPENED)), "frame:account");
  assert.equal(reason(checkFrame(FRAME, context({ profile: { name: "other-profile" } }), OPENED)), "precondition:frame");
  // One's own account: a single-user profile, the role pdi and a PDI host.
  const own = (instance) => signFrame({ ...FRAME, account: "own", instance });
  const single = context({ profile: { account: "own", singleUser: true } });
  assert.equal(checkFrame(own(PDI), single, OPENED), null);
  assert.equal(reason(checkFrame(own({ ...FRAME.instance, host: "acme.example.test" }), single, OPENED)), "frame:account");
  assert.equal(reason(checkFrame(own({ ...FRAME.instance, host: "dev00000.service-now.com.example.test" }), single, OPENED)), "frame:account");
  assert.equal(reason(checkFrame(own(PDI), context({ profile: { account: "own", singleUser: "yes" } }), OPENED)), "frame:account");
});

// ---------------------------------------------------------------------------------------------
// The key and the signature (QM-11: a test key only with the fake transport)

test("the key: another fingerprint or a test key with a real transport is wrong-key; a changed record or another key's signature is unsigned", () => {
  const otherFp = { keyFp: "SHA256:another-key-fp", publicKey: PUBLIC_KEY, test: true };
  assert.equal(reason(checkFrame(FRAME, context({ key: otherFp }), OPENED)), "frame:wrong-key");
  assert.equal(reason(checkFrame(FRAME, context({ transport: "real" }), OPENED)), "frame:wrong-key");
  // Only `test: false` marks a real key: a missing flag is a test key.
  assert.equal(reason(checkFrame(FRAME, context({ transport: "real", key: { keyFp: FRAME.keyFp, publicKey: PUBLIC_KEY } }), OPENED)), "frame:wrong-key");
  assert.equal(checkFrame(FRAME, context({ transport: "real", key: { keyFp: FRAME.keyFp, publicKey: PUBLIC_KEY, test: false } }), OPENED), null);
  assert.equal(reason(checkFrame(FRAME, context({ key: { keyFp: FRAME.keyFp, publicKey: OTHER_KEY, test: true } }), OPENED)), "frame:unsigned");
  assert.equal(reason(checkFrame({ ...FRAME, budget: { ...FRAME.budget, records: 1 } }, context(), OPENED)), "frame:unsigned");
  const { signature: _signature, ...bare } = FRAME;
  assert.equal(reason(checkFrame(bare, context(), OPENED)), "frame:unsigned");
  assert.equal(reason(checkFrame({ ...FRAME, signature: "" }, context(), OPENED)), "frame:unsigned");
  assert.equal(reason(checkFrame({ ...FRAME, signature: "QUFBQQ==" }, context(), OPENED)), "frame:unsigned");
});

test("verify: Ed25519 over the typed text only; another key, a non-Ed25519 key, a malformed key or a re-encoded signature never verifies", () => {
  assert.equal(verify(FRAME, PUBLIC_KEY), true);
  assert.equal(verify(FRAME, OTHER_KEY), false);
  assert.equal(verify(FRAME, "bm90IGEga2V5"), false);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey;
  assert.equal(verify(FRAME, rsa), false);
  assert.equal(verify({ ...FRAME, signature: FRAME.signature.replace(/^./, (c) => (c === "A" ? "B" : "A")) }, PUBLIC_KEY), false);
  assert.equal(verify({ ...FRAME, signature: `${FRAME.signature}\n` }, PUBLIC_KEY), false);
});

test('the id: H("frame", the record without its signature)', () => {
  const { signature: _signature, ...unsigned } = FRAME;
  assert.equal(frameId(FRAME), H("frame", unsigned));
  assert.equal(frameId(unsigned), frameId(FRAME));
  assert.notEqual(frameId({ ...FRAME, "x-note": "another" }), frameId(FRAME));
});

// ---------------------------------------------------------------------------------------------
// The validator

test("the reserved fields: a non-null delivery, extension, authId, provider or ticket digest is frame: reserved", () => {
  for (const change of [
    { reserved: { delivery: "update-set", extension: null } },
    { reserved: { delivery: null, extension: "x" } },
    { authId: SYS_ID },
    { provider: "claude-code" },
    { ticketDigest: "a".repeat(64) },
  ]) {
    const frame = signFrame({ ...FRAME, ...change });
    assert.ok(problemsOf(frame).includes("reserved"), JSON.stringify(change));
    assert.equal(reason(checkFrame(frame, context(), OPENED)), "frame:reserved", JSON.stringify(change));
  }
});

test("the validator: a missing set, application, expiry or signature; another cadence; an off kind; a shape the schema refuses", () => {
  for (const key of ["updateSet", "application", "expiresAt", "openedAt", "storyExpiresAt", "platform", "kinds", "reserved", "authId"]) {
    const { [key]: _gone, ...rest } = FRAME;
    assert.equal(reason(checkFrame(signFrame(rest), context(), OPENED)), "precondition:frame", key);
  }
  assert.equal(reason(checkFrame(signFrame({ ...FRAME, cadence: "phase" }), context(), OPENED)), "frame:cadence");
  assert.equal(reason(checkFrame(signFrame({ ...FRAME, cadence: "none" }), context(), OPENED)), "frame:cadence");
  const off = signFrame({ ...FRAME, kinds: { ...FRAME.kinds, schema: ["x_acme_story_item"] } });
  assert.deepEqual(problemsOf(off), ["kind-off"]);
  assert.equal(reason(checkFrame(off, context(), OPENED)), "frame:kind-not-enabled");
  for (const change of [
    { kinds: {} },
    { kinds: { data: ["Incident"] } },
    { kinds: { data: ["incident", "incident"] } },
    { kinds: { data: Array.from({ length: 65 }, (_, i) => `t${i}`) } },
    { kinds: { unknown: ["incident"] } },
    { channels: { data: "chat" } },
    { budget: { ...FRAME.budget, records: 51 } },
    { budget: { ...FRAME.budget, writeRuns: 1.5 } },
    { revision: 0 },
    { unknownField: 1 },
    { "x-object": { nested: true } },
    { info: { harness: "demo", rowCap: -1 } },
    { info: { secretive: "x" } },
    { platform: { historyExpires: FRAME.platform.historyExpires } },
    { platform: { ...FRAME.platform, extra: { value: "1", source: "guess" } } },
    { openedAt: "2030-02-31T00:00:00Z" },
    { openedAt: "2030-01-01T00:00:00+00:00" },
    { signature: "not base64!" },
    { instance: { ...FRAME.instance, host: "Demo.EXAMPLE" } },
  ])
    assert.ok(problemsOf({ ...FRAME, ...change }).includes("invalid"), JSON.stringify(change));
  // A pair kinds.v1 does not give, and kinds.v1 not built (its lookups throw).
  for (const kindSet of [{ data: ["sys_user_role"] }, { config: ["sys_script_include"] }]) {
    const outside = signFrame({ ...FRAME, kinds: kindSet, channels: Object.fromEntries(Object.keys(kindSet).map((k) => [k, "signature"])) });
    assert.deepEqual(problemsOf(outside), ["kind-off"], JSON.stringify(kindSet));
    assert.equal(reason(checkFrame(outside, context(), OPENED)), "frame:kind-not-enabled", JSON.stringify(kindSet));
  }
  const throws = () => {
    throw new Error("not built");
  };
  for (const stub of [
    { kindStage: throws, allows: () => true },
    { kindStage, allows: throws },
  ]) {
    assert.equal(validateFrame(FRAME, stub).ok, false);
    assert.equal(reason(checkFrame(FRAME, context({ kinds: stub }), OPENED)), "frame:kind-not-enabled");
  }
  assert.deepEqual(problemsOf(null), ["invalid"]);
  assert.deepEqual(problemsOf([FRAME]), ["invalid"]);
  // x- slots are signed and inert.
  assert.equal(checkFrame(signFrame({ ...FRAME, "x-note": "n", info: { ...FRAME.info, "x-run": 3 } }), context(), OPENED), null);
});

test("the bounds: 32 platform facts and 32 x- slots pass, 33 are refused", () => {
  const facts = (n) => ({
    ...FRAME.platform,
    ...Object.fromEntries(Array.from({ length: n - 2 }, (_, i) => [`fact${i}`, { value: "1", source: "property" }])),
  });
  assert.deepEqual(problemsOf({ ...FRAME, platform: facts(32) }), []);
  assert.deepEqual(problemsOf({ ...FRAME, platform: facts(33) }), ["invalid"]);
  const { "x-demo": _demo, ...base } = FRAME;
  const slots = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`x-s${i}`, i]));
  assert.deepEqual(problemsOf({ ...base, ...slots(32) }), []);
  assert.deepEqual(problemsOf({ ...base, ...slots(33) }), ["invalid"]);
  assert.deepEqual(problemsOf({ ...FRAME, info: { ...slots(32) } }), []);
  assert.deepEqual(problemsOf({ ...FRAME, info: { ...slots(33) } }), ["invalid"]);
});

test("the life: expiresAt within 8 hours of openedAt and never past the story's horizon; a first revision within 7 days", () => {
  assert.ok(problemsOf(signFrame({ ...FRAME, expiresAt: iso(OPENED + 8 * HOUR + SECOND) })).includes("invalid"));
  assert.deepEqual(problemsOf(signFrame({ ...FRAME, expiresAt: iso(OPENED + 8 * HOUR) })), []);
  assert.ok(problemsOf(signFrame({ ...FRAME, expiresAt: FRAME.openedAt })).includes("invalid"));
  assert.ok(problemsOf(signFrame({ ...FRAME, storyExpiresAt: iso(OPENED + 4 * HOUR) })).includes("invalid"));
  assert.ok(problemsOf(signFrame({ ...FRAME, storyExpiresAt: iso(OPENED + 7 * DAY + SECOND) })).includes("invalid"));
  assert.ok(problemsOf(signFrame({ ...FRAME, prevFrameId: "a".repeat(64) })).includes("invalid"));
  assert.ok(problemsOf(signFrame({ ...FRAME, revision: 2 })).includes("invalid"));
});

test("the never list: the frame's validator refuses every table a matcher names, in any operation; a neighbour passes", () => {
  const tables = NEVER_LIST.rows.flatMap((row) => row.match.filter(isTableMatcher).flatMap((m) => m.tables.map((t) => [row.id, t])));
  assert.ok(tables.length >= 10);
  for (const [row, pattern] of tables) {
    const name = pattern.endsWith("*") ? `${pattern.slice(0, -1)}x` : pattern;
    const frame = signFrame({ ...FRAME, kinds: { data: [name] }, channels: { data: "signature" } });
    assert.deepEqual(problemsOf(frame), ["never"], `${row} ${name}`);
    assert.equal(reason(checkFrame(frame, context(), OPENED)), "precondition:never", `${row} ${name}`);
  }
  for (const neighbour of ["sys_aud", "sys_history", "ip_accessx", "sys_scope_privilege", "x_acme_story_item"])
    assert.deepEqual(problemsOf(signFrame({ ...FRAME, kinds: { data: [neighbour] }, channels: { data: "signature" } })), [], neighbour);
  // FIX-154: a family's pattern takes every table it matches but its documented tables of other data (`except`).
  for (const family of ["sys_auth_policy_context", "sys_mfa_factor", "sys_schema_attribute_m2m", "sys_kmf_crypto_module"])
    assert.deepEqual(problemsOf(signFrame({ ...FRAME, kinds: { data: [family] }, channels: { data: "signature" } })), ["never"], family);
  // An authentication profile is a credential record (B-946).
  for (const excepted of ["sys_auth_scope", "sys_schema_attribute"])
    assert.deepEqual(problemsOf(signFrame({ ...FRAME, kinds: { data: [excepted] }, channels: { data: "signature" } })), [], excepted);
});

// ---------------------------------------------------------------------------------------------
// AC3: the life and the horizon on a fake clock

/** Revision 1 opened at day 0, revision 2 opened at day 7 − 2 h, ending at the story's 7 days. */
function revisions() {
  const first = FRAME;
  const opened = OPENED + 7 * DAY - 2 * HOUR;
  const second = signFrame({ ...FRAME, revision: 2, prevFrameId: frameId(first), openedAt: iso(opened), expiresAt: FRAME.storyExpiresAt });
  return { first, second, opened };
}

test("AC3: 8 h + 1 s is expired; before the opening the frame is not open; after expiry only the reconciliation read passes", () => {
  assert.equal(checkFrame(FRAME, context(), OPENED), null);
  assert.equal(checkFrame(FRAME, context(), EXPIRES - 1), null);
  assert.equal(reason(checkFrame(FRAME, context(), OPENED + 8 * HOUR + SECOND)), "frame:expired");
  assert.equal(reason(checkFrame(FRAME, context(), EXPIRES)), "frame:expired");
  assert.equal(reason(checkFrame(FRAME, context({ purpose: "read" }), EXPIRES + SECOND)), "frame:expired");
  assert.equal(checkFrame(FRAME, context({ purpose: "reconcile" }), EXPIRES + SECOND), null);
  for (const closed of [true, "yes", 1, null])
    assert.equal(reason(checkFrame(FRAME, context({ purpose: "reconcile", closed }), EXPIRES + SECOND)), "frame:expired", String(closed));
  assert.equal(checkFrame(FRAME, context({ closed: false }), OPENED), null);
  assert.equal(reason(checkFrame(FRAME, context(), OPENED - 1)), "precondition:frame");
  assert.equal(reason(checkFrame(FRAME, context(), Number.NaN)), "precondition:frame");
});

test("AC3: day 8, a historyExpires 23 h ahead and a rollbackUntil 47 h ahead are horizon; the reconciliation read still passes", () => {
  const { first, second, opened } = revisions();
  const ctx = (more = {}) => context({ previous: { frame: first, widened: false }, ...more });
  assert.equal(checkFrame(second, ctx(), opened), null);
  assert.equal(checkFrame(second, ctx(), OPENED + 7 * DAY - 1), null);
  assert.equal(reason(checkFrame(second, ctx(), OPENED + 7 * DAY)), "frame:horizon");
  assert.equal(checkFrame(second, ctx({ purpose: "reconcile" }), OPENED + 7 * DAY), null);
  const now = OPENED + 2 * HOUR;
  const handle = (more) => ({ startedAt: FRAME.openedAt, historyExpires: iso(now + 30 * DAY), rollbackUntil: iso(now + 10 * DAY), ...more });
  for (const more of [{ historyExpires: iso(now + 23 * HOUR) }, { rollbackUntil: iso(now + 47 * HOUR) }]) {
    const journal = { firstOpenedAt: FRAME.openedAt, handles: [handle(more)] };
    assert.equal(reason(checkFrame(FRAME, context({ journal }), now)), "frame:horizon", JSON.stringify(more));
    assert.equal(checkFrame(FRAME, context({ journal, purpose: "reconcile" }), now), null);
  }
  for (const more of [{ historyExpires: iso(now + 25 * HOUR) }, { rollbackUntil: iso(now + 49 * HOUR) }]) {
    const journal = { firstOpenedAt: FRAME.openedAt, handles: [handle(more)] };
    assert.equal(checkFrame(FRAME, context({ journal }), now), null, JSON.stringify(more));
  }
  // The journal's first opening is this frame's own for a first revision, and never after a later one's.
  assert.equal(reason(checkFrame(FRAME, context({ journal: { firstOpenedAt: iso(OPENED - DAY), handles: [] } }), OPENED)), "precondition:frame");
  assert.equal(reason(checkFrame(second, ctx({ journal: { firstOpenedAt: iso(opened + 1000), handles: [] } }), opened + 2000)), "precondition:frame");
});

// ---------------------------------------------------------------------------------------------
// AC4: the horizon's retention

test("AC4: an unknown handle takes its run's start plus the frame's retention; an unresolved retention is unknown", () => {
  const first = OPENED;
  const started = OPENED + 3 * HOUR;
  const unknown = { startedAt: iso(started), historyExpires: "unknown", rollbackUntil: "unknown" };
  const retention = (history, rollback, source = "property") => ({ historyExpires: { value: history, source }, rollbackUntil: { value: rollback, source } });
  const journal = { firstOpenedAt: iso(first), handles: [unknown] };
  assert.equal(horizon(journal, retention("30", "3")), started + 3 * DAY - 48 * HOUR);
  assert.equal(horizon(journal, retention("2", "10", "default")), started + 2 * DAY - 24 * HOUR);
  assert.equal(horizon(journal, retention("30", "10")), first + 7 * DAY);
  assert.equal(horizon({ firstOpenedAt: iso(first), handles: [] }, retention("30", "10")), first + 7 * DAY);
  for (const bad of [null, "", "0", "1.5", "ten", "10000", " 10"]) {
    assert.equal(horizon(journal, retention(bad, "10")), "unknown", String(bad));
    assert.equal(horizon(journal, retention("30", bad)), "unknown", String(bad));
  }
  assert.equal(horizon({ firstOpenedAt: "yesterday", handles: [] }, retention("30", "10")), "unknown");
  assert.equal(horizon({ firstOpenedAt: iso(first), handles: [{ ...unknown, startedAt: "soon" }] }, retention("30", "10")), "unknown");
  assert.equal(horizon({ firstOpenedAt: iso(first), handles: [{ ...unknown, historyExpires: "2030-13-01T00:00:00Z" }] }, retention("30", "10")), "unknown");
  const known = { startedAt: iso(started), historyExpires: iso(started + 30 * DAY), rollbackUntil: iso(started + 10 * DAY) };
  const many = Array.from({ length: MAX_HANDLES + 1 }, () => known);
  assert.equal(horizon({ firstOpenedAt: iso(first), handles: many }, retention("30", "10")), "unknown");
  assert.equal(horizon({ firstOpenedAt: iso(first), handles: many.slice(1) }, retention("30", "10")), first + 7 * DAY);
  // checkFrame refuses an unknown horizon before the life.
  const noRetention = signFrame({ ...FRAME, platform: retention(null, "10", "default") });
  assert.equal(reason(checkFrame(noRetention, context(), OPENED)), "precondition:horizon-unknown");
  // The reconciliation read is the one that settles the journal: it passes an unknown horizon, after expiry too.
  assert.equal(checkFrame(noRetention, context({ purpose: "reconcile" }), OPENED + 9 * HOUR), null);
  assert.equal(reason(checkFrame(noRetention, context({ purpose: "read" }), OPENED)), "precondition:horizon-unknown");
});

// ---------------------------------------------------------------------------------------------
// AC5: revisions

test("AC5: compareRevision flags a new table, a new kind and a higher budget, and passes an equal or narrower revision", () => {
  assert.equal(compareRevision(FRAME, { ...FRAME, kinds: { ...FRAME.kinds, data: ["incident", "problem"] } }).wider, true);
  assert.equal(compareRevision(FRAME, { ...FRAME, kinds: { ...FRAME.kinds, logic: ["sys_script"] } }).wider, true);
  for (const key of ["writeRuns", "records", "scriptPosts"]) {
    const prev = { ...FRAME, budget: { ...FRAME.budget, [key]: FRAME.budget[key] - 1 } };
    assert.equal(compareRevision(prev, FRAME).wider, true, key);
  }
  assert.deepEqual(compareRevision(FRAME, FRAME), { wider: false, reasons: [] });
  assert.equal(compareRevision(FRAME, { ...FRAME, kinds: { data: ["incident"] }, budget: { writeRuns: 1, records: 1, scriptPosts: 3 } }).wider, false);
  assert.equal(compareRevision(FRAME, { ...FRAME, kinds: { data: [], config: ["sys_choice"] } }).wider, false);
});

test("the chain: a wider revision needs --widen; a broken link, a later horizon or a forged previous revision is refused", () => {
  const first = FRAME;
  const next = (change) =>
    signFrame({ ...FRAME, revision: 2, prevFrameId: frameId(first), openedAt: iso(OPENED + HOUR), expiresAt: iso(OPENED + 9 * HOUR), ...change });
  const at = OPENED + 2 * HOUR;
  const ctx = (previous, widened = false) => context({ previous: { frame: previous, widened } });
  assert.equal(checkFrame(next({}), ctx(first), at), null);
  const wide = next({ kinds: { ...FRAME.kinds, data: ["incident", "problem"] } });
  assert.equal(reason(checkFrame(wide, ctx(first), at)), "frame:widen-needed");
  assert.equal(checkFrame(wide, ctx(first, true), at), null);
  assert.equal(reason(checkFrame(next({ prevFrameId: "a".repeat(64) }), ctx(first), at)), "precondition:frame");
  assert.equal(reason(checkFrame(next({ storyUid: "another-uid-0123456" }), ctx(first), at)), "precondition:frame");
  assert.equal(reason(checkFrame(next({ revision: 3 }), ctx(first), at)), "precondition:frame");
  assert.equal(reason(checkFrame(next({}), context(), at)), "precondition:frame");
  // The same instance, profile, account, user, class, role, application and set as the previous revision.
  for (const change of [
    { instance: { ...FRAME.instance, instanceId: "f".repeat(32) } },
    { instance: { ...FRAME.instance, host: "dev12345.service-now.com" } },
    { instance: { ...FRAME.instance, key: "other" } },
    { application: "e".repeat(32) },
    { updateSet: "d".repeat(32) },
    { user: "other.agent" },
  ])
    assert.equal(reason(checkFrame(next(change), ctx(first, true), at)), "precondition:frame", JSON.stringify(change));
  for (const change of [{ profile: "other-profile" }, { account: "own" }, { class: "internal" }, { envRole: "dev" }]) {
    const prev = signFrame({ ...first, ...change });
    assert.equal(reason(checkFrame(next({ prevFrameId: frameId(prev) }), ctx(prev, true), at)), "precondition:frame", JSON.stringify(change));
  }
  // The previous revision verifies with the pinned key.
  assert.equal(reason(checkFrame(next({}), ctx({ ...first, budget: { ...first.budget, records: 1 } }), at)), "precondition:frame");
  // A previous revision of a replaced key counts as wider.
  const replaced = signFrame({ ...first, keyFp: "SHA256:replaced-key-fp" });
  const afterReplaced = next({ prevFrameId: frameId(replaced) });
  assert.equal(reason(checkFrame(afterReplaced, ctx(replaced), at)), "frame:widen-needed");
  assert.equal(checkFrame(afterReplaced, ctx(replaced, true), at), null);
  // A later revision never passes the story's horizon.
  const earlier = signFrame({ ...first, storyExpiresAt: iso(OPENED + 6 * DAY) });
  assert.equal(reason(checkFrame(next({ prevFrameId: frameId(earlier) }), ctx(earlier), at)), "precondition:frame");
});

// ---------------------------------------------------------------------------------------------
// The reasons

test("the frame reasons are one list: B-279's table, the story's types and refusals.v1.json", () => {
  const data = JSON.parse(readFileSync(path.join(root, "src", "story", "data", "refusals.v1.json"), "utf8"));
  assert.deepEqual(data.frame, [...FRAME_REASONS]);
  assert.deepEqual([...FRAME_REFUSALS], [...FRAME_REASONS]);
  const b902 = ["expired", "class-not-enabled", "widen-needed", "env-role", "unsigned", "wrong-key"];
  for (const name of [...b902, "horizon", "kind-not-enabled", "cadence", "reserved"]) assert.ok(FRAME_REASONS.includes(name), name);
});
