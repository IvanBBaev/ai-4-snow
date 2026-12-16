// B-611 / ARCH-09: domain separation in the knowledge, on the synthetic domain-separated fixture
// test/fixtures/kb-acme-ds. A domain-separated instance's discovery reads the domain columns of the
// process datasets and the domains, in the session's domains unless `--all-domains` (B-340); kb
// table lists a record overridden in other domains once, with its overrides under it. Other
// instances read and store exactly as before.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DATASETS, datasetsFor, DOMAIN_SCOPED, DOMAINS_DATASET, extract, SESSION_ONLY } from "../build/knowledge/extract.js";
import { groupVariants } from "../build/knowledge/domains.js";
import { planIncremental, specHash } from "../build/knowledge/incremental.js";
import { MASK_VERSION } from "../build/mask/index.js";
import { currentBuild, RAW_DIR, readTsv, writeKnowledge } from "../build/knowledge/store.js";
import { loadKnowledge, tableView } from "../build/knowledge/view.js";
import { tableCard } from "../build/knowledge/pages/table.js";
import { keysetPage, knowledgeFixture, pageRequest } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";

beforeEach(() => {
  process.env.AI4SNOW_HOME = tempDir("ai4snow-ds-");
});

// B-340: the views show domain names only from a build that kept them.
const fixture = { ...knowledgeFixture("acme-ds"), domainNames: true };
const ACME = fixture.info.sessionDomain;
const withInfo = (extra) => ({ ...fixture, info: { ...fixture.info, ...extra } });

/** A fake instance over `kb` (empty tables where it has none): a page gets the columns its script asks for. */
function executorFor(kb) {
  const posted = [];
  return {
    posted,
    formFields: [],
    async exec(script) {
      posted.push(script);
      if (script.includes("glide.sys.default.tz")) return { ok: true, result: kb.info, logs: [] };
      const spec = [...DATASETS, DOMAINS_DATASET].find((d) => d.table === pageRequest(script).table);
      const rows = kb.datasets[spec.file] ?? [];
      const arity = JSON.parse(/^var F = (\[.*\]);$/m.exec(script)[1]).length;
      return {
        ok: true,
        result: keysetPage(
          rows.map((row) => row.slice(0, arity)),
          script,
        ),
        logs: [],
      };
    },
  };
}

const pagesOf = (posted, table) => posted.filter((script) => !script.includes("glide.sys.default.tz") && pageRequest(script).table === table);

// B-340 (OD-31 Q4): by default a plain query(), which sees the session's domains and global, with
// the row count; `discover --all-domains` alone reads every domain, without a count.
test("a domain-separated instance: the session's domains by default, with the domain columns, the domains and their count", async () => {
  const executor = executorFor(fixture);
  const extracted = await extract(executor, undefined, undefined, undefined, { scope: "session", names: true });
  for (const table of ["sys_script", "sys_script_client", "sys_ui_action", "sys_hub_flow", "sys_domain"]) {
    const [page] = pagesOf(executor.posted, table);
    assert.doesNotMatch(page, /queryNoDomain/, table);
    assert.match(page, /\ngr\.query\(\);\n/, table);
    assert.match(page, /isValidField/, table);
    assert.match(page, /addAggregate\('COUNT'\)/, `${table}: the count and watermark come back`);
  }
  assert.match(pagesOf(executor.posted, "sys_script")[0], /"sys_domain","sys_overrides","sys_domain_path"\]/);
  assert.doesNotMatch(pagesOf(executor.posted, "sys_dictionary")[0], /queryNoDomain|sys_domain/, "the dictionary is not domain separated");

  writeKnowledge("ds", "ds1.service-now.com", extracted, 1);
  const rules = readTsv("ds", "business_rules");
  assert.deepEqual(
    rules.map((r) => [r.sys_id, r.domain, r.overrides, r.domain_path]),
    [
      ["br_assign", "global", "", "!!!/"],
      ["br_assign_acme", ACME, "br_assign", "!!!/!!#/"],
      ["br_assign_beta", fixture.datasets.domains[2][0], "br_assign_acme", "!!!/!!#/!!$/"],
      ["br_acme_only", ACME, "", "!!!/!!#/"],
      ["br_task", "global", "", "!!!/"],
    ],
  );
  assert.equal(readTsv("ds", "flows")[0].domain, ACME);
  assert.deepEqual(readTsv("ds", "domains")[1], { sys_id: ACME, name: "ACME", parent: fixture.datasets.domains[0][0], type: "customer", active: "true" });
  const index = readFileSync(path.join(currentBuild("ds").dir, "INDEX.md"), "utf8");
  assert.match(index, /\| domains\.tsv \| 3 \|[\s\S]*end with domain, overrides, domain_path/);
  assert.match(index, /the domains the discovering session sees \(its domain, the domains above and below it, and global\), not every domain/);
});

