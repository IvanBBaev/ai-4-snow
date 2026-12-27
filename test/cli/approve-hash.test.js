// B-931 (APPROVE-HASH): a write outside a story runs only with the approveHash of what it sends. The binding's
// known-answer vectors and its parts with stub adapters (B-932's selection and B-285's code are not built); the
// flag file's refusals; and through the CLI: every bound input changed after the dry run is refused with zero
// requests while the unchanged input runs, the dry run and check --write agree, and the dry run's stdout holds the
// wrapper only on request. No approval unlocks B-019's never block: none is issued for it, and none is honoured, a
// hash issued before the list blocked the script included.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { APPROVE_PARTS, approveBinding, approveHash, approves, boundParts, partHash } from "../../build/approve-hash.js";
import { COMMON_OPTIONS } from "../../build/cli/options.js";
import { COMMANDS } from "../../build/commands/index.js";
import { toEnvelope } from "../../build/errors.js";
import { approveFields, approveGate, refuseApprove } from "../../build/flags/approve.js";
import { readHistory } from "../../build/history.js";
import { inputRecord } from "../../build/input-hash.js";
import { LIVE_FILE } from "../../build/knowledge/identity.js";
import { knowledgeDir, writeKnowledge } from "../../build/knowledge/store.js";
import { asDryRun, dataDir, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "../support/fake-fetch.mjs";
import { inputHmacOf } from "../support/journal.mjs";
import { plausible } from "../support/knowledge.mjs";
import { assertSchema } from "../support/schema.mjs";
import { tempDir } from "../support/tmp.mjs";

const INPUT = "8ce6833260b0cf03995e9eb5eb75fd7c8e091dc51470565fdad0342c66b87dc9";
const ZERO = "0".repeat(64);

// Stub adapters: what B-932 (a literal selection's count and the hash of its sorted sys_ids) and B-285 (a code
// record's field, with digests of its base and its result) will hand in. Only their manifests matter here.
const selection = (overrides = {}) => ({ table: "incident", query: "active=true^priority=1", count: 3, sysIds: "a".repeat(64), ...overrides });
const code = (overrides = {}) => ({
  table: "sys_script_include",
  record: "c".repeat(32),
  field: "script",
  base: "b".repeat(64),
  result: "d".repeat(64),
  ...overrides,
});

// Known answers computed with an independent implementation (Python: the canonical text spelled out literally, then
// hashlib.sha256 over the UTF-8 bytes of "ai4snow/<domain>/v1\n" and that text).
const SELECTION_HASH = "5d222f5ee14208b3c96063bb9881d424dabdb5da7e0cd54d69b33bb1d9c71400";
const CODE_HASH = "d1e1b8d2cfd422a61429efde8b6d322ad8a9e00dc128536de3c758fb344d3cb6";
const VECTORS = [
  [
    "no parts, a zero input",
    { input: ZERO, selection: null, code: null },
    `{"code":null,"input":"${ZERO}","selection":null}`,
    "16574fb9cd212fd3cbd19e817d0db6d710449d3d126a192f89db6a8e300da7f6",
  ],
  [
    "no parts",
    { input: INPUT, selection: null, code: null },
    `{"code":null,"input":"${INPUT}","selection":null}`,
    "efe23bb6e80d68fe84eb6f409d06c6f5e2050cd9ad09c3cba93c94cf907fbf4f",
  ],
  [
    "a selection part",
    { input: INPUT, selection: SELECTION_HASH, code: null },
    `{"code":null,"input":"${INPUT}","selection":"${SELECTION_HASH}"}`,
    "ab97282cf44cabfce847d24b6234f94f939bccdd8acff6171b7650478c895f08",
  ],
  [
    "both parts",
    { input: INPUT, selection: SELECTION_HASH, code: CODE_HASH },
    `{"code":"${CODE_HASH}","input":"${INPUT}","selection":"${SELECTION_HASH}"}`,
    "932bf668132334685d847ad15449ae8ce21fb62532fbc38190826ac0cd834297",
  ],
];

test('approveHash is H("approve", {input, selection, code}): the known-answer vectors, and each part\'s manifest under its own domain', () => {
  const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
  for (const [name, binding, text, expected] of VECTORS) {
    assert.equal(sha256(`ai4snow/approve/v1\n${text}`), expected, `${name}: the vector itself`);
    assert.equal(approveHash(binding), expected, name);
  }
  assert.equal(partHash("selection", selection()), SELECTION_HASH);
  assert.equal(partHash("code", code()), CODE_HASH);
  assert.equal(partHash("code", selection()), "b07c82709d72d9168e97ac3a78458732cf4b24b5106382df8d5d8688a548af2a", "a selection manifest hashed as code");
  assert.deepEqual(approveBinding(INPUT), { input: INPUT, selection: null, code: null }, "a write without parts binds both as null");
  assert.deepEqual(approveBinding(INPUT, { selection: selection(), code: code() }), { input: INPUT, selection: SELECTION_HASH, code: CODE_HASH });
  assert.deepEqual(approveBinding(INPUT, { selection: null, code: undefined }), approveBinding(INPUT), "a part handed in as null or undefined is none");
  assert.deepEqual(APPROVE_PARTS, ["selection", "code"]);
});

test("AC 3: with stub adapters a changed selection or code manifest changes approveHash, and a hash computed without a part the write has is refused", () => {
  const write = approveBinding(INPUT, { selection: selection() });
  const hash = approveHash(write);
  assert.ok(approves(hash, write));
  assert.ok(approves(hash.toUpperCase(), write), "the hex in either case");
  const seen = new Map([[hash, "the selection as shown"]]);
  for (const [what, manifests] of [
    ["one record more in the selection", { selection: selection({ count: 4 }) }],
    ["another record in the selection", { selection: selection({ sysIds: "e".repeat(64) }) }],
    ["another query", { selection: selection({ query: "active=true^priority=2" }) }],
    ["another table", { selection: selection({ table: "problem" }) }],
    ["a code part as well", { selection: selection(), code: code() }],
    ["another code result", { selection: selection(), code: code({ result: "f".repeat(64) }) }],
    ["another code base", { selection: selection(), code: code({ base: "0".repeat(64) }) }],
    ["the manifest as the other part", { code: selection() }],
  ]) {
    const other = approveHash(approveBinding(INPUT, manifests));
    assert.ok(!seen.has(other), `${what} gives the hash of ${seen.get(other)}`);
    seen.set(other, what);
    assert.equal(approves(hash, approveBinding(INPUT, manifests)), false, `the shown hash does not approve ${what}`);
  }
  // A hash computed without a part the write has (check, offline, binds the input alone): never the write's.
  const withoutPart = approveHash(approveBinding(INPUT));
  assert.equal(approves(withoutPart, write), false);
  assert.equal(approves(withoutPart, approveBinding(INPUT, { code: code() })), false);
  assert.deepEqual(boundParts(write), ["selection"]);
  // Nor does B-017's input hash, nor anything that is not 64 hex characters.
  for (const given of [INPUT, "", `${hash} `, hash.slice(1), `${hash}0`, "g".repeat(64)]) assert.equal(approves(given, write), false, JSON.stringify(given));
});

test("the binding refuses what has no canonical form: an input that is not a SHA-256, an unknown part, a part without a manifest", () => {
  for (const input of ["", INPUT.toUpperCase(), INPUT.slice(1), undefined]) assert.throws(() => approveBinding(input), /input part/, String(input));
  assert.throws(() => approveBinding(INPUT, { scope: selection() }), /"scope" is not a part/);
  assert.throws(() => partHash("selection", null), /no manifest/);
  assert.throws(() => partHash("table", selection()), /not a part/);
  assert.throws(() => approveHash({ input: INPUT, selection: "x", code: null }), /selection part/);
  assert.throws(() => approveHash({ input: INPUT, selection: null }), /code part/);
  assert.throws(() => partHash("selection", { count: 1.5 }), /not an integer/, "canon.v1 refuses a fraction");
});

// The flag file, called by the run and check handlers.

const WRITE_VERDICT = { decision: "pass", mode: "write" };
const run = (overrides = {}) => ({
  command: "run",
  values: { write: true, ...overrides.values },
  script: "return 1;",
  verdict: WRITE_VERDICT,
  profile: { name: "dev", protected: false },
  // B-017's input: its hash and the record it is over (approveGate reads the hash).
  input: { hash: INPUT, record: {} },
  ...overrides,
  ...(overrides.values ? { values: { write: true, ...overrides.values } } : {}),
});

/** The refusal approveGate throws, as main() prints it: a run document that run.v1 accepts. */
function refused(input) {
  let thrown;
  assert.throws(
    () => approveGate(input),
    (error) => ((thrown = error), true),
  );
  const { exit, envelope } = toEnvelope("run", thrown);
  if (exit === 3) assertSchema(envelope, exit);
  return { exit, json: envelope };
}

test("refuseApprove: check takes no --approve; a run takes one only without --dry-run, as 64 hex characters (exit 64, before anything is read)", () => {
  const hash = approveHash(approveBinding(INPUT));
  assert.equal(refuseApprove({}, "run"), undefined);
  assert.equal(refuseApprove({}, "check"), undefined);
  assert.equal(refuseApprove({ approve: hash }, "run"), undefined);
  assert.equal(refuseApprove({ approve: hash.toUpperCase() }, "run"), undefined);
  for (const [values, command, message] of [
    [{ approve: hash }, "check", /^check takes no --approve/],
    [{ approve: "" }, "check", /^check takes no --approve/],
    [{ approve: hash, "dry-run": true }, "run", /^--approve and --dry-run exclude each other/],
    [{ approve: "" }, "run", /^--approve takes the 64 hex characters/],
    [{ approve: "x" }, "run", /^--approve takes the 64 hex characters/],
    [{ approve: `${hash} ` }, "run", /^--approve takes the 64 hex characters/],
    [{ approve: hash.slice(2) }, "run", /^--approve takes the 64 hex characters/],
  ]) {
    assert.throws(
      () => refuseApprove(values, command),
      (error) => error.exit === 64 && error.failure === "usage" && message.test(error.message),
      `${command} ${JSON.stringify(values)}`,
    );
  }
});

test("approveGate: a sendable write without --approve exits 3 with needsUserConfirmation and the hash; another hash exits 3 without one; the hash runs", () => {
  const hash = approveHash(approveBinding(INPUT));
  const missing = refused(run());
  assert.equal(missing.exit, 3);
  assert.deepEqual(
    [missing.json.failure, missing.json.precondition.kind, missing.json.precondition.detail, missing.json.ran, missing.json.needsUserConfirmation],
    ["precondition", "approval", { reason: "missing" }, "no", true],
  );
  assert.equal(missing.json.approveHash, hash);
  assert.equal(missing.json.stopRetrying, true);
  assert.match(missing.json.next, /only if they approve it, run the same command again with --approve <approveHash>\. /);
  assert.match(missing.json.next, /the same command with --dry-run --show-wrapped prints what is sent/, "the dry run shows the posted text only on request");
  // B-275: above the stdout budget (a write's wrapper with the never list's copy is) the posted text is in the spill file;
  // and the dry run writes its --out file, which --out never overwrites, so the approved run takes another name.
  for (const refusal of [missing, refused(run({ values: { approve: approveHash(approveBinding(ZERO)) } }))]) {
    assert.match(refusal.json.next, /; above the stdout budget it is in the file that out names, which you can read, or a larger --max-stdout prints it\)/);
    assert.match(refusal.json.next, /A dry run writes its --out file too: dry-run without --out, or give the approved run a new --out name\.$/);
  }
  // B-021: a refusal that hands out the hash carries the --file warnings, as the dry run does.
  const warned = refused(run({ warnings: ["--file note: 1 hidden character (U+200F)"] }));
  assert.deepEqual([warned.json.precondition.detail.reason, warned.json.warnings], ["missing", ["--file note: 1 hidden character (U+200F)"]]);
  assert.equal("warnings" in missing.json, false);
  const other = refused(run({ values: { approve: approveHash(approveBinding(ZERO)) } }));
  assert.deepEqual([other.exit, other.json.precondition.detail.reason, other.json.needsUserConfirmation], [3, "mismatch", true]);
  assert.equal("approveHash" in other.json, false, "a mismatch never hands out the new hash: the user sees the new input first");
  assert.equal(approveGate(run({ values: { approve: hash } })), undefined);
  assert.equal(approveGate(run({ values: { approve: hash.toUpperCase() } })), undefined);
  // A write the analyzer found without --write (an X operation with its --allow) needs the hash too.
  assert.equal(refused(run({ values: { write: false }, verdict: { decision: "warn", mode: "write" } })).json.precondition.detail.reason, "missing");
});

