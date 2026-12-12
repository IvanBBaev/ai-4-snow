// Entity-relationship diagrams (reviews/08 §4.2, P1–P6, KNW-14): the references of a table, or
// of the tables of a scope, as a Mermaid erDiagram within the §4.2 caps.
//
// P1 hubs are stubs without attributes; `sys_*` fields are never drawn. P2 splits a scope of
// more than 20 tables into clusters (common custom ancestor, then the name token after the
// scope prefix) with an overview of the clusters. P4 ranks the edges when over the cap and
// lists the dropped ones as text. P5: node ids are table names (hashed when not a plain
// identifier), nodes and edges in code-point order, field names only (no instance labels) in
// the diagram. P6: `}o--o|` optional reference, `}o--||` mandatory, `}o--o{` list or m2m.

import { byCodePoint, type Knowledge } from "../view.js";
import { estimateTokens, renderPage, TOKEN_BUDGETS, type PageContext, type PageInput, type RenderedPage } from "./core.js";
import { CAPS, isPlainId, mermaidFence, mermaidLabel, nameText, nodeId, sourceBytes, type Caps } from "./mermaid.js";
import { inheritanceSection, inheritanceTree, isCustomTable } from "./mermaid-tree.js";
import { fileBase } from "./table.js";

export const ERD_TEMPLATE = "diagram@1";

/** P1: drawn once, as a stub without attributes. */
export const HUB_TABLES: ReadonlySet<string> = new Set([
  "cmdb_ci",
  "cmn_department",
  "cmn_location",
  "core_company",
  "sys_domain",
  "sys_user",
  "sys_user_group",
  "task",
]);

/** P2: a scope with more tables than this is split into clusters. */
const SCOPE_SINGLE = 20;
/** P2: a group (common ancestor) larger than this is split by name token. */
const GROUP_MAX = 20;
/** Clusters are packed to this many tables, which leaves room for the stubs they reference. */
const CLUSTER_TARGET = 12;
/** More clusters than this: the scope is too large for diagrams. */
const MAX_CLUSTERS = 40;
/** Attributes drawn per entity. */
const ATTRIBUTES = 6;
/** Tokens kept free for the front-matter, the tag line and the banner. */
const FRAME_TOKENS = 250;
const PAGE_BUDGET = TOKEN_BUDGETS.diagram.hard - FRAME_TOKENS;

export type EdgeKind = "reference" | "glide_list" | "m2m";

/** One drawn relationship: the fields of `from` that point at `to` with the same cardinality. */
export interface ErdEdge {
  from: string;
  to: string;
  fields: string[];
  kind: EdgeKind;
  mandatory: boolean;
}

export interface Erd {
  /** Entities drawn with attributes (members), then the stubs, each list sorted. */
  members: string[];
  stubs: string[];
  edges: ErdEdge[];
  /** Edges not drawn (over the caps); listed as text. */
  dropped: ErdEdge[];
  attributes: boolean;
  source: string;
}

const cardinality = (e: ErdEdge): string => (e.kind === "reference" ? (e.mandatory ? "}o--||" : "}o--o|") : "}o--o{");

/** A relationship label: one plain field name as it is, else the escaped names in quotes. */
function edgeLabel(e: ErdEdge): string {
  const text = e.kind === "m2m" ? `via ${e.fields.join(", ")}` : e.fields.join(", ");
  // Uncapped: field names are short, the byte cap bounds the diagram, and every name must stay.
  return e.fields.length === 1 && e.kind !== "m2m" && isPlainId(text) ? text : `"${mermaidLabel(text, Number.MAX_SAFE_INTEGER)}"`;
}

interface Collected {
  edges: ErdEdge[];
  /** document_id fields: `table.field`, pointing at a record of any table. */
  anyTable: string[];
  /** Many-to-many tables drawn as one edge between their ends instead of as an entity. */
  collapsed: string[];
}

/**
 * The references of the fields defined on `from` tables (and, with `into`, the references to
 * those tables from anywhere), merged per (from, to, cardinality). With `m2m`, many-to-many
 * tables among `from` (`*_m2m_*` with exactly two references) become one `}o--o{` edge between
 * their ends.
 */
