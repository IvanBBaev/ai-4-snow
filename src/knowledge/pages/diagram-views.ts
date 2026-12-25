// The `kb erd`, `kb process` and `kb logic` views, and `kb page` for diagram and state-model
// pages (B-608): resolve the argument, serve the pages through the build's page cache (B-604),
// and turn "not found" into a knowledge error with the next command to try.

import { KnowledgeError, UsageError } from "../../errors.js";
import { readTsv, type Row } from "../store.js";
import { ancestry, byCodePoint, loadKnowledge, type Knowledge } from "../view.js";
import { cardKnowledge, serveRendered, type PageSource } from "./cache.js";
import { brOrder, logicView } from "./logic.js";
import { diagramInput, inheritancePage, scopeErdPages, tableErdPage } from "./mermaid-erd.js";
import { processInput, processPageId, stateFields, stateModel } from "./process.js";
import { fileBase } from "./table.js";

/** The sub-commands of `kb` served here. */
export const DIAGRAM_COMMANDS = ["erd", "process", "logic"] as const;

/**
 * The flags of the views served here, each with its type and help line. The `kb` row parses them
 * from this table and hands their values on unread (B-919), so a view's flag (B-635's `--on` and
 * `--detail`) needs no edit of the command line.
 */
export const DIAGRAM_FLAGS = {
  diagrams: { type: "boolean", help: ["--diagrams", "kb logic: add a flowchart per operation (for people)"] },
} satisfies Record<string, { type: "string" | "boolean"; help: [string, string] }>;

/** The parsed values of DIAGRAM_FLAGS: a boolean flag is true or absent, a string flag its text. */
export type DiagramFlags = { [K in keyof typeof DIAGRAM_FLAGS]?: (typeof DIAGRAM_FLAGS)[K]["type"] extends "boolean" ? boolean : string };

/** The usage line of each view served here: `kb`'s usage and its usage message are built from them (B-919). */
export const DIAGRAM_USAGE: Readonly<Record<(typeof DIAGRAM_COMMANDS)[number], string>> = {
  erd: "kb erd <table|scope>",
  process: "kb process <table>[.<field>]",
  logic: "kb logic <table>",
};

/** This module's flags among the values the `kb` row parsed. */
export function diagramFlags(values: Readonly<Record<string, unknown>>): DiagramFlags {
  return Object.fromEntries(Object.keys(DIAGRAM_FLAGS).flatMap((flag) => (values[flag] === undefined ? [] : [[flag, values[flag]]]))) as DiagramFlags;
}

export interface DiagramViewOptions extends DiagramFlags {
  /** `--part`: a cluster number of a scope ERD. */
  part?: string | undefined;
}

const SCOPE_PREFIX = "scope:";
const TABLE_DIAGRAM_ID = /^diagrams\/([a-z0-9_][a-z0-9._-]*?)\.(inheritance|table-erd)$/;
const SCOPE_DIAGRAM_ID = /^diagrams\/([a-z0-9_][a-z0-9._-]*?)\.erd(?:-([1-9][0-9]{0,3}))?$/;
const PROCESS_ID = /^processes\/([a-z0-9_][a-z0-9._-]*?)--([a-z0-9_][a-z0-9._-]*)$/;

/** The rows of tables.tsv by name: enough to resolve a name before anything heavier is read. */
function tablesOf(source: PageSource): Map<string, Row> {
  return new Map(readTsv(source.instance, "tables", source.home, source.build).map((row) => [row.name ?? "", row]));
}

const scopeExists = (tables: Map<string, Row>, scope: string): boolean => [...tables.values()].some((t) => (t.scope || "global") === scope);

function served(source: PageSource, id: string, render: () => ReturnType<typeof diagramInput>[] | undefined, missing: () => KnowledgeError): string {
  const page = serveRendered(source, id, render);
  if (!page) throw missing();
  if (!page.found) throw new KnowledgeError(`page "${id}" does not exist in the knowledge of "${source.instance}"`, `its pages: ${page.pages.join(", ")}`);
  return page.body;
}