test("discover --all-domains' reading calls queryNoDomain() on the domain-scoped datasets only, without a count", async () => {
  const executor = executorFor(fixture);
  await extract(executor, undefined, undefined, { version: "1", command: "discover", id: "d1", domains: "all" }, { scope: "all", names: true });
  for (const table of ["sys_script", "sys_script_client", "sys_ui_action", "sys_hub_flow", "sys_domain"]) {
    const [page] = pagesOf(executor.posted, table);
    assert.match(page, /gr\.queryNoDomain\(\)/, table);
    assert.doesNotMatch(page, /GlideAggregate/, `${table}: a count would see the session's domains only`);
  }
  assert.doesNotMatch(pagesOf(executor.posted, "sys_dictionary")[0], /queryNoDomain/);
});

test("off synthetic and internal no domain name is kept: domains.tsv has none and every view shows the sys_id", async () => {
  const executor = executorFor(fixture);
  const extracted = await extract(executor);
  writeKnowledge("ds", "ds1.service-now.com", extracted, 1);
  assert.deepEqual(
    readTsv("ds", "domains").map((row) => row.name),
    ["", "", ""],
  );
  assert.doesNotMatch(readFileSync(path.join(currentBuild("ds").dir, "domains.tsv"), "utf8"), /ACME/);
  const view = tableView(loadKnowledge("ds"), "incident");
  assert.match(view, new RegExp(`- override in domain ${ACME}: before 100 Assign to group`));
  assert.doesNotMatch(view, /(domain|in) ACME/, "the record names stay; the domain names are gone");
});