function collectEdges(kb: Knowledge, from: ReadonlySet<string>, into?: ReadonlySet<string>, m2m = true): Collected {
  const merged = new Map<string, ErdEdge>();
  const anyTable: string[] = [];
  const collapsed: string[] = [];
  const mandatory = (table: string, field: string): boolean => (kb.fieldsByTable.get(table) ?? []).some((f) => f.field === field && f.mandatory === "true");
  const byTable = new Map<string, Array<{ field: string; to: string; kind: EdgeKind; mandatory: boolean }>>();
  for (const r of kb.relations) {
    const table = r.table ?? "";
    const field = r.field ?? "";
    if (!table || !field || !(from.has(table) || (into && into.has(r.target ?? "")))) continue;
    if (field.startsWith("sys_")) continue;
    if (r.type === "document_id" || !r.target) {
      if (from.has(table)) anyTable.push(`${nameText(table)}.${nameText(field)}`);
      continue;
    }
    const kind: EdgeKind = r.type === "glide_list" ? "glide_list" : "reference";
    const list = byTable.get(table) ?? [];
    list.push({ field, to: r.target, kind, mandatory: kind === "reference" && mandatory(table, field) });
    byTable.set(table, list);
  }
  const add = (e: ErdEdge): void => {
    const key = `${e.from}\u0000${e.to}\u0000${cardinality(e)}`;
    const known = merged.get(key);
    if (known) known.fields = [...known.fields, ...e.fields].sort(byCodePoint);
    else merged.set(key, { ...e, fields: [...e.fields] });
  };
  for (const [table, refs] of byTable) {
    const references = refs.filter((r) => r.kind === "reference");
    if (m2m && from.has(table) && /(^|_)m2m(_|$)/.test(table) && refs.length === 2 && references.length === 2) {
      const [a, b] = [references[0]?.to ?? "", references[1]?.to ?? ""].sort(byCodePoint);
      add({ from: a ?? "", to: b ?? "", fields: [table], kind: "m2m", mandatory: false });
      collapsed.push(table);
      continue;
    }
    for (const r of refs) add({ from: table, to: r.to, fields: [r.field], kind: r.kind, mandatory: r.mandatory });
  }
  return { edges: [...merged.values()], anyTable: anyTable.sort(byCodePoint), collapsed: collapsed.sort(byCodePoint) };
}

/** P4: mandatory first, then from custom tables, then by the target's incoming references, then by name. */
function rankEdges(kb: Knowledge, edges: ErdEdge[]): ErdEdge[] {
  const incoming = new Map<string, number>();
  for (const r of kb.relations) if (r.target) incoming.set(r.target, (incoming.get(r.target) ?? 0) + 1);
  return [...edges].sort(
    (a, b) =>
      Number(b.mandatory) - Number(a.mandatory) ||
      Number(isCustomTable(kb, b.from)) - Number(isCustomTable(kb, a.from)) ||
      (incoming.get(b.to) ?? 0) - (incoming.get(a.to) ?? 0) ||
      byCodePoint(`${a.from}.${a.fields[0]}`, `${b.from}.${b.fields[0]}`) ||
      byCodePoint(a.to, b.to),
  );
}

/** The attribute lines of a member: display fields, number, state, then the references drawn from it. */
function attributeLines(kb: Knowledge, table: string, drawn: ErdEdge[]): string[] {
  const own = [...(kb.fieldsByTable.get(table) ?? [])].sort((a, b) => byCodePoint(a.field ?? "", b.field ?? ""));
  const fks = new Set(drawn.filter((e) => e.from === table && e.kind !== "m2m").flatMap((e) => e.fields));
  const picked = [
    ...own.filter((f) => f.display === "true"),
    ...own.filter((f) => f.field === "number" || f.field === "state"),
    ...own.filter((f) => fks.has(f.field ?? "")),
  ];
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const f of picked) {
    const name = f.field ?? "";
    if (seen.has(name) || !isPlainId(name) || name.startsWith("sys_")) continue;
    seen.add(name);
    const type = /^[a-z][a-z0-9_]{0,40}$/.test(f.type ?? "") ? (f.type ?? "string") : "string";
    lines.push(`    ${type} ${name}${fks.has(name) ? " FK" : ""}`);
    if (lines.length === ATTRIBUTES) break;
  }
  return lines;
}

