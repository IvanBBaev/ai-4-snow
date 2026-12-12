#!/usr/bin/env node
// Seeded generator of a synthetic, reference-size knowledge snapshot (B-309, QA-19).
// Nothing comes from a real instance: names are made from a fixed word list, custom scopes
// use the x_acme_* placeholder. The same seed and scale give the same bytes on every machine
// (own PRNG, no locale-dependent sorting, a fixed discoveredAt).
//
//   npm run build && node scripts/gen-snapshot.mjs [--seed 1] [--scale 1] [--out DIR] [--instance synthetic]
//
// At scale 1: 8,000 tables, 285,000 fields, 100,000 choices, deep task and CMDB hierarchies,
// 30 x_acme_* scopes, code records, and labels with tabs, newlines, "|", "\" and Unicode.
// The snapshot is written in the knowledge format under <out>/knowledge/<instance>/; point
// AI4SNOW_HOME at <out> to read it with `ai-4-snow kb … -i <instance>`.

import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { MIN_TABLES, writeKnowledge } from "../build/knowledge/store.js";

export const REFERENCE = {
  tables: 8_000,
  fields: 285_000,
  choices: 100_000,
  script_includes: 6_000,
  business_rules: 9_000,
  client_scripts: 5_000,
  ui_actions: 4_000,
  rest_apis: 300,
  flows: 1_500,
  relationships: 400,
  plugins: 600,
};
export const DISCOVERED_AT = "2026-01-01T00:00:00.000Z";
export const HOST = "synthetic.example.invalid";
const APPS = 30;

/** sfc32: small, fast, and identical on every platform. */
function prng(seed) {
  let a = 0x9e3779b9;
  let b = 0x243f6a88;
  let c = 0xb7e15162;
  let d = seed >>> 0;
  const next = () => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    const t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    const r = (t + d) | 0;
    c = (c + r) | 0;
    return r >>> 0;
  };
  for (let i = 0; i < 20; i++) next();
  const float = () => next() / 4_294_967_296;
  const int = (max) => Math.floor(float() * max);
  return {
    float,
    int,
    pick: (list) => list[int(list.length)],
    chance: (p) => float() < p,
    hex: () => Array.from({ length: 4 }, () => next().toString(16).padStart(8, "0")).join(""),
    /** Skewed towards small values; a few large ones (Pareto-like). */
    skewed: (max) => Math.min(max, Math.floor(1 / (1 - float() * 0.999) ** 1.2)),
  };
}

const WORDS = (
  "account action activity agent alert amount approval asset assignment audit balance batch billing budget " +
  "calendar campaign case catalog category change channel claim code comment company contact contract cost " +
  "credit customer dashboard date demand department deployment device discount document due effective " +
  "employee entitlement environment escalation event expense facility feedback finance forecast group " +
  "hardware health incident invoice issue item journal knowledge label lease level license location " +
  "maintenance manager market metric milestone model network note notification offer order outage owner " +
  "partner payment payroll period plan policy portfolio price priority problem process product program " +
  "project purchase quality queue quote rate reason record region release renewal report request " +
  "requirement resource review risk role rule schedule score segment service session severity shift site " +
  "skill software source sprint stage status step store supplier survey task tax team template term " +
  "ticket timeline token training transfer type unit usage user value vendor version visit warranty " +
  "workflow zone"
).split(" ");
const APP_WORDS = (
  "assets billing claims crm facilities finance fleet grc hr itam legal logistics marketing ops payroll " +
  "procure projects quality retail safety sales security service spm supply support tax telecom travel vendor"
).split(" ");
/** Labels an agent must survive: TSV escapes, Markdown table cells, non-ASCII. */
const ODD_LABELS = [
  "Tab\there",
  "Line one\nline two",
  "Pipe | separated",
  "Back\\slash",
  "Carriage\rreturn",
  "Größe (Ä/Ö/Ü)",
  "Café crème",
  "Número de señal",
  "名前",
  "Статус",
  "Priorité ⚑",
  "Rocket 🚀 launch",
  "Zero\u200bwidth",
  "Combining e\u0301",
  "Quote \"double\" 'single'",
  "Ångström | Ω\tTab\nNL",
];
const TYPES = [
  ["string", 30],
  ["integer", 8],
  ["boolean", 10],
  ["reference", 16],
  ["glide_date_time", 8],
  ["glide_date", 3],
  ["decimal", 3],
  ["choice", 6],
  ["journal_input", 1],
  ["html", 1],
  ["script", 1],
  ["glide_list", 2],
  ["currency", 2],
  ["email", 1],
  ["url", 1],
  ["user_roles", 1],
  ["sys_class_name", 0],
];
const MAX_LENGTH = {
  string: "100",
  integer: "40",
  boolean: "40",
  reference: "32",
  choice: "40",
  script: "8000",
  html: "65000",
  journal_input: "4000",
  glide_list: "4000",
  email: "100",
  url: "1024",
};
const STATES = ["1=New", "2=In Progress", "3=On Hold", "6=Resolved", "7=Closed", "8=Canceled"];

