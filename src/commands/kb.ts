import { profileHost, resolveInstanceName } from "../config.js";
import { classFields } from "../flags/add.js";
import { ConfigError, EXIT, KnowledgeError, UsageError } from "../errors.js";
import { stripAnsi, type KbRef } from "../output.js";
import { identityHint, kbFullEveryDays, kbMaxAgeWarning, knowledgeAgeDays, nextFullReadAt, staleAdvice, type Staleness } from "../knowledge/identity.js";
import { readConfirmed, withConfirmed } from "../knowledge/lineage.js";
import {
  domainScopeOf,
  knowledgeDir,
  metaHint,
  readCurrent,
  readIdentity,
  type CurrentKnowledge,
  type KnowledgeMeta,
  type Snapshot,
} from "../knowledge/store.js";
import { DEFAULT_MAX_HITS, grepKnowledge } from "../knowledge/grep.js";
import { find } from "../knowledge/find.js";
import { closeKnowledge, openKnowledge } from "../knowledge/index-db.js";
import { fieldView, loadKnowledge, search, tableView, type Knowledge } from "../knowledge/view.js";
import { instanceTag, pageContext, pagesDir } from "../knowledge/pages/core.js";
import { PAGE_ID_FORMS, parsePageId, partLabels, servePage, tablePageRef, type PageSource } from "../knowledge/pages/cache.js";
import { buildCoreSet, ENTRY_PAGE_ID_FORMS, parseEntryPageId, serveEntryPage } from "../knowledge/pages/entry.js";
import { serveObjectPage } from "../knowledge/pages/object-cache.js";
import { OBJECT_PAGE_ID_FORMS, parseObjectPageId } from "../knowledge/pages/objects.js";
import { missingPoliciesHint } from "../knowledge/pages/policies.js";
import { parsePartName, TABLE_PARTS } from "../knowledge/pages/table.js";
import { DIAGRAM_COMMANDS, diagramFlags, diagramPage, diagramView, isDiagramPageId } from "../knowledge/pages/diagram-views.js";
import { MASK_VERSION } from "../mask/index.js";
import { markdownBlock } from "../untrusted.js";
import { print, write, type Context, type Handler } from "../cli/context.js";
import { sameHost } from "../flags/build.js";
import { identityOutput, kbClass, metaFields, sessionDomainField, staleness } from "../cli/knowledge.js";
import { KB_SUBCOMMANDS, KB_USAGE } from "../cli/kb-usage.js";

/** Reads a build for one view, through index.db when it is usable (B-602), and closes it. */
function withKnowledge<T>(name: string, home: string, build: Snapshot, view: (kb: Knowledge) => T): T {
  const kb = openKnowledge(name, home, build);
  try {
    return view(kb);
  } finally {
    closeKnowledge(kb);
  }
}

/** Where the instance name came from: -i, AI4SNOW_INSTANCE, or the default set with `use`. */
function instanceSource(ctx: Context): "flag" | "env" | "default" {
  if (ctx.values.instance) return "flag";
  return ctx.deps.env.AI4SNOW_INSTANCE?.trim() ? "env" : "default";
}

/**
 * The §5.2 instance tag: one ASCII line first in every Markdown output, so an agent always
 * sees which instance and which build it is reading, and whether it is stale (B-312). Stale
 * knowledge gets a second line saying what to do.
 */
/** `ageDays`: how old the knowledge is, as information only; age never makes it stale (OD-16). */
function ageField(discoveredAt: string, now: number): { ageDays?: number } {
  const days = knowledgeAgeDays(discoveredAt, now);
  return days === undefined ? {} : { ageDays: days };
}

/** B-328: the full re-read interval, and when it ends for the current build. */
function fullReadFields(ctx: Context, meta: KnowledgeMeta): { fullEveryDays: number; nextFullReadAt?: string } {
  const fullEveryDays = kbFullEveryDays(ctx.deps.env);
  return { fullEveryDays, nextFullReadAt: nextFullReadAt(meta, fullEveryDays) };
}

/**
 * B-250: the warning for a build masked by an older version (none for a current one). `kb`
 * masks its values again before it shows them, but its files may still hold what the current
 * masking hides; a discover rewrites them.
 */
