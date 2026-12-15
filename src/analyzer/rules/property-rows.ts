// Which row of `sys_properties` a write reaches (FIX-048), for the never list (never.ts): the list
// refuses such a write unless the script shows that its row is not `ai4snow.policy` nor another
// listed property. Pure: no I/O.
//
// The answer is yes only for a record the script keeps in one variable, created in place on a table
// named there, and used in the ways this module knows:
//   - each row it loads is named: `get('name', <name>)`, or a query with a condition that keeps
//     named rows only (`addQuery('name', <name>)`, with `=`, `IN` or `STARTSWITH`, its
//     `addOrCondition` alternatives on the name too, or an encoded query whose every `^NQ` part has
//     one) and that runs before the query on every path to it: a statement of a block the query is
//     in, with no `get` or `initialize` between them. `updateMultiple` and `deleteMultiple` run the
//     query themselves;
//   - each name it gives the row (`p.name = …`, `setValue('name', …)`) is handed back, and the
//     caller judges it as it judges the name given to `gs.setProperty`;
//   - there is at least one such name: a write with none (no filter, a `sys_id`, an insert without
//     a name) is refused.
// A GlideQuery counts when its chain is written out from `new GlideQuery('sys_properties')`: a
// `where` on the name before an update or a delete, a name in the object of an insert.
// Everything else is no (fail closed): a filter by `LIKE`, by another field or by a value the
// analyzer cannot resolve, a record handed to other code, returned, aliased or kept elsewhere, a
// method or a field named at run time, a method this module does not know, a `with` in the script,
// a name the script may also write through the global object (global-names.ts).

import type { AnyNode, CallExpression, MemberExpression, Program } from "../../../vendor/acorn/acorn.mjs";
import { isFunction, staticPropertyName, unwrap } from "../ast.js";
import { parseEncodedQuery, type QueryTerm } from "../encoded-query.js";
import { neverPropertyHit, neverPropertyMayStart, normalizeNeverName } from "../../never/index.js";
import type { Binding, Scope, ScopeAnalysis } from "../scope.js";
import { aliasedGlobalName, globalName, mayBeOther } from "../values.js";
import { walk, type FinishContext, type WalkContext, type WalkRule } from "../walk.js";
import { globalNames, valueParts } from "./global-names.js";
import { armsOf, recordTracker, type MemberUse, type RecordUse } from "./records.js";

/** The names a write gives its row, or undefined when the row may be any. */
export type RowNames = readonly AnyNode[] | undefined;

export interface PropertyRows {
  /** The names the script gives the row `method` writes when it is called on `record`; undefined when the row may be a listed property's. */
  namesOf(record: AnyNode, method: string, args: readonly AnyNode[]): RowNames;
  /** True when every use of the record created by `creation` is one this module follows, so no other code gets the record, and the script reads no table's name off a record that may be it. */
  isKept(creation: AnyNode): boolean;
  /** The strings an expression can be, when the analyzer knows them all and nothing else may change them. */
  stringsOf(expr: AnyNode): string[] | undefined;
  /** True when a name the expression depends on may be written where no definition of it shows it: through the global object. */
  mayChange(expr: AnyNode): boolean;
}

const PROPERTIES_TABLE = "sys_properties";
/** The fields that say which row a record is. */
const ROW_FIELDS: ReadonlySet<string> = new Set(["name", "sys_id"]);
/** GlideQuery steps followed back from its write, at most: past it the row may be any. */
const MAX_CHAIN = 64;
/** Texts of one encoded query, or values of one condition, read at most. */
const MAX_VALUES = 16;

