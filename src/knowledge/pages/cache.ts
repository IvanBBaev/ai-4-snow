// Lazy page cache (reviews/08 §7.2, KNW-09). A page is rendered the first time it is asked
// for and written into the pages/ folder of the build it was rendered from, with its
// manifest entry (path, source_hash, content_hash, template); later calls read the file.
// A build is immutable, so a cached page stays valid for that build. A cached page is used
// only when its manifest entry, its front-matter (page id, instance, host, build, template)
// and the hash of its content all agree; anything else is rendered again. Writing the cache
// is best effort: a read-only or pruned build is served uncached.
//
// Page ids are the paths below pages/ without `.md`: `tables/<table>` (the card) and
// `tables/<table>.<part>[-<n>]` (N10). Diagram and state-model pages (B-608: `diagrams/…`,
// `processes/<table>--<field>`) are rendered by their modules and cached here with
// serveRendered(). Other page types join with their templates (B-605+).
//
// A new build starts with the table pages of the build before it (carryPages, §6.3, KNW-13): a
// page whose source_hash is unchanged is copied forward with its build stamp rewritten, and
// only the tables whose card inputs changed are rendered again. Other pages are left to be
// rendered when asked for.

import { rmSync } from "node:fs";
import path from "node:path";
import { domainNames } from "../domains.js";
import { pagePath } from "../paths.js";
import { RowIndex } from "../row-index.js";
import { domainNamesKept, isSeparatedBuild, readTsv, type Row, type Snapshot } from "../store.js";
import { closeKnowledge, IndexDb, openKnowledge } from "../index-db.js";
import { readRegular } from "../regular.js";
import { ancestry, byCodePoint, CODE_DATASETS, type Knowledge } from "../view.js";
import {
  MANIFEST_FORMAT,
  PageWriter,
  pagesDir,
  PageBudgetError,
  parsePage,
  readManifest,
  renderPage,
  restampPage,
  storeManifest,
  type Manifest,
  type ManifestEntry,
  type PageContext,
  type PageInput,
  type RenderedPage,
} from "./core.js";
import { capPages, PAGE_CACHE_MAX } from "./cap.js";
import { ERD_TEMPLATE } from "./mermaid-erd.js";
import { PROCESS_TEMPLATE } from "./process.js";
import { cardSourceHash, fileBase, renderTablePages, tableCard, TABLE_PART_TEMPLATE, TABLE_PARTS, TABLE_TEMPLATE, type TablePart } from "./table.js";

/** One build of one instance, and the identity its pages are rendered with. */
export interface PageSource {
  /** The profile name the knowledge is stored under. */
  instance: string;
  home?: string | undefined;
  build: Snapshot;
  context: PageContext;
  /** The size cap of the build's page cache in bytes: PAGE_CACHE_MAX; a test injects a small one. */
  cacheMax?: number | undefined;
}

/** A page id this version can render. */
export interface PageRef {
  /** Canonical id: `tables/incident`, `tables/incident.fields`, `tables/task.fields-2`. */
  id: string;
  /** The table's file-name base. */
  base: string;
  part?: TablePart;
  n: number;
  /** The exact table name asked for (`kb table`); without it the table is found by its file base. */
  table?: string;
}

export const PAGE_ID_FORMS =
  "tables/<table>, tables/<table>.<part>[-<n>], diagrams/<table>.inheritance, diagrams/<table>.table-erd, diagrams/<scope>.erd[-<n>], processes/<table>--<field>";

const PART_ALTERNATION = TABLE_PARTS.join("|");
const TABLE_ID = new RegExp(`^tables/([a-z0-9_][a-z0-9._-]*?)(?:\\.(${PART_ALTERNATION})(?:-([1-9][0-9]*))?)?$`);
const cardId = (base: string): string => `tables/${base}`;
const partId = (base: string, part: TablePart, n: number): string => `${cardId(base)}.${part}${n > 1 ? `-${n}` : ""}`;

