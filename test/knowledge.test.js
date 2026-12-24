import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs, {
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FIXED_NOW, runCli, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptOutput, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { fakeSysId, keysetPage, knowledgeFixture, pageRequest, plausible, sameKnowledge } from "./support/knowledge.mjs";
import { uninstrumentedEnv } from "./support/timing.mjs";
import { tempDir } from "./support/tmp.mjs";
import { DATASETS, extract, pageScript, redactRows } from "../build/knowledge/extract.js";
import { discover, DISCOVER_LOCK_TTL_MS } from "../build/knowledge/discover.js";
import { acquireLock, LOCK_GRACE_MS } from "../build/lock.js";
import { indexNotice, sqliteStatus, writeIndexDb } from "../build/knowledge/index-db.js";
import { LIVE_FILE, STALE_FILE } from "../build/knowledge/identity.js";
import { LINEAGE_FILE, readLineage } from "../build/knowledge/lineage.js";
import { writeRowIndex } from "../build/knowledge/row-index.js";
import { openSchema } from "../build/knowledge/schema.js";
import { CHECKPOINT_FILE, Staging, STAGING_DIR } from "../build/knowledge/staging.js";
import { MASK_VERSION } from "../build/mask/index.js";
import {
  BUILDS_DIR,
  CURRENT_FILE,
  currentBuild,
  escapeTsv,
  holderNoun,
  knowledgeDir,
  lockFile,
  purgeReplacedBuilds,
  readMeta,
  readTsv,
  replacedBuilds,
  STORED_RULES,
  unescapeTsv,
  writeKnowledge,
} from "../build/knowledge/store.js";
import { ancestry, fieldView, loadKnowledge, search, tableView } from "../build/knowledge/view.js";

beforeEach(() => {
  process.env.AI4SNOW_HOME = tempDir("ai4snow-kb-");
});

const extracted = plausible({
  info: { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" },
  warnings: [],
  datasets: {
    scopes: [
      ["global", "global", "Global", "", "", "sys_scope", "", "1"],
      ["s1", "x_app", "App", "1.0", "Acme", "sys_app", "es_latest", "1"],
    ],
    tables: [
      ["t1", "task", "Task", "", "global", "1"],
      ["t2", "incident", "Incident", "t1", "global", "0"],
      ["t3", "x_app_ticket", "Ticket", "t1", "s1", "0"],
    ],
    fields: [
      ["task", "number", "Number", "string", "", "40", "0", "1", "1", "1", "global"],
      ["task", "state", "State", "integer", "", "40", "0", "0", "1", "0", "global"],
      ["task", "assigned_to", "Assigned to", "reference", "sys_user", "32", "0", "0", "1", "0", "global"],
      ["incident", "caller_id", "Caller", "reference", "sys_user", "32", "1", "0", "1", "0", "global"],
      ["incident", "state", "Incident State", "integer", "", "40", "0", "0", "1", "0", "global"],
      ["x_app_ticket", "related", "Related incident", "reference", "incident", "32", "0", "0", "1", "0", "s1"],
      ["x_app_ticket", "notes", "Notes\twith tab", "string", "", "4000", "0", "0", "1", "0", "s1"],
    ],
    choices: [
      ["task", "state", "1", "Open", "1"],
      ["incident", "state", "1", "New", "1"],
      ["incident", "state", "7", "Closed", "7"],
    ],
    business_rules: [
      ["b1", "incident", "Set caller", "before", "100", "1", "1", "1", "0", "0", "global"],
      ["b2", "task", "Task audit", "after", "200", "0", "0", "1", "0", "0", "global"],
    ],
    client_scripts: [["c1", "incident", "onLoad caller", "onLoad", "", "desktop", "1", "global"]],
    ui_actions: [["u1", "incident", "Resolve", "resolve", "1", "0", "1", "0", "global"]],
    script_includes: [["si1", "x_app.Util", "1", "0", "public", "s1"]],
  },
});

test("TSV escaping round-trips tabs, newlines and backslashes", () => {
  const value = "a\tb\nc\\d\re";
  assert.equal(unescapeTsv(escapeTsv(value)), value);
  assert.ok(!escapeTsv(value).includes("\t"));
});

test("stored files resolve scopes, parents and booleans, and derive relations", () => {
  writeKnowledge("dev", "dev1.service-now.com", extracted, 10);
  const tables = readTsv("dev", "tables");
  assert.deepEqual(
    tables.find((t) => t.name === "x_app_ticket"),
    { name: "x_app_ticket", label: "Ticket", parent: "task", scope: "x_app", extendable: "false", kind: "table" },
  );
  const caller = readTsv("dev", "fields").find((f) => f.field === "caller_id");
  assert.equal(caller.mandatory, "true");
  assert.equal(readTsv("dev", "fields").find((f) => f.field === "notes").label, "Notes\twith tab");
  assert.deepEqual(
    readTsv("dev", "relations").map((r) => `${r.table}.${r.field}->${r.target}`),
    ["task.assigned_to->sys_user", "incident.caller_id->sys_user", "x_app_ticket.related->incident"],
  );
  assert.equal(readTsv("dev", "script_includes")[0].scope, "x_app");
  const meta = readMeta("dev");
  assert.equal(meta.counts.fields, extracted.datasets.fields.length);
  assert.equal(meta.info.build, "glide-test");
});

test("a table view shows inherited fields, the closest definition, choices, references and code", () => {
  writeKnowledge("dev", "dev1", extracted, 10);
  const kb = loadKnowledge("dev");
  assert.deepEqual(ancestry(kb, "incident"), ["incident", "task"]);
  const view = tableView(kb, "incident");
  assert.match(view, /extends: task/);
  assert.match(view, /\| caller_id \| Caller \| reference \| sys_user \| mandatory \|  \|/);
  assert.match(view, /\| number \| Number \| string \|  \| read-only display \| task \|/);
  assert.match(view, /\| state \| Incident State \|/);
  assert.ok(!view.includes("| state | State |"), "parent's redefined field is hidden");
  assert.match(view, /- state: 1=New, 7=Closed/);
  assert.match(view, /x_app_ticket\.related/);
  assert.match(view, /before 100 Set caller \[insert\/update\]/);
  assert.match(view, /after 200 Task audit \[update\] \(on task\) inactive/);
  assert.match(view, /onLoad onLoad caller/);
  assert.match(view, /Resolve/);
  assert.equal(tableView(kb, "nope"), undefined);
});

test("dictionary overrides give a child table the effective values, marked with the table they are on", () => {
  const base = extracted.datasets;
  writeKnowledge(
    "dev",
    "dev1",
    {
      ...extracted,
      datasets: {
        ...base,
        tables: [...base.tables, ["t4", "x_app_incident", "App incident", "t2", "s1", "0"]],
        fields: base.fields.filter(([table, field]) => !(table === "incident" && field === "state")),
        overrides: [
          ["incident", "state", "task", "1", "2", "1", "1", "0", "1", "0", "active=true"],
          ["x_app_incident", "state", "task", "true", "3", "false", "false", "false", "false", "false", ""],
        ],
      },
    },
    10,
  );
  const stored = readTsv("dev", "overrides");
  assert.deepEqual(stored[0], {
    table: "incident",
    field: "state",
    base_table: "task",
    default_override: "true",
    default_value: "2",
    mandatory_override: "true",
    mandatory: "true",
    read_only_override: "false",
    read_only: "true",
    ref_qual_override: "false",
    reference_qual: "active=true",
  });
  const kb = loadKnowledge("dev");

  const incident = tableView(kb, "incident");
  assert.match(incident, /\| state \| State \| integer \|  \| mandatory \| task · overridden on incident \|/);
  assert.match(incident, /## Overrides\n\n- state: default 2 · mandatory yes \(overridden on incident\)\n/);
  assert.match(incident, /- state \(overridden on incident\): 1=New, 7=Closed/);
  assert.match(
    fieldView(kb, "incident", "state"),
    /type: integer · max 40 · mandatory\n[^]*overrides: default 2 · mandatory yes \(overridden on incident\)\n[^]*choices \(2, overridden on incident\)/,
  );

  // The closest override wins per attribute; the others still come from further up.
  assert.match(tableView(kb, "x_app_incident"), /- state: default 3 \(overridden on x_app_incident\) · mandatory yes \(overridden on incident\)/);
  const sibling = tableView(kb, "x_app_ticket");
  assert.match(sibling, /\| state \| State \| integer \|  \|  \| task \|/);
  assert.ok(!sibling.includes("## Overrides"), "an override on incident does not reach a sibling of incident");
  assert.match(tableView(kb, "task"), /\| state \| State \| integer \|  \|  \|  \|/);
});

test("search matches names and labels of tables and fields", () => {
  writeKnowledge("dev", "dev1", extracted, 10);
  const out = search(loadKnowledge("dev"), "caller");
  assert.match(out, /incident\.caller_id — Caller · reference→sys_user/);
  assert.match(search(loadKnowledge("dev"), "ticket"), /x_app_ticket — Ticket \(extends task\)/);
});

// --- B-606: snapshot datasets v2 ---

const LONG = "x".repeat(600);
// Hostile values (OD-17): stored whole, their secrets masked by the extractor.
const SECRETS = ["Pa55w0rd", "AKIA1234k3y", "abcdefghijklmnop1234", "Sup3rSecret"];
const ENDPOINT = "https://svc:Pa55w0rd@api.vendor.example.com:8443/v2/orders?api_key=AKIA1234k3y&page=2";
const CONDITION = `u_header=Bearer abcdefghijklmnop1234^${LONG}`;
const v2 = plausible({
  ...extracted,
  datasets: {
    ...extracted.datasets,
    fields: [
      ...extracted.datasets.fields,
      ["incident", "u_vendor", "Vendor", "reference", "core_company", "32", "0", "0", "1", "0", "global", "", "simple", "", "vendor=true^active=true", ""],
      [
        "incident",
        "u_approver",
        "Approver",
        "reference",
        "sys_user",
        "32",
        "0",
        "0",
        "1",
        "0",
        "global",
        "",
        "advanced",
        "javascript:new x_app.Refs().approvers()",
        "",
        "",
      ],
      ["incident", "u_plain", "Plain", "reference", "sys_user", "32", "0", "0", "1", "0", "global", "", "simple", "", "", ""],
      ["incident", "u_table", "Target table", "table_name", "", "80", "0", "0", "1", "0", "global", "", "simple", "", "", ""],
      ["incident", "u_document", "Document", "document_id", "", "32", "0", "0", "1", "0", "global", "u_table", "simple", "", "", ""],
    ],
    business_rules: [["b1", "incident", "Set caller", "before", "100", "1", "1", "1", "0", "0", "global", "1", "active=true", "2026-01-02 03:04:05"]],
    ui_actions: [["u1", "incident", "Resolve", "resolve", "1", "0", "1", "0", "global", "1", CONDITION, "2026-01-02 03:04:05"]],
    flows: [["f1", "Order flow", "flow", "published", "1", "s1", "system", "2026-01-02 03:04:05"]],
    flow_triggers: [
      [
        "tr1",
        "f1",
        "record_create",
        "td1",
        JSON.stringify([
          { name: "table", value: "incident" },
          { name: "condition", value: { value: "active=true" } },
        ]),
      ],
      ["tr2", "f1", "record_update", "td2", gzipSync(JSON.stringify({ table: "x_app_ticket", condition: "state=3" })).toString("base64")],
      ["tr3", "f1", "scheduled", "td3", "not json"],
      ["tr4", "f1", "record_update", "td4", JSON.stringify({ table: "incident", condition: "u_ref=1^password=Sup3rSecret" })],
    ],
    rest_resources: [["op1", "api1", "Get order", "GET", "/orders/{id}", "/api/x_app/v1/orders/{id}", "1", "0", "1", "s1", "2026-01-02 03:04:05"]],
    rest_messages: [["rm1", "Vendor API", ENDPOINT, "basic", "s1", "2026-01-02 03:04:05"]],
    rest_functions: [["fn1", "rm1", "post", "POST", "${base}/orders?key=1"]],
    db_views: [["v1", "incident_sla_view", "Incident SLA", "global"]],
    db_view_tables: [
      ["j2", "v1", "task_sla", "tsla", "200", "tsla_task=inc_sys_id", "1"],
      ["j1", "v1", "t2", "inc", "100", "", "0"],
    ],
    remote_tables: [["r1", "t3", "1", "s1"]],
  },
});

test("reference qualifiers and document_id fields are stored, and document_id fields join the relations", () => {
  writeKnowledge("dev", "dev1", v2, 10);
  const fields = new Map(readTsv("dev", "fields").map((f) => [`${f.table}.${f.field}`, f]));
  const pick = (f) => [f.use_reference_qualifier, f.reference_qual, f.dependent_on_field];
  assert.deepEqual(pick(fields.get("incident.u_vendor")), ["simple", "vendor=true^active=true", ""]);
  assert.deepEqual(pick(fields.get("incident.u_approver")), ["advanced", "javascript:new x_app.Refs().approvers()", ""]);
  assert.deepEqual(pick(fields.get("incident.u_plain")), ["", "", ""], "the platform's default kind without a qualifier is not a qualifier");
  assert.deepEqual(pick(fields.get("incident.caller_id")), ["", "", ""], "rows without the new columns");
  const relations = readTsv("dev", "relations").filter((r) => r.table === "incident");
  assert.deepEqual(
    relations.map((r) => [r.field, r.type, r.target, r.qualifier_kind, r.dependent_on_field]),
    [
      ["caller_id", "reference", "sys_user", "", ""],
      ["u_vendor", "reference", "core_company", "simple", ""],
      ["u_approver", "reference", "sys_user", "advanced", ""],
      ["u_plain", "reference", "sys_user", "", ""],
      ["u_document", "document_id", "", "", "u_table"],
    ],
  );
});

test("code, flow and REST datasets store metadata columns; a flow trigger's table and condition come from trigger_inputs", () => {
  writeKnowledge("dev", "dev1", v2, 10);
  const br = readTsv("dev", "business_rules")[0];
  assert.deepEqual([br.advanced, br.filter_condition, br.sys_updated_on, br.scope], ["true", "active=true", "2026-01-02 03:04:05", "global"]);
  const ua = readTsv("dev", "ui_actions")[0];
  assert.deepEqual([ua.form_link, ua.condition, ua.scope], ["true", CONDITION, "global"], "stored as extracted (the extractor masks)");
  assert.deepEqual(readTsv("dev", "flows")[0], {
    sys_id: "f1",
    name: "Order flow",
    type: "flow",
    status: "published",
    active: "true",
    scope: "x_app",
    run_as: "system",
    sys_updated_on: "2026-01-02 03:04:05",
  });
  assert.deepEqual(
    readTsv("dev", "flow_triggers").map((t) => [t.sys_id, t.trigger_type, t.table, t.condition]),
    [
      ["tr1", "record_create", "incident", "active=true"],
      ["tr2", "record_update", "x_app_ticket", "state=3"],
      ["tr3", "scheduled", "", ""],
      ["tr4", "record_update", "incident", "u_ref=1^password=[REDACTED:secret]"],
    ],
  );
  const op = readTsv("dev", "rest_resources")[0];
  assert.deepEqual(
    [op.api, op.http_method, op.operation_uri, op.requires_authentication, op.requires_acl_authorization, op.scope],
    ["api1", "GET", "/api/x_app/v1/orders/{id}", "true", "false", "x_app"],
  );
  assert.deepEqual(readTsv("dev", "rest_messages")[0].scope, "x_app");
  assert.deepEqual(readTsv("dev", "rest_functions")[0], {
    sys_id: "fn1",
    rest_message: "rm1",
    name: "post",
    http_method: "POST",
    endpoint: "${base}/orders?key=1",
  });
  const meta = readMeta("dev");
  for (const file of ["flow_triggers", "rest_resources", "rest_messages", "rest_functions", "db_views", "db_view_tables", "remote_tables"])
    assert.ok(meta.counts[file] >= 1, file);
  const index = readFileSync(path.join(currentBuild("dev").dir, "INDEX.md"), "utf8");
  for (const file of ["flow_triggers", "rest_resources", "rest_messages", "rest_functions", "db_views", "db_view_tables", "remote_tables"])
    assert.match(index, new RegExp(`\\| ${file}\\.tsv \\| [1-9]`));
});

test("the extractor stores endpoints and conditions whole, with their secrets masked, before a page is stored", () => {
  const spec = (file) => DATASETS.find((d) => d.file === file);
  const [message] = redactRows(spec("rest_messages"), v2.datasets.rest_messages);
  assert.equal(message[2], "https://[REDACTED:secret]@api.vendor.example.com:8443/v2/orders?api_key=[REDACTED:secret]&page=[REDACTED:secret]");
  assert.equal(v2.datasets.rest_messages[0][2], ENDPOINT, "the input is not changed");
  const [action] = redactRows(spec("ui_actions"), v2.datasets.ui_actions);
  assert.equal(action[10], `u_header=[REDACTED:secret]^${LONG}`, "whole, the bearer token masked");
  const triggers = redactRows(spec("flow_triggers"), v2.datasets.flow_triggers).map((row) => row[4]);
  assert.deepEqual(
    triggers,
    [
      '{"table":"incident","condition":"active=true"}',
      '{"table":"x_app_ticket","condition":"state=3"}',
      "",
      '{"table":"incident","condition":"u_ref=1^password=[REDACTED:secret]"}',
    ],
    "only the table and the masked condition of a trigger are kept",
  );
  const [fn] = redactRows(spec("rest_functions"), [
    ["fn1", "rm1", "get", "GET", "user:pw@host.example.com/x?token=abc&sig=s1&q=a@b.example.com#access_token=eyJhbGciOi.eyJzdWIi.c2ln"],
  ]);
  // OD-21 P9: user info, every query value (names stay) and the fragment go; placeholders stay.
  assert.equal(fn[4], "[REDACTED:secret]@host.example.com/x?token=[REDACTED:secret]&sig=[REDACTED:secret]&q=[REDACTED:secret]#[REDACTED:secret]");
  assert.deepEqual(
    redactRows(spec("rest_functions"), [
      ["fn2", "rm1", "get", "GET", "${base_url}/v1/items?page=2"],
      ["fn3", "rm1", "get", "GET", "${base_url}/v1/items/${id}?page=${page}"],
    ]).map((row) => row[4]),
    ["${base_url}/v1/items?page=[REDACTED:secret]", "${base_url}/v1/items/${id}?page=${page}"],
  );
});

test("database views and remote tables are marked, a view missing from sys_db_object is added, and kb table shows a view's joins", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  const discovered = await runCli(["discover", "-i", "dev"], { env, fetchImpl: fakeInstance(v2).fetchImpl });
  assert.equal(discovered.exit, 0, JSON.stringify(discovered.json));
  const tables = new Map(readTsv("dev", "tables").map((t) => [t.name, t]));
  assert.deepEqual(tables.get("incident_sla_view"), {
    name: "incident_sla_view",
    label: "Incident SLA",
    parent: "",
    scope: "global",
    extendable: "false",
    kind: "view",
  });
  assert.equal(tables.get("x_app_ticket").kind, "remote");
  assert.equal(tables.get("incident").kind, "table");
  assert.equal(
    readTsv("dev", "rest_messages")[0].endpoint,
    "https://[REDACTED:secret]@api.vendor.example.com:8443/v2/orders?api_key=[REDACTED:secret]&page=[REDACTED:secret]",
    "masked on the way to the staging files",
  );
  assert.equal(readTsv("dev", "ui_actions")[0].condition, `u_header=[REDACTED:secret]^${LONG}`);
  // Nothing secret is stored (datasets, raw rows, indexes) or printed.
  const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const file of files(knowledgeDir("dev"))) {
    const bytes = readFileSync(file, "latin1");
    for (const secret of SECRETS) assert.ok(!bytes.includes(secret), `${secret} in ${file}`);
  }
  const shown = [
    await runCli(["kb", "page", "integrations/index", "-i", "dev"], { env }),
    await runCli(["kb", "grep", "vendor|u_header|password", "-i", "dev"], { env }),
  ];
  for (const out of shown) {
    assert.equal(out.exit, 0, out.stdout);
    assert.match(out.stdout, /\[REDACTED:secret\]/);
    for (const secret of SECRETS) assert.ok(!out.stdout.includes(secret), `${secret} printed`);
  }
  assert.deepEqual(
    readTsv("dev", "db_view_tables").map((j) => [j.view, j.table, j.prefix, j.left_join]),
    [
      ["incident_sla_view", "task_sla", "tsla", "true"],
      ["incident_sla_view", "incident", "inc", "false"],
    ],
  );
  const view = await runCli(["kb", "table", "incident_sla_view", "-i", "dev"], { env });
  assert.equal(view.exit, 0, view.stdout);
  assert.match(view.stdout, /kind: database view/);
  assert.match(view.stdout, /\| inc \| incident \| 100 \| no \|  \|\n\| tsla \| task_sla \| 200 \| yes \| tsla_task=inc_sys_id \|/);
  const remote = await runCli(["kb", "table", "x_app_ticket", "-i", "dev"], { env });
  assert.match(remote.stdout, /kind: remote table/);
  const plain = await runCli(["kb", "table", "incident", "-i", "dev"], { env });
  assert.ok(!plain.stdout.includes("kind:"), "a plain table has no marker");
});

test("the page script pages by a sys_id keyset; only the first page counts rows", () => {
  const spec = DATASETS.find((d) => d.file === "fields");
  const script = pageScript(spec, "0123abc");
  assert.match(script, /A = "0123abc", N = 10000;/);
  assert.match(script, /if \(A\) gr\.addQuery\('sys_id', '>', A\);\ngr\.orderBy\('sys_id'\);\ngr\.setLimit\(N\);/);
  assert.ok(!script.includes("chooseWindow"));
  assert.ok(!script.includes("GlideAggregate"));
  assert.match(script, /return \{ rows: rows, first: first, last: last \};/);
  const first = pageScript(spec, "");
  assert.match(first, /A = "", N = 10000;/);
  assert.match(first, /new GlideAggregate\(T\)/);
  assert.match(first, /gm\.addAggregate\('MAX', 'sys_updated_on'\);/);
  assert.match(first, /return \{ rows: rows, first: first, last: last, count: count, updated: updated \};/);
  assert.ok(!first.includes("sys_updated_on', '>='"));
  // The cursor comes from the instance: it is quoted as an ES5 string literal.
  assert.match(pageScript(spec, 'x"\u2028'), /A = "x\\"\\u2028",/);
  // B-802: a refresh reads the rows updated since a UTC time; the count and MAX still cover the whole query.
  const since = pageScript({ ...spec, since: "2026-12-01 10:00:00" }, "");
  assert.match(since, /var S = "2026-12-01 10:00:00";\n/);
  assert.match(since, /gr\.addQuery\('sys_updated_on', '>=', S\);/);
  assert.match(since, /ga\.addEncodedQuery\(Q\);/);
  assert.ok(!pageScript({ ...spec, since: "2026-12-01'); gs.log('x" }, "").includes("var S"), "only a date-time is used");
});

test("extract pages until a short page and tolerates optional datasets", async () => {
  const posted = [];
  const executor = {
    formFields: [],
    async exec(script) {
      posted.push(script);
      if (script.includes("glide.sys.default.tz")) return { ok: true, result: extracted.info, logs: [] };
      if (script.includes('"opt_table"')) return { ok: true, result: { missing: true, rows: [] }, logs: [] };
      return { ok: true, result: keysetPage([["a"], ["b"], ["c"]], script), logs: [] };
    },
  };
  const specs = [
    { file: "main", table: "main_table", query: "", fields: ["x"], pageSize: 2 },
    { file: "opt", table: "opt_table", query: "", fields: ["x"], pageSize: 2, optional: true },
  ];
  const out = await extract(executor, () => undefined, specs);
  assert.deepEqual(out.datasets.main, [["a"], ["b"], ["c"]]);
  assert.equal(out.datasets.opt, undefined);
  assert.match(out.warnings[0], /opt skipped: table opt_table does not exist/);
  assert.equal(posted.length, 4);
});

test("a skipped dataset keeps its reason with the platform's error line masked as a log line (B-250)", async () => {
  const executor = {
    formFields: [],
    async exec(script) {
      if (script.includes("glide.sys.default.tz")) return { ok: true, result: extracted.info, logs: [] };
      return { ok: false, failure: "script", ran: "yes", platformError: "Evaluator: login failed, password=hunter2", logs: [] };
    },
  };
  const out = await extract(executor, () => undefined, [{ file: "opt", table: "opt_table", query: "", fields: ["x"], pageSize: 2, optional: true }]);
  assert.deepEqual(out.warnings, ["opt skipped: Evaluator: login failed, password=[REDACTED:secret]"]);
});

test("a failing required dataset stops the extraction", async () => {
  const executor = {
    formFields: [],
    async exec(script) {
      if (script.includes("glide.sys.default.tz")) return { ok: true, result: extracted.info, logs: [] };
      return { ok: false, failure: "script", error: { message: "boom" }, logs: [] };
    },
  };
  await assert.rejects(
    extract(executor, () => undefined, [{ file: "main", table: "t", query: "", fields: ["x"], pageSize: 2 }]),
    /main: boom/,
  );
});

// --- B-015: discovery integrity ---

const PROFILE = { name: "dev", baseUrl: "https://dev1.service-now.com", user: "admin", password: "pw", protected: false, file: "" };
const ONE = [{ file: "main", table: "main_table", query: "", fields: ["x"], pageSize: 2 }];

/** A fake executor: `page(start, script)` answers each page script (`start`: the row index after the keyset cursor), `info` the instance script. */
function executorFor(page, ...infoOverride) {
  const info = infoOverride.length ? infoOverride[0] : extracted.info;
  const posted = [];
  return {
    posted,
    formFields: [],
    async exec(script) {
      posted.push(script);
      if (script.includes("glide.sys.default.tz")) return { ok: true, result: info, logs: [] };
      const { after } = pageRequest(script);
      return { ok: true, result: page(after ? parseInt(after, 16) + 1 : 0, script), logs: [] };
    },
  };
}

/** A fake instance that pages through `kb`; `answer(file, start, value)` may replace a page's answer. */
function fakeInstance(kb, answer = (_file, _start, value) => scriptResult(value), extra = {}) {
  return fakeFetch(
    scriptsBackground((call) => {
      const script = call.body.get("script");
      if (script.includes("glide.sys.default.tz")) return answer("info", 0, kb.info)(call);
      const spec = DATASETS.find((d) => d.table === pageRequest(script).table);
      const { after } = pageRequest(script);
      const rows = kb.datasets[spec.file];
      const value = rows ? keysetPage(rows, script) : { missing: true, rows: [] };
      return answer(spec.file, after ? parseInt(after, 16) + 1 : 0, value)(call);
    }, extra),
  );
}

const small = (pageSize) => DATASETS.map((spec) => ({ ...spec, pageSize }));
const kbParent = () => path.dirname(knowledgeDir("dev"));

test("instance info that is missing or of the wrong shape fails the extraction before any page", async () => {
  const bad = [undefined, null, "glide", [], { instanceName: "dev1" }, { ...extracted.info, build: "" }, { ...extracted.info, build: 7 }];
  for (const info of bad) {
    const executor = executorFor(() => ({ rows: [] }), info);
    await assert.rejects(
      extract(executor, () => undefined, ONE),
      /instance info is malformed/,
      JSON.stringify(info),
    );
    assert.equal(executor.posted.length, 1);
  }
});

test("a page without rows or with rows of the wrong arity fails a required dataset, never ends it", async () => {
  const bad = [
    undefined,
    null,
    {},
    { rows: "a,b" },
    { rows: [["a", "b"]] },
    { rows: [[1]] },
    { rows: ["a"] },
    { rows: [["a"]] },
    { rows: [["a"]], first: "", last: "" },
  ];
  for (const value of bad) {
    await assert.rejects(
      extract(
        executorFor(() => value),
        () => undefined,
        ONE,
      ),
      /main: page 1 is malformed/,
      JSON.stringify(value),
    );
  }
  const second = executorFor((start) => (start === 0 ? { rows: [["a"], ["b"]], first: fakeSysId(0), last: fakeSysId(1) } : { count: 0 }));
  await assert.rejects(
    extract(second, () => undefined, ONE),
    /main: page 2 is malformed: rows is not an array/,
  );
  const optional = await extract(
    executorFor(() => ({})),
    () => undefined,
    [{ ...ONE[0], optional: true }],
  );
  assert.equal(optional.datasets.main, undefined);
  assert.match(optional.warnings[0], /main skipped: page 1 is malformed/);
});

test("a table that ignores the keyset stops at the first page that does not advance", async () => {
  const executor = executorFor(() => ({ rows: [["a"], ["b"]], first: fakeSysId(0), last: fakeSysId(1), count: 1000 }));
  await assert.rejects(
    extract(executor, () => undefined, ONE),
    new RegExp(`main: page 2 does not start after sys_id ${fakeSysId(1)}; the table ignores the keyset`),
  );
  assert.equal(executor.posted.length, 3);
  const unordered = executorFor(() => ({ rows: [["a"], ["b"]], first: fakeSysId(1), last: fakeSysId(0) }));
  await assert.rejects(
    extract(unordered, () => undefined, ONE),
    /main: page 1 is not in sys_id order/,
  );
});

test("FIX-259: a page in an order without regard to case is kept and fixes that order for the rest of its dataset; a page in neither order fails", async () => {
  const id = (head, fill) => `${head}${fill.repeat(31)}`;
  // By code a capital sorts before every small letter; without regard to case "a…" comes before "B…".
  // Keyed by the keyset cursor: the first page, then the one after "B…", then none.
  const pages = (second) =>
    executorFor((_start, script) => {
      const { after } = pageRequest(script);
      if (!after) return { rows: [["a"], ["b"]], first: id("a", "a"), last: id("B", "B"), count: 4 };
      return after === id("B", "B") ? { ...second, rows: [["c"], ["d"]], count: 4 } : { rows: [], count: 4 };
    });
  const kept = await extract(pages({ first: id("C", "B"), last: id("D", "B") }), () => undefined, ONE);
  assert.deepEqual(kept.datasets.main, [["a"], ["b"], ["c"], ["d"]]);
  // "C0…" before "a…" is in code order only: once the first page fixed the order without regard to case, it fails.
  await assert.rejects(
    extract(pages({ first: id("C", "0"), last: id("a", "a") }), () => undefined, ONE),
    /main: page 2 is not in sys_id order/,
  );
  // "b…" before "A…" is in neither order.
  const neither = executorFor(() => ({ rows: [["a"], ["b"]], first: id("b", "b"), last: id("A", "A"), count: 2 }));
  await assert.rejects(
    extract(neither, () => undefined, ONE),
    /main: page 1 is not in sys_id order/,
  );
});

test("paging stops at the row count plus 10 %, or at the fixed cap without a count", async () => {
  const endless = (count) => (start) => ({
    rows: [[`a${start}`], [`b${start}`]],
    first: fakeSysId(start),
    last: fakeSysId(start + 1),
    ...(start === 0 && count ? { count } : {}),
  });
  const growing = executorFor(endless(4));
  await assert.rejects(
    extract(growing, () => undefined, ONE),
    /main: more than 3 pages of 2 rows/,
  );
  assert.equal(growing.posted.length, 1 + 3);
  const uncounted = executorFor(endless());
  await assert.rejects(
    extract(uncounted, () => undefined, ONE),
    /main: more than 400 pages/,
  );
  assert.equal(uncounted.posted.length, 1 + 400);
});

test("keyset paging never repeats or skips a row while rows are added and removed during the scan", async () => {
  // A live table, changed after every page: a row added before the cursor, the next row after
  // it removed, and a row added at the end. Offset paging would repeat or skip rows here.
  const table = new Map(Array.from({ length: 40 }, (_, i) => [fakeSysId(i * 10), `r${i * 10}`]));
  const removed = new Set();
  let changes = 0;
  const executor = {
    formFields: [],
    async exec(script) {
      if (script.includes("glide.sys.default.tz")) return { ok: true, result: extracted.info, logs: [] };
      const { after, size } = pageRequest(script);
      const ids = [...table.keys()]
        .sort()
        .filter((id) => id > after)
        .slice(0, size);
      const result = { rows: ids.map((id) => [table.get(id)]), first: ids[0] ?? "", last: ids.at(-1) ?? "" };
      const cursor = ids.at(-1) ?? after;
      changes++;
      table.set(fakeSysId(2 * changes + 1), `before${changes}`);
      const following = [...table.keys()].sort().find((id) => id > cursor);
      if (following) {
        removed.add(table.get(following));
        table.delete(following);
      }
      table.set(fakeSysId(1000 + changes), `added${changes}`);
      return { ok: true, result, logs: [] };
    },
  };
  const out = await extract(executor, () => undefined, [{ ...ONE[0], pageSize: 7 }]);
  const values = out.datasets.main.map(([value]) => value);
  assert.equal(new Set(values).size, values.length, "no row twice");
  const kept = Array.from({ length: 40 }, (_, i) => `r${i * 10}`).filter((value) => !removed.has(value));
  assert.deepEqual(
    kept.filter((value) => !values.includes(value)),
    [],
    "no unchanged row skipped",
  );
  assert.ok(
    values.some((value) => value.startsWith("added")),
    "rows added after the cursor are read",
  );
  assert.ok(!values.some((value) => value.startsWith("before")), "rows added behind the cursor are not");
  assert.ok(removed.size > 3, "several pages");
  assert.deepEqual(out.warnings, []);
});

test("knowledge that breaks an invariant is refused and the previous knowledge stays", () => {
  const previous = writeKnowledge("dev", "dev1", extracted, 10);
  const broken = {
    "0 tables": { ...extracted, datasets: { ...extracted.datasets, tables: [] } },
    "no sys_user": { ...extracted, datasets: { ...extracted.datasets, tables: extracted.datasets.tables.filter((r) => r[1] !== "sys_user") } },
    "few tables": { ...extracted, datasets: { ...extracted.datasets, tables: extracted.datasets.tables.slice(0, 99) } },
    "fields < tables": { ...extracted, datasets: { ...extracted.datasets, fields: extracted.datasets.fields.slice(0, 50) } },
    "empty build": { ...extracted, info: { ...extracted.info, build: " " } },
  };
  for (const [name, value] of Object.entries(broken)) {
    assert.throws(() => writeKnowledge("dev", "dev1", value, 10), /implausible/, name);
    assert.equal(readMeta("dev").discoveredAt, previous.discoveredAt, name);
    assert.deepEqual(readdirSync(kbParent()), ["dev"], name);
  }
  assert.throws(() => writeKnowledge("fresh", "dev1", broken["0 tables"], 10), /0 tables \(expected at least 100\)/);
  assert.equal(existsSync(knowledgeDir("fresh")), false);
});

test("discover builds plausible knowledge through the pages of a fake instance", async () => {
  const result = await discover(PROFILE, { fetchImpl: fakeInstance(extracted).fetchImpl, datasets: small(25) });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.meta.counts.tables, 100);
  assert.equal(readMeta("dev").info.build, "glide-test");
});

test("a required dataset failing after 3 pages keeps the previous knowledge and a checkpoint to resume, no build staging", async () => {
  const previous = writeKnowledge("dev", "dev1", extracted, 10);
  const failing = (file, start, value) => (file === "fields" && start === 75 ? scriptResult("not a page") : scriptResult(value));
  const result = await discover(PROFILE, { fetchImpl: fakeInstance(extracted, failing).fetchImpl, datasets: small(25) });
  assert.deepEqual([result.ok, result.failure, result.resumable, result.hint], [false, "extract", true, "ai-4-snow discover -i dev --resume"]);
  assert.match(result.message, /fields: page 4 is malformed/);
  assert.equal(readMeta("dev").discoveredAt, previous.discoveredAt);
  assert.deepEqual(readdirSync(kbParent()), ["dev"]);
  // No lock: only the claim of its epoch and the mark that it is done stay (B-022).
  assert.deepEqual(readdirSync(knowledgeDir("dev")).sort(), [BUILDS_DIR, LINEAGE_FILE, CURRENT_FILE, "lock.e1", "lock.r1", STAGING_DIR], "no lock");
  assert.equal(readdirSync(path.join(knowledgeDir("dev"), BUILDS_DIR)).length, 1);
});

test("discover against an instance that ignores the keyset ends with extract within the guard", async () => {
  const ignoring = (file, start, value) =>
    scriptResult(file === "tables" ? { rows: extracted.datasets.tables.slice(0, 25), first: fakeSysId(0), last: fakeSysId(24), count: 100 } : value);
  const instance = fakeInstance(extracted, ignoring);
  const result = await discover(PROFILE, { fetchImpl: instance.fetchImpl, datasets: small(25) });
  assert.deepEqual([result.ok, result.failure], [false, "extract"]);
  assert.match(result.message, /tables: page 2 does not start after sys_id/);
  assert.equal(readMeta("dev"), undefined);
});

// --- FIX-079: the POST hooks reach every script of a discover ---

const settle = () => new Promise((resolve) => setImmediate(resolve));
const scriptPosts = (instance) => instance.log().filter((key) => key === "POST sys.scripts.do").length;
const EARLY = "do not start it again";

test("each POST hook is called at its point for the info script and for every page; the early line stays, once (FIX-079)", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const events = [];
  // Every answer waits until the runner's poll (every 500 ms) has asked once.
  const polled = (file, start, value) => async (call) => {
    events.push(`post ${file} ${start}`);
    await settle();
    t.mock.timers.tick(500);
    await settle();
    return scriptResult(value)(call);
  };
  const postHooks = {
    beforePost: ({ instance }) => void events.push(`before ${instance}`),
    onPostSent: ({ instance }) => void events.push(`sent ${instance}`),
    pollStop: () => {
      events.push("poll");
      return false;
    },
  };
  const lines = [];
  const progress = (line) => {
    lines.push(line);
    if (line.includes(EARLY)) events.push("early line");
  };
  const hooked = fakeInstance(extracted, polled);
  const result = await discover(PROFILE, { fetchImpl: hooked.fetchImpl, datasets: small(25), postHooks, progress });
  assert.equal(result.ok, true, result.message);
  const scripts = ["info 0", ...pagesPosted(hooked)];
  assert.ok(scripts.length > DATASETS.length, "the info script and more than one page of a dataset");
  assert.deepEqual(
    events,
    scripts.flatMap((script, n) => ["before dev", `post ${script}`, ...(n === 0 ? ["early line"] : []), "sent dev", "poll"]),
  );
  assert.equal(lines.filter((line) => line.includes(EARLY)).length, 1);

  // Without a fill: the same requests, result and lines.
  const bare = fakeInstance(extracted);
  const plainLines = [];
  const plain = await discover({ ...PROFILE, name: "bare" }, { fetchImpl: bare.fetchImpl, datasets: small(25), progress: (line) => plainLines.push(line) });
  assert.deepEqual(bare.log(), hooked.log());
  assert.deepEqual([plain.ok, plain.warnings, plain.meta.counts], [true, result.warnings, result.meta.counts]);
  const stable = (all) => all.filter((line) => !line.includes(EARLY));
  assert.deepEqual(stable(plainLines), stable(lines));
});

