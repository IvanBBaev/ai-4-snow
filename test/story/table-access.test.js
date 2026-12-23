// B-968 (TABLE-ACCESS-CHECK; OD-51 I4-Q2): what a step's operations need of a table from another
// application scope, and `precondition: table-access` before line 1 when the table does not grant it.
// The fake runtime's access fields are provisional names (B-904): their effect on a live global run is unverified.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRuntime, loadSeed, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { fakeFetch, scriptsBackground } from "../support/fake-fetch.mjs";
import { tableAccessSlot } from "../support/server-scripts.mjs";
import { EXIT, preconditionExit } from "../../build/errors.js";
import { newNonce, parseOutput, wrapScript } from "../../build/protocol.js";
import { runScript } from "../../build/runner.js";
import {
  TABLE_ACCESS_FIELDS,
  TABLE_ACCESS_FRAGMENT,
  TABLE_ACCESS_HELPERS,
  TABLE_ACCESS_MAX,
  TABLE_ACCESS_NEXT,
  TABLE_ACCESS_UNREADABLE_NEXT,
  TABLE_PERMISSIONS,
  tableAccessRefusal,
  tableNeeds,
} from "../../build/story/table-access.js";

const TABLE = "x_acme_story_note";
const ID = "0123456789abcdef0123456789abcdef";
const PROFILE = { name: "dev", baseUrl: "https://dev1.service-now.com", user: "admin", password: "pw", protected: false, file: "" };
const ALL = { read: true, create: true, update: true, delete: true };

/** A fake instance whose TABLE grants `access`; `tamper` changes the table's sys_db_object row, as the seed then holds it. */
function instanceWith(access, tamper, options = {}) {
  const seed = loadSeed();
  if (access) seed.tables[TABLE].access = access;
  Object.assign(seed, options);
  if (tamper) {
    const rows = createRuntime({ seed }).rows("sys_db_object");
    tamper(rows.find((row) => row.name === TABLE));
    seed.tables.sys_db_object = { ...seed.tables.sys_db_object, rows };
  }
  return createRuntime({ seed });
}

/** The fragment as a generated read holds it: in the script's body, the names in A4S.params. */
function read(runtime, tables, before = "") {
  const nonce = newNonce();
  const body = `${before}${TABLE_ACCESS_FRAGMENT.join("\n")}\nreturn tableAccess(A4S.params.tables);`;
  const out = parseOutput(runtime.run(wrapScript(body, nonce, { tables })).output, nonce);
  assert.equal(out.error, undefined, JSON.stringify(out.error));
  return out;
}
const facts = (...args) => read(...args).result;

const BODY = {
  insert: `var gr = new GlideRecord('${TABLE}'); gr.initialize(); gr.text = 'x'; return gr.insert() !== null;`,
  update: `var gr = new GlideRecord('${TABLE}'); gr.get('${ID}'); gr.text = 'y'; return gr.update() !== null;`,
  remove: `var gr = new GlideRecord('${TABLE}'); gr.get('${ID}'); return gr.deleteRecord();`,
};

/** Stands for no `tableAccess` parameter at all. */
const NO_LIST = Symbol("no list");

/** The step posted through the runner, with the check in the prelude's table-access slot. */
async function post(runtime, op, tableAccess = tableNeeds([{ op, table: TABLE }]), body = BODY[op], slot = tableAccessSlot) {
  runtime.placeRecord(TABLE, ID, { text: "seeded" });
  const before = runtime.writes.length;
  const instance = fakeFetch(scriptsBackground(scriptsPageAnswer(runtime)));
  const out = await runScript(PROFILE, body, {
    trailer: "// ai-4-snow test",
    params: tableAccess === NO_LIST ? {} : { tableAccess },
    hooks: { write: true, slots: { "table-access": slot } },
    fetchImpl: instance.fetchImpl,
  });
  return { out, writes: runtime.writes.length - before };
}

