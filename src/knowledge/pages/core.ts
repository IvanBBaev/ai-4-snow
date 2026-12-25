// Page core (reviews/08 §3.1, §3.2, §5.2, §6.4, §8.4): the front-matter, the instance tag, the
// sanitiser for instance strings, the token estimator, and the deterministic, atomic page
// writer with its manifest. Page templates (B-603 onwards) build on this.
//
// Determinism: UTF-8 without BOM, LF, no trailing spaces, exactly one final newline, no
// wall-clock values (generated_at is the build's capture time), code-point ordering, no
// absolute paths. Identity values come only from meta.json / instance.json, never from
// instance strings.

import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { KnowledgeError } from "../../errors.js";
import { removeTemp, retryFs } from "../../lock.js";
import { MASK_VERSION } from "../../mask/index.js";
import { looksLikeInstructions, UNTRUSTED_BANNER, visibleText } from "../../untrusted.js";
import type { InstanceIdentity, StaleReason } from "../identity.js";
import { pagePath, PathRegistry, type Part } from "../paths.js";
import { readRegular } from "../regular.js";
import type { KnowledgeMeta } from "../store.js";
import { byCodePoint } from "../view.js";

/** Page format version (front-matter `ai4snow_page`). */
export const PAGE_FORMAT = 1;
export const PAGES_DIR = "pages";
export const MANIFEST_FILE = "manifest.json";
export const MANIFEST_FORMAT = 1;

export type PageType =
  "index" | "overview" | "domain" | "scope" | "table" | "table-part" | "script-include" | "flow" | "integration" | "process" | "glossary" | "diagram";

/** §3.2: soft target and hard cap in estimated tokens. Above the hard cap a render fails. */
export const TOKEN_BUDGETS: Readonly<Record<PageType, { soft: number; hard: number }>> = {
  index: { soft: 800, hard: 1_200 },
  overview: { soft: 1_500, hard: 2_500 },
  domain: { soft: 2_000, hard: 3_500 },
  scope: { soft: 2_500, hard: 4_000 },
  table: { soft: 2_500, hard: 4_000 },
  "table-part": { soft: 3_000, hard: 4_000 },
  "script-include": { soft: 800, hard: 1_500 },
  flow: { soft: 800, hard: 1_500 },
  integration: { soft: 1_500, hard: 2_500 },
  process: { soft: 1_500, hard: 2_500 },
  glossary: { soft: 2_000, hard: 3_000 },
  diagram: { soft: 1_500, hard: 3_000 },
};

/** §3.2: `ceil(chars / 3.6)`, counting code points. */
export function estimateTokens(text: string): number {
  return Math.ceil([...text].length / 3.6);
}

// --- instance tag (§5.2) ---

export interface TagFields {
  instance: string;
  host: string;
  build: string;
  release: string;
  /** `no`, a B-312 reason, or `unknown` (a page body: staleness is never rendered into a build). */
  stale: "no" | "unknown" | StaleReason;
  /** Shown when the profile alias differs from the instance key. */
  profile?: string | undefined;
  /** Shown when the instance came from the default set with `use`. */
  source?: string | undefined;
  /** The domains the build was read in, `session` or `all` (B-340); `kb`'s tag line shows it. */
  domains?: string | undefined;
  /** The instance's data class and role in force (B-271); `kb`'s tag line shows them, a page body does not. */
  dataClass?: string | undefined;
  role?: string | undefined;
}

const tagValue = (value: string): string => value.replace(/[^\x21-\x7e]/g, "_") || "unknown";

/**
 * The instance tag: one ASCII line, first in every Markdown output and every page body.
 * Values cannot hold spaces or non-ASCII, so no value can add a field or a line.
 */