/** A page id (a trailing `.md` is allowed) as a reference; undefined when this version renders no such page. */
export function parsePageId(text: string): PageRef | undefined {
  const m = TABLE_ID.exec(text.replace(/\.md$/, ""));
  if (!m?.[1]) return undefined;
  const base = m[1];
  const part = m[2] as TablePart | undefined;
  const n = m[3] ? Number(m[3]) : 1;
  const id = part ? partId(base, part, n) : cardId(base);
  try {
    pagePath(`${id}.md`);
  } catch {
    return undefined;
  }
  return { id, base, ...(part ? { part } : {}), n };
}

/** The card (or one part of it) of the table named exactly `table`. */
export function tablePageRef(table: string, wanted?: { part: TablePart; n: number }): PageRef {
  const base = fileBase(table);
  const id = wanted ? partId(base, wanted.part, wanted.n) : cardId(base);
  return { id, base, ...(wanted ? { part: wanted.part } : {}), n: wanted?.n ?? 1, table };
}

/** The part names (`fields`, `refs-in-2`) of a table's page ids, in card order. */
export function partLabels(ids: readonly string[]): string[] {
  return ids
    .map((id) => parsePageId(id))
    .filter((ref): ref is PageRef & { part: TablePart } => ref?.part !== undefined)
    .sort((a, b) => TABLE_PARTS.indexOf(a.part) - TABLE_PARTS.indexOf(b.part) || a.n - b.n)
    .map((ref) => (ref.n > 1 ? `${ref.part}-${ref.n}` : ref.part));
}

/** The table base and part of a page id, when it is a table page. */
function tableOf(id: string): { base: string; part: boolean } | undefined {
  const ref = parsePageId(id);
  return ref && ref.id === id ? { base: ref.base, part: ref.part !== undefined } : undefined;
}

/** The templates of the pages other modules render, by page-id folder. */
const RENDERED_TEMPLATES: ReadonlyArray<[string, string]> = [
  ["diagrams/", ERD_TEMPLATE],
  ["processes/", PROCESS_TEMPLATE],
];

const templateOf = (id: string): string | undefined => {
  const table = tableOf(id);
  if (!table) return RENDERED_TEMPLATES.find(([folder]) => id.startsWith(folder))?.[1];
  return table.part ? TABLE_PART_TEMPLATE : TABLE_TEMPLATE;
};

/** The manifest of a pages folder when it belongs to build `buildId`. */
function manifestOf(dir: string, buildId: string): Manifest | undefined {
  const manifest = readManifest(dir);
  return manifest?.build_id === buildId ? manifest : undefined;
}

/** The body of the cached page `id`, when its manifest entry, front-matter and content agree. */
function cachedBody(dir: string, manifest: Manifest | undefined, context: PageContext, id: string): string | undefined {
  const entry = manifest && Object.hasOwn(manifest.pages, id) ? manifest.pages[id] : undefined;
  if (!entry || typeof entry !== "object") return undefined;
  const expected = templateOf(id);
  let relative: string;
  try {
    relative = pagePath(`${id}.md`);
  } catch {
    return undefined;
  }
  // The file is found from the id, never from the manifest: a manifest cannot point elsewhere.
  if (entry.path !== relative || entry.template !== expected) return undefined;
  let text: string;
  try {
    text = readRegular(path.join(dir, ...relative.split("/")));
  } catch {
    return undefined;
  }
  const page = parsePage(text);
  const f = page?.fields;
  if (!page || !f) return undefined;
  const agrees =
    f.page_id === id &&
    f.instance === context.instance &&
    f.instance_host === context.host &&
    f.build_id === context.buildId &&
    f.template === expected &&
    f.content_hash === entry.content_hash &&
    page.contentHash === entry.content_hash;
  return agrees ? page.body : undefined;
}

