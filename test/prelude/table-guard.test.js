// The table-guard slot (B-036; OD-53 I4-Q13): the run-time guard of the never list's tables, built
// OFF. With the switch on, a write-mode run's script gets its own GlideRecord, GlideRecordSecure and
// GlideQuery, which throw when they are given a table of the list. No CLI path sets the switch; B-261
// measures its false blocks first. Run against the fake Glide runtime as posted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRuntime } from "../../eval/fake-glide/index.mjs";
import { NEVER_LIST, isTableMatcher, matchesNeverPattern } from "../../build/never/index.js";
import { preludeParts } from "../../build/prelude/index.js";
import { newNonce, parseOutput, wrapScript } from "../../build/protocol.js";
import { parse } from "../../vendor/acorn/acorn.mjs";
import { GOLDEN_NONCE } from "../support/server-scripts.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ON = { write: true, tableGuard: true };
const INSERT = "var first = new GlideRecord('incident');\nfirst.initialize();\nfirst.short_description = 'x';\nfirst.insert();\n";

/**
 * The classes the fake runtime does not have, as the platform defines them: GlideRecordSecure beside
 * GlideRecord, and GlideQuery as a script include with static members and a prototype. One line, set
 * before the wrapper runs.
 */
const PLATFORM =
  "var GlideRecordSecure = GlideRecord; function GlideQuery(table, plan) { this.table = table; this.plan = plan || []; this.given = arguments.length; } GlideQuery.prototype.where = function (f, v) { return new GlideQuery(this.table, this.plan.concat([f, v])); }; GlideQuery.prototype.deleteMultiple = function () { var gr = new GlideRecord(this.table); gr.query(); gr.deleteMultiple(); }; GlideQuery.parse = function (table, query) { return new GlideQuery(table, [query]); }; GlideQuery.any = function (q) { return { any: q }; }; GlideQuery.VERSION = 7; ";

function run(body, { hooks = ON, params = {}, runtime = createRuntime(), platform = PLATFORM } = {}) {
  const nonce = newNonce();
  const ran = runtime.run(platform + wrapScript(body, nonce, params, undefined, hooks));
  return { out: parseOutput(ran.output, nonce), writes: ran.writes, runtime };
}

const refusal = (row, table) =>
  `${row}: a write run may not open ${table}: its table is on the never list (version ${NEVER_LIST.version}). No flag unlocks this. A run without writes can read it.`;

test("on: a write run that opens sys_audit from a parameter throws before any write; off, and in a read run, it runs as before", () => {
  const body = `var gr = new GlideRecord(A4S.params.t);\n${INSERT}gr.setLimit(1);\ngr.query();\ngr.deleteMultiple();\nreturn 'ran';`;
  const params = { t: "sys_audit" };
  const on = run(body, { params });
  assert.equal(on.out.error?.message, refusal("NEVER-EVIDENCE", "sys_audit"));
  assert.deepEqual([on.out.result, on.writes], [undefined, []]);
  for (const hooks of [{ write: true }, { write: true, tableGuard: false }, {}, { tableGuard: true }]) {
    const off = run(body, { params, hooks });
    assert.deepEqual([off.out.error, off.out.result], [undefined, "ran"], JSON.stringify(hooks));
    assert.ok(off.writes.length > 0);
  }
});

test("off: the posted wrapper is the one without the guard, byte for byte, and no source but the wrapper's own names the switch", () => {
  const posted = (hooks) => wrapScript(INSERT, GOLDEN_NONCE, {}, undefined, hooks);
  assert.equal(posted({ write: true, tableGuard: false }), posted({ write: true }));
  // In a read run the switch does nothing.
  assert.equal(posted({ tableGuard: true }), posted({}));
  assert.doesNotMatch(posted({ write: true }), /guardTable|guardClass/);
  assert.match(posted(ON), /guardTable/);
  const sources = readdirSync(path.join(root, "src"), { recursive: true }).filter((file) => String(file).endsWith(".ts"));
  const named = sources.filter((file) => readFileSync(path.join(root, "src", String(file)), "utf8").match(/\btableGuard\??:|\.tableGuard\b/));
  assert.deepEqual(named.map((file) => String(file).split(path.sep).join("/")).sort(), ["prelude/types.ts", "protocol.ts"]);
});

test("on: the wrapper is ES5 and the script keeps its line numbers, its A4S and its result", () => {
  parse(wrapScript(INSERT, GOLDEN_NONCE, {}, undefined, ON), { ecmaVersion: 5, sourceType: "script" });
  const { out } = run("var a = 1;\nreturn [a, A4S.params.n, typeof A4S.table, typeof GlideRecord, this === undefined];", { params: { n: 2 } });
  const { out: plain } = run("var a = 1;\nreturn [a, A4S.params.n, typeof A4S.table, typeof GlideRecord, this === undefined];", {
    params: { n: 2 },
    hooks: { write: true },
  });
  assert.deepEqual(out.result, plain.result);
  const thrown = run("var a = 1;\n\na.kgfix.b = 1;").out;
  assert.equal(thrown.error.line, 3);
  assert.equal(run("return (;").out.refusal?.kind, "compile");
});