test("the needs: insert → create, update → update, remove → delete, every operation → reach; one entry per table", () => {
  for (const [op, permission] of [
    ["insert", "create"],
    ["update", "update"],
    ["remove", "delete"],
  ])
    assert.deepEqual(tableNeeds([{ op, table: TABLE }]), [{ table: TABLE, needs: ["reach", permission] }]);
  assert.deepEqual(
    tableNeeds([
      { op: "remove", table: TABLE },
      { op: "insert", table: "x_acme_story_item" },
      { op: "insert", table: TABLE },
      { op: "remove", table: TABLE },
    ]),
    [
      { table: TABLE, needs: ["reach", "create", "delete"] },
      { table: "x_acme_story_item", needs: ["reach", "create"] },
    ],
  );
  assert.deepEqual(tableNeeds([]), []);
  for (const op of ["ensure", "toString", "__proto__", undefined]) assert.throws(() => tableNeeds([{ op, table: TABLE }]), TypeError, String(op));
  for (const table of ["", "X_A", "a^b", "javascript:1", "a'", "a\n", undefined, ["incident"]])
    assert.throws(() => tableNeeds([{ op: "insert", table }]), TypeError);
  const many = (n) => Array.from({ length: n }, (_, i) => ({ op: "insert", table: `x_acme_${i}` }));
  assert.equal(tableNeeds(many(TABLE_ACCESS_MAX)).length, TABLE_ACCESS_MAX);
  assert.throws(() => tableNeeds(many(TABLE_ACCESS_MAX + 1)), RangeError);
});

// The decision table: every operation over every combination of the four access fields, by the pure
// decision over the fragment's read and by the check in before(). Both give the same refusal.
for (const op of ["insert", "update", "remove"]) {
  test(`${op} × every access: the check before line 1 and the pure decision agree, and a refusal writes nothing`, async () => {
    const field = { insert: "create", update: "update", remove: "delete" }[op];
    for (let bits = 0; bits < 16; bits++) {
      const access = { read: Boolean(bits & 1), create: Boolean(bits & 2), update: Boolean(bits & 4), delete: Boolean(bits & 8) };
      const label = JSON.stringify(access);
      const missing = [...(access.read ? [] : ["reach"]), ...(access[field] ? [] : [field])];
      const decided = tableAccessRefusal(tableNeeds([{ op, table: TABLE }]), facts(instanceWith(access), [TABLE]));
      const { out, writes } = await post(instanceWith(access), op);
      if (!missing.length) {
        assert.equal(decided, null, label);
        assert.deepEqual([out.ok, out.result, writes], [true, true, 1], `${label} ${JSON.stringify(out)}`);
        continue;
      }
      assert.deepEqual([out.ok, out.failure, out.ran, out.precondition?.kind, writes], [false, "precondition", "no", "table-access", 0], label);
      assert.equal(preconditionExit(out.precondition.kind), EXIT.notSent);
      assert.deepEqual(
        out.precondition.detail.grants,
        missing.map((permission) => ({ table: TABLE, permission })),
        label,
      );
      assert.deepEqual({ kind: out.precondition.kind, message: out.precondition.message, ...out.precondition.detail }, decided, label);
      for (const permission of missing) assert.ok(decided.message.includes(`${permission} on ${TABLE}`), label);
    }
  });
}

test("AC 1: without create access an insert is refused, with it it passes; an update with create access only names update alone", async () => {
  const refused = await post(instanceWith({ ...ALL, create: false }), "insert");
  assert.deepEqual([refused.out.precondition.detail.grants, refused.writes], [[{ table: TABLE, permission: "create" }], 0]);
  const passed = await post(instanceWith({ read: true, create: true }), "insert");
  assert.deepEqual([passed.out.ok, passed.writes], [true, 1]);
  const update = await post(instanceWith({ read: true, create: true }), "update");
  assert.deepEqual([update.out.precondition.detail.grants, update.out.ran, update.writes], [[{ table: TABLE, permission: "update" }], "no", 0]);
});

test("the refusal's next sends the person to the table's settings and says that the CLI never sets them", async () => {
  const { out } = await post(instanceWith(), "insert");
  assert.equal(out.precondition.detail.next, TABLE_ACCESS_NEXT);
  assert.match(
    TABLE_ACCESS_NEXT,
    /the table must exist and its record be readable, and the person grants the access in the instance UI, in the Application Access settings of the table record/,
  );
  assert.match(TABLE_ACCESS_NEXT, /Can read.*Can create, Can update and Can delete/);
  assert.match(TABLE_ACCESS_NEXT, /The CLI never sets these fields/);
  assert.match(out.precondition.message, /no flag unlocks this/);
});

