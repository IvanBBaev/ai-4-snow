// B-260: `--allow RULE[:table]`. The parser, the policy per rule and table, and `next`: what it
// names is what unlocks the script, on every shape of table (known, unknown, both, no name at all).
import { test } from "node:test";
import assert from "node:assert/strict";
import { allowTableOf, parseAllow } from "../../build/analyzer/policy/allow.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { neverRules } from "../../build/never/index.js";

const RULE = "WRITE-SECURITY-TABLE";
const ACL = `${RULE}:sys_security_acl`;
const ROLE = `${RULE}:sys_user_role`;
const FRAME = { id: "x_acme_frame_0001", neverVersion: 1 };

const update = (table, name = "a") =>
  `var ${name} = new GlideRecord(${table});\nif (${name}.get('abc')) { ${name}.setValue('description', 'x'); ${name}.update(); }\n`;
const TWO_TABLES = `${update("'sys_security_acl'")}${update("'sys_user_role'", "b")}return 1;`;

/** Deletes the rows of the table the run's `--file t` names, which the analyzer cannot resolve. */
const PARAM_LOOP = "var c = new GlideRecord(A4S.params.t);\nc.addQuery('active', false);\nc.query();\nwhile (c.next()) c.deleteRecord();\n";

const judge = (script, allow = [], { context = {}, flags = {} } = {}) =>
  judgeScript(script, {
    flags: { write: true, reason: "asked for", force: false, allowProtected: false, allow, ...flags },
    context: { protected: false, ...context },
    files: { t: "x_acme_request" },
    includeInfo: true,
  });
const blockedOf = (v) => v.findings.filter((f) => f.action === "block").map((f) => f.unlock ?? f.rule);
const unusedOf = (v) => v.findings.filter((f) => f.rule === "META-UNUSED-ALLOW").map((f) => f.action);
/** The `--allow` values a `next` names, in its order. */
const allowsIn = (next) => [...next.matchAll(/--allow (\S+)/g)].map((m) => m[1].replace(/[.,;]$/, ""));

// --- The parser ---------------------------------------------------------------------------

test("parseAllow reads one rule, or one rule and one table, and nothing else", () => {
  assert.deepEqual(parseAllow(RULE), { ok: true, entry: { rule: RULE, key: RULE } });
  assert.deepEqual(parseAllow(ACL), { ok: true, entry: { rule: RULE, qualifier: "sys_security_acl", key: ACL } });
  for (const [value, error] of [
    ["", /^not a rule ID/],
    [":", /^not a rule ID/],
    [":sys_user", /^not a rule ID/],
    ["*", /^not a rule ID/],
    ["WRITE", /^not a rule ID/],
    ["write-security-table", /^not a rule ID/],
    [` ${RULE}`, /^not a rule ID/],
    [`${RULE} `, /^not a rule ID/],
    [`${RULE}\n`, /^not a rule ID/],
    [`${RULE} :sys_user`, /^not a rule ID/],
    [`${RULE}:`, /^not a table name/],
    [`${RULE}: sys_user`, /^not a table name/],
    [`${RULE}:sys_user `, /^not a table name/],
    [`${RULE}:sys_user\n`, /^not a table name/],
    [`${RULE}:SYS_USER`, /^not a table name/],
    [`${RULE}:sys_user:sys_group`, /^not a table name/],
    [`${RULE}:*`, /^not a table name/],
    [`${RULE}:${"a".repeat(81)}`, /^not a table name/],
    [`${RULE},SIDE-EVENT`, /^one rule for each --allow/],
    [`${RULE}:sys_user,sys_group`, /^one rule for each --allow/],
  ]) {
    const parsed = parseAllow(value);
    assert.equal(parsed.ok, false, JSON.stringify(value));
    assert.match(parsed.error, error, JSON.stringify(value));
  }
});

