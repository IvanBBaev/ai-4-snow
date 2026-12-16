// Domain pages (reviews/08 §7.3, §3.3): the domain index and one page per domain. Curated packs
// (domain-packs.json) list their core tables and the descendants of their roots; the automatic
// vendor-<x_prefix> domains list a vendor's custom applications; global-custom lists the u_*
// tables and the platform tables carrying u_* fields ("customised OOB tables").

import type { PageInput } from "./core.js";
import { fileBase } from "./table.js";
import { capped, ident, listPages, listPartTemplate, optIdent, text, type DomainInfo, type EntryModel } from "./entry-model.js";

export const DOMAIN_TEMPLATE = "domain@1";
export const DOMAIN_INDEX_TEMPLATE = "domain-index@1";
/** The templates of the parts a long list continues in. */
export const DOMAIN_PART_TEMPLATE = listPartTemplate(DOMAIN_TEMPLATE);
export const DOMAIN_INDEX_PART_TEMPLATE = listPartTemplate(DOMAIN_INDEX_TEMPLATE);

const PAGE_TABLES = 40;
const CUSTOMISED = 20;

const KIND: Record<DomainInfo["kind"], string> = {
  pack: "curated pack",
  vendor: "automatic: custom applications of one vendor prefix",
  "global-custom": "automatic: u_* tables and customised platform tables",
};

export function domainIndexPages(model: EntryModel): PageInput[] {
  const rows = model.domains.map(
    (d) => `| ${d.id} | ${text(d.title)} | ${d.kind} | ${capped(d.core.length ? d.core : d.scopes, 4)} | ${d.tables.length} | ${d.pageId} |`,
  );
  return listPages({
    id: "domains/index",
    type: "domain",
    template: DOMAIN_INDEX_TEMPLATE,
    source: model.domains.map((d) => [d.id, d.title, d.kind, d.core, d.scopes, d.tables.length]),
    intro: [
      `# Domains — ${model.domains.length}`,
      "",
      "Curated packs ship with ai-4-snow and appear when their tables exist; vendor-<prefix> groups the",
      "custom applications of one x_<vendor> prefix; global-custom covers u_* customisations.",
    ],
    heading: "## Domains",
    head: ["| domain | title | kind | core tables / applications | tables | page_id |", "|---|---|---|---|---|---|"],
    rows,
    partTitle: "Domains",
  });
}

export function domainPages(model: EntryModel, d: DomainInfo): PageInput[] {
  const { kb } = model.data;
  const shard = model.shards.find((s) => s.kind === "domain" && s.id === d.id);
  const glossary = shard ? `Glossary: glossary/${shard.id}` : "Glossary: the shards of its applications (glossary/index)";
  const facts = ["| | |", "|---|---|", `| Kind | ${KIND[d.kind]} |`];
  const intro = [`# Domain ${d.id} — ${text(d.title, 80)}`, ""];
  if (d.kind === "vendor") {
    const apps = d.scopes.map((scope) => model.scope.get(scope)).filter((s) => s !== undefined);
    intro.push(...facts, `| Applications | ${apps.length} · ${d.tables.length} tables |`);
    return listPages({
      id: d.pageId,
      type: "domain",
      template: DOMAIN_TEMPLATE,
      source: { id: d.id, apps: apps.map((s) => [s.scope, s.rows[0]?.name ?? "", s.rows[0]?.version ?? "", s.tables.length]) },
      intro,
      heading: "## Applications",
      head: ["| scope | name | version | tables | page_id |", "|---|---|---|---|---|"],
      rows: apps.map((s) => `| ${ident(s.scope)} | ${text(s.rows[0]?.name)} | ${text(s.rows[0]?.version, 20)} | ${s.tables.length} | ${s.id} |`),
      outro: [glossary],
      pageRows: PAGE_TABLES,
      partTitle: `Domain ${d.id} — applications`,
    });
  }
  const tableRow = (name: string): string => {
    const t = kb.tables.get(name) ?? {};
    return `| ${ident(name)} | ${text(t.label)} | ${optIdent(t.parent)} | ${optIdent(t.scope)} | ${model.ownFieldCount(name)} |`;
  };
  if (d.kind === "global-custom") {
    const customised = d.customised.map((c) => `${ident(c.table)} (${c.fields})`);
    intro.push(
      ...facts,
      `| u_* tables | ${d.tables.length} |`,
      `| Customised platform tables | ${d.customised.length} (tables outside x_/u_ with u_* fields) |`,
    );
    return listPages({
      id: d.pageId,
      type: "domain",
      template: DOMAIN_TEMPLATE,
      source: { id: d.id, tables: d.tables.map((name) => [name, kb.tables.get(name), model.ownFieldCount(name)]), customised: d.customised },
      intro,
      heading: "## u_* tables",
      head: ["| table | label | extends | scope | own fields |", "|---|---|---|---|---|"],
      rows: d.tables.map(tableRow),
      outro: [
        `## Customised platform tables (u_* fields; ${Math.min(CUSTOMISED, customised.length)} of ${customised.length})`,
        `Tables: ${capped(customised, CUSTOMISED, " · ") || "none"}`,
        "",
        glossary,
      ],
      pageRows: PAGE_TABLES,
      partTitle: "Domain global-custom — tables",
    });
  }
  const core = new Set(d.core);
  const coreRows = d.core.map((name) => {
    const t = kb.tables.get(name) ?? {};
    return `| ${ident(name)} | ${text(t.label)} | ${optIdent(t.parent)} | ${model.ownFieldCount(name)} | ${kb.children.get(name)?.length ?? 0} | tables/${fileBase(name)} |`;
  });
  const others = d.tables.filter((name) => !core.has(name));
  intro.push(
    ...facts,
    `| Roots | ${d.roots.length ? `${d.roots.map(ident).join(", ")} (descendants to depth ${d.depth})` : "none (core tables only)"} |`,
    `| Tables | ${d.core.length} core · ${d.tables.length} in the domain |`,
    `| Applications | ${capped(d.scopes.map(ident), 10) || "none matched"} |`,
    "",
    "## Core tables",
    ...(coreRows.length ? ["| table | label | extends | own fields | children | page_id |", "|---|---|---|---|---|---|", ...coreRows] : ["none"]),
  );
  return listPages({
    id: d.pageId,
    type: "domain",
    template: DOMAIN_TEMPLATE,
    source: {
      id: d.id,
      title: d.title,
      core: coreRows,
      others: others.map((name) => [name, kb.tables.get(name), model.ownFieldCount(name)]),
      scopes: d.scopes,
    },
    intro,
    heading: `## Other tables of the domain (${others.length})`,
    head: ["| table | label | extends | scope | own fields |", "|---|---|---|---|---|"],
    rows: others.map(tableRow),
    outro: [glossary],
    pageRows: PAGE_TABLES,
    partTitle: `Domain ${d.id} — tables`,
  });
}
