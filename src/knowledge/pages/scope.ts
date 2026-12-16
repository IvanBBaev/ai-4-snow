// Scope pages (reviews/08 §3.5): the scope index with its custom and ServiceNow shards, one page
// per application, and `scopes/global` for the whole global namespace (N9: several sys_scope
// rows share `scope = global`; global applications are sections keyed by `<slug>--<sysid12>`).

import { objectName } from "../paths.js";
import type { Row } from "../store.js";
import { byCodePoint } from "../view.js";
import type { PageInput } from "./core.js";
import { capped, ident, listPages, listPartTemplate, optIdent, text, yesNo, type EntryModel, type ScopeInfo } from "./entry-model.js";

export const SCOPE_TEMPLATE = "scope@1";
export const SCOPE_INDEX_TEMPLATE = "scope-index@1";
/** The templates of the parts a long list continues in. */
export const SCOPE_PART_TEMPLATE = listPartTemplate(SCOPE_TEMPLATE);
export const SCOPE_INDEX_PART_TEMPLATE = listPartTemplate(SCOPE_INDEX_TEMPLATE);

const PAGE_TABLES = 40;
const EDGES = 20;
const ENTRY_POINTS = 10;
const SCRIPT_INCLUDES = 20;
const SCOPE_LINKS = 10;

const appRow = (s: ScopeInfo): string => {
  const row = s.rows[0] ?? {};
  return `| ${ident(s.scope)} | ${text(row.name)} | ${text(row.version, 20)} | ${s.tables.length} | ${s.id} |`;
};

export function scopeIndexPages(model: EntryModel): PageInput[] {
  const p = ident(model.data.profile);
  const custom = model.scopes.filter((s) => s.custom);
  const servicenow = model.scopes.filter((s) => !s.custom && s.scope !== "global");
  const global = model.scope.get("global");
  const sum = (list: ScopeInfo[]): number => list.reduce((n, s) => n + s.tables.length, 0);
  const globalApps = (global?.rows ?? []).filter((row) => row.sys_id !== "global").length;
  const index: PageInput = {
    type: "scope",
    template: SCOPE_INDEX_TEMPLATE,
    id: "scopes/index",
    source: {
      custom: custom.length,
      servicenow: servicenow.length,
      globalApps,
      tables: [sum(custom), sum(servicenow), global?.tables.length ?? 0],
      unscoped: model.unscoped,
    },
    body: [
      `# Applications (scopes) — ${model.scopes.length}`,
      "",
      "| class | scopes | tables | page_id |",
      "|---|---|---|---|",
      `| custom (vendor other than ServiceNow) | ${custom.length} | ${sum(custom)} | scopes/index-custom |`,
      `| ServiceNow | ${servicenow.length} | ${sum(servicenow)} | scopes/index-servicenow |`,
      `| global namespace | 1 (+${globalApps} global applications) | ${global?.tables.length ?? 0} | scopes/global |`,
      ...(model.unscoped ? ["", `${model.unscoped} tables belong to a scope that scopes.tsv does not list.`] : []),
      "",
      `One application: \`ai-4-snow kb page scopes/<scope> -i ${p}\`.`,
    ].join("\n"),
  };
  const shard = (id: string, title: string, list: ScopeInfo[]): PageInput[] =>
    listPages({
      id,
      type: "scope",
      template: SCOPE_INDEX_TEMPLATE,
      source: list.map((s) => [s.scope, s.rows[0]?.name ?? "", s.rows[0]?.version ?? "", s.tables.length]),
      intro: [`# ${title} — ${list.length}`],
      heading: "## Applications",
      head: ["| scope | name | version | tables | page_id |", "|---|---|---|---|---|"],
      rows: list.map(appRow),
      partTitle: title,
    });
  return [index, ...shard("scopes/index-custom", "Custom applications", custom), ...shard("scopes/index-servicenow", "ServiceNow applications", servicenow)];
}

function codeLine(model: EntryModel, scope: string): string {
  const c = model.code.get(scope);
  if (!c) return "none recorded";
  return `${c.scriptIncludes} script includes (${c.clientCallable} client-callable) · ${c.businessRules} business rules · ${c.clientScripts} client scripts · ${c.uiActions} UI actions · ${c.flows} flows · ${c.restApis} REST APIs`;
}

