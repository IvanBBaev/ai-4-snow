// The prelude registry (B-279): 18 slots in one fixed order, a fill reaches the posted wrapper,
// and a check's P ends before() with no edit to src/protocol.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRuntime } from "../../eval/fake-glide/index.mjs";
import { SLOT_NAMES, SLOTS, preludeParts } from "../../build/prelude/index.js";
import "../../build/prelude/types.js";
import { newNonce, parseOutput, wrapScript } from "../../build/protocol.js";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "prelude");
const runtime = createRuntime();
const run = (body, hooks) => {
  const nonce = newNonce();
  return { nonce, parsed: parseOutput(runtime.run(wrapScript(body, nonce, {}, undefined, hooks)).output, nonce) };
};

test("the registry has 18 slots in one order, one file each", () => {
  assert.equal(SLOT_NAMES.length, 18);
  assert.equal(new Set(SLOT_NAMES).size, 18);
  assert.deepEqual(Object.keys(SLOTS).sort(), [...SLOT_NAMES].sort());
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !["index.ts", "types.ts"].includes(f));
  assert.deepEqual(files.map((f) => f.replace(/\.ts$/, "")).sort(), [...SLOT_NAMES].sort());
});

test("only the moved parts and the filled slots have content: the must-update helpers, the schema check, the clock (B-350), the production check (B-268) and the policy (B-966)", () => {
  const filled = SLOT_NAMES.filter((name) => Object.keys(SLOTS[name]({ readOnly: false, schema: { incident: ["x"] }, params: {} })).length);
  assert.deepEqual(filled.sort(), ["clock", "fields", "must-update", "policy", "production"]);
  const readOnly = preludeParts({ readOnly: true, params: {} });
  assert.deepEqual([readOnly.helpers.some((h) => /mustUpdate/.test(h)), readOnly.api.length], [false, 0]);
});

test("a filled slot reaches the posted wrapper in its place; its check's P ends before() and nothing ran", () => {
  const fills = {
    policy: () => ({
      helpers: ["function policyAllows() { return false; }"],
      before: ["if (!policyAllows()) { refuse('policy', '{\"message\":\"test policy\"}'); }"],
      api: ["policyAllows: policyAllows"],
    }),
  };
  const refused = run("gs.print('ran');\nreturn 1;", { slots: fills });
  assert.equal(refused.parsed.refusal?.kind, "policy");
  assert.equal(refused.parsed.refusal?.message, "test policy");
  assert.equal(refused.parsed.result, undefined);
  assert.ok(!refused.parsed.logs.some((l) => l.includes("ran")));
  const open = run("return A4S.policyAllows;", { slots: { policy: () => ({ helpers: ["function allows() { return true; }"], api: ["policyAllows: 7"] }) } });
  assert.equal(open.parsed.result, 7);
  assert.equal(run("return 1;").parsed.result, 1, "unfilled, the registry adds nothing");
});
