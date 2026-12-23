import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "../../vendor/acorn/acorn.mjs";
import { GOLDEN_NONCE, bodyOfPage, discoveryScripts, goldenFiles, parseEs5, postedScripts, walk, walkOwn } from "../support/server-scripts.mjs";
import { DATASETS, datasetsFor, INSTANCE_SCRIPT, pageScript } from "../../build/knowledge/extract.js";
import { ES_PROBE_SCRIPT } from "../../build/analyzer/target.js";
import { nonceTag, wrapScript } from "../../build/protocol.js";
import { isGolden } from "./update.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
const HINT = "if the change is intended, run `npm run golden:update` and review the diff";

test("the golden set matches the generated scripts: none missing, none stale", () => {
  const files = goldenFiles();
  assert.ok("wrapper-v2.js" in files && "wrapper-v2-read-only.js" in files && "instance.js" in files);
  assert.deepEqual(readdirSync(dir).filter(isGolden).sort(), Object.keys(files).sort(), HINT);
});

test("the wrapper and every discovery script match their golden file byte for byte", () => {
  for (const [name, text] of Object.entries(goldenFiles())) {
    assert.equal(text, readFileSync(path.join(dir, name), "utf8"), `${name} drifted; ${HINT}`);
  }
});

// B-257: every posted script ends with the attribution trailer, on its own line after the
// script's last line (B-215); the golden files show it with placeholders for version and id.
// B-020: the wrapper's trailer, right before its suffix, carries the tag of the golden nonce.
test("every golden script carries the attribution trailer right after its last line", () => {
  for (const name of readdirSync(dir).filter(isGolden)) {
    // B-968's fragment is a part of another script's prelude: the script that carries it has the trailer.
    if (name === "fragment-table-access.js") {
      assert.doesNotMatch(readFileSync(path.join(dir, name), "utf8"), /ai-4-snow/, name);
      continue;
    }
    const lines = readFileSync(path.join(dir, name), "utf8").split("\n");
    // A discovery script ends with it; the wrapper's epilogue closes the run's script after it.
    const trailer = name.startsWith("wrapper-") ? lines.at(-3) : lines.at(-2);
    const expected = name.startsWith("wrapper-")
      ? new RegExp(`^// ai-4-snow <version> run <id> n=${nonceTag(GOLDEN_NONCE)}$`)
      : name.includes("-ds-all")
        ? /^\/\/ ai-4-snow <version> discover <id> [a-z_]+ p[12] domains=all$/
        : /^\/\/ ai-4-snow <version> discover <id> (info|[a-z_]+ p[12])$/;
    assert.match(trailer, expected, name);
    assert.equal(lines.filter((line) => line.includes("ai-4-snow")).length, 1, name);
  }
});