test("approveGate: a part the write has is bound, so the hash computed without it is refused (stub adapter)", () => {
  const parts = { selection: selection() };
  const withoutPart = approveHash(approveBinding(INPUT));
  const { exit, json } = refused(run({ values: { approve: withoutPart }, parts }));
  assert.deepEqual([exit, json.precondition.detail.reason], [3, "mismatch"]);
  assert.equal(refused(run({ parts })).json.approveHash, approveHash(approveBinding(INPUT, parts)));
  assert.equal(approveGate(run({ values: { approve: approveHash(approveBinding(INPUT, parts)) }, parts })), undefined);
});

test("approveGate: a --kb build that is not the current one refuses the write, with or without --approve; a current one does not", () => {
  const hash = approveHash(approveBinding(INPUT));
  for (const approve of [undefined, hash]) {
    const { exit, json } = refused(run({ values: approve ? { approve } : {}, kb: { checked: "20260101T000000Z-abcdef", current: false } }));
    assert.deepEqual([exit, json.precondition.detail.reason, json.needsUserConfirmation, json.stopRetrying], [3, "kb-not-current", false, true]);
    assert.match(json.message, /knowledge build 20260101T000000Z-abcdef is not the current build of "dev"/);
    assert.match(json.next, /--kb/);
  }
  assert.equal(approveGate(run({ values: { approve: hash }, kb: { checked: "20260101T000000Z-abcdef", current: true } })), undefined);
});

