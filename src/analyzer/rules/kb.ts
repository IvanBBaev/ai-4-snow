// Knowledge-backed rules (reviews/07 §4.6, §5.3; SAN-17, KNW-19, R-16; B-315): the script's
// tables, fields, dot-walks and compared values checked against the knowledge build of the
// instance it runs on. These findings are the schema preflight: there is no other checker.
//
// The rule checks names only when the CLI hands it a knowledge build of the selected instance;
// without one it reports only fields written as their labels (below). Lookups
// go through the knowledge access layer (src/knowledge/schema.ts), which reads one table's slice
// of fields.tsv at a time. Every finding but an impossible table name (below) is a warning; the
// policy turns the unknown table/field findings into blocks when the run asks for --write, and
// lowers all but the `certain` ones to info when the knowledge is stale, except on a protected
// instance
// (policy/prerun.ts). The names of the KB-UNKNOWN-TABLE, KB-UNKNOWN-FIELD and KB-FIELD-ON-CHILD
// findings (`schemaRef`) may be newer than the build, so the wrapper checks them on the instance
// before the script's first line (B-613, B-253); a name that no table a record may be on has is
// checked on every one of them. A table name no instance can have (other characters than
// letters, digits and _) cannot be checked, so its finding blocks and is `certain`. A field
// name in a filter or write-target position with a character outside [a-z0-9_.], as a label
// has (`Assignment group`, `Priority`), is no field name either: with or without knowledge its
// KB-UNKNOWN-FIELD is `certain`, a warning that --write refuses and nothing lowers (FIX-008).
// `A4S.count(table, query)` is checked as `new GlideAggregate(table)` with
// `addEncodedQuery(query)`. A field name with capitals is looked up in lower case: `Active` is
// reported against `active` (FIX-010).
//
// Precision first: a receiver the analyzer cannot type, a table name that is not a literal, a
// view or remote table, a table without field rows, a `ref_` downcast, a pseudo-field and a hop
// through a non-reference field (CORR-DOTWALK-UNKNOWN) are not reported. A table the script
// checks with isValid() or gs.tableExists() is not reported as unknown, but its fields are still
// checked; a field it checks with isValidField() is not reported on the receiver's tables
// (FIX-010).

import type { AnyNode, CallExpression, MemberExpression, NewExpression } from "../../../vendor/acorn/acorn.mjs";
import type { FieldDef, Schema } from "../../knowledge/schema.js";
import { staticPropertyName } from "../ast.js";
import { parseEncodedQuery, type FieldRole } from "../encoded-query.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import { suggest } from "../suggest.js";
import type { Confidence } from "../types.js";
import { globalName, type ValueSet } from "../values.js";
import type { WalkContext, WalkRule } from "../walk.js";
import { recordBindingKey } from "./write.js";

/** What the rule asks of a knowledge build; the access layer's Schema provides it. */
export type KnowledgeSchema = Pick<Schema, "hasTable" | "table" | "tableNames" | "fields" | "field" | "definedBelow" | "choices" | "describe">;

/** The knowledge build of the selected instance (B-302), as the CLI hands it to the analyzer. */
export interface AnalyzerKnowledge {
  schema: KnowledgeSchema;
  /** The build id, reported as `analysis.knowledge.build`. */
  build: string;
  /** Why the knowledge is stale (the B-312 detail); absent while it is current. */
  stale?: string;
}

/** The rules this module reports, for the policy's rule catalogue. */
export const KB_RULES: readonly RuleDef[] = [
  { id: "KB-UNKNOWN-TABLE", tier: "R", suppressible: true },
  { id: "KB-UNKNOWN-FIELD", tier: "R", suppressible: true },
  { id: "KB-FIELD-ON-CHILD", tier: "R", suppressible: true },
  { id: "KB-CHOICE-VALUE", tier: "R", suppressible: true },
  { id: "KB-REFERENCE-LITERAL", tier: "R", suppressible: true },
  { id: "KB-ENCODED-QUERY", tier: "R", suppressible: true },
  { id: "KB-STALE", tier: "R", suppressible: false },
];

type Role = "filter" | "read" | "write" | "order" | "group";

interface Use {
  node: AnyNode;
  /** How the script names it, for the message: `addQuery('u_x')`, `gr.u_x`. */
  how: string;
}

interface TableUse extends Use {
  table: string;
}