function jsLevel(level: string | undefined): string {
  if (!level) return "unknown";
  const note = /es_latest|es20/i.test(level) ? "the application's own scripts may use ES2021+; `run` scripts stay ES5 (scoped runs are not supported)" : "ES5";
  return `${text(level, 30)}: ${note}`;
}

export function scopePages(model: EntryModel, s: ScopeInfo): PageInput[] {
  return s.scope === "global" ? globalPages(model, s) : appPages(model, s);
}

function appPages(model: EntryModel, s: ScopeInfo): PageInput[] {
  const { kb, scriptIncludes, restApis, flows } = model.data;
  const row = s.rows[0] ?? {};
  const own = new Set(s.tables);
  const parents = new Map<string, number>();
  for (const table of s.tables) {
    const parent = kb.tables.get(table)?.parent ?? "";
    if (parent && !own.has(parent)) parents.set(parent, (parents.get(parent) ?? 0) + 1);
  }
  const extendsText = [...parents].sort((a, b) => b[1] - a[1] || byCodePoint(a[0], b[0])).map(([parent, n]) => `${ident(parent)} (${n})`);
  const refsOut = new Map<string, string[]>();
  const dependsOn = new Set<string>();
  const edges: string[] = [];
  const referencedBy = new Set<string>();
  for (const rel of kb.relations) {
    const from = rel.table ?? "";
    const target = rel.target ?? "";
    if (!target) continue;
    if (own.has(from)) {
      const list = refsOut.get(from);
      if (list) list.push(target);
      else refsOut.set(from, [target]);
      const targetScope = model.tableScope(target);
      if (own.has(target)) edges.push(`${ident(from)}.${ident(rel.field ?? "")}→${ident(target)}`);
      else if (targetScope && targetScope !== s.scope) dependsOn.add(targetScope);
    } else if (own.has(target)) {
      const fromScope = model.tableScope(from);
      if (fromScope && fromScope !== s.scope) referencedBy.add(fromScope);
    }
  }
  edges.sort(byCodePoint);
  const stateField = (table: string): string => {
    for (let t: string | undefined = table, guard = 0; t && guard < 50; t = kb.tables.get(t)?.parent || undefined, guard++) {
      const values = model.data.stateChoices.get(t);
      if (values) return `state[${values}]`;
    }
    return "";
  };
  const tableRows = s.tables.map((table) => {
    const t = kb.tables.get(table) ?? {};
    const refs = [...new Set(refsOut.get(table) ?? [])].sort(byCodePoint).map(ident);
    return `| ${ident(table)} | ${text(t.label)} | ${optIdent(t.parent)} | ${model.ownFieldCount(table)} | ${capped(refs, 3)} | ${stateField(table)} |`;
  });
  const mine = (rows: Row[]): Row[] => rows.filter((r) => r.scope === s.scope);
  const apis = mine(restApis).sort((a, b) => byCodePoint(a.base_uri ?? "", b.base_uri ?? ""));
  const sis = mine(scriptIncludes).sort((a, b) => byCodePoint(a.api_name ?? "", b.api_name ?? ""));
  const callable = sis.filter((si) => si.client_callable === "true");
  const flowCount = mine(flows).length;
  const p = ident(model.data.profile);
  const outro = [
    "## Data model",
    edges.length ? `Edges inside the application: ${capped(edges, EDGES, " · ")}` : "No references between the application's own tables.",
    "",
    "## Entry points",
    `REST: ${
      apis.length
        ? capped(
            apis.map((a) => `${text(a.base_uri, 80)}${a.active === "false" ? " (inactive)" : ""}`),
            ENTRY_POINTS,
          )
        : "none"
    }`,
    `Client-callable script includes: ${
      callable.length
        ? capped(
            callable.map((si) => text(si.api_name, 80)),
            ENTRY_POINTS,
          )
        : "none"
    }`,
    `Flows: ${flowCount}`,
    "",
    `## Script includes (api_name · client_callable · access) — ${Math.min(SCRIPT_INCLUDES, sis.length)} of ${sis.length}`,
    ...(sis.length
      ? sis
          .slice(0, SCRIPT_INCLUDES)
          .map((si) => `- ${text(si.api_name, 80)} · ${yesNo(si.client_callable)} · ${text(si.access, 20)}${si.active === "false" ? " · inactive" : ""}`)
      : ["none"]),
    ...(sis.length > SCRIPT_INCLUDES ? [`All of them: \`ai-4-snow kb grep "${ident(s.scope)}" --in script_includes -i ${p}\``] : []),
  ];
  const intro = [
    `# ${ident(s.scope)} — ${text(row.name, 80)}`,
    "",
    "| | |",
    "|---|---|",
    `| Version / vendor / class | ${text(row.version, 20) || "?"} · ${text(row.vendor) || "?"} · ${text(row.class, 30) || "?"} (${s.custom ? "custom" : "ServiceNow"}) |`,
    `| Active | ${yesNo(row.active)} |`,
    `| js_level | ${jsLevel(row.js_level)} |`,
    `| Tables | ${s.tables.length} own${extendsText.length ? ` · extends ${capped(extendsText, 5)}` : ""} |`,
    `| Code | ${codeLine(model, s.scope)} |`,
    `| Depends on scopes | ${capped([...dependsOn].sort(byCodePoint).map(ident), SCOPE_LINKS) || "none"} (via references) · referenced by: ${capped([...referencedBy].sort(byCodePoint).map(ident), SCOPE_LINKS) || "none"} |`,
    ...(s.rows.length > 1 ? ["", `${s.rows.length} sys_scope rows share this namespace; the first by sys_id is shown.`] : []),
  ];
  return listPages({
    id: s.id,
    type: "scope",
    template: SCOPE_TEMPLATE,
    scope: s.scope,
    source: { intro, tables: tableRows, outro },
    intro,
    heading: `## Tables (${s.tables.length})`,
    head: ["| table | label | extends | own fields | refs out → | state field |", "|---|---|---|---|---|---|"],
    rows: tableRows,
    outro,
    pageRows: PAGE_TABLES,
    partTitle: `${ident(s.scope)} — tables`,
  });
}