/** The ids in `manifest` that are pages of the table with file base `base`, in code-point order. */
function pagesOf(manifest: Manifest | undefined, base: string): string[] {
  return Object.keys(manifest?.pages ?? {})
    .filter((id) => tableOf(id)?.base === base)
    .sort(byCodePoint);
}

/**
 * Records the freshly written pages of the tables `bases` in the manifest. The manifest is
 * read again right before it is replaced, so pages another process cached meanwhile stay; a
 * table's pages that the new render no longer has are dropped and their files removed. Then the
 * cache is brought under its cap.
 */
function recordPages({ build, context: { buildId }, cacheMax }: PageSource, bases: ReadonlySet<string>, fresh: Record<string, ManifestEntry>): void {
  const dir = pagesDir(build.dir);
  const pages: Record<string, ManifestEntry> = {};
  for (const [id, entry] of Object.entries(manifestOf(dir, buildId)?.pages ?? {})) {
    const table = tableOf(id);
    if (!table || !bases.has(table.base)) pages[id] = entry;
    else if (!Object.hasOwn(fresh, id)) {
      try {
        rmSync(path.join(dir, ...pagePath(`${id}.md`).split("/")), { force: true });
      } catch {
        /* still open somewhere (Windows); it is no longer in the manifest */
      }
    }
  }
  storeManifest(dir, { format: MANIFEST_FORMAT, build_id: buildId, pages: { ...pages, ...fresh } });
  capPages(dir, buildId, cacheMax);
}

/** A set of tables is recorded, and the cache capped, each time this share of the cap was written, so it passes the cap by little. */
const batchBytes = (source: PageSource): number => (source.cacheMax ?? PAGE_CACHE_MAX) / 8;