interface FieldUse extends Use {
  /** The tables the receiver may be on (a union of literals). */
  tables: string[];
  path: string;
  role: Role;
  /** The comparison operator, upper case, and the literal values compared. */
  op?: string;
  values?: string[];
  /** The record binding, for WRITE-UNVERIFIED-FILTER (filters only). */
  binding?: number | string;
  /** A member with capitals: reported only where its lower-case name is a field, since a method reference (`gr.getValue`) reads the same way. */
  caseOnly?: boolean;
}

const FIELD_PATH = /^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/;

/** Full-text search conditions (`addQuery('123TEXTQUERY321', 'term')`): no field to check. */
const TEXT_QUERY_FIELDS: ReadonlySet<string> = new Set(["123TEXTQUERY321", "IR_AND_OR_QUERY", "IR_OR_QUERY"]);

/** System fields every table has, whether or not the dictionary rows were extracted. */
const SYSTEM_FIELDS: ReadonlySet<string> = new Set([
  "sys_id",
  "sys_created_on",
  "sys_created_by",
  "sys_updated_on",
  "sys_updated_by",
  "sys_mod_count",
  "sys_class_name",
  "sys_domain",
  "sys_domain_path",
  "sys_tags",
]);

/** Names that are not dictionary fields but are valid on a record: catalog variables, metadata. */
const PSEUDO_FIELDS: ReadonlySet<string> = new Set(["variables", "sys_meta", "variable_pool"]);

/** Filter and write-target positions, where a field written as its label is a certain miss (FIX-008). */
const LABEL_ROLES: ReadonlySet<Role> = new Set<Role>(["filter", "write", "order", "group"]);

/** The first segment of a field path, before any pseudo-field, that no field name can be: one with a character outside [a-z0-9_]. */
function labelAt(path: string): number | undefined {
  const segments = path.split(".");
  for (let at = 0; at < segments.length; at++) {
    const segment = segments[at] ?? "";
    if (PSEUDO_FIELDS.has(segment)) return undefined;
    if (/[^a-z0-9_]/.test(segment)) return at;
  }
  return undefined;
}

/** Lower-case GlideRecord members that a dotted access may name without calling them. */
const RECORD_MEMBERS: ReadonlySet<string> = new Set([
  "next",
  "query",
  "get",
  "insert",
  "update",
  "initialize",
  "operation",
  "prototype",
  "constructor",
  "length",
]);

/** GlideRecord methods whose first argument is a field, and what they do with it. */
const RECORD_FIELD_METHODS: Readonly<Record<string, Role>> = {
  addNullQuery: "filter",
  addNotNullQuery: "filter",
  orderBy: "order",
  orderByDesc: "order",
  groupBy: "group",
  getValue: "read",
  getDisplayValue: "read",
  getElement: "read",
  setValue: "write",
  setDisplayValue: "write",
};

/** GlideAggregate methods whose second argument is a field. */
const AGGREGATE_FIELD_METHODS: Readonly<Record<string, Role>> = {
  addAggregate: "group",
  getAggregate: "read",
  orderByAggregate: "order",
};

/** GlideQuery methods whose first argument is a field. */
const QUERY_FIELD_METHODS: Readonly<Record<string, Role>> = {
  whereNull: "filter",
  whereNotNull: "filter",
  orWhereNull: "filter",
  orWhereNotNull: "filter",
  orderBy: "order",
  orderByDesc: "order",
  groupBy: "group",
  avg: "read",
  sum: "read",
  min: "read",
  max: "read",
};

const EQUALITY = new Set(["=", "!=", "IN", "NOT IN"]);
const LIST_OPERATORS = new Set(["IN", "NOT IN"]);
/** Operators whose condition keeps the rows that do not hold the value. */
const NEGATED = new Set(["!=", "NOT IN"]);
const SYS_ID = /^[0-9a-f]{32}$/;
/** A choice value shorter than this, the script's or a stored one, is a code within two edits of every other short code: no guess by spelling is made for it or offers it (FIX-012). */
const CHOICE_SPELLING = 3;

/** A compared value that the value checks leave alone: empty, NULL or computed at run time. */
const unchecked = (value: string): boolean => value === "" || value === "NULL" || /^javascript:/i.test(value);

/**
 * What a reference value that is no sys_id does to its condition (FIX-012): `=` and `IN` match no
 * record by it, `!=` and `NOT IN` exclude none by it. A list speaks for the whole condition only
 * when none of its values can match; otherwise only that value is void.
 */
