// Knowledge benchmark on the synthetic snapshot (B-309). Not part of `npm run check`.
//   npm run bench [-- --seed 1 --scale 1 --runs 5 --dir .bench --keep]
// Prints one JSON document with the timings. kb table, kb find, the access layer and the page
// cache are timed twice when the build has index.db (B-602): through it ("sqlite") and with it moved aside
// ("tsv"), with the speed-up. The budgets of docs/analysis/06-operations-and-quality.md §6
// (which assume index.db) are reported next to the numbers; timings depend on the machine, so
// the exit code is 0 whatever they are.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { values } = parseArgs({
  options: {
    seed: { type: "string", default: "1" },
    scale: { type: "string", default: "1" },
    runs: { type: "string", default: "5" },
    dir: { type: "string", default: path.join(root, ".bench") },
    keep: { type: "boolean", default: false },
  },
});
const seed = Number(values.seed);
const scale = Number(values.scale);
const runs = Math.max(1, Number(values.runs));
const instance = "synthetic";
const home = path.resolve(values.dir, `run-${process.pid}`);
const { dataHome, instancesDir } = await import(path.join(root, "build", "config.js"));
const { HOST } = await import(path.join(root, "scripts", "gen-snapshot.mjs"));
const { pagesDir } = await import(path.join(root, "build", "knowledge", "pages", "core.js"));
// AI4SNOW_HOME is the config root; the knowledge lives in its data folder (B-104).
const env = { AI4SNOW_HOME: home };
const data = dataHome(env);

// schemaLookupMs: one table's fields through fields.idx.json (reviews/07 SAN-15).
// lazyRenderMs / lazyRenderTsvMs / cachedPageMs: one table card rendered into the page cache
// with index.db and on the TSV path, and read back from it (reviews/08 §7.2, KNW-09); in
// process, without the CLI's start-up.
// coreSetMs / coreSetTsvMs: `kb pages build`, the core set, with index.db and on the TSV path (KNW-10).
const BUDGETS = {
  kbTableMs: 100,
  kbSearchMs: 300,
  peakRssMb: 300,
  schemaLookupMs: 1,
  lazyRenderMs: 100,
  lazyRenderTsvMs: 1000,
  cachedPageMs: 20,
  coreSetMs: 15_000,
  coreSetTsvMs: 30_000,
};
const TABLES = ["incident", "x_acme_payroll_case_payroll_tax_region_eu_de"];
const SCHEMA_TABLES = ["task", "incident", "problem", "change_request", "sys_user", "cmdb_ci", "x_acme_payroll_case_payroll_tax_region_eu_de"];
const TERMS = ["status", "acme"];
const FINDS = ["status", "payroll case", "incident"];

function op(...args) {
  return opRuns(runs, ...args);
}

function opRuns(n, ...args) {
  const child = spawnSync(process.execPath, [path.join(root, "test", "bench", "op.mjs"), data, instance, String(n), ...args.map(String)], {
    encoding: "utf8",
    maxBuffer: 1 << 24,
  });
  if (child.status !== 0) throw new Error(`bench op ${args.join(" ")} failed:\n${child.stderr}`);
  return JSON.parse(child.stdout);
}

function cli(...args) {
  const times = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    const child = spawnSync(process.execPath, [path.join(root, "build", "bin.js"), ...args, "-i", instance], {
      encoding: "utf8",
      maxBuffer: 1 << 24,
      env: { ...process.env, ...env },
    });
    times.push(performance.now() - started);
    if (child.status !== 0) throw new Error(`ai-4-snow ${args.join(" ")} exited ${child.status}:\n${child.stdout}${child.stderr}`);
  }
  return times;
}

const round = (ms) => Math.round(ms * 10) / 10;
function stats(times, extra = {}) {
  const sorted = [...times].sort((a, b) => a - b);
  return { runs: times.length, medianMs: round(sorted[(sorted.length - 1) >> 1]), minMs: round(sorted[0]), maxMs: round(sorted[sorted.length - 1]), ...extra };
}
const budget = (median, budgetMs) => ({ budgetMs, withinBudget: median <= budgetMs });

function dirBytes(dir) {
  let bytes = 0;
  for (const name of readdirSync(dir, { recursive: true })) {
    const stat = statSync(path.join(dir, name));
    if (stat.isFile()) bytes += stat.size;
  }
  return bytes;
}