// B-340 (OD-31 Q4): only `discover --all-domains --reason` reads every domain. No posted script
// calls queryNoDomain() without the opt-in, which its trailer records as `domains=all`.
test("no discovery script calls queryNoDomain() without the opt-in, and every one that does says domains=all", () => {
  const scripts = Object.entries(discoveryScripts());
  const optIn = scripts.filter(([, text]) => / domains=all$/m.test(text));
  assert.ok(optIn.length >= 10, "the opt-in pages are in the golden set");
  for (const [name, text] of scripts) {
    const calls = /\.queryNoDomain\(/.test(text);
    assert.equal(calls, / domains=all$/m.test(text), `${name}: queryNoDomain() only with domains=all in the trailer`);
    assert.equal(calls, name.includes("-ds-all"), `${name}: only the --all-domains pages read every domain`);
  }
  // Every dataset in its default reading, on an instance that is or is not domain separated.
  for (const domainSeparated of [true, false, null]) {
    for (const spec of datasetsFor({ domainSeparated }, DATASETS)) {
      for (const cursor of ["", "0123456789abcdef0123456789abcdef"]) assert.doesNotMatch(pageScript(spec, cursor), /queryNoDomain/, spec.file);
    }
  }
  assert.doesNotMatch(INSTANCE_SCRIPT, /queryNoDomain/);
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
  // The sample body's own query is a string of the wrapper (B-279); the wrapper compiles it with Function. CLOCK is the
  // GlideDateTime constructor the clock slot reads the instance's time with (B-350): no record, no query.
  assert.deepEqual(created.sort(), ["CLOCK()", "Function(A4S,)", "GlideRecord(sys_scope)", "GlideRecord(sys_update_set)", "GlideUpdateSet()"]);
  assert.match(text, /var CLOCK = typeof GlideDateTime === 'undefined' \? null : GlideDateTime,/);
  assert.deepEqual(props, ["glide.buildtag", "instance_name", "instance_id", "glide.installation.production", "glide.email.smtp.active"]);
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

/** The method calls on each named record, per enclosing function: `<function start>:<name>` → [{ method, args }]. */
function callsByRecord(program) {
  const calls = new Map();
  const visit = (node, fn) => {
    if (Array.isArray(node)) return node.forEach((child) => visit(child, fn));
    if (!node || typeof node.type !== "string") return;
    const scope = /Function/.test(node.type) ? node : fn;
    const callee = node.type === "CallExpression" ? node.callee : undefined;
    if (callee?.type === "MemberExpression" && !callee.computed && callee.object.type === "Identifier") {
      const key = `${scope.start}:${callee.object.name}`;
      calls.set(key, [...(calls.get(key) ?? []), { method: callee.property.name, args: node.arguments }]);
    }
    for (const [key, value] of Object.entries(node)) if (key !== "loc" && value && typeof value === "object") visit(value, scope);
  };
  visit(program, program);
  return calls;
}

// B-278 (OD-33, OD-34): an aggregate on a field groups by that field unless the record calls
// setGroup(false), and one next() then reads the first group only: every aggregate on a field
// in a posted script (the discovery watermark of B-802, the instance info, the wrapper, the
// capability probe) is on a record that calls setGroup(false) or groups explicitly.
test("every posted aggregate on a field is on a record that calls setGroup(false)", () => {
  const scripts = { ...postedScripts(), "probe --capabilities": ES_PROBE_SCRIPT };
  const checked = new Set();
  for (const [name, text] of Object.entries(scripts)) {
    const body = bodyOfPage(text);
    const programs = [text, ...(body === undefined ? [] : [`(function (A4S) {${body}\n})`])].map((source) =>
      parse(source, { ecmaVersion: "latest", sourceType: "script", allowReturnOutsideFunction: true }),
    );
    for (const [key, calls] of programs.flatMap((program) => [...callsByRecord(program)])) {
      const onField = calls.some((c) => c.method === "addAggregate" && c.args[1] && !(c.args[1].type === "Literal" && c.args[1].value === null));
      if (!onField) continue;
      checked.add(name);
      const ungrouped = calls.some((c) => c.method === "setGroup" && c.args[0]?.type === "Literal" && c.args[0].value === false);
      assert.ok(ungrouped || calls.some((c) => c.method === "groupBy"), `${name}: ${key.split(":")[1]}.addAggregate on a field without setGroup(false)`);
    }
  }
  for (const name of ["instance", "page-fields", "page-fields-since", "page-tables"]) assert.ok(checked.has(name), `${name} reads no aggregate on a field`);
});

// B-227: a protected instance is read-only, so its wrapper carries no write path of its own: A4S
// has no mustInsert or mustUpdate, and the prelude calls no insert() or update(). Everything else
// is the wrapper every other instance gets.
test("the wrapper of a protected instance has no A4S write helpers and nothing else changed", () => {
  const full = readFileSync(path.join(dir, "wrapper-v2.js"), "utf8");
  const readOnly = readFileSync(path.join(dir, "wrapper-v2-read-only.js"), "utf8");
  for (const name of ["mustInsert", "mustUpdate", ".insert(", ".update(", "function failed("]) {
    assert.ok(full.includes(name), `the full wrapper has ${name}`);
    assert.ok(!readOnly.includes(name), `the read-only wrapper has no ${name}`);
  }
  const api = (text) => /API = \{([^}]*)\}/.exec(text)?.[1];
  assert.equal(api(readOnly), " version: 2, params: P.params, table: table, count: count, assertSchema: assertSchema ");
  // The core's write helpers end with mustInsert; the must-update slot's helper follows the slots before it (B-350's clock).
  // The production slot's helpers (B-268) sit between the two, so both wrappers lose them first.
  const production = /function prodFlag\(text\)[^\n]*?SMTP = prodFlag\(prop\('glide\.email\.smtp\.active'\)\); /;
  assert.ok(production.test(full) && production.test(readOnly), "both wrappers read the production flags");
  const [fullBase, readOnlyBase] = [full.replace(production, ""), readOnly.replace(production, "")];
  const helpers = /function tableOf\(gr\) \{[\s\S]*?function mustInsert\(gr\) \{[^\n]*?return str\(id\); \} /.exec(fullBase)?.[0];
  const mustUpdate = /function mustUpdate\(gr\) \{[^\n]*?return str\(id\); \} /.exec(fullBase)?.[0];
  assert.ok(helpers && mustUpdate, "the full wrapper's write helpers are found");
  assert.equal(fullBase.replace(helpers, "").replace(mustUpdate, "").replace("mustInsert: mustInsert, mustUpdate: mustUpdate, ", ""), readOnlyBase);
  assert.doesNotThrow(() => parseEs5(readOnly));
});