export function instanceTag(tag: TagFields): string {
  const parts = [
    `instance=${tagValue(tag.instance)}`,
    `host=${tagValue(tag.host)}`,
    `build=${tagValue(tag.build)}`,
    `release=${tagValue(tag.release)}`,
    `stale=${tagValue(tag.stale)}`,
  ];
  if (tag.profile !== undefined && tag.profile !== tag.instance) parts.push(`profile=${tagValue(tag.profile)}`);
  if (tag.source) parts.push(`source=${tagValue(tag.source)}`);
  if (tag.domains) parts.push(`domains=${tagValue(tag.domains)}`);
  if (tag.dataClass) parts.push(`class=${tagValue(tag.dataClass)}`);
  if (tag.role) parts.push(`role=${tagValue(tag.role)}`);
  return `[ai4snow] ${parts.join(" ")}`;
}

// --- sanitiser (§8.4, reusing B-214) ---

/** §8.4 caps on one free-text value: cards and parts. */
export const CARD_TEXT_MAX = 120;
export const PART_TEXT_MAX = 500;
const LINE_BREAK = /\r\n|[\r\n\t\u2028\u2029]/g;

/**
 * One instance string made safe for a page line or table cell: line breaks and tabs become a
 * visible `␤`, hidden and control characters become `\uXXXX` (B-214), Markdown-active
 * characters are escaped (`\`, `|`, backtick, and `<` as `&lt;`, so `<!--` cannot open a
 * comment), and the text is capped at `max` code points with `…`. No value can start a line,
 * so none can forge a tag line, front-matter or a heading.
 */