test("approveGate passes what it does not gate: a dry run, check, a script the analyzer or a protected instance refuses, a read; --approve on a read exits 64", () => {
  for (const input of [
    run({ values: { "dry-run": true } }),
    { ...run(), command: "check" },
    run({ verdict: { decision: "block", mode: "write" } }),
    run({ verdict: { decision: "protected", mode: "write", writeRefused: true } }),
    run({ verdict: { decision: "protected", mode: "read" }, values: { write: false } }),
    run({ verdict: { decision: "pass", mode: "read" }, values: { write: false } }),
  ]) {
    assert.equal(approveGate(input), undefined, JSON.stringify([input.command, input.values, input.verdict]));
  }
  const read = refused(run({ verdict: { decision: "pass", mode: "read" }, values: { write: false, approve: approveHash(approveBinding(INPUT)) } }));
  assert.deepEqual([read.exit, read.json.failure], [64, "usage"]);
  assert.match(read.json.message, /^--approve binds a write: this run writes nothing/);
  assert.throws(
    () => approveGate(run({ input: undefined })),
    (error) => error.exit === 70,
    "without B-017's input nothing is bound: a bug, never a send",
  );
});

test("approveFields: the dry run's approveHash, kb and wrapper on request; check --write's input part, its approveHash or the parts only the dry run binds", () => {
  const hash = approveHash(approveBinding(INPUT));
  const dry = (overrides = {}) => run({ ...overrides, values: { "dry-run": true, ...overrides.values } });
  // Spread after B-017's dry-run document, `wrapped: undefined` drops its wrapper; asked for, the wrapper stays.
  assert.deepEqual(approveFields(dry()), { approveHash: hash, wrapped: undefined });
  assert.deepEqual(approveFields(dry({ values: { "show-wrapped": true } })), { approveHash: hash });
  assert.deepEqual(approveFields(dry({ values: { verbose: true } })), { approveHash: hash });
  const kb = { checked: "20260101T000000Z-abcdef", current: false };
  assert.deepEqual(approveFields(dry({ kb })), { kb, wrapped: undefined }, "no hash that the run would refuse");
  assert.deepEqual(approveFields(dry({ kb: { ...kb, current: true } })), { kb: { ...kb, current: true }, approveHash: hash, wrapped: undefined });
  assert.deepEqual(approveFields(dry({ values: { write: false }, verdict: { decision: "pass", mode: "read" } })), { wrapped: undefined }, "a read needs none");
  assert.deepEqual(approveFields(dry({ verdict: { decision: "block", mode: "write" } })), { wrapped: undefined }, "nor a blocked write");
  assert.equal(approveFields(dry({ parts: { selection: selection() } })).approveHash, approveHash(approveBinding(INPUT, { selection: selection() })));
  const check = (overrides = {}) => ({ ...run(overrides), command: "check" });
  assert.deepEqual(approveFields(check()), { inputHash: INPUT, approveHash: hash }, "the dry run's hash for the same input");
  assert.deepEqual(approveFields(check({ parts: { selection: true } })), { inputHash: INPUT, dryRunBinds: ["selection"] });
  assert.deepEqual(approveFields(check({ parts: { selection: true, code: true } })), { inputHash: INPUT, dryRunBinds: ["selection", "code"] });
  // check --write carries the --file warnings (B-021) with its hash, and without one; the dry run prints its own.
  const warnings = ["--file note: 1 hidden character (U+200F)"];
  assert.deepEqual(approveFields(check({ warnings })), { inputHash: INPUT, approveHash: hash, warnings });
  assert.deepEqual(approveFields(check({ warnings, verdict: { decision: "block", mode: "write" } })), { warnings });
  assert.equal("warnings" in approveFields(dry({ warnings })), false);
  assert.deepEqual(approveFields(check({ values: { write: false }, verdict: { decision: "warn", mode: "write" } })), {}, "check binds with --write only");
  assert.deepEqual(approveFields(check({ input: undefined })), {}, "nor without an instance to bind");
  assert.deepEqual(approveFields(check({ verdict: { decision: "block", mode: "write" } })), {});
});

// B-019's never block: no approval unlocks it (OD-52 I4-F2: never cut, on every profile; OD-42 D6: no flag unlocks this).
const NEVER = { decision: "block", mode: "write", neverBlocked: true };

test("B-019: no approval for a never block: no approveHash or inputHash in the dry run, none in check --write, and the gate reads no --approve", () => {
  const issued = approveHash(approveBinding(INPUT));
  const dry = (overrides = {}) => run({ ...overrides, values: { "dry-run": true, ...overrides.values } });
  const check = (overrides = {}) => ({ ...run(overrides), command: "check" });
  const warnings = ["--file note: 1 hidden character (U+200F)"];
  // B-019 gives every never block decision block; a verdict that still read pass or warn (a bug) gets nothing either.
  for (const verdict of [NEVER, { ...NEVER, decision: "warn" }, { ...NEVER, decision: "pass" }]) {
    const at = verdict.decision;
    assert.deepEqual(approveFields(dry({ verdict })), { inputHash: undefined, wrapped: undefined }, `${at}: B-017's inputHash dropped too`);
    assert.deepEqual(approveFields(dry({ verdict, values: { "show-wrapped": true } })), { inputHash: undefined }, `${at}: the wrapper on request`);
    assert.equal(approveFields(dry({ verdict, kb: { checked: "20260101T000000Z-abcdef", current: true } })).approveHash, undefined, at);
    assert.deepEqual(approveFields(check({ verdict })), {}, at);
    assert.deepEqual(approveFields(check({ verdict, warnings })), { warnings }, `${at}: the --file warnings stay`);
  }
  // The run: its never block follows the gate (decision block), whatever --approve says, the hash issued for this very
  // input before the list blocked the script included (input.v0 binds what is sent, not the verdict). A decision
  // that still read pass or warn would go on to the POST, so the gate refuses it as a bug (70), nothing sent.
  for (const values of [{}, { approve: issued }, { approve: approveHash(approveBinding(ZERO)) }]) {
    const at = JSON.stringify(values);
    assert.equal(approveGate(run({ values, verdict: NEVER })), undefined, `${at}: the never block follows`);
    const kb = { checked: "20260101T000000Z-abcdef", current: false };
    assert.equal(approveGate(run({ values, verdict: NEVER, kb })), undefined, `${at}: no approval refusal of any kind`);
    for (const decision of ["pass", "warn"]) {
      assert.throws(
        () => approveGate(run({ values, verdict: { ...NEVER, decision } })),
        (error) => error.exit === 70 && error.failure === "internal" && /^approve: the never list blocks this script/.test(error.message),
        `${at} ${decision}`,
      );
    }
  }
});

test("FIX-179: a story frame's block is held as the never list's: no hash in the dry run or check --write, and the gate reads no --approve", () => {
  const FRAMED = { decision: "block", mode: "write", frameBlocked: true };
  const dry = (overrides = {}) => run({ ...overrides, values: { "dry-run": true, ...overrides.values } });
  for (const decision of ["block", "warn", "pass"]) {
    const verdict = { ...FRAMED, decision };
    assert.deepEqual(approveFields(dry({ verdict })), { inputHash: undefined, wrapped: undefined }, decision);
    assert.deepEqual(approveFields({ ...run({ verdict }), command: "check" }), {}, decision);
  }
  for (const values of [{}, { approve: approveHash(approveBinding(INPUT)) }]) {
    assert.equal(approveGate(run({ values, verdict: FRAMED })), undefined, "the frame's block follows");
    for (const decision of ["pass", "warn"]) {
      assert.throws(
        () => approveGate(run({ values, verdict: { ...FRAMED, decision } })),
        (error) => error.exit === 70 && error.failure === "internal" && /^approve: the story frame blocks this script/.test(error.message),
        decision,
      );
    }
  }
});