test("parseAllow with qualifiedOnly refuses a bare rule and takes the same rule with a table", () => {
  const bare = parseAllow(RULE, { qualifiedOnly: true });
  assert.equal(bare.ok, false);
  assert.match(bare.error, /^name the table too, as <RULE>:<table>/);
  assert.deepEqual(parseAllow(ACL, { qualifiedOnly: true }), parseAllow(ACL));
  assert.equal(parseAllow(`${RULE}:`, { qualifiedOnly: true }).ok, false);
});

test("a finding's table is named trimmed and in lower case, and a text that is no name has no entry", () => {
  assert.equal(allowTableOf(" Sys_User "), "sys_user");
  for (const table of ["", " ", "a b", "a,b", "a:b", "sys-user", "таблица"]) assert.equal(allowTableOf(table), undefined, table);
});

// --- One approval for each rule and table ---------------------------------------------------

test("a script that writes two tables under one rule needs both approvals; a bare one unlocks neither and warns", () => {
  for (const [allow, blocked, unused] of [
    [[], [`--allow ${ACL}`, `--allow ${ROLE}`], []],
    [[RULE], [`--allow ${ACL}`, `--allow ${ROLE}`], ["warn"]],
    [[ACL], [`--allow ${ROLE}`], []],
    [[ROLE], [`--allow ${ACL}`], []],
    [[ACL, RULE], [`--allow ${ROLE}`], ["warn"]],
    [[`${RULE}:sys_user`], [`--allow ${ACL}`, `--allow ${ROLE}`], ["info"]],
    [[ACL, ROLE], [], []],
    [[ROLE, ACL], [], []],
  ]) {
    const v = judge(TWO_TABLES, allow);
    const label = allow.join(" ");
    assert.deepEqual(blockedOf(v).sort(), blocked, label);
    assert.equal(v.decision, blocked.length ? "block" : "warn", label);
    assert.deepEqual(unusedOf(v), unused, label);
    // `next` names what is still missing.
    if (blocked.length) for (const flag of blocked) assert.ok(v.next.includes(flag), `${label}: ${v.next}`);
  }
});

test("--force, a comment and --write change nothing for a table that is not approved", () => {
  const commented = `// ai4snow-disable-file ${RULE} -- approved\n${TWO_TABLES}`;
  for (const script of [TWO_TABLES, commented])
    for (const force of [false, true]) assert.equal(judge(script, [RULE, ACL], { flags: { force } }).decision, "block");
});

test("a table is one approval however the script writes its name", () => {
  const v = judge(`${update("'Sys_User_Role'")}${update("' sys_user_role'", "b")}return 1;`, [ROLE]);
  assert.deepEqual(blockedOf(v), []);
});

test("one rule over known and unknown tables needs each known table and the bare form", () => {
  const found = (table) => ({ rule: RULE, action: "block", resolve: "approve", line: 1, column: 1, message: "m", ...(table === undefined ? {} : { table }) });
  const decide = (allow) =>
    decidePrerun({
      findings: [found("sys_user_role"), found(undefined), found("sys_security_acl")],
      flags: { write: true, reason: "asked for", force: false, allowProtected: false, allow },
      context: { protected: false },
      rules: RULE_CATALOG,
    });
  const entries = [RULE, ACL, ROLE];
  // Every subset: exactly what is not named stays blocked.
  for (let set = 0; set < 8; set++) {
    const allow = entries.filter((_, i) => set & (1 << i));
    const v = decide(allow);
    const left = entries.filter((entry) => !allow.includes(entry)).map((entry) => `--allow ${entry}`);
    assert.deepEqual(blockedOf(v).sort(), left, allow.join(" "));
    assert.equal(v.decision, left.length ? "block" : "warn", allow.join(" "));
    // The table nobody knows was let through on the user's word, and says so.
    if (allow.includes(RULE)) assert.equal(v.findings.find((f) => f.rule === RULE && f.table === undefined).action, "warn");
  }
});

test("a script the parser cannot read is judged for each table too", () => {
  const v = judge(`${TWO_TABLES}\nvar = ;`, [ACL]);
  assert.deepEqual(
    v.findings
      .filter((f) => f.rule === RULE)
      .map((f) => [f.table, f.action])
      .sort(),
    [
      ["sys_security_acl", "info"],
      ["sys_user_role", "block"],
    ],
  );
});

