import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HOST, writeSnapshot } from "../scripts/gen-snapshot.mjs";
import { currentBuild, writeKnowledge } from "../build/knowledge/store.js";
import { closeKnowledge, INDEX_DB_FILE, IndexDb, openKnowledge, setSqliteStatus, sqliteStatus } from "../build/knowledge/index-db.js";
import { fieldView, loadKnowledge, tableView } from "../build/knowledge/view.js";
import { find } from "../build/knowledge/find.js";
import { tableCard } from "../build/knowledge/pages/table.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { plausible } from "./support/knowledge.mjs";

const { sqlite, reason } = sqliteStatus();
const needsSqlite = sqlite ? {} : { skip: `node:sqlite is not usable here: ${reason}` };
const opened = [];
const open = (...args) => {
  const kb = openKnowledge(...args);
  opened.push(kb);
  return kb;
};
afterEach(() => {
  for (const kb of opened.splice(0)) closeKnowledge(kb);
  setSqliteStatus(undefined);
});

/** A synthetic snapshot (hostile labels, Unicode, deep hierarchies) with a profile for its host. */
function snapshot(scale = 0.03) {
  const env = testEnv();
  writeInstance(env, "synthetic", { host: HOST, customDomain: true });
  writeSnapshot({ seed: 3, scale, home: dataDir(env) });
  return { env, home: dataDir(env), build: currentBuild("synthetic", dataDir(env)) };
}

test("kb find, table and field render the same bytes from index.db as from the TSV files", needsSqlite, () => {
  const { home, build } = snapshot();
  const file = path.join(build.dir, INDEX_DB_FILE);
  assert.ok(existsSync(file), "built with the knowledge");
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  const db = open("synthetic", home, build);
  const tsv = loadKnowledge("synthetic", home, build);
  assert.ok(db.index, "read through index.db");

  const names = [...tsv.tables.keys()];
  for (const name of names) {
    assert.equal(JSON.stringify(tableCard(db, name)), JSON.stringify(tableCard(tsv, name)), `card ${name}`);
    assert.equal(tableView(db, name, { all: true }), tableView(tsv, name, { all: true }), `view ${name}`);
    for (const row of tsv.fieldsByTable.get(name)?.slice(0, 3) ?? [])
      assert.equal(fieldView(db, name, row.field), fieldView(tsv, name, row.field), `field ${name}.${row.field}`);
  }
  assert.equal(tableCard(db, "no_such_table"), tableCard(tsv, "no_such_table"));

  // Queries from labels and names (Unicode, tabs, plurals, word order), and the kinds and limits.
  const queries = ["status", "acme", "orders", "task incident", "x_acme_payroll", "ü", "größe", "a", "nothing like this"];
  for (const name of names.filter((_, i) => i % 7 === 0)) queries.push(name, tsv.tables.get(name).label);
  for (const rows of [...tsv.fieldsByTable.values()].filter((_, i) => i % 11 === 0)) queries.push(rows[0].label, rows[0].field);
  for (const query of queries) {
    for (const options of [{}, { kind: "table" }, { kind: "field", limit: 100 }]) {
      assert.equal(find(db, query, options, "synthetic"), find(tsv, query, options, "synthetic"), `find ${JSON.stringify(query)} ${JSON.stringify(options)}`);
    }
  }
});

test("the CLI answers kb find and kb table from index.db, the same as without it, and releases the file", needsSqlite, async () => {
  const { env, build } = snapshot(0.01);
  const commands = [
    ["kb", "find", "work orders"],
    ["kb", "find", "status", "--kind", "field"],
    ["kb", "table", "incident"],
    ["kb", "table", "task", "--part", "refs-in"],
    ["kb", "field", "incident.state"],
  ];
  const answers = [];
  for (const argv of commands) {
    const { exit, stdout } = await runCli([...argv, "-i", "synthetic"], { env });
    assert.equal(exit, 0, `${argv.join(" ")}: ${stdout}`);
    answers.push(stdout);
  }
  // Removable now: every command closed the file (Windows refuses to delete an open one).
  rmSync(path.join(build.dir, INDEX_DB_FILE));
  for (const [i, argv] of commands.entries()) {
    const { exit, stdout } = await runCli([...argv, "-i", "synthetic"], { env });
    assert.equal(exit, 0, argv.join(" "));
    assert.equal(stdout, answers[i], argv.join(" "));
  }
});

test("without node:sqlite the build has no index.db, says why, and kb reads the TSV files", async () => {
  setSqliteStatus({ reason: "not in this Node" });
  const env = testEnv();
  writeInstance(env, "dev", { host: "dev1.service-now.com" });
  const notices = [];
  const extracted = plausible({
    info: { instanceName: "dev1", build: "glide-x", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" },
    warnings: [],
    datasets: {},
  });
  writeKnowledge("dev", "dev1.service-now.com", extracted, 1, dataDir(env), { notice: (message) => notices.push(message) });
  const build = currentBuild("dev", dataDir(env));
  assert.equal(existsSync(path.join(build.dir, INDEX_DB_FILE)), false);
  assert.deepEqual(notices, ["index.db was not built: not in this Node. kb reads the TSV files instead, which is slower"]);
  assert.equal(open("dev", dataDir(env), build).index, undefined);
  const { exit, stdout } = await runCli(["kb", "find", "task", "-i", "dev"], { env });
  assert.equal(exit, 0);
  assert.match(stdout, /^1\. task — task/m);
});

test("an index.db that no longer matches its TSV files is not used", needsSqlite, () => {
  const { home, build } = snapshot(0.01);
  assert.ok(open("synthetic", home, build).index);
  appendFileSync(path.join(build.dir, "relations.tsv"), "x\tx\treference\tsys_user\t\t\n");
  assert.equal(IndexDb.open(build.dir), undefined);
  const kb = open("synthetic", home, build);
  assert.equal(kb.index, undefined, "the TSV path");
  assert.ok(kb.relations.some((row) => row.table === "x"));
});

test("an index.db from before a dataset joined serves a build without that TSV, and not one that has it", needsSqlite, () => {
  const { home, build } = snapshot(0.01);
  const before = JSON.stringify(tableCard(open("synthetic", home, build), "incident"));
  closeKnowledge(opened.pop());
  const file = path.join(build.dir, INDEX_DB_FILE);
  const db = new sqlite.DatabaseSync(file);
  db.exec("DELETE FROM info WHERE dataset IN ('ui_policies', 'ui_policy_actions', 'data_policies', 'data_policy_rules', 'acls')");
  db.close();
  const old = open("synthetic", home, build);
  assert.ok(old.index, "still read through index.db");
  assert.equal(JSON.stringify(tableCard(old, "incident")), before);
  closeKnowledge(opened.pop());
  writeFileSync(path.join(build.dir, "acls.tsv"), "sys_id\tname\ttable\n");
  assert.equal(IndexDb.open(build.dir), undefined, "a TSV the index does not know");
});