test("a refusal or a stop of a POST hook at a page ends the discover there, with its checkpoint (FIX-079)", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let asked = 0;
  const refusing = fakeInstance(extracted);
  const beforePost = () => {
    if (++asked === 4) throw new Error("stopped by the test");
  };
  const refused = await discover(PROFILE, { fetchImpl: refusing.fetchImpl, datasets: small(25), postHooks: { beforePost } });
  assert.deepEqual([refused.ok, refused.resumable, asked, scriptPosts(refusing)], [false, true, 4, 3]);
  assert.match(refused.message, /stopped by the test/);

  let polls = 0;
  const held = (file, _start, value) => async (call) => {
    if (file === "info") return scriptResult(value)(call);
    await settle();
    t.mock.timers.tick(500);
    return new Promise((_resolve, reject) => call.signal?.addEventListener("abort", () => reject(call.signal.reason)));
  };
  const stopping = fakeInstance(extracted, held, { "GET cancel_my_transaction.do": { body: "" } });
  const pollStop = () => ++polls > 0;
  const stopped = await discover({ ...PROFILE, name: "stop" }, { fetchImpl: stopping.fetchImpl, datasets: small(25), postHooks: { pollStop } });
  assert.deepEqual([stopped.ok, stopped.failure, polls, scriptPosts(stopping)], [false, "interrupted", 1, 2]);
});

