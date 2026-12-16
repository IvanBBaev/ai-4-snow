// The parity harness (B-630; OD-40 C14, OD-25's identical-output rule). Every page type and every `kb` view is
// rendered twice in one process, with the build's index.db and with SQLite switched off (setSqliteStatus, the one
// switch), and the bytes are compared: each command's exit code, stdout and stderr, and every file the page cache
// wrote. A seeded property test holds each SQLite prefilter to the TSV path's predicate: a prefilter may add
// candidates, never drop a row the predicate accepts.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { KB_SUBCOMMANDS } from "../../build/cli.js";
import { definesField, matchField, matchTable, tokens } from "../../build/knowledge/find.js";
import { IndexDb, setSqliteStatus } from "../../build/knowledge/index-db.js";
import { parsePageId, servePage, tablePageRef } from "../../build/knowledge/pages/cache.js";
import { pageContext, pagesDir, parsePage, readManifest, TOKEN_BUDGETS } from "../../build/knowledge/pages/core.js";
import { scopeFolder, sysIdOf } from "../../build/knowledge/pages/objects.js";
import { fileBase } from "../../build/knowledge/pages/table.js";
import { currentBuild, readIdentity, readMeta, readTsv } from "../../build/knowledge/store.js";
import { ancestry, byCodePoint, CODE_DATASETS, loadKnowledge, rowsWhere } from "../../build/knowledge/view.js";
import { dataDir, runCli } from "./cli.mjs";
import { plausible } from "./knowledge.mjs";

/** SQLite switched off: every reader takes the TSV path. */
export const TSV_ONLY = Object.freeze({ reason: "switched off by the parity harness" });
/** The two renders of everything: through index.db, then from the TSV files. */
export const PASSES = ["index.db", "tsv"];

const PAGE_MODULES = new URL("../../build/knowledge/pages/", import.meta.url);

/** Every template a page module exports (its `*_TEMPLATE` constants): each is served by the page cache. */
export async function exportedTemplates() {
  const templates = new Set();
  for (const file of readdirSync(PAGE_MODULES).filter((name) => name.endsWith(".js"))) {
    const module = await import(new URL(file, PAGE_MODULES).href);
    for (const [name, value] of Object.entries(module)) if (name.endsWith("_TEMPLATE") && typeof value === "string") templates.add(value);
  }
  return [...templates].sort(byCodePoint);
}

/** What needs a parity row: every kb view (KB_SUBCOMMANDS), every page type (TOKEN_BUDGETS) and every exported template. */
export async function parityTargets() {
  return { views: [...KB_SUBCOMMANDS].sort(byCodePoint), types: Object.keys(TOKEN_BUDGETS).sort(byCodePoint), templates: await exportedTemplates() };
}

/**
 * What the rows leave out: a target no row covers (`kb <view>`, `page type <type>`, `template <template>`), and a view,
 * page type or template the rows rendered that is no target (a template no page module exports, a list's part form
 * among them). Empty when complete.
 */
export function gaps(targets, covered) {
  const kinds = [
    ["views", "kb"],
    ["types", "page type"],
    ["templates", "template"],
  ];
  return [
    ...kinds.flatMap(([kind, label]) => targets[kind].filter((item) => !covered[kind].has(item)).map((item) => `${label} ${item}`)),
    ...kinds.flatMap(([kind, label]) =>
      [...covered[kind]]
        .filter((item) => !targets[kind].includes(item))
        .sort(byCodePoint)
        .map((item) => `${label} ${item} is rendered but is no target`),
    ),
  ];
}

/** The views a list of rows runs, and the page types and templates of the pages they cached. */
export function coverage(rendered) {
  const covered = { views: new Set(), types: new Set(), templates: new Set() };
  for (const { args, [PASSES[0]]: output } of rendered) {
    covered.views.add(args[0]);
    for (const [name, bytes] of output.pages) {
      const fields = name.endsWith(".md") ? parsePage(bytes.toString("utf8"))?.fields : undefined;
      if (!fields) continue;
      covered.types.add(scalar(fields.page_type));
      covered.templates.add(scalar(fields.template));
    }
  }
  return covered;
}

/** A front-matter scalar as renderPage writes it: plain, or a JSON string. */
const scalar = (value = "") => (value.startsWith('"') ? JSON.parse(value) : value);

/** Every file below `dir` by its `/`-separated relative path, with its bytes; empty when there is no such folder. */
export function files(dir, prefix = "") {
  const found = new Map();
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => byCodePoint(a.name, b.name))) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) for (const [inner, bytes] of files(path.join(dir, entry.name), name)) found.set(inner, bytes);
    else found.set(name, readFileSync(path.join(dir, entry.name)));
  }
  return found;
}

