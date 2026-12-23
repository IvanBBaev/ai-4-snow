// The policy slot (B-966, POLICY-KEYS): the ES5 parser and decision on the fake Glide runtime as posted, held to
// src/instance-policy.ts by one table and by random texts; what a run reports; and the order of `before()`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { createRuntime, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { fakeFetch, scriptsBackground } from "../support/fake-fetch.mjs";
import { asksFor, FP, OTHER_FP, POLICIES, UNREADABLE } from "../support/policy-table.mjs";
import { EXIT, preconditionExit } from "../../build/errors.js";
import { check, parsePolicy, POLICY_MESSAGES } from "../../build/instance-policy.js";
import { POLICY_PARAM, policyKeyOf, policySeenOf, slot } from "../../build/prelude/policy.js";
import { newNonce, parseOutput, wrapScript } from "../../build/protocol.js";
import { runScript } from "../../build/runner.js";

const PROP = "ai4snow.policy";
const GOOD = `keys=${FP}; writes=story-only`;
const PROFILE = { name: "dev", baseUrl: "https://dev1.service-now.com", user: "admin", password: "pw", protected: false, file: "" };
const INSERT = "var gr = new GlideRecord('incident'); gr.initialize(); gr.short_description = 'x'; return gr.insert() ? 'ran' : 'no';";

const shown = (text) => (text === UNREADABLE ? "unreadable" : JSON.stringify(text)?.slice(0, 90));
const local = (text) => (text === UNREADABLE ? undefined : text);

function instanceWith(text) {
  const runtime = createRuntime();
  if (text === UNREADABLE) runtime.unreadable(PROP);
  else if (text !== null) runtime.setProperty(PROP, text);
  return runtime;
}

/** The slot's own functions in one program: many texts and asks without a wrapper each. The property is read as it is posted. */
const HELPERS = slot({ readOnly: false, params: {} }).helpers.filter((line) => !line.startsWith("var POLICY_SEEN"));
const program = new Function(
  "PROPERTY",
  `var STRING = String; function OWN(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }\n${HELPERS.join("\n")}\n` +
    "return { text: POLICY_TEXT, policy: POLICY, reason: function (ask) { return policyReason(POLICY, POLICY_TEXT, ask); } };",
);
const fragment = (text) =>
  program((name) => {
    assert.equal(name, PROP);
    if (text === UNREADABLE) throw new Error("no access");
    return text;
  });

function sameAnswers(given) {
  const text = local(given);
  const there = fragment(given);
  const { off: _off, later: _later, ...policy } = there.policy;
  assert.deepEqual({ ...policy }, parsePolicy(text), shown(given));
  for (const ask of asksFor(text)) assert.equal(there.reason(ask), check(text, ask), `${shown(given)} ${JSON.stringify(ask)}`);
}

test("the fragment and the local parser give one answer for every text of the table and every ask", () => {
  for (const [text] of POLICIES) sameAnswers(text);
});

test("the fragment and the local parser give one answer for random texts made of the grammar's pieces", () => {
  // A fixed seed, so a failure repeats.
  let state = 966;
  const next = (n) => (state = (state * 1103515245 + 12345) % 2147483648) % n;
  const PIECES = [
    ..."=;, \t\n",
    ...["mode", "stories", "keys", "writes", "never", "KEYS", "Mode", "maxSessions", "bogus"],
    ...["off", "OFF", "no-copy", "No-Copy", "read-only", "ticket-required", "none", "any", "on", "story-only", "incident", "x_*"],
    ...[FP, OTHER_FP, "\u00A0", "\u212A", "\uD83D", "\uDE00", "\u20AC", "\u0000", "'", '"', "\\"],
  ];
  const pair = () =>
    [
      "keys=" + FP,
      "keys=" + OTHER_FP + "," + FP,
      "writes=story-only",
      "mode=off",
      "mode=no-copy",
      "mode=read-only",
      "stories=on",
      "never=incident",
      "writes=any",
    ][next(9)];
  const seen = new Set();
  for (let i = 0; i < 6000; i++) {
    let text = "";
    if (i % 2) for (let n = 1 + next(9); n > 0; n--) text += PIECES[next(PIECES.length)];
    else {
      const pairs = Array.from({ length: 1 + next(4) }, pair);
      text = pairs.join(["; ", ";", " ;\n"][next(3)]);
      if (next(4) === 0) text = text.slice(0, next(text.length)) + PIECES[next(PIECES.length)] + text.slice(next(text.length));
    }
    sameAnswers(text);
    const { mode, fault } = parsePolicy(text);
    seen.add(`${mode}/${fault}`);
  }
  // The texts reach every answer there is.
  assert.deepEqual([...seen].sort(), ["null/null", "off/malformed", "off/null", "read-only/malformed", "read-only/unsupported"]);
});