// FIX-179: every option of run and check, by the path of input.v0 that binds it, or with the reason none does. An
// option in neither list fails: a new flag that changes what is sent must join the input before an approval covers it.
const BOUND = {
  instance: "instance.host",
  scope: "flags.scope",
  rollback: "flags.rollback",
  "no-rollback": "flags.rollback",
  raw: "flags.raw",
  file: "files",
  timeout: "flags.timeoutMs",
  write: "flags.write",
  reason: "flags.reason",
  ticket: "flags.ticket",
  allow: "flags.allow",
  "allow-heavy": "flags.allowHeavy",
  force: "flags.force",
  "allow-protected": "flags.allowProtected",
  "max-result": "flags.maxResult",
};
const UNBOUND = {
  "dry-run": "sends nothing",
  approve: "carries the hash itself",
  kb: "the gate refuses a build that is not the current one, and the checks it adds are in the posted text",
  es: "the analyzer's level: the run judges the script again",
  "retry-auth": "the sign-in, not the script",
  "no-history": "the local journal; refused with --write",
  "no-discover": "the local knowledge, not the script",
  out: "output",
  "max-stdout": "output",
  "show-wrapped": "output",
  all: "output (check)",
  pretty: "output",
  verbose: "output",
  ascii: "output",
  quiet: "output",
  help: "output",
};
/** Every option the parser takes for a command's row: its own flags (`ownOptions`) too. */
const optionsIn = (command) => [...command.options, ...Object.keys(command.ownOptions ?? {}), ...COMMON_OPTIONS];
const rowOf = (name) => COMMANDS.find((command) => command.name === name);
const optionsOf = (name) => optionsIn(rowOf(name));
const unlisted = (options) => options.filter((option) => !Object.hasOwn(BOUND, option) && !Object.hasOwn(UNBOUND, option));

test("FIX-179: every option of run and check is bound by the input's record or on the list of unbound flags; a planted one fails", () => {
  for (const name of ["run", "check"])
    assert.deepEqual(unlisted(optionsOf(name)), [], `${name}: bind the option in src/input-hash.ts, or say in UNBOUND why no approval needs it`);
  const row = rowOf("run");
  for (const planted of [
    { ...row, options: [...row.options, "expect-update-set"] },
    { ...row, ownOptions: { ...row.ownOptions, "expect-update-set": { type: "string", help: ["", ""] } } },
  ]) {
    assert.deepEqual(unlisted(optionsIn(planted)), ["expect-update-set"], "a planted option");
  }
  // Neither list outlives its options, none is on both, and every bound path is in the record.
  const known = new Set([...optionsOf("run"), ...optionsOf("check")]);
  assert.deepEqual(
    [...Object.keys(BOUND), ...Object.keys(UNBOUND)].filter((option) => !known.has(option)),
    [],
  );
  assert.deepEqual(
    Object.keys(BOUND).filter((option) => Object.hasOwn(UNBOUND, option)),
    [],
  );
  const record = inputRecord({
    script: "return 1;",
    posted: "return 1;",
    files: [],
    flags: { write: true, allow: [], force: false, allowProtected: false, rollback: true, raw: false, timeoutMs: 1000, maxResult: 100, scope: "global" },
    instance: { host: "dev1.service-now.com", user: "admin", protected: false },
    sysScope: "global",
    versions: { cli: "0.0.0", analyzer: "0" },
  });
  const paths = new Set(Object.values(BOUND));
  for (const at of paths)
    assert.notEqual(
      at.split(".").reduce((value, key) => value?.[key], record),
      undefined,
      at,
    );
  // And every flag the record holds comes from an option listed here.
  assert.deepEqual(
    Object.keys(record.flags).filter((flag) => !paths.has(`flags.${flag}`)),
    [],
  );
});

// Through the CLI. A write and the note it passes as a --file; dev and another profile with another host.

const WRITE =
  "var gr = new GlideRecord('incident');\nif (gr.get('number', 'INC0000001')) {\n  gr.setValue('short_description', A4S.params.note);\n  gr.update();\n}\nreturn 1;\n";
const NOTE = "Printer jam in room 4\n";

function writeSetup() {
  const env = testEnv();
  writeInstance(env, "dev");
  writeInstance(env, "other", { host: "example-other.service-now.com" });
  writeInstance(env, "prod", { protected: true });
  const dir = tempDir("ai4snow-approve-");
  const put = (name, text) => (writeFileSync(path.join(dir, name), text), path.join(dir, name));
  return { env, put, script: put("w.js", WRITE), note: put("note.txt", NOTE) };
}

/** `run` of the write: its script, -i dev, --write with its reason, the note as a --file, and `more`. */
const writeArgv = ({ script, note }, more = []) => ["run", script, "-i", "dev", "--write", "--reason", "fix INC0000001", "--file", `note=${note}`, ...more];
/**
 * B-275: a write's dry run that shows its wrapper, which carries the never list's copy (B-034), is above the 16 KB stdout
 * budget and spills; with this budget its wrapper stays on stdout. An output flag: no hash binds it.
 */
const WHOLE = ["--max-stdout", "1048576"];

/** The dry run of `argv`: it contacts nothing and prints an approveHash. */
async function dryRun(env, argv) {
  const dry = await runCli([...argv, "--dry-run"], { env, fetchImpl: fakeFetch({}).fetchImpl });
  assert.equal(dry.exit, 0, dry.stdout);
  assert.match(dry.json.approveHash ?? "", /^[0-9a-f]{64}$/, dry.stdout);
  return dry.json;
}

/** `argv` refused for a hash that is not its approveHash: exit 3, no new hash, zero requests. */
async function refusedMismatch(env, argv, what) {
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const out = await runCli(argv, { env, fetchImpl: instance.fetchImpl });
  assert.equal(out.exit, 3, `${what}: ${out.stdout}`);
  assert.deepEqual(
    [out.json.failure, out.json.precondition?.kind, out.json.precondition?.detail?.reason, out.json.ran, out.json.needsUserConfirmation],
    ["precondition", "approval", "mismatch", "no", true],
    what,
  );
  assert.equal(out.json.approveHash, undefined, `${what}: no new hash`);
  assert.deepEqual(instance.calls, [], `${what}: zero requests`);
  return out;
}

const posted = (instance) => instance.calls.find((call) => call.key === "POST sys.scripts.do")?.body.get("script");

/**
 * The fs calls on the profiles folder and the files in it made while `act` runs (FIX-178): every function of node:fs
 * is wrapped, and the ESM bindings the build imports are synced to the wrappers, then restored.
 */
async function profileReads(env, act) {
  const instances = path.join(env.AI4SNOW_HOME, "instances");
  const touched = [];
  const originals = Object.entries(fs).filter(([name, fn]) => typeof fn === "function" && !/^[A-Z]/.test(name));
  for (const [name, fn] of originals) {
    // Object.assign keeps what hangs off a function, such as realpathSync.native.
    fs[name] = Object.assign(function (...args) {
      const target = args[0] instanceof URL ? fileURLToPath(args[0]) : Buffer.isBuffer(args[0]) ? args[0].toString() : args[0];
      if (typeof target === "string" && (target === instances || target.startsWith(`${instances}${path.sep}`))) touched.push(`${name} ${target}`);
      return fn.apply(this, args);
    }, fn);
  }
  syncBuiltinESMExports();
  try {
    return { result: await act(), touched };
  } finally {
    for (const [name, fn] of originals) fs[name] = fn;
    syncBuiltinESMExports();
  }
}