test("an instance that is not domain separated, or not known to be, reads and stores as before", async () => {
  for (const domainSeparated of [false, null]) {
    const executor = executorFor(withInfo({ domainSeparated }));
    const extracted = await extract(executor);
    assert.equal(executor.posted.filter((script) => /queryNoDomain|isValidField|sys_domain/.test(script)).length, 0, String(domainSeparated));
    assert.equal(extracted.datasets.domains, undefined);
    writeKnowledge(`plain${String(domainSeparated)}`, "plain1.service-now.com", extracted, 1);
    const dir = currentBuild(`plain${String(domainSeparated)}`).dir;
    assert.equal(existsSync(path.join(dir, "domains.tsv")), false);
    assert.equal(readFileSync(path.join(dir, "business_rules.tsv"), "utf8").split("\n")[0].split("\t").at(-1), "sys_updated_on");
    assert.doesNotMatch(readFileSync(path.join(dir, "INDEX.md"), "utf8"), /domains\.tsv/);
    const view = tableView(loadKnowledge(`plain${String(domainSeparated)}`), "incident");
    assert.match(view, /## Business rules \(5, incl\. parents\)\n/);
    assert.doesNotMatch(view, /domain/);
  }
});

test("kb table --all lists a record overridden in other domains once, with its overrides under it", () => {
  writeKnowledge("ds", "ds1.service-now.com", fixture, 1);
  const view = tableView(loadKnowledge("ds"), "incident");
  assert.match(
    view,
    new RegExp(
      [
        "## Business rules \\(3, incl\\. parents; 2 domain override\\(s\\), listed under the record they override\\)",
        "",
        "- before 100 Assign to group \\[insert/update\\] · global · br_assign",
        "  - override in domain ACME: before 100 Assign to group \\[insert/update\\] · global · br_assign_acme",
        "  - override in domain ACME Beta: before 100 Assign to group \\[insert/update\\] inactive · global · br_assign_beta",
        "- after 200 Notify ACME desk \\[insert\\] · global · br_acme_only · domain ACME",
        "- after 300 Task audit \\[update\\] \\(on task\\) · global · br_task",
      ].join("\n"),
    ),
  );
  assert.match(
    view,
    /## Client scripts \(1; 1 domain override\(s\), listed under the record they override\)\n\n- onLoad Caller hint · cs_load\n {2}- override in domain ACME: onLoad Caller hint · cs_load_acme\n/,
  );
  assert.match(view, /## UI actions \(1; 1 domain override\(s\), listed under the record they override\)\n\nResolve \[overridden in ACME\]\n/);
});

test("the table card lists a record overridden in other domains once, with its overrides under it; counts exclude them", () => {
  writeKnowledge("ds", "ds1.service-now.com", fixture, 1);
  const card = tableCard(loadKnowledge("ds"), "incident");
  assert.match(
    card.body,
    new RegExp(
      [
        "## Logic \\(on incident \\+ task \\+ global; 4 domain override\\(s\\), listed under the record they override\\)",
        "- BR before 100 Assign to group \\[insert/update\\] \\(incident\\) · br_assign",
        "  - override in domain ACME: BR before 100 Assign to group \\[insert/update\\] \\(incident\\) · br_assign_acme",
        "  - override in domain ACME Beta: BR before 100 Assign to group \\[insert/update\\] \\(incident\\) inactive · br_assign_beta",
        "- BR after 200 Notify ACME desk \\[insert\\] \\(incident\\) · br_acme_only · domain ACME",
      ].join("\n"),
    ),
  );
  assert.match(card.body, /- UI action Resolve \(incident\) · ua_resolve\n {2}- override in domain ACME: UI action Resolve \(incident\) · ua_resolve_acme\n/);

  // Past the inline limit: the card counts records only, the logic part lists the overrides under their record.
  const many = Array.from({ length: 30 }, (_, i) => [
    `br_more_${i}`,
    "incident",
    `More ${i}`,
    "after",
    String(500 + i),
    "true",
    "true",
    "false",
    "false",
    "false",
    "global",
    "false",
    "",
    "",
    "global",
    "",
    "!!!/",
  ]);
  writeKnowledge(
    "big",
    "big1.service-now.com",
    { ...fixture, datasets: { ...fixture.datasets, business_rules: [...fixture.datasets.business_rules, ...many] } },
    1,
  );
  const split = tableCard(loadKnowledge("big"), "incident");
  assert.match(split.body, /business rules 33 \(active 33\):/);
  assert.match(split.body, /domain overrides 4 \(not counted; listed under the record they override\)/);
  const logic = split.parts
    .filter((p) => p.part === "logic")
    .map((p) => p.body)
    .join("\n");
  assert.match(
    logic,
    /before {4}100 {2}Assign to group \(incident\) · br_assign\n {2}- override in domain ACME: before {4}100 {2}Assign to group \(incident\) · br_assign_acme\n {2}- override in domain ACME Beta: /,
  );
});

test("an override whose base is not listed stays on its own; a cycle groups nothing", () => {
  const rows = [
    { sys_id: "a", overrides: "gone" },
    { sys_id: "b", overrides: "c" },
    { sys_id: "c", overrides: "b" },
  ];
  const { variants, overrides } = groupVariants(rows);
  assert.deepEqual(
    variants.map((v) => [v.row.sys_id, v.overrides.length]),
    [
      ["a", 0],
      ["b", 0],
      ["c", 0],
    ],
  );
  assert.equal(overrides, 0);
});

test("an incremental refresh reads every domain-dependent dataset in full when the session's domain is unknown (B-636)", () => {
  const dir = tempDir("ai4snow-unknown-domain-");
  mkdirSync(path.join(dir, RAW_DIR));
  const planned = (sessionDomain) => {
    const info = { ...fixture.info, domainSeparated: true, sessionDomain };
    const specs = datasetsFor(info);
    const datasets = {};
    for (const spec of specs) {
      writeFileSync(path.join(dir, RAW_DIR, `${spec.file}.tsv`), "");
      datasets[spec.file] = { count: 0, updated: "2026-12-01 10:00:00", spec: specHash(spec) };
    }
    const meta = {
      host: "dev1.service-now.com",
      platformBuild: info.build,
      masking: MASK_VERSION,
      identity: { instanceName: info.instanceName, instanceId: info.instanceId },
      domainSeparated: true,
      discoveredAt: "2026-12-01T10:00:00Z",
      refresh: { mode: "full", datasets },
    };
    const plan = planIncremental({ base: { id: "b1", dir }, meta, host: meta.host, info, specs, now: Date.parse("2026-12-02T10:00:00Z"), fullEveryDays: 30 });
    assert.ok(plan.since, JSON.stringify(plan));
    return plan.since;
  };
  const known = planned(ACME);
  const unknown = planned("");
  assert.ok(unknown.fields, "the dictionary does not depend on the domain");
  for (const file of [...SESSION_ONLY, DOMAINS_DATASET.file]) {
    assert.ok(known[file], file);
    assert.equal(unknown[file], undefined, file);
  }
  // Code metadata is read in full by every session (B-328).
  for (const file of DOMAIN_SCOPED) assert.deepEqual([known[file], unknown[file]], [undefined, undefined], file);
});