test("a property the platform reports as undefined is a missing one; an instance without gs.getProperty cannot be read", () => {
  assert.equal(program(() => undefined).policy.present, false);
  assert.deepEqual([program(undefined).policy.mode, program(undefined).policy.fault], ["off", "malformed"]);
});

test("the digest is SHA-256 of the text's UTF-8 bytes, at every length around a block and for characters of each width", () => {
  const hash = (text) => createHash("sha256").update(text, "utf8").digest("hex");
  for (let n = 1; n < 200; n++) assert.equal(fragment("x".repeat(n)).policy.sha256, hash("x".repeat(n)), String(n));
  for (const text of ["é", "€".repeat(40), "😀x", "\uD800", "a\uDC00b", "\uD83D\uD83D\uDE00", "\u0000\u007F\u0080\u07FF\u0800\uFFFF", "€".repeat(4000)])
    assert.equal(fragment(text).policy.sha256, hash(text), JSON.stringify(text).slice(0, 40));
});

/** A script posted through the runner, as a command posts it. */
async function post(text, hooks, { params, body = INSERT } = {}) {
  const runtime = instanceWith(text);
  const before = runtime.writes.length;
  const instance = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  const out = await runScript(PROFILE, body, { trailer: "// ai-4-snow test", ...(params ? { params } : {}), hooks, fetchImpl: instance.fetchImpl });
  return { out, writes: runtime.writes.length - before };
}

const inFrame = { write: true, inFrame: true };

// Posted: one wrapper for each distinct reading of a text (unreadable, missing, not digested, its mode, fault, number of
// keys and writes) and one for each distinct decision (that mode, fault and writes, what is asked and the answer). Only
// compared, in the test of the fragment and the local parser above: every text with every ask. Each run of the fake is a
// V8 context of its own, which coverage keeps until the process ends: a post for every pair (over 1,000) took over 4 GB.
test("AC 1: as posted, each distinct decision of the table on a read, a write, a story POST and an opening is the local one, before line 1", async () => {
  const posted = new Set();
  const answers = new Set();
  let posts = 0;
  for (const [given] of POLICIES) {
    const text = local(given);
    for (const ask of asksFor(text).filter((ask) => ask && ["read", "write", "story", "open"].includes(ask.ask))) {
      const reason = check(text, ask);
      const { present, sha256, keys, writes, mode, fault } = parsePolicy(text);
      const reading = JSON.stringify([given === UNREADABLE, present, sha256 === null, mode, fault, keys.length, writes]);
      const decision = JSON.stringify([mode, fault, writes, ask.ask, reason]);
      if (posted.has(reading) && posted.has(decision)) continue;
      posted.add(reading).add(decision);
      answers.add(`${ask.ask} ${reason}`);
      posts += 1;
      // Between posts, so that the contexts of the runs before can be collected.
      await setImmediate();
      const story = ask.ask === "story" || ask.ask === "open";
      const runtime = instanceWith(given);
      runtime.setProperty("glide.installation.production", "false");
      const before = runtime.writes.length;
      const nonce = newNonce();
      const hooks = story ? inFrame : { write: ask.ask === "write" };
      // The posted literal is JSON: an `undefined` in the ask is an absent member there.
      const out = parseOutput(runtime.run(wrapScript(INSERT, nonce, story ? { [POLICY_PARAM]: ask } : {}, undefined, hooks)).output, nonce);
      const label = `${shown(given)} ${JSON.stringify(ask)}`;
      if (reason === null) {
        assert.deepEqual([out.refusal, out.result, runtime.writes.length - before], [undefined, "ran", 1], label);
      } else {
        assert.deepEqual(
          [out.refusal?.kind, out.refusal?.message, out.refusal?.detail, out.result, runtime.writes.length - before],
          ["policy", POLICY_MESSAGES[reason], { reason, property: PROP }, undefined, 0],
          label,
        );
      }
      assert.deepEqual(out.policy, { present, sha256, keys: keys.length, writes, mode }, label);
    }
  }
  // Every answer each ask can get was posted.
  const all = {
    read: [null, "mode", "malformed"],
    write: [null, "mode", "malformed", "unsupported", "writes"],
    story: [null, "mode", "malformed", "unsupported", "key", "changed"],
    open: [null, "mode", "malformed", "unsupported", "key", "story-only"],
  };
  assert.deepEqual(
    [...answers].sort(),
    Object.entries(all)
      .flatMap(([kind, reasons]) => reasons.map((reason) => `${kind} ${reason}`))
      .sort(),
  );
  // A post costs memory under coverage, so their number is held.
  assert.ok(posts < 60, `${posts} posts`);
});