function erdSource(kb: Knowledge, members: string[], stubs: string[], edges: ErdEdge[], attributes: boolean): string {
  const relationships = edges.map((e) => `  ${nodeId(e.from)} ${cardinality(e)} ${nodeId(e.to)} : ${edgeLabel(e)}`).sort(byCodePoint);
  const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
  const blocks: Array<[string, string]> = [];
  for (const table of members) {
    const id = nodeId(table);
    const attrs = attributes && (members.length === 1 || !HUB_TABLES.has(table)) ? attributeLines(kb, table, edges) : [];
    if (attrs.length) blocks.push([id, `  ${id} {\n${attrs.join("\n")}\n  }`]);
    else if (!linked.has(table)) blocks.push([id, `  ${id}`]);
  }
  for (const table of stubs) if (!linked.has(table)) blocks.push([nodeId(table), `  ${nodeId(table)}`]);
  return ["erDiagram", ...relationships, ...blocks.sort(([a], [b]) => byCodePoint(a, b)).map(([, text]) => text)].join("\n");
}

/**
 * Lays out an erDiagram: every member, then the ranked edges while the entity and edge caps
 * allow (an edge to a table not yet drawn adds it as a stub). Over the byte cap, attributes go
 * first, then edges from the end of the ranking. Members must fit the entity cap.
 */
export function layoutErd(kb: Knowledge, members: readonly string[], candidates: ErdEdge[], caps: Caps): Erd {
  const memberSet = new Set(members);
  const drawn = new Set(members);
  let edges: ErdEdge[] = [];
  const dropped: ErdEdge[] = [];
  for (const e of rankEdges(kb, candidates)) {
    const added = [...new Set([e.from, e.to])].filter((t) => !drawn.has(t));
    if (edges.length >= caps.edges || drawn.size + added.length > caps.nodes) {
      dropped.push(e);
      continue;
    }
    for (const t of added) drawn.add(t);
    edges.push(e);
  }
  const sortedMembers = [...members].sort(byCodePoint);
  const stubsOf = (list: ErdEdge[]): string[] => [...new Set(list.flatMap((e) => [e.from, e.to]))].filter((t) => !memberSet.has(t)).sort(byCodePoint);
  let attributes = true;
  let source = erdSource(kb, sortedMembers, stubsOf(edges), edges, attributes);
  if (sourceBytes(source) > caps.bytes) {
    attributes = false;
    source = erdSource(kb, sortedMembers, stubsOf(edges), edges, attributes);
  }
  while (sourceBytes(source) > caps.bytes && edges.length) {
    const last = edges[edges.length - 1];
    if (last) dropped.unshift(last);
    edges = edges.slice(0, -1);
    source = erdSource(kb, sortedMembers, stubsOf(edges), edges, attributes);
  }
  return { members: sortedMembers, stubs: stubsOf(edges), edges, dropped, attributes, source };
}

/** Source tables listed by count when the full list of dropped references does not fit. */
const DROPPED_TABLES = 30;

/**
 * The dropped edges as text, one line per source table: every reference with `detail`, else
 * the number per table (at most DROPPED_TABLES tables, then a count) with where to read them.
 */
function droppedLines(dropped: ErdEdge[], detail: boolean): string[] {
  if (!dropped.length) return [];
  const byFrom = new Map<string, ErdEdge[]>();
  for (const e of dropped) byFrom.set(e.from, [...(byFrom.get(e.from) ?? []), e]);
  const total = dropped.reduce((n, e) => n + e.fields.length, 0);
  const lines = [`Not drawn (over the caps; ${total} reference${total === 1 ? "" : "s"}${detail ? "" : ", by table; kb table <table> lists them"}):`];
  const froms = [...byFrom.keys()].sort(byCodePoint);
  for (const from of detail ? froms : froms.slice(0, DROPPED_TABLES)) {
    const list = byFrom.get(from) ?? [];
    if (detail) {
      const items = list.flatMap((e) =>
        e.kind === "m2m"
          ? [`${nameText(e.to)} via ${e.fields.map(nameText).join(", ")} (m2m)`]
          : e.fields.map((f) => `${nameText(f)}→${nameText(e.to)}${e.kind === "glide_list" ? " (list)" : ""}`),
      );
      lines.push(`- ${nameText(from)}: ${items.sort(byCodePoint).join(", ")}`);
    } else {
      lines.push(`- ${nameText(from)}: ${list.reduce((sum, e) => sum + e.fields.length, 0)}`);
    }
  }
  if (!detail && froms.length > DROPPED_TABLES) lines.push(`- +${froms.length - DROPPED_TABLES} more tables`);
  return lines;
}

const LEGEND =
  "Legend: `}o--o|` optional reference · `}o--||` mandatory reference · `}o--o{` list (glide_list) or many-to-many. Hub tables (sys_user, sys_user_group, task, cmdb_ci, core_company, cmn_location, cmn_department, sys_domain) are stubs without attributes. Fields named sys_* are not drawn: every table references sys_user through its audit fields.";