function globalPages(model: EntryModel, s: ScopeInfo): PageInput[] {
  const p = ident(model.data.profile);
  const apps = s.rows.filter((row) => row.sys_id !== "global");
  const own = s.rows.find((row) => row.sys_id === "global");
  const custom = s.tables.filter((table) => table.startsWith("u_")).length;
  const key = (row: Row): string => {
    try {
      return objectName(row.name || row.scope || "global", row.sys_id ?? "");
    } catch {
      return text(row.sys_id, 40);
    }
  };
  const sections = apps
    .map((row) => [key(row), row] as const)
    .sort((a, b) => byCodePoint(a[0], b[0]))
    .map(
      ([k, row]) =>
        `### ${k}\nName ${text(row.name, 80)} · version ${text(row.version, 20) || "?"} · vendor ${text(row.vendor) || "?"} · ${text(row.class, 30) || "?"} · js_level ${text(row.js_level, 20) || "?"} · active ${yesNo(row.active)}`,
    );
  const intro = [
    "# global — the global namespace",
    "",
    "| | |",
    "|---|---|",
    `| sys_scope rows | ${s.rows.length || 1}: ${own ? "global" : "global (no row in scopes.tsv)"} and ${apps.length} global applications (scope = global) |`,
    `| js_level | ${jsLevel(own?.js_level || "helsinki_es5")} |`,
    `| Tables | ${s.tables.length} (${custom} u_* custom tables: domains/global-custom) |`,
    `| Code | ${codeLine(model, "global")} |`,
    "",
    "Global applications share the namespace: their tables, fields and code are recorded with scope",
    "global, so this page covers all of them. Platform tables are not listed here: find them with",
    `\`ai-4-snow kb find "<words>" -i ${p}\` or by domain (domains/index).`,
  ];
  return listPages({
    id: s.id,
    type: "scope",
    template: SCOPE_TEMPLATE,
    scope: "global",
    source: { intro, sections },
    intro,
    heading: `## Global applications (${apps.length})`,
    head: [],
    rows: sections,
    partTitle: "global — global applications",
  });
}