test("the hooks of a class instance, whose methods are its prototype's, are called too, in a resumed and an incremental discover as well (FIX-079)", async () => {
  class Hooks {
    beforePost() {
      before++;
    }
    onPostSent() {
      sent++;
    }
    pollStop() {
      return false;
    }
  }
  let before = 0;
  let sent = 0;
  const run = async (instance, options) => {
    before = sent = 0;
    const result = await discover(PROFILE, { fetchImpl: instance.fetchImpl, datasets: small(25), postHooks: new Hooks(), ...options });
    assert.ok(scriptPosts(instance) > 1);
    assert.deepEqual([before, sent], [scriptPosts(instance), scriptPosts(instance)]);
    return result;
  };
  const failing = (file, start, value) => scriptResult(file === "fields" && start === 75 ? "not a page" : value);
  assert.equal((await run(fakeInstance(extracted, failing))).resumable, true);
  const resumed = await run(fakeInstance(extracted), { resume: true });
  assert.deepEqual([resumed.ok, resumed.resumedAt?.dataset], [true, "fields"]);
  // An instance that knows when each row changed, so that the second discover reads only the changed ones.
  const live = liveInstance(extracted);
  const answering = () => fakeFetch(scriptsBackground(async (call) => scriptResult((await live.executor.exec(call.body.get("script"))).result)(call)));
  assert.equal((await run(answering())).ok, true);
  const refreshed = await run(answering(), { incremental: true });
  assert.deepEqual([refreshed.ok, refreshed.refresh?.mode], [true, "incremental"], refreshed.refresh?.reason);

  class Refusing extends Hooks {
    beforePost() {
      throw new Error("refused by a class");
    }
  }
  const refusing = fakeInstance(extracted);
  const refused = await discover({ ...PROFILE, name: "class" }, { fetchImpl: refusing.fetchImpl, datasets: small(25), postHooks: new Refusing() });
  assert.deepEqual([refused.ok, scriptPosts(refusing)], [false, 0]);
});

test("the early line and a given onPostSent do not keep each other from their call; a failure is a warning (FIX-079)", async () => {
  const failed = (result, why) => result.warnings.filter((warning) => warning.includes("onPostSent") && warning.includes(why)).length;
  const lines = [];
  const throwing = fakeInstance(extracted);
  const first = await discover(PROFILE, {
    fetchImpl: throwing.fetchImpl,
    datasets: small(25),
    progress: (line) => lines.push(line),
    postHooks: {
      onPostSent: () => {
        throw new Error("no report");
      },
    },
  });
  assert.equal(first.ok, true, first.message);
  assert.equal(lines.filter((line) => line.includes(EARLY)).length, 1);
  assert.ok(failed(first, "no report") >= 1, JSON.stringify(first.warnings));

  const rejecting = await discover(
    { ...PROFILE, name: "rejecting" },
    { fetchImpl: fakeInstance(extracted).fetchImpl, datasets: small(25), postHooks: { onPostSent: () => Promise.reject(new Error("no late report")) } },
  );
  assert.equal(rejecting.ok, true, rejecting.message);
  assert.ok(failed(rejecting, "no late report") >= 1, JSON.stringify(rejecting.warnings));

  let sent = 0;
  const closed = fakeInstance(extracted);
  const second = await discover(
    { ...PROFILE, name: "closed" },
    {
      fetchImpl: closed.fetchImpl,
      datasets: small(25),
      progress: (line) => {
        if (line.includes(EARLY)) throw new Error("stderr is closed");
      },
      postHooks: { onPostSent: () => void sent++ },
    },
  );
  assert.equal(second.ok, true, second.message);
  assert.equal(sent, scriptPosts(closed));
  assert.equal(failed(second, "stderr is closed"), 1);
});

// --- B-308: streaming, resumable discover ---

/** The page scripts a fake instance answered, as "<dataset> <first row index>". */
const pagesPosted = (instance) =>
  instance.calls
    .filter((call) => call.key === "POST sys.scripts.do" && !call.body.get("script").includes("glide.sys.default.tz"))
    .map((call) => {
      const { table, after } = pageRequest(call.body.get("script"));
      return `${DATASETS.find((d) => d.table === table).file} ${after ? parseInt(after, 16) + 1 : 0}`;
    });

test("an interruption at page N resumes at page N, without fetching the finished datasets again", async () => {
  const controller = new AbortController();
  const interrupting = (file, start, value) => {
    if (file === "fields" && start === 75) {
      controller.abort();
      throw Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
    }
    return scriptResult(value);
  };
  const first = await discover(PROFILE, { fetchImpl: fakeInstance(extracted, interrupting).fetchImpl, datasets: small(25), signal: controller.signal });
  assert.deepEqual([first.ok, first.failure, first.resumable], [false, "interrupted", true]);
  assert.equal(readMeta("dev"), undefined);

  const instance = fakeInstance(extracted);
  const resumed = await discover(PROFILE, { fetchImpl: instance.fetchImpl, datasets: small(25), resume: true });
  assert.equal(resumed.ok, true, resumed.message);
  assert.deepEqual(resumed.resumedAt, { dataset: "fields", page: 4 });
  const pages = pagesPosted(instance);
  assert.equal(pages[0], "fields 75", "the first page asked for is page 4 of fields");
  assert.ok(!pages.some((page) => /^(scopes|tables) /.test(page)), "finished datasets are not fetched again");
  assert.equal(resumed.meta.counts.fields, extracted.datasets.fields.length);
  assert.equal(resumed.meta.counts.tables, extracted.datasets.tables.length);
  assert.deepEqual(
    readTsv("dev", "fields").map((f) => `${f.table}.${f.field}`),
    extracted.datasets.fields.map((r) => `${r[0]}.${r[1]}`),
  );
  assert.deepEqual(
    readdirSync(knowledgeDir("dev")).sort(),
    [BUILDS_DIR, LINEAGE_FILE, CURRENT_FILE, "lock.e1", "lock.e2", "lock.r1", "lock.r2"],
    "the staging is gone",
  );
});

// B-033: an abort while a discover page is out cancels that page's transaction, then signs out, and no
// other page goes; a page that came back complete although the abort came while it was out gets no
// cancel (B-232), and still no other page goes. The checkpoint stays either way.
test("an abort during a discover page: its cancel, then the logout, and no other page; no cancel after a complete page (B-033)", async () => {
  for (const [landing, out, tail] of [
    ["while the page is out", true, ["POST sys.scripts.do", "GET cancel_my_transaction.do", "GET logout.do"]],
    ["on a page that still came back complete", false, ["POST sys.scripts.do", "GET logout.do"]],
  ]) {
    const controller = new AbortController();
    const interrupting = (file, start, value) => {
      if (file === "fields" && start === 75) {
        controller.abort();
        if (out) throw Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
      }
      return scriptResult(value);
    };
    const instance = fakeInstance(extracted, interrupting, { "GET cancel_my_transaction.do": { body: "" } });
    const result = await discover(PROFILE, { fetchImpl: instance.fetchImpl, datasets: small(25), signal: controller.signal });
    assert.deepEqual([result.ok, result.failure, result.resumable], [false, "interrupted", true], landing);
    assert.equal(pagesPosted(instance).at(-1), "fields 75", `${landing}: no page after the abort`);
    assert.deepEqual(instance.log().slice(-tail.length), tail, landing);
    assert.deepEqual(instance.unexpected, [], landing);
  }
});

// B-233 (OD-23 Q6): each script a discover posts has 120 s. A page past it is cancelled, once; the discover stops at
// its checkpoint, resumable, and never retries on its own; --resume continues from that page.
test(
  "a hanging discover page is cancelled at 120 s, once, and the discover stops at its checkpoint; --resume continues from it (B-233)",
  { timeout: 10_000 },
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    let reached;
    const hanging = new Promise((resolve) => (reached = resolve));
    const hang = (file, start, value) =>
      file === "fields" && start === 75
        ? (call) => new Promise((_resolve, reject) => (call.signal.addEventListener("abort", () => reject(new Error("aborted"))), reached()))
        : scriptResult(value);
    const instance = fakeInstance(extracted, hang, { "GET cancel_my_transaction.do": { body: "" } });
    const running = discover(PROFILE, { fetchImpl: instance.fetchImpl, datasets: small(25) });
    await hanging;
    await settle();
    t.mock.timers.tick(119_999);
    await settle();
    assert.equal(instance.log().at(-1), "POST sys.scripts.do", "the page still has its 120 s");
    t.mock.timers.tick(1);
    for (let turn = 0; turn < 100 && !instance.log().includes("GET logout.do"); turn++) await settle();
    assert.deepEqual(instance.log().slice(-3), ["POST sys.scripts.do", "GET cancel_my_transaction.do", "GET logout.do"]);
    const result = await running;
    t.mock.timers.reset();
    assert.deepEqual([result.ok, result.failure, result.resumable, result.hint], [false, "timeout", true, "ai-4-snow discover -i dev --resume"]);
    assert.match(result.message, /^No answer within 120s during post; /);
    assert.equal(instance.log().filter((key) => key === "GET cancel_my_transaction.do").length, 1, "one cancel");
    assert.equal(pagesPosted(instance).at(-1), "fields 75", "no page after it, and no retry");
    assert.equal(readMeta("dev"), undefined, "nothing was published");

    const again = fakeInstance(extracted);
    const resumed = await discover(PROFILE, { fetchImpl: again.fetchImpl, datasets: small(25), resume: true });
    assert.equal(resumed.ok, true, resumed.message);
    assert.deepEqual(resumed.resumedAt, { dataset: "fields", page: 4 });
    assert.equal(pagesPosted(again)[0], "fields 75", "the page past its deadline is asked for first");
    assert.equal(resumed.meta.counts.fields, extracted.datasets.fields.length);
  },
);

test("a page appended after the last checkpoint is dropped on resume", async () => {
  const failing = (file, start, value) => (file === "fields" && start === 50 ? scriptResult("not a page") : scriptResult(value));
  await discover(PROFILE, { fetchImpl: fakeInstance(extracted, failing).fetchImpl, datasets: small(25) });
  // A crash between appending page 3 and recording it leaves extra rows in the staged file.
  const staged = path.join(knowledgeDir("dev"), STAGING_DIR, "fields.tsv");
  writeFileSync(staged, readFileSync(staged, "utf8") + "partial\trow\n");
  const resumed = await discover(PROFILE, { fetchImpl: fakeInstance(extracted).fetchImpl, datasets: small(25), resume: true });
  assert.equal(resumed.ok, true, resumed.message);
  assert.deepEqual(resumed.resumedAt, { dataset: "fields", page: 3 });
  assert.equal(resumed.meta.counts.fields, extracted.datasets.fields.length);
  assert.ok(!readTsv("dev", "fields").some((f) => f.table === "partial"));
});

test("--resume starts over when the build changed, and a plain discover discards the checkpoint", async () => {
  const failing = (file, start, value) => (file === "fields" && start === 25 ? scriptResult("not a page") : scriptResult(value));
  await discover(PROFILE, { fetchImpl: fakeInstance(extracted, failing).fetchImpl, datasets: small(25) });
  const upgraded = fakeInstance(next);
  const result = await discover(PROFILE, { fetchImpl: upgraded.fetchImpl, datasets: small(25), resume: true });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.resumedAt, undefined);
  assert.match(result.warnings[0], /cannot resume: the instance build changed since the checkpoint \(glide-test → glide-next\); starting from the first page/);
  assert.equal(pagesPosted(upgraded)[0], "scopes 0");

  await discover(PROFILE, { fetchImpl: fakeInstance(extracted, failing).fetchImpl, datasets: small(25) });
  const fresh = fakeInstance(extracted);
  const plain = await discover(PROFILE, { fetchImpl: fresh.fetchImpl, datasets: small(25) });
  assert.equal(plain.ok, true);
  assert.deepEqual(plain.warnings, sqliteStatus().sqlite ? undefined : [indexNotice(sqliteStatus().reason)]);
  assert.equal(pagesPosted(fresh)[0], "scopes 0");
  const nothing = await discover(PROFILE, { fetchImpl: fakeInstance(extracted).fetchImpl, datasets: small(25), resume: true });
  assert.match(nothing.warnings[0], /cannot resume: nothing to resume/);
});

// --- FIX-021: the checkpoint keeps the instance's identity ---

const ALPHA = { instanceName: "dev-alpha", instanceId: fakeSysId(0xa1) };
/** An instance that answers `info` and lists a field of its own first, so a build that mixes two instances holds both. */
const instanceOf = (info, field) => ({
  ...extracted,
  info: { ...extracted.info, ...info },
  datasets: { ...extracted.datasets, fields: [["incident", field, "Marker", "string", "", "40", "0", "0", "1", "0", "global"], ...extracted.datasets.fields] },
});
const alpha = instanceOf(ALPHA, "u_alpha");
/** Page 3 of fields is malformed: two pages of it stay staged. */
const failingAtPage3 = (file, start, value) => (file === "fields" && start === 50 ? scriptResult("not a page") : scriptResult(value));
const fieldNames = () => readTsv("dev", "fields").map((f) => f.field);
const CLONE_MESSAGE =
  "cannot resume: the instance behind profile \"dev\" no longer matches the one the interrupted discover read (clone or reset suspected). Its staged rows were deleted and nothing was published. The user should re-check the profile's credentials and data class (it may now hold another instance's data), then run a full discover: ai-4-snow discover -i dev";

test("--resume after the instance_name or instance_id changed stops with the clone message: the staged rows go, no build is published, no resume is offered, and kb flags the current build", async () => {
  for (const changed of [{ instanceName: "dev-beta" }, { instanceId: fakeSysId(0xb2) }]) {
    const env = { AI4SNOW_HOME: tempDir("ai4snow-kb-") };
    process.env.AI4SNOW_HOME = env.AI4SNOW_HOME;
    writeInstance(env, "dev");
    assert.equal((await discover(PROFILE, { fetchImpl: fakeInstance(alpha).fetchImpl, datasets: small(25) })).ok, true);
    assert.equal((await discover(PROFILE, { fetchImpl: fakeInstance(alpha, failingAtPage3).fetchImpl, datasets: small(25) })).resumable, true);
    const [current, before] = [pointer(), builds()];
    const reported = { ...ALPHA, ...changed };
    const cloned = fakeInstance(instanceOf(reported, "u_beta"));
    const result = await discover(PROFILE, { fetchImpl: cloned.fetchImpl, datasets: small(25), resume: true });
    const label = JSON.stringify(changed);
    assert.deepEqual([result.ok, result.failure, result.message], [false, "extract", CLONE_MESSAGE], label);
    assert.deepEqual([result.resumable, result.hint, result.warnings], [undefined, undefined, undefined], label);
    assert.deepEqual(pagesPosted(cloned), [], "no page was read");
    assert.equal(existsSync(path.join(knowledgeDir("dev"), STAGING_DIR)), false, "the staged rows are deleted");
    assert.deepEqual([pointer(), builds()], [current, before], "no build was published");
    // B-312, as after a run: live.json holds what the instance reported, and the current build is stale.
    const live = JSON.parse(readFileSync(path.join(knowledgeDir("dev"), LIVE_FILE), "utf8"));
    assert.deepEqual([live.instanceName, live.instanceId], [reported.instanceName, reported.instanceId], label);
    assert.match(readFileSync(path.join(knowledgeDir("dev"), STALE_FILE), "utf8"), new RegExp(`build=${current} stale=identity`), label);
    const status = await runCli(["kb", "status", "-i", "dev"], { env });
    assert.deepEqual([status.exit, status.json.kb.stale.reason], [0, "identity"], label);
    assert.equal((await runCli(["kb", "table", "incident", "-i", "dev"], { env })).exit, 64, "kb no longer serves the build");
  }
  // An open handle (Windows) keeps the staged rows and live.json cannot be written: the clone failure stands, says
  // the rows could not all be deleted, warns as a run does, and still offers no --resume.
  const staged = path.join(knowledgeDir("dev"), STAGING_DIR);
  const liveFile = path.join(knowledgeDir("dev"), LIVE_FILE);
  await discover(PROFILE, { fetchImpl: fakeInstance(alpha, failingAtPage3).fetchImpl, datasets: small(25) });
  const { rmSync: realRm, writeFileSync: realWrite } = fs;
  fs.rmSync = function (file, ...rest) {
    if (file === staged) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
    return realRm.call(this, file, ...rest);
  };
  fs.writeFileSync = function (file, ...rest) {
    if (String(file).startsWith(liveFile)) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    return realWrite.call(this, file, ...rest);
  };
  syncBuiltinESMExports();
  let kept;
  try {
    const cloned = fakeInstance(instanceOf({ ...ALPHA, instanceName: "dev-beta" }, "u_beta"));
    kept = await discover(PROFILE, { fetchImpl: cloned.fetchImpl, datasets: small(25), resume: true });
  } finally {
    fs.rmSync = realRm;
    fs.writeFileSync = realWrite;
    syncBuiltinESMExports();
  }
  assert.deepEqual([kept.ok, kept.failure, kept.resumable, kept.hint], [false, "extract", undefined, undefined]);
  assert.match(kept.message, /\(clone or reset suspected\)\. Its staged rows could not all be deleted and nothing was published\. The user should/);
  assert.deepEqual(kept.warnings, ["knowledge marker not written: EACCES"]);
  assert.ok(existsSync(path.join(staged, CHECKPOINT_FILE)));
});

test("--resume with the same instance_name and instance_id continues where it stopped; they compare trimmed and case-insensitive", async () => {
  for (const same of [ALPHA, { ...ALPHA, instanceName: " DEV-Alpha " }]) {
    await discover(PROFILE, { fetchImpl: fakeInstance(alpha, failingAtPage3).fetchImpl, datasets: small(25) });
    const instance = fakeInstance(instanceOf(same, "u_alpha"));
    const resumed = await discover(PROFILE, { fetchImpl: instance.fetchImpl, datasets: small(25), resume: true });
    assert.equal(resumed.ok, true, resumed.message);
    assert.deepEqual(resumed.resumedAt, { dataset: "fields", page: 3 }, JSON.stringify(same));
    assert.equal(pagesPosted(instance)[0], "fields 50", "page 3 of fields is the first page read");
    assert.ok(!resumed.warnings?.some((warning) => warning.startsWith("cannot resume")), JSON.stringify(resumed.warnings));
    assert.equal(resumed.meta.counts.fields, alpha.datasets.fields.length);
  }
});

test("a checkpoint that cannot show which instance its rows came from is not resumed: the discover starts over and publishes the live instance's rows only", async () => {
  const withoutIdentity = () => {
    const file = path.join(knowledgeDir("dev"), STAGING_DIR, CHECKPOINT_FILE);
    const { instanceName: _name, instanceId: _id, ...older } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(older));
  };
  const cases = [
    {
      // As a version before FIX-021 wrote it.
      staged: alpha,
      edit: withoutIdentity,
      live: instanceOf({ instanceName: "dev-beta", instanceId: fakeSysId(0xb2) }, "u_beta"),
      reason: "the checkpoint does not record which instance its rows were read from (an older version wrote it)",
    },
    {
      // The instance now reports an instance_id that the interrupted discover did not get.
      staged: instanceOf({ ...ALPHA, instanceId: "" }, "u_alpha"),
      live: instanceOf(ALPHA, "u_beta"),
      reason: "the checkpoint cannot be matched with the instance: only one of them reports an instance_id",
    },
    {
      // Nothing is known on both sides: nothing shows it is the same instance.
      staged: instanceOf({ ...ALPHA, instanceId: "" }, "u_alpha"),
      live: instanceOf({ instanceName: "", instanceId: "" }, "u_beta"),
      reason: "the checkpoint cannot be matched with the instance: only one of them reports an instance_name",
    },
  ];
  for (const { staged, edit, live, reason } of cases) {
    process.env.AI4SNOW_HOME = tempDir("ai4snow-kb-");
    await discover(PROFILE, { fetchImpl: fakeInstance(staged, failingAtPage3).fetchImpl, datasets: small(25) });
    edit?.();
    const instance = fakeInstance(live);
    const result = await discover(PROFILE, { fetchImpl: instance.fetchImpl, datasets: small(25), resume: true });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.resumedAt, undefined);
    assert.equal(result.warnings[0], `cannot resume: ${reason}; starting from the first page`);
    assert.equal(pagesPosted(instance)[0], "scopes 0");
    assert.deepEqual([fieldNames().includes("u_beta"), fieldNames().includes("u_alpha")], [true, false], reason);
    assert.equal(result.identity.fingerprint.instanceName, live.info.instanceName);
  }
});

/** The profile `dev` once it points to another host: its knowledge folder stays the same. */
const MOVED = { ...PROFILE, baseUrl: "https://example.service-now.com" };

test("a checkpoint of another host is no clone stop: --resume starts over with the host notice, as before FIX-021", async () => {
  await discover(PROFILE, { fetchImpl: fakeInstance(alpha, failingAtPage3).fetchImpl, datasets: small(25) });
  const instance = fakeInstance(instanceOf({ instanceName: "dev-beta", instanceId: fakeSysId(0xb2) }, "u_beta"));
  const result = await discover(MOVED, { fetchImpl: instance.fetchImpl, datasets: small(25), resume: true });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.resumedAt, undefined);
  assert.equal(result.warnings[0], "cannot resume: the checkpoint is of host dev1.service-now.com; starting from the first page");
  assert.equal(pagesPosted(instance)[0], "scopes 0");
  assert.deepEqual([fieldNames().includes("u_beta"), fieldNames().includes("u_alpha")], [true, false]);
});