test("AC 2: a global table passes with none of its access fields read", async () => {
  // Every getValue of the read is recorded; the seed's global tables grant nothing.
  const spy =
    "var asked = [], real = GlideRecord.prototype.getValue; GlideRecord.prototype.getValue = function (f) { asked.push(String(f)); return real.call(this, f); };\n";
  const runtime = instanceWith(ALL);
  const nonce = newNonce();
  const ask = (table) => {
    const body = `${spy}${TABLE_ACCESS_FRAGMENT.join("\n")}\nvar facts = tableAccess(['${table}']); GlideRecord.prototype.getValue = real; return { facts: facts, asked: asked };`;
    return parseOutput(runtime.run(wrapScript(body, nonce)).output, nonce).result;
  };
  assert.deepEqual(ask("incident"), { facts: [{ table: "incident", global: true }], asked: ["name", "sys_scope"] });
  assert.deepEqual(ask(TABLE).asked, ["name", "sys_scope", "access", "read_access", "create_access", "update_access", "delete_access"]);
  assert.equal(tableAccessRefusal(tableNeeds([{ op: "remove", table: "incident" }]), facts(runtime, ["incident"])), null);
  const { out } = await post(runtime, "insert", tableNeeds([{ op: "insert", table: "incident" }]), "return 'ran';");
  assert.equal(out.result, "ran");
});

test("AC 2: the fragment returns the caller's table name, booleans and the application's id, and no value of the record (a canary)", () => {
  const CANARY = "CANARY-7f3a";
  for (const access of [ALL, undefined]) {
    const runtime = instanceWith(access, (row) => {
      row.label = CANARY;
      row.super_class = CANARY;
      if (!access) for (const field of ["access", "read_access", "create_access", "update_access", "delete_access"]) row[field] = CANARY;
    });
    const scope = runtime.rows("sys_scope").find((row) => row.scope === "x_acme_story").sys_id;
    const held = runtime.rows("sys_db_object").find((row) => row.name === TABLE);
    assert.deepEqual([held.label, held.create_access], [CANARY, access ? "true" : CANARY], "the record holds the canary");
    const out = read(runtime, [TABLE]);
    assert.deepEqual(out.result, [
      { table: TABLE, global: false, scope, reach: Boolean(access), create: Boolean(access), update: Boolean(access), delete: Boolean(access) },
    ]);
    assert.doesNotMatch(JSON.stringify(out), /CANARY/);
  }
  // A scope that is no id does not come back either.
  assert.doesNotMatch(
    JSON.stringify(
      read(
        instanceWith(ALL, (row) => (row.sys_scope = CANARY)),
        [TABLE],
      ),
    ),
    /CANARY/,
  );
});

const NONE = { table: TABLE, global: false, scope: "", reach: false, create: false, update: false, delete: false };

test("fail closed: an access field that is missing, empty or of an unexpected value grants nothing", async () => {
  const FIELDS = { access: "reach", read_access: "reach", create_access: "create", update_access: "update", delete_access: "delete" };
  const denied = (fact) => TABLE_PERMISSIONS.filter((permission) => fact[permission] !== true);
  for (const [field, permission] of Object.entries(FIELDS)) {
    const runtime = instanceWith(ALL, (row) => delete row[field]);
    assert.deepEqual(denied(facts(runtime, [TABLE])[0]), [permission], field);
  }
  for (const value of ["", "yes", "TRUE", " true", "2", "false", "0", "package_private"]) {
    const runtime = instanceWith(ALL, (row) => {
      for (const field of Object.keys(FIELDS)) row[field] = value;
    });
    assert.deepEqual(denied(facts(runtime, [TABLE])[0]), [...TABLE_PERMISSIONS], JSON.stringify(value));
  }
  const { out, writes } = await post(
    instanceWith(ALL, (row) => delete row.create_access),
    "insert",
  );
  assert.deepEqual([out.precondition.kind, writes], ["table-access", 0]);
});

test("a boolean read as 1 or 0 (row R3's other form) is read the same", () => {
  const digit = { booleanForm: "digit" };
  const [granted] = facts(instanceWith(ALL, undefined, digit), [TABLE]);
  assert.deepEqual([granted.reach, granted.create], [true, true]);
  const [partial] = facts(instanceWith({ read: true, create: true }, undefined, digit), [TABLE]);
  assert.deepEqual([partial.create, partial.update], [true, false]);
});