export function sanitize(value: string, max: number = CARD_TEXT_MAX): string {
  const points = [...value.replace(LINE_BREAK, "␤")];
  const capped = points.length > max ? `${points.slice(0, max).join("")}…` : points.join("");
  return visibleText(capped.replace(/[\\|`]/g, "\\$&").replace(/</g, "&lt;"));
}

// --- front-matter (§3.1) ---

/** The identity of the build a page is rendered from; only meta.json / instance.json fill it. */
export interface PageContext {
  instance: string;
  host: string;
  buildId: string;
  /** The capture time of the build, `YYYY-MM-DDTHH:MM:SSZ`; never render time. */
  generatedAt: string;
  release: string;
  /** Profile alias, shown in the tag when it differs from the instance key. */
  profile?: string | undefined;
  /**
   * Staleness is a property of the instance, not of a page (§6.2): a build's pages stay
   * `unknown`, and the CLI's tag (B-312) and STALE.md carry the live value.
   */
  stale?: TagFields["stale"] | undefined;
}

/** The page context of a build, from its meta.json and instance.json. */
export function pageContext(meta: KnowledgeMeta, identity?: InstanceIdentity): PageContext {
  const instance = identity?.key ?? meta.identity?.key ?? meta.instance;
  return {
    instance,
    host: identity?.host ?? meta.host,
    buildId: meta.buildId,
    generatedAt: captureTime(meta.discoveredAt),
    release: meta.release || "unknown",
    ...(meta.instance !== instance ? { profile: meta.instance } : {}),
  };
}

/** An ISO time at second precision, `2026-12-12T01:01:34Z`; the epoch when it does not parse. */
export function captureTime(iso: string): string {
  return new Date(Date.parse(iso) || 0).toISOString().replace(/\.\d+Z$/, "Z");
}

const YAML_PLAIN = /^[A-Za-z0-9_][A-Za-z0-9._/@+:-]*$/;
const YAML_AMBIGUOUS = /^(true|false|null|yes|no|on|off|y|n|~|[0-9.+-]+)$|:$/i;

/** A YAML scalar on one line: plain when unambiguous, else a JSON (= YAML double-quoted) string. */
function yamlScalar(value: string | number): string {
  if (typeof value === "number") return String(value);
  const clean = value.replace(/[^\x20-\x7e]/g, "_");
  return YAML_PLAIN.test(clean) && !YAML_AMBIGUOUS.test(clean) ? clean : JSON.stringify(clean);
}

/** Whether `text`, a page file or its start, is a page this tool wrote under the id `id`: its front matter says so (renderPage). */
export function isPageOf(text: string, id: string): boolean {
  const lines = text.split("\n", 4);
  return lines[0] === "---" && /^ai4snow_page: [0-9]+$/.test(lines[1] ?? "") && lines[3] === `page_id: ${yamlScalar(id)}`;
}

export interface PageInput {
  type: PageType;
  /** `<page_type>@<n>` of the template that rendered the page. */
  template: string;
  /** The page's path below pages/ without `.md`, e.g. `tables/incident`. */
  id: string;
  /** The canonical inputs of the page (§6.3); hashed with the template into source_hash. */
  source: unknown;
  /** Markdown body, without the tag line; instance strings in it went through sanitize(). */
  body: string;
  /** Owning scope, where applicable. */
  scope?: string | undefined;
  /** Part files that exist for this page. */
  parts?: readonly Part[] | undefined;
  /** AI prose state; stale AI text is never rendered (§7.4). */
  ai?: "none" | "current" | undefined;
}

export interface RenderedPage {
  id: string;
  /** Relative path below pages/, `/`-separated. */
  path: string;
  template: string;
  sourceHash: string;
  contentHash: string;
  text: string;
  tokens: number;
}

/** A page over the hard token cap of its type (§3.2): a generator bug, reported by renderPage. */
export class PageBudgetError extends Error {
  override name = "PageBudgetError";
}

/** JSON with object keys in code-point order at every depth; undefined members are dropped. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value)) ?? "null";
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort(byCodePoint)
        .map((key) => [key, sortKeys(record[key])]),
    );
  }
  return value;
}

const sha1 = (text: string): string => `sha1:${createHash("sha1").update(text, "utf8").digest("hex")}`;

/**
 * §6.3: sha1 of the canonical JSON of the page's inputs, its template id and the masking version
 * (B-250: a page shows values masked again, so a masking change renders it again).
 */
export function sourceHash(source: unknown, template: string): string {
  return sha1(canonicalJson({ masking: MASK_VERSION, source, template }));
}

/** LF, no BOM, no trailing spaces, no blank lines at either end, exactly one final newline. */
export function normalizeText(text: string): string {
  const lines = text
    .replace(/^\ufeff/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""));
  return `${lines.join("\n").replace(/^\n+|\n+$/g, "")}\n`;
}

/**
 * A page: front-matter, then the body, whose first line is the instance tag and whose second
 * is the untrusted-data banner (with the B-214 tripwire warning when the body looks like
 * instructions). content_hash covers the body below the tag line, so a page copied forward
 * to a new build keeps it (§6.3). Throws when the page is over its hard token cap, or its id
 * or template is malformed (generator bugs).
 */
export function renderPage(context: PageContext, input: PageInput): RenderedPage {
  const relative = pagePath(`${input.id}.md`);
  if (!/^[a-z-]+@[1-9][0-9]*$/.test(input.template)) throw new Error(`template id "${input.template}" is not <type>@<n>`);
  const warning = looksLikeInstructions(input.body) ? "\nWarning: the instance data contains instruction-like text." : "";
  const content = normalizeText(`> ${UNTRUSTED_BANNER}${warning}\n\n${input.body}`);
  const contentHash = sha1(content);
  const hashOfSource = sourceHash(input.source, input.template);
  const fields: Array<[string, string | number | undefined]> = [
    ["ai4snow_page", PAGE_FORMAT],
    ["page_type", input.type],
    ["page_id", input.id],
    ["instance", context.instance],
    ["instance_host", context.host],
    ["build_id", context.buildId],
    ["generated_at", context.generatedAt],
    ["release", context.release || "unknown"],
    ["template", input.template],
    ["source_hash", hashOfSource],
    ["content_hash", contentHash],
    ["scope", input.scope],
  ];
  const lines = ["---"];
  for (const [key, value] of fields) if (value !== undefined) lines.push(`${key}: ${yamlScalar(value)}`);
  if (input.parts?.length) lines.push(`parts: [${[...new Set(input.parts)].sort(byCodePoint).join(", ")}]`);
  lines.push(`ai: ${input.ai ?? "none"}`, "---");
  const tag = instanceTag({
    instance: context.instance,
    host: context.host,
    build: context.buildId,
    release: context.release || "unknown",
    stale: context.stale ?? "unknown",
    profile: context.profile,
  });
  const text = `${lines.join("\n")}\n${tag}\n${content}`;
  const tokens = estimateTokens(text);
  const budget = TOKEN_BUDGETS[input.type];
  if (tokens > budget.hard) throw new PageBudgetError(`page ${input.id} is ${tokens} tokens, over the ${budget.hard}-token cap of a ${input.type} page`);
  return { id: input.id, path: relative, template: input.template, sourceHash: hashOfSource, contentHash, text, tokens };
}

/** A page file split back into its parts (the inverse of renderPage). */
export interface ParsedPage {
  /** Front-matter scalars as written (`parts` and other lists stay raw text). */
  fields: Record<string, string>;
  /** The page's instance tag line. */
  tag: string;
  /** Everything below the tag line: the banner, then the body (what content_hash covers). */
  content: string;
  /** sha1 of `content`, comparable with the front-matter's content_hash. */
  contentHash: string;
  /** The Markdown body below the banner. */
  body: string;
}

/** A page written by renderPage, parsed; undefined when `text` is not one. */
export function parsePage(text: string): ParsedPage | undefined {
  const lines = text.split("\n");
  if (lines[0] !== "---") return undefined;
  const end = lines.indexOf("---", 1);
  if (end < 0) return undefined;
  const fields: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    const m = /^([a-z0-9_]+): (.*)$/.exec(line);
    if (!m) return undefined;
    const raw = m[2] ?? "";
    try {
      fields[m[1] ?? ""] = raw.startsWith('"') ? String(JSON.parse(raw)) : raw;
    } catch {
      return undefined;
    }
  }
  const tag = lines[end + 1] ?? "";
  if (!tag.startsWith("[ai4snow] ")) return undefined;
  const content = lines.slice(end + 2).join("\n");
  const split = content.indexOf("\n\n");
  if (!content.startsWith(`> ${UNTRUSTED_BANNER}`) || split < 0) return undefined;
  return { fields, tag, content, contentHash: sha1(content), body: content.slice(split + 2) };
}

/** The front-matter fields that name the build a page belongs to (§6.3: re-stamped when a page is copied forward). */
type StampField = "instance" | "instance_host" | "build_id" | "generated_at" | "release";

/**
 * A page of an earlier build, copied forward to the build of `context` (§6.3): the build
 * stamp in the front-matter and the instance tag line are rewritten; the content below the
 * tag, and so content_hash, stay byte for byte. Undefined when `text` is not an intact page.
 */
export function restampPage(text: string, context: PageContext): string | undefined {
  const page = parsePage(text);
  if (!page || page.fields.content_hash !== page.contentHash) return undefined;
  const values: Record<StampField, string> = {
    instance: context.instance,
    instance_host: context.host,
    build_id: context.buildId,
    generated_at: context.generatedAt,
    release: context.release || "unknown",
  };
  const lines = text.split("\n");
  const end = lines.indexOf("---", 1);
  for (let i = 1; i < end; i++) {
    const key = /^([a-z0-9_]+): /.exec(lines[i] ?? "")?.[1];
    if (key && Object.hasOwn(values, key)) lines[i] = `${key}: ${yamlScalar(values[key as keyof typeof values])}`;
  }
  lines[end + 1] = instanceTag({
    instance: context.instance,
    host: context.host,
    build: context.buildId,
    release: context.release || "unknown",
    stale: context.stale ?? "unknown",
    profile: context.profile,
  });
  return lines.join("\n");
}

// --- atomic, deterministic writer and manifest ---

export interface ManifestEntry {
  path: string;
  source_hash: string;
  content_hash: string;
  template: string;
}

export interface Manifest {
  format: number;
  build_id: string;
  /**
   * The masking version the pages were rendered with (B-250); storeManifest writes the current
   * one, and readManifest ignores a manifest of another, so its pages render again.
   */
  masking?: number;
  /** page_id → entry, page ids in code-point order. */
  pages: Record<string, ManifestEntry>;
}

/** Writes `text` to `file` atomically: a temp file in the same folder renamed over it (MoveFileEx on Windows). */
export function writeFileAtomic(file: string, text: string): void {
  const temp = `${file}.tmp-${process.pid}`;
  writeFileSync(temp, text, { encoding: "utf8", mode: 0o600 });
  try {
    retryFs(() => renameSync(temp, file));
  } catch (error) {
    removeTemp(temp);
    throw error;
  }
}

/** The pages folder of a build (knowledge/<instance>/builds/<build_id>/pages). */
export function pagesDir(buildDir: string): string {
  return path.join(buildDir, PAGES_DIR);
}

/**
 * Creates the pages folder `dir` and the folder of `relative` below it. Refuses a link in the place of one of
 * them (R-09, B-442); the folders above `dir` are not checked.
 */
function makeFolder(dir: string, relative = ""): void {
  let folder = dir;
  for (const name of ["", ...relative.split("/").slice(0, -1)]) {
    folder = path.join(folder, name);
    const stat = lstatSync(folder, { throwIfNoEntry: false });
    if (!stat) mkdirSync(folder, { recursive: true, mode: 0o700 });
    else if (!stat.isDirectory()) throw new KnowledgeError(`${folder} is not a folder of the build; pages are cached only in the build's own folder`);
  }
}

/**
 * Writes the pages of one build into its pages/ folder and keeps their manifest. Each page and
 * the manifest are written atomically; a name that collides with another one when case is
 * ignored throws (N5).
 */
export class PageWriter {
  private readonly registry = new PathRegistry();
  private readonly entries = new Map<string, ManifestEntry>();
  /** Bytes of the pages written since the last take(). */
  written = 0;

  constructor(
    readonly dir: string,
    readonly buildId: string,
  ) {
    this.registry.claim(MANIFEST_FILE);
  }

  /** Writes one page and returns its file. */
  write(page: RenderedPage): string {
    this.registry.claim(page.path);
    const file = path.join(this.dir, ...page.path.split("/"));
    makeFolder(this.dir, page.path);
    writeFileAtomic(file, page.text);
    this.written += Buffer.byteLength(page.text);
    this.entries.set(page.id, { path: page.path, source_hash: page.sourceHash, content_hash: page.contentHash, template: page.template });
    return file;
  }

  /** The manifest of the pages written so far. */
  manifest(): Manifest {
    const ids = [...this.entries.keys()].sort(byCodePoint);
    return {
      format: MANIFEST_FORMAT,
      build_id: this.buildId,
      masking: MASK_VERSION,
      pages: Object.fromEntries(ids.map((id) => [id, this.entries.get(id) as ManifestEntry])),
    };
  }

  /** The entries of the pages written since the last call, for a caller that records a large set in batches. */
  take(): Record<string, ManifestEntry> {
    const { pages } = this.manifest();
    this.entries.clear();
    this.written = 0;
    return pages;
  }

  /** Writes manifest.json atomically and returns it. */
  writeManifest(): Manifest {
    return storeManifest(this.dir, this.manifest());
  }
}

/** Writes `manifest` (page ids put in code-point order, the current masking version) to the pages folder `dir` atomically and returns it. */
export function storeManifest(dir: string, manifest: Manifest): Manifest {
  const ids = Object.keys(manifest.pages).sort(byCodePoint);
  const sorted: Manifest = {
    format: manifest.format,
    build_id: manifest.build_id,
    masking: MASK_VERSION,
    pages: Object.fromEntries(ids.map((id) => [id, manifest.pages[id] as ManifestEntry])),
  };
  makeFolder(dir);
  writeFileAtomic(path.join(dir, MANIFEST_FILE), `${JSON.stringify(sorted, null, 2)}\n`);
  return sorted;
}

/**
 * The manifest in a pages folder, or undefined when it is missing, not one this version reads, or
 * of pages rendered with another masking version (B-250): those render again.
 */
export function readManifest(dir: string): Manifest | undefined {
  try {
    const value = JSON.parse(readRegular(path.join(dir, MANIFEST_FILE))) as Partial<Manifest> | null;
    if (!value || value.format !== MANIFEST_FORMAT || typeof value.build_id !== "string" || value.masking !== MASK_VERSION) return undefined;
    if (typeof value.pages !== "object" || value.pages === null || Array.isArray(value.pages)) return undefined;
    return value as Manifest;
  } catch {
    return undefined;
  }
}
