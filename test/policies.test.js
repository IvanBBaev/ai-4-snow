// UI policies, data policies and ACLs in the knowledge and on the table card (B-636): the five
// datasets read from the fake instance, the `policies` part, its order and caps, and the same
// bytes from index.db as from the TSV files.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRuntime, loadSeed, scriptsPageAnswer } from "../eval/fake-glide/index.mjs";
import { aclTable, currentBuild, readMeta, readTsv, writeKnowledge } from "../build/knowledge/store.js";
import { cardKnowledge } from "../build/knowledge/pages/cache.js";
import { PART_TEXT_MAX, pageContext, TOKEN_BUDGETS } from "../build/knowledge/pages/core.js";
import { POLICY_CAPS, tablePolicies } from "../build/knowledge/pages/policies.js";
import { cardSourceHash, renderTablePages, tableCard } from "../build/knowledge/pages/table.js";
import { grepKnowledge } from "../build/knowledge/grep.js";
import { closeKnowledge, openKnowledge, sqliteStatus } from "../build/knowledge/index-db.js";
import { ancestry, loadKnowledge, tableView } from "../build/knowledge/view.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptsBackground } from "./support/fake-fetch.mjs";
import { plausible } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";

const FILES = ["ui_policies", "ui_policy_actions", "data_policies", "data_policy_rules", "acls"];

/** A profile over the fake instance with `change` applied to its seed. */
function fakeInstance(change = () => undefined) {
  const env = testEnv();
  writeInstance(env, "dev");
  const seed = structuredClone(loadSeed());
  change(seed.tables);
  const fake = fakeFetch(scriptsBackground(scriptsPageAnswer(createRuntime({ seed }))));
  return { env, cli: (...argv) => runCli([...argv, "-i", "dev"], { env, fetchImpl: fake.fetchImpl }) };
}

test("discover stores the five datasets, and kb table --part policies lists them", async () => {
  const { env, cli } = fakeInstance();
  const discovered = await cli("discover");
  assert.equal(discovered.exit, 0, discovered.stdout);
  for (const [i, count] of [1, 2, 1, 1, 2].entries()) assert.equal(discovered.json.counts[FILES[i]], count, FILES[i]);
  assert.doesNotMatch(discovered.json.warnings.join("\n"), /polic|acls/);

  const card = await cli("kb", "table", "x_acme_order");
  assert.match(
    card.stdout,
    /\n## Policies \(what they do: x_acme_order\.policies\.md\)\nUI policies 1 \(own 1, parents 0; active 1\) · data policies 1 \(own 1, parents 0; active 1\) · ACLs 2 \(own 2, parents 0; active 2\)\n\nParts: fields, policies · /,
  );
  const part = await cli("kb", "table", "x_acme_order", "--part", "policies");
  assert.equal(part.exit, 0, part.stdout);
  for (const expected of [
    /\n- 100 Cancelled order needs a reason \(x_acme_order\) · reversed when false · [0-9a-f]{32}\n {2}- u_approver: not mandatory, read-only\n {2}- u_reason: mandatory, visible\n/,
    /\n- Reason on import \(x_acme_order\) · [0-9a-f]{32}\n {2}- u_reason: mandatory\n/,
    /\n- read x_acme_order · admin overrides · [0-9a-f]{32}\n- write x_acme_order\.u_reason · [0-9a-f]{32}\n/,
  ])
    assert.match(part.stdout, expected);
  assert.match(
    (await cli("kb", "table", "x_acme_order", "--all")).stdout,
    /\nUI policies 1 \(own 1, parents 0; active 1\) · .* · ACLs 2 \(own 2, parents 0; active 2\): kb table x_acme_order --part policies\n/,
  );
  // The same part as a page, and a table without any has none.
  assert.equal((await cli("kb", "page", "tables/x_acme_order.policies")).exit, 0);
  const none = await cli("kb", "table", "x_acme_fsm_job", "--part", "policies");
  assert.equal(none.exit, 64);
  assert.match(none.json.hint ?? none.json.next ?? none.stdout, /where <part> is one of: fields/);
  assert.doesNotMatch((await cli("kb", "table", "x_acme_fsm_job")).stdout, /polic/i);

  // The seed's records carry conditions and scripts; nothing of them is stored.
  const build = currentBuild("dev", dataDir(env));
  const seed = loadSeed().tables;
  const bodies = ["sys_ui_policy", "sys_data_policy2", "sys_security_acl"].flatMap((table) =>
    seed[table].rows.flatMap((row) => [row.conditions, row.condition, row.script, row.script_true].filter(Boolean)),
  );
  assert.equal(bodies.length, 5);
  for (const file of FILES) {
    for (const dir of [build.dir, path.join(build.dir, "raw")]) {
      const text = readFileSync(path.join(dir, `${file}.tsv`), "utf8");
      for (const body of bodies) assert.ok(!text.includes(body), `${file}: ${body}`);
    }
  }
});

