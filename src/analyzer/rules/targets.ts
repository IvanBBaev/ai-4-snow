// The script's literal write targets (B-034; OD-53 I4-U3). Pure: no I/O.
//
// One walk rule that reports nothing: it collects the tables a script writes records to (a table
// the analyzer resolves to a literal, with the ops its write methods run), the fields the script
// sets on records of those tables, and the system properties it sets by a literal name. The CLI
// hands them to the wrapper, whose `before()` checks them against its copy of the never list
// before the script's first line: a second place for the list (defence in depth), not a
// replacement for the analyzer's rule (rules/never.ts), which also judges the writes it cannot
// resolve. A target here is one the never rule sees as well, so `before()` refuses nothing the
// analyzer lets through on its own. For a table the list narrows to fields, the target carries the
// fields the never rule counts as set anywhere in the script, and a field it cannot name, as the
// rule judged them (FIX-062 review round 1): a method chosen at run time, a setter taken without a
// call, a record handed over. A TableUtils drop is every op on its table, with a field the analysis
// cannot name (FIX-154). With the run's knowledge, a table that extends the MFA row's `sys_user`
// is such a table too, and a target carries its ancestors where they decide what `before()` does
// with the row's parts: a table that extends one, or one that sets a field whose name holds a part
// (FIX-287); a target without them is one whose hierarchy the run does not know. It also carries the
// fields of a password or secret type the run may set there, by the run's knowledge (B-946).

import type { AnyNode, AssignmentExpression, CallExpression, MemberExpression } from "../../../vendor/acorn/acorn.mjs";
import { effectsAt, stripGlobal } from "../api.js";
import { staticPropertyName } from "../ast.js";
import { parseEncodedQuery } from "../encoded-query.js";
import type { WriteOp, WriteTargets } from "../types.js";
import { aliasedGlobalName, globalName, type AbstractValue } from "../values.js";
import type { WalkContext, WalkRule } from "../walk.js";
import { isNeverFieldTable, neverDropHits, neverExtensionPartIn, neverKnowledgePlace, normalizeNeverName, type NeverPlace } from "../../never/index.js";
import type { AnalyzerKnowledge } from "./kb.js";
import { isNeverMethod, isTableDrop, neverGlobalOps, neverMethodOps, unlistedDropTables, type NeverFieldsSink } from "./never.js";

/** Where the rule leaves its result: set in `finish`, when the walk ran to its end; the never rule leaves its fields beside it. */
export interface TargetsSink extends NeverFieldsSink {
  targets?: WriteTargets;
}

const FIELD_SETTERS: ReadonlySet<string> = new Set(["setValue", "setDisplayValue"]);
/** GlideQuery's writes whose first argument is the object of the fields they set. */
const GLIDE_QUERY_WRITES: ReadonlySet<string> = new Set(["insert", "update", "insertOrUpdate", "updateMultiple"]);
const OP_ORDER: readonly WriteOp[] = ["insert", "update", "delete"];

const unwrap = (node: AnyNode): AnyNode => (node.type === "ChainExpression" || node.type === "ParenthesizedExpression" ? unwrap(node.expression) : node);

/** The literal tables of the records a value may be. */
const recordTables = (values: readonly AbstractValue[]): string[] =>
  values.flatMap((v) => ((v.kind === "GR" || v.kind === "GQ") && v.table !== null ? [v.table] : []));

interface TableTargets {
  ops: Set<WriteOp>;
  fields: Set<string>;
  fieldsUnknown: boolean;
  /** The table's ancestors, by the run's knowledge, where they decide `before()`'s hierarchy rule (FIX-287). */
  ancestors?: string[];
  /** The fields the run may set there whose dictionary type is one of the never list's `fieldTypes`, by the run's knowledge (B-946). */
  secretFields?: string[];
}