test("fail closed: a getValue that throws or gives no string, no record, two records, another record or an unknown scope grants nothing", () => {
  const patched = (code) =>
    `var real = GlideRecord.prototype.getValue; GlideRecord.prototype.getValue = function (f) { ${code} return real.call(this, f); };\n`;
  assert.deepEqual(facts(instanceWith(ALL), [TABLE], patched("if (f === 'update_access') { throw new Error('denied'); }")), [NONE]);
  // Only the string counts: a boolean or a number, or an object that prints as "true", is no grant.
  for (const value of ["true", "1", "{ toString: function () { return 'true'; } }"]) {
    const [fact] = facts(instanceWith(ALL), [TABLE], patched(`if (/_access$/.test(f)) { return ${value}; }`));
    assert.deepEqual([fact.reach, fact.create, fact.update, fact.delete], [false, false, false, false], value);
  }
  // The platform drops a condition it cannot apply: the first row of any table comes back.
  assert.deepEqual(facts(instanceWith(ALL), [TABLE], "GlideRecord.prototype.addQuery = function () {};\n"), [NONE]);
  assert.deepEqual(facts(instanceWith(ALL), ["x_acme_gone"]), [{ ...NONE, table: "x_acme_gone" }]);
  for (const scope of ["", undefined, "Global", "0123"])
    assert.deepEqual(
      facts(
        instanceWith(ALL, (row) => (row.sys_scope = scope)),
        [TABLE],
      ),
      [NONE],
      String(scope),
    );
  const twice = instanceWith(ALL);
  twice.placeRecord("sys_db_object", ID, { ...twice.rows("sys_db_object").find((row) => row.name === TABLE), sys_id: ID });
  assert.deepEqual(facts(twice, [TABLE]), [NONE]);
});

