// Lazy cache of the script include, flow and integration pages (KNW-16 on top of KNW-09): a page
// is rendered from the build's datasets the first time it is asked for, written into the
// build's pages/ folder with its manifest entry, and read from there afterwards when its
// manifest entry, front-matter and content hash agree. An id that names the object by its
// sys_id only (or with another slug) is served under the object's canonical id. A page over its
// hard token cap is served as built and never cached, as serveRendered serves one (FIX-003).

import path from "node:path";
import { pagePath } from "../paths.js";
import { readRegular } from "../regular.js";
import { readTsv, type Row } from "../store.js";
import type { PageSource } from "./cache.js";
import {
  MANIFEST_FORMAT,
  PageBudgetError,
  PageWriter,
  pagesDir,
  parsePage,
  readManifest,
  renderPage,
  storeManifest,
  type Manifest,
  type ManifestEntry,
  type PageContext,
  type PageInput,
  type RenderedPage,
} from "./core.js";
import { capPages } from "./cap.js";
import { FLOW_TEMPLATE, flowPageInput } from "./flow.js";
import { INTEGRATION_TEMPLATE, inboundPageInput, integrationIndexInput, outboundPageInput } from "./integration.js";
import { objectPageId, objectStems, resolveStem, scopeFolder, sysIdOf, type ObjectKind, type ObjectPageRef } from "./objects.js";
import { scriptIncludePageInput, SI_TEMPLATE } from "./si.js";

/** `oversized`: the page is over its hard token cap (§3.2), so it is served as built and never cached. */
export type ObjectServed = { found: true; id: string; body: string; cached: boolean; oversized?: true } | { found: false; dataset: string };

const TEMPLATES: Readonly<Record<ObjectKind, string>> = {
  "script-include": SI_TEMPLATE,
  flow: FLOW_TEMPLATE,
  inbound: INTEGRATION_TEMPLATE,
  outbound: INTEGRATION_TEMPLATE,
  integrations: INTEGRATION_TEMPLATE,
};

/** The dataset that lists the objects of a kind. */
const DATASETS: Readonly<Record<ObjectKind, string>> = {
  "script-include": "script_includes",
  flow: "flows",
  inbound: "rest_apis",
  outbound: "rest_messages",
  integrations: "rest_apis",
};

/** The body of the cached page `id`, when its manifest entry, front-matter and content agree. */
function cachedBody(dir: string, manifest: Manifest | undefined, context: PageContext, id: string, template: string): string | undefined {
  const entry = manifest && Object.hasOwn(manifest.pages, id) ? manifest.pages[id] : undefined;
  if (!entry || typeof entry !== "object") return undefined;
  let relative: string;
  try {
    relative = pagePath(`${id}.md`);
  } catch {
    return undefined;
  }
  // The file is found from the id, never from the manifest.
  if (entry.path !== relative || entry.template !== template) return undefined;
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
    f.template === template &&
    f.content_hash === entry.content_hash &&
    page.contentHash === entry.content_hash;
  return agrees ? page.body : undefined;
}

function manifestOf(dir: string, buildId: string): Manifest | undefined {
  const manifest = readManifest(dir);
  return manifest?.build_id === buildId ? manifest : undefined;
}

/** Adds fresh entries to the manifest, read again right before it is replaced so other cached pages stay; then the cache is brought under its cap. */
function recordPages({ build, context: { buildId }, cacheMax }: PageSource, fresh: Record<string, ManifestEntry>): void {
  const dir = pagesDir(build.dir);
  const pages = manifestOf(dir, buildId)?.pages ?? {};
  storeManifest(dir, { format: MANIFEST_FORMAT, build_id: buildId, pages: { ...pages, ...fresh } });
  capPages(dir, buildId, cacheMax);
}