function referenceConsequence(op: string, values: readonly string[], path: string): string {
  const whole = !LIST_OPERATORS.has(op) || values.every((v) => !unchecked(v) && !SYS_ID.test(v));
  if (NEGATED.has(op)) return whole ? `the condition excludes nothing: it matches every row whose ${path} has a value` : "it excludes no row";
  return whole ? "the condition matches no record" : "no record matches it";
}

/** Tables that references point at by name, not sys_id (the knowledge has no reference_key). */
const KEYED_BY_NAME: ReadonlySet<string> = new Set(["sys_glide_object"]);

/** A table or field name the wrapper can check on the instance; no table or field has any other. */
export const SCHEMA_NAME = /^[A-Za-z0-9_]+$/;

const unwrap = (node: AnyNode): AnyNode => (node.type === "ChainExpression" || node.type === "ParenthesizedExpression" ? unwrap(node.expression) : node);

function sourceName(node: AnyNode): string {
  const n = unwrap(node);
  if (n.type === "Identifier") return n.name;
  if (n.type === "MemberExpression" && !n.computed && n.property.type === "Identifier") {
    const object = sourceName(n.object);
    return object === "" ? "" : `${object}.${n.property.name}`;
  }
  return "";
}

/** The distinct tables of a receiver whose every value is a `kind` with a literal table. */
function tablesOf(values: ValueSet, kind: "GR" | "GQ"): string[] | undefined {
  const tables: string[] = [];
  for (const value of values) {
    if (value.kind !== kind || value.table === null) return undefined;
    if (!tables.includes(value.table)) tables.push(value.table);
  }
  return tables.length ? tables : undefined;
}

/** How a field resolved on one table; `column` is the field a name with capitals means in lower case. */
type Resolution =
  { ok: true; table: string; field?: FieldDef } | { ok: false; child: boolean; table: string; segment: string; at: number; below: string[]; column?: string };