/** Path, size and mtime of every file below `root` but `skip`: a kb command may write only to the page cache. */
function fingerprint(root, skip) {
  const seen = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (full === skip) continue;
      if (entry.isDirectory()) walk(full);
      else {
        const { size, mtimeMs } = statSync(full);
        seen.push(`${path.relative(root, full)} ${size} ${mtimeMs}`);
      }
    }
  };
  walk(root);
  return seen.sort(byCodePoint);
}

/** The build of `instance` in env's data folder, its page cache, and the source servePage renders from. */
export function buildOf({ instance, env }) {
  const home = dataDir(env);
  const build = currentBuild(instance, home);
  assert.ok(build, `${instance} has a build`);
  const meta = readMeta(instance, home, build);
  return { home, build, cache: pagesDir(build.dir), source: { instance, home, build, context: pageContext(meta, readIdentity(instance, home, build)) } };
}

/** Switches SQLite for `pass` and checks that the build is read the way the pass says. */
function enter(pass, dir) {
  setSqliteStatus(pass === "tsv" ? TSV_ONLY : undefined);
  const db = IndexDb.open(dir);
  db?.close();
  if (pass === "tsv") assert.equal(db, undefined, "with SQLite switched off, no reader opens index.db");
  else assert.ok(db, "the build's index.db is usable, so this pass reads through it");
}

/**
 * Runs `kb <args…> -i <instance>` for every row in both passes, each on an empty page cache, and returns per row what
 * each pass gave: exit code, stdout, stderr and the files the page cache holds afterwards. A row that changes any
 * other file of the data folder fails: both passes must read the same build.
 */
export async function renderTwice(target, rows) {
  const { instance, env } = target;
  const { build, cache } = buildOf(target);
  const passes = {};
  try {
    for (const pass of PASSES) {
      enter(pass, build.dir);
      passes[pass] = [];
      for (const args of rows) {
        rmSync(cache, { recursive: true, force: true, maxRetries: 5 });
        const before = fingerprint(env.AI4SNOW_HOME, cache);
        const { exit, stdout, stderr } = await runCli(["kb", ...args, "-i", instance], { env });
        assert.deepEqual(fingerprint(env.AI4SNOW_HOME, cache), before, `kb ${args.join(" ")} (${pass}) changed a file outside the page cache`);
        passes[pass].push({ exit, stdout, stderr, pages: files(cache) });
      }
    }
  } finally {
    setSqliteStatus(undefined);
  }
  rmSync(cache, { recursive: true, force: true, maxRetries: 5 });
  return rows.map((args, i) => ({ args, ...Object.fromEntries(PASSES.map((pass) => [pass, passes[pass][i]])) }));
}

/**
 * Every table's card and parts as `kb table` and `kb page` serve them (servePage: the card's knowledge through
 * index.db, or through the fields and choices row indexes), rendered in both passes into an empty page cache.
 */
export function cardsTwice(target) {
  const { build, cache, source } = buildOf(target);
  const names = [...loadKnowledge(source.instance, source.home, build).tables.keys()].sort(byCodePoint);
  const passes = {};
  try {
    for (const pass of PASSES) {
      enter(pass, build.dir);
      rmSync(cache, { recursive: true, force: true, maxRetries: 5 });
      const served = names.map((name) => servePage(source, tablePageRef(name)));
      passes[pass] = { exit: 0, stdout: served.map((page) => JSON.stringify(page)).join("\n"), stderr: "", pages: files(cache) };
    }
  } finally {
    setSqliteStatus(undefined);
  }
  rmSync(cache, { recursive: true, force: true, maxRetries: 5 });
  return [{ args: ["table", `<every table: ${names.length}>`], ...passes }];
}

/** Fails at the first row whose two renders differ in a byte: exit code, stdout, stderr or a file of the page cache. */
export function assertSame(rendered) {
  for (const { args, [PASSES[0]]: db, [PASSES[1]]: tsv } of rendered) {
    const what = `kb ${args.join(" ")}`;
    assert.equal(db.exit, 0, `${what} answers (exit ${db.exit}): ${db.stderr}`);
    assert.equal(tsv.exit, db.exit, `${what}: the exit code`);
    assert.equal(tsv.stdout, db.stdout, `${what}: stdout`);
    assert.equal(tsv.stderr, db.stderr, `${what}: stderr`);
    assert.deepEqual([...tsv.pages.keys()], [...db.pages.keys()], `${what}: the files of the page cache`);
    for (const [name, bytes] of db.pages) {
      const other = tsv.pages.get(name);
      assert.equal(other.toString("utf8"), bytes.toString("utf8"), `${what}: pages/${name}`);
      assert.ok(other.equals(bytes), `${what}: pages/${name}, byte for byte`);
    }
  }
}

