// B-340 (OD-31 Q4, OD-28): `discover` reads the session's domains by default, and
// `--all-domains --reason` is a recorded opt-in. A fake domain-separated instance with two tenants
// under one top domain: the session is in ACME, so a plain query sees ACME, the top domain and
// global, never BETA; queryNoDomain() sees both tenants (eval/fake-glide, seed option
// `sessionDomain`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRuntime, loadSeed, scriptsPageAnswer } from "../../eval/fake-glide/index.mjs";
import { historyFile } from "../../build/history.js";
import { currentBuild, readTsv } from "../../build/knowledge/store.js";
import { dataDir, FIXED_NOW, runCli, testEnv, writeInstance } from "../support/cli.mjs";
import { fakeFetch, scriptsBackground } from "../support/fake-fetch.mjs";
import { bodyOfPage } from "../support/server-scripts.mjs";

const TOP = "d0000000000000000000000000000001";
const ACME = "d0000000000000000000000000000002";
const BETA = "d0000000000000000000000000000003";
const REASON = "map the rules of every tenant";

/** The default seed plus three domains (TOP above the tenants ACME and BETA) and a rule in each. */
function twoTenants(session = ACME) {
  const seed = loadSeed();
  seed.sessionDomain = session;
  seed.tables.sys_domain = {
    label: "Domain",
    display: "name",
    fields: { name: {}, parent: {}, type: {}, active: { type: "boolean" } },
    rows: [
      { sys_id: TOP, name: "TOP", parent: "", type: "", active: true },
      { sys_id: ACME, name: "ACME Tenant", parent: TOP, type: "customer", active: true },
      { sys_id: BETA, name: "BETA Tenant", parent: TOP, type: "customer", active: true },
    ],
  };
  const rule = (sysId, name, domain) => ({
    sys_id: sysId,
    collection: "incident",
    name,
    when: "before",
    order: 100,
    active: true,
    action_insert: true,
    sys_scope: "global",
    sys_domain: domain,
  });
  const rules = seed.tables.sys_script;
  seed.tables.sys_script = {
    ...rules,
    fields: { ...rules.fields, sys_domain: {}, sys_overrides: {}, sys_domain_path: {} },
    rows: [
      ...rules.rows.map((row) => ({ ...row, sys_domain: "global" })),
      rule("b0000000000000000000000000000001", "Top rule", TOP),
      rule("b0000000000000000000000000000002", "Acme rule", ACME),
      rule("b0000000000000000000000000000003", "Beta rule", BETA),
    ],
  };
  // One UI policy and one data policy per tenant: as many in ACME as in BETA (B-636).
  for (const [table, column] of [
    ["sys_ui_policy", "table"],
    ["sys_data_policy2", "model_table"],
  ]) {
    const policies = seed.tables[table];
    const of = (n, name, domain) => ({ sys_id: `e${n}${"0".repeat(30)}`, [column]: "incident", short_description: name, sys_domain: domain });
    policies.fields = { ...policies.fields, sys_domain: {}, sys_overrides: {} };
    policies.rows = [
      ...policies.rows.map((row) => ({ ...row, sys_domain: "global" })),
      of(1, "Acme policy", ACME),
      of(2, "Beta policy", BETA),
      // FIX-259: a check of TOP, and ACME's override of it.
      of(3, "Shared form check", TOP),
      { ...of(4, "Shared form check for Acme", ACME), sys_overrides: `e3${"0".repeat(30)}` },
    ];
  }
  return createRuntime({ seed });
}

/** A profile `dev` of class `dataClass` (`none`: the profile has no SN_DATA_CLASS) on a fake two-tenant instance; `auth`: its record. */
function tenants({ dataClass = "synthetic", protected: isProtected = false, auth } = {}) {
  const env = testEnv();
  writeInstance(env, "dev", { protected: isProtected, dataClass, auth });
  let fake = fakeFetch(scriptsBackground(scriptsPageAnswer(twoTenants())));
  const posted = () => fake.calls.filter((call) => call.key === "POST sys.scripts.do").map((call) => call.body.get("script"));
  // The page scripts' own text: a page travels as a string of the wrapper's literal (B-279).
  const bodies = () => posted().map((script) => bodyOfPage(script) ?? script);
  return {
    env,
    get fake() {
      return fake;
    },
    posted,
    bodies,
    cli: (argv) => runCli(argv, { env, fetchImpl: fake.fetchImpl }),
    /** The same instance with the account's session in another domain (a fresh fake, so posted() restarts). */
    session: (domain) => {
      fake = fakeFetch(scriptsBackground(scriptsPageAnswer(twoTenants(domain))));
    },
  };
}