function maskingWarnings(name: string, meta: KnowledgeMeta): string[] {
  if (meta.masking !== undefined && meta.masking > MASK_VERSION) {
    return [`the knowledge of "${name}" was built by a newer ai-4-snow (masking ${meta.masking}, this one has ${MASK_VERSION}): update ai-4-snow`];
  }
  if (meta.masking === MASK_VERSION) return [];
  return [
    `the knowledge of "${name}" was built before the current masking of secrets (version ${MASK_VERSION}): kb masks its values again when it shows them, but its files may still hold secrets; rebuild it: ai-4-snow discover -i ${name}`,
  ];
}

function tagLine(ctx: Context, name: string, host: string, source: string, build: Snapshot | undefined, meta: KnowledgeMeta, stale: Staleness): string {
  const key = readIdentity(name, ctx.home, build)?.key ?? name;
  const inForce = kbClass(ctx, name);
  const tag = instanceTag({
    instance: key,
    host,
    build: meta.buildId || build?.id || "unknown",
    release: meta.release || "unknown",
    stale: stale ? stale.reason : "no",
    profile: name,
    source: source === "default" ? "default" : undefined,
    domains: domainScopeOf(meta),
    dataClass: inForce.dataClass,
    role: inForce.role,
  });
  const advice = stale ? `[ai4snow] ${staleAdvice(stale.reason, name).replace(/[^\x20-\x7e]/g, "_")}\n` : "";
  const masking = [...inForce.warnings, ...maskingWarnings(name, meta)].map((warning) => `[ai4snow] ${warning.replace(/[^\x20-\x7e]/g, "_")}\n`);
  return `${tag}\n${advice}${masking.join("")}`;
}
/** The listed subcommands that look nothing up: `status` and `path` take no argument, `pages` takes `build`. */
const KB_NO_LOOKUP: readonly string[] = ["status", "path", "pages"];

export const handler: Handler = (ctx) => {
  // Only a listed subcommand runs (B-316), before anything is read.
  if (!KB_SUBCOMMANDS.includes(ctx.args[0] ?? "")) throw new UsageError(`usage: ${KB_USAGE}`);
  const name = resolveInstanceName(ctx.values.instance, ctx.deps.env);
  const source = instanceSource(ctx);
  // The profile, not just the name: knowledge must belong to the host it points to (KNW-03).
  const host = profileHost(name, ctx.deps.env);
  // An old layout is read where it is: moving it is not a cache write, and kb may be auto-approved (R-09, B-442).
  // Resolved once, so a discover finishing meanwhile cannot mix two builds in one answer.
  const read = (): CurrentKnowledge | undefined => readCurrent(name, ctx.home, { migrate: false });
  const known = read();
  if (known?.build.id !== LEGACY) return answer(ctx, { name, source, host, known });
  // Another command may move the old layout into a build and delete its files while they are read (migrateFlat). It
  // publishes the build first, so an answer, or a "not found", counts only while the old layout is still the current one.
  let text = "";
  let outcome: () => number;
  try {
    const exit = answer({ ...ctx, io: { ...ctx.io, stdout: { write: (chunk) => (text += chunk) } } }, { name, source, host, known });
    outcome = () => exit;
  } catch (error) {
    outcome = () => {
      throw error;
    };
  }
  const now = read();
  if (now && now.build.id !== LEGACY) return answer(ctx, { name, source, host, known: now });
  if (text) write(ctx.io.stdout, text);
  return outcome();
};

/** The id of a snapshot of the old flat layout (Snapshot). */
const LEGACY = "legacy";

interface Reading {
  name: string;
  source: "flag" | "env" | "default";
  host: string;
  /** The build to answer from, with its meta; undefined when there is none. */
  known: CurrentKnowledge | undefined;
}