test("an instance without sys_data_policy2 warns and goes on, and the card does not claim zero data policies", async () => {
  const { env, cli } = fakeInstance((tables) => {
    delete tables.sys_data_policy2;
    delete tables.sys_data_policy_rule;
  });
  const discovered = await cli("discover");
  assert.equal(discovered.exit, 0, discovered.stdout);
  assert.ok(discovered.json.warnings.includes("data_policies skipped: table sys_data_policy2 does not exist"), discovered.json.warnings.join("\n"));
  assert.equal(discovered.json.counts.data_policies, undefined);
  assert.deepEqual(readTsv("dev", "data_policies", dataDir(env)), []);
  const card = (await cli("kb", "table", "x_acme_order")).stdout;
  assert.match(card, /\nUI policies 1 \([^)]*\) · ACLs 2 \([^)]*\)\n/);
  const part = (await cli("kb", "table", "x_acme_order", "--part", "policies")).stdout;
  assert.match(part, /## UI policies/);
  assert.doesNotMatch(part, /## Data policies/);
  // No part at all: the build cannot tell, and the refusal says so instead of "none".
  const none = await cli("kb", "table", "x_acme_fsm_job", "--part", "policies");
  assert.equal(none.exit, 64);
  assert.match(
    none.stdout,
    /this build holds no data_policies, data_policy_rules, so it cannot tell: .*ai-4-snow discover -i dev reads them when the instance serves them/,
  );
  // A wrong part number of a table that has the part gets the parts there are.
  const number = await cli("kb", "table", "x_acme_order", "--part", "policies-9");
  assert.equal(number.exit, 64);
  assert.match(number.stdout, /where <part> is one of: fields, policies/);
});

test("a secret planted in a policy's short description is masked in every stored file and output", async () => {
  const secret = ["Zx9", "Qw7", "Lm4", "Tr2"].join("");
  const { env, cli } = fakeInstance((tables) => {
    tables.sys_ui_policy.rows[0].short_description = `Reason, api_key=${secret}`;
    for (const action of tables.sys_ui_policy_action.rows) action.ui_policy = tables.sys_ui_policy.rows[0].short_description;
    tables.sys_data_policy2.rows[0].short_description = `Import with password: ${secret}`;
  });
  assert.equal((await cli("discover")).exit, 0);
  const part = (await cli("kb", "table", "x_acme_order", "--part", "policies")).stdout;
  assert.match(part, /Reason, api_key=\[REDACTED:secret\]/);
  assert.match(part, /Import with password: \[REDACTED:secret\]/);
  const build = currentBuild("dev", dataDir(env));
  for (const file of ["ui_policies.tsv", "data_policies.tsv", "raw/ui_policies.tsv", "raw/data_policies.tsv", "pages/tables/x_acme_order.policies.md"]) {
    const text = readFileSync(path.join(build.dir, file), "utf8");
    assert.ok(text.includes("[REDACTED:secret]") && !text.includes(secret), file);
  }
  const grep = await cli("kb", "grep", "password|api_key", "--in", "ui_policies,data_policies");
  assert.ok(grep.stdout.includes("[REDACTED:secret]") && !grep.stdout.includes(secret), grep.stdout);
});

test("an ACL's table is the first part of its name, unless its type is known not to be record", () => {
  const typeId = "0123456789abcdef0123456789abcdef";
  for (const [name, type, table] of [
    ["incident", "record", "incident"],
    ["incident.number", "record", "incident"],
    ["incident.*", typeId, "incident"],
    ["*.sys_created_by", "record", "*"],
    ["incident", "", "incident"],
    ["incident", "Record", "incident"],
    ["incident", "ui_page", ""],
    ["", "record", ""],
  ])
    assert.equal(aclTable(name, type), table, `${name} (${type})`);
});

