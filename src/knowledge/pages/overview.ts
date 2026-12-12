// The entry point of an instance's pages (INDEX v2, reviews/08 §3.10) and the instance overview
// (§3.3). The INDEX only points: a lookup recipe, the staleness rule, the entry pages and the
// datasets. Neither page names the user who ran discover (G11).

import { byCodePoint } from "../view.js";
import { captureTime, type PageInput } from "./core.js";
import { capped, ident, text, type EntryModel } from "./entry-model.js";

export const INDEX_TEMPLATE = "index@1";
export const OVERVIEW_TEMPLATE = "overview@1";

const DOMAIN_ROWS = 15;
const TOP_APPS = 15;

export function indexPage(model: EntryModel): PageInput {
  const { meta, profile } = model.data;
  const p = ident(profile);
  const custom = model.scopes.filter((s) => s.custom).length;
  const counts = Object.entries(meta.counts).sort((a, b) => byCodePoint(a[0], b[0]));
  const body = [
    `# Knowledge of ${p} — start here`,
    "",
    `1. Find the table: \`ai-4-snow kb find "<words>" -i ${p}\``,
    `2. Read its card: \`ai-4-snow kb table <table> -i ${p}\``,
    `3. Read any page below by its id: \`ai-4-snow kb page <page_id> -i ${p}\``,
    "",
    "Every kb answer starts with the instance tag. When it says `stale=` other than `no`, or a",
    "`STALE.md` sits in the instance folder (next to `current.txt`), this build no longer matches",
    "the instance: read STALE.md first and verify critical fields live.",
    "",
    "## Pages",
    "| page_id | what |",
    "|---|---|",
    "| overview | the instance at a glance: size, code, domains, custom applications |",
    `| domains/index | ${model.domains.length} domains: curated packs, custom vendors, global customisations |`,
    `| scopes/index | ${model.scopes.length} applications (scopes) by vendor class |`,
    `| scopes/index-custom | the ${custom} custom applications |`,
    "| scopes/global | the global namespace and its global applications |",
    `| glossary/index | ${model.shards.length} glossary shards: labels to technical names, shared labels flagged |`,
    "| tables/<table> | one table card (also `kb table <table>`) |",
    "",
    "## Datasets of this build",
    "INDEX.md in the build folder lists their columns. Metadata only; no script bodies.",
    "| file | rows |",
    "|---|---|",
    ...counts.map(([file, rows]) => `| ${ident(file)}.tsv | ${rows} |`),
    "",
    `Read this instance only through \`ai-4-snow kb … -i ${p}\`. Never search outside this folder`,
    `and never across instance folders; \`ai-4-snow kb path -i ${p}\` names them.`,
  ];
  return {
    type: "index",
    template: INDEX_TEMPLATE,
    id: "index",
    source: { profile, counts, domains: model.domains.length, scopes: model.scopes.length, custom, shards: model.shards.length },
    body: body.join("\n"),
  };
}

export function overviewPage(model: EntryModel): PageInput {
  const { meta, profile } = model.data;
  const p = ident(profile);
  const c = (key: string): number => meta.counts[key] ?? 0;
  const ds = meta.domainSeparated === null ? "unknown" : meta.domainSeparated ? "yes" : "no";
  const domains = model.domains
    .slice(0, DOMAIN_ROWS)
    .map(
      (d) =>
        `| ${d.id} | ${text(d.title)} | ${capped(d.core.length ? d.core : d.kind === "vendor" ? d.scopes : d.tables, 5)} | ${d.tables.length} | ${d.pageId} |`,
    );
  const apps = model.scopes
    .filter((s) => s.custom)
    .sort((a, b) => b.tables.length - a.tables.length || byCodePoint(a.scope, b.scope))
    .slice(0, TOP_APPS)
    .map((s) => {
      const row = s.rows[0] ?? {};
      return `| ${ident(s.scope)} | ${text(row.name)} | ${text(row.version, 20)} | ${s.tables.length} | ${model.code.get(s.scope)?.businessRules ?? 0} | ${text(row.js_level, 20)} |`;
    });
  const customCount = model.scopes.filter((s) => s.custom).length;
  const body = [
    `# Instance ${p} — overview`,
    "",
    "| | |",
    "|---|---|",
    `| Host | ${text(meta.host, 120)} |`,
    `| Platform build | ${text(meta.platformBuild, 120)} |`,
    `| Knowledge captured | ${captureTime(meta.discoveredAt)} (build ${ident(meta.buildId)}) |`,
    `| Time zone / date format | ${text(meta.info.timeZone) || "(empty)"} / ${text(meta.info.dateFormat) || "(empty)"} |`,
    `| Domain separated | ${ds} |`,
    `| Size | ${c("tables")} tables · ${c("fields")} fields · ${c("scopes")} scopes · ${c("plugins")} active plugins |`,
    `| Code | ${c("script_includes")} script includes · ${c("business_rules")} business rules · ${c("client_scripts")} client scripts · ${c("ui_actions")} UI actions · ${c("flows")} flows · ${c("rest_apis")} scripted REST APIs |`,
    "",
    `## Domains (${model.domains.length}; all: domains/index)`,
    ...(domains.length ? ["| domain | title | core tables | tables | page_id |", "|---|---|---|---|---|", ...domains] : ["none"]),
    ...(model.domains.length > DOMAIN_ROWS ? [`+${model.domains.length - DOMAIN_ROWS} more: ai-4-snow kb page domains/index -i ${p}`] : []),
    "",
    `## Custom applications (top ${TOP_APPS} by table count of ${customCount}; all: scopes/index-custom)`,
    ...(apps.length ? ["| scope | name | version | tables | business rules | js_level |", "|---|---|---|---|---|---|", ...apps] : ["none"]),
    "",
    "## How to look things up",
    `\`ai-4-snow kb find "<words>" -i ${p}\` → \`ai-4-snow kb table <name> -i ${p}\` → \`ai-4-snow kb page <page_id> -i ${p}\``,
  ];
  return { type: "overview", template: OVERVIEW_TEMPLATE, id: "overview", source: { body }, body: body.join("\n") };
}
