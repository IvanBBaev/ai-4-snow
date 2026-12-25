// The entry pages of a build (KNW-10): INDEX (`index`), `overview`, `domains/*`, `scopes/*` and
// `glossary/*`. They are rendered together from one loaded build, written into its pages/ folder
// with their manifest entries, and served from there: by `kb pages build`, or on the first
// `kb page` that asks for one. Only pages whose source or content changed are rewritten; entry
// pages a new render no longer has are removed.

import { closeSync, readSync, rmSync } from "node:fs";
import path from "node:path";
import { pagePath } from "../paths.js";
import { unescapeTsv } from "../staging.js";
import { readTsv, type KnowledgeMeta, type Snapshot } from "../store.js";
import { closeKnowledge, openKnowledge } from "../index-db.js";
import { openRegular, readRegular } from "../regular.js";
import type { Knowledge } from "../view.js";
import { buildPages, type PageSource, type PagesBuild } from "./cache.js";
import {
  estimateTokens,
  MANIFEST_FORMAT,
  PageBudgetError,
  PageWriter,
  pagesDir,
  parsePage,
  readManifest,
  renderPage,
  storeManifest,
  TOKEN_BUDGETS,
  type ManifestEntry,
  type PageContext,
  type PageInput,
  type RenderedPage,
} from "./core.js";
import { capPages } from "./cap.js";
import { domainPages, domainIndexPages } from "./domain.js";
import { buildModel, domainCoreTables, FRAME_TOKENS, type EntryData, type EntryModel } from "./entry-model.js";
import { glossaryIndexPages, shardPages } from "./glossary.js";
import { indexPage, overviewPage } from "./overview.js";
import { scopeIndexPages, scopePages } from "./scope.js";

export const ENTRY_PAGE_ID_FORMS = "index, overview, domains/<domain>, scopes/<scope>, glossary/<shard> (a list may continue in <page>.tables[-<n>])";

const ENTRY_ID = /^(?:index|overview|(?:domains|scopes|glossary)\/[a-z0-9_][a-z0-9._-]*)$/;

/** True when `id` names an entry page (whether or not the build has it). */
export function isEntryPageId(id: string): boolean {
  return ENTRY_ID.test(id);
}

/** An entry page id (a trailing `.md` is allowed), canonical; undefined when it is not one. */
export function parseEntryPageId(text: string): string | undefined {
  const id = text.replace(/\.md$/, "");
  if (!isEntryPageId(id)) return undefined;
  try {
    pagePath(`${id}.md`);
  } catch {
    return undefined;
  }
  return id;
}

/**
 * Calls `each` with the cells of `columns` of every row of `<dataset>.tsv` in a build, reading the
 * file in chunks: a large dataset is never held in memory.
 */
function scanTsv(build: Snapshot, dataset: string, columns: readonly string[], each: (cells: string[]) => void): void {
  let fd: number;
  try {
    fd = openRegular(path.join(build.dir, `${dataset}.tsv`));
  } catch {
    return;
  }
  try {
    const buffer = Buffer.allocUnsafe(1 << 20);
    let rest = "";
    let at: number[] | undefined;
    const line = (text: string): void => {
      if (!text) return;
      const cells = text.split("\t");
      if (!at) {
        at = columns.map((name) => cells.indexOf(name));
        return;
      }
      each(at.map((i) => (i < 0 ? "" : unescapeTsv(cells[i] ?? ""))));
    };
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      // A chunk may end inside a UTF-8 sequence: decode up to the last newline only.
      const end = buffer.lastIndexOf(10, read - 1);
      if (end < 0) {
        rest += buffer.toString("latin1", 0, read);
        continue;
      }
      const text = Buffer.concat([Buffer.from(rest, "latin1"), buffer.subarray(0, end)]).toString("utf8");
      rest = buffer.toString("latin1", end + 1, read);
      for (const item of text.split("\n")) line(item);
    }
    line(Buffer.from(rest, "latin1").toString("utf8"));
  } finally {
    closeSync(fd);
  }
}