const TYPE_ID = "abcdefabcdefabcdefabcdefabcdefab";
const info = { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" };
const field = (table, name) => [table, name, name, "string", "", "40", "0", "0", "1", "0", "global"];

/** A base table, a child, and a third table with more of everything than the caps. */
function fixture() {
  const many = (n, row) => Array.from({ length: n }, (_, i) => row(i, String(i).padStart(3, "0")));
  const datasets = {
    scopes: [["global", "global", "Global", "", "", "sys_scope", "", "1"]],
    tables: [
      ["t1", "x_acme_base", "Base", "", "global", "1"],
      ["t2", "x_acme_child", "Child", "t1", "global", "1"],
      ["t3", "x_acme_busy", "Busy", "", "global", "1"],
      ["t4", "x_acme_quiet", "Quiet", "", "global", "1"],
      ["t5", "x_acme_small", "Small", "t3", "global", "1"],
    ],
    fields: [
      field("x_acme_base", "u_a"),
      field("x_acme_child", "u_b"),
      field("x_acme_busy", "u_c"),
      field("x_acme_quiet", "u_d"),
      field("x_acme_small", "u_e"),
    ],
    // sys_id, table, short_description, active, global, on_load, reverse_if_false, run_scripts, order, scope
    ui_policies: [
      ["p1", "x_acme_base", "On the base", "1", "1", "1", "1", "0", "50", "global"],
      ["p2", "x_acme_child", "Second | `x`", "1", "0", "0", "0", "1", "200", "global"],
      ["p3", "x_acme_child", "First", "1", "1", "1", "1", "0", "100", "global"],
      ["p4", "x_acme_child", "Retired", "0", "1", "1", "1", "0", "1", "global"],
      ["p6", "x_acme_small", "Small's own", "1", "1", "1", "1", "0", "1", "global"],
      ["p5", "", "Catalog policy", "1", "1", "1", "1", "0", "1", "global"],
      ...many(POLICY_CAPS.uiPolicies + 3, (i, n) => [`q${n}`, "x_acme_busy", `Policy ${n}`, "1", "1", "1", "1", "0", String(i), "global"]),
    ],
    ui_policy_actions: [
      ["a1", "p2", "x_acme_child", "u_b", "false", "ignore", "false"],
      ["a2", "p2", "x_acme_child", "u_a", "ignore", "ignore", "ignore"],
      ["a3", "p3", "x_acme_child", "u_b", "ignore", "maybe", "ignore"],
      ["a4", "gone", "x_acme_child", "u_orphan", "true", "true", "true"],
      ...many(POLICY_CAPS.fields + 5, (i, n) => [`b${n}`, "q000", "x_acme_busy", `u_f_${n}`, "ignore", "true", "ignore"]),
    ],
    data_policies: [
      ["d1", "x_acme_child", "Strict", "1", "1", "global"],
      ...many(POLICY_CAPS.dataPolicies + 1, (i, n) => [`e${n}`, "x_acme_busy", `Rule set ${n}`, "1", "0", "global"]),
    ],
    data_policy_rules: [["r1", "d1", "x_acme_child", "u_b", "true", "true"]],
    // sys_id, name, operation, type, active, admin_overrides, scope
    acls: [
      ["l1", "*.sys_created_by", "write", "record", "1", "1", "global"],
      ["l2", "x_acme_base", "read", "record", "1", "0", "global"],
      ["l3", "x_acme_child.u_b", "write", TYPE_ID, "1", "0", "global"],
      ["l4", "x_acme_child", "read", "record", "0", "0", "global"],
      ["l5", "x_acme_child", "execute", "client_callable_script_include", "1", "0", "global"],
      ...many(POLICY_CAPS.acls + 2, (i, n) => [`m${n}`, `x_acme_busy.u_f_${n}`, "read", "record", "1", "0", "global"]),
    ],
  };
  const home = tempDir("ai4snow-policies-");
  writeKnowledge("dev", "dev1.service-now.com", plausible({ info, warnings: [], datasets }), 1, home);
  return { home, kb: { ...loadKnowledge("dev", home), home }, meta: readMeta("dev", home) };
}

const partText = (card) =>
  card.parts
    .filter((p) => p.part === "policies")
    .map((p) => p.body)
    .join("\n");

test("the part lists the nearest table's policies first, then by order, with what each action does", () => {
  const { kb } = fixture();
  const card = tableCard(kb, "x_acme_child");
  assert.match(
    card.body,
    /\nUI policies 4 \(own 3, parents 1; active 3\) · data policies 1 \(own 1, parents 0; active 1\) · ACLs 4 \(own 2, parents 1, \* 1; active 3\)\n/,
  );
  const text = partText(card);
  assert.ok(
    text.includes(
      [
        "- 100 First (x_acme_child) · reversed when false · p3",
        "  - u_b: mandatory maybe",
        "- 200 Second \\| \\`x\\` (x_acme_child) · one view only · not on load · not reversed · runs scripts · p2",
        "  - u_a: no change to mandatory, visible or read-only (any other effect is not in the knowledge)",
        "  - u_b: hidden, not read-only",
        "- 1 Retired (x_acme_child) inactive · reversed when false · p4",
        "  (no actions in the knowledge)",
        "- 50 On the base (x_acme_base) · reversed when false · p1",
        "  (no actions in the knowledge)",
      ].join("\n"),
    ),
    text,
  );
  assert.ok(text.includes("- Strict (x_acme_child) · also on forms · d1\n  - u_b: mandatory, read-only\n"), text);
  assert.ok(
    text.endsWith(
      [
        "1 of them hold their type as an id or not at all: an ACL that is not of type record may be among them.",
        "- write x_acme_child.u_b · l3",
        "- read x_acme_child inactive · l4",
        "- read x_acme_base · l2",
        "- write *.sys_created_by · admin overrides · l1",
      ].join("\n"),
    ),
    text,
  );
  // A catalog policy has no table, an action no policy, an ACL another type: none shows on a card.
  for (const name of kb.tables.keys()) assert.doesNotMatch(partText(tableCard(kb, name)), /Catalog|u_orphan|execute/, name);
  // The base does not show its child's policies.
  assert.doesNotMatch(partText(tableCard(kb, "x_acme_base")), /x_acme_child/);
});

/** Every row of `name`'s lists is on its part, or found by the command its "+N more" line prints. */
function everyRowFound(text, kb, name) {
  const build = currentBuild("dev", kb.home);
  const policies = tablePolicies(kb, ancestry(kb, name));
  for (const [rows, dataset] of [
    [policies.ui.map((p) => p.row), "ui_policies"],
    [policies.data.map((p) => p.row), "data_policies"],
    [policies.acls, "acls"],
  ]) {
    const hint = text.split("\n").find((line) => line.startsWith("+") && line.includes(` --in ${dataset} `));
    const pattern = /kb grep "([^"]+)"/.exec(hint)[1];
    const { hits } = grepKnowledge(build, "dev1", new RegExp(pattern), { in: [dataset], max: 1000 });
    for (const row of rows) assert.ok(text.includes(`· ${row.sys_id}\n`) || hits.some((hit) => hit.includes(`: ${row.sys_id} | `)), `${dataset} ${row.sys_id}`);
  }
}