/** Lines naming the hashed node ids of a diagram. */
function hashedLines(tables: Iterable<string>): string[] {
  const hashed = [...new Set(tables)].filter((t) => nodeId(t) !== t).sort(byCodePoint);
  return hashed.length ? [`Node ids for names that are not plain identifiers: ${hashed.map((t) => `${nodeId(t)} = ${nameText(t)}`).join(" · ")}`] : [];
}

/** One diagram section: the fence, the dropped edges, the hashed names, the any-table references. */
function diagramSection(erd: Erd, collected: Collected, detail: boolean): string[] {
  const lines = ["", mermaidFence(erd.source), ""];
  if (!erd.attributes) lines.push("Attributes are left out to keep the diagram within its size cap.");
  lines.push(...droppedLines(erd.dropped, detail), ...hashedLines([...erd.members, ...erd.stubs]));
  if (collected.collapsed.length) lines.push(`Many-to-many tables drawn as one }o--o{ edge: ${collected.collapsed.map(nameText).join(", ")}`);
  if (collected.anyTable.length) lines.push(`References to a record of any table (document_id, not drawn): ${collected.anyTable.join(", ")}`);
  return lines;
}

/** A body within the diagram page budget: the full dropped list, else counts, else tighter caps. */
function fitBody(render: (detail: boolean, caps: Caps) => string, caps: Caps): string {
  const tighter: Caps = { nodes: Math.min(caps.nodes, 12), edges: Math.min(caps.edges, 15), bytes: Math.min(caps.bytes, 3_000) };
  for (const [detail, c] of [
    [true, caps],
    [false, caps],
    [false, tighter],
  ] as const) {
    const body = render(detail, c);
    if (estimateTokens(body) <= PAGE_BUDGET) return body;
  }
  return render(false, { nodes: 6, edges: 6, bytes: 1_500 });
}

// --- pages ---

export interface DiagramPage {
  /** Page id below pages/, e.g. `diagrams/incident.table-erd`. */
  id: string;
  body: string;
  scope?: string;
  source: unknown;
}

/** The inheritance page of a table (P3). */
export function inheritancePage(kb: Knowledge, table: string): DiagramPage | undefined {
  const tree = inheritanceTree(kb, table);
  if (!tree) return undefined;
  const body = [`# ${nameText(table)} — inheritance`, "", ...inheritanceSection(tree)].join("\n");
  const source = { kind: "inheritance", path: tree.path, shown: [...tree.shown], hidden: [...tree.hidden] };
  return { id: `diagrams/${fileBase(table)}.inheritance`, body: `${body}\n`, scope: kb.tables.get(table)?.scope || "global", source };
}

/** The ERD page of a table: its own references and the references to it. */
export function tableErdPage(kb: Knowledge, table: string, caps: Caps = CAPS.erd): DiagramPage | undefined {
  const row = kb.tables.get(table);
  if (!row) return undefined;
  const collected = collectEdges(kb, new Set([table]), new Set([table]), false);
  const parent = row.parent && kb.tables.has(row.parent) ? row.parent : undefined;
  const body = fitBody((detail, c) => {
    const erd = layoutErd(kb, [table], collected.edges, c);
    return [
      `# ${nameText(table)} — references (ERD)`,
      "",
      `Drawn: the reference fields defined on ${nameText(table)} and the fields of other tables that reference it.${parent ? ` The references of the fields inherited from ${nameText(parent)} are on its ERD: kb erd ${nameText(parent)}.` : ""} An erDiagram cannot show inheritance: the inheritance diagram comes first in kb erd ${nameText(table)}.`,
      LEGEND,
      ...diagramSection(erd, collected, detail),
    ].join("\n");
  }, caps);
  return {
    id: `diagrams/${fileBase(table)}.table-erd`,
    body: `${body}\n`,
    scope: row.scope || "global",
    source: { kind: "table-erd", table, edges: collected.edges, anyTable: collected.anyTable },
  };
}