const CONDITIONS: ReadonlySet<string> = new Set(["addQuery", "addEncodedQuery", "query", "_query", "updateMultiple", "deleteMultiple"]);
/** The calls that select rows by the conditions added before them. */
const RUNS: ReadonlySet<string> = new Set(["query", "_query", "updateMultiple", "deleteMultiple"]);
const GETS: ReadonlySet<string> = new Set(["get", "_get"]);
/** The calls after which the conditions added before may be gone. */
const RESETS: ReadonlySet<string> = new Set([...GETS, "initialize", "newRecord"]);
const FIELD_SETTERS: ReadonlySet<string> = new Set(["setValue", "setDisplayValue"]);
/** Record methods that neither choose the row nor name it. */
const HARMLESS: ReadonlySet<string> = new Set([
  ..."addQuery addEncodedQuery addNullQuery addNotNullQuery addActiveQuery addInactiveQuery addJoinQuery addDomainQuery".split(" "),
  ..."orderBy orderByDesc setLimit chooseWindow setQueryReferences setCategory setWorkflow autoSysFields setUseEngines setForceUpdate".split(" "),
  ..."initialize newRecord next _next hasNext insert update deleteRecord insertWithReferences updateWithReferences".split(" "),
  ..."getValue getDisplayValue getUniqueValue getTableName getRecordClassName getClassDisplayValue getLabel getLink getRowCount".split(" "),
  ..."getEncodedQuery getLastErrorMessage getLocation getAttribute isValid isValidField isValidRecord isNewRecord isActionAborted".split(" "),
  ..."canRead canWrite canCreate canDelete changes operation setAbortAction toString".split(" "),
]);
/** What gives the name of a record's table, or of an element's record's. */
const NAMES_TABLE: ReadonlySet<string> = new Set(["getTableName", "getRecordClassName", "getClassDisplayValue", "getLink", "getED", "sys_class_name"]);
/** Methods of a GlideAggregate that only read. */
const AGGREGATES: ReadonlySet<string> = new Set(["addAggregate", "getAggregate", "addHaving", "addTrend", "groupBy", "setGroup"]);
/** Methods of an element that only read it. */
const ELEMENT_READS: ReadonlySet<string> = new Set(["toString", "getDisplayValue", "getValue", "getName", "getLabel", "nil", "changes", "hasValue"]);
const KNOWN_METHODS: ReadonlySet<string> = new Set([...HARMLESS, ...RUNS, ...GETS, ...FIELD_SETTERS, "getElement"]);
/** GlideQuery steps that keep the rows a `where` before them selects. */
const QUERY_STEPS: ReadonlySet<string> = new Set(
  "where whereNull whereNotNull limit orderBy orderByDesc disableWorkflow disableAutoSysFields forceUpdate withAcls withSecurityDataFilters".split(" "),
);

/** Where a member of a variable stands. */
interface Place {
  readonly parent: AnyNode | undefined;
  readonly key: string;
  /** The parent's parent is a template's tag: it gets the value. */
  readonly inTag: boolean;
  /** The blocks around it, outermost first. */
  readonly blocks: readonly AnyNode[];
  /** It runs whenever the last of `blocks` runs up to it. */
  readonly solid: boolean;
}

/** The index of the innermost block of `around`; -1 without one. */
function lastBlock(around: readonly AnyNode[]): number {
  let i = around.length - 1;
  while (i >= 0 && !isBlock(around[i]!)) i--;
  return i;
}

/** True when `node`, with `inside` around it in its block, runs whenever the block runs up to it. A class field's value runs when an instance is made, a function's parameter when it is called. */
const isSolid = (inside: readonly AnyNode[], node: AnyNode): boolean =>
  armsOf(inside, node).length === 0 && !inside.some((outer) => outer.type === "PropertyDefinition" || isFunction(outer));

