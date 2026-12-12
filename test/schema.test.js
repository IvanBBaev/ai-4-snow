import { test, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { plausible } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";
import { currentBuild, readTsv, writeKnowledge } from "../build/knowledge/store.js";
import { openSchema as open } from "../build/knowledge/schema.js";
import { setSqliteStatus, sqliteStatus } from "../build/knowledge/index-db.js";

beforeEach(() => {
  process.env.AI4SNOW_HOME = tempDir("ai4snow-schema-");
});

// A schema on index.db holds the file open; closed before the temp folders go (Windows).
const opened = [];
const openSchema = (...args) => {
  const schema = open(...args);
  if (schema) opened.push(schema);
  return schema;
};
afterEach(() => {
  for (const schema of opened.splice(0)) schema.close();
  setSqliteStatus(undefined);
});
const TSV_ONLY = { reason: "forced by the test" };

const TAKEN = Date.parse("2026-11-01T00:00:00.000Z");
const DAY = 86_400_000;
const f = (table, field, label, type = "string", reference = "") => [table, field, label, type, reference, "40", "0", "0", "1", "0", "global"];

// Rows interleaved across tables, as discover stores them (sys_id order), with multi-byte and escaped labels.
const extracted = plausible({
  info: { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" },
  warnings: [],
  datasets: {
    scopes: [
      ["global", "global", "Global", "", "", "sys_scope", "", "1"],
      ["s1", "x_app", "App", "1.0", "Acme", "sys_app", "es_latest", "1"],
    ],
    tables: [
      ["t0", "sys_user", "User", "", "global", "0"],
      ["t1", "task", "Task", "", "global", "1"],
      ["t2", "incident", "Incident", "t1", "global", "0"],
      ["t3", "x_app_ticket", "Ticket", "t1", "s1", "0"],
    ],
    fields: [
      f("task", "number", "Größe ✓ number"),
      f("incident", "caller_id", "Caller", "reference", "sys_user"),
      f("sys_user", "name", "Name"),
      f("task", "state", "State", "integer"),
      f("x_app_ticket", "notes", "Notes\twith tab"),
      f("incident", "state", "Incident State", "integer"),
      f("sys_user", "manager", "Manager", "reference", "sys_user"),
      f("task", "assigned_to", "Assigned to", "reference", "sys_user"),
      [...f("task", "assignment_group", "Group", "reference", "sys_user_group"), "", "simple", "", "active=true", ""],
      f("x_app_inc_view", "inc_number", "Number"),
    ],
    db_views: [["v1", "x_app_inc_view", "Incident view", "s1"]],
    remote_tables: [["r1", "t3", "1", "s1"]],
    choices: [
      ["incident", "state", "7", "Closed", "7"],
      ["task", "state", "1", "Open", "1"],
      ["incident", "state", "1", "New", "1"],
    ],
  },
});

const write = () => writeKnowledge("dev", "dev1.service-now.com", extracted, 1, undefined, { now: () => new Date(TAKEN) });

for (const backend of ["sqlite", "tsv"])
  test(`the access layer answers hierarchy, field, dot-walk, choice and scope lookups (${backend})`, (t) => {
    if (backend === "sqlite" && !sqliteStatus().sqlite) return t.skip(`no index.db: ${sqliteStatus().reason}`);
    write();
    if (backend === "tsv") setSqliteStatus(TSV_ONLY);
    const schema = openSchema("dev");
    assert.equal(schema.backend, backend);
    assert.deepEqual(schema.ancestors("x_app_ticket"), ["x_app_ticket", "task"]);
    assert.deepEqual(schema.ancestors("nope"), []);
    assert.deepEqual(schema.descendants("task").sort(), ["incident", "x_app_ticket"]);
    assert.equal(schema.table("x_app_ticket").scope, "x_app");
    assert.equal(schema.table("x_app_ticket").kind, "remote");
    assert.equal(schema.table("x_app_inc_view").kind, "view", "a view outside sys_db_object is a table to the access layer");
    assert.equal(schema.field("x_app_inc_view", "inc_number").label, "Number");
    assert.equal(schema.table("incident").kind, "table");
    const group = schema.field("incident", "assignment_group");
    assert.deepEqual([group.qualifierKind, group.referenceQual], ["simple", "active=true"]);

    assert.equal(schema.field("incident", "number").table, "task", "inherited");
    assert.equal(schema.field("incident", "number").label, "Größe ✓ number");
    assert.equal(schema.field("incident", "state").label, "Incident State", "the closest definition wins");
    assert.equal(schema.field("x_app_ticket", "notes").label, "Notes\twith tab");
    assert.deepEqual(
      schema
        .fields("incident")
        .map((x) => x.field)
        .sort(),
      ["assigned_to", "assignment_group", "caller_id", "number", "state"],
    );
    assert.equal(schema.field("task", "caller_id"), undefined);
    assert.deepEqual(schema.definedBelow("task", "caller_id"), ["incident"]);
    assert.deepEqual(schema.definedBelow("incident", "number"), []);

    const walk = schema.walk("incident", "caller_id.manager.name");
    assert.equal(walk.ok, true);
    assert.deepEqual(
      walk.fields.map((x) => `${x.table}.${x.field}`),
      ["incident.caller_id", "sys_user.manager", "sys_user.name"],
    );
    assert.deepEqual(schema.walk("incident", "caller_id.nope"), {
      ok: false,
      fields: [schema.field("incident", "caller_id")],
      at: 1,
      segment: "nope",
      table: "sys_user",
      reason: "unknown-field",
    });
    assert.equal(schema.walk("incident", "number.x").reason, "not-reference");

    assert.deepEqual(
      schema.choices("incident", "state").map((c) => `${c.value}=${c.label}`),
      ["1=New", "7=Closed"],
      "the child's list, by sequence",
    );
    assert.deepEqual(
      schema.choices("x_app_ticket", "state").map((c) => `${c.table}:${c.value}`),
      ["task:1"],
      "inherited list",
    );
    assert.equal(schema.scope("s1").scope, "x_app");
    assert.equal(schema.scope("x_app").jsLevel, "es_latest");
    assert.equal(schema.describe(), "knowledge built 2026-11-01, build glide-test");

    // Parity with a full read of fields.tsv, for every table.
    const byTable = new Map();
    for (const row of readTsv("dev", "fields")) byTable.set(row.table, [...(byTable.get(row.table) ?? []), row.field]);
    for (const name of schema.tableNames())
      assert.deepEqual(
        schema.ownFields(name).map((x) => x.field),
        byTable.get(name) ?? [],
        name,
      );
  });

test("the fields index is written with the build and rebuilt when missing, unreadable or older than fields.tsv", () => {
  write();
  setSqliteStatus(TSV_ONLY);
  const { dir } = currentBuild("dev");
  const idx = path.join(dir, "fields.idx.json");
  assert.ok(existsSync(idx) && existsSync(path.join(dir, "choices.idx.json")), "written at discover");
  const written = readFileSync(idx, "utf8");

  rmSync(idx);
  assert.equal(openSchema("dev").field("incident", "caller_id").reference, "sys_user");
  assert.equal(readFileSync(idx, "utf8"), written, "rebuilt on first use, same bytes");

  writeFileSync(idx, "{bad");
  assert.equal(openSchema("dev").ownFields("task").length, 4);
  assert.equal(readFileSync(idx, "utf8"), written);

  // Same size, other order, newer than the index: the stale offsets must not be used.
  const tsv = path.join(dir, "fields.tsv");
  const [header, ...rows] = readFileSync(tsv, "utf8").split("\n").filter(Boolean);
  writeFileSync(tsv, `${[header, ...rows.reverse()].join("\n")}\n`);
  const past = new Date(Date.now() - 60_000);
  utimesSync(idx, past, past);
  assert.deepEqual(
    openSchema("dev")
      .ownFields("task")
      .map((x) => x.field),
    ["assignment_group", "assigned_to", "state", "number"],
  );
  assert.ok(statSync(idx).mtimeMs >= statSync(tsv).mtimeMs, "the rebuilt index was stored");
});

test("the access layer reports staleness from the last live marker, never from age alone", () => {
  write();
  const schema = openSchema("dev");
  assert.equal(schema.staleness({ now: TAKEN + DAY }), false);
  assert.equal(schema.staleness({ now: TAKEN + 365 * DAY }), false);
  const root = path.dirname(path.dirname(schema.build.dir));
  writeFileSync(
    path.join(root, "live.json"),
    JSON.stringify({ format: 1, at: new Date(TAKEN + DAY).toISOString(), host: "dev1.service-now.com", build: "glide-other" }),
  );
  assert.equal(schema.staleness({ now: TAKEN + 2 * DAY }).reason, "build");
  assert.equal(openSchema("missing"), undefined);
});