/** The datasets of one build the entry pages read, around `kb`: the build's knowledge (openKnowledge). */
export function entryData(source: Pick<PageSource, "instance" | "home" | "build">, meta: KnowledgeMeta, kb: Knowledge): EntryData {
  const { instance, home, build } = source;
  const read = (file: string): ReturnType<typeof readTsv> => readTsv(instance, file, home, build);
  return {
    kb,
    meta,
    profile: instance,
    scopes: read("scopes"),
    scriptIncludes: read("script_includes"),
    flows: read("flows"),
    restApis: read("rest_apis"),
    ...counts(build),
  };
}

/** Field counts per table and state choice counts, in one pass each over fields.tsv and choices.tsv. */
function counts(build: Snapshot): Pick<EntryData, "fieldCounts" | "stateChoices"> {
  const fieldCounts = new Map<string, { own: number; custom: number }>();
  scanTsv(build, "fields", ["table", "field"], ([table = "", field = ""]) => {
    let c = fieldCounts.get(table);
    if (!c) fieldCounts.set(table, (c = { own: 0, custom: 0 }));
    c.own++;
    if (field.startsWith("u_")) c.custom++;
  });
  const stateChoices = new Map<string, number>();
  scanTsv(build, "choices", ["table", "field"], ([table = "", field = ""]) => {
    if (field === "state") stateChoices.set(table, (stateChoices.get(table) ?? 0) + 1);
  });
  return { fieldCounts, stateChoices };
}

/**
 * A page over its hard cap (instance strings that escape to far more than their capped length)
 * cut at the soft target of its type, with a note: one odd value never costs the other pages.
 */
function renderCut(context: PageContext, input: PageInput): RenderedPage & { cut?: true } {
  try {
    return renderPage(context, input);
  } catch (error) {
    if (!(error instanceof PageBudgetError)) throw error;
  }
  const note = "This page was cut at its token cap. Look things up with `ai-4-snow kb find` instead.";
  const budget = TOKEN_BUDGETS[input.type].soft - FRAME_TOKENS - estimateTokens(note) - 2;
  const kept: string[] = [];
  let size = 0;
  for (const line of input.body.split("\n")) {
    size += estimateTokens(line) + 1;
    if (size > budget) break;
    kept.push(line);
  }
  return { ...renderPage(context, { ...input, body: [...kept, "", note].join("\n") }), cut: true };
}

/** Runs `work` on the entry model of a build, read through index.db when the build has one (B-602). */
export function withEntryModel<T>(source: Pick<PageSource, "instance" | "home" | "build">, meta: KnowledgeMeta, work: (model: EntryModel) => T): T {
  const kb = openKnowledge(source.instance, source.home, source.build);
  try {
    return work(buildModel(entryData(source, meta, kb)));
  } finally {
    closeKnowledge(kb);
  }
}

/** Every entry page of a model, rendered; a page over its hard cap is cut (renderCut). */
export function renderEntryPages(context: PageContext, model: EntryModel): Array<RenderedPage & { cut?: true }> {
  const shards = model.shards.map((shard) => shardPages(model, shard));
  const inputs = [
    indexPage(model),
    overviewPage(model),
    ...domainIndexPages(model),
    ...model.domains.flatMap((d) => domainPages(model, d)),
    ...scopeIndexPages(model),
    ...model.scopes.flatMap((s) => scopePages(model, s)),
    ...glossaryIndexPages(model, shards),
    ...shards.flatMap((s) => s.pages),
  ];
  return inputs.map((input) => renderCut(context, input));
}