/** P2: the clusters of a scope's tables, each sorted, in a stable order. */
export function scopeClusters(kb: Knowledge, scope: string, tables: readonly string[]): string[][] {
  const members = new Set(tables);
  const rootOf = (t: string): string => {
    let root = t;
    const seen = new Set([t]);
    let parent = kb.tables.get(t)?.parent;
    while (parent && members.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      root = parent;
      parent = kb.tables.get(parent)?.parent;
    }
    return root;
  };
  const prefix = `${scope}_`;
  const tokenOf = (t: string): string => {
    const rest = t.startsWith(prefix) ? t.slice(prefix.length) : t;
    return `${t.startsWith(prefix) ? prefix : ""}${rest.split("_")[0] ?? rest}`;
  };
  const byKey = (list: readonly string[], key: (t: string) => string): Map<string, string[]> => {
    const map = new Map<string, string[]>();
    for (const t of list) map.set(key(t), [...(map.get(key(t)) ?? []), t]);
    return map;
  };
  const groups: Array<[string, string[]]> = [];
  for (const [root, list] of byKey(tables, rootOf)) {
    if (list.length <= GROUP_MAX) {
      groups.push([root, list]);
      continue;
    }
    for (const [token, sub] of byKey(list, tokenOf)) {
      const sorted = [...sub].sort(byCodePoint);
      for (let i = 0; i < sorted.length; i += GROUP_MAX) groups.push([`${token}\u0000${String(i).padStart(6, "0")}`, sorted.slice(i, i + GROUP_MAX)]);
    }
  }
  // Singletons sort by their name, groups by their root, so neighbours in name stay together.
  groups.sort(([a], [b]) => byCodePoint(a, b));
  const bins: string[][] = [];
  let bin: string[] = [];
  for (const [, list] of groups) {
    if (bin.length && bin.length + list.length > CLUSTER_TARGET) {
      bins.push(bin);
      bin = [];
    }
    bin = [...bin, ...list];
  }
  if (bin.length) bins.push(bin);
  return bins.map((b) => [...b].sort(byCodePoint));
}

const clusterId = (i: number): string => `cluster_${String(i + 1).padStart(2, "0")}`;
const clusterName = (list: string[]): string =>
  list.length > 1 ? `${nameText(list[0] ?? "")} … ${nameText(list[list.length - 1] ?? "")}` : nameText(list[0] ?? "");

/** The overview of a clustered scope: one entity per cluster, edges with reference counts. */
function overviewSource(kb: Knowledge, clusters: string[][], caps: Caps): { source?: string; dropped: number } {
  if (clusters.length > caps.nodes) return { dropped: 0 };
  const clusterOf = new Map<string, number>();
  clusters.forEach((list, i) => list.forEach((t) => clusterOf.set(t, i)));
  const counts = new Map<string, { a: string; b: string; n: number }>();
  for (const e of collectEdges(kb, new Set(clusterOf.keys())).edges) {
    const from = clusterOf.get(e.from);
    const to = clusterOf.get(e.to);
    if (from === undefined || to === undefined || from === to) continue;
    const key = `${clusterId(from)} ${clusterId(to)}`;
    const known = counts.get(key) ?? { a: clusterId(from), b: clusterId(to), n: 0 };
    known.n += e.fields.length;
    counts.set(key, known);
  }
  const ranked = [...counts.values()].sort((x, y) => y.n - x.n || byCodePoint(x.a, y.a) || byCodePoint(x.b, y.b));
  const kept = ranked.slice(0, caps.edges);
  const lines = kept.map(({ a, b, n }) => `  ${a} }o--o| ${b} : "${n} ref${n === 1 ? "" : "s"}"`).sort(byCodePoint);
  const linked = new Set(kept.flatMap(({ a, b }) => [a, b]));
  const lone = clusters
    .map((_, i) => clusterId(i))
    .filter((id) => !linked.has(id))
    .map((id) => `  ${id}`);
  return { source: ["erDiagram", ...lines, ...lone].join("\n"), dropped: ranked.length - kept.length };
}

/** The members of a diagram: its tables without the many-to-many tables drawn as edges. */
const drawable = (tables: string[], collected: Collected): string[] => tables.filter((t) => !collected.collapsed.includes(t));

/** The tables of a scope, sorted. */
export function scopeTables(kb: Knowledge, scope: string): string[] {
  return [...kb.tables.values()]
    .filter((t) => (t.scope || "global") === scope && t.name)
    .map((t) => t.name ?? "")
    .sort(byCodePoint);
}

/**
 * The ERD pages of a scope: one page when it has at most 20 tables; else an overview page
 * (clusters and their references) and one page per cluster. Undefined for an unknown scope.
 * Throws a RangeError when the scope is too large for diagrams.
 */
