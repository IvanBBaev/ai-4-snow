// B-946: the parts of the never list's rows about rights and credentials that the rows × places
// tests (never-list-places.mjs) do not hold: the instance's field types and hierarchy from the run's
// knowledge, what the analysis hands before(), the key-management operations each reader reads, and
// the words a refusal gives.
import { judgeScript } from "../build/analyzer/verdict.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeScript } from "../build/analyzer/index.js";
import { neverKnowledgePlace, neverNamespaceHit, neverOperationWord, neverTableHits, neverTyped, NEVER_LIST } from "../build/never/index.js";
import { ReferenceWrites } from "../build/analyzer/rules/reference-writes.js";
import { newNonce, parseOutput, wrapScript } from "../build/protocol.js";
import { createRuntime } from "../eval/fake-glide/index.mjs";
import { RHINO, VAULT, judge } from "./never-list-places.mjs";
import { assertCostRatio, assertLinear } from "./support/timing.mjs";

const WRITE = { write: true, reason: "approved", force: true };
const never = (verdict) => [...new Set(verdict.findings.filter((f) => f.never).map((f) => f.rule))].sort();

/** A knowledge build of `rows`: table → [parent, { field: type }]. */
const tree = (rows) => ({
  hasTable: (name) => Object.hasOwn(rows, name),
  table: (name) => (rows[name] ? { parent: rows[name][0] } : undefined),
  fields: (name) => Object.entries(rows[name][1]).map(([field, type]) => ({ field, type })),
  ancestors(name) {
    const out = [];
    for (let at = name; at; at = rows[at][0]) out.push(at);
    return out;
  },
  descendants: (name) => Object.keys(rows).filter((child) => child !== name && tree(rows).ancestors(child).includes(name)),
});

test("a table's fields of a password type are the knowledge's, in any case; a table it does not hold, or whose fields it cannot read, has none", () => {
  const rows = { x_acme_vault: ["", { name: "string", U_Pin: "Password", u_token: "password2" }], incident: ["", { state: "integer" }] };
  const typed = neverTyped(tree(rows));
  assert.deepEqual(
    typed(" X_Acme_Vault ").map((hit) => [hit.row.rule, hit.matcher.id, hit.matcher.tables, hit.matcher.fields, hit.matcher.ops]),
    [["NEVER-CREDENTIAL", "credential-field-types", ["x_acme_vault"], ["u_pin", "u_token"], ["insert", "update"]]],
  );
  for (const table of ["incident", "x_acme_other"]) assert.deepEqual(typed(table), [], table);
  const unreadable = {
    ...tree(rows),
    fields: () => {
      throw new Error("EIO");
    },
  };
  assert.deepEqual(neverTyped(unreadable)("x_acme_vault"), []);
  assert.equal(neverTyped({ ...tree(rows), fields: undefined }), undefined);
});

test("a table that extends discovery_credentials or sys_user is the list's by the knowledge, and by its own name alone without it", () => {
  const place = neverKnowledgePlace(
    tree({
      discovery_credentials: ["", {}],
      x_acme_credentials: ["discovery_credentials", {}],
      sys_user: ["", {}],
      x_acme_contact: ["sys_user", {}],
      incident: ["", {}],
    }),
  );
  const ids = (table, op, at) => neverTableHits(table, op, at).map((hit) => hit.matcher.id);
  assert.deepEqual(ids("x_acme_credentials", "insert", place), ["credential-discovery"]);
  assert.deepEqual(ids("x_acme_credentials", "delete", place), []);
  assert.deepEqual(ids("x_acme_credentials", "insert"), []);
  assert.ok(
    ids("x_acme_contact", "update", place).includes("credential-user-password") && ids("x_acme_contact", "update", place).includes("grant-roles-field"),
  );
  assert.deepEqual(ids("incident", "update", place), []);
});

