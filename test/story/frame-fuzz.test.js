// B-908 AC2: the fuzzed validator. 10,000 frames generated from the examples' frame by seeded mutations: the validator
// never throws, and never accepts a frame without a named set, an application, an expiry or `cadence: step`, with a
// non-null reserved field, with a kind kinds.v1 has off or a pair it does not give, or with a table of the never list; and nothing it accepts is
// refused by schemas/frame.v1.json (never looser than the schema).
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateFrame } from "../../build/story/frame.js";
import { neverRows, isTableMatcher, matchesNeverPattern } from "../../build/never/index.js";
import { SCHEMAS } from "../support/schema.mjs";
import { FRAME, KINDS, kindStage, OUTSIDE_PAIRS } from "../support/frame.mjs";

const RUNS = 10_000;

/** mulberry32: a small seeded generator, so a failure names its seed and replays. */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KIND_NAMES = ["data", "config", "schema:add-field", "logic", "tests", "code", "schema", "security-config", "baseline", "raw", "tests:run", "nope"];
const TABLES = [
  "x_acme_story_item",
  "sys_choice",
  "incident",
  "sys_audit",
  "sys_audit_delete",
  "syslog",
  "ip_access",
  "sys_scope",
  "sys_db_object",
  "sys_update_xml",
  "Incident",
  "",
  "a".repeat(81),
];
const SCALARS = [
  null,
  true,
  false,
  0,
  1,
  -1,
  1.5,
  2 ** 53,
  "",
  "x",
  "step",
  "phase",
  "a".repeat(201),
  "0123456789abcdef".repeat(2),
  "f".repeat(64),
  "2030-01-01T04:00:00.000Z",
  "2030-01-02T00:00:00Z",
  "10",
  [],
  {},
];
const TOP = Object.keys(FRAME);
const NEVER_TABLES = neverRows({ frame: true }).flatMap((row) => row.match.filter(isTableMatcher).flatMap((m) => m.tables));

const clone = (value) => structuredClone(value);

function mutate(frame, next) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const mutations = [
    () => delete frame[pick(TOP)],
    () => (frame[pick(TOP)] = pick(SCALARS)),
    () => (frame.reserved = { delivery: pick(SCALARS), extension: pick(SCALARS) }),
    () => (frame[pick(["authId", "provider", "ticketDigest"])] = pick(SCALARS)),
    () => (frame.cadence = pick(["step", "phase", "none", null, "STEP"])),
    () => {
      const kinds = {};
      const count = Math.floor(next() * 3);
      for (let i = 0; i < count; i++) kinds[pick(KIND_NAMES)] = Array.from({ length: Math.floor(next() * 3) }, () => pick(TABLES));
      frame.kinds = kinds;
    },
    () => (frame.kinds = { ...(frame.kinds && typeof frame.kinds === "object" ? frame.kinds : {}), [pick(KIND_NAMES)]: [pick(TABLES)] }),
    () => (frame[pick(["openedAt", "expiresAt", "storyExpiresAt"])] = pick(SCALARS)),
    () => (frame[`x-${pick(["a", "note", "B", "x".repeat(41)])}`] = pick(SCALARS)),
    () => (frame.budget = { writeRuns: pick([0, 15, 16, 1.5]), records: pick([0, 50, 51]), scriptPosts: pick([0, 80, 81, "80"]) }),
    () =>
      (frame.platform = {
        historyExpires: { value: pick(SCALARS), source: pick(["property", "default", "guess"]) },
        rollbackUntil: FRAME.platform.rollbackUntil,
      }),
    () => (frame.info = { [pick(["git", "rowCap", "x-run", "other"])]: pick(SCALARS) }),
    () => (frame.instance = { ...FRAME.instance, [pick(["key", "host", "instanceId", "build", "extra"])]: pick(SCALARS) }),
    () => (frame.user = pick(["other.agent", "a b", ""])),
  ];
  const count = 1 + Math.floor(next() * 3);
  for (let i = 0; i < count; i++) pick(mutations)();
  return frame;
}

const hasNull = (frame, key) => Object.prototype.hasOwnProperty.call(frame, key) && frame[key] === null;

test("AC2: 10,000 generated frames: the validator never throws and never accepts what v1 refuses, nor what the schema refuses", () => {
  const seed = 908;
  const next = random(seed);
  let accepted = 0;
  for (let run = 0; run < RUNS; run++) {
    const frame = run % 10 === 0 ? clone(FRAME) : mutate(clone(FRAME), next);
    let result;
    assert.doesNotThrow(() => (result = validateFrame(frame, KINDS)), `seed ${seed} run ${run}`);
    if (!result.ok) {
      assert.ok(result.problems.length > 0);
      continue;
    }
    accepted += 1;
    const where = `seed ${seed} run ${run}: ${JSON.stringify(frame).slice(0, 400)}`;
    assert.match(String(frame.updateSet), /^[0-9a-f]{32}$/, where);
    assert.match(String(frame.application), /^[0-9a-f]{32}$/, where);
    assert.ok(typeof frame.expiresAt === "string" && Number.isFinite(Date.parse(frame.expiresAt)), where);
    assert.equal(frame.cadence, "step", where);
    assert.deepEqual(frame.reserved, { delivery: null, extension: null }, where);
    for (const key of ["authId", "provider", "ticketDigest"]) assert.ok(hasNull(frame, key), `${key}: ${where}`);
    for (const [kind, tables] of Object.entries(frame.kinds)) {
      assert.notEqual(kindStage(kind), "off", where);
      for (const table of tables) {
        assert.ok(!NEVER_TABLES.some((pattern) => matchesNeverPattern(pattern, table)), `${table}: ${where}`);
        assert.ok(!OUTSIDE_PAIRS.has(`${kind} ${table}`), `${kind} ${table}: ${where}`);
      }
    }
    assert.ok(SCHEMAS.frame(frame), `${where}\n${JSON.stringify(SCHEMAS.frame.errors)}`);
  }
  // Not vacuous: the unchanged tenth and some harmless mutations pass, and most mutations are refused.
  assert.ok(accepted >= RUNS / 10 && accepted < RUNS / 2, `accepted ${accepted}`);
});