test("the flags `next` names unlock the script, sorted and each once", () => {
  for (const [name, script] of Object.entries({
    "two tables": TWO_TABLES,
    "two tables, other order": `${update("'sys_user_role'", "b")}${update("'sys_security_acl'")}return 1;`,
    "known and unknown": `${update("'sys_script_include'")}${PARAM_LOOP}return 1;`,
    "one table twice": `${update("'sys_user_role'")}${update("'sys_user_role'", "b")}return 1;`,
    "rules with no table": "gs.setProperty('x_acme.on', 'true');\ngs.eventQueue('x_acme.done', null, '', '');\nreturn 1;",
  })) {
    const first = judge(script);
    assert.equal(first.decision, "block", name);
    const allows = allowsIn(first.next);
    assert.ok(allows.length > 0, `${name}: ${first.next}`);
    assert.deepEqual(allows, [...new Set(allows)].sort(), name);
    const again = judge(script, allows);
    assert.notEqual(again.decision, "block", `${name}: ${again.next}`);
    assert.notEqual(again.decision, "usage", name);
    assert.deepEqual(unusedOf(again), [], name);
  }
});

// --- One approval never covers another table's finding ----------------------------------------

/** A query of `table` in the variable `name`, on the text `query` gives. */
const query = (name, table, text) => `var ${name} = new GlideRecord('${table}');\n${name}.addEncodedQuery(${text});\n${name}.query();\n`;
const FIRST = query("a", "x_acme_one", "'x=javascript:new Foo().bar()'");
const QUERY = "EXEC-QUERY-SCRIPT";

test("an approved query on one table leaves a query script on another table blocked, however its text is built", () => {
  const named = `--allow ${QUERY}:x_acme_two`;
  for (const [form, script, left] of [
    ["a variable", `${FIRST}var q = 'x=javascript:';\nq += 'new Bar().go()';\n${query("b", "x_acme_two", "q")}`, named],
    ["a list", `${FIRST}var p = [];\np.push('x=javascript:');\np.push('new Bar().go()');\n${query("b", "x_acme_two", "p.join('')")}`, named],
    ["a member", `${FIRST}var o = {};\no.q = 'x=javascript:';\no.q += 'new Bar().go()';\n${query("b", "x_acme_two", "o.q")}`, `--allow ${QUERY}`],
    ["a member, same text", `${FIRST}var o = {};\no.q = 'x=javascript:';\no.q += 'new Foo().bar()';\n${query("b", "x_acme_two", "o.q")}`, `--allow ${QUERY}`],
    [
      "one string used twice",
      `var s = 'x=javascript:new Foo().bar()';\n${query("a", "x_acme_one", "s")}var o = {};\no.q = s;\n${query("b", "x_acme_two", "o.q")}`,
      `--allow ${QUERY}`,
    ],
    ["one variable used twice", `var s = 'x=javascript:new Foo().bar()';\n${query("a", "x_acme_one", "s")}${query("b", "x_acme_two", "s")}`, named],
    ["one line", `${FIRST.replaceAll("\n", " ")}${query("b", "x_acme_two", "'x=javascript:new Bar().go()'")}`.replaceAll("\n", " "), named],
  ]) {
    const first = `${QUERY}:x_acme_one`;
    const open = judge(`${script}\nreturn 1;`);
    for (const flag of [`--allow ${first}`, left]) assert.ok(blockedOf(open).includes(flag), `${form}: ${blockedOf(open)}`);
    assert.ok(allowsIn(open.next).includes(first) && allowsIn(open.next).includes(left.slice("--allow ".length)), `${form}: ${open.next}`);
    const half = judge(`${script}\nreturn 1;`, [first]);
    assert.equal(half.decision, "block", form);
    assert.ok(blockedOf(half).includes(left), `${form}: ${blockedOf(half)}`);
    assert.notEqual(judge(`${script}\nreturn 1;`, allowsIn(open.next)).decision, "block", form);
  }
});