test("the analysis hands before() the password fields a run may set, by the knowledge; before() refuses the run on its own", () => {
  const targetsOf = (set) => judge(`var v = new GlideRecord('${VAULT}');\nv.initialize();\n${set}\nv.insert();\nreturn 1;`, WRITE).writeTargets;
  const run = (targets) => {
    const runtime = createRuntime();
    const nonce = newNonce();
    const body = "var gr = new GlideRecord('incident');\ngr.initialize();\nreturn gr.insert() ? 'ran' : 'no';";
    return { out: parseOutput(runtime.run(wrapScript(body, nonce, {}, undefined, { write: true, targets })).output, nonce), writes: runtime.writes };
  };
  for (const [set, fields] of [
    ["v.u_token = 'kgfix';", ["u_token"]],
    ["v.setValue(kgfixField, 'x');", ["u_pin", "u_token"]],
  ]) {
    const targets = targetsOf(set);
    assert.deepEqual(targets.tables[0].secretFields, fields, set);
    const { out, writes } = run(targets);
    assert.deepEqual([out.refusal?.kind, out.refusal?.detail.row, writes], ["never", "NEVER-CREDENTIAL", []], set);
  }
  const plain = targetsOf("v.name = 'kgfix';");
  assert.equal(plain.tables[0].secretFields, undefined);
  assert.equal(run(plain).out.result, "ran");
});

test("a known gap: a record of a table with a password field, handed whole to code the analyzer does not see, keeps the script-include limit", () => {
  const verdict = judge(`var v = new GlideRecord('${VAULT}');\nv.initialize();\nkgfixLib.kgfixUse(v);`, { write: true, reason: "approved" });
  assert.deepEqual(never(verdict), []);
  // The write that the script itself makes is refused, whatever such code set.
  assert.deepEqual(never(judge(`var v = new GlideRecord('${VAULT}');\nv.initialize();\nkgfixLib.kgfixUse(v);\nv.insert();`, WRITE)), ["NEVER-CREDENTIAL"]);
});

test("an operation of the key-management namespace is refused where its name holds decrypt or unwrap, or cannot be read; an encryption, on both paths, is not", () => {
  const matcher = NEVER_LIST.rows.flatMap((row) => row.match).find((m) => m.id === "decrypt-key-management");
  assert.equal(neverNamespaceHit(" SN_KMF_NS ").matcher, matcher);
  assert.equal(neverNamespaceHit("sn_kmf"), undefined);
  assert.deepEqual(
    ["SYMMETRIC_DECRYPTION", "ASYMMETRIC_UNWRAPPING", "SYMMETRIC_ENCRYPTION", ""].map((name) => neverOperationWord(matcher, name)),
    ["decrypt", "unwrap", undefined, undefined],
  );
  const make = (name) => `return new sn_kmf_ns.KMFCryptoOperation('x_acme.key', ${name}).doOperation('kgfix');`;
  const choice = "var n = 'SYMMETRIC_ENCRYPTION';\nif (kgfixBack) n = 'SYMMETRIC_DECRYPTION';\n";
  for (const [script, refused] of [
    [make("'SYMMETRIC_ENCRYPTION'"), false],
    [make("'SYMMETRIC_DECRYPTION'"), true],
    [make("A4S.params.kgfixOperation"), true],
    [`${choice}${make("n")}`, true],
    ["return new sn_kmf_ns.KMFCryptoOperation('x_acme.key').doOperation('kgfix');", true],
    ["return new sn_kmf_ns.KMFCryptoOperation(...kgfixArguments).doOperation('kgfix');", true],
    ["var list = [sn_kmf_ns.KMFCryptoOperation];\nreturn new list[0]('x_acme.key', 'SYMMETRIC_ENCRYPTION');", true],
  ]) {
    for (const path of ["", RHINO]) assert.equal(never(judge(path + script, WRITE)).includes("NEVER-DECRYPT"), refused, path + script);
  }
});