test("on: every table row of the list is refused at each class, trimmed and in any case; a neighbouring name is not", () => {
  const rows = NEVER_LIST.rows.filter((row) => row.scope === "everywhere");
  const names = rows.flatMap((row) => row.match.filter(isTableMatcher).flatMap((m) => m.tables.map((pattern) => [row.id, pattern.replace(/\*$/, "")])));
  assert.ok(names.length > 10);
  const runtime = createRuntime();
  for (const [, name] of names) {
    const { out, writes } = run("new GlideRecord(A4S.params.t);", { params: { t: name }, runtime });
    // The first row in file order that lists the table names it: sys_update_xml is NEVER-EVIDENCE's
    // before it is B-259's WRITE-UPDATESET-LIFECYCLE's.
    // The guard reads no `except`: sys_auth_profile is NEVER-CONTROL's family's before it is a credential's (B-946).
    const first = rows.find((row) => row.match.some((m) => isTableMatcher(m) && m.tables.some((pattern) => matchesNeverPattern(pattern, name)))).id;
    assert.ok(out.error.message.startsWith(`${first}: `), `${name}: ${out.error.message}`);
    assert.deepEqual(writes, []);
  }
  for (const open of [
    "new GlideRecord(' Sys_Audit ');",
    "new GlideRecordSecure('sys_audit_delete');",
    "GlideRecord('sys_audit');",
    "new GlideQuery('sys_audit');",
    "GlideQuery.parse('sys_audit', 'a=1');",
    "var G = GlideRecord;\nnew G('sys_audit');",
    "new GlideRecord({ toString: function () { return 'sys_audit'; } });",
    "eval(\"new GlideRecord('sys_audit')\");",
  ]) {
    assert.match(run(open, { runtime }).out.error?.message ?? "", /^NEVER-EVIDENCE: a write run may not open sys_audit/, open);
  }
  for (const table of ["sys_aud", "x_acme_sys_audit", "sys_scope_privilege", "incident"]) {
    assert.equal(run("new GlideQuery(A4S.params.t);\nreturn 'ran';", { params: { t: table }, runtime }).out.result, "ran", table);
  }
});

test("on: an object cannot give the check one table name and the platform another", () => {
  const body =
    "var n = 0;\nvar t = { toString: function () { n++; return n === 1 ? 'incident' : 'sys_audit'; } };\nvar gr = new GlideRecord(t);\nreturn gr.getTableName();";
  assert.equal(run(body).out.result, "incident");
});

test("on: the classes keep their static members, prototype, instanceof and number of arguments", () => {
  const body = [
    "var q = GlideQuery.parse('incident', 'active=true');",
    "GlideQuery.prototype.kgfix = function () { return this.table; };",
    "return {",
    "  parsed: [q.table, q.plan, q instanceof GlideQuery],",
    "  chained: new GlideQuery('incident').where('active', false).plan,",
    "  statics: [GlideQuery.any('x').any, GlideQuery.VERSION],",
    "  added: new GlideQuery('incident').kgfix(),",
    "  given: [new GlideQuery().given, new GlideQuery('incident').given, new GlideQuery('incident', []).given, new GlideQuery('incident', [], 1).given],",
    "  record: new GlideRecord('incident') instanceof GlideRecord,",
    "};",
  ].join("\n");
  const on = run(body).out;
  assert.equal(on.error, undefined);
  assert.deepEqual(on.result, run(body, { hooks: { write: true } }).out.result);
  assert.deepEqual(on.result.statics, ["x", 7]);
  assert.deepEqual(on.result.given, [0, 1, 2, 3]);
});

test("on: a class the instance does not have stays undefined to the script", () => {
  assert.equal(run("return typeof GlideQuery + ' ' + typeof GlideRecordSecure;", { platform: "" }).out.result, "undefined undefined");
});

test("on: what passes it by, as SECURITY.md says: global.GlideRecord, the wrapper's A4S.table, the record's constructor, code of new Function", () => {
  const platform = `var global = { GlideRecord: GlideRecord }; ${PLATFORM}`;
  for (const body of [
    "return new global.GlideRecord('sys_scope').getTableName();",
    "return A4S.table('sys_scope').getTableName();",
    "return new (new GlideRecord('incident').constructor)('sys_scope').getTableName();",
    "return new Function(\"return new GlideRecord('sys_scope').getTableName();\")();",
  ]) {
    assert.equal(run(body, { platform }).out.result, "sys_scope", body);
  }
});

test("the slot is empty unless the run writes and the switch is on", () => {
  const guard = (params) => preludeParts({ readOnly: false, params: {}, ...params }).helpers.some((line) => line.includes("guardTable"));
  assert.deepEqual([guard({}), guard({ write: true }), guard({ tableGuard: true }), guard(ON)], [false, false, false, true]);
});