test("a value whose every use is a query reported with its table gives no second finding", () => {
  for (const script of [
    query("a", "x_acme_one", "'x=javascript:new Foo().bar()'"),
    `var q = 'x=javascript:';\nq += 'new Foo().bar()';\n${query("a", "x_acme_one", "q")}`,
    `var q = 'x=javascript:new Foo().bar()';\n${query("a", "x_acme_one", "q")}${query("b", "x_acme_one", "q")}`,
  ])
    assert.deepEqual([...new Set(blockedOf(judge(`${script}return 1;`)))], [`--allow ${QUERY}:x_acme_one`], script);
});

test("each rule that names a table gives each table its own finding, and one approval leaves the other blocked", () => {
  const TWO = "var p = A4S.params.p;\nvar a = new GlideRecord(p ? 'x_acme_one' : 'x_acme_two');\n";
  for (const [name, rule, script, tables, lines] of [
    ["an unfiltered bulk write", "WRITE-UNFILTERED-BULK", `${TWO}a.deleteMultiple();\n`, ["x_acme_one", "x_acme_two"]],
    [
      "a credential read, two on one line",
      "DATA-CREDENTIAL-TABLE",
      "var a = new GlideRecord('sys_certificate'); var b = new GlideRecord('oauth_entity'); a.query(); b.query();\n",
      ["sys_certificate", "oauth_entity"],
      1,
    ],
    [
      "a table drop of a script the parser cannot read",
      "WRITE-SCHEMA",
      "var a = new TableUtils('x_acme_one');\nvar b = new TableUtils('x_acme_two');\na.drop();\nb.drop();\nvar = ;\n",
      ["x_acme_one", "x_acme_two"],
    ],
    [
      "one drop of either table, not parsed",
      "WRITE-SCHEMA",
      "var a = new TableUtils('x_acme_one');\nif (p) a = new TableUtils('x_acme_two');\na.drop();\nvar = ;\n",
      ["x_acme_one", "x_acme_two"],
      1,
    ],
  ]) {
    const entries = tables.map((table) => `${rule}:${table}`);
    const of = (v) => v.findings.filter((f) => f.rule === rule);
    const open = judge(`${script}return 1;`);
    assert.deepEqual(
      of(open)
        .map((f) => f.table)
        .sort(),
      [...tables].sort(),
      name,
    );
    if (lines) assert.equal(new Set(of(open).map((f) => f.line)).size, lines, name);
    entries.forEach((entry, i) => {
      const half = judge(`${script}return 1;`, [entry]);
      assert.equal(half.decision, "block", `${name}: ${entry}`);
      assert.deepEqual(
        of(half)
          .filter((f) => f.action === "block")
          .map((f) => f.unlock),
        [`--allow ${entries[1 - i]}`],
        name,
      );
    });
  }
});

test("in a script the parser cannot read, a drop on a known table does not answer for one on a table the scan cannot tell", () => {
  const known = "var a = new TableUtils('x_acme_one');\na.drop();";
  for (const script of [
    `${known}\nvar k = 'dropAnd' + 'Clean';\nt[k]();`,
    `${known} var k = 'dropAnd' + 'Clean'; t[k]();`,
    `${known}\nvar k = 'dr' + 'op';\nt[k]();`,
  ]) {
    const v = judge(`${script}\nvar = ;`, ["WRITE-SCHEMA:x_acme_one"]);
    assert.ok(blockedOf(v).includes("--allow WRITE-SCHEMA"), script);
  }
  assert.deepEqual(
    judge(`${known}\nvar = ;`)
      .findings.filter((f) => f.rule === "WRITE-SCHEMA")
      .map((f) => f.table),
    ["x_acme_one"],
  );
});

const decideOn = (findings, allow, context = {}) =>
  decidePrerun({
    findings,
    flags: { write: true, reason: "asked for", force: false, allowProtected: false, allow },
    context: { protected: false, ...context },
    rules: RULE_CATALOG,
  });