test("a clone stop seen through another host leaves the clone recorded for the build's own host: STALE.md stays and kb status still says identity", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  const root = knowledgeDir("dev");
  const markers = () => [LIVE_FILE, STALE_FILE].map((file) => readFileSync(path.join(root, file), "utf8"));
  // On the build's host: a build of dev-alpha, then a clone stop that records dev-beta.
  assert.equal((await discover(PROFILE, { fetchImpl: fakeInstance(alpha).fetchImpl, datasets: small(25) })).ok, true);
  await discover(PROFILE, { fetchImpl: fakeInstance(alpha, failingAtPage3).fetchImpl, datasets: small(25) });
  const cloned = fakeInstance(instanceOf({ ...ALPHA, instanceName: "dev-beta" }, "u_beta"));
  assert.equal((await discover(PROFILE, { fetchImpl: cloned.fetchImpl, datasets: small(25), resume: true })).failure, "extract");
  const recorded = markers();
  // The profile then points to another host, whose identity changes between a discover there and its --resume.
  const other = { instanceName: "dev-gamma", instanceId: fakeSysId(0xc3) };
  await discover(MOVED, { fetchImpl: fakeInstance(instanceOf(other, "u_gamma"), failingAtPage3).fetchImpl, datasets: small(25) });
  const changed = fakeInstance(instanceOf({ ...other, instanceName: "dev-delta" }, "u_delta"));
  const stopped = await discover(MOVED, { fetchImpl: changed.fetchImpl, datasets: small(25), resume: true });
  assert.deepEqual([stopped.ok, stopped.failure, stopped.warnings], [false, "extract", undefined]);
  assert.deepEqual(markers(), recorded, "live.json and STALE.md of the build's host stay");
  const status = await runCli(["kb", "status", "-i", "dev"], { env });
  assert.deepEqual([status.exit, status.json.kb.stale.reason], [0, "identity"]);
});

test("a clone stop whose instance lock was taken over deletes and records nothing (B-022): busy, the staged rows stay for the new holder", async () => {
  assert.equal((await discover(PROFILE, { fetchImpl: fakeInstance(alpha).fetchImpl, datasets: small(25) })).ok, true);
  await discover(PROFILE, { fetchImpl: fakeInstance(alpha, failingAtPage3).fetchImpl, datasets: small(25) });
  const cloned = gated(fakeInstance(instanceOf({ ...ALPHA, instanceName: "dev-beta" }, "u_beta")).fetchImpl);
  const running = discover(PROFILE, { fetchImpl: cloned.fetchImpl, datasets: small(25), resume: true });
  // Meanwhile another discover, whose clock is past this one's TTL, takes the lock over.
  const taker = acquireLock(lockFile("dev"), { now: () => Date.now() + DISCOVER_LOCK_TTL_MS + 1000, pid: process.ppid });
  cloned.open();
  const result = await running;
  assert.deepEqual([result.ok, result.failure, result.startedAt], [false, "busy", taker.info.startedAt]);
  assert.ok(existsSync(path.join(knowledgeDir("dev"), STAGING_DIR, CHECKPOINT_FILE)), "the staged rows stay");
  assert.equal(existsSync(path.join(knowledgeDir("dev"), LIVE_FILE)), false, "no live identity was recorded");
  assert.equal(taker.held(), true, "the new holder's lock is left alone");
  taker.release();
});

// --- B-802: incremental refresh ---

/**
 * A live fake instance over `kb` whose rows carry a sys_id (their own sys_id column, else a
 * generated one written into it) and a sys_updated_on an hour apart; it honours a page
 * script's `since`, answers the watermark of the whole query, and can change its rows. `since`
 * holds what the last first page of each dataset asked for ("" for every row).
 */
function liveInstance(kb) {
  let clock = Date.parse("2026-11-01T00:00:00Z");
  const tick = () => new Date((clock += 3_600_000)).toISOString().replace("T", " ").slice(0, 19);
  const data = {};
  for (const spec of DATASETS) {
    const rows = kb.datasets[spec.file];
    if (!rows) continue;
    const at = spec.fields.indexOf("sys_id");
    data[spec.file] = rows.map((row, i) => {
      const full = [...row, ...Array(Math.max(0, spec.fields.length - row.length)).fill("")];
      if (at >= 0 && !full[at]) full[at] = fakeSysId(i * 16);
      return { id: at >= 0 ? full[at] : fakeSysId(i * 16), at: tick(), row: full };
    });
  }
  const changed = [];
  const asked = {};
  const executor = {
    formFields: [],
    async exec(script) {
      if (script.includes("glide.sys.default.tz")) return { ok: true, result: instance.info, logs: [] };
      const { table, after, size } = pageRequest(script);
      const spec = DATASETS.find((d) => d.table === table);
      const since = /^var S = "([^"]+)";$/m.exec(script)?.[1] ?? "";
      if (!after) asked[spec.file] = since;
      const all = data[spec.file];
      if (!all) return { ok: true, result: { missing: true, rows: [] }, logs: [] };
      const sorted = [...all].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      const page = sorted.filter((r) => r.at >= since && (!after || r.id > after)).slice(0, size);
      if (since) changed.push(...page.map((r) => `${spec.file}:${r.id}`));
      const ids = page.length ? { first: page[0].id, last: page.at(-1).id } : { first: "", last: "" };
      const first = after ? {} : { count: all.length, updated: all.reduce((max, r) => (r.at > max ? r.at : max), "") };
      return { ok: true, result: { rows: page.map((r) => r.row), ...ids, ...first }, logs: [] };
    },
  };
  const instance = {
    info: kb.info,
    changed,
    since: asked,
    executor,
    session: async (work) => ({ ok: true, value: await work(executor) }),
    update(file, find, change, at = tick()) {
      const row = data[file].find((r) => find(r.row));
      change(row.row);
      row.at = at;
    },
    insert(file, row, id) {
      const spec = DATASETS.find((d) => d.file === file);
      const full = [...row, ...Array(Math.max(0, spec.fields.length - row.length)).fill("")];
      if (spec.fields.includes("sys_id")) full[spec.fields.indexOf("sys_id")] = id;
      data[file].push({ id, at: tick(), row: full });
    },
    remove(file, find) {
      data[file] = data[file].filter((r) => !find(r.row));
    },
  };
  return instance;
}

test("discover --incremental reads only the changed rows and builds what a full discover builds", async () => {
  const live = liveInstance(extracted);
  const first = await discover(PROFILE, { session: live.session, datasets: small(25) });
  assert.equal(first.ok, true, first.message);
  assert.deepEqual(first.refresh, { mode: "full" });
  assert.equal(first.meta.refresh.mode, "full");
  assert.ok(first.meta.refresh.datasets.fields.updated, "every build records each dataset's watermark");

  live.update(
    "fields",
    (r) => r[0] === "task" && r[1] === "number",
    (r) => (r[2] = "Task number"),
  );
  live.insert("fields", ["task", "u_priority", "Priority", "integer", "", "40", "0", "0", "1", "0", "global"], fakeSysId(1));
  live.update(
    "business_rules",
    (r) => r[0] === "b1",
    (r) => (r[2] = "Set caller v2"),
  );
  const refreshed = await discover(PROFILE, { session: live.session, datasets: small(25), incremental: true });
  assert.equal(refreshed.ok, true, refreshed.message);
  const { readInFull, ...refresh } = refreshed.refresh;
  assert.deepEqual(refresh, { mode: "incremental", base: first.meta.buildId, changed: live.changed.length });
  // The changed rows, and the newest row of each dataset again (the overlap); scopes and code metadata are read in full.
  assert.ok(live.changed.includes(`fields:${fakeSysId(1)}`));
  assert.ok(readInFull.some(({ dataset }) => dataset === "business_rules") && !live.changed.some((id) => id.startsWith("business_rules:")));
  assert.ok(live.changed.length < 15, live.changed.join(" "));
  assert.ok(!live.changed.some((id) => id.startsWith("scopes:")));
  assert.equal(refreshed.meta.refresh.base, first.meta.buildId);
  assert.equal(refreshed.meta.refresh.fullAt, first.meta.discoveredAt);
  assert.equal(readTsv("dev", "fields").find((f) => f.table === "task" && f.field === "number").label, "Task number");
  assert.ok(readTsv("dev", "fields").some((f) => f.field === "u_priority"));
  assert.ok(existsSync(path.join(knowledgeDir("dev"), BUILDS_DIR, first.meta.buildId, "meta.json")), "the base build stays as it was");

  const full = await discover({ ...PROFILE, name: "full" }, { session: live.session, datasets: small(25) });
  sameKnowledge(refreshed, full);
});

/** The code metadata that every refresh reads in full until B-333 and B-319 ship (B-328). */
const CODE = ["business_rules", "script_includes", "client_scripts", "ui_actions", "flows", "flow_triggers"];

test("discover --incremental reads the six code metadata datasets without `since` and the others with it, and takes in a rule edited with an old update time (B-328)", async () => {
  // A row in every dataset, so that each has a watermark.
  const datasets = Object.fromEntries(
    DATASETS.map(({ file, fields }) => [
      file,
      extracted.datasets[file]?.length ? extracted.datasets[file] : [fields.map((name) => (name === "sys_id" ? "" : "x"))],
    ]),
  );
  const live = liveInstance({ ...extracted, datasets });
  const first = await discover(PROFILE, { session: live.session, datasets: small(25) });
  assert.equal(first.ok, true, first.message);
  assert.deepEqual([...new Set(Object.values(live.since))], [""], "a full discover asks for every row");
  live.update(
    "business_rules",
    (r) => r[0] === "b1",
    (r) => (r[2] = "Committed with its old time"),
    "2020-01-01 00:00:00",
  );
  const refreshed = await discover(PROFILE, { session: live.session, datasets: small(25), incremental: true });
  assert.equal(refreshed.refresh.mode, "incremental", refreshed.refresh.reason);
  assert.deepEqual(
    Object.keys(live.since).filter((file) => !live.since[file]),
    DATASETS.map(({ file }) => file).filter((file) => ["scopes", "plugins", ...CODE].includes(file)),
  );
  assert.deepEqual(
    refreshed.refresh.readInFull.toSorted((a, b) => CODE.indexOf(a.dataset) - CODE.indexOf(b.dataset)),
    CODE.map((dataset) => ({ dataset, reason: "code metadata is read in full until the commit guard and the fingerprints ship" })),
  );
  assert.equal(refreshed.refresh.changed, live.changed.length, "the rows read in full are not counted as changed");
  assert.ok(readTsv("dev", "business_rules").some((rule) => rule.name === "Committed with its old time"));
  assert.deepEqual(
    CODE.filter((file) => !refreshed.meta.refresh.datasets[file]),
    [],
    "the build records their count and latest update all the same",
  );
  assert.match(readFileSync(path.join(refreshed.dir, "INDEX.md"), "utf8"), /`--incremental`: changed rows, and code metadata in full/);
  sameKnowledge(refreshed, await discover({ ...PROFILE, name: "full" }, { session: live.session, datasets: small(25) }));
});

test("a dataset read in full with fewer rows than the instance counted is published with a warning that gives both numbers (B-328)", async () => {
  const live = liveInstance(extracted);
  const counted = extracted.datasets.business_rules.length;
  /** A session in which `change` alters the first page of `file`. */
  const altered = (file, change) => async (work) =>
    live.session(() =>
      work({
        ...live.executor,
        async exec(script) {
          const answer = await live.executor.exec(script);
          if (script.includes(`var T = "${DATASETS.find((spec) => spec.file === file).table}"`) && !pageRequest(script).after) change(answer.result);
          return answer;
        },
      }),
    );
  // The first page counts every rule and brings all but one of them.
  const short = altered("business_rules", ({ rows }) => rows.pop());
  const read = (options) => discover(PROFILE, { session: live.session, datasets: small(25), ...options });
  const told = ({ meta }) => meta.warnings.filter((warning) => warning.includes("rows were read"));
  assert.deepEqual(told(await read()), []);

  const refreshed = await read({ session: short, incremental: true });
  assert.equal(refreshed.refresh.mode, "incremental", refreshed.refresh.reason);
  assert.equal(readTsv("dev", "business_rules").length, counted - 1);
  const warning = `business_rules: ${counted - 1} rows were read, but the instance counted ${counted} at the first page: rows were deleted during the read, or the read is incomplete; `;
  assert.deepEqual(told(refreshed), [`${warning}the next refresh reads it again`]);
  assert.deepEqual(told(await read({ session: short })), [`${warning}the next refresh reads it again`], "a full discover says it too");
  const choices = extracted.datasets.choices.length;
  const full = await read({ session: altered("choices", (page) => (page.count += 1)) });
  assert.deepEqual(told(full), [
    `choices: ${choices} rows were read, but the instance counted ${choices + 1} at the first page: rows were deleted during the read, or the read is incomplete; a plain discover reads it again`,
  ]);
  assert.deepEqual(told(await read({ session: altered("choices", (page) => (page.count -= 1)) })), [], "a row that came during the read");

  const next = await read({ incremental: true });
  assert.equal(next.refresh.mode, "incremental", next.refresh.reason);
  assert.equal(readTsv("dev", "business_rules").length, counted);
  assert.deepEqual(told(next), [], "the merged datasets have the count check of the refresh instead");

  live.remove("fields", (r) => r[0] === "incident" && r[1] === "caller_id");
  const fellBack = await read({ session: short, incremental: true });
  assert.deepEqual([fellBack.refresh.mode, fellBack.refresh.fallback?.map(({ dataset }) => dataset)], ["incremental", ["fields"]]);
  assert.deepEqual(told(fellBack), [`${warning}the next refresh reads it again`], "a refresh that reads a dataset again says it once");
});

/** A session over `live` that lists its page requests: the dataset, a first page or not, and whether it reads every row. */
function counted(live) {
  const pages = [];
  const session = (work) =>
    live.session(() =>
      work({
        ...live.executor,
        async exec(script, options) {
          if (!script.includes("glide.sys.default.tz")) {
            const { table, after } = pageRequest(script);
            pages.push({ dataset: DATASETS.find((spec) => spec.table === table).file, first: !after, full: !/^var S = "[^"]+";$/m.test(script) });
          }
          return live.executor.exec(script, options);
        },
      }),
    );
  return { session, pages };
}

test("one deleted choice reads the choices again in full and no other dataset, and the refresh equals a full discover (B-329)", async () => {
  const live = liveInstance(extracted);
  await discover(PROFILE, { session: live.session, datasets: small(25) });
  // What a refresh that finds nothing new requests (B-330), to compare with.
  const unchanged = counted(live);
  const nothing = await discover(PROFILE, { session: unchanged.session, datasets: small(25), incremental: true });
  assert.deepEqual([nothing.published, nothing.refresh.mode, nothing.refresh.fallback], [false, "incremental", undefined]);

  live.remove("choices", (r) => r[1] === "state" && r[2] === "7");
  // An edited choice too: read from the watermark, its row is not counted as changed once the choices are read again.
  live.update(
    "choices",
    (r) => r[0] === "task",
    (r) => (r[3] = "Open v2"),
  );
  const before = live.changed.length;
  const read = counted(live);
  const refreshed = await discover(PROFILE, { session: read.session, datasets: small(25), incremental: true });
  assert.equal(refreshed.ok, true, refreshed.message);
  const left = extracted.datasets.choices.length - 1;
  const fallback = [
    {
      dataset: "choices",
      reason: `diverged: ${left} rows on the instance, ${left + 1} after merging the changed ones; rows were deleted, or loaded with older timestamps`,
    },
  ];
  assert.deepEqual([refreshed.refresh.mode, refreshed.refresh.fallback, refreshed.meta.refresh.fallback], ["incremental", fallback, fallback]);
  const since = live.changed.slice(before);
  assert.ok(
    since.some((row) => row.startsWith("choices:")),
    "the edited choice was read from the watermark",
  );
  assert.equal(refreshed.refresh.changed, since.filter((row) => !row.startsWith("choices:")).length);
  assert.equal(new Set(refreshed.meta.warnings).size, refreshed.meta.warnings.length, "no warning twice");
  // The requests of the refresh that found nothing, and one more: the choices, from their first page, without `since`.
  assert.deepEqual(read.pages.slice(0, unchanged.pages.length), unchanged.pages);
  assert.deepEqual(read.pages.slice(unchanged.pages.length), [{ dataset: "choices", first: true, full: true }]);
  assert.equal(readTsv("dev", "choices").length, left);
  sameKnowledge(refreshed, await discover({ ...PROFILE, name: "full" }, { session: live.session, datasets: small(25) }));

  // A deleted field, hidden from the instance's count by an inserted one: the fields again, and no other dataset.
  live.remove("fields", (r) => r[0] === "incident" && r[1] === "caller_id");
  live.insert("fields", ["incident", "u_other", "Other", "string", "", "40", "0", "0", "1", "0", "global"], fakeSysId(2));
  const next = await discover(PROFILE, { session: live.session, datasets: small(25), incremental: true });
  assert.deepEqual([next.refresh.mode, next.refresh.fallback.map(({ dataset }) => dataset)], ["incremental", ["fields"]]);
  assert.ok(!readTsv("dev", "fields").some((f) => f.field === "caller_id"));
  sameKnowledge(next, await discover({ ...PROFILE, name: "full" }, { session: live.session, datasets: small(25) }));
});

test("an incremental refresh reads everything when a timestamp cannot show the change", async () => {
  const reasonOf = async (change, options = {}) => {
    process.env.AI4SNOW_HOME = tempDir("ai4snow-kb-");
    const live = liveInstance(extracted);
    await discover(PROFILE, { session: live.session, datasets: small(25) });
    change(live);
    const result = await discover(PROFILE, { session: live.session, datasets: small(25), incremental: true, ...options });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.refresh.mode, "full");
    return result.refresh.reason;
  };
  assert.match(
    await reasonOf(() => undefined, { now: () => Date.now() + 31 * 86_400_000 }),
    /^the last full discover was 31 days ago \(limit 30, AI4SNOW_KB_FULL_EVERY_DAYS\)$/,
  );
  assert.match(await reasonOf((live) => (live.info = { ...live.info, build: "glide-next" })), /^the instance build changed \(glide-test → glide-next\)$/);
  assert.match(await reasonOf((live) => (live.info = { ...live.info, instanceName: "other1" })), /clone or reset is suspected/);
  assert.equal(
    await reasonOf((live) => live.insert("scopes", ["", "sn_store_x", "Store X", "1.0", "ServiceNow", "sys_store_app", "es_latest", "1"], fakeSysId(0x5c))),
    "the store applications (sys_scope rows of class sys_store_app) changed",
  );

  process.env.AI4SNOW_HOME = tempDir("ai4snow-kb-");
  const none = await discover(PROFILE, { session: liveInstance(extracted).session, datasets: small(25), incremental: true });
  assert.deepEqual(none.refresh, { mode: "full", reason: "there is no knowledge to refresh yet" });
  writeKnowledge("dev", "dev1", extracted, 10);
  const older = await discover(PROFILE, { session: liveInstance(extracted).session, datasets: small(25), incremental: true });
  assert.match(older.refresh.reason, /keeps no rows to merge into/);
});

test("a custom application's new version is read as any edit, with the same requests; a store application's reads everything (B-329)", async () => {
  const store = ["s2", "sn_store", "Store", "1.0", "ServiceNow", "sys_store_app", "es_latest", "1"];
  const live = liveInstance({ ...extracted, datasets: { ...extracted.datasets, scopes: [...extracted.datasets.scopes, store] } });
  await discover(PROFILE, { session: live.session, datasets: small(25) });
  const unchanged = counted(live);
  await discover(PROFILE, { session: unchanged.session, datasets: small(25), incremental: true });

  live.update(
    "scopes",
    (r) => r[1] === "x_app",
    (r) => (r[3] = "1.1"),
  );
  const read = counted(live);
  const refreshed = await discover(PROFILE, { session: read.session, datasets: small(25), incremental: true });
  assert.equal(refreshed.ok, true, refreshed.message);
  assert.deepEqual([refreshed.refresh.mode, refreshed.refresh.reason, refreshed.refresh.fallback], ["incremental", undefined, undefined]);
  assert.deepEqual(read.pages, unchanged.pages, "the guards and the code metadata in full, every other dataset from its last update");
  assert.equal(readTsv("dev", "scopes").find((s) => s.scope === "x_app").version, "1.1");

  live.update(
    "scopes",
    (r) => r[1] === "sn_store",
    (r) => (r[3] = "1.1"),
  );
  const upgraded = await discover(PROFILE, { session: live.session, datasets: small(25), incremental: true });
  assert.deepEqual(upgraded.refresh, { mode: "full", reason: "the store applications (sys_scope rows of class sys_store_app) changed" });
});