const title = (name) =>
  name
    .split("_")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The raw datasets of a synthetic instance, shaped like the extractor's output (sys_ids for
 * scopes and parents, "1"/"0" booleans), so writeKnowledge() stores them like a discover would.
 */
export function generateExtracted({ seed = 1, scale = 1 } = {}) {
  if (!(Number.isInteger(seed) && seed >= 0)) throw new Error(`seed must be a non-negative integer: ${seed}`);
  if (!(scale > 0 && scale <= 4)) throw new Error(`scale must be in (0, 4]: ${scale}`);
  const r = prng(seed);
  const n = (key, min = 1) => Math.max(min, Math.round(REFERENCE[key] * scale));
  const label = (name) => (r.chance(0.01) ? r.pick(ODD_LABELS) : title(name));

  // Scopes: global plus x_acme_<app>.
  const scopes = [["global", "global", "Global", "", "", "sys_scope", "helsinki_es5", "1"]];
  const apps = [];
  for (const word of APP_WORDS.slice(0, APPS)) {
    const sysId = r.hex();
    apps.push({ sysId, prefix: `x_acme_${word}` });
    scopes.push([
      sysId,
      `x_acme_${word}`,
      `Acme ${title(word)}`,
      `${1 + r.int(5)}.${r.int(10)}.${r.int(20)}`,
      "Acme",
      "sys_app",
      r.chance(0.5) ? "es_latest" : "helsinki_es5",
      r.chance(0.95) ? "1" : "0",
    ]);
  }

  // Tables: a platform core with the task and CMDB hierarchies, then generated tables.
  const tables = new Map();
  const order = [];
  const addTable = (name, parent, scope = "global", tableLabel = label(name)) => {
    const t = { sysId: r.hex(), name, label: tableLabel, parent, scope, extendable: false, fields: [] };
    if (parent) tables.get(parent).extendable = true;
    tables.set(name, t);
    order.push(t);
    return t;
  };
  const core = [
    ["sys_user", ""],
    ["sys_user_group", ""],
    ["sys_user_role", ""],
    ["core_company", ""],
    ["cmn_location", ""],
    ["cmn_department", ""],
    ["sys_db_object", ""],
    ["sys_dictionary", ""],
    ["sys_choice", ""],
    ["sys_script", ""],
    ["sys_script_include", ""],
    ["sys_attachment", ""],
    ["kb_knowledge", ""],
    ["sys_metadata", ""],
    ["task", ""],
    ["incident", "task"],
    ["problem", "task"],
    ["change_request", "task"],
    ["change_task", "task"],
    ["problem_task", "task"],
    ["incident_task", "task"],
    ["sc_request", "task"],
    ["sc_req_item", "task"],
    ["sc_task", "task"],
    ["planned_task", "task"],
    ["pm_project", "planned_task"],
    ["pm_project_task", "planned_task"],
    ["cmdb", ""],
    ["cmdb_ci", "cmdb"],
    ["cmdb_ci_hardware", "cmdb_ci"],
    ["cmdb_ci_computer", "cmdb_ci_hardware"],
    ["cmdb_ci_server", "cmdb_ci_computer"],
    ["cmdb_ci_unix_server", "cmdb_ci_server"],
    ["cmdb_ci_linux_server", "cmdb_ci_unix_server"],
    ["cmdb_ci_win_server", "cmdb_ci_server"],
    ["cmdb_ci_appl", "cmdb_ci"],
    ["cmdb_ci_service", "cmdb_ci"],
    ["cmdb_ci_netgear", "cmdb_ci_hardware"],
  ];
  for (const [name, parent] of core) addTable(name, parent, "global", title(name));
  // A deep scoped chain below task (depth 7 from task) for ancestry walks.
  let chainParent = "task";
  for (const part of ["case", "case_payroll", "case_payroll_tax", "case_payroll_tax_region", "case_payroll_tax_region_eu", "case_payroll_tax_region_eu_de"]) {
    chainParent = addTable(`x_acme_payroll_${part}`, chainParent, apps.find((a) => a.prefix === "x_acme_payroll").sysId).name;
  }

  const total = n("tables", MIN_TABLES);
  const taskTree = () => order.filter((t) => t.name === "task" || isBelow(t, "task"));
  const isBelow = (t, root) => {
    for (let p = t.parent; p; p = tables.get(p)?.parent) if (p === root) return true;
    return false;
  };
  const treeOf = { task: taskTree().map((t) => t.name), cmdb_ci: order.filter((t) => t.name === "cmdb_ci" || isBelow(t, "cmdb_ci")).map((t) => t.name) };
  const generated = [];
  const unique = (base) => {
    let name = base;
    for (let i = 2; tables.has(name); i++) name = `${base}_${i}`;
    return name;
  };
  while (order.length < total) {
    const kind = r.float();
    const words = `${r.pick(WORDS)}_${r.pick(WORDS)}`;
    const app = r.pick(apps);
    let name;
    let parent = "";
    let scope = "global";
    if (kind < 0.12) {
      parent = r.pick(treeOf.task);
      if (r.chance(0.6)) {
        scope = app.sysId;
        name = unique(`${app.prefix}_${words}`);
      } else name = unique(`u_${words}`);
      treeOf.task.push(name);
    } else if (kind < 0.3) {
      parent = r.pick(treeOf.cmdb_ci);
      name = unique(r.chance(0.7) ? `cmdb_ci_${words}` : `${app.prefix}_ci_${words}`);
      if (name.startsWith("x_acme_")) scope = app.sysId;
      treeOf.cmdb_ci.push(name);
    } else if (kind < 0.45 && generated.length) {
      const base = r.pick(generated);
      parent = base.name;
      scope = base.scope;
      name = unique(`${base.name.slice(0, 40)}_${r.pick(WORDS)}`);
    } else if (kind < 0.75) {
      scope = app.sysId;
      name = unique(`${app.prefix}_${words}`);
    } else {
      name = unique(`${r.pick(["sys", "cmn", "sc", "u", "u", "sysauto", "sysevent", "ecc", "wf"])}_${words}`);
    }
    generated.push(addTable(name, parent, scope));
  }

  // Fields: sys_ fields on roots, realistic task/incident fields, the rest spread with a skew.
  const fieldNames = new Map();
  const scopeOf = (t) => t.scope;
  const addField = (t, element, type, opts = {}) => {
    const taken = fieldNames.get(t.name) ?? new Set();
    fieldNames.set(t.name, taken);
    let name = element;
    for (let i = 2; taken.has(name); i++) name = `${element}_${i}`;
    taken.add(name);
    t.fields.push({
      element: name,
      label: opts.label ?? label(name.replace(/^u_/, "")),
      type,
      reference: opts.reference ?? "",
      maxLength: MAX_LENGTH[type] ?? "40",
      mandatory: opts.mandatory ?? (r.chance(0.05) ? "1" : "0"),
      readOnly: opts.readOnly ?? (r.chance(0.04) ? "1" : "0"),
      active: opts.active ?? (r.chance(0.98) ? "1" : "0"),
      display: opts.display ?? "0",
      scope: opts.scope ?? scopeOf(t),
    });
    return name;
  };
  const sysFields = [
    ["sys_id", "GUID"],
    ["sys_created_on", "glide_date_time"],
    ["sys_created_by", "string"],
    ["sys_updated_on", "glide_date_time"],
    ["sys_updated_by", "string"],
    ["sys_mod_count", "integer"],
  ];
  for (const t of order) {
    if (t.parent) continue;
    for (const [element, type] of sysFields) addField(t, element, type, { label: title(element), mandatory: "0", readOnly: "1", active: "1", scope: "global" });
    if (t.extendable) addField(t, "sys_class_name", "sys_class_name", { label: "Class", mandatory: "0", readOnly: "0", active: "1", scope: "global" });
  }
  const fixed = (name, list) => {
    const t = tables.get(name);
    for (const [element, type, reference = ""] of list)
      addField(t, element, type, {
        label: title(element),
        reference,
        mandatory: "0",
        readOnly: "0",
        active: "1",
        display: element === "number" || element === "name" ? "1" : "0",
        scope: "global",
      });
  };
  fixed("task", [
    ["number", "string"],
    ["short_description", "string"],
    ["description", "string"],
    ["state", "integer"],
    ["priority", "integer"],
    ["impact", "integer"],
    ["urgency", "integer"],
    ["active", "boolean"],
    ["assigned_to", "reference", "sys_user"],
    ["assignment_group", "reference", "sys_user_group"],
    ["opened_by", "reference", "sys_user"],
    ["opened_at", "glide_date_time"],
    ["closed_by", "reference", "sys_user"],
    ["closed_at", "glide_date_time"],
    ["cmdb_ci", "reference", "cmdb_ci"],
    ["company", "reference", "core_company"],
    ["location", "reference", "cmn_location"],
    ["parent", "reference", "task"],
    ["watch_list", "glide_list", "sys_user"],
    ["work_notes", "journal_input"],
    ["comments", "journal_input"],
    ["due_date", "glide_date_time"],
    ["escalation", "integer"],
    ["approval", "string"],
    ["contact_type", "string"],
    ["sla_due", "glide_date_time"],
  ]);
  fixed("incident", [
    ["caller_id", "reference", "sys_user"],
    ["category", "string"],
    ["subcategory", "string"],
    ["incident_state", "integer"],
    ["close_code", "string"],
    ["close_notes", "string"],
    ["problem_id", "reference", "problem"],
    ["caused_by", "reference", "change_request"],
    ["severity", "integer"],
    ["reopen_count", "integer"],
    ["resolved_at", "glide_date_time"],
    ["resolved_by", "reference", "sys_user"],
    ["state", "integer"],
  ]);
  fixed("sys_user", [
    ["user_name", "string"],
    ["name", "string"],
    ["email", "email"],
    ["manager", "reference", "sys_user"],
    ["department", "reference", "cmn_department"],
    ["company", "reference", "core_company"],
    ["active", "boolean"],
  ]);
  fixed("cmdb_ci", [
    ["name", "string"],
    ["serial_number", "string"],
    ["install_status", "integer"],
    ["operational_status", "integer"],
    ["owned_by", "reference", "sys_user"],
    ["support_group", "reference", "sys_user_group"],
    ["location", "reference", "cmn_location"],
  ]);

  const all = [...order];
  const references = ["sys_user", "sys_user", "sys_user_group", "task", "cmdb_ci", "core_company", "cmn_location", "cmn_department"];
  const weights = [];
  let sum = 0;
  for (const t of all) {
    sum += 1 + r.skewed(400) + (t.parent ? 0 : 2);
    weights.push(sum);
  }
  const weighted = () => {
    const x = r.float() * sum;
    let lo = 0;
    let hi = weights.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (weights[mid] > x) hi = mid;
      else lo = mid + 1;
    }
    return all[lo];
  };
  const typeTotal = TYPES.reduce((s, [, w]) => s + w, 0);
  const randomType = () => {
    let x = r.int(typeTotal);
    for (const [type, w] of TYPES) if ((x -= w) < 0) return type;
    return "string";
  };
  let fieldCount = all.reduce((s, t) => s + t.fields.length, 0);
  const fieldTarget = Math.max(n("fields"), fieldCount + all.length);
  // Every table owns at least one field of its own, so fields ≥ tables always holds.
  for (const t of all)
    if (!t.fields.some((f) => !f.element.startsWith("sys_"))) {
      addField(t, `u_${r.pick(WORDS)}`, "string");
      fieldCount++;
    }
  for (; fieldCount < fieldTarget; fieldCount++) {
    const t = weighted();
    const type = randomType();
    const prefix = t.scope === "global" && !t.name.startsWith("u_") ? "u_" : "";
    addField(t, `${prefix}${r.pick(WORDS)}${r.chance(0.6) ? `_${r.pick(WORDS)}` : ""}`, type, {
      reference: type === "reference" || type === "glide_list" ? (r.chance(0.7) ? r.pick(references) : r.pick(all).name) : "",
      display: "0",
    });
  }

  // Choices: the task state model (redefined on incident), then lists on random choice fields.
  const lists = [];
  const addList = (table, element, entries) => lists.push({ table, element, entries });
  addList(
    "task",
    "state",
    STATES.map((s) => s.split("=")),
  );
  addList(
    "incident",
    "state",
    [...STATES, "9=Awaiting Caller"].map((s) => s.split("=")),
  );
  for (const element of ["priority", "impact", "urgency"])
    addList(
      "task",
      element,
      ["1=High", "2=Medium", "3=Low", "4=Planning", "5=Minimal"].slice(0, element === "priority" ? 5 : 3).map((s) => s.split("=")),
    );
  const categories = ["inquiry", "software", "hardware", "network", "database", "security", "facilities", "access", "payroll", "telephony"];
  addList(
    "incident",
    "category",
    categories.map((c) => [c, title(c)]),
  );
  addList(
    "incident",
    "subcategory",
    categories.flatMap((c) => WORDS.slice(0, 6).map((w) => [`${c}_${w}`, `${title(c)} ${title(w)}`])),
  );
  addList(
    "incident",
    "close_code",
    ["Solved (Work Around)", "Solved (Permanently)", "Not Solved (Too Costly)", "Closed/Resolved by Caller", "Duplicate | Known error"].map((l, i) => [
      String(i + 1),
      l,
    ]),
  );
  let choiceCount = lists.reduce((s, l) => s + l.entries.length, 0);
  const choiceTarget = n("choices", choiceCount);
  const choosable = all.flatMap((t) =>
    t.fields.filter((f) => f.type === "choice" || f.type === "string" || f.type === "integer").map((f) => [t.name, f.element, f.type]),
  );
  const listed = new Set(lists.map((l) => `${l.table}.${l.element}`));
  while (choiceCount < choiceTarget && choosable.length) {
    const [table, element, type] = r.pick(choosable);
    if (listed.has(`${table}.${element}`) || element.startsWith("sys_")) continue;
    listed.add(`${table}.${element}`);
    const size = Math.min(choiceTarget - choiceCount, r.chance(0.01) ? 150 + r.int(400) : 2 + r.skewed(60));
    const entries = [];
    const values = new Set();
    for (let i = 0; i < size; i++) {
      let value = type === "integer" ? String(i + 1) : `${r.pick(WORDS)}${r.chance(0.3) ? `_${r.pick(WORDS)}` : ""}`;
      for (let k = 2; values.has(value); k++) value = `${value.replace(/_\d+$/, "")}_${k}`;
      values.add(value);
      entries.push([value, r.chance(0.01) ? r.pick(ODD_LABELS) : title(value)]);
    }
    addList(table, element, entries);
    choiceCount += size;
  }

  // Code records; business rules and client scripts cluster on the task tree.
  const pickTable = () =>
    r.chance(0.3) ? r.pick(treeOf.task) : r.chance(0.5) ? r.pick(["incident", "incident", "task", "change_request", "sc_req_item"]) : r.pick(all).name;
  const codeScope = () => (r.chance(0.6) ? r.pick(apps).sysId : "global");
  const bool = (p) => (r.chance(p) ? "1" : "0");
  const codeName = () => `${title(r.pick(WORDS))} ${r.pick(WORDS)}${r.chance(0.01) ? ` ${r.pick(ODD_LABELS)}` : ""}`;
  const fill = (key, row) => Array.from({ length: n(key) }, row);
  const camel = (w) => w[0].toUpperCase() + w.slice(1);
  const scriptIncludes = fill("script_includes", () => [
    r.hex(),
    `${r.chance(0.6) ? `${r.pick(apps).prefix}.` : "global."}${camel(r.pick(WORDS))}${camel(r.pick(WORDS))}${r.chance(0.5) ? "Util" : "Ajax"}${r.int(1000)}`,
    bool(0.9),
    bool(0.2),
    r.chance(0.8) ? "package_private" : "public",
    codeScope(),
  ]);
  const businessRules = fill("business_rules", () => [
    r.hex(),
    pickTable(),
    codeName(),
    r.pick(["before", "after", "async", "display"]),
    String(r.int(20) * 50 + 100),
    bool(0.85),
    bool(0.6),
    bool(0.7),
    bool(0.1),
    bool(0.05),
    codeScope(),
  ]);
  const clientScripts = fill("client_scripts", () => {
    const type = r.pick(["onLoad", "onChange", "onSubmit", "onCellEdit"]);
    return [
      r.hex(),
      pickTable(),
      codeName(),
      type,
      type === "onChange" ? r.pick(["state", "priority", "category", "assigned_to"]) : "",
      r.pick(["0", "1", "10"]),
      bool(0.85),
      codeScope(),
    ];
  });
  const uiActions = fill("ui_actions", () => [
    r.hex(),
    pickTable(),
    codeName(),
    r.chance(0.5) ? `${r.pick(WORDS)}_${r.pick(WORDS)}` : "",
    bool(0.9),
    bool(0.4),
    bool(0.6),
    bool(0.3),
    codeScope(),
  ]);
  const restApis = fill("rest_apis", () => {
    const app = r.pick(apps);
    return [r.hex(), title(`${r.pick(WORDS)}_${r.pick(WORDS)}`), `/api/${app.prefix}/${r.pick(WORDS)}`, bool(0.9), app.sysId];
  });
  const flows = fill("flows", () => [r.hex(), codeName(), r.pick(["flow", "subflow", "action"]), r.pick(["published", "draft"]), bool(0.8), codeScope()]);
  const relationships = fill("relationships", () => [r.hex(), codeName(), r.pick(all).name, r.pick(all).name, bool(0.3), codeScope()]);
  const plugins = fill("plugins", (_, i) => [
    `com.acme.synthetic.${r.pick(WORDS)}_${i}`,
    title(`${r.pick(WORDS)}_${r.pick(WORDS)}`),
    `${1 + r.int(9)}.${r.int(10)}.${r.int(10)}`,
  ]);

  // Rows in the extractor's order (code-unit order, not locale order).
  const sorted = [...order].sort((a, b) => cmp(a.name, b.name));
  const sysIdOf = (n_) => tables.get(n_)?.sysId ?? "";
  const by =
    (...cols) =>
    (a, b) => {
      for (const c of cols) {
        const d = cmp(a[c], b[c]);
        if (d) return d;
      }
      return 0;
    };
  return {
    info: {
      instanceName: "acme-synthetic",
      instanceId: "",
      build: `glide-synthetic-seed${seed}-scale${scale}`,
      war: "glide-synthetic.zip",
      timeZone: "UTC",
      dateFormat: "yyyy-MM-dd",
      timeFormat: "HH:mm:ss",
      dictCount: -1,
      dictUpdated: "",
      domainSeparated: false,
      sessionDomain: "",
    },
    warnings: [],
    datasets: {
      scopes: scopes.sort(by(1)),
      tables: sorted.map((t) => [t.sysId, t.name, t.label, sysIdOf(t.parent), t.scope, t.extendable ? "1" : "0"]),
      fields: sorted.flatMap((t) =>
        [...t.fields]
          .sort((a, b) => cmp(a.element, b.element))
          .map((f) => [t.name, f.element, f.label, f.type, f.reference, f.maxLength, f.mandatory, f.readOnly, f.active, f.display, f.scope]),
      ),
      choices: lists
        .sort((a, b) => cmp(a.table, b.table) || cmp(a.element, b.element))
        .flatMap((l) => l.entries.map(([value, text], i) => [l.table, l.element, value, text, String(i * 10)])),
      script_includes: scriptIncludes.sort(by(1, 0)),
      business_rules: businessRules.sort((a, b) => cmp(a[1], b[1]) || Number(a[4]) - Number(b[4]) || cmp(a[2], b[2]) || cmp(a[0], b[0])),
      client_scripts: clientScripts.sort(by(1, 2, 0)),
      ui_actions: uiActions.sort(by(1, 2, 0)),
      rest_apis: restApis.sort(by(1, 0)),
      flows: flows.sort(by(1, 0)),
      relationships: relationships.sort(by(1, 0)),
      plugins: plugins.sort(by(0)),
    },
  };
}

/** Generates and writes the snapshot as the current build of `instance` under `home`. */
export function writeSnapshot({ seed = 1, scale = 1, home, instance = "synthetic" }) {
  mkdirSync(home, { recursive: true });
  const extracted = generateExtracted({ seed, scale });
  const meta = writeKnowledge(instance, HOST, extracted, 0, home, { now: () => new Date(DISCOVERED_AT) });
  return { instance, home, meta };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      seed: { type: "string", default: "1" },
      scale: { type: "string", default: "1" },
      out: { type: "string", default: path.join(".bench", "snapshot") },
      instance: { type: "string", default: "synthetic" },
    },
  });
  const started = performance.now();
  const { meta } = writeSnapshot({ seed: Number(values.seed), scale: Number(values.scale), home: path.resolve(values.out), instance: values.instance });
  console.log(JSON.stringify({ home: path.resolve(values.out), instance: values.instance, counts: meta.counts, ms: Math.round(performance.now() - started) }));
}