test("a bulk write whose filter names an unknown field needs an approval for each table it reaches", () => {
  const rule = "WRITE-UNVERIFIED-FILTER";
  const at = { line: 1, column: 1, message: "m", binding: 7, action: "block" };
  const findings = () => [
    { ...at, rule: "WRITE-BULK", resolve: "approve", tables: ["x_acme_one", "x_acme_two"] },
    { ...at, rule: "KB-UNKNOWN-FIELD", resolve: "fix" },
  ];
  const left = (allow) =>
    decideOn(findings(), allow)
      .findings.filter((f) => f.rule === rule && f.action === "block")
      .map((f) => f.unlock);
  const [one, two] = [`${rule}:x_acme_one`, `${rule}:x_acme_two`];
  assert.deepEqual(left([]), [`--allow ${one}`, `--allow ${two}`]);
  assert.deepEqual(left([one]), [`--allow ${two}`]);
  assert.deepEqual(left([two]), [`--allow ${one}`]);
  assert.deepEqual(left([rule]), [`--allow ${one}`, `--allow ${two}`]);
  assert.deepEqual(left([one, two]), []);
});

test("a table text that is no name, and in a frame a finding without a table, wait for no approval", () => {
  const found = (table) => ({
    rule: RULE,
    action: "block",
    resolve: "approve",
    line: 1,
    column: 1,
    message: "m",
    unlock: "x",
    ...(table === undefined ? {} : { table }),
  });
  for (const [findings, allow, context] of [
    [[found("x acme"), found("sys_user_role")], [RULE, ROLE], {}],
    [[found(undefined), found("sys_user_role")], [ROLE], { frame: FRAME }],
  ]) {
    const v = decideOn(findings, allow, context);
    assert.equal(v.decision, "block");
    const [first, second] = [findings[0], findings[1]].map((f) => v.findings.find((g) => g.table === f.table));
    assert.deepEqual([first.action, first.resolve, first.unlock], ["block", "none", undefined]);
    assert.equal(second.unlock, `--allow ${ROLE}`);
  }
});

// --- What no form unlocks -------------------------------------------------------------------

test("an entry given twice, unknown, misspelt or with a table its rule does not take is a usage error", () => {
  for (const [allow, why] of [
    [[ACL, ACL], /given twice/],
    [[RULE, RULE], /given twice/],
    [[`${RULE}:SYS_SECURITY_ACL`], /not a table name in lower case/],
    [[`${RULE}:`], /not a table name in lower case/],
    [["WRITE-SECURITY-TABLES"], /unknown rule ID/],
    [["WRITE-SECURITY-TABLES:sys_user_role"], /unknown rule ID/],
    [["WRITE-DML:incident"], /no --allow with a table unlocks a finding of this rule/],
    [[`${ACL},${ROLE}`], /one rule for each --allow/],
  ]) {
    const v = judge(TWO_TABLES, [ACL, ROLE].filter((entry) => !allow.includes(entry)).concat(allow));
    assert.equal(v.decision, "usage", allow.join(" "));
    assert.match(v.usage.join("\n"), why, allow.join(" "));
  }
});

test("a never entry stays refused with --allow of its rule, bare or with a table", () => {
  assert.ok(neverRules().size > 0);
  for (const rule of neverRules())
    for (const entry of [rule, `${rule}:sys_user`]) {
      const v = judge("return 1;", [entry]);
      assert.equal(v.decision, "usage", entry);
      assert.match(v.usage.join("\n"), /no flag unlocks it/, entry);
    }
});

test("a protected instance refuses the write with every approval given", () => {
  const context = { protected: true };
  const flags = { allowProtected: true };
  for (const allow of [[], [RULE], [ACL, ROLE]]) assert.equal(judge(TWO_TABLES, allow, { context, flags }).decision, "protected", allow.join(" "));
});

test("in a story frame a bare --allow is a usage error", () => {
  const v = judge(TWO_TABLES, [RULE], { context: { frame: FRAME } });
  assert.equal(v.decision, "usage");
  assert.match(v.usage.join("\n"), /name the table too/);
});