const ask = (more) => ({ params: { [POLICY_PARAM]: { ask: "story", keyFp: FP, signed: GOOD, ...more } } });

test("AC 2: a story POST signed by a key the policy lacks exits 3 policy/key with ran no; with the key it runs", async () => {
  // Production must be an explicit false in a frame (B-969), so these go through a runtime that says so.
  const run = async (text, params) => {
    const runtime = instanceWith(text);
    runtime.setProperty("glide.installation.production", "false");
    const before = runtime.writes.length;
    const instance = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
    const out = await runScript(PROFILE, INSERT, { trailer: "// ai-4-snow test", params, hooks: inFrame, fetchImpl: instance.fetchImpl });
    return { out, writes: runtime.writes.length - before };
  };
  const refused = async (reason, text, params, key) => {
    const { out, writes } = await run(text, params);
    assert.deepEqual(
      [out.ok, out.failure, out.ran, out.precondition?.kind, out.precondition?.detail?.reason, writes],
      [false, "precondition", "no", "policy", reason, 0],
    );
    assert.equal(preconditionExit(out.precondition.kind), EXIT.notSent);
    assert.deepEqual(out.policy.key, key);
  };
  const params = ask().params;
  await refused("key", `keys=${OTHER_FP}; writes=story-only`, params, { keyFp: FP, listed: false });
  await refused("key", null, params, { keyFp: FP, listed: false });
  const { out, writes } = await run(GOOD, params);
  assert.deepEqual([out.ok, out.result, writes, out.policy.key], [true, "ran", 1, { keyFp: FP, listed: true }]);
  // Edited after the signature, the key and writes=story-only kept: the next POST, an apply included, writes nothing.
  await refused("changed", `keys=${FP},${OTHER_FP}; writes=story-only`, params, { keyFp: FP, listed: true });
  await refused("changed", `${GOOD} `, params, { keyFp: FP, listed: true });
  // The opening: a keys-only policy, and a profile without SN_WRITES=story-only.
  const opening = (profileWrites) => ({ [POLICY_PARAM]: { ask: "open", keyFp: FP, profileWrites } });
  await refused("story-only", `keys=${FP}`, opening("story-only"), { keyFp: FP, listed: true });
  await refused("story-only", GOOD, opening(null), { keyFp: FP, listed: true });
  assert.equal((await run(GOOD, opening("story-only"))).out.ok, true);
  // A malformed policy is refused before its keys are looked at: it says nothing of the key.
  await refused("malformed", `${GOOD};`, params, undefined);
});

test("a story POST without its ask, or with a run's, is on no list", async () => {
  const instance = async (params) => {
    const runtime = instanceWith(GOOD);
    runtime.setProperty("glide.installation.production", "false");
    const nonce = newNonce();
    return parseOutput(runtime.run(wrapScript(INSERT, nonce, params, undefined, inFrame)).output, nonce).refusal?.detail?.reason;
  };
  for (const params of [
    {},
    { [POLICY_PARAM]: null },
    { [POLICY_PARAM]: "read" },
    { [POLICY_PARAM]: { ask: "read" } },
    { [POLICY_PARAM]: { ask: "write", keyFp: FP } },
  ])
    assert.equal(await instance(params), "key", JSON.stringify(params));
});

test("outside a frame a run's own parameter of that name changes nothing: writes=story-only still refuses the write", async () => {
  const { out, writes } = await post(GOOD, { write: true }, ask());
  assert.deepEqual([out.precondition?.detail?.reason, writes, out.policy.key], ["writes", 0, undefined]);
  // Nor does it say anything of a key, where the run goes through.
  const read = await post(GOOD, {}, { ...ask(), body: "return 1;" });
  assert.deepEqual([read.out.result, read.out.policy.keys, read.out.policy.key], [1, 1, undefined]);
  assert.equal(
    (await post("mode=read-only", { write: true }, { params: { [POLICY_PARAM]: { ask: "read" } } })).out.precondition?.detail?.reason,
    "unsupported",
  );
});

test("the policy is judged before the script compiles and after the production check", async () => {
  const broken = await post("mode=off", {}, { body: "this is not a script" });
  assert.equal(broken.out.precondition?.kind, "policy");
  const runtime = instanceWith("mode=off");
  runtime.setProperty("glide.installation.production", "true");
  const nonce = newNonce();
  const out = parseOutput(runtime.run(wrapScript("return 1;", nonce)).output, nonce);
  assert.equal(out.refusal?.kind, "production");
  assert.equal(out.policy?.mode, "off");
});