test("the read takes table names only, at most the bound, and writes nothing", () => {
  const runtime = instanceWith(ALL);
  for (const name of ["javascript:gs.log(1)", "a^NQname=incident", "", 7, null, { toString: "x" }])
    assert.deepEqual(facts(runtime, [name]), [{ ...NONE, table: "" }]);
  assert.equal(facts(runtime, Array(TABLE_ACCESS_MAX).fill(TABLE)).length, TABLE_ACCESS_MAX);
  assert.deepEqual(facts(runtime, Array(TABLE_ACCESS_MAX + 1).fill(TABLE)), []);
  assert.deepEqual(facts(runtime, null), []);
  assert.deepEqual(runtime.writes, []);
  assert.doesNotMatch(TABLE_ACCESS_HELPERS.join("\n"), /\.(?:insert|update|updateMultiple|deleteRecord|deleteMultiple|setValue)\(/);
});

test("the decision trusts no fact it cannot read: a missing, doubled or malformed row grants nothing", () => {
  const needs = tableNeeds([{ op: "insert", table: TABLE }]);
  const good = { table: TABLE, global: false, scope: ID, reach: true, create: true, update: false, delete: false };
  assert.equal(tableAccessRefusal(needs, [good]), null);
  const both = ["reach", "create"];
  for (const [rows, missing] of [
    [undefined, both],
    [null, both],
    ["[]", both],
    [{ 0: good, length: 1 }, both],
    [[], both],
    [[null, 1], both],
    [[good, good], both],
    [[good, { table: TABLE, global: true }], both],
    [[{ ...good, table: "x_acme_story_item" }], both],
    [[{ table: TABLE, global: "true" }], both],
    [[Object.assign(Object.create({ global: true, reach: true, create: true }), { table: TABLE })], both],
    [[Object.assign(Object.create({ table: TABLE }), { global: false, reach: true, create: true })], both],
    [[{ ...good, create: "true" }], ["create"]],
    [[{ ...good, reach: 1 }], ["reach"]],
  ])
    assert.deepEqual(
      tableAccessRefusal(needs, rows)?.grants.map((grant) => grant.permission),
      missing,
      JSON.stringify(rows),
    );
});

/** The slot with the check's own setWorkflow and query calls printed, so a test sees what it read. */
const spiedSlot = () => {
  const { helpers, before } = tableAccessSlot();
  const spy =
    "var spied = GlideRecord.prototype, realQuery = spied.query, realFlow = spied.setWorkflow; spied.setWorkflow = function (on) { PRINT('READ workflow ' + on); return realFlow.call(this, on); }; spied.query = function () { PRINT('READ query ' + this.getTableName()); return realQuery.apply(this, arguments); };";
  return { helpers, before: [`${spy} try { ${before.join(" ")} } finally { spied.query = realQuery; spied.setWorkflow = realFlow; }`] };
};
const readsOf = (out) => (out.logs ?? []).filter((line) => line.includes("READ "));

test("the read turns workflow off before its one query per table", async () => {
  const { out } = await post(instanceWith(), "insert", undefined, undefined, spiedSlot);
  assert.equal(out.precondition.kind, "table-access");
  assert.deepEqual(
    readsOf(out).map((line) => line.replace(/^.*READ /, "")),
    ["workflow false", "query sys_db_object"],
  );
});

test("Accessible from alone: package_private with every Can on is refused for reach, on both sides", async () => {
  const own = () => instanceWith(ALL, (row) => (row.access = "package_private"));
  const [fact] = facts(own(), [TABLE]);
  assert.deepEqual([fact.reach, fact.create, fact.update, fact.delete], [false, true, true, true]);
  for (const op of ["insert", "update", "remove"]) {
    const { out, writes } = await post(own(), op);
    assert.deepEqual([out.ran, out.precondition?.kind, writes], ["no", "table-access", 0], op);
    assert.deepEqual(out.precondition.detail.grants, [{ table: TABLE, permission: "reach" }], op);
    assert.deepEqual(tableAccessRefusal(tableNeeds([{ op, table: TABLE }]), [fact]).grants, out.precondition.detail.grants, op);
  }
});

test("needs that are missing, empty or malformed, or without reach, get the same refusal on both sides, before any read", async () => {
  const good = { table: TABLE, needs: ["reach", "create"] };
  // Facts that grant everything, so only the list can refuse.
  const granted = [
    { table: TABLE, global: false, scope: ID, reach: true, create: true, update: true, delete: true },
    { table: "incident", global: true },
  ];
  for (const list of [
    NO_LIST,
    null,
    {},
    "",
    "x",
    [],
    { 0: good, length: 1 },
    [null],
    [5],
    [good, null],
    [{ table: TABLE }],
    [{ table: TABLE, needs: [] }],
    [{ table: TABLE, needs: "reach" }],
    [{ table: TABLE, needs: { 0: "reach", length: 1 } }],
    [{ table: 7, needs: ["reach"] }],
    [{ table: TABLE, needs: ["reach", "read"] }],
    [{ table: TABLE, needs: ["create"] }],
    [good, { table: "incident", needs: ["update"] }],
    [{ table: "incident", needs: [["reach"], "update"] }],
    [{ table: "incident", needs: ["reach", ["update"]] }],
    Array(TABLE_ACCESS_MAX + 1).fill({ table: "incident", needs: ["reach"] }),
  ]) {
    const label = String(JSON.stringify(list)).slice(0, 80);
    const { out, writes } = await post(instanceWith(ALL), "insert", list, undefined, spiedSlot);
    assert.deepEqual([out.ran, out.precondition?.kind, writes, readsOf(out)], ["no", "table-access", 0, []], label);
    const { message, detail } = out.precondition;
    assert.match(message, /without a readable list/);
    assert.deepEqual(detail, { grants: [], next: TABLE_ACCESS_UNREADABLE_NEXT }, label);
    assert.deepEqual(tableAccessRefusal(list === NO_LIST ? undefined : list, granted), { kind: "table-access", message, ...detail }, label);
  }
  assert.match(TABLE_ACCESS_UNREADABLE_NEXT, /fault in how the CLI called its own check.*nothing to grant/);
  // At the bound the list is read.
  assert.equal(tableAccessRefusal(Array(TABLE_ACCESS_MAX).fill({ table: "incident", needs: ["reach"] }), granted), null);
  // Names no table can have: refused as not granted.
  const { out } = await post(instanceWith(ALL), "insert", [{ table: "a^NQb", needs: ["reach"] }]);
  assert.deepEqual(out.precondition.detail.grants, [{ table: "a^NQb", permission: "reach" }]);
});

test("two tables: only the one without the grant is named", async () => {
  const needs = tableNeeds([
    { op: "insert", table: "x_acme_story_item" },
    { op: "insert", table: "incident" },
    { op: "insert", table: TABLE },
    { op: "remove", table: TABLE },
  ]);
  const { out } = await post(instanceWith({ read: true, create: true }), "insert", needs);
  assert.deepEqual(out.precondition.detail.grants, [{ table: TABLE, permission: "delete" }]);
});

test("the platform's names are marked as not verified on an instance", () => {
  assert.equal(TABLE_ACCESS_FIELDS.verified, false);
});