test("the refusal names the calls and says a person does it in the instance's UI, and no flag", () => {
  const next = (script) => judge(script).next;
  const ui =
    "A person grants roles and groups, impersonates a user and sets passwords and credentials in the instance's UI; no script does, and none decrypts a value.";
  assert.equal(
    next("var g = new GlideRecord('sys_user_has_role');\ng.initialize();\ng.insert();"),
    `Remove the writes NEVER-GRANT found; if such a change is needed, a person makes it in the instance. ${ui} NEVER-GRANT is on ai-4-snow's never list (version 10). No flag unlocks this. Tell the user.`,
  );
  assert.match(
    next("gs.getSession().impersonate('kgfix1');"),
    /^Remove the writes and calls NEVER-IMPERSONATE found; .*no script does.*No flag unlocks this\./,
  );
  assert.match(next("return new GlideEncrypter().decrypt('kgfix');"), /^Remove the writes and calls NEVER-DECRYPT found; /);
});

/** A build with references: `u_ref` of incident to `target`, with the fields each test names. */
const referring = (target, rows) => {
  const all = { incident: ["", { u_ref: "reference", u_note: "string" }], ...rows };
  const base = tree(all);
  return {
    ...base,
    field: (table, name) =>
      all[table]?.[1][name] ? { type: all[table][1][name], reference: table === "incident" && name === "u_ref" ? target : "" } : undefined,
  };
};
const rowsOf = (script, schema, stale) => {
  const sink = {};
  const place = neverKnowledgePlace(schema, stale);
  const writes = new ReferenceWrites(place);
  writes.set([{ kind: "GR", class: "GlideRecord", table: "incident" }], script);
  writes.site({ position: { line: 1, column: 1 }, what: "g.updateWithReferences()", tables: ["incident"] });
  return Object.assign(sink, writes.judge()[0]);
};

test("a field set through a reference is judged by the table the knowledge resolves, and by its name where it resolves none (B-946 review round 1)", () => {
  const vault = referring("x_acme_vault", { x_acme_vault: ["", { u_token: "password2", roles: "string" }] });
  assert.deepEqual(
    [...rowsOf("u_ref.u_token", vault).tables].map(([table, fields]) => [table, [...fields]]),
    [["x_acme_vault", ["u_token"]]],
  );
  // `roles` of a table the knowledge knows to be another is no grant.
  assert.deepEqual(rowsOf("u_ref.roles", vault).open, []);
  assert.deepEqual(
    rowsOf("u_ref.roles", undefined).open.map(({ hit, fields }) => [hit.row.rule, fields]),
    [["NEVER-GRANT", ["roles"]]],
  );
  // A field that is no reference, or that the build does not hold, resolves nothing.
  for (const name of ["u_note.roles", "u_other.roles"]) assert.equal(rowsOf(name, vault).open.length, 1, name);
  assert.deepEqual(rowsOf("roles", undefined), {});
});

test("a listed field's name counts where the knowledge is stale or lacks the referenced table or the field (B-946 review round 2)", () => {
  const grants = (schema, stale) => (rowsOf("u_ref.roles", schema, stale).open ?? []).map(({ hit }) => hit.row.rule);
  const held = referring("x_acme_vault", { x_acme_vault: ["", { roles: "string" }] });
  assert.deepEqual(grants(held), []);
  assert.deepEqual(grants(held, true), ["NEVER-GRANT"], "stale");
  assert.deepEqual(grants(referring("x_acme_vault", { x_acme_vault: ["", { u_token: "string" }] })), ["NEVER-GRANT"], "no such field");
  assert.deepEqual(grants(referring("x_acme_gone", {})), ["NEVER-GRANT"], "no such table");
  // A field no row names, and one whose name is not read on a table the build holds, are the table's to judge.
  assert.deepEqual(rowsOf("u_ref.u_note", referring("x_acme_gone", {}), true).open, []);
  const script = (set) => `var g = new GlideRecord('incident');\nif (g.get('sys_id', 'kgfix1')) {\n  ${set}\n  g.updateWithReferences();\n}`;
  for (const set of ["g.u_vault.user_password = 'x';", "g.setValue('u_vault.user_password', 'x');", "g.getElement('u_vault.user_password').setValue('x');"])
    assert.deepEqual(never(judge(script(set), WRITE)), ["NEVER-CREDENTIAL"], set);
});