test("FIX-178: a run whose --approve is refused (with --dry-run, or not 64 hex characters) reads no profile file; the dry run itself does", async () => {
  const setup = writeSetup();
  const { env } = setup;
  const hash = "a".repeat(64);
  for (const [what, approve, message] of [
    ["with --dry-run", [hash, "--dry-run"], /^--approve and --dry-run exclude each other/],
    ["one character", ["x"], /^--approve takes the 64 hex characters/],
    ["63 hex characters", [hash.slice(1)], /^--approve takes the 64 hex characters/],
  ]) {
    const { result, touched } = await profileReads(env, () =>
      runCli([...writeArgv(setup), "--approve", ...approve], { env, fetchImpl: fakeFetch({}).fetchImpl }),
    );
    assert.equal(result.exit, 64, `${what}: ${result.stdout}`);
    assert.equal(result.json.failure, "usage", what);
    assert.match(result.json.message, message, what);
    assert.deepEqual(touched, [], `${what}: no profile read`);
  }
  // The observer sees a profile read: the dry run reads dev's profile.
  const { result, touched } = await profileReads(env, () => runCli([...writeArgv(setup), "--dry-run"], { env, fetchImpl: fakeFetch({}).fetchImpl }));
  assert.equal(result.exit, 0, result.stdout);
  assert.ok(
    touched.some((call) => call.endsWith(`${path.sep}dev.env`)),
    touched.join("\n"),
  );
});