/** Answers a listed subcommand from one build. */
function answer(ctx: Context, { name, source, host, known }: Reading): number {
  const [sub = "", arg] = ctx.args;
  const usage = `usage: ${KB_USAGE}`;
  const build = known?.build;
  const meta = known?.meta;
  if (meta && sameHost(meta.host) !== host) {
    throw new ConfigError(`knowledge for ${name} belongs to host ${meta.host}, the profile now points to host ${host}`, `ai-4-snow discover -i ${name}`);
  }
  const kbRef = (key: string, snapshot: Snapshot, known: KnowledgeMeta): KbRef => ({
    instance: key,
    host,
    build_id: known.buildId || snapshot.id,
    release: known.release || "unknown",
    instanceSource: source,
    stale,
  });
  const sourceWarnings = source === "default" ? [`no -i given: "${name}" is the default instance; pass -i to be sure which instance you read`] : [];
  const stale = meta && build ? staleness(ctx, name, build, meta) : false;
  if (sub === "status") {
    const inForce = kbClass(ctx, name);
    if (!(meta && build)) {
      print(ctx, {
        v: 1,
        command: "kb status",
        ok: true,
        instance: name,
        status: "missing",
        ...classFields(inForce),
        hints: [`ai-4-snow discover -i ${name}`],
        ...(sourceWarnings.length || inForce.warnings.length ? { warnings: [...sourceWarnings, ...inForce.warnings] } : {}),
      });
      return EXIT.ok;
    }
    // Knowledge of an older version (meta v1, no instance.json) stays usable, with rebuild hints.
    const identity = readIdentity(name, ctx.home, build);
    const renamed = kbMaxAgeWarning(ctx.deps.env);
    const confirmed = readConfirmed(knowledgeDir(name, ctx.home), build.id);
    const hints = [
      ...(stale ? [staleAdvice(stale.reason, name)] : []),
      ...(meta.format < 2 ? [metaHint(name)] : []),
      ...(identity ? [] : [identityHint(name)]),
    ];
    print(ctx, {
      v: 1,
      command: "kb status",
      ok: true,
      kb: kbRef(identity?.key ?? name, build, meta),
      instance: name,
      status: "ready",
      ...classFields(inForce),
      dir: build.dir,
      discoveredAt: meta.discoveredAt,
      ...ageField(meta.discoveredAt, ctx.deps.now()),
      ...(confirmed ? { confirmedAt: confirmed.at } : {}),
      ...fullReadFields(ctx, withConfirmed(meta, confirmed)),
      build: meta.info.build,
      ...metaFields(meta),
      ...sessionDomainField(ctx, name, build, meta),
      counts: meta.counts,
      ...(identity ? { identity: identityOutput(identity) } : {}),
      warnings: [...sourceWarnings, ...(renamed ? [renamed] : []), ...inForce.warnings, ...maskingWarnings(name, meta), ...meta.warnings],
      ...(hints.length ? { hints } : {}),
    });
    return EXIT.ok;
  }
  const lookup = !KB_NO_LOOKUP.includes(sub) && arg;
  if (!(lookup || (sub === "path" && !arg) || (sub === "pages" && arg === "build"))) throw new UsageError(usage);
  if (!(meta && build)) throw new KnowledgeError(`no knowledge for "${name}" yet`, `ai-4-snow discover -i ${name}`);
  if (stale && stale.reason === "identity")
    throw new KnowledgeError(
      `the knowledge of "${name}" no longer matches the instance (ai-4-snow kb status -i ${name} shows what differs)`,
      staleAdvice("identity", name),
    );
  const identity = readIdentity(name, ctx.home, build);
  const pageSource: PageSource = { instance: name, home: ctx.home, build, context: pageContext(meta, identity) };
  const kbWarnings = [...sourceWarnings, ...kbClass(ctx, name).warnings, ...maskingWarnings(name, meta)];
  const warned = kbWarnings.length ? { warnings: kbWarnings } : {};
  if (sub === "path") {
    print(ctx, {
      v: 1,
      command: "kb path",
      ok: true,
      kb: kbRef(identity?.key ?? name, build, meta),
      instance: name,
      root: knowledgeDir(name, ctx.home),
      current: build.dir,
      pages: pagesDir(build.dir),
      ...warned,
    });
    return EXIT.ok;
  }
  if (sub === "pages") {
    if (build.id === LEGACY)
      throw new KnowledgeError(`the knowledge of "${name}" is in the layout of an older version, which keeps no pages`, `ai-4-snow discover -i ${name}`);
    const set = ctx.values.all ? "all" : "core";
    const built = buildCoreSet(pageSource, meta, set);
    print(ctx, {
      v: 1,
      command: "kb pages build",
      ok: true,
      kb: kbRef(identity?.key ?? name, build, meta),
      instance: name,
      set,
      ...built,
      dir: pagesDir(build.dir),
      ...warned,
    });
    return EXIT.ok;
  }
  if (!arg) throw new UsageError(usage);
  if (sub === "grep") {
    let pattern: RegExp;
    try {
      pattern = new RegExp(arg, "iu");
    } catch (error) {
      throw new UsageError(`invalid regular expression: ${(error as Error).message}`);
    }
    const max = ctx.values.max === undefined ? DEFAULT_MAX_HITS : Number(ctx.values.max);
    if (!Number.isInteger(max) || max < 1 || max > 1000) throw new UsageError("--max must be a whole number from 1 to 1000");
    const only = ctx.values.in
      ?.split(",")
      .map((item) => item.trim().replace(/\.tsv$/, ""))
      .filter(Boolean);
    let found: ReturnType<typeof grepKnowledge>;
    try {
      found = grepKnowledge(build, readIdentity(name, ctx.home, build)?.key ?? name, pattern, { max, instance: name, host, ...(only ? { in: only } : {}) });
    } catch (error) {
      if (error instanceof RangeError) throw new UsageError(error.message);
      throw error;
    }
    const lines = [`# grep /${arg}/i — ${found.hits.length + found.more} hit(s) in ${found.searched.length} dataset(s)`, ...found.hits];
    if (found.more) lines.push(`+${found.more} more (narrow the pattern, use --in, or raise --max)`);
    write(ctx.io.stdout, `${tagLine(ctx, name, host, source, build, meta, stale)}${markdownBlock(stripAnsi(lines.join("\n")))}`);
    return EXIT.ok;
  }
  const tag = (): string => tagLine(ctx, name, host, source, build, meta, stale);
  const diagram = DIAGRAM_COMMANDS.find((c) => c === sub);
  if (diagram) {
    const view = diagramView(pageSource, diagram, arg, { part: ctx.values.part, ...diagramFlags(ctx.values) });
    write(ctx.io.stdout, `${tag()}${markdownBlock(stripAnsi(view))}`);
    return EXIT.ok;
  }
  if (sub === "find") {
    const limit = ctx.values.limit === undefined ? 10 : Number(ctx.values.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new UsageError("--limit must be a whole number from 1 to 100");
    const kind = ctx.values.kind ?? "any";
    if (kind !== "table" && kind !== "field" && kind !== "any") throw new UsageError("--kind must be table, field or any");
    const hits = withKnowledge(name, ctx.home, build, (kb) => find(kb, arg, { limit, kind }, name));
    write(ctx.io.stdout, `${tag()}${markdownBlock(stripAnsi(hits))}`);
    return EXIT.ok;
  }
  if (sub === "field") {
    const dot = arg.lastIndexOf(".");
    if (dot <= 0 || dot === arg.length - 1) throw new UsageError("usage: kb field <table>.<field>  [-i name]");
    const view = withKnowledge(name, ctx.home, build, (kb) => fieldView(kb, arg.slice(0, dot), arg.slice(dot + 1)));
    if (!view)
      throw new KnowledgeError(`field "${arg}" not found in the knowledge of "${name}"`, `ai-4-snow kb find "${arg.slice(dot + 1)}" --kind field -i ${name}`);
    write(ctx.io.stdout, `${tag()}${markdownBlock(stripAnsi(view))}`);
    return EXIT.ok;
  }
  const partGiven = (sub === "table" || sub === "page") && ctx.values.part !== undefined;
  const wanted = partGiven ? parsePartName(ctx.values.part ?? "") : undefined;
  if (partGiven && !wanted) throw new UsageError(`--part takes ${TABLE_PARTS.join(", ")}, optionally with a part number (refs-in-2), not "${ctx.values.part}"`);
  if (sub === "table") {
    if (wanted && ctx.values.all) throw new UsageError("use either --part or --all");
    const notFound = (): KnowledgeError =>
      new KnowledgeError(`table "${arg}" not found in the knowledge of "${name}"`, `ai-4-snow kb search ${arg} -i ${name}`);
    let view: string | undefined;
    if (ctx.values.all) {
      view = withKnowledge(name, ctx.home, build, (kb) => tableView(kb, arg, { all: true }));
    } else {
      // The card and its parts are rendered on first use and then read from the build's page cache.
      const served = servePage(pageSource, tablePageRef(arg, wanted));
      if (!served.found && !served.table) throw notFound();
      if (!served.found) {
        const have = partLabels(served.pages);
        const missing = wanted?.part === "policies" && !have.some((label) => label.startsWith("policies")) ? missingPoliciesHint(meta, name) : undefined;
        const hint =
          missing ??
          (have.length
            ? `ai-4-snow kb table ${arg} --part <part> -i ${name}, where <part> is one of: ${have.join(", ")}`
            : `the card holds everything: ai-4-snow kb table ${arg} -i ${name}`);
        throw new KnowledgeError(`table "${arg}" has no part "${ctx.values.part}"`, hint);
      }
      view = served.body;
    }
    if (!view) throw notFound();
    write(ctx.io.stdout, `${tagLine(ctx, name, host, source, build, meta, stale)}${markdownBlock(stripAnsi(view))}`);
    return EXIT.ok;
  }
  if (sub === "page" && isDiagramPageId(arg)) {
    if (wanted) throw new UsageError("--part names a part of a table page; a diagram cluster is in its page id (diagrams/<scope>.erd-<n>)");
    write(ctx.io.stdout, `${tag()}${markdownBlock(stripAnsi(diagramPage(pageSource, arg)))}`);
    return EXIT.ok;
  }
  if (sub === "page") {
    const entryId = parseEntryPageId(arg);
    if (entryId !== undefined) {
      if (partGiven) throw new UsageError("--part reads a part of a table card; name a list's part in the page id (scopes/<scope>.tables)");
      const served = serveEntryPage(pageSource, meta, entryId);
      if (!served.found) throw new KnowledgeError(`page "${entryId}" not found in the knowledge of "${name}"`, `ai-4-snow kb page index -i ${name}`);
      write(ctx.io.stdout, `${tagLine(ctx, name, host, source, build, meta, stale)}${markdownBlock(stripAnsi(served.body))}`);
      return EXIT.ok;
    }
    const object = parseObjectPageId(arg);
    if (object) {
      if (wanted) throw new UsageError(`page "${object.id}" has no parts`);
      const served = serveObjectPage(pageSource, object);
      if (!served.found)
        throw new KnowledgeError(
          `page "${object.id}" not found in the knowledge of "${name}"`,
          `ai-4-snow kb grep "<name>" --in ${served.dataset} -i ${name}, then kb page with its sys_id`,
        );
      write(ctx.io.stdout, `${tagLine(ctx, name, host, source, build, meta, stale)}${markdownBlock(stripAnsi(served.body))}`);
      return EXIT.ok;
    }
    const given = parsePageId(arg);
    if (!given)
      throw new UsageError(
        `"${arg}" is not a page id; page ids are ${ENTRY_PAGE_ID_FORMS}, ${PAGE_ID_FORMS}, ${OBJECT_PAGE_ID_FORMS}`,
        `ai-4-snow kb page index -i ${name}`,
      );
    if (wanted && given.part) throw new UsageError("name the part either in the page id or with --part, not both");
    const ref = wanted ? parsePageId(`${given.id}.${ctx.values.part}`) : given;
    if (!ref)
      throw new UsageError(
        `"${arg}" with --part ${ctx.values.part} is not a page id; page ids are ${ENTRY_PAGE_ID_FORMS}, ${PAGE_ID_FORMS}, ${OBJECT_PAGE_ID_FORMS}`,
      );
    const served = servePage(pageSource, ref);
    if (!served.found) {
      if (!served.table) throw new KnowledgeError(`page "${ref.id}" not found in the knowledge of "${name}"`, `ai-4-snow kb find "<words>" -i ${name}`);
      throw new KnowledgeError(`page "${ref.id}" does not exist in the knowledge of "${name}"`, `the pages of this table: ${served.pages.join(", ")}`);
    }
    write(ctx.io.stdout, `${tagLine(ctx, name, host, source, build, meta, stale)}${markdownBlock(stripAnsi(served.body))}`);
    return EXIT.ok;
  }
  write(ctx.io.stdout, `${tagLine(ctx, name, host, source, build, meta, stale)}${markdownBlock(stripAnsi(search(loadKnowledge(name, ctx.home, build), arg)))}`);
  return EXIT.ok;
}