/** One of a table's two diagram pages: its inheritance or its references ERD. */
function tableDiagram(source: PageSource, table: string, kind: "inheritance" | "table-erd"): string {
  const render = (): ReturnType<typeof diagramInput>[] | undefined => {
    const kb = loadKnowledge(source.instance, source.home, source.build);
    const tree = inheritancePage(kb, table);
    const erd = tableErdPage(kb, table);
    return tree && erd ? [diagramInput(tree), diagramInput(erd)] : undefined;
  };
  const missing = (): KnowledgeError =>
    new KnowledgeError(`table "${table}" not found in the knowledge of "${source.instance}"`, `ai-4-snow kb search ${table} -i ${source.instance}`);
  return served(source, `diagrams/${fileBase(table)}.${kind}`, render, missing);
}

/** The inheritance page, then the references ERD, of a table. */
function tableErd(source: PageSource, table: string): string {
  return [tableDiagram(source, table, "inheritance"), tableDiagram(source, table, "table-erd")].join("\n");
}

/** Page 0 (the only diagram, or the overview of clusters) or cluster `part` of a scope's ERD. */
function scopeErd(source: PageSource, scope: string, part: number | undefined, arg: string): string {
  const base = `diagrams/${fileBase(scope)}.erd`;
  const id = part === undefined ? base : `${base}-${part}`;
  const render = (): ReturnType<typeof diagramInput>[] | undefined => {
    try {
      return scopeErdPages(loadKnowledge(source.instance, source.home, source.build), scope)?.map(diagramInput);
    } catch (error) {
      if (error instanceof RangeError) throw new KnowledgeError(error.message, `ai-4-snow kb erd <table> -i ${source.instance}`);
      throw error;
    }
  };
  const page = serveRendered(source, id, render);
  if (!page)
    throw new KnowledgeError(`scope "${scope}" not found in the knowledge of "${source.instance}"`, `ai-4-snow kb find "${scope}" -i ${source.instance}`);
  if (!page.found) {
    const clusters = page.pages.length - 1;
    const hint =
      clusters > 0
        ? `the clusters are 1 to ${clusters}: ai-4-snow kb erd ${arg} --part <n> -i ${source.instance}`
        : `the scope fits one diagram: ai-4-snow kb erd ${arg} -i ${source.instance}`;
    throw new KnowledgeError(`the ERD of scope "${scope}" has no cluster ${part}`, hint);
  }
  return page.body;
}

/**
 * `kb erd <table>`: the inheritance page and the references ERD of a table.
 * `kb erd <scope> [--part <n>]`: the ERD of a scope (with more than 20 tables, the overview of
 * its clusters, and cluster n with --part). A name that is both a table and a scope means the
 * table; `scope:<name>` asks for the scope.
 */
export function erdView(source: PageSource, arg: string, options: DiagramViewOptions): string {
  const forceScope = arg.startsWith(SCOPE_PREFIX);
  const name = forceScope ? arg.slice(SCOPE_PREFIX.length) : arg;
  const part = options.part === undefined ? undefined : /^[1-9][0-9]{0,3}$/.test(options.part) ? Number(options.part) : Number.NaN;
  if (Number.isNaN(part)) throw new UsageError(`--part takes a cluster number (1, 2, …) with kb erd, not "${options.part}"`);
  const tables = tablesOf(source);
  if (!forceScope && tables.has(name)) {
    if (part !== undefined) throw new UsageError(`kb erd ${name} draws a table: --part only picks a cluster of a scope's ERD`);
    return tableErd(source, name);
  }
  if (!scopeExists(tables, name)) {
    throw new KnowledgeError(
      `"${name}" is neither a table nor a scope in the knowledge of "${source.instance}"`,
      `ai-4-snow kb find "${name}" -i ${source.instance}`,
    );
  }
  return scopeErd(source, name, part, arg);
}

/** The knowledge a table's state model and rule order need (its ancestry's fields and choices). */
function tableKnowledge(source: PageSource, table: string): Knowledge {
  const loaded = cardKnowledge(source, fileBase(table), table);
  if (!loaded)
    throw new KnowledgeError(`table "${table}" not found in the knowledge of "${source.instance}"`, `ai-4-snow kb search ${table} -i ${source.instance}`);
  return loaded.kb;
}

/** The process page of `table.field`, through the cache. */
function processPage(source: PageSource, kb: Knowledge, table: string, field: string): string {
  if (!stateModel(kb, table, field))
    throw new KnowledgeError(
      `field "${table}.${field}" not found in the knowledge of "${source.instance}"`,
      `ai-4-snow kb table ${table} -i ${source.instance}`,
    );
  return served(
    source,
    processPageId(table, field),
    () => {
      const input = processInput(kb, table, field);
      return input ? [input] : undefined;
    },
    () => new KnowledgeError(`field "${table}.${field}" not found in the knowledge of "${source.instance}"`),
  );
}