test("long lists are cut at their caps, say how many are left and where, and stay within the page budget", () => {
  const { kb, meta } = fixture();
  const text = partText(tableCard(kb, "x_acme_busy"));
  assert.match(text, /\n {2}\+5 more actions: kb grep q000 --in ui_policy_actions --max 1000\n/);
  assert.match(text, /\n\+3 more UI policies: kb grep /);
  assert.match(text, /\n\+1 more data policies: kb grep /);
  // The two ACLs left out and the `*` one, which comes last.
  assert.match(text, /\n\+3 more ACLs: kb grep "\\t\(x_acme_busy\|\[\*\]\)\\t" --in acls --max 1000$/);
  everyRowFound(text, kb, "x_acme_busy");
  // On a child the cut rows are its parent's: the command names the parent, not the child.
  const child = partText(tableCard(kb, "x_acme_small"));
  assert.match(child, /\n\+4 more UI policies: kb grep "\\t\(x_acme_busy\)\\t" --in ui_policies --max 1000\n/);
  everyRowFound(child, kb, "x_acme_small");
  assert.equal(text.match(/^- \d+ Policy /gm).length, POLICY_CAPS.uiPolicies);
  assert.equal(text.match(/^ {2}- u_f_/gm).length, POLICY_CAPS.fields);
  assert.equal(text.match(/^- read x_acme_busy\.u_f_/gm).length, POLICY_CAPS.acls);
  const pages = renderTablePages(pageContext(meta), kb, "x_acme_busy").filter((page) => page.path.includes(".policies"));
  assert.ok(pages.length > 1, "more than one part file");
  for (const page of pages) {
    assert.ok(page.tokens <= TOKEN_BUDGETS["table-part"].hard, `${page.path}: ${page.tokens}`);
    // A policy and its actions never part: the first entry under every heading is a policy or an ACL.
    for (const list of page.text.split("\n## ").slice(1)) assert.match(list, /^[^\n]*\n(?:[A-Z0-9][^\n]*\n)+- /, page.path);
  }
});