/** The targets of two pieces of code as one: the script's and those of its `javascript:` values' scripts (FIX-113). */
export function mergeTargets(a: WriteTargets | undefined, b: WriteTargets | undefined): WriteTargets | undefined {
  if (!a || !b) return a ?? b;
  const tables = new Map<string, TableTargets>();
  for (const target of [...a.tables, ...b.tables]) {
    const entry = tables.get(target.table) ?? { ops: new Set<WriteOp>(), fields: new Set<string>(), fieldsUnknown: false };
    for (const op of target.ops) entry.ops.add(op);
    for (const field of target.fields ?? []) entry.fields.add(field);
    entry.fieldsUnknown ||= target.fieldsUnknown === true;
    if (target.ancestors) entry.ancestors = target.ancestors;
    if (target.secretFields) entry.secretFields = [...new Set([...(entry.secretFields ?? []), ...target.secretFields])].sort();
    tables.set(target.table, entry);
  }
  return {
    tables: [...tables.entries()].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([table, entry]) => targetOf(table, entry)),
    properties: [...new Set([...a.properties, ...b.properties])].sort(),
    ...(a.recordKeys || b.recordKeys ? { recordKeys: [...new Set([...(a.recordKeys ?? []), ...(b.recordKeys ?? [])])] } : {}),
  };
}

/** One table's target as `before()` reads it. */
const targetOf = (table: string, entry: TableTargets): WriteTargets["tables"][number] => ({
  table,
  ops: OP_ORDER.filter((op) => entry.ops.has(op)),
  ...(entry.fields.size > 0 ? { fields: [...entry.fields].sort() } : {}),
  ...(entry.fieldsUnknown ? { fieldsUnknown: true as const } : {}),
  ...(entry.ancestors ? { ancestors: entry.ancestors } : {}),
  ...(entry.secretFields ? { secretFields: entry.secretFields } : {}),
});