/** A session over `live` in which a page that `fails` picks out ({ table, after, full }) comes back malformed. */
const failingWhere = (live, fails) => (work) =>
  live.session(() =>
    work({
      ...live.executor,
      async exec(script, options) {
        const page = !script.includes("glide.sys.default.tz") && { ...pageRequest(script), full: !/^var S = "[^"]+";$/m.test(script) };
        if (page && fails(page)) return { ok: true, result: { rows: "none" }, logs: [] };
        return live.executor.exec(script, options);
      },
    }),
  );

test("an optional dataset whose read fails keeps the rows and the watermark of the build before, with one warning, and the next refresh reads what changed (B-329)", async () => {
  const acls = [
    ["a1", "incident", "read", "record", "1", "1", "global"],
    ["a2", "incident", "write", "record", "1", "1", "global"],
  ];
  const live = liveInstance({ ...extracted, datasets: { ...extracted.datasets, acls } });
  const first = await discover(PROFILE, { session: live.session, datasets: small(25) });
  assert.equal(first.ok, true, first.message);
  const before = readTsv("dev", "acls");
  assert.equal(before.length, 2);
  live.update(
    "acls",
    (r) => r[0] === "a2",
    (r) => (r[2] = "delete"),
  );

  const refreshed = await discover(PROFILE, {
    session: failingWhere(live, ({ table }) => table === "sys_security_acl"),
    datasets: small(25),
    incremental: true,
  });
  assert.equal(refreshed.ok, true, refreshed.message);
  assert.equal(refreshed.refresh.mode, "incremental", refreshed.refresh.reason);
  assert.deepEqual(readTsv("dev", "acls"), before);
  assert.deepEqual(refreshed.meta.refresh.datasets.acls, first.meta.refresh.datasets.acls);
  const told = refreshed.meta.warnings.filter((warning) => warning.startsWith("acls "));
  assert.deepEqual(told, [
    `acls skipped: page 1 is malformed: rows is not an array; its rows from build ${first.meta.buildId} are kept, and the next refresh reads what changed since then`,
  ]);

  const next = await discover(PROFILE, { session: live.session, datasets: small(25), incremental: true });
  assert.equal(next.refresh.mode, "incremental", next.refresh.reason);
  assert.equal(readTsv("dev", "acls").find((acl) => acl.sys_id === "a2").operation, "delete");
  sameKnowledge(next, await discover({ ...PROFILE, name: "full" }, { session: live.session, datasets: small(25) }));

  // A dataset whose full read fails after its merged rows diverged goes, as in a full discover: the build's rows are known to differ.
  live.remove("acls", (r) => r[0] === "a1");
  const gone = await discover(PROFILE, {
    session: failingWhere(live, ({ table, full }) => table === "sys_security_acl" && full),
    datasets: small(25),
    incremental: true,
  });
  assert.equal(gone.ok, true, gone.message);
  assert.deepEqual([gone.refresh.mode, gone.refresh.fallback?.map(({ dataset }) => dataset)], ["incremental", ["acls"]]);
  assert.equal(gone.meta.refresh.datasets.acls, undefined);
  assert.deepEqual(
    gone.meta.warnings.filter((warning) => warning.startsWith("acls ")),
    ["acls skipped: page 1 is malformed: rows is not an array"],
  );
});

test("a refresh stopped in its pages offers --resume as its rows were staged: with --incremental only for rows to merge (B-329)", async () => {
  const live = liveInstance(extracted);
  await discover(PROFILE, { session: live.session, datasets: small(25) });
  const fields = (full) => failingWhere(live, (page) => page.table === "sys_dictionary" && page.full === full);
  const merging = await discover(PROFILE, { session: fields(false), datasets: small(25), incremental: true });
  assert.deepEqual([merging.ok, merging.resumable, merging.hint], [false, true, "ai-4-snow discover -i dev --resume --incremental"]);

  // A store application came: the refresh reads everything, and those rows resume without --incremental.
  live.insert("scopes", ["", "sn_store_x", "Store X", "1.0", "ServiceNow", "sys_store_app", "es_latest", "1"], fakeSysId(0x5c));
  const widened = await discover(PROFILE, { session: fields(true), datasets: small(25), incremental: true });
  assert.deepEqual([widened.ok, widened.resumable, widened.hint], [false, true, "ai-4-snow discover -i dev --resume"]);
  const resumed = await discover(PROFILE, { session: live.session, datasets: small(25), resume: true });
  assert.equal(resumed.ok, true, resumed.message);
  assert.deepEqual([resumed.refresh.mode, resumed.resumedAt], ["full", { dataset: "fields", page: 1 }]);
});

test("FIX-259: a refresh that an older version stopped starts over with --resume --incremental, and builds what a full discover builds (B-328)", async () => {
  const live = liveInstance(extracted);
  await discover(PROFILE, { session: live.session, datasets: small(25) });
  live.update(
    "fields",
    (r) => r[0] === "task" && r[1] === "number",
    (r) => (r[2] = "Task number"),
  );
  live.insert("fields", ["task", "u_priority", "Priority", "integer", "", "40", "0", "0", "1", "0", "global"], fakeSysId(1));
  live.update(
    "business_rules",
    (r) => r[0] === "b1",
    (r) => (r[2] = "Set caller v2"),
  );
  const fields = failingWhere(live, (page) => page.table === "sys_dictionary" && !page.full);
  const stopped = await discover(PROFILE, { session: fields, datasets: small(25), incremental: true });
  assert.deepEqual([stopped.ok, stopped.resumable, stopped.hint], [false, true, "ai-4-snow discover -i dev --resume --incremental"]);
  // An older version staged its rows with other specs, as the six code metadata datasets' were before B-328.
  const file = path.join(knowledgeDir("dev"), STAGING_DIR, CHECKPOINT_FILE);
  const staged = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(Object.keys(staged.datasets).length > 0 && staged.base, "the stopped refresh staged rows to merge");
  writeFileSync(file, JSON.stringify({ ...staged, specs: "0".repeat(16) }));
  const resumed = await discover(PROFILE, { session: live.session, datasets: small(25), incremental: true, resume: true });
  assert.equal(resumed.ok, true, resumed.message);
  assert.deepEqual([resumed.refresh.mode, resumed.refresh.base, resumed.resumedAt], ["incremental", staged.base, undefined]);
  assert.ok(
    resumed.warnings?.includes(
      "cannot resume: the checkpoint is of another version of the discovery, another domain scope or another session domain; starting from the first page",
    ),
    JSON.stringify(resumed.warnings),
  );
  sameKnowledge(resumed, await discover({ ...PROFILE, name: "full" }, { session: live.session, datasets: small(25) }));
});

test("a refresh that lost the instance lock offers --resume as its rows were staged, as one that stopped does (B-329)", async () => {
  const live = liveInstance(extracted);
  await discover(PROFILE, { session: live.session, datasets: small(25) });
  // [incremental, the resume after it]: rows to merge, a full discover, and an --incremental one that read everything
  // after a store application came, whose rows are a full read's.
  const runs = [
    [true, " --incremental"],
    [false, ""],
    [true, ""],
  ];
  for (const [run, [incremental, resume]] of runs.entries()) {
    if (run === 2) live.insert("scopes", ["", "sn_store_x", "Store X", "1.0", "ServiceNow", "sys_store_app", "es_latest", "1"], fakeSysId(0x5c));
    // Its lock's clock runs past the TTL once the first page of the fields is in (of a full read, in the last run), so
    // storing that page finds the lock expired; each run starts past the lock that the run before left.
    let late = false;
    const skew = run * (DISCOVER_LOCK_TTL_MS + 120_000);
    const lock = { now: () => Date.now() + skew + (late ? DISCOVER_LOCK_TTL_MS + 60_000 : 0) };
    const session = (work) =>
      live.session(() =>
        work({
          ...live.executor,
          async exec(script, options) {
            const answer = await live.executor.exec(script, options);
            const fields = !script.includes("glide.sys.default.tz") && pageRequest(script).table === "sys_dictionary";
            if (fields && (run < 2 || !/^var S = "[^"]+";$/m.test(script))) late = true;
            return answer;
          },
        }),
      );
    const stopped = await discover(PROFILE, { session, datasets: small(25), incremental, lock });
    assert.deepEqual([stopped.ok, stopped.failure], [false, "busy"], stopped.message);
    assert.ok(
      stopped.message.endsWith(`--resume continues from the last stored page: ai-4-snow discover -i dev --resume${resume}`),
      `${run}: ${stopped.message}`,
    );
  }
});

test("a refresh stopped while it reads a diverged dataset again resumes with --incremental and reads the rest of it in full, and nothing else (B-329)", async () => {
  const live = liveInstance(extracted);
  // A row a page for the choices: the read again stops after it has stored its first page.
  const datasets = small(25).map((spec) => (spec.file === "choices" ? { ...spec, pageSize: 1 } : spec));
  await discover(PROFILE, { session: live.session, datasets });
  live.remove("choices", (r) => r[1] === "state" && r[2] === "7");
  const stopped = await discover(PROFILE, {
    session: failingWhere(live, ({ table, after, full }) => table === "sys_choice" && full && after),
    datasets,
    incremental: true,
  });
  assert.deepEqual([stopped.ok, stopped.failure, stopped.hint], [false, "extract", "ai-4-snow discover -i dev --resume --incremental"]);

  const read = counted(live);
  const resumed = await discover(PROFILE, { session: read.session, datasets, incremental: true, resume: true });
  assert.equal(resumed.ok, true, resumed.message);
  assert.deepEqual(
    [resumed.refresh.mode, resumed.refresh.fallback?.map(({ dataset }) => dataset), resumed.resumedAt],
    ["incremental", ["choices"], { dataset: "choices", page: 2 }],
  );
  assert.ok(read.pages.length && read.pages.every((page) => page.dataset === "choices" && page.full && !page.first), JSON.stringify(read.pages));
  sameKnowledge(resumed, await discover({ ...PROFILE, name: "full" }, { session: live.session, datasets }));
});

test("an incremental refresh reads everything when an instance_id or instance_name is known on one side only: nothing is merged into the base (FIX-021)", async () => {
  for (const [before, after, name] of [
    [{ instanceId: "" }, { instanceId: fakeSysId(0xa1) }, "instance_id"],
    [{ instanceId: fakeSysId(0xa1) }, { instanceId: "" }, "instance_id"],
    [{ instanceName: "dev1" }, { instanceName: "" }, "instance_name"],
  ]) {
    process.env.AI4SNOW_HOME = tempDir("ai4snow-kb-");
    const live = liveInstance({ ...extracted, info: { ...extracted.info, ...before } });
    const base = await discover(PROFILE, { session: live.session, datasets: small(25) });
    assert.equal(base.ok, true, base.message);
    live.info = { ...live.info, ...after };
    const label = JSON.stringify([before, after]);
    const refreshed = await discover(PROFILE, { session: live.session, datasets: small(25), incremental: true });
    assert.equal(refreshed.ok, true, refreshed.message);
    assert.deepEqual(
      refreshed.refresh,
      { mode: "full", reason: `the current build cannot be matched with the instance: only one of them reports an ${name}` },
      label,
    );
    assert.deepEqual(live.changed, [], `no page was read from a point in time: ${label}`);
    assert.deepEqual([refreshed.meta.refresh.mode, refreshed.meta.refresh.base], ["full", undefined], label);
  }
});

test("a build masked before B-250 is read in full by --incremental; its pages are not carried, the build stays for readers in flight", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  const live = liveInstance(extracted);
  const first = await discover(PROFILE, { session: live.session, datasets: small(25) });
  assert.equal(first.ok, true, first.message);
  assert.equal((await runCli(["kb", "table", "incident", "-i", "dev"], { env })).exit, 0, "a cached page to carry");
  // As a version before B-250 left it: no masking version in meta.json or the page manifest.
  for (const file of [path.join(currentBuild("dev").dir, "meta.json"), path.join(currentBuild("dev").dir, "pages", "manifest.json")]) {
    const { masking: _masking, ...older } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(older));
  }

  const refreshed = await discover(PROFILE, { session: live.session, datasets: small(25), incremental: true });
  assert.equal(refreshed.ok, true, refreshed.message);
  assert.deepEqual(refreshed.refresh, {
    mode: "full",
    reason: `the current build was masked by an older version (masking 1, now ${refreshed.meta.masking}): every row is read and masked again`,
  });
  assert.ok(live.changed.length === 0, "no dataset is read from a point in time");
  assert.equal(refreshed.pages, undefined, "no page is carried");
  assert.ok(builds().includes(refreshed.meta.buildId) && builds().length === 2, "the older build stays as the build before, until the next discover");
  sameKnowledge(refreshed, await discover({ ...PROFILE, name: "full" }, { session: live.session, datasets: small(25) }));
});

/** Drops the masking version from a meta.json or checkpoint.json, as a version before B-250 wrote them. */
function unstamp(file) {
  const { masking: _masking, ...older } = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify(older));
}

const filesUnder = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));

test("a reader in flight keeps a build of an older masking that a discover replaces; it goes at the next discover once replaced for an hour", async () => {
  const live = liveInstance(extracted);
  assert.equal((await discover(PROFILE, { session: live.session, datasets: small(25) })).ok, true);
  const older = currentBuild("dev");
  unstamp(path.join(older.dir, "meta.json"));
  // A reader resolved the current build just before a discover replaced it, and reads it after.
  const replaced = await discover(PROFILE, { session: live.session, datasets: small(25) });
  assert.equal(replaced.ok, true, replaced.message);
  assert.equal(readMeta("dev", undefined, older)?.buildId, older.id, "the replaced build is still there");
  // A discover soon after keeps it too: a reader may still be in flight.
  const signedOut = async () => ({ ok: false, failure: "auth", message: "the sign-in was refused", ran: "no", phase: "login" });
  assert.equal((await discover(PROFILE, { session: signedOut, datasets: small(25) })).failure, "auth");
  assert.ok(existsSync(older.dir));
  // An hour after the replacement, the next discover deletes it before it reads anything.
  const past = new Date(Date.now() - 61 * 60_000);
  utimesSync(path.join(knowledgeDir("dev"), CURRENT_FILE), past, past);
  assert.equal((await discover(PROFILE, { session: signedOut, datasets: small(25) })).failure, "auth");
  assert.equal(existsSync(older.dir), false);
  assert.deepEqual(builds(), [replaced.meta.buildId]);
});

// OD-36 (C8) ratifies B-250's full re-read: it deletes every build and staging area from before the fix.
test("every build and staging area masked before B-250 goes at the next discover, even a failed one; their rows are never resumed", async () => {
  const live = liveInstance(extracted);
  assert.equal((await discover(PROFILE, { session: liveInstance(next).session, datasets: small(25) })).published, true);
  assert.equal((await discover(PROFILE, { session: live.session, datasets: small(25) })).published, true);
  const failing = (file, start, value) => (file === "fields" && start === 25 ? scriptResult("not a page") : scriptResult(value));
  assert.equal((await discover(PROFILE, { fetchImpl: fakeInstance(extracted, failing).fetchImpl, datasets: small(25) })).resumable, true);
  const root = knowledgeDir("dev");
  const current = currentBuild("dev").id;
  const [before] = builds().filter((id) => id !== current);
  assert.equal(builds().length, 2, "the build before is kept while it has the current masking");
  // As versions before B-250 left them, a secret in each: the two builds, one more an older version kept, the
  // staged rows of an interrupted discover, a build writer's leftover and flat files that a build replaced.
  const planted = "Zq7PlantedBeforeB250x9";
  cpSync(path.join(root, BUILDS_DIR, current), path.join(root, BUILDS_DIR, "20200101T000000Z-00aa11"), { recursive: true });
  for (const id of builds()) {
    unstamp(path.join(root, BUILDS_DIR, id, "meta.json"));
    writeFileSync(path.join(root, BUILDS_DIR, id, "fields.tsv"), `${planted}\n`, { flag: "a" });
  }
  // Their lines in the list of builds, with a name of theirs (B-330).
  const listed = readLineage(root).map((entry) => ({ ...entry, masking: 1, changed: { datasets: ["fields"], tables: [planted], more: 0 } }));
  writeFileSync(path.join(root, LINEAGE_FILE), listed.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  unstamp(path.join(root, STAGING_DIR, CHECKPOINT_FILE));
  writeFileSync(path.join(root, STAGING_DIR, "fields.tsv"), `${planted}\n`, { flag: "a" });
  const leftover = path.join(root, BUILDS_DIR, "pending.staging-99999");
  mkdirSync(leftover);
  writeFileSync(path.join(leftover, "fields.tsv"), planted);
  const threeHoursAgo = new Date(Date.now() - 3 * 3_600_000);
  utimesSync(leftover, threeHoursAgo, threeHoursAgo);
  // A writer that lost its lock less than the lock's stale time ago may still be writing: its folder stays.
  const writing = path.join(root, BUILDS_DIR, "pending.staging-88888");
  mkdirSync(writing);
  writeFileSync(path.join(root, "fields.tsv"), planted);
  const holders = () => filesUnder(root).filter((file) => readFileSync(file, "latin1").includes(planted));
  // The current build was published over an hour ago: no reader is still in flight on the one it replaced.
  const settle = () => {
    const past = new Date(Date.now() - 61 * 60_000);
    utimesSync(path.join(root, CURRENT_FILE), past, past);
  };
  settle();

  // A discover that fails before it reads anything: all but the current build go, and the staged rows are not resumed.
  const signedOut = async () => ({ ok: false, failure: "auth", message: "the sign-in was refused", ran: "no", phase: "login" });
  const refused = await discover(PROFILE, { session: signedOut, datasets: small(25), resume: true });
  assert.deepEqual([refused.ok, refused.failure, refused.resumable], [false, "auth", undefined]);
  assert.deepEqual(refused.warnings, [
    `cannot resume: the staged rows were masked by an older version (masking 1, now ${MASK_VERSION}), and they were deleted; starting from the first page`,
  ]);
  assert.deepEqual(builds(), [current, "pending.staging-88888"].sort());
  assert.deepEqual(holders(), [path.join(root, BUILDS_DIR, current, "fields.tsv")], "the current build stays until it is replaced");
  assert.deepEqual(
    readLineage(root),
    listed.map((entry) => ({ ...entry, changed: null })),
    "the list keeps the builds and drops the names",
  );
  assert.equal(readMeta("dev").buildId, current, "kb still reads it");
  rmSync(writing, { recursive: true });
  // A script pinned to a deleted build is told why, and which build to use.
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  const script = path.join(tempDir("ai4snow-kb-"), "q.js");
  writeFileSync(script, "return 1;");
  const pinned = await runCli(["run", script, "-i", "dev", "--kb", before], { env });
  assert.deepEqual([pinned.exit, pinned.json.failure], [64, "knowledge"]);
  assert.equal(
    pinned.json.message,
    `knowledge build ${before} of instance "dev" was deleted because an older version of the masking masked it (masking 1, now ${MASK_VERSION}). Nothing was sent: look the schema up in the current build and pass --kb ${current}`,
  );

  // The re-read keeps the build it replaced for readers in flight; the next discover deletes it.
  const rebuilt = await discover(PROFILE, { session: live.session, datasets: small(25) });
  assert.equal(rebuilt.ok, true, rebuilt.message);
  assert.deepEqual(builds(), [current, rebuilt.meta.buildId].sort());
  settle();
  assert.equal((await discover(PROFILE, { session: signedOut, datasets: small(25) })).failure, "auth");
  assert.deepEqual(builds(), [rebuilt.meta.buildId]);
  assert.deepEqual(holders(), []);

  // Staged rows of another masking version are refused by Staging.open too, should they outlive the purge.
  const options = { host: "dev1.service-now.com", info: extracted.info, datasets: small(25) };
  Staging.open(root, options);
  unstamp(path.join(root, STAGING_DIR, CHECKPOINT_FILE));
  const reopened = Staging.open(root, { ...options, resume: true });
  assert.equal(
    reopened.notice,
    `cannot resume: the staged rows were masked by an older version (masking 1, now ${MASK_VERSION}); starting from the first page`,
  );
  reopened.staging.remove();
});

test("a newer ai-4-snow's builds and staged rows are left alone: kb warns, and resuming its rows is refused before anything is sent", async () => {
  const live = liveInstance(extracted);
  assert.equal((await discover(PROFILE, { session: liveInstance(next).session, datasets: small(25) })).published, true);
  assert.equal((await discover(PROFILE, { session: live.session, datasets: small(25) })).published, true);
  const failing = (file, start, value) => (file === "fields" && start === 25 ? scriptResult("not a page") : scriptResult(value));
  await discover(PROFILE, { fetchImpl: fakeInstance(extracted, failing).fetchImpl, datasets: small(25) });
  // As a newer ai-4-snow left them: a higher masking version.
  const root = knowledgeDir("dev");
  const newer = MASK_VERSION + 1;
  const restamp = (file) => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), masking: newer }));
  const kept = builds();
  for (const id of kept) restamp(path.join(root, BUILDS_DIR, id, "meta.json"));
  restamp(path.join(root, STAGING_DIR, CHECKPOINT_FILE));

  let sessions = 0;
  const counted = async (work) => {
    sessions++;
    return live.session(work);
  };
  const refused = await discover(PROFILE, { session: counted, datasets: small(25), resume: true });
  assert.deepEqual([refused.ok, refused.failure, sessions], [false, "extract", 0]);
  assert.equal(
    refused.message,
    `cannot resume: the staged rows were masked by a newer ai-4-snow (masking ${newer}, this one has ${MASK_VERSION}). Nothing was sent and the staged rows are kept: update ai-4-snow to resume them, or run discover without --resume to start over`,
  );
  assert.ok(existsSync(path.join(root, STAGING_DIR, CHECKPOINT_FILE)));
  assert.deepEqual(builds(), kept);
  // A discover that fails before it reads anything deletes nothing of a newer version.
  const signedOut = async () => ({ ok: false, failure: "auth", message: "the sign-in was refused", ran: "no", phase: "login" });
  assert.equal((await discover(PROFILE, { session: signedOut, datasets: small(25) })).failure, "auth");
  assert.ok(existsSync(path.join(root, STAGING_DIR, CHECKPOINT_FILE)));
  assert.deepEqual(builds(), kept);
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  const status = await runCli(["kb", "status", "-i", "dev"], { env });
  assert.deepEqual(
    status.json.warnings.filter((warning) => /masking/.test(warning)),
    [`the knowledge of "dev" was built by a newer ai-4-snow (masking ${newer}, this one has ${MASK_VERSION}): update ai-4-snow`],
  );

  // A plain discover starts over, as always, and keeps the newer build before it.
  const current = currentBuild("dev").id;
  const plain = await discover(PROFILE, { session: live.session, datasets: small(25) });
  assert.equal(plain.ok, true, plain.message);
  assert.deepEqual(builds(), [current, plain.meta.buildId].sort());
});