/** The index of the first of the sorted `starts` after `at`; their number without one. */
function indexAfter(starts: readonly number[], at: number): number {
  let [low, high] = [0, starts.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (starts[middle]! > at) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The node of the function a scope is in; null for the script's own. */
function functionOf(scope: Scope | null): AnyNode | null {
  for (; scope; scope = scope.parent) if (scope.kind === "function") return scope.node;
  return null;
}

const isBlock = (node: AnyNode): boolean => node.type === "BlockStatement" || node.type === "Program" || node.type === "SwitchCase";

/** The rows of `sys_properties` the script's writes reach, read in a walk of their own: only a script that writes a property needs it. */
export function propertyRows(program: Program, scopes: ScopeAnalysis, options: { raw?: boolean } = {}): PropertyRows {
  const tracker = recordTracker();
  const globals = globalNames({ raw: options.raw === true });
  const places = new Map<MemberExpression, Place>();
  /** Where each variable gets a value: its innermost block, when the definition runs whenever the block runs up to it. */
  const defined = new Map<AnyNode, AnyNode>();
  /** The assignments whose own value goes nowhere: `p = …;`, not `f(p = …)` nor `a = p = …`. */
  const plain = new Set<AnyNode>();
  const helpers: Array<{ callee: AnyNode; binding: Binding }> = [];
  /** The variables used in a way this module does not follow. */
  const lost = new Set<Binding>();
  let hasWith = false;
  /** The script reads the name of a table off a record or an element that may be of `sys_properties`. */
  let readsTable = false;
  let done: FinishContext | undefined;

  const mayBeRecord = (binding: Binding, ctx: WalkContext): boolean =>
    ctx.values.bindingValue(binding).some((v) => v.kind === "GR" && (v.table === null || normalizeNeverName(v.table) === PROPERTIES_TABLE));

  const isOfOtherTable = (object: AnyNode, ctx: WalkContext): boolean =>
    ctx.values.valueOf(object).every((v) => v.kind === "GR" && !mayBeOther(v) && v.table !== null && normalizeNeverName(v.table) !== PROPERTIES_TABLE);

  const define = (node: AnyNode, ctx: WalkContext): void => {
    const around = ctx.ancestors;
    const at = lastBlock(around);
    const block = around[at];
    if (block && isSolid(around.slice(at + 1), node)) defined.set(node, block);
  };

  const uses: WalkRule = {
    name: "property-rows",
    enter: {
      WithStatement() {
        hasWith = true;
      },
      VariableDeclarator(node, ctx) {
        if (node.init) define(node, ctx);
      },
      AssignmentExpression(node, ctx) {
        if (node.left.type !== "Identifier" || node.operator !== "=") return;
        define(node, ctx);
        if (ctx.parent?.type === "ExpressionStatement" || (ctx.parent?.type === "ForStatement" && ctx.key === "init")) plain.add(node);
      },
      ObjectPattern(node) {
        readsTable ||= node.properties.some(
          (property) => property.type === "Property" && property.key.type === "Identifier" && NAMES_TABLE.has(property.key.name),
        );
      },
      Literal(node) {
        // A method's name as a string: a pattern's key, `Reflect.get(e, 'getTableName')`.
        if (typeof node.value === "string" && node.value !== "sys_class_name" && NAMES_TABLE.has(node.value)) readsTable = true;
      },
      MemberExpression(node, ctx) {
        const name = staticPropertyName(node) ?? (node.computed ? ctx.values.stringOf(node.property) : undefined);
        if (name !== undefined && NAMES_TABLE.has(name) && !isOfOtherTable(node.object, ctx)) readsTable = true;
        const binding = node.object.type === "Identifier" ? ctx.binding(node.object) : undefined;
        if (!binding || !mayBeRecord(binding, ctx)) return;
        const around = ctx.ancestors;
        places.set(node, {
          parent: ctx.parent,
          key: ctx.key,
          inTag: around[around.length - 2]?.type === "TaggedTemplateExpression",
          blocks: around.filter(isBlock),
          solid: isSolid(around.slice(lastBlock(around) + 1), node),
        });
      },
      Identifier(node, ctx) {
        const binding = ctx.binding(node);
        if (!binding || !mayBeRecord(binding, ctx)) return;
        const { parent, key } = ctx;
        if (parent?.type === "MemberExpression" && key === "object") return;
        if (parent?.type === "VariableDeclarator" && key === "id") return;
        if (parent?.type === "AssignmentExpression" && key === "left" && parent.operator === "=") return;
        // `A4S.mustUpdate(p)` writes the record it gets.
        if (parent?.type === "CallExpression" && parent.arguments[0] === node && isWriteHelper(parent.callee, ctx)) {
          helpers.push({ callee: parent.callee, binding });
          return;
        }
        // A test only reads it.
        if (key === "test" || (parent?.type === "UnaryExpression" && parent.operator !== "delete")) return;
        lost.add(binding);
      },
    },
    finish(ctx) {
      done = ctx;
    },
  };
  walk(program, [tracker.rule, globals.rule, uses], { scopes });
  const ctx = done!;
  // A helper the script replaces may keep the record.
  for (const { callee, binding } of helpers) if (globals.mayChange(callee, ctx)) lost.add(binding);

  /**
   * The one definition of a variable that nothing else shares its value with: a declaration or a
   * statement `p = …;`, of a variable no code reaches through the global object.
   */
  const onlyDefinition = (binding: Binding): Binding["definitions"][number] | undefined => {
    const [definition, ...others] = binding.definitions;
    if (!definition || others.length > 0 || !definition.value || hasWith) return undefined;
    if (definition.node.type !== "VariableDeclarator" && !plain.has(definition.node)) return undefined;
    return globals.mayBeReached(binding, ctx) || globals.mayChange(definition.target, ctx) ? undefined : definition;
  };

  const records = new Map<Binding, RecordUse>();
  for (const record of tracker.records(ctx)) records.set(record.binding, record);

  const stringsOf = (expr: AnyNode): string[] | undefined => {
    if (expr.type === "SpreadElement") return undefined;
    const values = ctx.valueOf(expr);
    if (hasWith || !values.every((v) => v.kind === "Str") || globals.mayChange(expr, ctx)) return undefined;
    return values.map((v) => (v as { value: string }).value);
  };
  /** Stretches of the text that do not overlap, in order. */
  interface Spans {
    readonly starts: number[];
    readonly ends: number[];
  }
  const NOWHERE: Spans = { starts: [], ends: [] };
  const assigned = new Map<Binding, Spans>();
  /** Where a definition of a variable stands before, in a block around it. */
  const spansOf = (binding: Binding): Spans => {
    const spans: Spans = { starts: [], ends: [] };
    const blocks = binding.definitions.flatMap(({ node }) => {
      const block = defined.get(node);
      return block ? [[node.end, block.end] as const] : [];
    });
    for (const [from, to] of blocks.sort((a, b) => a[0] - b[0])) {
      const last = spans.ends.length - 1;
      if (last >= 0 && from <= spans.ends[last]!) spans.ends[last] = Math.max(spans.ends[last]!, to);
      else {
        spans.starts.push(from);
        spans.ends.push(to);
      }
    }
    return spans;
  };
  /**
   * True when each variable `expr` reads has a value there: one with no value yet is undefined, and
   * the value model gives only the values the script assigns. A definition counts when it stands
   * before the use, in a block around it.
   */
  const isAssigned = (expr: AnyNode, at: number): boolean => {
    if (expr.type !== "Identifier") return valueParts(expr).every((part) => isAssigned(part, at));
    const binding = scopes.resolve(expr);
    if (!binding) return false;
    let spans = assigned.get(binding);
    if (!spans) {
      // A variable that depends on itself: no.
      assigned.set(binding, NOWHERE);
      const whole = binding.definitions.every(({ node, value }) => value !== undefined && isAssigned(value, node.start));
      assigned.set(binding, (spans = whole ? spansOf(binding) : NOWHERE));
    }
    return at < (spans.ends[indexAfter(spans.starts, at) - 1] ?? -1);
  };
  /** {@link stringsOf} for what chooses a row: a value that may still be undefined may choose any. */
  const choiceOf = (expr: AnyNode): string[] | undefined => (isAssigned(expr, expr.start) ? stringsOf(expr) : undefined);
  const stringOf = (expr: AnyNode | undefined): string | undefined => {
    const strings = expr && choiceOf(expr);
    return strings?.length === 1 ? strings[0] : undefined;
  };

  /** True when a condition `name <operator> <value>` keeps rows of properties that are not listed only. */
  const namesOthers = (operator: string, value: string): boolean => {
    // An empty value, a script the platform runs and a separator of an encoded query name nothing the analyzer can tell.
    if (value.trim() === "" || value.includes("^") || /javascript:/i.test(value)) return false;
    // As the platform spells them: one it does not know may keep every row.
    switch (operator) {
      case "=":
        return neverPropertyHit(value) === undefined;
      case "IN":
        return value.split(",").every((name) => name.trim() !== "" && neverPropertyHit(name) === undefined);
      case "STARTSWITH":
        // The database may read `%` and `_` as any text.
        return !neverPropertyMayStart(value.slice(0, /[%_]|$/.exec(value)!.index));
      default:
        return false;
    }
  };

  /** `addQuery(field, value)`, `addQuery(field, operator, value)` and the same of `addOrCondition` and `where`: a condition on the name. */
  const isNameCondition = (args: readonly AnyNode[]): boolean => {
    if (args.length < 2 || args.length > 3 || stringOf(args[0]) !== "name") return false;
    const operator = args.length === 3 ? stringOf(args[1]) : "=";
    const values = choiceOf(args[args.length - 1]!);
    return operator !== undefined && values !== undefined && values.length <= MAX_VALUES && values.every((value) => namesOthers(operator, value));
  };

  /** Every alternative the script adds to a condition is on the name: chained, or through the one variable the condition is kept in. */
  const isWholeCondition = (use: MemberUse): boolean => {
    if (!use.used) return true;
    const isAlternative = (name: string | undefined, call: CallExpression | undefined): boolean =>
      name === "addOrCondition" && call !== undefined && isNameCondition(call.arguments);
    if (use.chain.length > 0) return !use.chainUsed && use.chain.every((link) => isAlternative(link.name, link.call));
    const kept = use.storedIn;
    const definition = kept && onlyDefinition(kept);
    if (!kept || !definition || unwrap(definition.value!) !== use.call || tracker.escaped(kept)) return false;
    return tracker
      .membersOf(kept)
      .every((member) => isAlternative(member.name, member.call) && !member.chainUsed && member.chain.every((link) => isAlternative(link.name, link.call)));
  };

  const isNameTerm = (term: QueryTerm): boolean =>
    term.kind === "condition" && !term.script && term.field?.name === "name" && namesOthers(term.operator ?? "", term.value ?? "");

  /** What an encoded query keeps: named rows only (`named`), any (`open`), or what another condition may widen or the analyzer cannot read (`unread`). */
  const encodedKeeps = (arg: AnyNode | undefined): "named" | "open" | "unread" => {
    const queries = arg && choiceOf(arg);
    if (!queries || queries.length > MAX_VALUES) return "unread";
    let keeps: "named" | "open" = "named";
    for (const query of queries) {
      const { errors, labels, groups } = parseEncodedQuery(query);
      // A field written as a label (FIX-034) is read as the parse error it was: the platform may match it in any letter case.
      if (errors.length > 0 || labels.length > 0) return "unread";
      const isNamed = groups.map(({ terms }) => {
        const clauses: QueryTerm[][] = [];
        for (const term of terms) {
          if (term.or && clauses.length > 0) clauses[clauses.length - 1]!.push(term);
          else clauses.push([term]);
        }
        return clauses.some((clause) => clause.every(isNameTerm));
      });
      // A condition added beside `a^NQb` may join one of its parts only, so each part must name its rows.
      if (groups.length > 1 && isNamed.includes(false)) return "unread";
      if (groups.length === 0 || isNamed.includes(false)) keeps = "open";
    }
    return keeps;
  };

  /** The encoded query a condition call takes, if it takes one. */
  const encodedOf = (use: MemberUse): AnyNode | undefined => {
    const args = use.call?.arguments ?? [];
    if (use.name === "addEncodedQuery") return args[0] ?? use.member;
    return (use.name === "addQuery" || use.name === "query" || use.name === "_query") && args.length === 1 ? args[0] : undefined;
  };

  /** True when a condition call keeps named rows only. */
  const keepsNamed = (use: MemberUse): boolean => {
    if (!use.call || !isWholeCondition(use)) return false;
    const encoded = encodedOf(use);
    if (encoded) return !use.used && encodedKeeps(encoded) === "named";
    return !RUNS.has(use.name ?? "") && isNameCondition(use.call.arguments);
  };

  /**
   * Where each block's first condition that keeps named rows stands, of those added whenever the
   * block runs. `after` is where the record is created: a condition before that is another record's.
   */
  const namedIn = (conditions: readonly MemberUse[], after: number): Map<AnyNode, MemberUse> => {
    const first = new Map<AnyNode, MemberUse>();
    for (const use of conditions) {
      const place = places.get(use.member);
      const block = place?.blocks[place.blocks.length - 1];
      if (!block || !place.solid || use.member.start < after || !keepsNamed(use)) continue;
      const known = first.get(block);
      if (!known || use.call!.end < known.call!.end) first.set(block, use);
    }
    return first;
  };

  /** The calls of a record that may drop its conditions: where they stand, and the loops and functions they are in. */
  interface Resets {
    readonly starts: readonly number[];
    readonly loops: ReadonlySet<AnyNode>;
    readonly fns: ReadonlySet<AnyNode>;
  }
  const resetsOf = (members: readonly MemberUse[]): Resets => {
    const resets = members.filter((use) => RESETS.has(use.name ?? ""));
    return {
      starts: resets.map((use) => use.member.start).sort((a, b) => a - b),
      loops: new Set(resets.flatMap((use) => use.loops)),
      fns: new Set(resets.map((use) => use.fn)),
    };
  };
  /**
   * True when such a condition is added on every path to the query `run` makes: before it, in a block
   * around it, and with no call between them that may drop the conditions (`resets`).
   */
  const isNamedRun = (run: MemberUse, named: ReadonlyMap<AnyNode, MemberUse>, resets: Resets): boolean =>
    (places.get(run.member)?.blocks ?? []).some((block) => {
      const use = named.get(block);
      if (!use || use.fn !== run.fn || use.call!.end > run.member.start) return false;
      if ((resets.starts[indexAfter(resets.starts, use.member.start)] ?? Infinity) < run.member.start) return false;
      // A function may run between them, and so may an earlier pass of a loop the condition is not in.
      for (const fn of resets.fns) if (fn !== run.fn) return false;
      return !run.loops.some((loop) => resets.loops.has(loop) && !use.loops.includes(loop));
    });

  /** True when a member that is read, not called or written, is a field whose value stays here. */
  const isPlainRead = (name: string, place: Place | undefined): boolean => {
    // A method taken without a call, or a member every object has.
    if (KNOWN_METHODS.has(name) || /[A-Z]/.test(name) || name.startsWith("_") || name === "constructor") return false;
    return !ROW_FIELDS.has(name) || staysHere(place);
  };
  /** True when an element read there is only read: it is not kept, handed on or written. */
  const staysHere = (place: Place | undefined): boolean => {
    const parent = place?.parent;
    if (place?.key === "test") return true;
    switch (parent?.type) {
      case "BinaryExpression":
      case "ExpressionStatement":
        return true;
      case "TemplateLiteral":
        return place?.inTag === false;
      case "UnaryExpression":
        return parent.operator !== "delete";
      case "MemberExpression":
        // `p.name.toString()` reads it; `p.name.setValue(…)` or an element handed on may change it.
        return place?.key === "object" && ELEMENT_READS.has(staticPropertyName(parent) ?? "");
      case "CallExpression": {
        const owner = parent.callee.type === "MemberExpression" ? globalName(parent.callee.object, scopes) : undefined;
        return place?.key !== "callee" && (owner === "gs" || globalName(parent.callee, scopes) === "String") && !globals.mayReplace(parent.callee, ctx);
      }
      default:
        return false;
    }
  };

  const readRecord = (record: RecordUse): RowNames => {
    const { binding, members } = record;
    const definition = onlyDefinition(binding);
    if (!definition || !record.fresh || lost.has(binding)) return undefined;
    const createdIn = tracker.writeAt(definition.node)?.fn;
    // A variable of an outer function may get a new record while a call of this one runs.
    const isLocal = functionOf(binding.scope) === (createdIn?.type === "Program" ? null : createdIn);
    const names: AnyNode[] = [];
    let loads = 0;
    const conditions = members.filter((use) => use.call && CONDITIONS.has(use.name ?? ""));
    // A part joined by `^NQ`, or one the analyzer cannot read, widens the query whatever the other conditions are.
    if (conditions.some((use) => encodedOf(use) !== undefined && encodedKeeps(encodedOf(use)) === "unread")) return undefined;
    const named = namedIn(conditions, definition.node.end);
    const resets = resetsOf(members);
    for (const use of members) {
      const name = use.name;
      if (name === undefined) return undefined;
      const place = places.get(use.member);
      if (!use.call) {
        if (place?.parent?.type === "AssignmentExpression" && place.key === "left") {
          if (!ROW_FIELDS.has(name)) continue;
          if (name !== "name") return undefined;
          if (place.parent.operator !== "=") return undefined;
          names.push(place.parent.right);
        } else if (place?.parent?.type === "TaggedTemplateExpression" || !isPlainRead(name, place)) return undefined;
        continue;
      }
      const args = use.call.arguments;
      if (FIELD_SETTERS.has(name)) {
        const field = stringOf(args[0]);
        if (field === undefined) return undefined;
        if (!ROW_FIELDS.has(field)) continue;
        if (field !== "name") return undefined;
        if (!args[1] || args[1].type === "SpreadElement") return undefined;
        names.push(args[1]);
      } else if (GETS.has(name)) {
        if (args.length !== 2 || !isNameCondition(args)) return undefined;
        loads++;
      } else if (RUNS.has(name)) {
        // A query of another function may run on a record created since the condition was added.
        if (use.fn !== createdIn || !isLocal || !isNamedRun(use, named, resets)) return undefined;
        loads++;
      } else if (name === "getElement") {
        const field = stringOf(args[0]);
        if (field === undefined || ROW_FIELDS.has(field)) return undefined;
      } else if (!HARMLESS.has(name)) return undefined;
    }
    return loads > 0 || names.length > 0 ? names : undefined;
  };

  const rows = new Map<Binding, RowNames>();
  const rowsOf = (binding: Binding): RowNames => {
    if (!rows.has(binding)) {
      const record = records.get(binding);
      rows.set(binding, record && readRecord(record));
    }
    return rows.get(binding);
  };

  /** The names a GlideQuery write's object gives: its `name`, when every key is spelled; undefined when it may set any field. */
  const objectNames = (arg: AnyNode | undefined): RowNames => {
    const object = arg && unwrap(arg);
    if (object?.type !== "ObjectExpression") return undefined;
    const names: AnyNode[] = [];
    for (const property of object.properties) {
      if (property.type !== "Property" || property.computed || property.kind !== "init") return undefined;
      const key = property.key.type === "Identifier" ? property.key.name : property.key.type === "Literal" ? String(property.key.value) : undefined;
      if (key === undefined || key === "sys_id" || key === "__proto__") return undefined;
      if (key === "name") names.push(property.value);
    }
    return names;
  };

  /** `new GlideQuery('sys_properties').where('name', …).updateMultiple({…})`, also from a variable the chain is kept in. */
  const queryNames = (query: AnyNode, method: string, args: readonly AnyNode[]): RowNames => {
    if (hasWith || globals.mayChange(query, ctx)) return undefined;
    const set = method === "deleteMultiple" ? [] : objectNames(args[0]);
    if (!set) return undefined;
    const isInsert = method === "insert" || method === "insertOrUpdate";
    if (!isInsert && method !== "update" && method !== "updateMultiple" && method !== "deleteMultiple") return undefined;
    let named = false;
    let node = unwrap(query);
    for (let steps = 0; steps < MAX_CHAIN; steps++) {
      if (node.type === "Identifier") {
        const binding = scopes.resolve(node);
        const definition = binding?.definitions[0];
        if (!definition?.value || binding!.definitions.length !== 1) return undefined;
        node = unwrap(definition.value);
      } else if (node.type === "CallExpression") {
        const callee = unwrap(node.callee);
        const step = callee.type === "MemberExpression" ? staticPropertyName(callee) : undefined;
        if (callee.type !== "MemberExpression" || step === undefined || !QUERY_STEPS.has(step)) return undefined;
        if (step === "where") named ||= isNameCondition(node.arguments);
        node = unwrap(callee.object);
      } else {
        const ends = node.type === "NewExpression" && ctx.valueOf(node).every((v) => v.kind === "GQ");
        return ends && (isInsert ? set.length > 0 : named) ? set : undefined;
      }
    }
    return undefined;
  };

  /**
   * True when a use of a record may hand other code an element of it, from which the script can
   * read the table's name, or reads that name itself.
   */
  const givesTable = ({ name, member, call }: MemberUse): boolean => {
    if (name === undefined || name === "getElement" || NAMES_TABLE.has(name)) return true;
    const place = places.get(member);
    return !call && !(place?.parent?.type === "AssignmentExpression" && place.key === "left") && !staysHere(place);
  };

  /** True when a member of a record gives nothing a write could go through: a call this module knows, or a field. */
  const isOwnMember = ({ name, call }: MemberUse): boolean => name !== undefined && (!call || KNOWN_METHODS.has(name) || AGGREGATES.has(name));

  let kept: Set<AnyNode> | undefined;
  return {
    stringsOf,
    mayChange: (expr) => globals.mayChange(expr, ctx),
    namesOf(record, method, args) {
      const node = unwrap(record);
      // What a tag returned may be another record (FIX-108).
      if (ctx.valueOf(node).some(mayBeOther)) return undefined;
      if (ctx.valueOf(node).every((v) => v.kind === "GQ")) return queryNames(node, method, args);
      const binding = node.type === "Identifier" ? scopes.resolve(node) : undefined;
      return binding && rowsOf(binding);
    },
    isKept: (creation) => {
      if (!kept) {
        kept = new Set();
        for (const [binding, { members }] of records) {
          if (readsTable && members.some(givesTable)) continue;
          const definition = onlyDefinition(binding);
          if (definition && !lost.has(binding) && members.every(isOwnMember)) kept.add(unwrap(definition.value!));
        }
      }
      return kept.has(creation);
    },
  };
}

/** `A4S.mustInsert` or `A4S.mustUpdate`, also through an alias of `A4S`. */
function isWriteHelper(callee: AnyNode, ctx: WalkContext): boolean {
  if (callee.type !== "MemberExpression") return false;
  const name = staticPropertyName(callee);
  if (name !== "mustInsert" && name !== "mustUpdate") return false;
  return (globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes)) === "A4S";
}