/** The literal write targets of a script, as one rule of the shared walk; `knowledge`: the run's, for the instance's table hierarchy (FIX-287). */
export function targetsRule(sink: TargetsSink, knowledge?: AnalyzerKnowledge): WalkRule {
  const tables = new Map<string, TableTargets>();
  const properties = new Set<string>();
  const place: NeverPlace = neverKnowledgePlace(knowledge?.schema);

  const tableOf = (table: string): TableTargets => {
    const name = normalizeNeverName(table);
    let entry = tables.get(name);
    if (!entry) {
      entry = { ops: new Set(), fields: new Set(), fieldsUnknown: false };
      tables.set(name, entry);
    }
    return entry;
  };
  const addOps = (names: Iterable<string | null>, ops: readonly WriteOp[]): void => {
    for (const name of names) if (name !== null) for (const op of ops) tableOf(name).ops.add(op);
  };
  /** A field set on records of `names`; `undefined` is a field the analyzer cannot name. */
  const addField = (names: readonly string[], field: string | undefined): void => {
    for (const name of names) {
      if (field === undefined) tableOf(name).fieldsUnknown = true;
      else tableOf(name).fields.add(normalizeNeverName(field));
    }
  };
  const argText = (node: AnyNode | undefined, ctx: WalkContext): string | undefined =>
    node && node.type !== "SpreadElement" ? ctx.values.stringOf(node) : undefined;
  const memberName = (node: MemberExpression, ctx: WalkContext): string | undefined =>
    staticPropertyName(node) ?? (node.computed ? ctx.values.stringOf(node.property) : undefined);

  /** The keys of a GlideQuery write's object literal; anything else sets fields named at run time. */
  const objectFields = (names: readonly string[], arg: AnyNode | undefined, ctx: WalkContext): void => {
    const object = arg ? unwrap(arg) : undefined;
    if (object?.type !== "ObjectExpression") {
      addField(names, undefined);
      return;
    }
    for (const property of object.properties) {
      if (property.type === "SpreadElement") addField(names, undefined);
      else if (property.computed) addField(names, ctx.values.stringOf(property.key));
      else addField(names, property.key.type === "Identifier" ? property.key.name : property.key.type === "Literal" ? String(property.key.value) : undefined);
    }
  };

  /** The objects of the enclosing `with` statements, innermost last. */
  const withObjects: AnyNode[] = [];
  /** A name the script does not bind: inside `with`, it may be a member of the object. */
  const unbound = (id: AnyNode, ctx: WalkContext): boolean => {
    if (id.type !== "Identifier") return false;
    const binding = ctx.scopes.resolve(id);
    return !binding || binding.kind === "implicit";
  };

  /** `name(…)` inside `with (object)`: a write method or field setter of a record, or `setProperty` of `gs`. */
  const withCall = (name: string, node: CallExpression, ctx: WalkContext): void => {
    for (const object of withObjects) {
      const values = ctx.values.valueOf(object);
      if (isNeverMethod(name)) addOps(recordTables(values), neverMethodOps(name));
      if (FIELD_SETTERS.has(name))
        addField(
          values.flatMap((v) => (v.kind === "GR" && v.table !== null ? [v.table] : [])),
          argText(node.arguments[0], ctx),
        );
      if (name === "setProperty" && globalName(object, ctx.scopes) === "gs") {
        const arg = node.arguments[0];
        if (arg && arg.type !== "SpreadElement") for (const v of ctx.values.valueOf(arg)) if (v.kind === "Str") properties.add(normalizeNeverName(v.value));
      }
    }
  };

  /** Record writes, property writes and field setters of a call. */
  const call = (node: CallExpression, ctx: WalkContext): void => {
    for (const match of effectsAt(node, ctx)) {
      const entry = match.entry;
      if (entry.kind !== "method") continue;
      // A TableUtils drop deletes its table with every record and field (FIX-154): every op, a field the analysis cannot name.
      if (isTableDrop(entry)) {
        let tables = match.tables;
        // A drop the API page does not list names no table argument (review round 1): the table its
        // TableUtils was made for, and an argument that names a listed table.
        if (tables.length === 0) {
          const callee = unwrap(node.callee);
          const own = (callee.type === "MemberExpression" ? ctx.values.valueOf(callee.object) : []).flatMap((v) =>
            v.kind === "Class" && typeof v.table === "string" ? [v.table] : [],
          );
          const args = node.arguments.map((arg) => (arg.type === "SpreadElement" ? undefined : ctx.values.valueOf(arg)));
          const named = unlistedDropTables([], args).filter((table): table is string => table !== null && neverDropHits(table).length > 0);
          tables = [...own, ...named];
        }
        for (const table of tables) {
          if (table === null) continue;
          addOps([table], OP_ORDER);
          tableOf(table).fieldsUnknown = true;
        }
      }
      if (entry.dml) {
        addOps(match.tables, neverMethodOps(entry.method));
        // A GlideQuery write run without its call (FIX-106): the fields of its own first argument, as below.
        if (match.run && entry.class === "GlideQuery" && GLIDE_QUERY_WRITES.has(entry.method))
          objectFields(
            match.tables.filter((table) => table !== null),
            match.run.args[0],
            ctx,
          );
        // The wrapper's helpers (`A4S.mustInsert(gr)`): the record is the argument.
        if (entry.class === "A4S") {
          const arg = node.arguments[0];
          if (arg && arg.type !== "SpreadElement") addOps(recordTables(ctx.values.valueOf(arg)), neverMethodOps(entry.method));
        }
      }
      if (entry.rule === "WRITE-PROPERTY") {
        const arg = match.run ? match.run.args[0] : node.arguments[0];
        if (arg && arg.type !== "SpreadElement") {
          for (const v of ctx.values.valueOf(arg)) if (v.kind === "Str") properties.add(normalizeNeverName(v.value));
        }
      }
    }
    const callee = unwrap(node.callee);
    // Inside `with (record) { … }`, a call of a name the script does not bind is a method of the record, as the never rule reads it.
    if (callee.type === "Identifier") {
      if (withObjects.length > 0 && unbound(callee, ctx)) withCall(callee.name, node, ctx);
      return;
    }
    if (callee.type !== "MemberExpression") return;
    const name = memberName(callee, ctx);
    if (name === undefined) return;
    const receiver = ctx.values.valueOf(callee.object);
    // `GlideProperties.set(name, v)`, also through an alias: a property write, matched here whatever the catalogue holds.
    if (name === "set" && stripGlobal(globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes) ?? "") === "GlideProperties") {
      const arg = node.arguments[0];
      if (arg && arg.type !== "SpreadElement") {
        for (const v of ctx.values.valueOf(arg)) if (v.kind === "Str") properties.add(normalizeNeverName(v.value));
      }
    }
    if (name === "applyEncodedQuery" || name === "applyTemplate") {
      // An encoded query's fields are set; a template's, or a query the analyzer cannot read, are named at run time.
      const records = receiver.flatMap((v) => (v.kind === "GR" && v.table !== null ? [v.table] : []));
      const query = name === "applyEncodedQuery" ? argText(node.arguments[0], ctx) : undefined;
      const parsed = query === undefined ? undefined : parseEncodedQuery(query);
      if (records.length > 0) {
        // A field written as a label (FIX-034) is one the analyzer cannot name, as the never rule reads it.
        if (!parsed || parsed.errors.length > 0 || parsed.labels.length > 0) addField(records, undefined);
        for (const field of parsed?.fields ?? []) addField(records, field.path[0]);
      }
    }
    if (FIELD_SETTERS.has(name)) {
      // `gr.setValue(f, v)` on a record; `gr.f.setValue(v)` on an element.
      const records = receiver.flatMap((v) => (v.kind === "GR" && v.table !== null ? [v.table] : []));
      if (records.length > 0) addField(records, argText(node.arguments[0], ctx));
      for (const v of receiver) if (v.kind === "Element" && v.table !== null) addField([v.table], v.path[0]);
    }
    if (GLIDE_QUERY_WRITES.has(name)) {
      const queries = receiver.flatMap((v) => (v.kind === "GQ" && v.table !== null ? [v.table] : []));
      if (queries.length > 0) objectFields(queries, node.arguments[0], ctx);
    }
  };

  /**
   * `gr.f = v`, `gr['f'] = v`: a field set on a record. Inside `with (gr) { … }`, a name the script
   * does not bind may be a field of the record: it counts as one, as the never rule counts it.
   */
  const assignment = (node: AssignmentExpression, ctx: WalkContext): void => {
    const left = unwrap(node.left);
    if (left.type === "Identifier") {
      if (withObjects.length === 0 || !unbound(left, ctx)) return;
      for (const object of withObjects) {
        const records = ctx.values.valueOf(object).flatMap((v) => (v.kind === "GR" && v.table !== null ? [v.table] : []));
        if (records.length > 0) addField(records, left.name);
      }
      return;
    }
    if (left.type !== "MemberExpression") return;
    const records = ctx.values.valueOf(left.object).flatMap((v) => (v.kind === "GR" && v.table !== null ? [v.table] : []));
    if (records.length > 0) addField(records, memberName(left, ctx));
  };

  /** A global that takes its table as an argument (`new GlideMultipleDelete('t')`). */
  const global = (node: AnyNode, ctx: WalkContext): void => {
    for (const match of effectsAt(node, ctx)) {
      if (match.entry.kind === "global" && match.entry.tableArg !== undefined) addOps(match.tables, neverGlobalOps(match.entry.name));
    }
  };

  return {
    name: "targets",
    enter: {
      CallExpression: call,
      AssignmentExpression: assignment,
      WithStatement(node) {
        withObjects.push(node.object);
      },
      Identifier: global,
      MemberExpression: global,
    },
    leave: {
      WithStatement() {
        withObjects.pop();
      },
    },
    finish() {
      const never = sink.neverFields;
      // The records a write's references name are written too (B-946 review round 1).
      for (const [table, fields] of sink.neverReferenced ?? []) {
        addOps([table], ["insert", "update"]);
        for (const field of fields) addField([table], field);
      }
      for (const [table, entry] of tables) {
        if (entry.ops.size === 0) continue;
        // The ancestors of a table the knowledge has extend the MFA row's, or one that sets a field whose name holds a part (FIX-287).
        const hierarchy = place.hierarchy;
        const chain = hierarchy?.ancestors(table);
        if (chain && (hierarchy?.extending.has(table) || [...entry.fields].some((field) => neverExtensionPartIn(field) !== undefined)))
          entry.ancestors = [...chain];
        if (!isNeverFieldTable(table, place)) continue;
        for (const name of never?.names() ?? []) entry.fields.add(name);
        // Without the never rule's fields, any field may be set: fail closed.
        if (!never || never.unnamed()) entry.fieldsUnknown = true;
        // The instance's field types are the run's knowledge's: before() cannot tell them itself (B-946).
        const secret = (place.typed?.(table) ?? []).flatMap((hit) => hit.matcher.fields ?? []).filter((name) => entry.fieldsUnknown || entry.fields.has(name));
        if (secret.length > 0) entry.secretFields = [...new Set(secret)].sort();
      }
      const written = [...tables.entries()]
        .filter(([, entry]) => entry.ops.size > 0)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([table, entry]) => targetOf(table, entry));
      // The sys_ids before() reads (FIX-273), which the never rule leaves beside its fields.
      const keys = sink.recordKeys ?? [];
      if (written.length > 0 || properties.size > 0 || keys.length > 0)
        sink.targets = { tables: written, properties: [...properties].sort(), ...(keys.length > 0 ? { recordKeys: [...keys] } : {}) };
    },
  };
}