test("a publish's prune records each build of an older masking it deletes, and run --kb of it names the masking (FIX-032)", async () => {
  const root = knowledgeDir("dev");
  const file = path.join(root, "deleted-builds.json");
  const older = writeKnowledge("dev", "dev1", extracted, 10).buildId;
  unstamp(path.join(root, BUILDS_DIR, older, "meta.json"));
  // B-250 recorded a deletion as {id: masking}; such an entry still names the masking.
  const earlier = "20200101T000000Z-00aa11";
  writeFileSync(file, JSON.stringify({ [earlier]: 2 }));
  const replaced = writeKnowledge("dev", "dev1", next, 10).buildId;
  // A build of this masking that the rotation deletes is not one an older masking masked: no entry.
  cpSync(path.join(root, BUILDS_DIR, replaced), path.join(root, BUILDS_DIR, "20200102T000000Z-00bb22"), { recursive: true });
  const before = Date.now();
  const current = writeKnowledge("dev", "dev1", extracted, 10).buildId;
  assert.deepEqual(builds(), [replaced, current].sort());
  const entries = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(
    entries.map(({ at: _at, ...entry }) => entry),
    [
      { id: earlier, reason: "older-masked", masking: 2 },
      { id: older, reason: "older-masked", masking: 1 },
    ],
  );
  const at = Date.parse(entries[1].at);
  assert.ok(at >= before && at <= Date.now(), `deleted at ${entries[1].at}`);

  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  const script = path.join(tempDir("ai4snow-kb-"), "q.js");
  writeFileSync(script, "return 1;");
  for (const [id, masking] of [
    [older, 1],
    [earlier, 2],
  ]) {
    const pinned = await runCli(["run", script, "-i", "dev", "--kb", id], { env });
    assert.deepEqual([pinned.exit, pinned.json.failure], [64, "knowledge"], id);
    assert.equal(
      pinned.json.message,
      `knowledge build ${id} of instance "dev" was deleted because an older version of the masking masked it (masking ${masking}, now ${MASK_VERSION}). Nothing was sent: look the schema up in the current build and pass --kb ${current}`,
    );
  }
});

test("a purge whose instance lock is taken over between two deletions stops before the next one and records only what it deleted (FIX-032, B-022)", () => {
  const root = knowledgeDir("dev");
  const file = path.join(root, "deleted-builds.json");
  const before = writeKnowledge("dev", "dev1", extracted, 10).buildId;
  const current = writeKnowledge("dev", "dev1", next, 10).buildId;
  // Two builds of an older masking beside the current one, due: the one before, and one a prune could not delete.
  const leftover = "20200101T000000Z-00aa11";
  cpSync(path.join(root, BUILDS_DIR, before), path.join(root, BUILDS_DIR, leftover), { recursive: true });
  for (const id of [before, leftover]) unstamp(path.join(root, BUILDS_DIR, id, "meta.json"));
  const past = new Date(Date.now() - 61 * 60_000);
  utimesSync(path.join(root, CURRENT_FILE), past, past);
  // Once the purge has recorded its first deletion, another process whose clock is past the purge's TTL takes the lock over.
  const { renameSync: realRename } = fs;
  let taker;
  let taking = false;
  fs.renameSync = function (from, to, ...rest) {
    const done = realRename.call(this, from, to, ...rest);
    if (to === file && !taking) {
      taking = true;
      taker = acquireLock(lockFile("dev"), { now: () => Date.now() + 2 * LOCK_GRACE_MS, pid: process.ppid });
    }
    return done;
  };
  syncBuiltinESMExports();
  let purged;
  try {
    purged = purgeReplacedBuilds();
  } finally {
    fs.renameSync = realRename;
    syncBuiltinESMExports();
  }
  assert.ok(taker, "the lock was taken over");
  assert.deepEqual([purged.lost, purged.deleted.dev?.length], [["dev"], 1], JSON.stringify(purged));
  const [gone] = purged.deleted.dev;
  const kept = [before, leftover].find((id) => id !== gone);
  assert.deepEqual(
    builds().filter((name) => !name.includes("staging")),
    [kept, current].sort(),
    "the purge stopped before its next deletion",
  );
  const recorded = () => JSON.parse(readFileSync(file, "utf8")).map(({ id }) => id);
  assert.deepEqual(recorded(), [gone], "and recorded only what it deleted");
  assert.equal(taker.held(), true, "the stopped purge left the new holder's lock alone");
  taker.release();
  // A later asking command deletes the rest.
  const later = purgeReplacedBuilds();
  assert.deepEqual([later.deleted.dev, later.lost], [[kept], []]);
  assert.deepEqual(builds(), [current]);
  assert.deepEqual(recorded(), [gone, kept]);
});

test("an asking command's purge deletes and records a replaced build of an older masking, and leaves one of a newer masking alone (FIX-296, FIX-032)", () => {
  const root = knowledgeDir("dev");
  const file = path.join(root, "deleted-builds.json");
  const older = writeKnowledge("dev", "dev1", extracted, 10).buildId;
  const current = writeKnowledge("dev", "dev1", next, 10).buildId;
  // Two builds the current one replaced, past the hour: one of an older masking, and one a newer ai-4-snow stamped.
  const newer = "20200101T000000Z-00aa11";
  cpSync(path.join(root, BUILDS_DIR, older), path.join(root, BUILDS_DIR, newer), { recursive: true });
  unstamp(path.join(root, BUILDS_DIR, older, "meta.json"));
  const meta = path.join(root, BUILDS_DIR, newer, "meta.json");
  writeFileSync(meta, JSON.stringify({ ...JSON.parse(readFileSync(meta, "utf8")), masking: MASK_VERSION + 1 }));
  const past = new Date(Date.now() - 61 * 60_000);
  utimesSync(path.join(root, CURRENT_FILE), past, past);
  assert.deepEqual(replacedBuilds("dev").ids, [older], "doctor counts only the build of the older masking");
  const purged = purgeReplacedBuilds();
  assert.deepEqual([purged.deleted, purged.skipped, purged.lost], [{ dev: [older] }, [], []]);
  assert.deepEqual(builds(), [newer, current].sort());
  const recorded = () => JSON.parse(readFileSync(file, "utf8")).map(({ id, reason, masking }) => ({ id, reason, masking }));
  assert.deepEqual(recorded(), [{ id: older, reason: "older-masked", masking: 1 }]);
  // The newer build is not due, so a later asking command takes no lock for it and deletes nothing.
  assert.deepEqual([replacedBuilds("dev").ids, replacedBuilds("dev").due], [[], false]);
  assert.deepEqual(purgeReplacedBuilds().deleted, {});
  assert.deepEqual(builds(), [newer, current].sort());
  assert.deepEqual(recorded(), [{ id: older, reason: "older-masked", masking: 1 }]);
});

test("an asking command's purge neither counts nor deletes a replaced build of this masking, beside one of an older masking it deletes (FIX-296, FIX-032)", () => {
  const root = knowledgeDir("dev");
  const before = writeKnowledge("dev", "dev1", extracted, 10).buildId;
  const current = writeKnowledge("dev", "dev1", next, 10).buildId;
  // The build the current one replaced is of this masking; one of an older masking beside it makes the instance due, so
  // the purge runs and chooses: only builds of an older masking go.
  const older = "20200101T000000Z-00aa11";
  cpSync(path.join(root, BUILDS_DIR, before), path.join(root, BUILDS_DIR, older), { recursive: true });
  unstamp(path.join(root, BUILDS_DIR, older, "meta.json"));
  const past = new Date(Date.now() - 61 * 60_000);
  utimesSync(path.join(root, CURRENT_FILE), past, past);
  assert.deepEqual([replacedBuilds("dev").ids, replacedBuilds("dev").due], [[older], true]);
  assert.deepEqual(purgeReplacedBuilds().deleted, { dev: [older] });
  assert.deepEqual(builds(), [before, current].sort());
  const recorded = JSON.parse(readFileSync(path.join(root, "deleted-builds.json"), "utf8")).map(({ id }) => id);
  assert.deepEqual(recorded, [older]);
});

test("a publish's prune that rotates out a build of a newer masking records nothing for it (FIX-296, FIX-032)", () => {
  const root = knowledgeDir("dev");
  const newer = writeKnowledge("dev", "dev1", extracted, 10).buildId;
  const meta = path.join(root, BUILDS_DIR, newer, "meta.json");
  writeFileSync(meta, JSON.stringify({ ...JSON.parse(readFileSync(meta, "utf8")), masking: MASK_VERSION + 1 }));
  writeKnowledge("dev", "dev1", next, 10);
  // The third build rotates the first out: deleted, but not as one an older masking masked, so `run --kb` of it says no such reason.
  writeKnowledge("dev", "dev1", extracted, 10);
  assert.ok(!builds().includes(newer), "the rotation deleted it");
  assert.ok(!existsSync(path.join(root, "deleted-builds.json")), "nothing recorded");
});

test("run --kb of a kept build of an older masking answers as for a deleted one, within the hour; the current build, of any masking, and a kept build of this masking serve (FIX-040)", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  const script = path.join(tempDir("ai4snow-kb-"), "q.js");
  writeFileSync(script, "return 1;");
  const fake = fakeFetch(scriptsBackground(scriptResult(1)));
  const run = (id) => runCli(["run", script, "-i", "dev", "--kb", id], { env, fetchImpl: fake.fetchImpl });
  // The build a discover replaced, masked as before B-250 recorded a version: kept for readers in flight (OD-62).
  const older = writeKnowledge("dev", "dev1.service-now.com", extracted, 10).buildId;
  unstamp(path.join(knowledgeDir("dev"), BUILDS_DIR, older, "meta.json"));
  // While it is the current build it serves, as every instance's current build does after a masking upgrade.
  const before = await run(older);
  assert.equal(before.exit, 0, before.stdout);
  assert.deepEqual([before.json.kb.checked, before.json.kb.current], [older, true]);
  const sent = fake.calls.length;
  const current = writeKnowledge("dev", "dev1.service-now.com", next, 10).buildId;
  const refused = await run(older);
  assert.deepEqual([refused.exit, refused.json.failure], [64, "knowledge"]);
  assert.equal(
    refused.json.message,
    `knowledge build ${older} of instance "dev" was deleted because an older version of the masking masked it (masking 1, now ${MASK_VERSION}). Nothing was sent: look the schema up in the current build and pass --kb ${current}`,
  );
  assert.equal(refused.json.hint, `the current build is ${current}`);
  assert.equal(fake.calls.length, sent, "nothing was sent");
  assert.ok(builds().includes(older), "it stays on disk for readers in flight until FIX-032's purge");

  // The current build serves; so does a kept build of this masking, with the warning that it is no longer current.
  const served = await run(current);
  assert.equal(served.exit, 0, served.stdout);
  assert.deepEqual([served.json.kb.checked, served.json.kb.current], [current, true]);
  writeKnowledge("dev", "dev1.service-now.com", extracted, 10);
  const kept = await run(current);
  assert.equal(kept.exit, 0, kept.stdout);
  assert.deepEqual([kept.json.kb.checked, kept.json.kb.current], [current, false]);
  // B-330: it runs against the current build, which holds the same rows under another build tag.
  const now = currentBuild("dev").id;
  assert.deepEqual([kept.json.kb.build_id, kept.json.kb.changed], [now, false]);
  assert.ok(
    kept.json.warnings.includes(
      `knowledge build ${current} is no longer the current one of "dev"; the run goes by the current build, ${now}, which holds the same rows (unchanged)`,
    ),
  );
});

test("run --kb keeps the build its check accepted for the whole run: a build published meanwhile changes neither the analyzer's knowledge nor kb.stale (FIX-040)", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  const day = 86_400_000;
  // The current build has an older masking, as every instance's has after a masking upgrade; built before the run's clock.
  const accepted = writeKnowledge("dev", "dev1.service-now.com", extracted, 10, undefined, { now: () => new Date(FIXED_NOW - 2 * day) }).buildId;
  unstamp(path.join(knowledgeDir("dev"), BUILDS_DIR, accepted, "meta.json"));
  // run reads the script from stdin after its --kb check and before the analyzer: a discover publishes right then.
  let published;
  async function* stdin() {
    published = writeKnowledge("dev", "dev1.service-now.com", next, 10, undefined, { now: () => new Date(FIXED_NOW - day) }).buildId;
    yield Buffer.from("var gr = new GlideRecord('incident');\ngr.addQuery('u_missing', 'x');\ngr.setLimit(5);\ngr.query();\nreturn gr.getRowCount();\n");
  }
  // The instance reports the new build's tag: by it the accepted build is stale, and the new one is not.
  const live = { capture: {}, build: next.info.build };
  const fake = fakeFetch(scriptsBackground(scriptOutput((m) => [`${m.result}1`, `${m.meta}${JSON.stringify(live)}`])));
  const { exit, json } = await runCli(["run", "-", "-i", "dev", "--kb", accepted], { env, stdin: stdin(), fetchImpl: fake.fetchImpl });
  assert.equal(currentBuild("dev").id, published, "a build was published while the run was in flight");
  assert.equal(exit, 0, JSON.stringify(json));
  assert.deepEqual([json.kb.checked, json.kb.current], [accepted, true]);
  assert.equal(json.kb.stale?.reason, "build", "kb.stale is the accepted build's verdict, not the new build's");
  assert.equal(json.analysis?.knowledge?.build, accepted, "the analyzer judged the script against the accepted build");
  assert.equal(json.analysis.findings.find((finding) => finding.rule === "KB-UNKNOWN-FIELD")?.line, 2);
});

/** A value the current masking masks, by a free-text column's rule, around `word` (FIX-060); a query's value holds a space, which only the `query` rule masks whole. */
const PLANTED = {
  query: (word) => `u_password=${word} ${word}^active=true`,
  text: (word) => `password=${word}`,
  url: (word) => `https://admin:${word}@api.example.com/v1?token=${word}`,
  code: (word) => `var password = "${word}";`,
};
const PLANTED_WORD = /zq7planted\d+x/g;
/**
 * The name columns FIX-060 reads as stored: the names readers look rows up or match by (tables and fields, scope
 * namespaces, script includes, a view's table), and identifiers and enumerations, which the current masking leaves as
 * they are; a column named here in any file, or in its file's list. Every other name column, a label or a name a person
 * writes, may hold instance text: the Schema masks it again when it shows it, and the pin plants a token in it.
 */
const KEPT = new Set([
  ...["table", "field", "parent", "scope", "kind", "type", "reference", "dependent_on_field", "use_reference_qualifier"],
  ...["dynamic_ref_qual", "base_table", "target", "qualifier_kind", "version", "class", "js_level", "api_name", "access"],
  ...["when", "ui_type", "domain_path", "status", "run_as", "applies_to", "queries_from", "trigger_type"],
  ...["trigger_definition", "http_method", "authentication_type", "view", "prefix", "operation"],
]);
const KEPT_IN = { tables: ["name"], script_includes: ["name"], db_views: ["name"], acls: ["name"] };
/** A column the pin plants a secret in: free text by its rule (a column STORED_RULES does not name is free text), or a name or label that is not KEPT. */
const plantable = (file, column, rule) =>
  !["id", "name", "flag", "number", "date"].includes(rule) || (rule === "name" && !KEPT.has(column) && !(KEPT_IN[file] ?? []).includes(column));
/** A name's plant is a token by its own shape, which the current masking masks in a name too: a name keeps `name=value` pairs. */
const plantedLabel = (value, word) => `${value || "Planted"} ghp_${`${word}${"A".repeat(36)}`.slice(0, 36)}`;
/** The column of an added row that points at another file's row, and that file's column it holds. */
const LINKS = {
  flow_triggers: { flow: ["flows", "sys_id"] },
  rest_resources: { api: ["rest_apis", "sys_id"] },
  rest_functions: { rest_message: ["rest_messages", "sys_id"] },
  ui_policy_actions: { policy: ["ui_policies", "sys_id"] },
  data_policy_rules: { policy: ["data_policies", "sys_id"] },
  db_view_tables: { view: ["db_views", "name"] },
};

/**
 * Puts a planted secret in every plantable column of every stored file of the build in `dir`, as an older masking version
 * may have left one. Every file without a row, or without its file, gets one row, on incident's caller_id (a dictionary
 * override's base table task; a relationship applies to and queries from incident), with its own sys_id, and a column
 * that points at another file's row holds that file's first row (LINKS; a view named incident; a link to a file not yet
 * read fails), so a reader that looks rows up by table or field, or joins them on that column, meets the secret; incident
 * gets a string field `u_planted_choice` with two choices. Rebuilds the row indexes and index.db from the files. Returns
 * the file and column of each planted word.
 */
function plantSecrets(dir) {
  const keys = { table: "incident", field: "caller_id", base_table: "task", scope: "global", applies_to: "incident", queries_from: "incident" };
  const own = { db_views: { name: "incident" } };
  const plain = { flag: "true", number: "1", date: "2026-01-01 00:00:00" };
  const added = {
    fields: [{ table: "incident", field: "u_planted_choice", label: "Planted choice", type: "string", max_length: "40", active: "true", scope: "global" }],
    choices: [
      { table: "incident", field: "u_planted_choice", value: "1", label: "New", sequence: "100" },
      { table: "incident", field: "u_planted_choice", value: "2", label: "Closed", sequence: "200" },
    ],
  };
  const planted = new Map();
  const word = (file, column) => {
    const next = `zq7planted${planted.size}x`;
    planted.set(next, `${file}.${column}`);
    return next;
  };
  const first = {};
  let ids = 0;
  for (const [file, rules] of Object.entries(STORED_RULES)) {
    const tsv = path.join(dir, `${file}.tsv`);
    const lines = existsSync(tsv) ? readFileSync(tsv, "utf8").split("\n").filter(Boolean) : [Object.keys(rules).join("\t")];
    const header = (lines[0] ?? "").split("\t");
    const ruleOf = (column) => rules[column] ?? "text";
    const rows = lines.slice(1).map((line) => line.split("\t").map(unescapeTsv));
    const linked = (column) => {
      const [target, held] = LINKS[file]?.[column] ?? [];
      if (!target) return undefined;
      assert.ok(first[target], `${file}.${column} points at ${target}, which STORED_RULES lists before ${file}`);
      return first[target][held];
    };
    for (const row of added[file] ?? []) rows.push(header.map((column) => row[column] ?? plain[ruleOf(column)] ?? ""));
    if (!rows.length) {
      rows.push(
        header.map(
          (column) =>
            own[file]?.[column] ??
            keys[column] ??
            linked(column) ??
            plain[ruleOf(column)] ??
            (ruleOf(column) === "id" ? fakeSysId(0xf0600 + ids++) : `planted_${column}`),
        ),
      );
    }
    first[file] = Object.fromEntries(header.map((column, at) => [column, rows[0][at]]));
    for (const row of rows) {
      header.forEach((column, at) => {
        const rule = ruleOf(column);
        if (!plantable(file, column, rule)) return;
        row[at] = rule === "name" ? plantedLabel(row[at], word(file, column)) : PLANTED[rule](word(file, column));
      });
    }
    writeFileSync(tsv, `${[header.join("\t"), ...rows.map((row) => row.map(escapeTsv).join("\t"))].join("\n")}\n`);
  }
  for (const dataset of ["fields", "choices"]) writeRowIndex(dir, dataset);
  writeIndexDb(dir);
  return planted;
}

