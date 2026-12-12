import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GOLDEN_NONCE, goldenFiles, parseEs5, walk, walkOwn } from "../support/server-scripts.mjs";
import { wrapScript } from "../../build/protocol.js";
import { isGolden } from "./update.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
const HINT = "if the change is intended, run `npm run golden:update` and review the diff";

test("the golden set matches the generated scripts: none missing, none stale", () => {
  const files = goldenFiles();
  assert.ok("wrapper-v2.js" in files && "instance.js" in files);
  assert.deepEqual(readdirSync(dir).filter(isGolden).sort(), Object.keys(files).sort(), HINT);
});

test("the wrapper and every discovery script match their golden file byte for byte", () => {
  for (const [name, text] of Object.entries(goldenFiles())) {
    assert.equal(text, readFileSync(path.join(dir, name), "utf8"), `${name} drifted; ${HINT}`);
  }
});

// B-257: every posted script ends with the attribution trailer, on its own line after the
// script's last line (B-215); the golden files show it with placeholders for version and id.
test("every golden script carries the attribution trailer right after its last line", () => {
  for (const name of readdirSync(dir).filter(isGolden)) {
    const lines = readFileSync(path.join(dir, name), "utf8").split("\n");
    // A discovery script ends with it; the wrapper's epilogue closes the run's script after it.
    const trailer = name === "wrapper-v2.js" ? lines.at(-3) : lines.at(-2);
    assert.match(trailer, /^\/\/ ai-4-snow <version> (run <id>|discover <id> (info|[a-z_]+ p[12]))$/, name);
    assert.equal(lines.filter((line) => line.includes("ai-4-snow")).length, 1, name);
  }
});

// B-312 / R-11 / ARCH-20: the per-run meta marker reads properties and session state only. The
// golden wrapper is the proof: its only record lookups are the B-217 capture names, the
// sample body's own query aside, and no aggregate or dictionary read exists.
test("the golden wrapper adds no database query: properties and session reads only", () => {
  const text = readFileSync(path.join(dir, "wrapper-v2.js"), "utf8");
  const created = [];
  const props = [];
  // The A4S table helpers (B-614) run only when the script calls them; the schema assertion
  // (B-613) only when the parameter literal carries a "schema", which this wrapper's does not.
  assert.doesNotMatch(text, /"schema":/);
  walkOwn(parseEs5(text), (node) => {
    if (node.type === "NewExpression" && node.callee.name !== "Error") created.push(`${node.callee.name}(${node.arguments.map((a) => a.value ?? "").join(",")})`);
    if (node.type === "CallExpression" && node.callee.type === "Identifier" && node.callee.name === "prop") props.push(node.arguments[0]?.value);
  });
  assert.deepEqual(created.sort(), ["GlideRecord(incident)", "GlideRecord(sys_scope)", "GlideRecord(sys_update_set)", "GlideUpdateSet()"]);
  assert.deepEqual(props, ["glide.buildtag", "instance_name", "instance_id"]);
  assert.doesNotMatch(text, /sys_dictionary/);
  assert.equal(text.match(/GlideAggregate/g)?.length, 1, "only A4S.count aggregates");
  assert.equal(text.match(/\.query\(/g)?.length, 2, "only the sample body and A4S.count query");
});

// B-253: the schema assertion runs whenever the knowledge flags a name, so its cost matters: one
// GlideRecord per asserted table and the dictionary checks isValid() / isValidField(), no row read.
test("the schema assertion reads no rows: a GlideRecord per table, isValid() and isValidField() only", () => {
  const program = parseEs5(wrapScript("return 1;", GOLDEN_NONCE, {}, undefined, { schema: { incident: ["u_x"], u_y: [] } }));
  let check;
  walk(program, (node) => {
    if (node.type === "FunctionDeclaration" && node.id.name === "missingSchema") check = node;
  });
  const created = [];
  const called = new Set();
  walk(check, (node) => {
    if (node.type === "NewExpression") created.push(node.callee.name);
    if (node.type === "CallExpression" && node.callee.type === "MemberExpression" && node.callee.object.name === "gr") called.add(node.callee.property.name);
  });
  assert.deepEqual([created, [...called].sort()], [["GlideRecord"], ["isValid", "isValidField"]]);
});