const ruleNames = (env) => readTsv("dev", "business_rules", dataDir(env)).map((row) => row.name);
const domainIds = (env) => readTsv("dev", "domains", dataDir(env)).map((row) => row.sys_id);
const meta = (env) => JSON.parse(readFileSync(path.join(currentBuild("dev", dataDir(env)).dir, "meta.json"), "utf8"));
const trailers = (scripts) => scripts.map((script) => /^\/\/ ai-4-snow .*$/m.exec(script)?.[0] ?? "");
const history = (env) =>
  readFileSync(historyFile("dev", dataDir(env)), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((line) => line.kind !== "scrubbed");

test("a default discover stores the session's tenant, the domains above it and global only, and posts no queryNoDomain()", async () => {
  const { env, cli, posted } = tenants();
  const { exit, json } = await cli(["discover", "-i", "dev"]);
  assert.equal(exit, 0, JSON.stringify(json));
  assert.deepEqual(ruleNames(env).sort(), ["Acme rule", "Set opened_at", "Top rule"]);
  assert.deepEqual(domainIds(env).sort(), [ACME, TOP].sort(), "domains.tsv lists only the domains the session sees");
  assert.equal(json.domainSeparated, true);
  assert.equal(json.domainScope, "session");
  assert.deepEqual(json.sessionDomain, { sysId: ACME, name: "ACME Tenant" }, "synthetic: the domain's name is kept");
  assert.equal(meta(env).domainScope, "session");
  assert.equal(meta(env).domainScopeReason, undefined);
  assert.ok(posted().length > 5);
  for (const script of posted()) assert.doesNotMatch(script, /queryNoDomain/);
  for (const line of trailers(posted())) assert.doesNotMatch(line, /domains=/);
  // The domain datasets get their count and watermark back: an incremental refresh can build on them.
  assert.ok(meta(env).refresh.datasets.business_rules.count >= 3, JSON.stringify(meta(env).refresh.datasets.business_rules));
  const status = await cli(["kb", "status", "-i", "dev"]);
  assert.equal(status.json.domainScope, "session");
  const table = await cli(["kb", "table", "incident", "-i", "dev"]);
  assert.match(table.stdout.split("\n")[0], / domains=session class=synthetic role=undeclared$/);
});

test(
  "B-959: a published discover stays one when its domains no longer read: a warning, and no session domain",
  {
    skip: process.platform === "win32" || process.getuid?.() === 0,
  },
  async () => {
    const { env, fake } = tenants();
    // The clock is asked once more after the publish, before the session's domain is named.
    const now = () => {
      const build = currentBuild("dev", dataDir(env));
      const domains = build && path.join(build.dir, "domains.tsv");
      if (domains && existsSync(domains)) chmodSync(domains, 0o000);
      return FIXED_NOW;
    };
    const { exit, json } = await runCli(["discover", "-i", "dev"], { env, fetchImpl: fake.fetchImpl, now });
    assert.deepEqual([exit, json.ok, json.domainSeparated, json.sessionDomain], [0, true, true, undefined], JSON.stringify(json));
    assert.ok(json.warnings.includes("session domain not named: EACCES"), JSON.stringify(json.warnings));
  },
);

test("discover --all-domains --reason stores both tenants and records the opt-in: meta.json, the journal, every trailer, kb", async () => {
  const { env, cli, posted, bodies } = tenants({ dataClass: "internal" });
  const { exit, json } = await cli(["discover", "-i", "dev", "--all-domains", "--reason", REASON]);
  assert.equal(exit, 0, JSON.stringify(json));
  assert.deepEqual(ruleNames(env).sort(), ["Acme rule", "Beta rule", "Set opened_at", "Top rule"]);
  assert.deepEqual(domainIds(env).sort(), [ACME, BETA, TOP].sort());
  assert.equal(json.domainScope, "all");
  assert.deepEqual([meta(env).domainScope, meta(env).domainScopeReason], ["all", REASON]);
  const [started] = history(env);
  assert.deepEqual([started.kind, started.flags, started.reason], ["started", { allowProtected: false, allDomains: true }, REASON]);
  const lines = trailers(posted());
  assert.ok(lines.length > 5);
  for (const line of lines) assert.match(line, /^\/\/ ai-4-snow \S+ discover \S+ .* domains=all$/, line);
  assert.equal(lines.filter((line) => line.includes(`reason: ${REASON}`)).length, 1, "the reason is posted once, on the info script");
  const domainPages = bodies().filter((script) => /^var T = "(sys_script|sys_domain)"/.test(script));
  assert.ok(domainPages.length >= 2);
  for (const script of domainPages) assert.match(script, /queryNoDomain\(\)/);
  const dictionary = bodies().filter((text) => /^var T = "sys_dictionary"/.test(text));
  assert.ok(dictionary.length > 0);
  for (const script of dictionary) assert.doesNotMatch(script, /queryNoDomain/);
  assert.equal((await cli(["kb", "status", "-i", "dev"])).json.domainScope, "all");
  const table = await cli(["kb", "table", "incident", "-i", "dev"]);
  assert.match(table.stdout.split("\n")[0], / domains=all class=internal role=undeclared$/);
});

test("off synthetic and internal the knowledge keeps no domain name: domains.tsv, discover and kb show the sys_id", async () => {
  for (const dataClass of ["confidential", "none"]) {
    const { env, cli, posted } = tenants({ dataClass, auth: {} });
    const { exit, json } = await cli(["discover", "-i", "dev"]);
    assert.equal(exit, 0, JSON.stringify(json));
    assert.deepEqual(json.sessionDomain, { sysId: ACME }, String(dataClass));
    assert.deepEqual(
      readTsv("dev", "domains", dataDir(env)).map((row) => row.name),
      ["", ""],
    );
    assert.doesNotMatch(readFileSync(path.join(currentBuild("dev", dataDir(env)).dir, "domains.tsv"), "utf8"), /Tenant|TOP/);
    assert.deepEqual((await cli(["kb", "status", "-i", "dev"])).json.sessionDomain, { sysId: ACME });
    for (const script of posted()) assert.doesNotMatch(script, /queryNoDomain/);
  }
});

test("--all-domains on protected, and on confidential without a record that names domains, exits 3 with zero requests, on every path", async () => {
  const cases = [
    {
      profile: { protected: true, dataClass: "synthetic" },
      failure: "protected",
      message: /^discover --all-domains is off because the instance is protected; no flag unlocks it$/,
    },
    { profile: { protected: true, dataClass: "confidential" }, failure: "protected", message: /instance is protected/ },
    {
      profile: { dataClass: "confidential" },
      failure: "mandate",
      message: /^discover --all-domains is off because the class is confidential and the profile has no authorisation record; /,
    },
    { profile: { dataClass: "none" }, failure: "mandate", message: /class is confidential/ },
  ];
  const paths = [[], ["--resume"], ["--incremental"], ["--allow-protected", "--ticket", "CHG0001"], ["--resume", "--incremental"]];
  for (const { profile, failure, message } of cases) {
    for (const extra of paths) {
      const { env, cli, fake } = tenants(profile);
      const label = `${JSON.stringify(profile)} ${extra.join(" ")}`;
      const { exit, json } = await cli(["discover", "-i", "dev", "--all-domains", "--reason", REASON, ...extra]);
      assert.equal(exit, 3, label);
      assert.deepEqual([json.failure, json.needsUserConfirmation, json.ran], [failure, false, "no"], label);
      assert.match(json.next, /^drop --all-domains/, label);
      assert.match(json.message, message, label);
      assert.doesNotMatch(json.message, /allow-protected/, label);
      assert.deepEqual(fake.calls, [], `${label}: nothing was sent`);
      assert.equal(currentBuild("dev", dataDir(env)), undefined, label);
      const [blocked, ...rest] = history(env);
      assert.deepEqual(
        [blocked.kind, blocked.command, blocked.failure, blocked.flags, rest.length],
        ["blocked", "discover", failure, { allowProtected: extra.includes("--allow-protected"), allDomains: true }, 0],
        `${label}: the refusal is journaled`,
      );
    }
  }
});

test("--all-domains without a reason is a usage error before anything is sent", async () => {
  for (const reason of [[], ["--reason", ""], ["--reason", "   "]]) {
    const { cli, fake } = tenants();
    const { exit, json } = await cli(["discover", "-i", "dev", "--all-domains", ...reason]);
    assert.equal(exit, 64, JSON.stringify(json));
    assert.equal(json.failure, "usage");
    assert.match(json.message, /--all-domains reads every domain and needs --reason/);
    assert.deepEqual(fake.calls, []);
  }
});

// FIX-193: the reason of `--all-domains` takes FIX-104's rule: once cleaned, it holds a letter or a digit.
test("FIX-193: --all-domains with a --reason of blank glyphs, marks, punctuation or symbols only exits 64 with zero requests", async () => {
  for (const reason of ["\u2800", "\u2800\u2800", "\u2800.", "!!! ---", "\u0301", "$%&", "\u2800 \u2800", "\u2192\u2605", "\u2026", "\u200b\u2800"]) {
    const { env, cli, fake } = tenants();
    const { exit, json } = await cli(["discover", "-i", "dev", "--all-domains", "--reason", reason]);
    assert.deepEqual([exit, json.failure], [64, "usage"], JSON.stringify(reason));
    assert.match(json.message, /--all-domains reads every domain and needs --reason/, JSON.stringify(reason));
    assert.deepEqual(fake.calls, [], JSON.stringify(reason));
    assert.equal(existsSync(historyFile("dev", dataDir(env))), false, `${JSON.stringify(reason)}: nothing is journaled`);
  }
});

test("FIX-193: --all-domains takes a one-letter reason, and a reason that is only a secret is masked to a marker with letters and taken", async () => {
  const secret = `ghp_${"a1B2".repeat(9)}`;
  for (const [given, kept] of [
    ["x", "x"],
    ["7", "7"],
    [secret, "[REDACTED:secret]"],
  ]) {
    const { env, cli, posted } = tenants({ dataClass: "internal" });
    const { exit, json } = await cli(["discover", "-i", "dev", "--all-domains", "--reason", given]);
    assert.equal(exit, 0, `${given}: ${JSON.stringify(json)}`);
    assert.deepEqual([json.domainScope, meta(env).domainScope, meta(env).domainScopeReason], ["all", "all", kept], given);
    const [started] = history(env);
    assert.equal(started.reason, kept, given);
    assert.equal(trailers(posted()).filter((line) => line.includes(`reason: ${kept} `) || line.endsWith(`reason: ${kept}`)).length, 1, given);
    assert.ok(!JSON.stringify([json, meta(env), history(env), posted()]).includes(secret), `${given}: the secret is stored and sent nowhere`);
  }
});

test("FIX-193: the rule judges the reason once cleaned: a letter that cleaning drops (a Hangul filler, one past the 120-character cut) is none", async () => {
  for (const reason of ["\u3164", "\u3164\u3164", `${"!".repeat(120)}a`]) {
    const { env, cli, fake } = tenants();
    const { exit, json } = await cli(["discover", "-i", "dev", "--all-domains", "--reason", reason]);
    assert.deepEqual([exit, json.failure], [64, "usage"], JSON.stringify(reason));
    assert.match(json.message, /--all-domains reads every domain and needs --reason/, JSON.stringify(reason));
    assert.deepEqual(fake.calls, [], JSON.stringify(reason));
    assert.equal(existsSync(historyFile("dev", dataDir(env))), false, `${JSON.stringify(reason)}: nothing is journaled`);
  }
});

test("FIX-193: on a protected or confidential profile a missing or blank --all-domains reason exits 64 before the policy's refusal, with zero requests and nothing journaled", async () => {
  const profiles = [
    { protected: true, dataClass: "synthetic" },
    { protected: true, dataClass: "confidential" },
    { dataClass: "confidential" },
    { dataClass: "none" },
  ];
  for (const profile of profiles) {
    for (const reason of [[], ["--reason", "\u2800"]]) {
      for (const extra of [[], ["--resume"], ["--incremental"]]) {
        const { env, cli, fake } = tenants(profile);
        const label = `${JSON.stringify(profile)} ${JSON.stringify(reason)} ${extra.join(" ")}`;
        const { exit, json } = await cli(["discover", "-i", "dev", "--all-domains", ...reason, ...extra]);
        assert.deepEqual([exit, json.failure], [64, "usage"], label);
        assert.match(json.message, /--all-domains reads every domain and needs --reason/, label);
        assert.deepEqual(fake.calls, [], label);
        assert.equal(existsSync(historyFile("dev", dataDir(env))), false, `${label}: nothing is journaled`);
      }
    }
  }
});

test("a scope switch re-reads the domain datasets in full; the others stay incremental", async () => {
  const { env, cli, bodies } = tenants();
  assert.equal((await cli(["discover", "-i", "dev"])).exit, 0);
  const pagesOf = (from, table) =>
    bodies()
      .slice(from)
      .filter((script) => script.startsWith(`var T = "${table}"`));
  for (const [argv, scope, rules] of [
    [["--all-domains", "--reason", REASON], "all", ["Acme rule", "Beta rule", "Set opened_at", "Top rule"]],
    [[], "session", ["Acme rule", "Set opened_at", "Top rule"]],
  ]) {
    const from = bodies().length;
    const { exit, json } = await cli(["discover", "-i", "dev", "--incremental", ...argv]);
    assert.equal(exit, 0, JSON.stringify(json));
    assert.equal(json.refresh.mode, "incremental", JSON.stringify(json.refresh));
    assert.equal(json.domainScope, scope);
    for (const table of ["sys_script", "sys_domain"]) {
      const pages = pagesOf(from, table);
      assert.ok(pages.length > 0, table);
      for (const page of pages) assert.doesNotMatch(page, /var S = /, `${table} is read in full after the switch`);
    }
    assert.ok(
      pagesOf(from, "sys_dictionary").some((page) => /var S = /.test(page)),
      "the dictionary is read from its watermark",
    );
    assert.deepEqual(ruleNames(env).sort(), rules);
  }
});

test("an account whose session moved to another tenant re-reads the domain datasets; no row of the old tenant stays", async () => {
  const t = tenants();
  assert.equal((await t.cli(["discover", "-i", "dev"])).exit, 0);
  assert.ok(ruleNames(t.env).includes("Acme rule"));
  t.session(BETA);
  const { exit, json } = await t.cli(["discover", "-i", "dev", "--incremental"]);
  assert.equal(exit, 0, JSON.stringify(json));
  assert.equal(json.refresh.mode, "incremental", JSON.stringify(json.refresh));
  assert.deepEqual(json.sessionDomain, { sysId: BETA, name: "BETA Tenant" });
  assert.deepEqual(ruleNames(t.env).sort(), ["Beta rule", "Set opened_at", "Top rule"]);
  assert.deepEqual(domainIds(t.env).sort(), [BETA, TOP].sort());
  for (const page of t.bodies().filter((text) => /^var T = "(sys_script|sys_domain)"/.test(text))) assert.doesNotMatch(page, /var S = /);
});

test("policies and ACLs are read in the session's domains only, with --all-domains too, and in full after the session moved (B-636)", async () => {
  const t = tenants();
  const tables = ["sys_ui_policy", "sys_ui_policy_action", "sys_data_policy2", "sys_data_policy_rule", "sys_security_acl"];
  const names = (file) =>
    readTsv("dev", file, dataDir(t.env))
      .map((row) => row.short_description)
      .filter((name) => /policy$/.test(name));
  const pages = (from) =>
    t
      .bodies()
      .slice(from)
      .filter((text) => tables.some((table) => text.startsWith(`var T = "${table}"`)));
  const discover = async (...argv) => {
    const from = t.bodies().length;
    const { exit, json } = await t.cli(["discover", "-i", "dev", ...argv]);
    assert.equal(exit, 0, JSON.stringify(json));
    for (const page of pages(from)) assert.doesNotMatch(page, /queryNoDomain/);
    assert.ok(pages(from).length >= tables.length);
    return pages(from).filter((page) => /var S = /.test(page)).length;
  };
  await discover("--all-domains", "--reason", REASON);
  for (const file of ["ui_policies", "data_policies"]) assert.deepEqual(names(file), ["Acme policy"], file);
  // The card beside the rules of every domain says that its policies are only the session's.
  const note = /\nPolicies and ACLs are those the discovering session sees, also after --all-domains: /;
  for (const view of [[], ["--part", "policies"], ["--all"]])
    assert.match((await t.cli(["kb", "table", "incident", "-i", "dev", ...view])).stdout, note, view.join(" "));
  const none = await t.cli(["kb", "table", "x_acme_fsm_job", "-i", "dev", "--part", "policies"]);
  assert.equal(none.exit, 64);
  assert.match(none.stdout, /no policy or ACL on this table\. Policies and ACLs are those the discovering session sees/);
  assert.match(
    readFileSync(path.join(currentBuild("dev", dataDir(t.env)).dir, "INDEX.md"), "utf8"),
    /ui_policies\.tsv and data_policies\.tsv\nend with the same domain columns; the others hold none/,
  );
  // The same session: read from their watermarks. Another tenant's: in full, though both see as many rows.
  assert.equal(await discover("--incremental"), tables.length);
  t.session(BETA);
  assert.equal(await discover("--incremental"), 0);
  for (const file of ["ui_policies", "data_policies"]) assert.deepEqual(names(file), ["Beta policy"], file);
});

test("FIX-259: a UI policy and a data policy overridden in a child domain show on the table card under the policy they override, with their domains", async () => {
  const t = tenants();
  assert.equal((await t.cli(["discover", "-i", "dev"])).exit, 0);
  for (const file of ["ui_policies", "data_policies"]) {
    const override = readTsv("dev", file, dataDir(t.env)).find((row) => row.short_description === "Shared form check for Acme");
    assert.deepEqual([override?.domain, override?.overrides], [ACME, `e3${"0".repeat(30)}`], file);
  }
  const { exit, stdout } = await t.cli(["kb", "table", "incident", "-i", "dev", "--part", "policies"]);
  assert.equal(exit, 0, stdout);
  for (const [section, order] of [
    ["UI policies", "0 "],
    ["Data policies", ""],
  ]) {
    const part = stdout.split(`## ${section} (`)[1]?.split("\n## ")[0] ?? "";
    assert.match(part, /^\d+; 1 domain override\(s\), listed under the policy they override;/, section);
    assert.match(part, new RegExp(`^- ${order}Shared form check \\(incident\\).* · domain TOP$`, "m"), section);
    assert.match(part, new RegExp(`^  - override in domain ACME Tenant: ${order}Shared form check for Acme \\(incident\\)`, "m"), section);
    assert.doesNotMatch(part, /^- .*Shared form check for Acme/m, `${section}: the override is not a policy of its own`);
  }
  // The card and the full view count each policy once, without the policies that override it, and say how many those are.
  const onIncident = (file) => readTsv("dev", file, dataDir(t.env)).filter((row) => row.table === "incident").length;
  for (const view of [[], ["--all"]]) {
    const shown = (await t.cli(["kb", "table", "incident", "-i", "dev", ...view])).stdout;
    assert.match(shown, / · domain overrides 2 \(not counted; listed under the policy they override\)/, view.join(" "));
    for (const [label, file] of [
      ["UI policies", "ui_policies"],
      ["data policies", "data_policies"],
    ])
      assert.equal(Number(new RegExp(`${label} \\d+ \\(own (\\d+),`).exec(shown)?.[1]), onIncident(file) - 1, `${label} ${view.join(" ")}`);
  }
});

test("names are shown only where the build kept them and the profile's class still allows them", async () => {
  const { env, cli } = tenants();
  assert.equal((await cli(["discover", "-i", "dev"])).exit, 0);
  assert.deepEqual((await cli(["kb", "status", "-i", "dev"])).json.sessionDomain, { sysId: ACME, name: "ACME Tenant" });
  // A class raised by hand after the build: the CLI's fields show the sys_id.
  writeInstance(env, "dev", { dataClass: "confidential" });
  assert.deepEqual((await cli(["kb", "status", "-i", "dev"])).json.sessionDomain, { sysId: ACME });
  // A build that does not say it kept names (as every build before B-340): sys_ids in every view too.
  writeInstance(env, "dev", { dataClass: "synthetic" });
  const file = path.join(currentBuild("dev", dataDir(env)).dir, "meta.json");
  const { domainNames: _kept, ...older } = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify(older));
  assert.deepEqual((await cli(["kb", "status", "-i", "dev"])).json.sessionDomain, { sysId: ACME });
  const table = await cli(["kb", "table", "incident", "-i", "dev"]);
  assert.equal(table.exit, 0, table.stdout);
  assert.match(table.stdout, new RegExp(`domain ${ACME}`));
  assert.doesNotMatch(table.stdout, /Tenant/);
});