/** Every planted word in `text`, by the file and column it was planted in. */
const leaked = (text, planted) => [...new Set(text.match(PLANTED_WORD) ?? [])].map((word) => planted.get(word) ?? word);

test("FIX-060: a current build of an older masking gives the analyzer, the run's domain and the staleness check no free-text column, and no label or name but the keys they look up, unmasked; the Schema masks them again", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  // B-340: a synthetic profile keeps and shows the domains' names, so the run's domain names one.
  writeInstance(env, "ds", { dataClass: "synthetic" });
  const fixture = { ...knowledgeFixture("acme-ds"), domainNames: true };
  const [, , beta] = fixture.datasets.domains.map(([sysId]) => sysId);
  // Built before the run's clock, so the platform build the run reports judges it.
  writeKnowledge("ds", "ds1.service-now.com", fixture, 1, undefined, { now: () => new Date(FIXED_NOW - 86_400_000) });
  const build = currentBuild("ds");
  const planted = plantSecrets(build.dir);
  const covered = Object.entries(STORED_RULES).flatMap(([file, rules]) =>
    Object.entries(rules)
      .filter(([column, rule]) => plantable(file, column, rule))
      .map(([column]) => `${file}.${column}`),
  );
  for (const column of ["choices.value", "choices.label", "tables.label", "scopes.vendor", "domains.name", "business_rules.name", "db_views.label"]) {
    assert.ok(covered.includes(column), `${column} is plantable`);
  }
  assert.deepEqual(
    covered.filter((column) => ![...planted.values()].includes(column)),
    [],
    "every free-text column, and every label and name but the keys, holds a planted secret",
  );
  // The masking upgrade: the current build is of an older version until a discover replaces it: the version before, one
  // from before B-250 recorded none, or a meta.json whose version is no number (read as 1).
  const metaFile = path.join(build.dir, "meta.json");
  const { masking: _masking, ...unstamped } = JSON.parse(readFileSync(metaFile, "utf8"));
  const stamp = (masking) => writeFileSync(metaFile, JSON.stringify(masking === undefined ? unstamped : { ...unstamped, masking }));

  // The analyzer's knowledge: every lookup of the Schema, through index.db where it is usable and through the TSV files.
  const backends = [];
  for (const withDb of sqliteStatus().sqlite ? [true, false] : [false]) {
    if (!withDb) rmSync(path.join(build.dir, "index.db"), { force: true });
    for (const masking of [MASK_VERSION - 1, undefined, "x"]) {
      stamp(masking);
      const schema = openSchema("ds");
      const what = `${schema.backend}, masking ${masking}`;
      try {
        backends.push(schema.backend);
        const seen = [schema.tableNames(), schema.scopes(), [...(schema.scriptIncludeNames() ?? [])], schema.staleness(), schema.describe()];
        for (const table of schema.tableNames()) {
          seen.push(schema.table(table), schema.ancestors(table), schema.descendants(table), schema.fields(table));
          for (const { field } of schema.ownFields(table)) {
            seen.push(schema.field(table, field), schema.walk(table, field), schema.choices(table, field), schema.definedBelow(table, field));
          }
        }
        for (const scope of schema.scopes()) seen.push(schema.scope(scope.sysId), schema.scope(scope.scope));
        assert.deepEqual(leaked(JSON.stringify(seen), planted), [], what);
        // The qualifier, the labels and the choices' values stay, masked again by their columns' rules.
        assert.equal(schema.field("incident", "caller_id").referenceQual, "u_password=[REDACTED:secret]^active=true", what);
        assert.deepEqual(
          schema.choices("incident", "u_planted_choice").map(({ value, label }) => [value, label]),
          [
            ["1 [REDACTED:secret]", "New [REDACTED:secret]"],
            ["2 [REDACTED:secret]", "Closed [REDACTED:secret]"],
          ],
          what,
        );
        assert.equal(schema.field("incident", "u_planted_choice").label, "Planted choice [REDACTED:secret]", what);
        assert.match(schema.table("incident").label, / \[REDACTED:secret\]$/, what);
      } finally {
        schema.close();
      }
    }
  }
  assert.deepEqual(backends, sqliteStatus().sqlite ? ["sqlite", "sqlite", "sqlite", "tsv", "tsv", "tsv"] : ["tsv", "tsv", "tsv"]);
  stamp(MASK_VERSION - 1);

  // A run: the analyzer judges the script by this build, lists the choices of a value no choice holds, names the
  // session's domain from it, and finds the build stale by the platform build the instance reports; STALE.md says why.
  // `check` judges it too, without a run.
  const script = path.join(tempDir("ai4snow-kb-"), "q.js");
  writeFileSync(
    script,
    "var gr = new GlideRecord('incident');\ngr.addQuery('caller_id.u_value', 'x');\ngr.addQuery('u_missing', 'x');\ngr.addQuery('u_planted_choice', 'zzz');\ngr.setLimit(5);\ngr.query();\nreturn gr.getRowCount();\n",
  );
  const live = { capture: {}, sessionDomain: beta, build: "glide-planted-other" };
  const fake = fakeFetch(scriptsBackground(scriptOutput((m) => [`${m.result}1`, `${m.meta}${JSON.stringify(live)}`])));
  const run = await runCli(["run", script, "-i", "ds"], { env, fetchImpl: fake.fetchImpl });
  assert.equal(run.exit, 0, run.stdout);
  assert.equal(run.json.analysis?.knowledge?.build, build.id, "the analyzer read this build");
  assert.equal(run.json.analysis.findings.find((finding) => finding.rule === "KB-UNKNOWN-FIELD")?.line, 3);
  const choice = run.json.analysis.findings.find((finding) => finding.rule === "KB-CHOICE-VALUE");
  assert.equal(choice?.line, 4);
  assert.equal(choice.fix, "Use a stored value: 1 [REDACTED:secret] (New [REDACTED:secret]), 2 [REDACTED:secret] (Closed [REDACTED:secret]).");
  assert.deepEqual(run.json.domain, { sysId: beta, name: "ACME Beta [REDACTED:secret]" });
  assert.equal(run.json.kb?.stale?.reason, "build");
  const stale = readFileSync(path.join(knowledgeDir("ds"), STALE_FILE), "utf8");
  const checked = await runCli(["check", script, "-i", "ds"], { env });
  assert.equal(checked.exit, 0, checked.stdout);
  for (const [what, text] of [
    ["run", `${run.stdout}${run.stderr}`],
    ["STALE.md", stale],
    ["check", `${checked.stdout}${checked.stderr}`],
  ]) {
    assert.deepEqual(leaked(text, planted), [], what);
  }
});

test(
  "the FTS tables of index.db are rebuilt from masked rows: a word planted in a build from before B-250 is gone after the re-read and the next discover",
  { skip: !sqliteStatus().sqlite && "node:sqlite is not usable here" },
  async () => {
    const { sqlite } = sqliteStatus();
    const live = liveInstance(extracted);
    assert.equal((await discover(PROFILE, { session: live.session, datasets: small(25) })).ok, true);
    const before = currentBuild("dev");
    unstamp(path.join(before.dir, "meta.json"));
    const word = "zq7plantedftsword250";
    const ftsTables = (db) =>
      db
        .prepare("SELECT name FROM sqlite_master WHERE name LIKE 'find\\_%' ESCAPE '\\' AND sql LIKE '%fts5%'")
        .all()
        .map((row) => row.name);
    const count = (db, table, term) => db.prepare(`SELECT count(*) AS n FROM "${table}" WHERE "${table}" MATCH ?`).get(`"${term}"`).n;
    const old = new sqlite.DatabaseSync(path.join(before.dir, "index.db"));
    try {
      for (const table of ftsTables(old)) {
        old.prepare(`INSERT INTO "${table}" (rowid, words) VALUES (?, ?)`).run(1_000_000, word);
        assert.equal(count(old, table, word), 1, `${table}: planted`);
      }
    } finally {
      old.close();
    }

    const refreshed = await discover(PROFILE, { session: live.session, datasets: small(25), incremental: true });
    assert.equal(refreshed.ok, true, refreshed.message);
    assert.equal(refreshed.refresh.mode, "full");
    // The build it replaced stays for readers in flight; the next discover, an hour on, deletes it with its index.db.
    const past = new Date(Date.now() - 61 * 60_000);
    utimesSync(path.join(knowledgeDir("dev"), CURRENT_FILE), past, past);
    const signedOut = async () => ({ ok: false, failure: "auth", message: "the sign-in was refused", ran: "no", phase: "login" });
    assert.equal((await discover(PROFILE, { session: signedOut, datasets: small(25) })).failure, "auth");
    assert.equal(existsSync(before.dir), false, "the build from before B-250 is deleted");
    const db = new sqlite.DatabaseSync(path.join(currentBuild("dev").dir, "index.db"));
    try {
      const tables = ftsTables(db);
      assert.deepEqual(tables.sort(), ["find_fields", "find_tables"]);
      for (const table of tables) assert.equal(count(db, table, word), 0, table);
      assert.ok(count(db, "find_tables", "incident") > 0, "rebuilt from the rows just read");
    } finally {
      db.close();
    }
  },
);

test("knowledge that is implausible after a complete extraction leaves no checkpoint", async () => {
  const noUser = { ...extracted, datasets: { ...extracted.datasets, tables: extracted.datasets.tables.filter((r) => r[1] !== "sys_user") } };
  const result = await discover(PROFILE, { fetchImpl: fakeInstance(noUser).fetchImpl, datasets: small(25) });
  assert.deepEqual([result.ok, result.failure, result.resumable], [false, "extract", undefined]);
  assert.equal(existsSync(path.join(knowledgeDir("dev"), STAGING_DIR)), false);
});

test("CLI discover of implausible knowledge exits 2 with failure extract and keeps the previous knowledge", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  const previous = writeKnowledge("dev", "dev1", extracted, 10);
  const noUser = { ...extracted, datasets: { ...extracted.datasets, tables: extracted.datasets.tables.filter((r) => r[1] !== "sys_user") } };
  const { exit, json } = await runCli(["discover", "-i", "dev"], { env, fetchImpl: fakeInstance(noUser).fetchImpl });
  assert.equal(exit, 2);
  assert.equal(json.failure, "extract");
  assert.match(json.message, /sys_user not among the tables/);
  assert.equal(readMeta("dev").discoveredAt, previous.discoveredAt);
});

test("kb status reports a knowledge base of another format, or an implausible one, as missing with a rebuild hint", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeKnowledge("dev", "dev1", extracted, 10);
  const file = path.join(currentBuild("dev").dir, "meta.json");
  const meta = JSON.parse(readFileSync(file, "utf8"));
  const stale = [
    { ...meta, format: meta.format + 1 },
    { ...meta, counts: { ...meta.counts, tables: 0, fields: 0 }, info: { ...meta.info, build: undefined } },
  ];
  for (const variant of stale) {
    writeFileSync(file, JSON.stringify(variant));
    writeInstance(env, "dev");
    const { exit, json } = await runCli(["kb", "status", "-i", "dev"], { env });
    assert.equal(exit, 0);
    assert.equal(json.status, "missing");
    assert.deepEqual(json.hints, ["ai-4-snow discover -i dev"]);
  }
});

// --- B-107: generations, atomic pointer, per-instance lock ---

const pointer = (instance = "dev") => readFileSync(path.join(knowledgeDir(instance), CURRENT_FILE), "utf8").trim();
const builds = (instance = "dev") => readdirSync(path.join(knowledgeDir(instance), BUILDS_DIR)).sort();
const next = { ...extracted, info: { ...extracted.info, build: "glide-next" } };

test("a build lands in builds/<utc compact>-<hash6>/ and current.txt names it", () => {
  writeKnowledge("dev", "dev1", extracted, 10);
  assert.match(pointer(), /^\d{8}T\d{6}Z-[0-9a-f]{6}$/);
  assert.deepEqual(builds(), [pointer()]);
  assert.deepEqual(currentBuild("dev"), { id: pointer(), dir: path.join(knowledgeDir("dev"), BUILDS_DIR, pointer()) });
  assert.deepEqual(readdirSync(knowledgeDir("dev")).sort(), [BUILDS_DIR, LINEAGE_FILE, CURRENT_FILE]);
});

test("a reader during an in-progress build sees the previous build", () => {
  const previous = writeKnowledge("dev", "dev1", extracted, 10);
  const before = pointer();
  let seen;
  const meta = writeKnowledge("dev", "dev1", next, 10, undefined, {
    beforePublish: (id) => {
      assert.ok(builds().includes(id), "the new build is complete in builds/");
      seen = { meta: readMeta("dev"), build: currentBuild("dev"), table: tableView(loadKnowledge("dev"), "incident") };
    },
  });
  assert.equal(seen.meta.discoveredAt, previous.discoveredAt);
  assert.equal(seen.meta.info.build, "glide-test");
  assert.equal(seen.build.id, before);
  assert.match(seen.table, /caller_id/);
  assert.equal(readMeta("dev").discoveredAt, meta.discoveredAt);
  assert.equal(readMeta("dev").info.build, "glide-next");
});

test("a crash in the middle of a build leaves current.txt unchanged and no leftovers", () => {
  writeKnowledge("dev", "dev1", extracted, 10);
  const before = pointer();
  assert.throws(
    () =>
      writeKnowledge("dev", "dev1", next, 10, undefined, {
        beforePublish: () => {
          throw new Error("simulated crash");
        },
      }),
    /simulated crash/,
  );
  assert.equal(pointer(), before);
  assert.deepEqual(builds(), [before]);
  assert.equal(readMeta("dev").info.build, "glide-test");
});

test("old builds beyond 2 are pruned: the current one and the one before it stay", () => {
  const published = [];
  for (let i = 0; i < 4; i++) {
    writeKnowledge("dev", "dev1", { ...extracted, info: { ...extracted.info, build: `glide-${i}` } }, 10);
    published.push(pointer());
  }
  assert.equal(new Set(published).size, 4, "every build has its own id");
  assert.deepEqual(builds(), published.slice(-2).sort());
  assert.equal(readMeta("dev").info.build, "glide-3");

  // Leftovers of crashed writers go once they are an hour old.
  const root = knowledgeDir("dev");
  const old = new Date(Date.now() - 2 * 60 * 60_000);
  const leftovers = [path.join(root, BUILDS_DIR, "x.staging-4242"), `${root}.staging-4242`, path.join(root, BUILDS_DIR, "y.staging-4243")];
  for (const dir of leftovers) mkdirSync(dir);
  for (const dir of leftovers.slice(0, 2)) utimesSync(dir, old, old);
  writeKnowledge("dev", "dev1", extracted, 10);
  assert.deepEqual(
    leftovers.map((dir) => existsSync(dir)),
    [false, false, true],
  );
});

test("an open handle on the current build's files does not stop the next builds", () => {
  writeKnowledge("dev", "dev1", extracted, 10);
  const first = pointer();
  const fd = openSync(path.join(currentBuild("dev").dir, "fields.tsv"), "r");
  try {
    writeKnowledge("dev", "dev1", next, 10);
    writeKnowledge("dev", "dev1", next, 10);
    assert.notEqual(pointer(), first);
    assert.equal(readMeta("dev").info.build, "glide-next");
  } finally {
    closeSync(fd);
  }
});

/** The host discover stores for profile dev (writeInstance's): a command compares it with the profile's, a host without a dot as it is (FIX-245). */
const DEV_HOST = "dev1.service-now.com";

test("the old flat layout moves into a build on first read", async () => {
  writeKnowledge("dev", DEV_HOST, extracted, 10);
  const root = knowledgeDir("dev");
  const build = currentBuild("dev").dir;
  // Flat layouts predate instance.json (B-301), the row indexes (B-313) and index.db (B-602).
  const files = readdirSync(build).filter((name) => name !== "instance.json" && !name.endsWith(".idx.json") && name !== "index.db");
  for (const name of files) copyFileSync(path.join(build, name), path.join(root, name));
  rmSync(path.join(root, BUILDS_DIR), { recursive: true });
  rmSync(path.join(root, CURRENT_FILE));

  const meta = readMeta("dev");
  assert.equal(meta.info.build, "glide-test");
  assert.match(pointer(), /^\d{8}T\d{6}Z-[0-9a-f]{6}$/);
  assert.deepEqual(readdirSync(currentBuild("dev").dir).sort(), files.sort());
  assert.deepEqual(readdirSync(root).sort(), [BUILDS_DIR, LINEAGE_FILE, CURRENT_FILE], "the flat files are gone");
  writeInstance({ AI4SNOW_HOME: process.env.AI4SNOW_HOME }, "dev");
  const { exit, stdout } = await runCli(["kb", "table", "incident", "-i", "dev"], { env: { AI4SNOW_HOME: process.env.AI4SNOW_HOME } });
  assert.equal(exit, 0);
  assert.match(stdout, /caller_id/);
});