test("AC 1: one changed byte of the script or of a --file, a flag, the instance or the target after the dry run is refused with zero requests; the unchanged input runs", async () => {
  const setup = writeSetup();
  const { env, put, script, note } = setup;
  const { approveHash: hash, inputHash } = await dryRun(env, writeArgv(setup));
  const approve = ["--approve", hash];
  const changed = {
    "one byte of the script": writeArgv({ script: put("w2.js", WRITE.replace("INC0000001", "INC0000002")), note }),
    "one byte of the --file": writeArgv({ script, note: put("note2.txt", NOTE.replace("4", "5")) }),
    "the --file's name": ["run", script, "-i", "dev", "--write", "--reason", "fix INC0000001", "--file", `notes=${note}`],
    "--reason": writeArgv(setup).map((arg) => (arg === "fix INC0000001" ? "fix INC0000002" : arg)),
    "--ticket": writeArgv(setup, ["--ticket", "CHG0000001"]),
    "--timeout": writeArgv(setup, ["--timeout", "60"]),
    "--max-result": writeArgv(setup, ["--max-result", "100"]),
    "--force": writeArgv(setup, ["--force"]),
    "--allow-heavy": writeArgv(setup, ["--allow-heavy"]),
    "the target instance (-i)": writeArgv(setup).map((arg) => (arg === "dev" ? "other" : arg)),
  };
  for (const [what, argv] of Object.entries(changed)) await refusedMismatch(env, [...argv, ...approve], what);
  // B-024: --no-rollback, --no-history and --raw never reach the hash with --write: refused first, exit 64, zero requests.
  for (const flag of ["--no-rollback", "--no-history", "--raw"]) {
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const out = await runCli([...writeArgv(setup, [flag]), ...approve], { env, fetchImpl: instance.fetchImpl });
    assert.deepEqual([out.exit, out.json.failure, out.json.approveHash, instance.calls], [64, "usage", undefined, []], `${flag}: ${out.stdout}`);
    assert.match(out.json.message, new RegExp(`^${flag} is refused with --write`), flag);
  }
  // The instance as the profile names it: its host, its account, and the instance id its last run reported (live.json).
  writeInstance(env, "dev", { host: "dev2.service-now.com" });
  await refusedMismatch(env, [...writeArgv(setup), ...approve], "the profile's host");
  writeInstance(env, "dev", { user: "someone.else" });
  await refusedMismatch(env, [...writeArgv(setup), ...approve], "the profile's account");
  writeInstance(env, "dev");
  const root = knowledgeDir("dev", dataDir(env));
  mkdirSync(root, { recursive: true });
  writeFileSync(
    path.join(root, LIVE_FILE),
    JSON.stringify({ format: 1, at: "2026-01-01T00:00:00.000Z", host: "dev1.service-now.com", instanceId: "0123456789abcdef0123456789abcdef" }),
  );
  await refusedMismatch(env, [...writeArgv(setup), ...approve], "the instance id");
  rmSync(path.join(root, LIVE_FILE));
  // A protected profile refuses the write itself, whatever --approve says: no flag unlocks it.
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const guarded = await runCli([...writeArgv(setup).map((arg) => (arg === "dev" ? "prod" : arg)), "--allow-protected", "--ticket", "CHG0000001", ...approve], {
    env,
    fetchImpl: instance.fetchImpl,
  });
  assert.deepEqual([guarded.exit, guarded.json.failure, guarded.json.needsUserConfirmation], [3, "protected", false]);
  assert.deepEqual(instance.calls, []);
  assert.deepEqual([readHistory("dev", dataDir(env)), readHistory("other", dataDir(env))], [[], []], "a refused approval writes no history");
  // The unchanged input runs, once, and its started line keeps the dry run's input hash.
  const runs = fakeFetch(scriptsBackground(scriptResult(1)));
  const seen = [];
  const ok = await runCli([...writeArgv(setup), ...approve], { env, fetchImpl: runs.fetchImpl, seams: { observeApproval: (approval) => seen.push(approval) } });
  assert.equal(ok.exit, 0, ok.stdout);
  assert.match(posted(runs), /Printer jam in room 4/);
  assert.equal(runs.calls.filter((call) => call.key === "POST sys.scripts.do").length, 1);
  // B-239: the started line keeps an HMAC of the input the dry run hashed, never the plain hash.
  const { started } = readHistory("dev", dataDir(env)).at(-1);
  assert.equal(seen.at(-1).input.hash, inputHash);
  assert.equal(started.inputHmac, inputHmacOf(env, started.host, seen.at(-1).input.record));
  assert.equal("inputHash" in started, false);
  // Unbound flags keep the hash (B-017's list: --no-history, --es, --retry-auth, --no-discover, the output flags); a write
  // refuses --no-history (B-024, above).
  for (const unbound of [["--retry-auth"], ["--pretty", "--quiet", "--max-stdout", "100000"]]) {
    const again = await runCli([...writeArgv(setup, unbound), ...approve], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
    assert.equal(again.exit, 0, `${unbound.join(" ")}: ${again.stdout}`);
  }
});

test("B-021 in every output that hands out the hash: the refusal, check --write and the dry run warn of a --file with hidden characters", async () => {
  const setup = writeSetup();
  const { env, put, script } = setup;
  const note = put("rtl.txt", "\u05e9\u05dc\u05d5\u05dd\u200F note\n");
  const argv = writeArgv({ script, note });
  const warned = (doc, what) => assert.deepEqual((doc.warnings ?? []).filter((w) => w.startsWith("--file note: 1 hidden character")).length, 1, what);
  const dry = await dryRun(env, argv);
  warned(dry, "the dry run");
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const missing = await runCli(argv, { env, fetchImpl: instance.fetchImpl });
  assert.deepEqual([missing.exit, missing.json.precondition?.detail?.reason, missing.json.approveHash], [3, "missing", dry.approveHash]);
  warned(missing.json, "the refusal that hands out the hash");
  const other = await runCli([...argv, "--approve", "0".repeat(64)], { env, fetchImpl: instance.fetchImpl });
  assert.equal(other.json.precondition?.detail?.reason, "mismatch");
  warned(other.json, "the mismatch");
  assert.deepEqual(instance.calls, []);
  const check = await runCli(["check", ...argv.slice(1)], { env });
  assert.deepEqual([check.exit, check.json.approveHash], [0, dry.approveHash], check.stdout);
  warned(check.json, "check --write");
  for (const doc of [missing.stdout, check.stdout]) assert.doesNotMatch(doc, /\u200F/, "the warning names the character, never prints it");
});

test("the gate checks the input from its one read: files rewritten right before the gate still pass it, and the POST carries what was read (OD-41 D1)", async () => {
  const setup = writeSetup();
  const { env, script, note } = setup;
  const { approveHash: hash } = await dryRun(env, writeArgv(setup));
  let rewritten = 0;
  const seams = {
    observeApproval: () => {
      writeFileSync(script, WRITE.replace("INC0000001", "INC0000009"));
      writeFileSync(note, "rewritten note\n");
      rewritten += 1;
    },
  };
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const out = await runCli([...writeArgv(setup), "--approve", hash], { env, fetchImpl: instance.fetchImpl, seams });
  assert.deepEqual([out.exit, rewritten], [0, 1], out.stdout);
  assert.match(posted(instance), /INC0000001/);
  assert.match(posted(instance), /Printer jam in room 4/);
  assert.doesNotMatch(posted(instance), /INC0000009|rewritten note/);
  // A new run reads the rewritten files: the hash no longer matches.
  await refusedMismatch(env, [...writeArgv(setup), "--approve", hash], "the files as rewritten, read by a new run");
});

test("run --write without --approve posts nothing: exit 3 with needsUserConfirmation and the dry run's approveHash, on every path of a write", async () => {
  const setup = writeSetup();
  const { env, put } = setup;
  const property = put("p.js", "gs.setProperty('x_acme.flag', 'on');\nreturn 1;\n");
  const raw = put(
    "raw.js",
    "var gr = new GlideRecord('incident');\nif (gr.get('number', 'INC0000001')) { gr.setValue('short_description', 'X'); gr.update(); }\n",
  );
  for (const [what, argv] of [
    ["--write", writeArgv(setup)],
    ["--force", writeArgv(setup, ["--force"])],
    ["an X operation's --allow, without --write", ["run", property, "-i", "dev", "--allow", "WRITE-PROPERTY", "--reason", "the user asked"]],
  ]) {
    const { approveHash: hash } = await dryRun(env, argv);
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const out = await runCli(argv, { env, fetchImpl: instance.fetchImpl });
    assert.equal(out.exit, 3, `${what}: ${out.stdout}`);
    assert.deepEqual(
      [
        out.json.ok,
        out.json.failure,
        out.json.precondition.kind,
        out.json.precondition.detail,
        out.json.ran,
        out.json.needsUserConfirmation,
        out.json.stopRetrying,
      ],
      [false, "precondition", "approval", { reason: "missing" }, "no", true, true],
      what,
    );
    assert.equal(out.json.approveHash, hash, `${what}: the dry run's hash`);
    assert.match(out.json.next, /only if they approve it, run the same command again with --approve <approveHash>\. A dry run writes its --out file too/, what);
    assert.match(out.stderr, /^ai-4-snow: Not sent: a write outside a story runs only with --approve/m, what);
    assert.deepEqual(instance.calls, [], `${what}: zero requests`);
  }
  assert.deepEqual(readHistory("dev", dataDir(env)), [], "nothing journaled: nothing was sent");
  // B-024: a write with --no-history or --raw is refused before it reaches the gate (exit 64): no hash, its dry run's neither.
  for (const argv of [writeArgv(setup, ["--no-history"]), ["run", raw, "-i", "dev", "--write", "--reason", "fix INC0000001", "--raw"]]) {
    for (const mode of [[], ["--dry-run"]]) {
      const out = await runCli([...argv, ...mode], { env, fetchImpl: fakeFetch({}).fetchImpl });
      assert.deepEqual([out.exit, out.json.failure, out.json.approveHash], [64, "usage", undefined], `${argv.join(" ")} ${mode.join(" ")}`);
    }
  }
  // A read needs no hash, refuses one (64), and a write the analyzer blocks stays blocked, --approve or not.
  const read = put(
    "r.js",
    "var ga = new GlideAggregate('incident');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;\n",
  );
  const reads = fakeFetch(scriptsBackground(scriptResult(1)));
  assert.equal((await runCli(["run", read, "-i", "dev"], { env, fetchImpl: reads.fetchImpl })).exit, 0);
  const extra = await runCli(["run", read, "-i", "dev", "--approve", "0".repeat(64)], { env, fetchImpl: fakeFetch({}).fetchImpl });
  assert.deepEqual([extra.exit, extra.json.failure], [64, "usage"]);
  assert.match(extra.json.message, /^--approve binds a write: this run writes nothing/);
  const blocked = await runCli(["run", setup.script, "-i", "dev", "--file", `note=${setup.note}`, "--approve", "0".repeat(64)], {
    env,
    fetchImpl: fakeFetch({}).fetchImpl,
  });
  assert.deepEqual([blocked.exit, blocked.json.failure], [3, "blocked"]);
});

test("AC 2: check --write prints the dry run's inputHash and approveHash for the same input, offline, and a run approved with it goes", async () => {
  const setup = writeSetup();
  const { env, put } = setup;
  // The knowledge lacks incident.u_missing: a forced write carries the wrapper's check of that name, which both bind.
  const mini = plausible(JSON.parse(readFileSync(new URL("../analyzer/kb-mini/extracted.json", import.meta.url), "utf8")));
  writeKnowledge("dev", "dev1.service-now.com", mini, 1, dataDir(env), { now: () => new Date(Date.parse("2026-01-01T00:00:00.000Z")) });
  const unknown = put(
    "u.js",
    "var gr = new GlideRecord('incident');\nif (gr.get('number', 'INC0000001')) {\n  gr.setValue('u_missing', 'x');\n  gr.update();\n}\n",
  );
  const variants = {
    "the write with its --file": writeArgv(setup),
    // --no-rollback would be refused with --write (B-024).
    "the run's flags": writeArgv(setup, ["--ticket", "CHG0000001", "--timeout", "60.5", "--max-result", "100", "--allow-heavy"]),
    "a forced write with the wrapper's schema check": ["run", unknown, "-i", "dev", "--write", "--reason", "fix INC0000001", "--force"],
  };
  for (const [what, argv] of Object.entries(variants)) {
    const dry = await dryRun(env, argv);
    const check = await runCli(["check", ...argv.slice(1)], { env, fetchImpl: () => assert.fail("check contacts nothing") });
    assert.equal(check.exit, 0, `${what}: ${check.stdout}`);
    assert.deepEqual([check.json.inputHash, check.json.approveHash], [dry.inputHash, dry.approveHash], what);
    assert.equal(check.json.dryRunBinds, undefined, what);
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const out = await runCli([...argv, "--approve", check.json.approveHash], { env, fetchImpl: instance.fetchImpl });
    assert.notEqual(out.exit, 3, `${what}: ${out.stdout}`);
    assert.ok(posted(instance), `${what}: sent`);
  }
  const forced = await runCli(["run", unknown, "-i", "dev", "--write", "--reason", "fix INC0000001", "--force", "--dry-run", "--show-wrapped", ...WHOLE], {
    env,
    fetchImpl: fakeFetch({}).fetchImpl,
  });
  assert.match(forced.json.wrapped, /"schema":\{"incident":\["u_missing"\]\}/, "the hash binds the schema check");
  // No hash without --write, without an instance or with a profile a run could not load either (no password), or for a
  // write the analyzer blocks; and check takes --file only with --write.
  const args = writeArgv(setup).slice(1);
  const without = (drop) => args.filter((arg, i) => !drop.includes(arg) && !drop.includes(args[i - 1]));
  writeFileSync(path.join(env.AI4SNOW_HOME, "instances", "half.env"), "SN_INSTANCE=example-half.service-now.com\nSN_USER=admin\nSN_PROTECTED=false\n", {
    mode: 0o600,
  });
  for (const [what, argv] of [
    ["no --write", ["check", setup.script, "-i", "dev", "--reason", "fix INC0000001"]],
    ["no instance", ["check", ...without(["-i"]), "--write"]],
    ["a profile without its password", ["check", ...args.map((arg) => (arg === "dev" ? "half" : arg))]],
    ["a blocked write", ["check", put("b.js", "gs.setProperty('x_acme.flag', 'on');\n"), "-i", "dev", "--write", "--reason", "fix"]],
  ]) {
    const check = await runCli(argv, { env });
    assert.ok([0, 3].includes(check.exit), `${what}: ${check.stdout}`);
    assert.deepEqual([check.json.inputHash, check.json.approveHash], [undefined, undefined], what);
  }
  const fileless = await runCli(["check", setup.script, "-i", "dev", "--file", `note=${setup.note}`], { env });
  assert.deepEqual([fileless.exit, fileless.json.failure], [64, "usage"]);
  assert.match(fileless.json.message, /^check takes --file only with --write/);
});

test("AC 2: the dry run's stdout holds the wrapper only with --show-wrapped or --verbose, and that wrapper is the POST but for its nonce, run id and tag", async () => {
  const setup = writeSetup();
  const { env } = setup;
  const plain = await runCli([...writeArgv(setup), "--dry-run"], { env, fetchImpl: fakeFetch({}).fetchImpl });
  assert.equal(plain.exit, 0, plain.stdout);
  assert.equal("wrapped" in plain.json, false);
  assert.doesNotMatch(plain.stdout, /__a4s|Printer jam/, "neither the wrapper nor the --file's text");
  let shown;
  for (const flag of ["--show-wrapped", "--verbose"]) {
    shown = await runCli([...writeArgv(setup), "--dry-run", flag, ...WHOLE], { env, fetchImpl: fakeFetch({}).fetchImpl });
    assert.equal(shown.json.approveHash, plain.json.approveHash, `${flag} binds nothing more`);
    assert.match(shown.json.wrapped, /Printer jam in room 4/, flag);
  }
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const out = await runCli([...writeArgv(setup), "--approve", plain.json.approveHash, "--show-wrapped"], { env, fetchImpl: instance.fetchImpl });
  assert.equal(out.exit, 0, out.stdout);
  const post = posted(instance);
  const { started } = readHistory("dev", dataDir(env)).at(-1);
  // B-020: the trailer's tag of the nonce differs with it.
  assert.equal(asDryRun(post, started.id), shown.json.wrapped);
});

test("FIX-NEW-dry-run-kb-not-current: the dry run says whether --kb is the current build; a write on a build that is not is refused, --approve or not", async () => {
  const setup = writeSetup();
  const { env } = setup;
  const mini = plausible(JSON.parse(readFileSync(new URL("../analyzer/kb-mini/extracted.json", import.meta.url), "utf8")));
  const taken = Date.parse("2026-01-01T00:00:00.000Z");
  const older = writeKnowledge("dev", "dev1.service-now.com", mini, 1, dataDir(env), { now: () => new Date(taken) }).buildId;
  const current = writeKnowledge("dev", "dev1.service-now.com", mini, 1, dataDir(env), { now: () => new Date(taken + 1000) }).buildId;
  const stale = await runCli([...writeArgv(setup, ["--kb", older]), "--dry-run"], { env, fetchImpl: fakeFetch({}).fetchImpl });
  assert.equal(stale.exit, 0, stale.stdout);
  assert.deepEqual([stale.json.kb, stale.json.approveHash], [{ checked: older, current: false, build_id: current, changed: false }, undefined]);
  const fresh = await dryRun(env, writeArgv(setup, ["--kb", current]));
  assert.deepEqual(fresh.kb, { checked: current, current: true });
  for (const approve of [[], ["--approve", fresh.approveHash]]) {
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const out = await runCli([...writeArgv(setup, ["--kb", older]), ...approve], { env, fetchImpl: instance.fetchImpl });
    assert.equal(out.exit, 3, out.stdout);
    assert.deepEqual(
      [out.json.precondition.kind, out.json.precondition.detail.reason, out.json.needsUserConfirmation, out.json.stopRetrying],
      ["approval", "kb-not-current", false, true],
    );
    assert.match(out.json.message, new RegExp(`knowledge build ${older} is not the current build of "dev"`));
    assert.deepEqual(instance.calls, []);
  }
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const ok = await runCli([...writeArgv(setup, ["--kb", current]), "--approve", fresh.approveHash], { env, fetchImpl: instance.fetchImpl });
  assert.equal(ok.exit, 0, ok.stdout);
});

// B-019 through the CLI: a write of a glide.rollback property, on the never list as NEVER-CONTROL (an instance control).
const CONTROL = "gs.setProperty('glide.rollback.x_acme', 'x');\nreturn 1;\n";
const controlArgv = (script) => ["run", script, "-i", "dev", "--allow", "WRITE-PROPERTY", "--reason", "fix INC0000001"];

test("B-019: a script the never list blocks gets no approval on any path, and the hash of exactly what it would send is refused as the never block", async () => {
  const { env, put } = writeSetup();
  const argv = controlArgv(put("control.js", CONTROL));
  const seen = [];
  const seams = { observeApproval: (approval) => seen.push(approval) };
  // The dry run exits as the run's never block (B-275: exit 3, ok false, failure blocked): the block and the list's next, no
  // approveHash and no inputHash.
  const dry = await runCli([...argv, "--dry-run", "--show-wrapped", ...WHOLE], { env, fetchImpl: fakeFetch({}).fetchImpl, seams });
  assert.deepEqual([dry.exit, dry.json.ok, dry.json.failure, dry.json.analysis.decision], [3, false, "blocked", "block"], dry.stdout);
  assert.match(dry.json.next, /No flag unlocks this\./);
  assert.deepEqual(
    ["approveHash", "inputHash", "needsUserConfirmation"].filter((key) => key in dry.json),
    [],
    dry.stdout,
  );
  assert.match(dry.json.wrapped, /glide\.rollback\.x_acme/, "the wrapper on request: what it holds, which binds nothing");
  const check = await runCli(["check", ...argv.slice(1)], { env });
  assert.deepEqual([check.exit, check.json.decision], [3, "block"], check.stdout);
  assert.deepEqual(
    ["approveHash", "inputHash", "dryRunBinds", "needsUserConfirmation"].filter((key) => key in check.json),
    [],
    check.stdout,
  );
  // The run without --approve, and with the hash of exactly what it would send (B-017's input from its one read, as
  // the gate sees it): the never block, not an approval request, with zero requests.
  const hash = approveHash(approveBinding(seen[0].input.hash));
  for (const approve of [[], ["--approve", hash]]) {
    const instance = fakeFetch(scriptsBackground(scriptResult(1)));
    const out = await runCli([...argv, ...approve], { env, fetchImpl: instance.fetchImpl, seams });
    assert.deepEqual([out.exit, out.json.failure, out.json.ran], [3, "blocked", "no"], out.stdout);
    assert.ok(
      out.json.analysis.findings.some((f) => f.rule === "NEVER-CONTROL" && f.never === true),
      out.stdout,
    );
    assert.match(out.json.next, /No flag unlocks this\./);
    assert.deepEqual(
      ["approveHash", "needsUserConfirmation", "precondition"].filter((key) => key in out.json),
      [],
      approve.join(" "),
    );
    assert.deepEqual(instance.calls, []);
  }
  assert.deepEqual(
    seen.map((approval) => approval.input.hash),
    [seen[0].input.hash, seen[0].input.hash, seen[0].input.hash],
    "one input, so the hash was the run's own",
  );
});

const BIN = fileURLToPath(new URL("../../build/bin.js", import.meta.url));
const GUARD = new URL("../support/fetch-guard.mjs", import.meta.url).href;

/**
 * The dry run of `argv` by this build in a child process whose never list, B-019's one data file (never-v1.json), lacks
 * the row of `rule`: the CLI of a list that did not block the script yet.
 */
function dryRunBefore(rule, argv, env) {
  const dir = tempDir("ai4snow-never-");
  const hooks = path.join(dir, "hooks.mjs");
  writeFileSync(
    hooks,
    `export async function load(url, context, next) {
  const loaded = await next(url, context);
  if (!url.endsWith("/build/never/never-v1.json")) return loaded;
  const list = JSON.parse(String(loaded.source));
  list.rows = list.rows.filter((row) => row.rule !== ${JSON.stringify(rule)});
  return { ...loaded, source: JSON.stringify(list) };
}
`,
  );
  const register = path.join(dir, "register.mjs");
  writeFileSync(register, `import { register } from "node:module";\nregister(${JSON.stringify(pathToFileURL(hooks).href)});\n`);
  // Through NODE_OPTIONS: the bin refuses node's own --import at start-up (FIX-017).
  const preload = `--import=${GUARD} --import=${pathToFileURL(register).href}`;
  const child = spawnSync(process.execPath, [BIN, ...argv, "--dry-run"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env, AI4SNOW_TRANSPORT: "fetch", NODE_OPTIONS: preload },
  });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  return JSON.parse(child.stdout);
}