export function scopeErdPages(kb: Knowledge, scope: string, caps: Caps = CAPS.erd): DiagramPage[] | undefined {
  const tables = scopeTables(kb, scope);
  if (!tables.length) return undefined;
  const base = `diagrams/${fileBase(scope)}.erd`;
  const inherits = (list: string[]): string[] => {
    const set = new Set(list);
    return list
      .filter((t) => kb.tables.get(t)?.parent && !set.has(kb.tables.get(t)?.parent ?? ""))
      .map((t) => `${nameText(t)} extends ${nameText(kb.tables.get(t)?.parent ?? "")}`);
  };
  const inheritLine = (list: string[]): string[] => {
    const items = inherits(list);
    return items.length ? [`Not shown by erDiagram (inheritance): ${items.join(" · ")}`] : [];
  };
  if (tables.length <= SCOPE_SINGLE) {
    const collected = collectEdges(kb, new Set(tables));
    const body = fitBody(
      (detail, c) =>
        [
          `# ${nameText(scope)} — data model (ERD, ${tables.length} tables)`,
          "",
          LEGEND,
          ...inheritLine(tables),
          ...diagramSection(layoutErd(kb, drawable(tables, collected), collected.edges, c), collected, detail),
        ].join("\n"),
      caps,
    );
    return [{ id: base, body: `${body}\n`, scope, source: { kind: "scope-erd", scope, tables, edges: collected.edges } }];
  }
  const clusters = scopeClusters(kb, scope, tables);
  if (clusters.length > MAX_CLUSTERS)
    throw new RangeError(`scope ${scope} has ${tables.length} tables, too many for diagrams; draw one table at a time with kb erd <table>`);
  const overview = overviewSource(kb, clusters, caps);
  const outside = new Map<string, number>();
  const members = new Set(tables);
  for (const e of collectEdges(kb, members).edges) if (!members.has(e.to)) outside.set(e.to, (outside.get(e.to) ?? 0) + e.fields.length);
  const topOutside = [...outside].sort(([a, x], [b, y]) => y - x || byCodePoint(a, b)).slice(0, 10);
  const overviewBody = [
    `# ${nameText(scope)} — data model (ERD overview, ${tables.length} tables in ${clusters.length} clusters)`,
    "",
    `The scope has more than ${SCOPE_SINGLE} tables, so it is drawn per cluster (tables with a common custom ancestor, then by the name token after the scope prefix). Each edge counts the references between two clusters.`,
    ...(overview.source ? ["", mermaidFence(overview.source), ""] : ["", `More than ${caps.nodes} clusters: no overview diagram.`]),
    ...(overview.dropped ? [`Cluster pairs not drawn (over the edge cap): ${overview.dropped}`] : []),
    "## Clusters",
    ...clusters.map((list, i) => `- ${clusterId(i)} (${list.length} tables: ${clusterName(list)}): kb erd ${nameText(scope)} --part ${i + 1}`),
    ...(topOutside.length
      ? ["", `References out of the scope (top ${topOutside.length}): ${topOutside.map(([t, n]) => `${nameText(t)} ${n}`).join(" · ")}`]
      : []),
  ].join("\n");
  const pages: DiagramPage[] = [{ id: base, body: `${overviewBody}\n`, scope, source: { kind: "scope-erd-overview", scope, clusters } }];
  clusters.forEach((list, i) => {
    const collected = collectEdges(kb, new Set(list));
    const body = fitBody(
      (detail, c) =>
        [
          `# ${nameText(scope)} — ${clusterId(i)} of ${clusters.length} (ERD, ${list.length} tables)`,
          "",
          `Tables: ${list.map(nameText).join(", ")}. Tables of other clusters appear as stubs. Overview: kb erd ${nameText(scope)}`,
          LEGEND,
          ...inheritLine(list),
          ...diagramSection(layoutErd(kb, drawable(list, collected), collected.edges, c), collected, detail),
        ].join("\n"),
      caps,
    );
    pages.push({ id: `${base}-${i + 1}`, body: `${body}\n`, scope, source: { kind: "scope-erd-cluster", scope, tables: list, edges: collected.edges } });
  });
  return pages;
}

/** The page-core input of a diagram page. */
export function diagramInput(p: DiagramPage): PageInput {
  return { type: "diagram", template: ERD_TEMPLATE, id: p.id, source: p.source, body: p.body, scope: p.scope };
}

/** Diagram pages rendered through the page core (front-matter, tag, banner, token cap). */
export function renderDiagramPages(context: PageContext, pages: DiagramPage[]): RenderedPage[] {
  return pages.map((p) => renderPage(context, diagramInput(p)));
}