/** The KB-* rules, as one rule of the shared walk; the checks run in `finish`. Without knowledge, only fields written as labels (FIX-008). */
export function kbRule(knowledge: AnalyzerKnowledge | undefined, options: { raw?: boolean } = {}): WalkRule {
  const tableUses: TableUse[] = [];
  const fieldUses: FieldUse[] = [];
  const queryUses: Array<Use & { query: string; tables: string[]; binding?: number | string }> = [];
  const guardedTables = new Set<string>();
  const guardedFields = new Set<string>();

  const literals = (node: AnyNode | undefined, ctx: WalkContext): string[] | undefined => {
    if (!node) return undefined;
    const n = unwrap(node);
    if (n.type === "Literal" && typeof n.value === "number") return [String(n.value)];
    const values = ctx.valueOf(n);
    return values.every((v) => v.kind === "Str") ? values.map((v) => (v as { value: string }).value) : undefined;
  };

  const field = (
    ctx: WalkContext,
    node: AnyNode | undefined,
    tables: string[],
    how: string,
    role: Role,
    extra: { op?: string | undefined; value?: AnyNode | undefined; receiver?: AnyNode } = {},
  ): void => {
    if (!node) return;
    const name = ctx.values.stringOf(node);
    if (name === undefined) return;
    const path = name.split("$")[0] ?? name;
    const label = LABEL_ROLES.has(role) && labelAt(path) !== undefined;
    if (TEXT_QUERY_FIELDS.has(path) || !(label || FIELD_PATH.test(path.toLowerCase()))) return;
    const use: FieldUse = { node, how: `${how}('${name}')`, tables, path, role };
    if (extra.op !== undefined && extra.value) {
      const values = literals(extra.value, ctx);
      if (values) Object.assign(use, { op: extra.op.toUpperCase(), values });
    }
    if (role === "filter" && extra.receiver) {
      const binding = recordBindingKey(extra.receiver, ctx.scopes);
      if (binding !== undefined) use.binding = binding;
    }
    fieldUses.push(use);
  };

  const recordCall = (node: CallExpression, method: string, receiver: AnyNode, tables: string[], ctx: WalkContext): void => {
    const args = node.arguments.map((a) => (a.type === "SpreadElement" ? undefined : a));
    if (method === "isValid") {
      for (const table of tables) guardedTables.add(table);
      return;
    }
    if (method === "isValidField") {
      const name = args[0] && ctx.values.stringOf(args[0]);
      // It vouches for the name on the receiver's tables only, never on every table (FIX-010).
      if (name) for (const table of tables) guardedFields.add(`${table}.${name}`);
      return;
    }
    if (method === "addEncodedQuery" || (method === "addQuery" && args.length === 1)) {
      const query = args[0] && ctx.values.stringOf(args[0]);
      if (query === undefined || !args[0]) return;
      const binding = recordBindingKey(receiver, ctx.scopes);
      queryUses.push({ node: args[0], how: `${method}()`, query, tables, ...(binding !== undefined ? { binding } : {}) });
      return;
    }
    if (method === "addQuery" || (method === "get" && args.length === 2)) {
      const three = args.length >= 3;
      const op = three ? args[1] && ctx.values.stringOf(args[1]) : "=";
      field(ctx, args[0], tables, method, "filter", { op, value: three ? args[2] : args[1], receiver });
      return;
    }
    const role = RECORD_FIELD_METHODS[method];
    if (role) {
      field(ctx, args[0], tables, method, role, { receiver });
      return;
    }
    const aggregate = AGGREGATE_FIELD_METHODS[method];
    if (aggregate) field(ctx, args[1], tables, method, aggregate);
  };

  const queryCall = (node: CallExpression, method: string, receiver: AnyNode, tables: string[], ctx: WalkContext): void => {
    const args = node.arguments.map((a) => (a.type === "SpreadElement" ? undefined : a));
    if (method === "where" || method === "orWhere") {
      const three = args.length >= 3;
      const op = three ? args[1] && ctx.values.stringOf(args[1]) : "=";
      field(ctx, args[0], tables, method, "filter", { op, value: three ? args[2] : args[1], receiver });
      return;
    }
    if (method === "select" || method === "selectOne") {
      for (const arg of args) field(ctx, arg, tables, method, "read");
      return;
    }
    const role = QUERY_FIELD_METHODS[method];
    if (role) field(ctx, args[0], tables, method, role, { receiver });
  };

  const tableUse = (ctx: WalkContext, node: AnyNode | undefined, how: string): void => {
    if (!node) return;
    const values = ctx.valueOf(node);
    for (const value of values) {
      if (value.kind === "Str") tableUses.push({ node, how: `${how}('${value.value}')`, table: value.value });
    }
  };

  const visitCall = (node: CallExpression, ctx: WalkContext): void => {
    const callee = unwrap(node.callee);
    if (callee.type !== "MemberExpression") return;
    const method = staticPropertyName(callee) ?? (callee.computed ? ctx.values.stringOf(callee.property) : undefined);
    if (method === undefined) return;
    const object = unwrap(callee.object);
    const global = globalName(object, ctx.scopes);
    const first = node.arguments[0]?.type === "SpreadElement" ? undefined : node.arguments[0];
    if (global === "gs" && method === "tableExists") {
      const table = first && ctx.values.stringOf(first);
      if (table) guardedTables.add(table);
      return;
    }
    if (global === "A4S" && method === "table") {
      tableUse(ctx, first, "A4S.table");
      return;
    }
    // A4S.count(table, query): the wrapper's new GlideAggregate(table) with addEncodedQuery(query) (B-253).
    const count = ctx.values.implicitAggregate(node);
    if (count) {
      tableUse(ctx, first, "A4S.count");
      const tables = tablesOf(count.record, "GR");
      const query = count.query && ctx.values.stringOf(count.query);
      if (tables && count.query && query !== undefined) queryUses.push({ node: count.query, how: "A4S.count()", query, tables });
      return;
    }
    const receiver = ctx.valueOf(object);
    const records = tablesOf(receiver, "GR");
    if (records) {
      recordCall(node, method, object, records, ctx);
      return;
    }
    const queries = tablesOf(receiver, "GQ");
    if (queries) queryCall(node, method, object, queries, ctx);
  };

  const visitNew = (node: NewExpression, ctx: WalkContext): void => {
    const values = ctx.valueOf(node);
    const value = values[0];
    if (!value || (value.kind !== "GR" && value.kind !== "GQ")) return;
    const first = node.arguments[0]?.type === "SpreadElement" ? undefined : node.arguments[0];
    tableUse(ctx, first, `new ${value.kind === "GR" ? value.class : "GlideQuery"}`);
  };

  // `gr.caller_id.name`: the longest member chain that is not itself a method call.
  const visitMember = (node: MemberExpression, ctx: WalkContext): void => {
    const parent = ctx.parent;
    if (parent && (parent.type === "CallExpression" || parent.type === "NewExpression") && parent.callee === node) return;
    if (parent?.type === "MemberExpression" && parent.object === node) {
      const ancestors = ctx.ancestors;
      const grand = ancestors[ancestors.length - 2];
      if (!(grand?.type === "CallExpression" && grand.callee === parent)) return;
    }
    const values = ctx.valueOf(node);
    const tables: string[] = [];
    let path: string | undefined;
    for (const value of values) {
      if (value.kind !== "Element" || value.table === null || (path !== undefined && path !== value.field)) return;
      path = value.field;
      if (!tables.includes(value.table)) tables.push(value.table);
    }
    if (path === undefined || RECORD_MEMBERS.has(path.split(".")[0] ?? "")) return;
    const role: Role = parent?.type === "AssignmentExpression" && parent.left === node ? "write" : "read";
    // A write to a member that no field name can be (FIX-008); a read with capitals may be a method (FIX-010).
    const label = role === "write" && labelAt(path) !== undefined;
    if (!label && !FIELD_PATH.test(path.toLowerCase())) return;
    fieldUses.push({
      node: node.property,
      how: sourceName(node) || path,
      tables,
      path,
      role,
      ...(path !== path.toLowerCase() && !label ? { caseOnly: true } : {}),
    });
  };

  return {
    name: "kb",
    enter: {
      CallExpression: visitCall,
      NewExpression: visitNew,
      MemberExpression: visitMember,
    },
    finish(ctx) {
      const reported = new Set<string>();
      const report = (
        rule: string,
        use: Use,
        message: string,
        more: {
          suggestions?: string[];
          fix?: string;
          confidence?: Confidence;
          binding?: number | string;
          schemaRef?: PolicyFinding["schemaRef"];
          /** `block`: blocks whatever the flags (B-253); `warn`: a warning that --write refuses (FIX-008). Nothing lowers either. */
          certain?: "block" | "warn";
        } = {},
      ): void => {
        const line = use.node.loc!.start.line;
        const column = use.node.loc!.start.column + 1;
        const key = `${rule}\u0000${line}\u0000${message}`;
        if (reported.has(key)) return;
        reported.add(key);
        const finding: PolicyFinding = { rule, action: "warn", resolve: "fix", line, column, snippet: ctx.source?.snippet(line, column) ?? "", message };
        if (more.fix) finding.fix = more.fix;
        if (more.suggestions?.length) finding.suggestions = more.suggestions;
        if (more.confidence) finding.confidence = more.confidence;
        if (more.binding !== undefined) finding.binding = more.binding;
        if (more.schemaRef) finding.schemaRef = more.schemaRef;
        if (more.certain) {
          if (more.certain === "block") finding.action = "block";
          finding.certain = true;
        }
        ctx.report(finding);
      };

      const consequence = (role: Role): string =>
        role === "filter"
          ? " The platform ignores a condition on an unknown field, so the query may match every row."
          : role === "write"
            ? " The platform ignores a write to an unknown field."
            : "";

      // FIX-008: a field written as its label, or with capitals or spaces, in a filter or
      // write-target position. No field has such a name, so the miss is certain, with or without
      // knowledge: neither stale knowledge, a comment, a guard nor --force lowers it. With
      // knowledge, `meant` is what the record's table has: the field whose label it is, the field
      // it is in lower case, or a did-you-mean.
      const reportLabel = (use: FieldUse, at: number, meant?: { table: string; names: string[]; how: "label" | "case" | "near" }): void => {
        const segments = use.path.split(".");
        const segment = segments[at] ?? "";
        const prefix = segments.slice(0, at).join(".");
        const names = meant?.names ?? [];
        const suggestions = names.map((name) => (prefix ? `${prefix}.${name}` : name));
        const full = names.map((name) => `${meant?.table}.${name}`);
        const means =
          !full.length || meant?.how === "near"
            ? ""
            : meant?.how === "label"
              ? ` It is the label of ${full.join(", ")}.`
              : ` In lower case it is ${full.join(", ")}.`;
        report(
          "KB-UNKNOWN-FIELD",
          use,
          `${use.how}: '${segment}' is not a field name: field names have only lower-case letters, digits and _.${means}${consequence(use.role)}`,
          {
            ...(suggestions.length ? { suggestions } : {}),
            fix: !suggestions.length
              ? "Use the field's name (lower-case letters, digits and _), not its label."
              : meant?.how === "near"
                ? `Did you mean ${suggestions.join(" or ")}? Check with ai-4-snow kb table ${meant.table}.`
                : `Use ${suggestions.join(" or ")}.`,
            ...(use.binding !== undefined ? { binding: use.binding } : {}),
            ...(meant ? { schemaRef: { table: meant.table, field: segment, suggestions: full } } : {}),
            certain: "warn",
          },
        );
      };
      const reportLabels = (meaning?: (table: string, use: FieldUse, at: number) => Parameters<typeof reportLabel>[2]): void => {
        for (const use of fieldUses) {
          const at = LABEL_ROLES.has(use.role) ? labelAt(use.path) : undefined;
          if (at === undefined) continue;
          if (meaning) for (const table of use.tables) reportLabel(use, at, meaning(table, use, at));
          else reportLabel(use, at);
        }
      };
      if (!knowledge) {
        reportLabels();
        return;
      }

      const { schema } = knowledge;
      const built = schema.describe();
      // B-253: a name created after discover is not in the knowledge; the wrapper checks every
      // such name on the instance before the script's first line. --raw has no wrapper.
      const newer =
        ` It may be newer than knowledge build ${knowledge.build}` +
        (options.raw
          ? "; --raw cannot check it on the instance."
          : ": the run checks it on the instance before the script's first line and stops if it is missing.");
      // FIX-010: a name with capitals is no newer field, but the run checks it all the same.
      const lowerCase = options.raw
        ? " --raw cannot check it on the instance."
        : " The run checks it on the instance before the script's first line and stops if it is missing.";
      const touched = new Set(tableUses.map((u) => u.table).filter((t) => schema.hasTable(t)));

      // A table guard (isValid(), gs.tableExists()) proves only that the table exists: it silences
      // its KB-UNKNOWN-TABLE below, never the checks of its fields (FIX-010).
      const checkable = (table: string): boolean => {
        const def = schema.table(table);
        return Boolean(def) && def!.kind === "table" && schema.fields(table).length > 0;
      };

      const resolve = (start: string, path: string): Resolution => {
        const segments = path.split(".");
        let table = start;
        for (let at = 0; at < segments.length; at++) {
          const segment = segments[at] ?? "";
          if (PSEUDO_FIELDS.has(segment) || segment.startsWith("ref_") || !checkable(table)) return { ok: true, table };
          const def = schema.field(table, segment);
          if (!def) {
            const guarded = guardedFields.has(`${table}.${segment}`) || guardedFields.has(`${start}.${segments.slice(0, at + 1).join(".")}`);
            if (SYSTEM_FIELDS.has(segment) || guarded) return { ok: true, table };
            const lower = segment.toLowerCase();
            if (lower !== segment && (SYSTEM_FIELDS.has(lower) || schema.field(table, lower)))
              return { ok: false, child: false, table, segment, at, below: [], column: lower };
            const below = schema.definedBelow(table, segment);
            return { ok: false, child: below.length > 0, table, segment, at, below };
          }
          if (at === segments.length - 1) return { ok: true, table, field: def };
          if (def.type !== "reference" || !def.reference) return { ok: true, table };
          table = def.reference;
        }
        return { ok: true, table };
      };

      const checkValues = (use: FieldUse, table: string, def: FieldDef): void => {
        if (!use.op || !use.values || !EQUALITY.has(use.op)) return;
        const values = use.values.flatMap((v) => (LIST_OPERATORS.has(use.op!) ? v.split(",") : [v])).map((v) => v.trim());
        let consequence: string | undefined;
        for (const value of values) {
          if (unchecked(value)) continue;
          if (def.type === "reference" && def.reference) {
            if (SYS_ID.test(value) || KEYED_BY_NAME.has(def.reference)) continue;
            const display = schema.fields(def.reference).find((f) => f.display)?.field ?? "name";
            consequence ??= referenceConsequence(use.op, values, use.path);
            report(
              "KB-REFERENCE-LITERAL",
              use,
              `${use.how}: ${def.field} is a reference to ${def.reference}, which stores a sys_id; '${value}' is not one, so ${consequence}.`,
              {
                suggestions: [`${use.path}.${display}`],
                fix: `Compare ${use.path}.${display} with the display value, or look the record up and use its sys_id.`,
              },
            );
            continue;
          }
          const choices = schema.choices(table, def.field);
          if (!choices.length || choices.some((c) => c.value === value)) continue;
          const byLabel = choices.find((c) => c.label.trim().toLowerCase() === value.toLowerCase());
          if (byLabel) {
            report(
              "KB-CHOICE-VALUE",
              use,
              `${use.how}: '${value}' is the label of a choice of ${table}.${def.field}; the stored value is '${byLabel.value}'.`,
              {
                suggestions: [byLabel.value],
                fix: `Compare with the stored value '${byLabel.value}'.`,
              },
            );
            continue;
          }
          const listed = choices
            .slice(0, 6)
            .map((c) => `${c.value} (${c.label})`)
            .join(", ");
          report("KB-CHOICE-VALUE", use, `${use.how}: '${value}' is not a choice value of ${table}.${def.field} in the knowledge (${built}).`, {
            // FIX-012: a short code gets a suggestion only in other letter case or from a label, never by its spelling.
            suggestions: suggest(
              value,
              choices.map((c) => ({ name: c.value, label: c.label })),
              { spellingFrom: CHOICE_SPELLING },
            ),
            fix: `Use a stored value: ${listed}${choices.length > 6 ? ", …" : ""}.`,
            confidence: "medium",
          });
        }
      };

      const checkField = (use: FieldUse): void => {
        if (LABEL_ROLES.has(use.role) && labelAt(use.path) !== undefined) return;
        const results = use.tables.map((table) => resolve(table, use.path));
        const ok = results.find((r): r is Extract<Resolution, { ok: true }> => r.ok);
        if (ok) {
          if (use.tables.length === 1 && ok.field) checkValues(use, ok.table, ok.field);
          return;
        }
        // No table the record may be on has the name: it is reported and checked on every one of
        // them, not only the first (B-253). When one has it, a variable reused for another table
        // is the likely reading, and nothing is reported.
        for (const miss of results as Array<Extract<Resolution, { ok: false }>>) if (!use.caseOnly || miss.column) reportMiss(use, miss);
      };

      const reportMiss = (use: FieldUse, miss: Extract<Resolution, { ok: false }>): void => {
        const segments = use.path.split(".");
        const walked = miss.at > 0 ? ` (reached through ${segments.slice(0, miss.at).join(".")})` : "";
        const union = use.tables.length > 1 ? ` The record may be on any of ${use.tables.join(", ")}.` : "";
        if (miss.child) {
          const where = miss.below.slice(0, 3).join(", ") + (miss.below.length > 3 ? ", …" : "");
          report(
            "KB-FIELD-ON-CHILD",
            use,
            `${use.how}: '${miss.segment}' is not a field of ${miss.table}${walked}; only its child table(s) ${where} define it.${union}${consequence(use.role)}${newer}`,
            {
              suggestions: miss.below.slice(0, 3),
              fix: miss.at === 0 ? `Query ${miss.below[0]} instead of ${miss.table}.` : `Dot-walk to a field that ${miss.table} has.`,
              ...(use.binding !== undefined ? { binding: use.binding } : {}),
              schemaRef: { table: miss.table, field: miss.segment, suggestions: miss.below.slice(0, 3).map((child) => `${child}.${miss.segment}`) },
            },
          );
          return;
        }
        const names = miss.column
          ? [miss.column]
          : suggest(
              miss.segment,
              schema.fields(miss.table).map((f) => ({ name: f.field, label: f.label })),
            );
        const prefix = segments.slice(0, miss.at).join(".");
        const suggestions = names.map((name) => (prefix ? `${prefix}.${name}` : name));
        report(
          "KB-UNKNOWN-FIELD",
          use,
          miss.column
            ? `${use.how}: ${miss.table}${walked} has no field '${miss.segment}': field names are lower case, and its field is '${miss.column}'.${union}${consequence(use.role)}${lowerCase}`
            : `${use.how}: ${miss.table}${walked} has no field '${miss.segment}', nor do its parent tables, in the knowledge (${built}).${union}${consequence(use.role)}${newer}`,
          {
            ...(suggestions.length ? { suggestions } : {}),
            fix: miss.column
              ? `Use ${suggestions[0]}: field names are lower case.`
              : suggestions.length
                ? `Did you mean ${suggestions.join(" or ")}? Check with ai-4-snow kb table ${miss.table}.`
                : `Check the field names with ai-4-snow kb table ${miss.table}.`,
            ...(use.binding !== undefined ? { binding: use.binding } : {}),
            schemaRef: { table: miss.table, field: miss.segment, suggestions: names.map((name) => `${miss.table}.${name}`) },
          },
        );
      };

      const roleOf = (role: FieldRole): Role => (role === "orderBy" ? "order" : role === "groupBy" ? "group" : "filter");

      // FIX-008: a field written as its label needs no knowledge to be reported; a knowledge read
      // that fails only loses what it means.
      reportLabels((table, use, at) => {
        try {
          const miss = resolve(table, use.path);
          if (miss.ok || miss.at !== at) return undefined;
          const fields = schema.fields(miss.table);
          const label = fields.filter((f) => f.label.trim().toLowerCase() === miss.segment.toLowerCase()).map((f) => f.field);
          if (label.length) return { table: miss.table, names: label.slice(0, 3), how: "label" };
          if (miss.column) return { table: miss.table, names: [miss.column], how: "case" };
          return {
            table: miss.table,
            names: suggest(
              miss.segment,
              fields.map((f) => ({ name: f.field, label: f.label })),
            ),
            how: "near",
          };
        } catch {
          return undefined;
        }
      });

      // A knowledge read that fails must not stop the analysis: the KB checks are skipped.
      try {
        for (const use of tableUses) {
          if (schema.hasTable(use.table) || guardedTables.has(use.table)) continue;
          const names = suggest(
            use.table,
            schema.tableNames().map((name) => ({ name, label: schema.table(name)?.label ?? "" })),
            { prefer: touched },
          );
          const fix = names.length ? `Did you mean ${names.join(" or ")}? Look tables up with ai-4-snow kb find.` : "Look the table up with ai-4-snow kb find.";
          // No instance has such a table, and the wrapper cannot check it: certain, whatever the knowledge's state.
          if (!SCHEMA_NAME.test(use.table)) {
            report("KB-UNKNOWN-TABLE", use, `${use.how}: '${use.table}' cannot be a table name (only letters, digits and _), so no instance has it.`, {
              ...(names.length ? { suggestions: names } : {}),
              fix,
              certain: "block",
            });
            continue;
          }
          report("KB-UNKNOWN-TABLE", use, `${use.how}: the table ${use.table} is not in the knowledge of this instance (${built}).${newer}`, {
            ...(names.length ? { suggestions: names } : {}),
            fix,
            schemaRef: { table: use.table, suggestions: names },
          });
        }
        for (const use of queryUses) {
          const parsed = parseEncodedQuery(use.query);
          for (const error of parsed.errors) {
            report("KB-ENCODED-QUERY", use, `${use.how}: ${error.message}.`, {
              fix: "Join conditions with ^ (AND), ^OR or ^NQ and use the condition-builder operators (=, !=, IN, LIKE, …).",
            });
          }
          const compared = new Map<object, { op: string; value: string }>();
          for (const group of parsed.groups) {
            for (const term of group.terms) {
              if (term.field && term.operator && term.value !== undefined && !term.script) compared.set(term.field, { op: term.operator, value: term.value });
            }
          }
          for (const ref of parsed.fields) {
            const cmp = compared.get(ref);
            checkField({
              node: use.node,
              how: `${use.how} field '${ref.name}'`,
              tables: use.tables,
              path: ref.name,
              role: roleOf(ref.role),
              ...(cmp ? { op: cmp.op, values: [cmp.value] } : {}),
              ...(use.binding !== undefined && ref.role !== "orderBy" && ref.role !== "groupBy" ? { binding: use.binding } : {}),
            });
          }
        }
        for (const use of fieldUses) checkField(use);
      } catch {
        return;
      }
      if (knowledge.stale && (tableUses.length || fieldUses.length || queryUses.length)) {
        // Line 0: about the knowledge, not a source line.
        ctx.report({
          rule: "KB-STALE",
          action: "info",
          resolve: "fix",
          line: 0,
          column: 0,
          snippet: "",
          message: `The knowledge of this instance is stale (${knowledge.stale}), so the KB findings may be out of date. Ask the user whether to rebuild it with ai-4-snow discover.`,
        });
      }
    },
  };
}