test("a flag that a password needs a reset is no credential on a referenced record, on both paths (B-946 review round 2)", () => {
  const script = (field) =>
    `var g = new GlideRecord('incident');\nif (g.get('sys_id', 'kgfix1')) {\n  g.caller_id.${field} = true;\n  g.updateWithReferences();\n}`;
  for (const path of ["", RHINO])
    for (const [field, expected] of [
      ["password_needs_reset", []],
      ["u_password_needs_reset", ["NEVER-CREDENTIAL"]],
    ])
      assert.deepEqual(
        never(judgeScript(path + script(field), { flags: { allow: [], ...WRITE }, context: { protected: false }, all: true })),
        expected,
        path + field,
      );
});

test("an unparsed script's object keys are fields it may set on a referenced record (B-946 review round 2)", () => {
  const fields = (text) => never(judge(`${RHINO}var g = new GlideRecord('incident');\n${text}\ng.updateWithReferences();`, WRITE));
  for (const text of [
    "Object.assign(g.caller_id, { user_password: 'x' });",
    "Object.assign(g.caller_id, { phone: '1', user_password : 'x' });",
    "Object.assign(g.caller_id, { user_password });",
    "Object.assign(g.caller_id, { phone, user_password, email });",
    "Object.assign(g.caller_id, { get user_password() { return 'x'; } });",
    "Object.assign(g.caller_id, { [kgfixField]: 'x' });",
  ])
    assert.ok(fields(text).includes("NEVER-CREDENTIAL"), text);
  for (const text of [
    "Object.assign(g.caller_id, { phone: '1', email });",
    "Object.assign(g.caller_id, { ['phone']: '1' });",
    "kgfixLib.log(a, user_password, b);",
  ])
    assert.deepEqual(fields(text), [], text);
});