test("readers never see missing knowledge while another process swaps builds", async () => {
  writeKnowledge("dev", "dev1", extracted, 10);
  const input = path.join(tempDir("ai4snow-swap-"), "extracted.json");
  writeFileSync(input, JSON.stringify(next));
  const store = new URL("../build/knowledge/store.js", import.meta.url).href;
  const code = `const { writeKnowledge } = await import(${JSON.stringify(store)});
const x = JSON.parse(require("node:fs").readFileSync(${JSON.stringify(input)}, "utf8"));
for (let i = 0; i < 30; i++) writeKnowledge("dev", "dev1", x, i);`;
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, ["--input-type=commonjs", "-e", `(async () => { ${code} })().catch((e) => { console.error(e); process.exit(1); })`], {
    env: { ...process.env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const exited = new Promise((resolve) => child.on("exit", resolve));
  let done = false;
  exited.then(() => (done = true));
  let reads = 0;
  while (!done) {
    assert.ok(readMeta("dev"), `missing after ${reads} reads`);
    reads++;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(await exited, 0, stderr);
  assert.equal(readMeta("dev").info.build, "glide-next");
  assert.equal(builds().length, 2);
});

/**
 * Calls `read` with the reader paused at its read of build `paused`'s meta.json while a discover
 * publishes two newer builds. The second one's prune of `paused` is caught midway, as a reader
 * sees it while rmSync runs: meta.json deleted, the folder still there.
 */
async function pausedAcrossTwoSwaps(paused, read) {
  const meta = path.join(paused.dir, "meta.json");
  const { openSync: realOpen, rmSync: realRm } = fs;
  let swapped = false;
  fs.openSync = function (file, ...rest) {
    if (!swapped && file === meta) {
      swapped = true;
      writeKnowledge("dev", DEV_HOST, next, 11);
      writeKnowledge("dev", DEV_HOST, next, 12);
    }
    return realOpen.call(this, file, ...rest);
  };
  fs.rmSync = function (file, ...rest) {
    return file === paused.dir ? realRm.call(this, meta) : realRm.call(this, file, ...rest);
  };
  syncBuiltinESMExports();
  try {
    return await read();
  } finally {
    fs.openSync = realOpen;
    fs.rmSync = realRm;
    syncBuiltinESMExports();
    assert.ok(swapped, "the reader read the paused build's meta.json");
    rmSync(paused.dir, { recursive: true, force: true });
  }
}

test("a reader paused between resolving the current build and reading its meta.json while two builds are published reads the new one", async () => {
  writeKnowledge("dev", DEV_HOST, extracted, 10);
  const meta = await pausedAcrossTwoSwaps(currentBuild("dev"), () => readMeta("dev"));
  assert.ok(meta, "the knowledge was reported missing");
  assert.equal(meta.buildId, pointer());
  assert.equal(meta.info.build, "glide-next");

  // A command reads the build and its meta as one snapshot, the new build's.
  writeInstance({ AI4SNOW_HOME: process.env.AI4SNOW_HOME }, "dev");
  const paused = currentBuild("dev");
  const { exit, json } = await pausedAcrossTwoSwaps(paused, () => runCli(["kb", "status", "-i", "dev"], { env: { AI4SNOW_HOME: process.env.AI4SNOW_HOME } }));
  assert.equal(exit, 0);
  assert.equal(json.status, "ready");
  assert.equal(json.dir, currentBuild("dev").dir);
  assert.notEqual(json.dir, paused.dir);
});

test("kb status points at the current build's folder", async () => {
  writeKnowledge("dev", DEV_HOST, extracted, 10);
  writeInstance({ AI4SNOW_HOME: process.env.AI4SNOW_HOME }, "dev");
  const { json } = await runCli(["kb", "status", "-i", "dev"], { env: { AI4SNOW_HOME: process.env.AI4SNOW_HOME } });
  assert.equal(json.dir, currentBuild("dev").dir);
  assert.ok(existsSync(path.join(json.dir, "fields.tsv")));
});

/** A fake fetch that holds every request until `open()` is called. */
function gated(inner) {
  let open;
  const gate = new Promise((resolve) => (open = resolve));
  return { fetchImpl: async (...args) => (await gate, inner(...args)), open };
}

test("a second discover while the first holds the lock exits 2 busy and sends nothing", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  const previous = writeKnowledge("dev", "dev1", extracted, 10);
  const first = gated(fakeInstance(next).fetchImpl);
  const running = discover(PROFILE, { fetchImpl: first.fetchImpl, datasets: small(25) });
  const holder = JSON.parse(readFileSync(lockFile("dev"), "utf8"));

  const second = fakeFetch({});
  const { exit, json, stderr } = await runCli(["discover", "-i", "dev"], { env, fetchImpl: second.fetchImpl });
  assert.equal(exit, 2);
  assert.equal(json.failure, "busy");
  assert.equal(json.ok, false);
  assert.equal(json.startedAt, holder.startedAt);
  assert.match(json.message, /another discover of "dev" has been running since/);
  assert.match(stderr, /busy/);
  assert.deepEqual(second.calls, [], "nothing was sent");
  assert.equal(readMeta("dev").discoveredAt, previous.discoveredAt);

  first.open();
  const result = await running;
  assert.equal(result.ok, true, result.message);
  assert.equal(readMeta("dev").info.build, "glide-next");
  assert.equal(existsSync(lockFile("dev")), false, "the lock is released");
});

test("a stale lock left by a dead discover is taken over with a warning", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  mkdirSync(knowledgeDir("dev"), { recursive: true });
  const startedAt = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
  writeFileSync(lockFile("dev"), JSON.stringify({ pid: process.pid, host: "elsewhere", startedAt }));
  const { exit, json, stderr } = await runCli(["discover", "-i", "dev"], { env, fetchImpl: fakeInstance(extracted).fetchImpl });
  assert.equal(exit, 0, json.message);
  assert.match(json.warnings[0], new RegExp(`took over a stale lock of a discover started ${startedAt}`));
  assert.match(stderr, /warning: took over a stale lock/);
  assert.equal(existsSync(lockFile("dev")), false);
});

test("FIX-076: text planted in the knowledge lock's file does not reach the output of discover", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  mkdirSync(knowledgeDir("dev"), { recursive: true });
  const plant = (startedAt, rest) => writeFileSync(lockFile("dev"), JSON.stringify({ pid: process.ppid, host: "planted host", startedAt, ...rest }));
  const run = async (argv) => {
    const out = await runCli([...argv, "-i", "dev"], { env, stdinIsTTY: true, fetchImpl: fakeInstance(extracted).fetchImpl });
    assert.ok(!`${out.stdout}${out.stderr}`.includes("planted"), `${out.stdout}${out.stderr}`);
    return out;
  };
  // Date.parse reads a comment in parentheses as part of a date.
  const started = "2026-01-01 (planted text)";
  plant(started, { expiresAt: new Date(Date.now() + 600_000).toISOString(), epoch: 1, token: "planted" });
  const busy = await run(["discover"]);
  assert.deepEqual([busy.exit, busy.json.failure, "startedAt" in busy.json], [2, "busy", false]);
  assert.match(busy.json.message, new RegExp(`^another discover of "dev" is running \\(process ${process.ppid}\\); nothing was sent`));
  plant(started, { expiresAt: "2026-01-01T00:00:00.000Z", epoch: 1, token: "planted" });
  const { exit, json } = await run(["discover"]);
  assert.equal(exit, 0, json.message);
  assert.equal(json.warnings[0], `took over a stale lock of a discover (process ${process.ppid})`);
});

test("B-022: a discover whose lock was taken over after its TTL stops before its next write and publishes nothing", async () => {
  const previous = writeKnowledge("dev", "dev1", extracted, 10);
  const first = gated(fakeInstance(next).fetchImpl);
  const running = discover(PROFILE, { fetchImpl: first.fetchImpl, datasets: small(25) });
  // Meanwhile another discover, whose clock is past the first one's TTL, takes the lock over.
  const taker = acquireLock(lockFile("dev"), { now: () => Date.now() + DISCOVER_LOCK_TTL_MS + 1000, pid: process.ppid });
  first.open();
  const result = await running;
  assert.deepEqual([result.ok, result.failure, result.startedAt], [false, "busy", taker.info.startedAt]);
  assert.match(
    result.message,
    /took the instance lock over after this discover held it past its TTL; this one stopped before its next write and published nothing/,
  );
  assert.equal(readMeta("dev").discoveredAt, previous.discoveredAt, "nothing was published");
  assert.equal(taker.held(), true, "the stopped discover left the new holder's lock alone");
  taker.release();
});

test("FIX-054 AC 1: a discover that meets an asking command's purge holding the instance lock waits a few seconds, then is busy with the purge's message and sends nothing", async () => {
  const root = knowledgeDir("dev");
  const file = path.join(root, "deleted-builds.json");
  const before = writeKnowledge("dev", "dev1", extracted, 10).buildId;
  writeKnowledge("dev", "dev1", next, 10);
  unstamp(path.join(root, BUILDS_DIR, before, "meta.json"));
  const past = new Date(Date.now() - 61 * 60_000);
  utimesSync(path.join(root, CURRENT_FILE), past, past);
  // While the purge records its deletion under the lock, a discover starts.
  const fake = fakeFetch({});
  const slept = [];
  const { renameSync: realRename } = fs;
  let held;
  let met;
  fs.renameSync = function (from, to, ...rest) {
    const done = realRename.call(this, from, to, ...rest);
    if (to === file && !met) {
      held = JSON.parse(readFileSync(lockFile("dev"), "utf8"));
      met = discover(PROFILE, { fetchImpl: fake.fetchImpl, lock: { sleep: (ms) => slept.push(ms) } });
    }
    return done;
  };
  syncBuiltinESMExports();
  try {
    assert.deepEqual(purgeReplacedBuilds().deleted, { dev: [before] });
  } finally {
    fs.renameSync = realRename;
    syncBuiltinESMExports();
  }
  assert.equal(held.purpose, "purge");
  const result = await met;
  assert.deepEqual([result.ok, result.failure, result.startedAt], [false, "busy", held.startedAt]);
  assert.equal(
    result.message,
    `another ai-4-snow command (process ${process.pid}) has held the knowledge lock of "dev" since ${held.startedAt} and is deleting its builds masked by an older version; nothing was sent. Run the discover again in a moment.`,
  );
  assert.equal(
    slept.reduce((sum, ms) => sum + ms, 0),
    5000,
    "it waited a few seconds for the purge first",
  );
  assert.deepEqual(fake.calls, [], "nothing was sent");
});

test("FIX-054 AC 2: a discover whose purge releases the instance lock within the wait runs", async () => {
  writeKnowledge("dev", "dev1", extracted, 10);
  const purge = acquireLock(lockFile("dev"), { purpose: "purge" });
  let polls = 0;
  const result = await discover(PROFILE, { fetchImpl: fakeInstance(next).fetchImpl, lock: { sleep: () => ++polls === 3 && purge.release() } });
  assert.equal(result.ok, true, result.message);
  assert.equal(polls, 3);
  assert.equal(readMeta("dev").info.build, "glide-next");
  assert.equal(existsSync(lockFile("dev")), false, "the lock is released");
});

test("FIX-282: discover's schema says a busy failure's startedAt is when whatever holds the knowledge lock took it, naming each holder as the messages do", () => {
  const schema = JSON.parse(readFileSync(new URL("../schemas/discover.v1.json", import.meta.url), "utf8"));
  const { description } = schema.properties.startedAt;
  for (const purpose of ["discover", "purge", "class"]) assert.ok(description.includes(holderNoun(purpose)), `${purpose}: ${description}`);
  assert.doesNotMatch(description, /when the discover holding/);
});

test("FIX-054 AC 3: a discover's lock names its purpose, and another discover is busy at once with the message of before; a lock without a purpose, or with one this version does not know, reads as a discover", async () => {
  writeKnowledge("dev", "dev1", extracted, 10);
  const first = gated(fakeInstance(next).fetchImpl);
  const running = discover(PROFILE, { fetchImpl: first.fetchImpl, datasets: small(25) });
  const fake = fakeFetch({});
  const slept = [];
  const again = () => discover(PROFILE, { fetchImpl: fake.fetchImpl, lock: { sleep: (ms) => slept.push(ms) } });
  let holder;
  let busy;
  try {
    holder = JSON.parse(readFileSync(lockFile("dev"), "utf8"));
    busy = await again();
  } finally {
    first.open();
  }
  assert.equal((await running).ok, true);
  assert.equal(holder.purpose, "discover");
  assert.deepEqual([busy.failure, busy.startedAt], ["busy", holder.startedAt]);
  assert.equal(
    busy.message,
    `another discover of "dev" has been running since ${holder.startedAt} (process ${process.pid}); nothing was sent. Wait for it to finish, then check: ai-4-snow kb status -i dev`,
  );
  // A lock written before FIX-054 names no purpose; a newer version's may name one this version does not know.
  for (const named of [{}, { purpose: "migrate" }]) {
    const startedAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 600_000).toISOString();
    writeFileSync(lockFile("dev"), JSON.stringify({ pid: process.ppid, host: "elsewhere", startedAt, expiresAt, epoch: 1, token: "t", ...named }));
    const old = await again();
    assert.equal(
      old.message,
      `another discover of "dev" has been running since ${startedAt} (process ${process.ppid}); nothing was sent. Wait for it to finish, then check: ai-4-snow kb status -i dev`,
      JSON.stringify(named),
    );
  }
  assert.deepEqual(slept, [], "it never waits for a discover");
  assert.deepEqual(fake.calls, [], "nothing was sent");
});

/** B-022's case: while a discover waits on the instance, a holder named `purpose`, whose clock is past the discover's TTL, takes its lock over. */
async function lostTo(purpose) {
  const previous = writeKnowledge("dev", "dev1", extracted, 10);
  const first = gated(fakeInstance(next).fetchImpl);
  const running = discover(PROFILE, { fetchImpl: first.fetchImpl, datasets: small(25) });
  const taker = acquireLock(lockFile("dev"), { now: () => Date.now() + DISCOVER_LOCK_TTL_MS + 1000, pid: process.ppid, purpose });
  first.open();
  const result = await running;
  assert.deepEqual([result.ok, result.failure, result.startedAt], [false, "busy", taker.info.startedAt]);
  assert.equal(readMeta("dev").discoveredAt, previous.discoveredAt, "nothing was published");
  assert.equal(taker.held(), true, "the stopped discover left the new holder's lock alone");
  taker.release();
  return { message: result.message, known: `process ${process.ppid}, started ${taker.info.startedAt}` };
}

test("FIX-054 AC 4: a discover whose expired lock a purge took over stops with a message that names the purge, and offers --resume", async () => {
  const { message, known } = await lostTo("purge");
  assert.equal(
    message,
    `another ai-4-snow command (${known}) took the knowledge lock of "dev" over to delete builds masked by an older version after this discover held it past its TTL (the process was paused or stalled); this one stopped before its next write and published nothing. Run it again in a moment; --resume continues from the last stored page: ai-4-snow discover -i dev --resume`,
  );
});

test("FIX-054: a discover whose expired lock a change of the data class took over says that its staged pages may be gone, and offers no --resume", async () => {
  const { message, known } = await lostTo("class");
  assert.equal(
    message,
    `another ai-4-snow command (${known}) took the knowledge lock of "dev" over to change its data class after this discover held it past its TTL (the process was paused or stalled); this one stopped before its next write and published nothing, and the pages it staged may be gone with the change. Run the discover again in a moment.`,
  );
});

test("FIX-054: the warning of a discover that takes over a stale lock names what held it: a purge, or a change of the data class", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  mkdirSync(knowledgeDir("dev"), { recursive: true });
  for (const [purpose, holder] of [
    ["purge", "a purge of builds masked by an older version"],
    ["class", "a change of the data class"],
  ]) {
    const startedAt = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    writeFileSync(lockFile("dev"), JSON.stringify({ pid: process.pid, host: "elsewhere", startedAt, purpose }));
    const { exit, json } = await runCli(["discover", "-i", "dev"], { env, fetchImpl: fakeInstance(extracted).fetchImpl });
    assert.equal(exit, 0, json.message);
    assert.equal(json.warnings[0], `took over a stale lock of ${holder} started ${startedAt} (process ${process.pid} on elsewhere)`);
  }
});

test("B-022 AC 3: a discover killed mid-build frees the instance lock at its TTL, not after 2 hours", async () => {
  const env = { AI4SNOW_HOME: process.env.AI4SNOW_HOME };
  writeInstance(env, "dev");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const log = path.join(tempDir("ai4snow-kill-"), "requests.log");
  // The real CLI against an instance whose script POST never answers: killed while it builds.
  // The preload through NODE_OPTIONS: the bin refuses node's own --import at start-up (FIX-017).
  const preload = pathToFileURL(path.join(root, "test", "support", "hung-instance.mjs")).href;
  const child = spawn(process.execPath, [path.join(root, "build", "bin.js"), "discover", "-i", "dev"], {
    env: { ...uninstrumentedEnv({ PATH: process.env.PATH, ...env }), AI4SNOW_FAKE_LOG: log, NODE_OPTIONS: `--import=${preload}` },
    stdio: "ignore",
  });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  const deadline = Date.now() + 60_000;
  while (!(existsSync(log) && readFileSync(log, "utf8").includes("POST sys.scripts.do"))) {
    assert.ok(Date.now() < deadline, "the discover never sent its first script");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const held = JSON.parse(readFileSync(lockFile("dev"), "utf8"));
  assert.equal(held.pid, child.pid);
  child.kill("SIGKILL");
  await exited;
  const expires = Date.parse(held.expiresAt);
  assert.equal(expires - Date.parse(held.startedAt), DISCOVER_LOCK_TTL_MS);
  assert.ok(DISCOVER_LOCK_TTL_MS <= 31 * 60_000, "the session's 30-minute deadline plus 60 s");
  // Seen from where its process cannot be checked (another host, or its pid in use again), the lock stays until its TTL.
  const unseen = { isAlive: () => true };
  const early = await discover(PROFILE, { fetchImpl: fakeInstance(extracted).fetchImpl, lock: { ...unseen, now: () => expires - 1000 } });
  assert.equal(early.failure, "busy", early.message);
  assert.equal(early.startedAt, held.startedAt);
  const late = await discover(PROFILE, { fetchImpl: fakeInstance(extracted).fetchImpl, lock: { ...unseen, now: () => expires } });
  assert.equal(late.ok, true, late.message);
  assert.match(late.warnings[0], new RegExp(`took over a stale lock of a discover started ${held.startedAt} \\(process ${child.pid} on `));
});

// FIX-318: an open that waits for a pipe's other end blocks its whole process, so each runs in one of its own with a time limit.
const POSIX_ONLY = { skip: process.platform === "win32" };
function inTime(what, code, input) {
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    env: uninstrumentedEnv(),
    input: JSON.stringify(input),
    timeout: 30_000,
    killSignal: "SIGKILL",
    encoding: "utf8",
  });
  assert.equal(child.error, undefined, `${what} waits for a pipe`);
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}
const built = (file) => JSON.stringify(new URL(`../build/${file}`, import.meta.url).href);
const INPUT = `import { readFileSync } from "node:fs";\nconst input = JSON.parse(readFileSync(0, "utf8"));\n`;

test("a pipe in the place of the staged checkpoint: no discover waits for it, and a plain one publishes (FIX-318)", POSIX_ONLY, async () => {
  const code = `${INPUT}const { discover } = await import(${built("knowledge/discover.js")});
const fetchImpl = async () => { throw new Error("no network"); };
const { ok } = await discover(input.profile, { fetchImpl, ...input.options });
console.log(JSON.stringify({ ok }));`;
  const file = path.join(knowledgeDir("dev"), STAGING_DIR, CHECKPOINT_FILE);
  for (const options of [{}, { resume: true }, { incremental: true }]) {
    rmSync(path.dirname(file), { recursive: true, force: true });
    mkdirSync(path.dirname(file), { recursive: true });
    execFileSync("mkfifo", [file]);
    assert.deepEqual(inTime(`discover ${JSON.stringify(options)}`, code, { profile: PROFILE, options }), { ok: false });
    const done = await discover(PROFILE, { fetchImpl: fakeInstance(extracted).fetchImpl, datasets: small(25), ...options });
    assert.equal(done.ok, true, done.message);
    assert.deepEqual(
      (done.warnings ?? []).filter((line) => line.startsWith("cannot resume")),
      options.resume ? ["cannot resume: nothing to resume; starting from the first page"] : [],
    );
  }
});

test("a pipe in the place of a staged file: a resume starts over and its next page does not wait (FIX-318)", POSIX_ONLY, () => {
  const root = tempDir("ai4snow-staged-");
  const options = { host: "dev1.service-now.com", info: extracted.info, datasets: small(25).map(({ file, table, pageSize }) => ({ file, table, pageSize })) };
  Staging.open(root, options);
  execFileSync("mkfifo", [path.join(root, STAGING_DIR, "scopes.tsv")]);
  const code = `${INPUT}const { Staging } = await import(${built("knowledge/staging.js")});
const { staging, notice } = Staging.open(input.root, { ...input.options, resume: true });
staging.page("scopes", [["a", "b"]], { pages: 1, rows: 1, cursor: "" });
console.log(JSON.stringify({ notice, rows: [...staging.rows("scopes")] }));`;
  assert.deepEqual(inTime("the next page", code, { root, options }), {
    notice: "cannot resume: a staged file is not a regular file; starting from the first page",
    rows: [["a", "b"]],
  });
});

test("a resume starts over for a staged file that is a link to itself, and goes on beside a folder that no dataset names (FIX-318)", POSIX_ONLY, () => {
  const options = { host: "dev1.service-now.com", info: extracted.info, datasets: small(25) };
  const staged = () => {
    const root = tempDir("ai4snow-staged-");
    Staging.open(root, options).staging.page("scopes", [["a", "b"]], { pages: 1, rows: 1, cursor: "" });
    return { root, at: (name) => path.join(root, STAGING_DIR, name) };
  };
  const rowsOf = ({ staging }) => [...(staging.rows("scopes") ?? [])];
  // A dataset with rows, one not yet begun, and the file of merged rows.
  for (const name of ["scopes.tsv", "fields.tsv", "fields.merged.tsv"]) {
    const { root, at } = staged();
    rmSync(at(name), { force: true });
    symlinkSync(at(name), at(name));
    const opened = Staging.open(root, { ...options, resume: true });
    assert.equal(opened.notice, "cannot resume: a staged file is not a regular file; starting from the first page", name);
    assert.deepEqual([opened.resumed, rowsOf(opened)], [undefined, []], name);
  }
  const { root, at } = staged();
  mkdirSync(at("notes"));
  writeFileSync(path.join(at("notes"), "mine.txt"), "x");
  const opened = Staging.open(root, { ...options, resume: true });
  assert.equal(opened.notice, undefined);
  assert.deepEqual([opened.resumed, rowsOf(opened)], [{ dataset: "scopes", page: 2 }, [["a", "b"]]]);
  assert.ok(existsSync(path.join(at("notes"), "mine.txt")));
});

test("a pipe in the place of a raw file that a build is made from: the publish fails and does not wait (FIX-318)", POSIX_ONLY, () => {
  const pipe = path.join(tempDir("ai4snow-raw-"), "tables.tsv");
  execFileSync("mkfifo", [pipe]);
  const code = `${INPUT}const { writeKnowledgeFrom } = await import(${built("knowledge/store.js")});
const { datasets, ...rest } = input.extracted;
let said = "";
try { writeKnowledgeFrom("dev", "dev1.service-now.com", { ...rest, rows: (file) => datasets[file], raw: { tables: input.pipe } }, 1); } catch (error) { said = error.message; }
console.log(JSON.stringify({ said }));`;
  assert.deepEqual(inTime("the publish", code, { extracted, pipe }), { said: "tables.tsv is not a regular file" });
  assert.equal(currentBuild("dev"), undefined);
});