/** `kb process <table>[.<field>]`: the state model page; without a field, the first lifecycle field. */
export function processView(source: PageSource, arg: string): string {
  const dot = arg.lastIndexOf(".");
  const table = dot > 0 ? arg.slice(0, dot) : arg;
  const kb = tableKnowledge(source, table);
  const candidates = stateFields(kb, table);
  const field = dot > 0 ? arg.slice(dot + 1) : candidates[0];
  if (!field) {
    throw new KnowledgeError(
      `table "${table}" has no lifecycle field (a choice field named state, status, stage, substate or approval)`,
      `name the field: ai-4-snow kb process ${table}.<field> -i ${source.instance}`,
    );
  }
  const others = candidates.filter((f) => f !== field).sort(byCodePoint);
  return `${processPage(source, kb, table, field)}${others.length ? `\nOther lifecycle fields: ${others.map((f) => `kb process ${table}.${f}`).join(" · ")}\n` : ""}`;
}

/** `kb logic <table> [--diagrams]`: the business-rule order (a view, not a page: the table's logic part is the page). */
export function logicOrderView(source: PageSource, arg: string, options: DiagramViewOptions): string {
  const kb = tableKnowledge(source, arg);
  const model = brOrder(kb, arg);
  if (!model) throw new KnowledgeError(`table "${arg}" not found in the knowledge of "${source.instance}"`, `ai-4-snow kb search ${arg} -i ${source.instance}`);
  return logicView(kb, model, options.diagrams === true);
}

/** The view of a diagram sub-command. */
export function diagramView(source: PageSource, command: (typeof DIAGRAM_COMMANDS)[number], arg: string, options: DiagramViewOptions): string {
  if (command !== "erd" && options.part !== undefined) throw new UsageError(`--part is not an option of kb ${command}`);
  if (command !== "logic" && options.diagrams) throw new UsageError(`--diagrams is an option of kb logic; kb ${command} always draws its diagram`);
  if (command === "erd") return erdView(source, arg, options);
  if (command === "process") return processView(source, arg);
  return logicOrderView(source, arg, options);
}

/** True when `id` names a diagram or state-model page (`kb page`). */
export function isDiagramPageId(id: string): boolean {
  const text = id.replace(/\.md$/, "");
  return TABLE_DIAGRAM_ID.test(text) || SCOPE_DIAGRAM_ID.test(text) || PROCESS_ID.test(text);
}

/** `kb page diagrams/…` and `kb page processes/<table>--<field>`: one page by its id. */
export function diagramPage(source: PageSource, id: string): string {
  const text = id.replace(/\.md$/, "");
  const tables = tablesOf(source);
  const tableOf = (base: string): string | undefined =>
    tables.has(base) && fileBase(base) === base ? base : [...tables.keys()].find((t) => fileBase(t) === base);
  const missing = new KnowledgeError(`page "${text}" not found in the knowledge of "${source.instance}"`, `ai-4-snow kb find "<words>" -i ${source.instance}`);
  const table = TABLE_DIAGRAM_ID.exec(text);
  if (table) {
    const name = tableOf(table[1] ?? "");
    if (!name) throw missing;
    return tableDiagram(source, name, table[2] === "inheritance" ? "inheritance" : "table-erd");
  }
  const scope = SCOPE_DIAGRAM_ID.exec(text);
  if (scope) {
    const name = [...new Set([...tables.values()].map((t) => t.scope || "global"))].find((s) => fileBase(s) === scope[1]);
    if (!name) throw missing;
    return scopeErd(source, name, scope[2] ? Number(scope[2]) : undefined, `scope:${name}`);
  }
  const process = PROCESS_ID.exec(text);
  const name = process ? tableOf(process[1] ?? "") : undefined;
  if (!process || !name) throw missing;
  const kb = tableKnowledge(source, name);
  const field = ancestry(kb, name)
    .flatMap((t) => kb.fieldsByTable.get(t) ?? [])
    .map((f) => f.field ?? "")
    .find((f) => fileBase(f) === process[2]);
  if (!field) throw missing;
  return processPage(source, kb, name, field);
}