/** The body of the cached entry page `id`, when its manifest entry, front-matter and content agree. */
function cachedBody(dir: string, entry: ManifestEntry | undefined, context: PageContext, id: string): string | undefined {
  if (!entry || typeof entry !== "object" || entry.path !== `${id}.md` || typeof entry.template !== "string") return undefined;
  let text: string;
  try {
    text = readRegular(path.join(dir, ...pagePath(entry.path).split("/")));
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
    f.template === entry.template &&
    f.source_hash === entry.source_hash &&
    f.content_hash === entry.content_hash &&
    page.contentHash === entry.content_hash;
  return agrees ? page.body : undefined;
}

export interface EntryBuild {
  /** Entry pages of the build. */
  pages: number;
  /** Pages written now (new or changed). */
  rendered: number;
  /** Pages that were cached already, unchanged. */
  cached: number;
  /** Pages over their hard token cap, cut at their soft target with a note. */
  oversized: number;
}

/**
 * Renders the entry pages of a build and writes the ones not cached unchanged; the manifest
 * keeps every other page and loses entry pages the render no longer has. Returns the counts
 * and the rendered pages.
 */
function writeEntryPages(source: PageSource, model: EntryModel): EntryBuild & { renderedPages: RenderedPage[] } {
  const { build, context } = source;
  const pages = renderEntryPages(context, model);
  const dir = pagesDir(build.dir);
  const before = readManifest(dir);
  const manifest = before?.build_id === context.buildId ? before.pages : {};
  const writer = new PageWriter(dir, context.buildId);
  const fresh: Record<string, ManifestEntry> = {};
  let cached = 0;
  for (const page of pages) {
    const entry = Object.hasOwn(manifest, page.id) ? manifest[page.id] : undefined;
    if (
      entry &&
      entry.source_hash === page.sourceHash &&
      entry.content_hash === page.contentHash &&
      entry.template === page.template &&
      cachedBody(dir, entry, context, page.id) !== undefined
    ) {
      fresh[page.id] = entry;
      cached++;
      continue;
    }
    writer.write(page);
  }
  Object.assign(fresh, writer.manifest().pages);
  // Read again right before replacing it: pages another process cached meanwhile stay.
  const latest = readManifest(dir);
  const kept: Record<string, ManifestEntry> = {};
  for (const [id, entry] of Object.entries(latest?.build_id === context.buildId ? latest.pages : {})) {
    if (!isEntryPageId(id)) kept[id] = entry;
    else if (!Object.hasOwn(fresh, id)) {
      try {
        rmSync(path.join(dir, ...pagePath(`${id}.md`).split("/")), { force: true });
      } catch {
        /* still open somewhere (Windows), or not a valid path; it is no longer in the manifest */
      }
    }
  }
  storeManifest(dir, { format: MANIFEST_FORMAT, build_id: context.buildId, pages: { ...kept, ...fresh } });
  capPages(dir, context.buildId, source.cacheMax);
  return { pages: pages.length, rendered: pages.length - cached, cached, oversized: pages.filter((p) => p.cut).length, renderedPages: pages };
}

export type EntryServed = { found: true; id: string; body: string; cached: boolean } | { found: false };

/** The entry page `id` of a build: from the cache, else rendered with every other entry page and cached. */
export function serveEntryPage(source: PageSource, meta: KnowledgeMeta, id: string): EntryServed {
  const { build, context } = source;
  const dir = pagesDir(build.dir);
  const cacheable = build.id !== "legacy";
  if (cacheable) {
    const manifest = readManifest(dir);
    const entry = manifest?.build_id === context.buildId && Object.hasOwn(manifest.pages, id) ? manifest.pages[id] : undefined;
    const hit = cachedBody(dir, entry, context, id);
    if (hit !== undefined) return { found: true, id, body: hit, cached: true };
  }
  const pages = withEntryModel(source, meta, (model): RenderedPage[] => {
    if (cacheable) {
      try {
        return writeEntryPages(source, model).renderedPages;
      } catch {
        /* a read-only, full or pruned build: the page is served uncached */
      }
    }
    return renderEntryPages(context, model);
  });
  const page = pages.find((p) => p.id === id);
  const body = page ? parsePage(page.text)?.body : undefined;
  return body === undefined ? { found: false } : { found: true, id, body, cached: false };
}

export interface CoreSetBuild extends PagesBuild {
  entryPages: EntryBuild;
}

/**
 * `kb pages build`, the core set (reviews/08 §7.2): the entry pages, then the cards of the table
 * set — `core`: the core tables of the domain packs; `all`: every table. The cards of custom
 * applications' tables stay lazy in the core set: on the B-309 snapshot they alone take minutes. Throws when the build cannot be written.
 */
export function buildCoreSet(source: PageSource, meta: KnowledgeMeta, set: "core" | "all"): CoreSetBuild {
  if (source.build.id === "legacy") throw new Error("a legacy knowledge layout has no build to cache pages in");
  return withEntryModel(source, meta, (model) => {
    const { renderedPages: _pages, ...entryPages } = writeEntryPages(source, model);
    const core = domainCoreTables(model);
    const tables = buildPages(source, set, { kb: model.data.kb, core: (name) => core.has(name) });
    return { ...tables, entryPages };
  });
}