const by = (rows: Row[], key: string): Map<string, Row[]> => {
  const map = new Map<string, Row[]>();
  for (const row of rows) {
    const k = (row[key] ?? "").toLowerCase();
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
};

/** Object rows by sys_id, and their stems, for one folder of one kind. */
function stemsOf(
  kind: Exclude<ObjectKind, "integrations">,
  folder: string,
  rows: Row[],
  nameOf: (row: Row) => string,
): { rows: Map<string, Row>; stems: Map<string, string> } {
  const byId = new Map<string, Row>();
  for (const row of rows) {
    const id = sysIdOf(row.sys_id);
    if (id) byId.set(id, row);
  }
  const stems = objectStems(
    kind,
    folder,
    [...byId].map(([sysId, row]) => ({ name: nameOf(row), sysId })),
  );
  return { rows: byId, stems };
}

const siName = (row: Row): string => row.name || (row.api_name ?? "").split(".").pop() || "";
const plainName = (row: Row): string => row.name ?? "";

/** The input of the page `ref` names, from the build's datasets; undefined when no object matches. */
function objectInput(source: PageSource, ref: ObjectPageRef): PageInput | undefined {
  const read = (file: string): Row[] => readTsv(source.instance, file, source.home, source.build);
  const { context } = source;
  if (ref.kind === "integrations") {
    const apis = read("rest_apis");
    const messages = read("rest_messages");
    const inbound = stemsOf("inbound", "", apis, plainName).stems;
    const outbound = stemsOf("outbound", "", messages, plainName).stems;
    const resources = by(read("rest_resources"), "api");
    const functions = by(read("rest_functions"), "rest_message");
    const idOf = (kind: "inbound" | "outbound", stems: Map<string, string>, row: Row): string => {
      const stem = stems.get(sysIdOf(row.sys_id) ?? "");
      return stem ? objectPageId(kind, "", stem) : "";
    };
    return integrationIndexInput(context, {
      inbound: apis.map((row) => ({ row, id: idOf("inbound", inbound, row), resources: resources.get((row.sys_id ?? "").toLowerCase())?.length ?? 0 })),
      outbound: messages.map((row) => ({ row, id: idOf("outbound", outbound, row), functions: functions.get((row.sys_id ?? "").toLowerCase())?.length ?? 0 })),
    });
  }
  const scoped = ref.kind === "script-include" || ref.kind === "flow";
  const rows = read(DATASETS[ref.kind]).filter((row) => !scoped || scopeFolder(row.scope) === ref.folder);
  const named = stemsOf(ref.kind, ref.folder, rows, ref.kind === "script-include" ? siName : plainName);
  const sysId = resolveStem(ref, named.stems);
  const row = sysId ? named.rows.get(sysId) : undefined;
  const stem = sysId ? named.stems.get(sysId) : undefined;
  if (!sysId || !row || !stem) return undefined;
  const id = objectPageId(ref.kind, ref.folder, stem);
  const related = (file: string, key: string): Row[] => read(file).filter((r) => (r[key] ?? "").toLowerCase() === sysId);
  switch (ref.kind) {
    case "script-include":
      return scriptIncludePageInput(context, { id, row });
    case "flow":
      return flowPageInput(context, { id, row, triggers: related("flow_triggers", "flow") });
    case "inbound":
      return inboundPageInput(context, { id, api: row, resources: related("rest_resources", "api") });
    case "outbound":
      return outboundPageInput(context, { id, message: row, functions: related("rest_functions", "rest_message") });
  }
}

/**
 * The script include, flow or integration page `ref` of a build: from the cache, else rendered
 * and cached. `dataset` names the dataset that has no such object when none is found.
 */
export function serveObjectPage(source: PageSource, ref: ObjectPageRef): ObjectServed {
  const { build, context } = source;
  const dir = pagesDir(build.dir);
  const cacheable = build.id !== "legacy";
  const template = TEMPLATES[ref.kind];
  const manifest = cacheable ? manifestOf(dir, context.buildId) : undefined;
  const hit = cachedBody(dir, manifest, context, ref.id, template);
  if (hit !== undefined) return { found: true, id: ref.id, body: hit, cached: true };
  const input = objectInput(source, ref);
  if (!input) return { found: false, dataset: DATASETS[ref.kind] };
  if (input.id !== ref.id) {
    const canonical = cachedBody(dir, manifest, context, input.id, template);
    if (canonical !== undefined) return { found: true, id: input.id, body: canonical, cached: true };
  }
  let page: RenderedPage;
  try {
    page = renderPage(context, input);
  } catch (error) {
    if (!(error instanceof PageBudgetError)) throw error;
    return { found: true, id: input.id, body: input.body, cached: false, oversized: true };
  }
  if (cacheable) {
    try {
      const writer = new PageWriter(dir, context.buildId);
      writer.write(page);
      recordPages(source, writer.manifest().pages);
    } catch {
      /* a read-only, full or pruned build: the page is served uncached */
    }
  }
  return { found: true, id: page.id, body: parsePage(page.text)?.body ?? "", cached: false };
}