test("the keys of JSON text in an unparsed script are fields it may set on a referenced record (B-946 review round 3)", () => {
  const rules = (text) =>
    never(judge(`${RHINO}var g = new GlideRecord('incident');\nObject.assign(g.caller_id, JSON.parse(${text}));\ng.updateWithReferences();`, WRITE));
  for (const text of [`'{"user_password":"x"}'`, `'{"phone": "1", "user_password" : "x"}'`, `'{"user_' + 'password":"x"}'`, `'{"user\\\\u005fpassword":"x"}'`])
    assert.ok(rules(text).includes("NEVER-CREDENTIAL"), text);
  // Encoded twice, and a name written in escapes alone, however long (review round 4).
  const escaped = [..."mfa_secret_of_the_record_named_by_this_reference_password"].map((c) => `\\\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
  for (const text of [`'{\\\\"user_password\\\\":\\\\"x\\\\"}'`, `'{"a":"{\\\\"user_password\\\\" : 1}"}'`, `'{"${escaped}":"x"}'`])
    assert.ok(rules(text).includes("NEVER-CREDENTIAL"), text);
  assert.deepEqual(rules(`'{"phone":"user_password is set elsewhere"}'`), []);
});

test("a global variable that holds an operation's name is used where the global object may give it back (B-946 review round 3)", () => {
  const held = "var px = 'SYMMETRIC_DECRYPTION';\ngs.info(px);\n";
  const run = (value) => `${held}sn_kmf_ns.KMFCryptoModule.open('m').run(${value}, 'x');`;
  for (const [script, refused] of [
    [run("this['p' + 'x']"), true],
    [run("global['p' + 'x']"), true],
    [run("this[`p${'x'}`]"), true],
    [run("this[gs.getProperty('x_acme.kgfix')]"), true],
    [run("Reflect.get(this, kgfixKey)"), true],
    [`var G = global;\n${run("G[kgfixKey]")}`, true],
    [run("'SYMMETRIC_ENCRYPTION'"), false],
    [run("this.kgfixOther"), false],
    [run("kgfixMap[kgfixKey]"), false],
    [`if (typeof global !== 'undefined') gs.info('y');\n${run("'SYMMETRIC_ENCRYPTION'")}`, false],
  ])
    assert.equal(never(judge(script, WRITE)).includes("NEVER-DECRYPT"), refused, script);
});

test("the namespace's name in a variable that is only data, or compared with a record's field, is no use of it (B-946 review round 2)", () => {
  const scope = "var g = new GlideRecord('sys_scope');\ng.setLimit(1);\n";
  const held = `var s = 'sn_kmf_ns';\n${scope}g.addQuery('scope', s);\ng.query();\n`;
  for (const [script, refused] of [
    [`${held}gs.info(s);`, false],
    [`var s = 'sn_kmf_ns';\n${scope}g.addQuery('scope', 'IN', [s, 'x_acme']);\ng.query();`, false],
    [`${scope}g.query();\nwhile (g.next()) if (g.scope == 'sn_kmf_ns') gs.info(1);`, false],
    [`${scope}g.query();\nwhile (g.next()) if ('sn_kmf_ns' !== g.getValue('scope')) gs.info(1);`, false],
    [`${scope}if (g.get('scope', 'sn_kmf_ns')) gs.info(1);`, false],
    [`var p = new GlidePluginManager();\ngs.info(p.isActive('sn_kmf_ns'));`, false],
    [`${held}var k = global[s];`, true],
    [`${held}kgfixLib.open(s);`, true],
    [`${held}var t = s;`, true],
    [`${held}var k = this['s'];`, true],
    [`${held}s = 'x';\nvar k = global[s];`, true],
    ["for (var k in global) if (k === 'sn_kmf_ns') gs.info(typeof global[k]);", true],
    ["var n = gs.getProperty('x_acme.kgfix', 'sn_kmf_ns');\ngs.info(typeof global[n]);", true],
  ])
    assert.equal(never(judge(script, WRITE)).includes("NEVER-DECRYPT"), refused, script);
});

test("with the knowledge, the referenced records are write targets: the analyzer and before() each refuse a listed one (B-946 review round 1)", () => {
  const script = (set) =>
    `var g = new GlideRecord('incident');\nif (g.get('sys_id', 'kgfix1')) {\n  ${set}\n  g.updateWithReferences();\n}\nreturn '${VAULT}';`;
  for (const [set, rule] of [
    ["g.u_vault.u_token = 'x';", "NEVER-CREDENTIAL"],
    ["g.setValue('u_vault.u_pin', 'x');", "NEVER-CREDENTIAL"],
    ["g.u_vault[kgfixField] = 'x';", "NEVER-CREDENTIAL"],
    ["g.u_member.role = 'x';", "NEVER-GRANT"],
  ]) {
    const verdict = judge(script(set), WRITE);
    // A membership reached so is chosen by no key the analyzer reads either (FIX-273).
    assert.deepEqual(never(verdict), rule === "NEVER-GRANT" ? ["NEVER-CONTROL", rule] : [rule], set);
    const runtime = createRuntime();
    const nonce = newNonce();
    const out = parseOutput(runtime.run(wrapScript("return 1;", nonce, {}, undefined, { write: true, targets: verdict.writeTargets })).output, nonce);
    assert.deepEqual([out.refusal?.kind, out.refusal?.detail.row], ["never", rule], set);
  }
  const plain = judge(script("g.u_vault.name = 'x';"), WRITE);
  assert.deepEqual(never(plain), []);
  assert.deepEqual(
    plain.writeTargets.tables.map((t) => t.table),
    ["incident", VAULT],
  );
});

test("the namespace's name, or an operation's, as data is no use of it; as a key, by reflection or handed on, it is, on both paths (B-946 review round 1)", () => {
  const used = "typeof sn_kmf_ns;\n";
  for (const [script, refused] of [
    ["var s = new GlideRecord('sys_scope');\ns.addQuery('scope', 'sn_kmf_ns');\ns.setLimit(1);\ns.query();\nreturn s.hasNext();", false],
    ["var s = new GlideRecord('sys_scope');\ns.addQuery('scope', '=', 'sn_kmf_ns');\ns.query();\nreturn s.hasNext();", false],
    ["return new GlidePluginManager().isActive('sn_kmf_ns');", false],
    ["gs.info('sn_kmf_ns');", false],
    [`${used}gs.info('SYMMETRIC_DECRYPTION');`, false],
    ["return Reflect.get(this, 'sn_kmf_ns');", true],
    ["return this['sn_kmf_ns'];", true],
    ["return kgfixLib.get('sn_kmf_ns');", true],
    ["return new sn_kmf_ns.KMFCryptoModule('SYMMETRIC_DECRYPTION').run('x');", true],
    ["return sn_kmf_ns.KMFCryptoModule.open('m').run('SYMMETRIC_DECRYPTION', 'x');", true],
    ["var o = new sn_kmf_ns.KMFCryptoOperation('m', 'SYMMETRIC_ENCRYPTION');\no.kgfixSet('SYMMETRIC_DECRYPTION');", true],
    ["return 'SYMMETRIC_DECRYPTION';", false],
  ])
    for (const path of ["", RHINO]) assert.equal(never(judge(path + script, WRITE)).includes("NEVER-DECRYPT"), refused, path + script);
});

test("a long concatenation beside the namespace costs what it costs without it, on both paths (B-946 review round 1)", () => {
  const joined = (name) => `if (typeof ${name} !== 'undefined') gs.info('y');\ngs.info(${Array.from({ length: 600 }, (_, i) => `'line ${i}'`).join(" + ")});`;
  for (const path of ["", RHINO])
    assertCostRatio(
      () => analyzeScript(path + joined("kgfix_ns")),
      () => analyzeScript(path + joined("sn_kmf_ns")),
      3,
      `600 joined literals beside the namespace ${path && "on the scan"}`,
    );
});

test("the namespace's operations and the fields set through references are read at a cost linear in their number (B-946 review round 1)", () => {
  const list = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join("\n");
  const operations = (n) => list(n, (i) => `gs.info(new sn_kmf_ns.KMFCryptoOperation('m${i}', 'SYMMETRIC_ENCRYPTION').doOperation('x'));`);
  const references = (n) => `var g = new GlideRecord('incident');\n${list(n, (i) => `g.caller_id.u_f${i} = '${i}';\ng.updateWithReferences();`)}`;
  const keys = (n) => `${references(1)}\nvar o = {${list(n, (i) => `k${i}: 1, [a${i}]: 2,`)}};`;
  const held = (n) => list(n, (i) => `var v${i} = 'sn_kmf_ns';\ngs.info(v${i} + this.a);`);
  const json = (n) => `${references(1)}\nvar o = '{${Array.from({ length: n }, (_, i) => `"k${i}": "a"`).join(", ")}}';`;
  // Sizes far apart: quadratic work is eight times over the bound, a busy machine's noise well under it.
  // Encoded twice: each quote stands after a backslash (review round 4).
  const encoded = (n) => `${references(1)}\nvar o = '${'{\\\\"k\\\\":\\\\"a\\\\"}'.repeat(4 * n)}';`;
  // Runs a reader of keys may read again from each quote or character.
  const runs = (n) =>
    `${references(1)}\nvar o = ['${"\\\\".repeat(8 * n)}', '${'"'.repeat(8 * n)}', '${`"a"${" ".repeat(8)}`.repeat(n)}', '"a"${"\\\\".repeat(8 * n)}', '"a"${" ".repeat(8 * n)}'];`;
  for (const [what, input] of Object.entries({ operations, references, keys, held, json, encoded, runs }))
    for (const path of ["", RHINO]) assertLinear(analyzeScript, (n) => path + input(n), [100, 3_200], 4, `${what} ${path && "on the scan"}`);
});