test("B-019: a stale approval, the hash a CLI issued before the never list blocked the script, is refused as the never block with zero requests", async () => {
  const { env, put } = writeSetup();
  const argv = controlArgv(put("control.js", CONTROL));
  const issued = dryRunBefore("NEVER-CONTROL", argv, env);
  assert.equal(
    issued.analysis.findings.some((f) => f.never),
    false,
    JSON.stringify(issued.analysis),
  );
  assert.match(issued.approveHash ?? "", /^[0-9a-f]{64}$/, JSON.stringify(issued));
  const seen = [];
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const seams = { observeApproval: (approval) => seen.push(approval) };
  const out = await runCli([...argv, "--approve", issued.approveHash], { env, fetchImpl: instance.fetchImpl, seams });
  // B-034: a write run's posted text carries the never list's copy, so input.v0 binds the list too and the stale hash
  // is not of what this run would send; the test above refuses the hash of exactly that. Either way the run judges
  // again and the never block comes first.
  assert.notEqual(seen[0].input.hash, issued.inputHash);
  assert.notEqual(approveHash(approveBinding(seen[0].input.hash)), issued.approveHash);
  assert.deepEqual([out.exit, out.json.failure, out.json.ran], [3, "blocked", "no"], out.stdout);
  assert.ok(
    out.json.analysis.findings.some((f) => f.rule === "NEVER-CONTROL" && f.never === true),
    out.stdout,
  );
  assert.match(out.json.next, /No flag unlocks this\./);
  assert.equal("precondition" in out.json, false);
  assert.deepEqual(instance.calls, []);
});