// --- the rows: every view and every page type, on what the build holds ---

const first = (items) => [...items].sort(byCodePoint)[0];
/** The item with the highest `score` (the first in code-point order of the ties); undefined for none above 0. */
const best = (items, score) => {
  let top;
  let high = 0;
  for (const item of [...items].sort(byCodePoint)) {
    const value = score(item);
    if (value > high) [top, high] = [item, value];
  }
  return top;
};
const words = (text) => (text ?? "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * The rows that read `target`'s build with every kb view and serve a page of every kind: argv after `kb`, without `-i`.
 * The arguments come from the build's own tables, fields, choices, scopes and code, the parts from serving the cards of
 * the tables picked. `page index` renders every entry page, `pages build --all` every entry and table page.
 */
export function parityRows(target) {
  const { instance } = target;
  const { build, cache, source } = buildOf(target);
  const kb = loadKnowledge(instance, source.home, build);

  const tables = [...kb.tables.keys()];
  const own = (table) => kb.fieldsByTable.get(table) ?? [];
  const choiceFields = [...kb.choices.keys()].filter((key) => kb.tables.has(key.slice(0, key.indexOf("."))));
  const choice = first(choiceFields.filter((key) => key.endsWith(".state"))) ?? first(choiceFields);
  const deep = best(tables, (table) => ancestry(kb, table).length);
  const wide = best(tables, (table) => own(table).length);
  const referenced = best(tables, (table) => kb.relations.filter((row) => row.target === table).length) ?? wide;
  const coded =
    best(tables, (table) => CODE_DATASETS.reduce((n, dataset) => n + (kb.code[dataset] ?? []).filter((row) => row.table === table).length, 0)) ?? wide;
  const custom = first(tables.filter((table) => /^x_/.test(table))) ?? wide;
  const picked = [...new Set([deep, wide, referenced, coded, custom])];
  const scope = kb.tables.get(custom)?.scope || "global";
  const otherScope = first(new Set(tables.map((table) => kb.tables.get(table)?.scope || "global").filter((name) => name !== scope))) ?? scope;
  const inherited = ancestry(kb, deep)
    .slice(1)
    .flatMap((table) => own(table))
    .find((row) => !own(deep).some((mine) => mine.field === row.field));
  const reference = first(
    tables.flatMap((table) =>
      own(table)
        .filter((row) => row.reference)
        .map((row) => `${table}.${row.field}`),
    ),
  );
  const override = first(kb.overrides.keys());
  const [choiceTable, choiceField] = choice ? [choice.slice(0, choice.indexOf(".")), choice.slice(choice.indexOf(".") + 1)] : [];
  const label = kb.tables.get(wide)?.label ?? wide;
  const fieldLabel = own(choiceTable ?? wide)[0]?.label ?? label;
  const multi = [...kb.tables.values()].map((row) => words(row.label)).find((list) => list.length > 1) ?? [label];
  const unicode = [...kb.tables.values(), ...[...kb.fieldsByTable.values()].flat()]
    .flatMap((row) => words(row.label))
    .find((word) => /[^\x00-\x7f]/.test(word));
  const plural = `${words(label)[0] ?? label}s`;

  // The parts of the picked tables: their cards served once, on whichever path this Node has.
  rmSync(cache, { recursive: true, force: true, maxRetries: 5 });
  for (const table of picked) servePage(source, tablePageRef(table));
  const parts = Object.keys(readManifest(cache)?.pages ?? {})
    .filter((id) => parsePageId(id)?.part !== undefined)
    .sort(byCodePoint);
  rmSync(cache, { recursive: true, force: true, maxRetries: 5 });
  const widePart = parts.find((id) => id.startsWith(`tables/${fileBase(wide)}.`));
  // An object page by its full sys_id, which `kb page` serves under the object's own id.
  const objects = (dataset, id) =>
    first(
      readTsv(instance, dataset, source.home, build)
        .filter((row) => sysIdOf(row.sys_id))
        .map((row) => id(row, sysIdOf(row.sys_id))),
    );
  const pageIds = [
    "index",
    `tables/${fileBase(custom)}`,
    parts[0],
    `diagrams/${fileBase(deep)}.inheritance`,
    `diagrams/${fileBase(referenced)}.table-erd`,
    `diagrams/${fileBase(otherScope)}.erd`,
    ...(choice ? [`processes/${fileBase(choiceTable)}--${fileBase(choiceField)}`] : []),
    "integrations/index",
    objects("script_includes", (row, id) => `script-includes/${scopeFolder(row.scope)}/${id}`),
    objects("flows", (row, id) => `flows/${scopeFolder(row.scope)}/${id}`),
    objects("rest_apis", (_row, id) => `integrations/inbound--${id}`),
    objects("rest_messages", (_row, id) => `integrations/outbound--${id}`),
  ].filter(Boolean);

  return [
    ["status"],
    ["path"],
    ["pages", "build"],
    ["pages", "build", "--all"],
    ...pageIds.map((id) => ["page", id]),
    ...picked.map((table) => ["table", table]),
    ...(widePart ? [["table", wide, "--part", widePart.slice(widePart.lastIndexOf(".") + 1)]] : []),
    ["table", deep, "--all"],
    ["table", custom, "--all"],
    ...[inherited ? `${deep}.${inherited.field}` : undefined, choice, reference, override].filter(Boolean).map((key) => ["field", key]),
    ["find", label],
    ["find", label, "--kind", "table"],
    ["find", fieldLabel, "--kind", "field", "--limit", "100"],
    ["find", [...multi].reverse().join(" ")],
    ["find", custom],
    ["find", plural],
    ...(unicode ? [["find", unicode]] : []),
    ["find", "nothing like this"],
    ["search", words(label)[0] ?? label],
    ["grep", words(label)[0] ?? label],
    ["grep", `^${custom}`, "--in", "tables,fields"],
    ["erd", referenced],
    ["erd", `scope:${scope}`],
    ...(choice ? [["process", choice]] : []),
    ["logic", coded],
    ["logic", coded, "--diagrams"],
  ];
}

/**
 * A hand-made extraction whose every list page continues in parts (listPages): 90 vendors with one custom application
 * each, for the domain, scope and glossary indexes; 100 tables in the first application, for its scope and glossary
 * pages; and 45 u_ tables, for global-custom's domain page. `kb page index` renders all of them.
 */
export function spillingExtraction() {
  const scopes = [["global", "global", "Global", "", "", "sys_scope", "", "true"]];
  const tables = [];
  const fields = [];
  const add = (sysId, name, label, scope) => {
    tables.push([sysId, name, label, "", scope, "0"]);
    fields.push([name, "u_state", "State", "string", "", "40", "0", "0", "1", "0", scope]);
  };
  for (let v = 1; v <= 90; v++) {
    const n = String(v).padStart(3, "0");
    const scope = `x_v${n}_field_service_work_orders_app`;
    scopes.push([`s${n}`, scope, `Field service work orders of vendor ${n}`, "1.0.0", `Vendor ${n} Inc`, "sys_app", "es_latest", "true"]);
    for (let t = 1; t <= (v === 1 ? 100 : 1); t++) add(`t${n}_${t}`, `${scope}_t${String(t).padStart(3, "0")}`, `Work order list ${n} ${t}`, `s${n}`);
  }
  for (let u = 1; u <= 45; u++) add(`u${u}`, `u_work_order_${String(u).padStart(3, "0")}`, `Work order ${u}`, "global");
  const info = { instanceName: "acme_lists", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" };
  return plausible({ info, warnings: [], datasets: { scopes, tables, fields } });
}

// --- the property: no SQLite prefilter drops a row the TSV path's predicate accepts ---

/** sfc32 seeded with `seed`: numbers in [0, 1), the same on every machine. */
export function random(seed) {
  let [a, b, c, d] = [0x9e3779b9, 0x243f6a88, 0xb7e15162, seed >>> 0];
  const next = () => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    const t = (a + b + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) >>> 0;
    return t / 4294967296;
  };
  for (let i = 0; i < 12; i++) next();
  return next;
}

/** Words no build is made of: other scripts, ligatures, combining marks, digits, an FTS5 keyword and its syntax. */
const STRANGERS = ["größe", "ü", "ångström", "ﬁle", "e\u0301", "日本", "Ⅳ", "١٢", "0", "and", "NOT", "near", "*", '"', "u6162", "x"];
const SEPARATORS = [" ", "_", "-", ", ", "  ", "\t", "."];

/**
 * `count` cases for the prefilters, drawn by `next` from the build's own words, names and values, changed (plural,
 * cut, case) and mixed with strangers: `{ prefilter, args }`, args as the prefilter takes them.
 */
export function prefilterCases(kb, next, count) {
  const pick = (items) => items[Math.floor(next() * items.length)];
  const tables = [...kb.tables.values()];
  const fields = [...kb.fieldsByTable.values()].flat();
  const vocabulary = [...tables, ...fields].flatMap((row) => [...words(row.label), ...words(row.name ?? row.field)]);
  const word = () => {
    const roll = next();
    const base = roll < 0.75 ? pick(vocabulary) : pick(STRANGERS);
    const changed = next();
    if (changed < 0.15) return `${base}s`;
    if (changed < 0.2) return `${base.replace(/y$/, "")}ies`;
    if (changed < 0.3 && base.length > 3) return base.slice(0, -1);
    if (changed < 0.45) return base.toUpperCase();
    return base;
  };
  const query = () => {
    if (next() < 0.1) return pick(tables).name ?? "";
    const n = 1 + Math.floor(next() * 3);
    return Array.from({ length: n }, word).join(pick(SEPARATORS));
  };
  const datasets = ["relations", ...CODE_DATASETS];
  const cases = [];
  for (let i = 0; i < count; i++) {
    const roll = next();
    if (roll < 0.3) cases.push({ prefilter: "findTables", args: [query()] });
    else if (roll < 0.6) cases.push({ prefilter: "findFields", args: [query()] });
    else if (roll < 0.85) {
      const dataset = pick(datasets);
      const rows = dataset === "relations" ? kb.relations : (kb.code[dataset] ?? []);
      const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
      const column = next() < 0.85 && columns.length ? pick(columns) : "u_not_a_column";
      const values = Array.from({ length: Math.floor(next() * 5) }, () => {
        const v = next();
        return v < 0.7 && rows.length ? (pick(rows)[column] ?? "") : v < 0.85 ? "" : word();
      });
      cases.push({ prefilter: "rowsWhere", args: [dataset, column, values] });
    } else {
      const v = next();
      cases.push({ prefilter: "tablesWithField", args: [v < 0.75 && fields.length ? (pick(fields).field ?? "") : v < 0.85 ? "" : word()] });
    }
  }
  return cases;
}

/** Rows as a multiset, by their whole content. */
const counted = (rows) => {
  const counts = new Map();
  for (const row of rows) counts.set(JSON.stringify(row), (counts.get(JSON.stringify(row)) ?? 0) + 1);
  return counts;
};
/** The accepted rows the candidates lack, each once for every time it is accepted more often than it is a candidate. */
const lacking = (accepted, candidates) => {
  const left = counted(candidates);
  return accepted.filter((row) => {
    const key = JSON.stringify(row);
    const n = left.get(key) ?? 0;
    left.set(key, n - 1);
    return n <= 0;
  });
};

/**
 * What the TSV path accepts for one case, and what `index` returns as its candidates: `kb` is the build read from the
 * TSV files (loadKnowledge), which enumerates every row and applies the predicate find, rowsWhere and definesField use.
 */
function sides(index, kb, { prefilter, args }) {
  if (prefilter === "findTables" || prefilter === "findFields") {
    const [query] = args;
    const want = tokens(query);
    // find asks no prefilter for a query without words.
    if (!want.length) return { accepted: [], candidates: [] };
    if (prefilter === "findTables") {
      const raw = query.trim().toLowerCase();
      return {
        accepted: [...kb.tables.values()].filter((row) => matchTable(row, want, raw) !== undefined).map((row) => row.name ?? ""),
        candidates: index.findTables(want),
      };
    }
    return { accepted: [...kb.fieldsByTable.values()].flat().filter((row) => matchField(row, want) !== undefined), candidates: index.findFields(want) };
  }
  if (prefilter === "rowsWhere") {
    const [dataset, column, values] = args;
    return { accepted: rowsWhere(kb, dataset, column, values), candidates: index.rowsWhere(dataset, column, [...new Set(values)]) };
  }
  const [field] = args;
  return { accepted: [...kb.fieldsByTable.keys()].filter((table) => definesField(kb, table, field)), candidates: [...index.tablesWithField(field)] };
}

/** Fails at the first case for which `index`'s prefilter drops a row the TSV path accepts, naming the seed and the case. */
export function assertSupersets(index, kb, cases, seed) {
  const exercised = {};
  cases.forEach((one, i) => {
    const { accepted, candidates } = sides(index, kb, one);
    if (accepted.length) exercised[one.prefilter] = (exercised[one.prefilter] ?? 0) + 1;
    const dropped = lacking(accepted, candidates);
    assert.deepEqual(
      dropped.slice(0, 3),
      [],
      `seed ${seed}, case ${i}: ${one.prefilter}(${JSON.stringify(one.args)}) drops ${dropped.length} of the ${accepted.length} row(s) the TSV path accepts`,
    );
  });
  return exercised;
}