function groupBy(rows: Row[], key: (row: Row) => string): Map<string, Row[]> {
  const map = new Map<string, Row[]>();
  for (const row of rows) {
    const k = key(row);
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
}

/** Knowledge whose fields and choices are added one table chain at a time (fillChain). */
type ChainKnowledge = Knowledge & { fieldsByTable: Map<string, Row[]>; choices: Map<string, Row[]> };

/** The knowledge every card reads, without fields and choices: fillChain adds those per table chain. */
function sharedKnowledge(source: PageSource): ChainKnowledge {
  const { instance, home, build } = source;
  const read = (file: string): Row[] => readTsv(instance, file, home, build);
  const tables = new Map(read("tables").map((row) => [row.name ?? "", row]));
  const children = new Map<string, string[]>();
  for (const row of tables.values()) {
    if (!row.parent) continue;
    const list = children.get(row.parent);
    if (list) list.push(row.name ?? "");
    else children.set(row.parent, [row.name ?? ""]);
  }
  return {
    tables,
    views: groupBy(read("db_view_tables"), (row) => row.view ?? ""),
    fieldsByTable: new Map(),
    choices: new Map(),
    overrides: new Map(read("overrides").map((row) => [`${row.table}.${row.field}`, row])),
    relations: read("relations"),
    children,
    code: Object.fromEntries(CODE_DATASETS.map((dataset) => [dataset, read(dataset)])),
    domains: domainNames(read("domains"), domainNamesKept(instance, home, build)),
    separated: isSeparatedBuild(instance, home, build),
  };
}

/** The table with file base `base` (the exact `table` when given); undefined when there is none. */
function tableNamed(tables: ReadonlyMap<string, Row>, base: string, table?: string): string | undefined {
  const candidates = table !== undefined ? [table] : [base, ...(base.startsWith("_") ? [base.slice(1)] : [])];
  return (
    candidates.find((t) => tables.has(t) && fileBase(t) === base) ?? (table === undefined ? [...tables.keys()].find((t) => fileBase(t) === base) : undefined)
  );
}

/** Adds the fields and choices of `name`'s ancestry, read through their row indexes (B-313), unless `filled` has them. */
function fillChain(
  kb: ChainKnowledge,
  name: string,
  indexes: { fields?: RowIndex | undefined; choices?: RowIndex | undefined },
  filled = new Set<string>(),
): void {
  for (const table of ancestry(kb, name)) {
    if (filled.has(table)) continue;
    filled.add(table);
    const own = indexes.fields?.rows(table) ?? [];
    if (own.length) kb.fieldsByTable.set(table, own);
    for (const [key, rows] of groupBy(indexes.choices?.rows(table) ?? [], (row) => `${row.table}.${row.field}`)) kb.choices.set(key, rows);
  }
}

/** The fields and choices row indexes of a build; a legacy flat layout is not a build to add index files to. */
function rowIndexes(build: Snapshot): { fields?: RowIndex | undefined; choices?: RowIndex | undefined } {
  const persist = build.id !== "legacy";
  return { fields: RowIndex.open(build.dir, "fields", persist), choices: RowIndex.open(build.dir, "choices", persist) };
}

/**
 * The knowledge one table card needs, and the table's name: everything a card reads, with the
 * fields and choices of its ancestry only, read through their row indexes (B-313) instead of
 * whole. Undefined when no table has the file base `base`.
 */
export function cardKnowledge(source: PageSource, base: string, table?: string): { kb: Knowledge; name: string } | undefined {
  const kb = sharedKnowledge(source);
  const name = tableNamed(kb.tables, base, table);
  if (name === undefined) return undefined;
  fillChain(kb, name, rowIndexes(source.build));
  return { kb, name };
}

/**
 * Runs `use` on the knowledge of one table card: through the build's index.db when it is
 * usable (B-602; closed afterwards), else cardKnowledge's TSV reads. Both render the same card.
 */
function withCardKnowledge<T>(source: PageSource, base: string, table: string | undefined, use: (loaded: { kb: Knowledge; name: string } | undefined) => T): T {
  const db = IndexDb.open(source.build.dir);
  if (!db) return use(cardKnowledge(source, base, table));
  try {
    const kb = db.knowledge(domainNamesKept(source.instance, source.home, source.build), isSeparatedBuild(source.instance, source.home, source.build));
    const name = tableNamed(kb.tables, base, table);
    return use(name === undefined ? undefined : { kb, name });
  } finally {
    db.close();
  }
}

export type Served =
  /** `oversized`: the card is over its hard token cap (§3.2), so it is shown as built and never cached. */
  | { found: true; id: string; body: string; cached: boolean; oversized?: true }
  /** `table` false: no such table; true: the table has no such page, `pages` lists the ones it has. */
  | { found: false; table: boolean; pages: string[] };

/**
 * The page `ref` of a build: from the cache, else rendered (with every other page of its table)
 * and cached. A table card is rendered from the table's knowledge only (index.db, or cardKnowledge).
 */
export function servePage(source: PageSource, ref: PageRef): Served {
  const { build, context } = source;
  const dir = pagesDir(build.dir);
  const cacheable = build.id !== "legacy";
  // Only an exact table name maps to one page id; another spelling is looked up, never served from the cache.
  const manifest = cacheable && (ref.table === undefined || ref.table === ref.base) ? manifestOf(dir, context.buildId) : undefined;
  const hit = cachedBody(dir, manifest, context, ref.id);
  if (hit !== undefined) return { found: true, id: ref.id, body: hit, cached: true };
  // A card and its parts enter the manifest together: a cached card that lists no such part has none.
  const known = pagesOf(manifest, ref.base);
  if (ref.part && !known.includes(ref.id) && cachedBody(dir, manifest, context, cardId(ref.base)) !== undefined)
    return { found: false, table: true, pages: known };
  return withCardKnowledge(source, ref.base, ref.table, (loaded) => (loaded ? renderAndCache(source, ref, loaded) : { found: false, table: false, pages: [] }));
}

/** Renders the pages of `loaded.name`, caches them when it can, and serves `ref`. */
function renderAndCache(source: PageSource, ref: PageRef, loaded: { kb: Knowledge; name: string }): Served {
  const { build, context } = source;
  const dir = pagesDir(build.dir);
  const cacheable = build.id !== "legacy";
  let pages: RenderedPage[] | undefined;
  try {
    pages = renderTablePages(context, loaded.kb, loaded.name);
  } catch (error) {
    if (!(error instanceof PageBudgetError)) throw error;
    return unrendered(loaded.kb, loaded.name, ref);
  }
  if (!pages) return { found: false, table: false, pages: [] };
  if (cacheable) {
    try {
      const writer = new PageWriter(dir, context.buildId);
      for (const page of pages) writer.write(page);
      recordPages(source, new Set([ref.base]), writer.manifest().pages);
    } catch {
      /* a read-only, full or pruned build: the page is served uncached */
    }
  }
  const page = pages.find((p) => p.id === ref.id);
  const body = page ? parsePage(page.text)?.body : undefined;
  if (body === undefined) return { found: false, table: true, pages: pages.map((p) => p.id).sort(byCodePoint) };
  return { found: true, id: ref.id, body, cached: false };
}

/** A page of a card over its hard cap, straight from the card builder (not a page file, not cached). */
function unrendered(kb: Knowledge, name: string, ref: PageRef): Served {
  const card = tableCard(kb, name);
  if (!card) return { found: false, table: false, pages: [] };
  const body = ref.part ? card.parts.find((p) => p.part === ref.part && p.n === ref.n)?.body : card.body;
  if (body !== undefined) return { found: true, id: ref.id, body, cached: false, oversized: true };
  return { found: false, table: true, pages: [cardId(ref.base), ...card.parts.map((p) => partId(ref.base, p.part, p.n))].sort(byCodePoint) };
}

export interface PagesBuild {
  /** Tables in the set. */
  tables: number;
  /** Tables rendered now. */
  rendered: number;
  /** Tables whose pages were cached already. */
  cached: number;
  /** Page files of the set (cards and parts) in the cache afterwards. */
  pages: number;
  /** Tables whose card is over the hard token cap (§3.2): not cached; kb table still shows them. */
  oversized: number;
}

/** Tables of custom applications (`x_…` scoped, `u_…` global): buildPages' default `core` set. */
export const isCoreTable = (name: string): boolean => /^[xu]_/.test(name);

/**
 * Renders and caches the pages of every table in the set (`core`: `options.core`, by default
 * isCoreTable; `all`: every table) that are not cached yet; `options.kb` is the build's
 * knowledge when the caller opened it already (the caller closes it). Throws when the build
 * cannot be written.
 */
export function buildPages(source: PageSource, set: "core" | "all", options: { kb?: Knowledge; core?: (name: string) => boolean } = {}): PagesBuild {
  const { build, context } = source;
  if (build.id === "legacy") throw new Error("a legacy knowledge layout has no build to cache pages in");
  const dir = pagesDir(build.dir);
  const manifest = manifestOf(dir, context.buildId);
  if (options.kb) return buildSet(source, options.kb, set, manifest, options.core);
  const kb = openKnowledge(source.instance, source.home, build);
  try {
    return buildSet(source, kb, set, manifest, options.core);
  } finally {
    closeKnowledge(kb);
  }
}

function buildSet(
  source: PageSource,
  kb: Knowledge,
  set: "core" | "all",
  manifest: Manifest | undefined,
  core: (name: string) => boolean = isCoreTable,
): PagesBuild {
  const { context } = source;
  const dir = pagesDir(source.build.dir);
  const names = [...kb.tables.keys()].filter((name) => set === "all" || core(name)).sort(byCodePoint);
  const writer = new PageWriter(dir, context.buildId);
  let batch = new Set<string>();
  const bases = new Set<string>();
  const record = (): void => {
    if (batch.size) recordPages(source, batch, writer.take());
    batch = new Set();
  };
  let rendered = 0;
  let cached = 0;
  let oversized = 0;
  for (const name of names) {
    const base = fileBase(name);
    bases.add(base);
    if (cachedBody(dir, manifest, context, cardId(base)) !== undefined) {
      cached += 1;
      continue;
    }
    let pages: RenderedPage[];
    try {
      pages = renderTablePages(context, kb, name) ?? [];
    } catch (error) {
      if (!(error instanceof PageBudgetError)) throw error;
      oversized += 1;
      continue;
    }
    for (const page of pages) writer.write(page);
    batch.add(base);
    rendered += 1;
    if (writer.written >= batchBytes(source)) record();
  }
  record();
  const after = manifestOf(dir, context.buildId);
  const pages = Object.keys(after?.pages ?? {}).filter((id) => bases.has(tableOf(id)?.base ?? "")).length;
  return { tables: names.length, rendered, cached, pages, oversized };
}

export type ServedRendered =
  /** `oversized`: a page of the group is over its hard token cap; the group is served as built and not cached. */
  | { found: true; id: string; body: string; cached: boolean; oversized?: true }
  /** The object exists, but its group has no page `id`; `pages` lists the ones it has. */
  | { found: false; pages: string[] };

/**
 * A page that another module renders (diagrams, state models): from the cache, else `render()`
 * gives the inputs of every page of its group, which are rendered, written and recorded in the
 * manifest together. Undefined when render() finds no such object.
 */
export function serveRendered(source: PageSource, id: string, render: () => PageInput[] | undefined): ServedRendered | undefined {
  const { build, context } = source;
  const dir = pagesDir(build.dir);
  const cacheable = build.id !== "legacy";
  const manifest = cacheable ? manifestOf(dir, context.buildId) : undefined;
  const hit = cachedBody(dir, manifest, context, id);
  if (hit !== undefined) return { found: true, id, body: hit, cached: true };
  const inputs = render();
  if (!inputs) return undefined;
  const ids = inputs.map((p) => p.id).sort(byCodePoint);
  let pages: RenderedPage[];
  try {
    pages = inputs.map((input) => renderPage(context, input));
  } catch (error) {
    if (!(error instanceof PageBudgetError)) throw error;
    const body = inputs.find((p) => p.id === id)?.body;
    return body === undefined ? { found: false, pages: ids } : { found: true, id, body, cached: false, oversized: true };
  }
  if (cacheable) {
    try {
      const writer = new PageWriter(dir, context.buildId);
      for (const page of pages) writer.write(page);
      const fresh = writer.manifest().pages;
      storeManifest(dir, { format: MANIFEST_FORMAT, build_id: context.buildId, pages: { ...(manifestOf(dir, context.buildId)?.pages ?? {}), ...fresh } });
      capPages(dir, context.buildId, source.cacheMax);
    } catch {
      /* a read-only, full or pruned build: the page is served uncached */
    }
  }
  const page = pages.find((p) => p.id === id);
  const body = page ? parsePage(page.text)?.body : undefined;
  return body === undefined ? { found: false, pages: ids } : { found: true, id, body, cached: false };
}

/** What carryPages did with the pages of the previous build, by page id. */
export interface CarriedPages {
  /** Copied forward unchanged, with the new build stamp. */
  copied: string[];
  /** Rendered again: their inputs changed, or they are new pages of a table that was cached. */
  rendered: string[];
  /**
   * Not carried: their table is gone, its card is over the hard cap, the page no longer exists,
   * or it is not a table page (diagrams, state models, script include, flow and integration
   * pages): those are rendered again when asked for.
   */
  dropped: string[];
}

/**
 * Starts the page cache of build `next` from the pages cached in `previous` (§6.3, KNW-13).
 * For each table with cached pages, its card's new source_hash is computed without rendering:
 * when it is unchanged, every page of the table is copied forward (its parts' inputs are part
 * of the card's); otherwise the table is rendered, and each page whose own source_hash is
 * unchanged is still copied rather than rewritten. Copied pages differ from the previous build
 * in their build stamp only. Undefined when `previous` has no cached pages. Throws when `next`
 * cannot be written.
 */
export function carryPages(previous: PageSource, next: PageSource): CarriedPages | undefined {
  if (previous.build.id === "legacy" || next.build.id === "legacy") return undefined;
  const fromDir = pagesDir(previous.build.dir);
  const old = manifestOf(fromDir, previous.context.buildId);
  if (!old || !Object.keys(old.pages).length) return undefined;
  const result: CarriedPages = { copied: [], rendered: [], dropped: [] };
  const byBase = new Map<string, string[]>();
  for (const id of Object.keys(old.pages).sort(byCodePoint)) {
    const table = tableOf(id);
    if (!table) {
      result.dropped.push(id);
      continue;
    }
    const list = byBase.get(table.base);
    if (list) list.push(id);
    else byBase.set(table.base, [id]);
  }
  /** The previous page `id` re-stamped for `next`, when its file is intact and agrees with its manifest entry. */
  const restamped = (id: string): RenderedPage | undefined => {
    const entry = old.pages[id];
    const expected = templateOf(id);
    if (!entry || entry.path !== pagePath(`${id}.md`) || entry.template !== expected) return undefined;
    let text: string;
    try {
      text = readRegular(path.join(fromDir, ...entry.path.split("/")));
    } catch {
      return undefined;
    }
    const fields = parsePage(text)?.fields;
    if (fields?.page_id !== id || fields.content_hash !== entry.content_hash || fields.source_hash !== entry.source_hash) return undefined;
    const copy = restampPage(text, next.context);
    return copy === undefined
      ? undefined
      : { id, path: entry.path, template: entry.template, sourceHash: entry.source_hash, contentHash: entry.content_hash, text: copy, tokens: 0 };
  };

  // Through the new build's index.db when it is usable (B-602), else its TSVs, one table chain at a time.
  const db = IndexDb.open(next.build.dir);
  const chains = db ? undefined : sharedKnowledge(next);
  const kb =
    db?.knowledge(domainNamesKept(next.instance, next.home, next.build), isSeparatedBuild(next.instance, next.home, next.build)) ?? (chains as ChainKnowledge);
  const indexes = db ? {} : rowIndexes(next.build);
  const filled = new Set<string>();
  try {
    const writer = new PageWriter(pagesDir(next.build.dir), next.context.buildId);
    let batch = new Set<string>();
    const record = (): void => {
      if (batch.size) recordPages(next, batch, writer.take());
      batch = new Set();
    };
    for (const [base, ids] of byBase) {
      if (writer.written >= batchBytes(next)) record();
      const name = tableNamed(kb.tables, base);
      if (name === undefined) {
        result.dropped.push(...ids);
        continue;
      }
      if (chains) fillChain(chains, name, indexes, filled);
      const card = cardId(base);
      if (ids.includes(card) && old.pages[card]?.source_hash === cardSourceHash(kb, name)) {
        const copies = ids.map(restamped);
        if (copies.every((page) => page !== undefined)) {
          for (const page of copies as RenderedPage[]) writer.write(page);
          result.copied.push(...ids);
          batch.add(base);
          continue;
        }
      }
      let pages: RenderedPage[];
      try {
        pages = renderTablePages(next.context, kb, name) ?? [];
      } catch (error) {
        if (!(error instanceof PageBudgetError)) throw error;
        result.dropped.push(...ids);
        continue;
      }
      for (const page of pages) {
        const copy = old.pages[page.id]?.source_hash === page.sourceHash ? restamped(page.id) : undefined;
        writer.write(copy ?? page);
        (copy ? result.copied : result.rendered).push(page.id);
      }
      const fresh = new Set(pages.map((page) => page.id));
      result.dropped.push(...ids.filter((id) => !fresh.has(id)));
      batch.add(base);
    }
    record();
    return result;
  } finally {
    db?.close();
  }
}