/** `kb` reads the profile and refuses knowledge of another host (B-302): a profile for the snapshot's host. */
function writeProfile() {
  const dir = instancesDir(env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Never signed in to: kb reads local files only; the host is a reserved .invalid name.
  writeFileSync(path.join(dir, `${instance}.env`), `SN_INSTANCE=${HOST}\nSN_USER=bench\nSN_PASSWORD=unused\nSN_PROTECTED=false\nSN_CUSTOM_DOMAIN=true\n`, {
    mode: 0o600,
  });
}

mkdirSync(home, { recursive: true });
try {
  writeProfile();
  const results = {};
  const written = op("write", seed, scale);
  results.generate = stats(written.generateMs);
  results.writeKnowledge = stats(written.writeMs, { maxRssMb: written.maxRssMb });
  if (written.indexMs) results["index.db build"] = stats(written.indexMs);
  const build = path.join(data, "knowledge", instance, "builds", readdirSync(path.join(data, "knowledge", instance, "builds"))[0]);
  const indexDb = path.join(build, "index.db");
  const backends = existsSync(indexDb) ? ["sqlite", "tsv"] : ["tsv"];
  const loaded = op("load");
  results.loadKnowledge = stats(loaded.loadMs, { maxRssMb: loaded.maxRssMb });

  // One measurement per backend; "tsv" with index.db moved aside.
  const perBackend = {};
  const add = (name, backend, result) => ((perBackend[name] ??= {})[backend] = result);
  for (const backend of backends) {
    if (backend === "tsv" && backends.length > 1) renameSync(indexDb, `${indexDb}.aside`);
    try {
      for (const table of TABLES) {
        const inProcess = op("table", table);
        add(
          `kb table ${table}`,
          backend,
          stats(inProcess.totalMs, { viewMedianMs: stats(inProcess.viewMs).medianMs, chars: inProcess.chars, maxRssMb: inProcess.maxRssMb }),
        );
        // The first run renders the card into the page cache, the others read it (B-604).
        rmSync(pagesDir(build), { recursive: true, force: true });
        const command = stats(cli("kb", "table", table));
        add(`cli kb table ${table}`, backend, { ...command, ...budget(command.medianMs, BUDGETS.kbTableMs) });
        const page = op("page", table);
        const lazy = stats(page.lazyMs, { maxRssMb: page.maxRssMb });
        const cached = stats(page.cachedMs);
        add(`page lazy render ${table}`, backend, { ...lazy, ...budget(lazy.medianMs, backend === "sqlite" ? BUDGETS.lazyRenderMs : BUDGETS.lazyRenderTsvMs) });
        add(`page cached ${table}`, backend, { ...cached, ...budget(cached.medianMs, BUDGETS.cachedPageMs) });
      }
      for (const words of FINDS) {
        const inProcess = op("find", words);
        add(
          `kb find ${words}`,
          backend,
          stats(inProcess.totalMs, { viewMedianMs: stats(inProcess.viewMs).medianMs, chars: inProcess.chars, maxRssMb: inProcess.maxRssMb }),
        );
        add(`cli kb find ${words}`, backend, stats(cli("kb", "find", words)));
      }
      const schema = op("schema", SCHEMA_TABLES.join(","));
      const lookup = stats(schema.lookupMs);
      add("schema open", backend, stats(schema.openMs, { maxRssMb: schema.maxRssMb }));
      add("schema first lookup", backend, stats(schema.firstLookupMs));
      add("schema table lookup", backend, { ...lookup, ...budget(lookup.medianMs, BUDGETS.schemaLookupMs) });
      for (const set of ["core", "all"]) {
        // One run each: the core set (entry pages and the domain packs' core cards, reviews/08 §7.2:
        // ≤ 15 s with index.db, ≤ 30 s on the TSV path); --all also renders every table (≤ 90 s).
        const built = opRuns(1, "pages", set);
        const timing = stats(built.buildMs, {
          tables: built.tables,
          pages: built.pages,
          entryPages: built.entryPages?.pages,
          oversized: built.oversized,
          maxRssMb: built.maxRssMb,
        });
        add(
          `kb pages build ${set}`,
          backend,
          set === "core" ? { ...timing, ...budget(timing.medianMs, backend === "sqlite" ? BUDGETS.coreSetMs : BUDGETS.coreSetTsvMs) } : timing,
        );
      }
    } finally {
      if (backend === "tsv" && backends.length > 1) renameSync(`${indexDb}.aside`, indexDb);
    }
  }
  for (const [name, byBackend] of Object.entries(perBackend)) {
    const { sqlite, tsv } = byBackend;
    results[name] = sqlite && tsv ? { sqlite, tsv, speedup: Math.round((tsv.medianMs / Math.max(sqlite.medianMs, 0.001)) * 10) / 10 } : byBackend;
  }
  // kb search matches substrings: it reads the TSV files on both.
  for (const term of TERMS) {
    const inProcess = op("search", term);
    results[`kb search ${term}`] = stats(inProcess.totalMs, {
      viewMedianMs: stats(inProcess.viewMs).medianMs,
      chars: inProcess.chars,
      maxRssMb: inProcess.maxRssMb,
    });
    const command = stats(cli("kb", "search", term));
    results[`cli kb search ${term}`] = { ...command, ...budget(command.medianMs, BUDGETS.kbSearchMs) };
  }
  const schema = op("schema", SCHEMA_TABLES.join(","));
  results["schema fields index build"] = stats(schema.indexBuildMs);
  const rss = (r) => Math.max(r.maxRssMb ?? 0, r.sqlite?.maxRssMb ?? 0, r.tsv?.maxRssMb ?? 0);
  const peakRssMb = Math.max(...Object.values(results).map(rss));
  console.log(
    JSON.stringify(
      {
        v: 1,
        command: "bench",
        snapshot: {
          seed,
          scale,
          counts: written.counts,
          bytes: dirBytes(path.join(data, "knowledge", instance)),
          indexDbBytes: existsSync(indexDb) ? statSync(indexDb).size : 0,
        },
        backends,
        env: { node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model ?? "", cpus: os.cpus().length },
        budgets: { ...BUDGETS, enforced: false, source: "docs/analysis/06-operations-and-quality.md §6 (with index.db; kb search reads the TSV files)" },
        peakRssMb,
        withinPeakRss: peakRssMb <= BUDGETS.peakRssMb,
        results,
        skipped: {
          ...(backends.includes("sqlite") ? {} : { sqlite: "no index.db: node:sqlite is not usable in this Node" }),
        },
        dir: values.keep ? home : undefined,
      },
      null,
      2,
    ),
  );
} finally {
  if (!values.keep) rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