test("the policy and the never list are both judged before line 1: the policy first, and neither lets through what the other refuses (B-946)", () => {
  const grant = { tables: [{ table: "sys_user_has_role", ops: ["insert"] }], properties: [] };
  const plain = { tables: [{ table: "incident", ops: ["insert"] }], properties: [] };
  const LISTS = `keys=${FP}`;
  for (const [text, targets, kind, detail] of [
    [GOOD, grant, "policy", { reason: "writes" }],
    ["mode=off", grant, "policy", { reason: "mode" }],
    ["not a policy", grant, "policy", { reason: "malformed" }],
    [UNREADABLE, grant, "policy", { reason: "malformed" }],
    [LISTS, grant, "never", { row: "NEVER-GRANT" }],
    [null, grant, "never", { row: "NEVER-GRANT" }],
    [GOOD, plain, "policy", { reason: "writes" }],
    [LISTS, plain, undefined, {}],
  ]) {
    const label = `${shown(text)} ${targets.tables[0].table}`;
    const runtime = instanceWith(text);
    const nonce = newNonce();
    const out = parseOutput(runtime.run(wrapScript(INSERT, nonce, {}, undefined, { write: true, targets })).output, nonce);
    assert.equal(out.refusal?.kind, kind, label);
    for (const [key, value] of Object.entries(detail)) assert.equal(out.refusal.detail[key], value, label);
    assert.deepEqual([out.result, runtime.writes.length], kind ? [undefined, 0] : ["ran", 1], label);
    // What the policy says is reported whichever of the two refused.
    assert.equal(out.policy?.present, text !== null, label);
  }
});

test("the property is read once per POST, and a script that changes it or the built-ins changes neither the check nor the report", () => {
  const runtime = instanceWith("writes=story-only");
  const nonce = newNonce();
  const body =
    "gs.setProperty('ai4snow.policy', 'mode=none'); String.prototype.charAt = function () { return 'x'; }; JSON.stringify = function () { return '{}'; }; return 1;";
  const posted = wrapScript(body, nonce);
  assert.equal(posted.split(`PROPERTY('${PROP}')`).length, 2);
  const out = parseOutput(runtime.run(posted).output, nonce);
  assert.deepEqual([out.policy?.writes, out.policy?.sha256], ["story-only", createHash("sha256").update("writes=story-only").digest("hex")]);
});

test("the answer holds the five facts and never the policy's text or a listed key", async () => {
  const canary = "CANARY0966";
  for (const text of [`note=${canary}`, `mode=no-copy; ${canary}`, `keys=${FP}; writes=story-only`, `mode=off; keys=${FP}`]) {
    for (const hooks of [{}, { write: true }]) {
      const runtime = instanceWith(text);
      const nonce = newNonce();
      const { output } = runtime.run(wrapScript("return 1;", nonce, {}, undefined, hooks));
      assert.doesNotMatch(output, new RegExp(`${canary}|${FP}|note=`), text);
      assert.deepEqual(Object.keys(parseOutput(output, nonce).policy).sort(), ["keys", "mode", "present", "sha256", "writes"]);
    }
  }
});

test("only a marker's exact five facts are taken; anything else is none", () => {
  const seen = { present: true, sha256: "a".repeat(64), keys: 2, writes: "story-only", mode: null };
  assert.deepEqual(policySeenOf({ ...seen, text: "keys=…" }), seen);
  assert.deepEqual(policySeenOf({ present: false, sha256: null, keys: 0, writes: null, mode: "off" })?.mode, "off");
  const bad = [
    { present: "true" },
    { sha256: "A".repeat(64) },
    { sha256: undefined },
    { keys: -1 },
    { keys: 1.5 },
    { keys: "2" },
    { keys: 4001 },
    { writes: "any" },
    { writes: undefined },
    { mode: "none" },
    { mode: undefined },
  ];
  for (const change of bad) assert.equal(policySeenOf({ ...seen, ...change }), undefined, JSON.stringify(change));
  for (const value of [null, undefined, "off", [seen]]) assert.equal(policySeenOf(value), undefined);
});

test("what a story POST's outcome says of its key", () => {
  const story = { ask: "story", keyFp: FP, signed: GOOD };
  const listed = [null, "changed", "story-only"].map((reason) => policyKeyOf(story, reason)?.listed);
  assert.deepEqual(listed, [true, true, true]);
  assert.equal(policyKeyOf(story, "key")?.listed, false);
  for (const reason of ["mode", "malformed", "unsupported", "writes", "bogus", undefined]) assert.equal(policyKeyOf(story, reason), undefined, String(reason));
  for (const bad of [undefined, null, {}, { keyFp: "x" }, { keyFp: 1 }]) assert.equal(policyKeyOf(bad, null), undefined);
});