test("FIX-179: in a story frame a refused script's dry run carries neither hash and validates; no --approve sends it", async () => {
  const setup = writeSetup();
  const { env, put } = setup;
  const seams = { frameContext: { id: "f".repeat(64), neverVersion: 1 } };
  const { approveHash: issued } = await dryRun(env, writeArgv(setup));
  // The write, and a write with each rule a frame refuses in its own words (B-947): FRAME-READ-STRICT reports them all.
  const inLoop = (line) => WRITE.replace("  gr.update();", `  ${line}\n  gr.update();`);
  const scripts = {
    "the write": setup.script,
    "WRITE-NO-WORKFLOW": put("nw.js", inLoop("gr.setWorkflow(false);")),
    "WRITE-LOG-INSERT": put("log.js", "var gr = new GlideRecord('syslog');\ngr.initialize();\ngr.insert();\nreturn 1;\n"),
    "CORR-UM-LIMIT": put(
      "um.js",
      "var gr = new GlideRecord('incident');\ngr.addQuery('active', true);\ngr.setLimit(5);\ngr.setValue('state', 7);\ngr.updateMultiple();\nreturn 1;\n",
    ),
  };
  for (const [what, script] of Object.entries(scripts)) {
    const argv = writeArgv({ ...setup, script });
    const out = await runCli([...argv, "--dry-run"], { env, seams, fetchImpl: fakeFetch({}).fetchImpl });
    assert.deepEqual([out.exit, out.json.failure, out.json.dryRun], [3, "blocked", true], `${what}: ${out.stdout}`);
    assert.deepEqual([out.json.inputHash, out.json.approveHash], [undefined, undefined], what);
    const rules = out.json.analysis.findings.map((finding) => finding.rule);
    assert.ok(rules.includes("FRAME-READ-STRICT"), `${what}: ${rules}`);
    if (/^[A-Z-]+$/.test(what)) assert.ok(rules.includes(what), `${what}: ${rules}`);
    assert.ok(!out.json.analysis.findings.some((finding) => finding.never), `${what}: the frame's block, not the never list's`);
    assertSchema(out.json, out.exit);
    // run.v1 refuses either hash in that document.
    for (const key of ["inputHash", "approveHash"]) assert.throws(() => assertSchema({ ...out.json, [key]: ZERO }, out.exit), undefined, `${what}: ${key}`);
  }
  // The hash issued outside the frame sends nothing in it: the frame's block, zero requests.
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const held = await runCli([...writeArgv(setup), "--approve", issued], { env, seams, fetchImpl: instance.fetchImpl });
  assert.deepEqual([held.exit, held.json.failure, held.json.approveHash, instance.calls], [3, "blocked", undefined, []], held.stdout);
  // A read the frame allows keeps its input hash.
  const read = await runCli(["run", put("r.js", "return 1;\n"), "-i", "dev", "--dry-run"], { env, seams, fetchImpl: fakeFetch({}).fetchImpl });
  assert.equal(read.exit, 0, read.stdout);
  assert.match(read.json.inputHash, /^[0-9a-f]{64}$/);
});