test("a table without an ACL of its own says so, and ids in place of names are called ids", () => {
  const { kb } = fixture();
  assert.match(tableCard(kb, "x_acme_quiet").body, /\nACLs 1 \(own 0, parents 0, \* 1; active 1\)\n/);
  assert.match(tableView(kb, "x_acme_quiet", { all: true }), /\nACLs 1 \(own 0, parents 0, \* 1; active 1\): kb table x_acme_quiet --part policies\n/);
  const text = partText(tableCard(kb, "x_acme_quiet"));
  assert.match(text, /## ACLs \(1; names and operations; this table's, its parents' and the \* ones of every table\)/);
  assert.doesNotMatch(text, /as an id/);
  kb.code.acls.find((row) => row.sys_id === "l1").operation = TYPE_ID;
  assert.match(partText(tableCard(kb, "x_acme_quiet")), /\n1 of them hold their operation as an id, shown as it is\.\n/);
});

test("a table without a policy or an ACL keeps its card, and a changed action changes the card's hash", () => {
  const { kb } = fixture();
  // x_acme_quiet only has the `*` ACL; without the five datasets the sources hold no policies at all.
  const bare = { ...kb, code: { business_rules: [], client_scripts: [], ui_actions: [] } };
  const card = tableCard(bare, "x_acme_quiet");
  assert.equal(card.sources.parts.policies, undefined);
  assert.doesNotMatch(JSON.stringify(card), /polic/i);
  const before = cardSourceHash(kb, "x_acme_child");
  kb.code.ui_policy_actions.find((row) => row.sys_id === "a1").visible = "true";
  assert.notEqual(cardSourceHash(kb, "x_acme_child"), before);
});

/**
 * A domain-separated build (FIX-259): incident's UI policy p0 in domain d1, and `overrides` UI policies of its child domain d2
 * that override it, each with `actions` actions. `top`: d1's name; `long`: titles and field names at their longest, and
 * actions that change no flag, whose line is the longest.
 */
function separatedFixture({ overrides = 1, actions = 1, top = "Top", long = false } = {}) {
  const many = (n, row) => Array.from({ length: n }, (_, i) => row(i, String(i).padStart(3, "0")));
  const title = (id) => (long ? `Policy ${id} ${"w".repeat(PART_TEXT_MAX)}` : `Policy ${id}`);
  const policy = (id, domain, over) => [id, "incident", title(id), "1", "1", "1", "1", "0", "100", "global", domain, over, ""];
  const ids = ["p0", ...many(overrides, (i, n) => `o${n}`)];
  const action = (id, n) => [`${id}a${n}`, id, "incident", long ? `u_${"f".repeat(74)}_${n}` : `u_f_${n}`, "ignore", long ? "ignore" : "false", "ignore"];
  const datasets = {
    scopes: [["global", "global", "Global", "", "", "sys_scope", "", "1"]],
    tables: [["t1", "incident", "Incident", "", "global", "1"]],
    fields: [field("incident", "u_a")],
    ui_policies: ids.map((id) => (id === "p0" ? policy(id, "d1", "") : policy(id, "d2", "p0"))),
    ui_policy_actions: ids.flatMap((id) => many(actions, (i, n) => action(id, n))),
    data_policies: [],
    data_policy_rules: [],
    acls: [],
    domains: [
      ["d1", top, "", "", "1"],
      ["d2", "Acme", "d1", "", "1"],
    ],
  };
  const home = tempDir("ai4snow-policies-");
  const extracted = plausible({ info: { ...info, domainSeparated: true, sessionDomain: "d2" }, warnings: [], datasets, domainNames: true });
  writeKnowledge("dev", "dev1.service-now.com", extracted, 1, home);
  return { home, kb: { ...loadKnowledge("dev", home), home }, meta: readMeta("dev", home) };
}

test("FIX-259: a policy lists the policies that override it up to the cap, with where to read the rest, so the part keeps within its budget", () => {
  const { kb, meta, home } = separatedFixture({ overrides: 30, actions: POLICY_CAPS.fields + 1 });
  const text = partText(tableCard(kb, "incident"));
  assert.match(text, /\n- 100 Policy p0 \(incident\) · reversed when false · p0 · domain Top\n/);
  assert.equal(text.match(/^ {2}- override in domain Acme: 100 Policy o\d+ /gm).length, POLICY_CAPS.overrides);
  // A policy's own actions up to their cap, an override's up to a smaller one.
  assert.equal(text.match(/^ {2}- u_f_/gm).length, POLICY_CAPS.fields);
  assert.equal(text.match(/^ {4}- u_f_/gm).length, POLICY_CAPS.overrides * POLICY_CAPS.overrideFields);
  const left = POLICY_CAPS.fields + 1 - POLICY_CAPS.overrideFields;
  assert.equal(text.match(new RegExp(`^ {4}\\+${left} more actions: kb grep o\\d+ --in ui_policy_actions --max 1000$`, "gm")).length, POLICY_CAPS.overrides);
  const hint = `  +${30 - POLICY_CAPS.overrides} more overrides: kb grep p0 --in ui_policies --max 1000`;
  assert.ok(text.split("\n").includes(hint), text);
  // The command lists every override, those shown too.
  const { hits } = grepKnowledge(currentBuild("dev", home), "dev1", /p0/, { in: ["ui_policies"], max: 1000 });
  for (const row of kb.code.ui_policies)
    assert.ok(
      hits.some((hit) => hit.includes(`: ${row.sys_id} | `)),
      row.sys_id,
    );
  for (const page of renderTablePages(pageContext(meta), kb, "incident"))
    assert.ok(page.tokens <= TOKEN_BUDGETS["table-part"].hard, `${page.path}: ${page.tokens}`);
  // At its longest an entry still keeps within a page, where it never parts.
  const longest = separatedFixture({ overrides: 30, actions: POLICY_CAPS.fields + 1, long: true });
  for (const page of renderTablePages(pageContext(longest.meta), longest.kb, "incident"))
    assert.ok(page.tokens <= TOKEN_BUDGETS["table-part"].hard, `${page.path}: ${page.tokens}`);
});

test("FIX-259: a domain's name shows sanitised on the part, and a renamed domain changes the part's source", () => {
  const { kb } = separatedFixture({ top: "Top\u202e <b>\nx" });
  const text = partText(tableCard(kb, "incident"));
  assert.ok(text.includes(" · p0 · domain Top"), text);
  assert.doesNotMatch(text, /\u202e|<b>|domain Top[^\n]*\n {0,3}x/);
  assert.match(text, / · p0 · domain Top\S* &lt;b>␤x\n/);
  const before = cardSourceHash(kb, "incident");
  kb.domains.set("d1", "Top Holding");
  assert.notEqual(cardSourceHash(kb, "incident"), before, "the part shows the new name, not a carried page with the old one");
  assert.match(partText(tableCard(kb, "incident")), / · p0 · domain Top Holding\n/);
});

test("FIX-259: a build made before the policies' domain columns lists each policy on its own and says their domain is not in the knowledge", () => {
  const { kb } = separatedFixture({ overrides: 2 });
  const NOTE = "A UI or data policy outside global shows its domain, and one overridden in another domain shows under the policy it overrides";
  const OLD =
    "Policies and ACLs are those the discovering session sees, also after --all-domains: other domains may have more, and a record's domain is not in the knowledge.";
  assert.ok(partText(tableCard(kb, "incident")).includes(NOTE));
  assert.ok(tableView(kb, "incident", { all: true }).includes(NOTE));
  for (const row of kb.code.ui_policies) for (const column of ["domain", "overrides", "domain_path"]) delete row[column];
  const card = tableCard(kb, "incident");
  const text = partText(card);
  for (const shown of [text, card.body, tableView(kb, "incident", { all: true })]) {
    assert.ok(shown.includes(OLD), shown);
    assert.ok(!shown.includes(NOTE), shown);
  }
  assert.equal(text.match(/^- 100 Policy (p0|o\d+) \(incident\)/gm).length, 3);
  assert.doesNotMatch(text, /override|domain (Top|Acme)/);
});

const { sqlite, reason } = sqliteStatus();
test("index.db and the page cache give the same policies as the TSV files", sqlite ? {} : { skip: reason }, () => {
  const { home, kb } = fixture();
  const build = currentBuild("dev", home);
  const db = openKnowledge("dev", home, build);
  try {
    assert.ok(db.index, "read through index.db");
    for (const name of kb.tables.keys()) {
      assert.deepEqual(tableCard(db, name), tableCard(kb, name), name);
      assert.equal(tableView(db, name, { all: true }), tableView(kb, name, { all: true }), name);
      const cached = cardKnowledge({ instance: "dev", home, build }, name, name);
      assert.deepEqual(tableCard(cached.kb, name), tableCard(kb, name), `${name}: the page cache`);
    }
  } finally {
    closeKnowledge(db);
  }
});
