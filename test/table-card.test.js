// Table card (src/knowledge/pages/table.ts, reviews/08 §3.4, KNW-08): split rules T1–T7, the
// dense signature grammar, G13, and the 4k-token cap on the fixture and the B-309 snapshot.
import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateTokens, pageContext, TOKEN_BUDGETS } from "../build/knowledge/pages/core.js";
import { formatSignature, parsePartName, parseSignature, parseSignatureLine, renderTablePages, tableCard } from "../build/knowledge/pages/table.js";
import { cardKnowledge } from "../build/knowledge/pages/cache.js";
import { currentBuild, readMeta, writeKnowledge } from "../build/knowledge/store.js";
import { loadKnowledge } from "../build/knowledge/view.js";
import { writeSnapshot } from "../scripts/gen-snapshot.mjs";
import { plausible } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";

const info = { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" };
const t = (name, parent = "", scope = "global", label = name) => [name, name, label, parent, scope, "1"];
// table, field, label, type, reference, max_length, mandatory, read_only, active, display, scope
const f = (table, field, { type = "string", ref = "", mandatory = "0", readOnly = "0", active = "1", display = "0", scope = "global", label = field } = {}) => [
  table,
  field,
  label,
  type,
  ref,
  "40",
  mandatory,
  readOnly,
  active,
  display,
  scope,
];
const br = (id, table, name, when, order, ops = "1100", active = "1") => [id, table, name, when, String(order), active, ...ops.split(""), "global"];
const range = (n) => Array.from({ length: n }, (_, i) => i);
const pad = (i) => String(i).padStart(3, "0");

const tables = [
  t("task"),
  t("incident", "task"),
  t("x_app_incident", "incident", "s1"),
  t("problem", "task"),
  t("sys_user"),
  t("cmdb"),
  t("cmdb_ci", "cmdb"),
  t("u_parent"),
  ...range(25).map((i) => t(`u_kid_${pad(i)}`, "u_parent")),
  t("u_kid_000_a", "u_kid_000"),
  t("u_kid_000_b", "u_kid_000_a"),
  t("u_kid_000_c", "u_kid_000_b"),
  t("u_kid_000_d", "u_kid_000_c"),
  t("t7_root"),
  t("t7_mid", "t7_root"),
  t("t7_leaf", "t7_mid"),
  ...range(12).map((i) => t(`x_app_ref_${i}`, "", "s1")),
  ...range(8).map((i) => t(`u_ref_${i}`)),
];
const fields = [
  f("task", "number", { readOnly: "1", display: "1" }),
  f("task", "state", { type: "integer" }),
  f("task", "priority", { type: "integer" }),
  f("task", "assigned_to", { type: "reference", ref: "sys_user" }),
  f("task", "watch_list", { type: "glide_list", ref: "sys_user" }),
  f("task", "opened_at", { type: "glide_date_time" }),
  f("task", "short_description", { mandatory: "1" }),
  f("task", "old_flag", { type: "boolean", active: "0" }),
  f("incident", "caller_id", { type: "reference", ref: "sys_user", mandatory: "1" }),
  f("incident", "category"),
  f("incident", "close_notes"),
  f("incident", "number", { readOnly: "1", display: "1", label: "Incident number" }),
  f("x_app_incident", "u_extra", { scope: "s1" }),
  f("problem", "known_error", { type: "boolean" }),
  f("sys_user", "user_name", { display: "1" }),
  f("cmdb", "name", { display: "1" }),
  f("cmdb_ci", "ip_address"),
  ...range(170).map((i) => f("u_parent", `u_f_${pad(i)}`)),
  ...range(600).map((i) => f("t7_root", `u_r_${pad(i)}`)),
  f("t7_root", "u_root_name", { display: "1" }),
  f("t7_root", "u_root_ref", { type: "reference", ref: "sys_user" }),
  f("t7_root", "sys_created_on", { type: "glide_date_time" }),
  f("t7_root", "sys_tags"),
  f("t7_root", "sys_domain_path"),
  ...range(300).map((i) => f("t7_mid", `u_m_${pad(i)}`)),
  f("t7_leaf", "u_leaf"),
  ...range(12).map((i) => f(`x_app_ref_${i}`, "u_incident", { type: "reference", ref: i < 2 ? "incident" : "task", scope: "s1" })),
  ...range(8).map((i) => f(`u_ref_${i}`, "u_task", { type: "reference", ref: "task" })),
];
const choices = [
  ["task", "state", "1", "Open", "1"],
  ["task", "state", "3", "Closed", "3"],
  ["task", "state", "7", "Canceled", "7"],
  ["task", "priority", "1", "High", "1"],
  ["task", "priority", "2", "Low", "2"],
  ...range(25).map((i) => ["incident", "category", `c${i}`, `Category ${i}`, String(i)]),
  ["problem", "state", "101", "New", "1"],
];
const business_rules = [
  ...range(26).map((i) => br(`b${pad(i)}`, "incident", `Rule ${pad(i)}`, ["before", "after", "async"][i % 3], 100 + (i % 3) * 10)),
  br("bhi", "incident", "Late before", "before", 1000),
  br("btk", "task", "Task audit", "after", 50, "0100"),
  br("bdup", "incident", "Rule dup", "before", 100),
  br("bdisp", "incident", "Show stuff", "display", 100, "0000"),
  br("bq", "incident", "Query guard", "before", 10, "0001"),
  br("bglob", "global", "Everywhere", "before", 5),
  br("borphan", "", "Orphan rule", "before", 1),
];
const client_scripts = [
  ["c1", "incident", "onLoad caller", "onLoad", "", "desktop", "1", "global"],
  ["c2", "", "Catalog orphan", "onLoad", "", "desktop", "1", "global"],
];
const ui_actions = [
  ["u1", "incident", "Resolve", "resolve", "1", "0", "1", "0", "global"],
  ["u2", "", "Orphan action", "x", "1", "0", "1", "0", "global"],
];
const overrides = [
  ["incident", "state", "task", "0", "", "1", "1", "0", "0", "0", ""],
  ["x_app_incident", "state", "task", "1", "3", "0", "0", "0", "0", "0", ""],
];
const db_views = [["v1", "incident_sla_view", "Incident SLA", "global"]];
const db_view_tables = [
  ["j2", "v1", "task_sla", "tsla", "200", "tsla_task=inc_sys_id", "1"],
  ["j1", "v1", "incident", "inc", "100", "", "0"],
];
const remote_tables = [["r1", "u_ref_0", "1", "global"]];
const scopes = [
  ["global", "global", "Global", "", "", "sys_scope", "", "1"],
  ["s1", "x_app", "App", "1.0", "Acme", "sys_app", "es_latest", "1"],
];

function fixture() {
  const home = tempDir("ai4snow-card-");
  writeKnowledge(
    "dev",
    "dev1.service-now.com",
    plausible({
      info,
      warnings: [],
      datasets: { scopes, tables, fields, choices, business_rules, client_scripts, ui_actions, overrides, db_views, db_view_tables, remote_tables },
    }),
    1,
    home,
  );
  return { kb: loadKnowledge("dev", home), meta: readMeta("dev", home), home };
}

/** The card of `name` from the knowledge the page cache loads for it (B-604): its ancestry's fields and choices only. */
const cachedCard = (instance, home, name) => {
  const loaded = cardKnowledge({ instance, home, build: currentBuild(instance, home) }, name, name);
  return loaded && tableCard(loaded.kb, loaded.name);
};

const section = (body, heading) => {
  const start = body.indexOf(`\n## ${heading}`);
  if (start < 0) return "";
  const end = body.indexOf("\n## ", start + 1);
  return body.slice(start + 1, end < 0 ? undefined : end);
};
const signatureBlock = (body, owner) => {
  const lines = body.split("\n");
  const i = lines.findIndex((line) => line.startsWith(`${owner}: `));
  if (i < 0) return undefined;
  let j = i + 1;
  while (lines[j]?.startsWith(" ")) j++;
  return lines.slice(i, j).join("\n");
};
const part = (card, name, n = 1) => card.parts.find((p) => p.part === name && p.n === n)?.body;

test("the dense signature grammar round-trips", () => {
  const samples = [
    "caller_id→sys_user*",
    "watch_list:list→sys_user",
    "state:int[3]*(o)",
    "number!^",
    "old_flag:bool~",
    "short_description",
    "category[25]",
    "sys_id:GUID!",
  ];
  for (const text of samples) assert.equal(formatSignature(parseSignature(text)), text);
  const all = { name: "x", type: "int", ref: "t", choices: 0, mandatory: true, readOnly: true, display: true, inactive: true, overridden: true };
  assert.deepEqual(parseSignature(formatSignature(all)), all);
  assert.equal(parseSignature("+3 more → task.fields.md"), undefined);
  assert.equal(parseSignature("a b"), undefined);
  assert.deepEqual(parsePartName("refs-in-2"), { part: "refs-in", n: 2 });
  assert.deepEqual(parsePartName("fields"), { part: "fields", n: 1 });
  assert.equal(parsePartName("tables"), undefined);
  assert.equal(parsePartName("fields-0"), undefined);
});

test("T1: every field in the card, own first then each ancestor, effective flags and overrides; parseable", () => {
  const { kb } = fixture();
  const card = tableCard(kb, "incident");
  assert.match(
    card.body,
    /^# incident — incident\n\nscope global · extends task · extendable yes · children 1\noverrides on inherited fields: 1\nchildren: x_app_incident\n/,
  );
  assert.match(card.body, /## Fields \(own 4 · inherited 7 from task\)/);
  const own = parseSignatureLine(signatureBlock(card.body, "own"));
  assert.deepEqual(own.signatures.map(formatSignature), ["caller_id→sys_user*", "category[25]", "close_notes", "number!^"]);
  const task = parseSignatureLine(signatureBlock(card.body, "task"));
  assert.deepEqual(
    task.signatures.map(formatSignature),
    ["assigned_to→sys_user", "old_flag:bool~", "opened_at:dt", "priority:int[2]", "short_description*", "state:int[3]*(o)", "watch_list:list→sys_user"],
    "number is redefined on incident and appears once; the override makes state mandatory here",
  );
  assert.ok(card.body.indexOf("\nown: ") < card.body.indexOf("\ntask: "));
  // B-311: the effective values, with the table each override is on.
  assert.match(section(card.body, "Overrides"), /- state: mandatory yes \(overridden on incident\)/);
  const child = tableCard(kb, "x_app_incident").body;
  assert.match(child, /- state: default 3 \(overridden on x_app_incident\) · mandatory yes \(overridden on incident\)/);
  const sibling = tableCard(kb, "problem").body;
  assert.match(signatureBlock(sibling, "task"), / state:int\[1\] /, "an override on incident does not reach a sibling");
  assert.doesNotMatch(sibling, /## Overrides/);
});

test("T2: own field detail in <t>.fields.md, at most 80 rows per part; inherited detail only on the ancestor", () => {
  const { kb } = fixture();
  const incident = tableCard(kb, "incident");
  assert.match(incident.body, /field detail \(labels, types, lengths\): incident\.fields\.md · inherited detail: task\.fields\.md/);
  const detail = part(incident, "fields");
  assert.match(detail, /\| number \| Incident number \| string \|  \| 40 \| read-only display \| global \|  \|/);
  assert.match(detail, /## Overrides on inherited fields \(1\)\n\n- state \(from task\): mandatory yes \(overridden on incident\)/);
  assert.doesNotMatch(detail, /\| assigned_to \|/);
  assert.match(part(tableCard(kb, "task"), "fields"), /\| state \| state \| integer \|  \| 40 \|  \| global \| incident, x_app_incident \|/);

  const wide = tableCard(kb, "u_parent");
  const parts = wide.parts.filter((p) => p.part === "fields");
  assert.equal(parts.length, 3);
  const rows = parts.map((p) =>
    p.body
      .split("\n")
      .filter((line) => line.startsWith("| u_f_"))
      .map((line) => line.split(" | ")[0].slice(2)),
  );
  for (const list of rows) assert.ok(list.length <= 80);
  assert.deepEqual(
    rows.flat(),
    range(170).map((i) => `u_f_${pad(i)}`),
    "ordered by name, none lost",
  );
  assert.match(
    parts[1].body,
    /^# u_parent — fields \(part 2 of 3\)\ncard: u_parent\.md\n\n## Own fields \(170\)\n\n\| field \|/,
    "a continued table repeats its header",
  );
  assert.equal(
    tableCard(kb, "x_app_ref_0").parts.some((p) => p.part === "fields"),
    true,
  );
  assert.equal(tableCard(kb, "t7_leaf").body.includes("t7_leaf.fields.md"), true);
});

test("T3: over 20 values for a field moves the choices to a part and keeps the state-like fields inline", () => {
  const { kb } = fixture();
  const card = tableCard(kb, "incident");
  const inline = section(card.body, "Choices");
  assert.match(
    inline,
    /^## Choices \(state-like fields; all: incident\.choices\.md\)\n- priority \(on task\): 1=High, 2=Low\n- state \(on task\): 1=Open, 3=Closed, 7=Canceled\n?$/,
  );
  const all = part(card, "choices");
  assert.match(all, /## category \(25\)\nc0=Category 0 · c1=Category 1 ·/);
  assert.match(all, /## state \(3, on task\)/);
  const problem = tableCard(kb, "problem");
  assert.match(section(problem.body, "Choices"), /- state \(overridden on problem\): 101=New/, "a child's choice list wins");
  assert.equal(
    problem.parts.some((p) => p.part === "choices"),
    false,
    "few choices stay inline",
  );
});

test("T4: more than 15 referencing fields: top 15 on the card (direct, same scope, custom first), all by scope in a part", () => {
  const { kb } = fixture();
  const card = tableCard(kb, "incident");
  const line = card.body.split("\n").find((l) => l.startsWith("in ("));
  assert.match(line, /^in \(top 15 of 20; all, by scope: incident\.refs-in\.md\): x_app_ref_0\.u_incident, x_app_ref_1\.u_incident, /);
  const items = line.slice(line.indexOf("): ") + 3).split(", ");
  assert.equal(items.length, 15);
  assert.deepEqual(items.slice(2, 4), ["u_ref_0.u_task(→task)", "u_ref_1.u_task(→task)"], "then the same scope");
  assert.equal(items[10], "x_app_ref_10.u_incident(→task)", "then custom scopes");
  assert.match(card.body, /\nout \(own\): caller_id→sys_user\n/);
  const refs = part(card, "refs-in");
  assert.match(refs, /## global \(8\)\nu_ref_0\.u_task\(→task\), /);
  assert.match(refs, /## x_app \(12\)\n/);
  assert.ok(refs.indexOf("## global") < refs.indexOf("## x_app"));
  assert.match(tableCard(kb, "x_app_ref_0").body, /\nout \(own\): u_incident→incident\n/);
  assert.equal(
    tableCard(kb, "x_app_ref_0").parts.some((p) => p.part === "refs-in"),
    false,
  );
});

test("T5: more than 20 children: the first 20 on the card, the tree to depth 3 then +N in a part", () => {
  const { kb } = fixture();
  const card = tableCard(kb, "u_parent");
  assert.match(card.body, /\nchildren \(first 20 of 25; tree: u_parent\.children\.md\): u_kid_000, u_kid_001, .*u_kid_019, \+5\n/);
  const tree = part(card, "children");
  assert.match(
    tree,
    /## Descendants \(29; depth ≤ 3, then \+N\)\n\n- u_kid_000 — u_kid_000\n {2}- u_kid_000_a — u_kid_000_a\n {4}- u_kid_000_b — u_kid_000_b \(\+2\)\n- u_kid_001 /,
  );
  assert.equal(
    tableCard(kb, "task").parts.some((p) => p.part === "children"),
    false,
  );
  assert.match(tableCard(kb, "task").body, /\nchildren: incident, problem\n/);
});

test("T6 and G13: over 25 logic rows give the count matrix and an ordered listing; empty-table rows never attach", () => {
  const { kb } = fixture();
  const card = tableCard(kb, "incident");
  const logic = section(card.body, "Logic");
  assert.match(logic, /^## Logic \(on incident \+ task \+ global; ordered listing: incident\.logic\.md\)\nbusiness rules 32 \(active 32\):\n/);
  assert.match(
    logic,
    /\| insert \| 11 \| 1 \| 9 \| 8 \|\n\| update \| 11 \| 1 \| 10 \| 8 \|\n\| delete \| — \| — \| — \| — \|\n\| query \| 1 \| — \| — \| — \|/,
  );
  assert.match(logic, /display rules 1 · client scripts 1 \(onLoad 1\) · UI actions 1/);
  const listing = card.parts
    .filter((p) => p.part === "logic")
    .map((p) => p.body)
    .join("\n");
  const insert = section(listing, "insert");
  const order = [
    "before      5  Everywhere (global)",
    "before    100  Rule 000 (incident)",
    "⚠ same order 100:",
    "engines  1000",
    "before   1000  Late before (incident)",
    "DB write",
    "after     110  Rule 001",
    "async     120  Rule 002",
  ];
  const at = order.map((text) => insert.indexOf(text));
  assert.ok(
    at.every((i, n) => i >= 0 && (n === 0 || i > at[n - 1])),
    JSON.stringify(at),
  );
  assert.match(section(listing, "query"), /before     10  Query guard \(incident\)/);
  assert.match(section(listing, "update"), /after      50  Task audit \(task\)/);

  const problem = tableCard(kb, "problem");
  assert.match(
    section(problem.body, "Logic"),
    /^## Logic \(on problem \+ task \+ global\)\n- BR after 50 Task audit \[update\] \(task\) · btk\n- BR before 5 Everywhere \[insert\/update\] \(global\) · bglob\n\nParts: /,
  );
  assert.equal(
    problem.parts.some((p) => p.part === "logic"),
    false,
  );
  for (const name of kb.tables.keys()) {
    const one = tableCard(kb, name);
    for (const text of [one.body, ...one.parts.map((p) => p.body)]) assert.doesNotMatch(text, /Orphan|orphan/, name);
  }
});

test("T7: a card over the soft target keeps only the key fields of the farthest ancestor", () => {
  const { kb } = fixture();
  const card = tableCard(kb, "t7_leaf");
  assert.ok(estimateTokens(card.body) <= TOKEN_BUDGETS.table.soft, `${estimateTokens(card.body)} tokens`);
  const root = signatureBlock(card.body, "t7_root");
  assert.deepEqual(parseSignatureLine(root).signatures.map(formatSignature), ["sys_created_on:dt", "u_root_name^", "u_root_ref→sys_user"]);
  assert.match(root, /\+602 more → t7_root\.fields\.md$/);
  assert.equal(parseSignatureLine(signatureBlock(card.body, "t7_mid")).signatures.length, 300, "the nearer ancestor stays complete");
});

test("a database view's card shows its kind and joined tables; a remote table's card its kind", () => {
  const { kb } = fixture();
  const view = tableCard(kb, "incident_sla_view").body;
  assert.match(view, /\nkind: database view \(read-only join; its fields are <prefix>_<field> of the joined tables\)\n/);
  assert.match(
    view,
    /\n## Joined tables\n\| prefix \| table \| order \| left join \| where \|\n\|---\|---\|---\|---\|---\|\n\| inc \| incident \| 100 \| no \|  \|\n\| tsla \| task_sla \| 200 \| yes \| tsla_task=inc_sys_id \|\n/,
  );
  assert.match(tableCard(kb, "u_ref_0").body, /\nkind: remote table /);
  assert.doesNotMatch(tableCard(kb, "incident").body, /kind: |## Joined tables/);
});

test("the card and its parts render as deterministic pages within the token caps, on the fixture", () => {
  const { kb, meta } = fixture();
  const context = pageContext(meta);
  for (const name of ["task", "incident", "cmdb_ci", "sys_user", "u_parent", "t7_leaf"]) {
    const pages = renderTablePages(context, kb, name);
    assert.equal(pages[0].path, `tables/${name}.md`);
    assert.ok(pages[0].tokens <= 4000, `${name}: ${pages[0].tokens}`);
    for (const page of pages.slice(1)) assert.ok(page.tokens <= TOKEN_BUDGETS["table-part"].hard, page.path);
    assert.deepEqual(
      renderTablePages(context, kb, name).map((p) => p.text),
      pages.map((p) => p.text),
    );
  }
  const pages = renderTablePages(context, kb, "u_parent");
  assert.deepEqual(
    pages.map((p) => p.path),
    ["tables/u_parent.md", "tables/u_parent.fields.md", "tables/u_parent.fields-2.md", "tables/u_parent.fields-3.md", "tables/u_parent.children.md"],
  );
  assert.match(pages[0].text, /\nparts: \[children, fields\]\n/);
  assert.match(pages[1].text, /\npage_type: table-part\n/);
  assert.equal(renderTablePages(context, kb, "nope"), undefined);
});

test("the page cache's per-table knowledge gives every card byte for byte", () => {
  const { kb, home } = fixture();
  for (const name of kb.tables.keys()) assert.deepEqual(cachedCard("dev", home, name), tableCard(kb, name), name);
  assert.equal(cachedCard("dev", home, "nope"), undefined);
});

test("cards of task, incident, cmdb_ci and sys_user stay within 4k tokens on the B-309 snapshot", () => {
  const home = tempDir("ai4snow-card-syn-");
  writeSnapshot({ seed: 1, scale: 1, home, instance: "syn" });
  const kb = loadKnowledge("syn", home);
  const context = pageContext(readMeta("syn", home));
  for (const name of ["task", "incident", "cmdb_ci", "sys_user"]) {
    const [card, ...parts] = renderTablePages(context, kb, name);
    assert.ok(card.tokens <= 4000, `${name}: ${card.tokens} tokens`);
    for (const page of parts) assert.ok(page.tokens <= 4000, `${page.path}: ${page.tokens} tokens`);
    assert.deepEqual(cachedCard("syn", home, name), tableCard(kb, name), `${name}: the page cache's knowledge`);
    for (const owner of [name, ...(kb.tables.get(name).parent ? [kb.tables.get(name).parent] : [])]) {
      const block = signatureBlock(tableCard(kb, name).body, owner === name ? "own" : owner);
      assert.ok(parseSignatureLine(block).signatures.length > 0, `${name}/${owner}`);
    }
  }
});
