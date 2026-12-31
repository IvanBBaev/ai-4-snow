// Which row of `sys_properties` (FIX-048) or `sys_user_preference` (FIX-111) a write reaches, for the
// never list (never.ts): the list refuses such a write unless the script shows that its row is not
// `ai4snow.policy` nor another listed property, or not a preference that switches the update set or
// the application. Pure: no I/O.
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
//
// For a preference a record is also followed where the script itself takes it (record-flow.ts):
// through a plain alias, and into the parameter of one of the script's functions, whose uses then
// count as the record's own. A write in such a function is fine when every call of the function
// gives it a record that is fine, or one on a literal table of another name. A condition on the name
// in both branches of an `if` counts as one after it, and each query counts with the last condition
// before it. The record's `name` may be read, kept and returned as long as no other code gets the
// element; its `sys_id` may go to other code, in a script that changes no element. A name the script keeps in a variable must have its
// value wherever the function that reads it may be entered from. A preference's GlideQuery is judged by
// never.ts, which follows the chain a write is built from.

import type { AnyNode, CallExpression, MemberExpression, Program } from "../../../vendor/acorn/acorn.mjs";
import { isFunction, staticPropertyName, unwrap } from "../ast.js";
import { parseEncodedQuery, type QueryTerm } from "../encoded-query.js";
import { NEVER_PREFERENCE_TABLE, neverPreferenceHit, neverPropertyHit, neverPropertyMayStart, normalizeNeverName } from "../../never/index.js";
import { memberNameOf } from "../invocations.js";
import type { Binding, Scope, ScopeAnalysis } from "../scope.js";
import { aliasedGlobalName, globalName, mayBeOther } from "../values.js";
import { walk, type FinishContext, type WalkContext, type WalkRule } from "../walk.js";
import { globalNames, valueParts } from "./global-names.js";
import { recordFlow, type Use } from "./record-flow.js";
import { armsOf, isFreshRecord, recordTracker, type MemberUse, type RecordUse } from "./records.js";
import { runs } from "./runs.js";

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

/** What the rows of a table are read for. */
interface RowTable {
  readonly name: string;
  /** True when a row of this name is a listed one, or may be. */
  isListed(name: string): boolean;
  /** True when a listed name may start with this text. */
  mayStart(prefix: string): boolean;
  /** Records are followed through aliases and into the script's functions (see the module comment). */
  readonly followed: boolean;
}

const PROPERTIES: RowTable = {
  name: "sys_properties",
  isListed: (name) => neverPropertyHit(name) !== undefined,
  mayStart: (prefix) => neverPropertyMayStart(prefix),
  followed: false,
};
/** A filter by a prefix selects preferences never.ts cannot list, so it names none (B-259). */
const PREFERENCES: RowTable = {
  name: NEVER_PREFERENCE_TABLE,
  isListed: (name) => neverPreferenceHit(name) !== undefined,
  mayStart: () => true,
  followed: true,
};
/** The fields that say which row a record is. */
const ROW_FIELDS: ReadonlySet<string> = new Set(["name", "sys_id"]);
const LOOPS: ReadonlySet<string> = new Set(["DoWhileStatement", "WhileStatement", "ForStatement", "ForInStatement", "ForOfStatement"]);
/** Places read to tell where functions are entered from, for all the script's names, at most: past it a name counts as one with no value. */
const MAX_ENTRY_STEPS = 200_000;
/** Functions asked one by one for where they are entered from, before all of the script's are read at once. */
const MAX_WAYS = 16;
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
/** Variables and functions one record or element is followed through, one after the other, at most: past it the row may be any. */
export const MAX_FOLLOWED = 64;
/** The platform's functions that make a text, a number or a boolean of a value. */
const TEXT_CALLS: ReadonlySet<string> = new Set(["String", "Number", "Boolean", "parseInt", "parseFloat", "isNaN", "JSON.stringify", "encodeURIComponent"]);
/** Record methods that take a value for a condition or a field. */
const VALUE_METHODS: ReadonlySet<string> = new Set(["addQuery", "get", "_get", "setValue", "setDisplayValue"]);
/** Methods of a list that give what it holds to no code: `push`, and the ones that make a text or a number of it. */
const LIST_READS: ReadonlySet<string> = new Set(["push", "join", "indexOf", "toString"]);
/** Methods of a list that give the list, or another with the same elements. */
const LIST_COPIES: ReadonlySet<string> = new Set(["sort", "reverse", "slice"]);
/**
 * Methods of a list that put values into it (FIX-285), and which of their arguments they put: from the index on, up
 * to the count. One that only moves what the script put there (`reverse`, `shift`, `sort` with no function) refills
 * nothing.
 */
const LIST_FILLS: ReadonlyMap<string, readonly [number, number]> = new Map([
  ["push", [0, Infinity]],
  ["unshift", [0, Infinity]],
  ["splice", [2, Infinity]],
  ["fill", [0, 1]],
]);
/** Methods of a list that run a function for each element, and give no element back. */
const LIST_LOOPS: ReadonlySet<string> = new Set(["forEach", "some", "every"]);
/** Members the platform calls when it makes a text of an object. */
const MADE_TEXT: ReadonlySet<string> = new Set(["toString", "valueOf", "toJSON"]);
/** The methods a list, an object or an element is trusted to have: where the script gives an object one of its own, no list or object is followed. */
const TRUSTED: ReadonlySet<string> = new Set([...LIST_READS, ...LIST_COPIES, ...LIST_LOOPS, ...MADE_TEXT, ...ELEMENT_READS]);
/** Methods that change an element, with the one value they take; a record's own take a field too. */
const ELEMENT_SETTERS: ReadonlySet<string> = new Set(["setValue", "setDisplayValue", "setInitialValue", "setDateNumericValue"]);
/** GlideQuery steps that keep the rows a `where` before them selects. */
const QUERY_STEPS: ReadonlySet<string> = new Set(
  "where whereNull whereNotNull limit orderBy orderByDesc disableWorkflow disableAutoSysFields forceUpdate withAcls withSecurityDataFilters".split(" "),
);

/** Where a member of a variable stands. */
interface Place {
  readonly member: MemberExpression;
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

export interface PreferenceRows {
  /** True when the record a write is on is one the script shows to be of preferences that are not listed, or of another table. */
  isNamed(record: AnyNode): boolean;
}

/** The rows of `sys_properties` the script's writes reach, read in a walk of their own: only a script that writes a property needs it. */
export const propertyRows = (program: Program, scopes: ScopeAnalysis, options: { raw?: boolean } = {}): PropertyRows =>
  readRows(program, scopes, PROPERTIES, options);

/** The rows of `sys_user_preference` the script's writes reach (FIX-111), read the same way: only a script that writes a preference record needs it. */
export const preferenceRows = (program: Program, scopes: ScopeAnalysis, options: { raw?: boolean } = {}): PreferenceRows =>
  readRows(program, scopes, PREFERENCES, options);

function readRows(program: Program, scopes: ScopeAnalysis, table: RowTable, options: { raw?: boolean }): PropertyRows & PreferenceRows {
  const tracker = recordTracker();
  const flow = recordFlow(scopes);
  const entered = runs({ raw: options.raw === true });
  const globals = globalNames({ raw: options.raw === true });
  const places = new Map<MemberExpression, Place>();
  /** Where each variable gets a value: its innermost block, when the definition runs whenever the block runs up to it. */
  const defined = new Map<AnyNode, AnyNode>();
  /** The definitions that are a branch of an `if` by themselves: `if (a) n = 'x'; else n = 'y';`. */
  const bareArms = new Map<AnyNode, AnyNode>();
  /** The functions of the script, in source order. */
  const functions: AnyNode[] = [];
  /** The definitions in a loop of their function. */
  const repeated = new Set<AnyNode>();
  /** The `if` statements with an `else`, the outer one first. */
  const choices: Array<{ readonly node: Extract<AnyNode, { type: "IfStatement" }>; readonly block: AnyNode; readonly solid: boolean }> = [];
  /** The assignments whose own value goes nowhere: `p = …;`, not `f(p = …)` nor `a = p = …`. */
  const plain = new Set<AnyNode>();
  /** The index in `choices` of the `if` a branch is of. */
  const choiceAt = new Map<AnyNode, number>();
  /** The script gives an object or a list a method of its own under a name this module trusts. */
  let replacesTrusted = false;
  /** The script may change an element by one of its methods (`e.setValue(v)`). */
  let setsElement = false;
  /**
   * The members the script gives a value: true while each is a list written there, a literal (no list
   * of other code), or the member of that name of a variable (`listSources`).
   */
  const listMembers = new Map<string, boolean>();
  /** The variables whose member of a name the script gives another object under that name (`{ rows: r.rows }`). */
  const listSources = new Map<string, Set<AnyNode>>();
  const setMember = (name: string | undefined, value: AnyNode | undefined): void => {
    if (name === undefined) return;
    const given = value && unwrap(value);
    if (TRUSTED.has(name) && given?.type !== "Literal") replacesTrusted = true;
    const source = given?.type === "MemberExpression" && staticPropertyName(given) === name ? unwrap(given.object) : undefined;
    if (source?.type === "Identifier") {
      const sources = listSources.get(name);
      if (sources) sources.add(source);
      else listSources.set(name, new Set([source]));
    }
    const isList = given?.type === "ArrayExpression" || given?.type === "Literal" || source?.type === "Identifier";
    listMembers.set(name, isList && listMembers.get(name) !== false);
  };
  const helpers: Array<{ callee: AnyNode; binding: Binding }> = [];
  /** The variables used in a way this module does not follow. */
  const lost = new Set<Binding>();
  let hasWith = false;
  /** The script reads the name of a table off a record or an element that may be of `sys_properties`. */
  let readsTable = false;
  let done: FinishContext | undefined;

  const mayBeRecord = (binding: Binding, ctx: WalkContext): boolean =>
    table.followed || ctx.values.bindingValue(binding).some((v) => v.kind === "GR" && (v.table === null || normalizeNeverName(v.table) === table.name));

  const isOfOtherTable = (object: AnyNode, { values }: Pick<FinishContext, "values">): boolean =>
    values.valueOf(object).every((v) => v.kind === "GR" && !mayBeOther(v) && v.table !== null && normalizeNeverName(v.table) !== table.name);

  /** `e.setValue(v)`, or such a method taken or chosen at run time, of a value that may be an element. */
  const maySetElement = (node: MemberExpression, name: string | undefined, ctx: WalkContext): boolean => {
    const { parent } = ctx;
    const call = parent?.type === "CallExpression" && ctx.key === "callee" ? parent : undefined;
    if (name === undefined ? !call : !ELEMENT_SETTERS.has(name)) return false;
    if (call && call.arguments.length !== 1) return call.arguments.some((argument) => argument.type === "SpreadElement");
    return ctx.values.valueOf(node.object).some((v) => {
      if (mayBeOther(v)) return true;
      // A field named there is that field's element, not the record's `sys_id`.
      if (v.kind === "Element") return ROW_FIELDS.has(v.field);
      return v.kind !== "Class" && v.kind !== "GR";
    });
  };

  const define = (node: AnyNode, ctx: WalkContext): void => {
    const around = ctx.ancestors;
    const at = lastBlock(around);
    const block = around[at];
    if (block && isSolid(around.slice(at + 1), node)) defined.set(node, block);
    if (ctx.loop?.fn.node === ctx.fn.node) repeated.add(node);
    const statement = ctx.parent;
    if (statement?.type === "ExpressionStatement" && around[around.length - 2]?.type === "IfStatement") bareArms.set(node, statement);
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
        if (table.followed && node.left.type === "MemberExpression")
          setMember(memberNameOf(node.left, ctx.values), node.operator === "=" ? node.right : undefined);
        if (node.left.type !== "Identifier" || node.operator !== "=") return;
        define(node, ctx);
        if (ctx.parent?.type === "ExpressionStatement" || (ctx.parent?.type === "ForStatement" && ctx.key === "init")) plain.add(node);
      },
      IfStatement(node, ctx) {
        if (!table.followed || !node.alternate) return;
        const around = ctx.ancestors;
        const at = lastBlock(around);
        const inside = around.slice(at + 1);
        // `a: if (b) { break a; … } else { … }`, and the same of a loop's bare body: a branch may be left for the code after the `if`.
        if (!around[at] || inside.some((outer) => outer.type === "LabeledStatement" || LOOPS.has(outer.type))) return;
        for (const arm of [node.consequent, node.alternate]) choiceAt.set(arm, choices.length);
        choices.push({ node, block: around[at], solid: isSolid(inside, node) });
      },
      FunctionDeclaration(node) {
        functions.push(node);
      },
      FunctionExpression(node) {
        functions.push(node);
      },
      ArrowFunctionExpression(node) {
        functions.push(node);
      },
      ArrayExpression(node) {
        if (table.followed) node.elements.forEach((element, i) => element && setMember(String(i), element.type === "SpreadElement" ? undefined : element));
      },
      Property(node, ctx) {
        if (!table.followed || ctx.parent?.type !== "ObjectExpression") return;
        const key = node.key;
        const name = key.type === "Literal" ? String(key.value) : !node.computed && key.type === "Identifier" ? key.name : undefined;
        setMember(name, node.kind === "init" ? node.value : undefined);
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
        if (table.followed && !setsElement) setsElement = maySetElement(node, name, ctx);
        const binding = node.object.type === "Identifier" ? ctx.binding(node.object) : undefined;
        if (!binding || !mayBeRecord(binding, ctx)) return;
        const around = ctx.ancestors;
        places.set(node, {
          member: node,
          parent: ctx.parent,
          key: ctx.key,
          inTag: around[around.length - 2]?.type === "TaggedTemplateExpression",
          blocks: around.filter(isBlock),
          solid: isSolid(around.slice(lastBlock(around) + 1), node),
        });
      },
      Identifier(node, ctx) {
        const binding = ctx.binding(node);
        if (table.followed || !binding || !mayBeRecord(binding, ctx)) return;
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
  walk(program, [tracker.rule, globals.rule, uses, ...(table.followed ? [flow.rule, entered.rule] : [])], { scopes, raw: options.raw === true });
  const ctx = done!;
  const functionStarts = functions.map((fn) => fn.start);
  // A helper the script replaces may keep the record.
  for (const { callee, binding } of helpers) if (globals.mayChange(callee, ctx)) lost.add(binding);

  /**
   * The one definition of a variable that nothing else shares its value with: a declaration or a
   * statement `p = …;`, of a variable no code reaches through the global object.
   */
  const onlyDefinition = (binding: Binding): Binding["definitions"][number] | undefined => {
    // A followed variable may also hold no record: `var p = null;`.
    const [definition, ...others] = table.followed
      ? binding.definitions.filter((d) => d.value === undefined || !ctx.values.isNone(d.value))
      : binding.definitions;
    if (!definition || others.length > 0 || !definition.value || hasWith) return undefined;
    if (definition.node.type !== "VariableDeclarator" && !plain.has(definition.node)) return undefined;
    return globals.mayBeReached(binding, ctx) || globals.mayChange(definition.target, ctx) ? undefined : definition;
  };

  // The tracker counts the call of a helper that may not be the wrapper's as its record (values.ts
  // `likely`): such a record is not followed, as a value the analyzer cannot type is not (FIX-141).
  const records = new Map<Binding, RecordUse>();
  for (const record of tracker.records(ctx))
    if (!ctx.values.bindingValue(record.binding).some((v) => v.kind === "Unknown")) records.set(record.binding, record);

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
  /**
   * Visits each `if` one of `arms` is a branch of, the inner ones first; what `visit` gives back is a
   * branch, or a block, that counts as one of `arms` from then on.
   */
  const eachChoice = (arms: Iterable<AnyNode>, visit: (choice: (typeof choices)[number]) => AnyNode | undefined): void => {
    const found = new Set<number>();
    for (const arm of arms) {
      const index = choiceAt.get(arm);
      if (index !== undefined) found.add(index);
    }
    const queue = [...found].sort((a, b) => a - b);
    while (queue.length > 0) {
      const made = visit(choices[queue.pop()!]!);
      const index = made && choiceAt.get(made);
      if (index === undefined || found.has(index)) continue;
      found.add(index);
      queue.splice(indexAfter(queue, index), 0, index);
    }
  };
  /** Where an `if` stands before that gives a variable its value in both branches. */
  const chosenIn = (binding: Binding): Array<readonly [number, number]> => {
    const gives = new Set<AnyNode>();
    for (const { node } of binding.definitions) {
      const block = defined.get(node) ?? bareArms.get(node);
      if (block) gives.add(block);
    }
    const spans: Array<readonly [number, number]> = [];
    eachChoice(gives, ({ node, block, solid }) => {
      if (!gives.has(node.consequent) || !gives.has(node.alternate!)) return undefined;
      gives.add(solid ? block : node);
      if (solid) spans.push([node.end, block.end]);
      return solid ? block : node;
    });
    return spans;
  };
  /** Where a definition of a variable stands before, in a block around it. */
  const spansOf = (binding: Binding): Spans => {
    const spans: Spans = { starts: [], ends: [] };
    const blocks = binding.definitions.flatMap(({ node }) => {
      const block = defined.get(node);
      return block ? [[node.end, block.end] as const] : [];
    });
    if (table.followed && binding.definitions.length > 1) blocks.push(...chosenIn(binding));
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
    return table.followed ? isGivenAt(binding, at) : spanAt(spans, at) !== undefined;
  };
  /** The start of the stretch around an offset. */
  const spanAt = ({ starts, ends }: Spans, at: number): number | undefined => {
    const i = indexAfter(starts, at) - 1;
    return at < (ends[i] ?? -1) ? starts[i] : undefined;
  };

  /** A place of the script, and the function it is in. */
  interface Site {
    readonly at: number;
    readonly fn: AnyNode | undefined;
  }
  /** The functions that run only where a variable has its value. */
  const given = new Map<Binding, Map<AnyNode, boolean>>();
  /**
   * True when a variable has its value whenever the code at an offset runs. In the function that
   * declares it a definition before, in a block around it, shows that. Another function may run
   * before the definition wherever it is written (`main(); var NAME = 'x'; function main() { … NAME … }`),
   * so each place it is entered from must show it.
   */
  const isGivenAt = (binding: Binding, at: number): boolean => {
    const spans = assigned.get(binding) ?? NOWHERE;
    const home = functionOf(binding.scope);
    /** Whether the variable has its value there; the function to ask for, when that depends on where it runs. */
    const shown = (site: Site): boolean | AnyNode => {
      const start = spanAt(spans, site.at);
      const isHome = !site.fn || site.fn === home;
      if (start !== undefined && (isHome || start >= site.fn!.start)) return true;
      return isHome ? false : site.fn!;
    };
    const first = shown({ at, fn: functionAt(at) });
    if (typeof first === "boolean") return first;
    let known = given.get(binding);
    if (!known) given.set(binding, (known = new Map()));
    /** The functions to ask for, each with the one that is entered from it. */
    const reached = new Map<AnyNode, AnyNode | undefined>([[first, undefined]]);
    let isLong = false;
    for (const [fn] of reached) {
      if (!isLong && reached.size > MAX_WAYS) {
        isLong = true;
        // One stretch holds every place of the home function it may be entered from.
        const reach = reachIn(home ?? program).get(first);
        if (reach?.isKnown && spanAt(spans, reach.from) !== undefined && spanAt(spans, reach.from) === spanAt(spans, reach.to)) {
          known.set(first, true);
          return true;
        }
      }
      const answer = known.get(fn);
      if (answer === true) continue;
      const whole =
        answer === undefined &&
        entrySites(fn, spans)?.every((site) => {
          if (++entrySteps > MAX_ENTRY_STEPS) return false;
          const found = shown(site);
          if (typeof found !== "boolean" && !reached.has(found)) reached.set(found, fn);
          return found !== false;
        }) === true;
      if (whole) continue;
      for (let failed: AnyNode | undefined = fn; failed; failed = reached.get(failed)) known.set(failed, false);
      return false;
    }
    // Functions that call each other are entered from outside first, and each such place shows it.
    for (const fn of reached.keys()) known.set(fn, true);
    return true;
  };
  let entrySteps = 0;
  /** The first and the last place of a function through which another may be entered, directly or not; not known when one way is not. */
  interface Reach {
    from: number;
    to: number;
    isKnown: boolean;
  }
  const reaches = new Map<AnyNode, ReadonlyMap<AnyNode, Reach>>();
  /** The {@link Reach} of each function from the places of `home`: a function written as a value is entered where it is made, at the earliest. */
  const reachIn = (home: AnyNode): ReadonlyMap<AnyNode, Reach> => {
    let found = reaches.get(home);
    if (found) return found;
    found = reachFrom(home);
    reaches.set(home, found);
    return found;
  };
  /** The functions each function enters, with the first and the last place there; and the ones with a way in the analyzer cannot tell. */
  let entering: { readonly by: ReadonlyMap<AnyNode, ReadonlyArray<readonly [AnyNode, number, number]>>; readonly unknown: readonly AnyNode[] } | undefined;
  const enteringOf = (): NonNullable<typeof entering> => {
    if (entering) return entering;
    const by = new Map<AnyNode, Array<readonly [AnyNode, number, number]>>();
    const unknown: AnyNode[] = [];
    for (const fn of functions) {
      const ways = fn.type === "FunctionDeclaration" ? entriesOf(fn) : [[entered.parentOf(fn) ?? program, [fn.start]] as const];
      if (!ways) unknown.push(fn);
      for (const [caller, places] of ways ?? []) {
        const way = [fn, places[0]!, places[places.length - 1]!] as const;
        const list = by.get(caller);
        if (list) list.push(way);
        else by.set(caller, [way]);
      }
    }
    return (entering = { by, unknown });
  };
  const reachFrom = (home: AnyNode): ReadonlyMap<AnyNode, Reach> => {
    const { by, unknown } = enteringOf();
    const found = new Map<AnyNode, Reach>();
    /** Passes a value on to each function entered from `fn`, once each: the first to reach it wins. */
    const spread = (starts: ReadonlyArray<readonly [AnyNode, number]>, give: (fn: AnyNode, value: number) => void): void => {
      const seen = new Set<AnyNode>([home]);
      for (const [start, value] of starts) {
        const stack = [start];
        while (stack.length > 0) {
          const fn = stack.pop()!;
          if (seen.has(fn)) continue;
          seen.add(fn);
          give(fn, value);
          for (const [next] of by.get(fn) ?? []) stack.push(next);
        }
      }
    };
    const own = by.get(home) ?? [];
    spread(
      own.map(([fn, from]) => [fn, from] as const).sort((a, b) => a[1] - b[1]),
      (fn, from) => found.set(fn, { from, to: from, isKnown: true }),
    );
    spread(
      own.map(([fn, , to]) => [fn, to] as const).sort((a, b) => b[1] - a[1]),
      (fn, to) => (found.get(fn)!.to = to),
    );
    // A way in that does not pass `home`: from outside it, or one the analyzer cannot tell.
    const isUnknown = new Set(unknown);
    const others = [...unknown, ...[...by.keys()].filter((fn) => fn !== home && !found.has(fn))];
    const fromOthers = others.flatMap((fn) => [...(isUnknown.has(fn) ? [fn] : []), ...(by.get(fn) ?? []).map(([next]) => next)]);
    spread(
      fromOthers.map((fn) => [fn, 0] as const),
      (fn) => {
        const reach = found.get(fn);
        if (reach) reach.isKnown = false;
      },
    );
    return found;
  };
  /** The places a function may be entered from, at most the first and the last of each function when one stretch of `spans` holds both; undefined when the analyzer cannot tell. */
  const entrySites = (fn: AnyNode, spans: Spans): readonly Site[] | undefined => {
    // A function written as a value runs after the code there has made it.
    if (fn.type !== "FunctionDeclaration" && spanAt(spans, fn.start) !== undefined) return [{ at: fn.start, fn: entered.parentOf(fn) }];
    return entriesOf(fn)?.flatMap(([caller, places]) => {
      const ends = [places[0]!, places[places.length - 1]!];
      const isOne = spanAt(spans, ends[0]!) !== undefined && spanAt(spans, ends[0]!) === spanAt(spans, ends[1]!);
      return (isOne ? ends : places).map((at) => ({ at, fn: isFunction(caller) ? caller : undefined }));
    });
  };
  const entryMemo = new Map<AnyNode, ReadonlyArray<readonly [AnyNode, readonly number[]]> | undefined>();
  /** Where a function is named, or called when it has no name of its own, by the function that does, in source order. */
  const entriesOf = (fn: AnyNode): ReadonlyArray<readonly [AnyNode, readonly number[]]> | undefined => {
    if (entryMemo.has(fn)) return entryMemo.get(fn);
    let places: ReadonlyArray<readonly [AnyNode, number]> | undefined;
    if (fn.type === "FunctionDeclaration") {
      const binding = fn.id ? scopes.resolve(fn.id) : undefined;
      if (binding && !globals.mayBeReached(binding, ctx)) {
        const written = new Set<AnyNode>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
        places = binding.references.filter((id) => !written.has(id)).map((id) => [functionAt(id.start) ?? program, id.start]);
      }
    } else places = entered.entries(fn, ctx)?.map(({ caller, start }) => [caller, start]);
    let answer: Array<readonly [AnyNode, readonly number[]]> | undefined;
    if (places) {
      const by = new Map<AnyNode, number[]>();
      for (const [caller, at] of places) {
        const list = by.get(caller);
        if (list) list.push(at);
        else by.set(caller, [at]);
      }
      answer = [...by].map(([caller, list]) => [caller, list.sort((a, b) => a - b)]);
    }
    entryMemo.set(fn, answer);
    return answer;
  };
  /** The innermost function around an offset. */
  const functionAt = (at: number): AnyNode | undefined => {
    let fn: AnyNode | undefined = functions[indexAfter(functionStarts, at) - 1];
    while (fn && fn.end <= at) fn = entered.parentOf(fn);
    return fn && isFunction(fn) ? fn : undefined;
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
        return !table.isListed(value);
      case "IN":
        return value.split(",").every((name) => name.trim() !== "" && !table.isListed(name));
      case "STARTSWITH":
        // The database may read `%` and `_` as any text.
        return !table.mayStart(value.slice(0, /[%_]|$/.exec(value)!.index));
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
   * Where each block's conditions that keep named rows stand, of those added whenever the block
   * runs, in source order; of `sys_properties` the first only. `after` is where the record is
   * created: a condition before that is another record's.
   */
  const namedIn = (conditions: readonly MemberUse[], after: number): Map<AnyNode, readonly Condition[]> => {
    const all = new Map<AnyNode, Condition[]>();
    /** The last of each block's, so far. */
    const last = new Map<AnyNode, Condition>();
    const add = (block: AnyNode, condition: Condition): void => {
      const known = all.get(block);
      if (!known) all.set(block, [condition]);
      else if (table.followed) known.push(condition);
      else if (condition.end < known[0]!.end) known[0] = condition;
      if (condition.end > (last.get(block)?.end ?? -1)) last.set(block, condition);
    };
    /** The same for the branches of an `if` that are no block: `else p.addQuery(…);`. */
    const bare = new Map<AnyNode, Condition>();
    for (const use of conditions) {
      const place = places.get(use.member);
      const block = place?.blocks[place.blocks.length - 1];
      const arm = use.arms[use.arms.length - 1];
      const isBare = table.followed && arm?.type === "ExpressionStatement" && !place?.solid;
      if (!block || !(place.solid || isBare) || use.member.start < after || !keepsNamed(use)) continue;
      const condition = { start: use.member.start, end: use.call!.end, fn: use.fn, loops: use.loops };
      if (place.solid) add(block, condition);
      else if (!bare.has(arm!)) bare.set(arm!, condition);
    }
    const sorted = (): Map<AnyNode, readonly Condition[]> => {
      for (const list of all.values()) list.sort((a, b) => a.end - b.end);
      return all;
    };
    if (all.size + bare.size < 2) return sorted();
    // Both branches of an `if` name the rows: so does the whole.
    eachChoice([...all.keys(), ...bare.keys()], ({ node, block, solid }) => {
      const [then, otherwise] = [node.consequent, node.alternate!].map((arm) => last.get(arm) ?? bare.get(arm));
      if (!then || !otherwise) return undefined;
      const whole = { ...then, start: Math.min(then.start, otherwise.start), end: node.end };
      if (solid) add(block, whole);
      else bare.set(node, whole);
      return solid ? block : node;
    });
    return sorted();
  };

  /** A condition that keeps named rows only, where it stands. */
  interface Condition {
    readonly start: number;
    readonly end: number;
    readonly fn: AnyNode;
    readonly loops: readonly AnyNode[];
  }
  /** The calls of a record that may drop its conditions: where they stand, and the loops and functions they are in. */
  interface Resets {
    readonly starts: readonly number[];
    readonly loops: ReadonlySet<AnyNode>;
    readonly fns: ReadonlySet<AnyNode>;
  }
  const resetsOf = (members: readonly MemberUse[], handed: readonly Omit<Condition, "end">[] = []): Resets => {
    const resets = [...members.filter((use) => RESETS.has(use.name ?? "")).map(({ member, loops, fn }) => ({ start: member.start, loops, fn })), ...handed];
    return {
      starts: resets.map((reset) => reset.start).sort((a, b) => a - b),
      loops: new Set(resets.flatMap((use) => use.loops)),
      fns: new Set(resets.map((use) => use.fn)),
    };
  };
  /**
   * True when such a condition is added on every path to the query `run` makes: before it, in a block
   * around it, and with no call between them that may drop the conditions (`resets`).
   */
  const isNamedRun = (run: MemberUse, named: ReadonlyMap<AnyNode, readonly Condition[]>, resets: Resets): boolean =>
    (places.get(run.member)?.blocks ?? []).some((block) => {
      const use = lastBefore(named.get(block) ?? [], run.member.start);
      if (!use || use.fn !== run.fn) return false;
      if ((resets.starts[indexAfter(resets.starts, use.start)] ?? Infinity) < run.member.start) return false;
      // A function may run between them, and so may an earlier pass of a loop the condition is not in.
      for (const fn of resets.fns) if (fn !== run.fn) return false;
      return !run.loops.some((loop) => resets.loops.has(loop) && !use.loops.includes(loop));
    });

  /** The last of some conditions, in source order, that ends before an offset. */
  const lastBefore = (conditions: readonly Condition[], at: number): Condition | undefined => {
    let [low, high] = [0, conditions.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (conditions[middle]!.end > at) high = middle;
      else low = middle + 1;
    }
    return conditions[low - 1];
  };

  /** True when a member that is read, not called or written, is a field whose value stays here. */
  const isPlainRead = (name: string, place: Place | undefined): boolean => {
    // A method taken without a call, or a member every object has.
    if (KNOWN_METHODS.has(name) || /[A-Z]/.test(name) || name.startsWith("_") || name === "constructor") return false;
    return !ROW_FIELDS.has(name) || (table.followed ? place !== undefined && elementStays(place.member, name) : staysHere(place));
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
    const read = readUses(members, definition.node.end, isLocal ? createdIn : undefined);
    return read && (read.loads || read.names.length > 0) ? read.names : undefined;
  };

  /** What the uses of a record do: the names they give it, whether they load a row, and whether they may drop its conditions. */
  interface Reading {
    readonly names: readonly AnyNode[];
    readonly loads: boolean;
    readonly resets: boolean;
    /** What the functions it is given to do: their names are not in `names`, as many calls may share them. */
    readonly helpers: ReadonlySet<Reading>;
  }

  /**
   * The {@link Reading} of a record's uses; undefined when they may load a row of any name, or the
   * analyzer does not follow one. Queries count in `home` only, the function the record is created
   * in or given to, and conditions after `after`. `helpers` are what the script's functions do with
   * it, where they are called.
   */
  const readUses = (
    members: readonly MemberUse[],
    after: number,
    home: AnyNode | undefined,
    helpers: readonly { readonly at: Omit<Condition, "end">; readonly reading: Reading }[] = [],
  ): Reading | undefined => {
    const names: AnyNode[] = [];
    let loads = helpers.some(({ reading }) => reading.loads);
    const conditions = members.filter((use) => use.call && CONDITIONS.has(use.name ?? ""));
    // A part joined by `^NQ`, or one the analyzer cannot read, widens the query whatever the other conditions are.
    if (conditions.some((use) => encodedOf(use) !== undefined && encodedKeeps(encodedOf(use)) === "unread")) return undefined;
    const named = namedIn(conditions, after);
    const resets = resetsOf(
      members,
      helpers.filter(({ reading }) => reading.resets).map(({ at }) => at),
    );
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
        loads = true;
      } else if (RUNS.has(name)) {
        // A query of another function may run on a record created since the condition was added.
        if (use.fn !== home || !isNamedRun(use, named, resets)) return undefined;
        loads = true;
      } else if (name === "getElement") {
        const field = stringOf(args[0]);
        if (field === undefined || ROW_FIELDS.has(field)) return undefined;
      } else if (!HARMLESS.has(name)) return undefined;
    }
    return { names, loads, resets: resets.starts.length > 0, helpers: new Set(helpers.map(({ reading }) => reading)) };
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

  // -------------------------------------------------------------------------------------
  // Records followed through the script (FIX-111)

  const callees = new Map<Binding, readonly AnyNode[]>();
  /** The functions of the script a callee may be, the same list for each call of a name; none when it may be another, or the script may replace it. */
  const functionsOf = (callee: AnyNode): readonly AnyNode[] => {
    const node = unwrap(callee);
    if (isFunction(node)) return [node];
    const binding = node.type === "Identifier" ? scopes.resolve(node) : undefined;
    if (!binding || globals.mayChange(node, ctx)) return [];
    let known = callees.get(binding);
    if (!known) {
      const fns = binding.definitions.map((d) => (d.kind === "function" ? d.node : d.value && unwrap(d.value)));
      const isKnown = !globals.mayBeReached(binding, ctx) && fns.every((fn) => fn !== undefined && isFunction(fn));
      callees.set(binding, (known = isKnown ? (fns as AnyNode[]) : []));
    }
    return known;
  };

  /** True for a call that only reads its argument `value`: of `gs` or `A4S`, or one that makes a text of it. */
  const onlyReads = (call: CallExpression, value: AnyNode): boolean => {
    const node = unwrap(call.callee);
    if (globals.mayReplace(node, ctx) || globals.mayChange(node, ctx)) return false;
    const name = globalName(node, scopes);
    if (name !== undefined && TEXT_CALLS.has(name)) {
      // The second argument of `JSON.stringify` may be a function, which gets each value.
      const second = call.arguments[1];
      return name !== "JSON.stringify" || (call.arguments[0] === value && (second?.type ?? "Literal") === "Literal");
    }
    const owner = node.type === "MemberExpression" ? (globalName(node.object, scopes) ?? aliasedGlobalName(node.object, scopes)) : undefined;
    return owner === "gs" || owner === "A4S";
  };

  /** True when a value is only read where it goes: dropped, tested, compared, or made a text. */
  const isRead = ({ into, node, tagged }: Use): boolean => {
    switch (into?.type) {
      case undefined:
      case "BinaryExpression":
      case "SwitchStatement":
        return true;
      case "UnaryExpression":
        return into.operator !== "delete";
      case "TemplateLiteral":
        return !tagged;
      case "MemberExpression":
        // `seen[p.name]`: the name of a member is a text.
        return into.computed && into.property === node;
      case "CallExpression":
        return into.arguments.includes(node as never) && onlyReads(into, node);
      default:
        return false;
    }
  };

  /** The answer for a key, once; a key that reaches itself, or one past the bound: no. */
  const once = <K>(compute: (key: K, depth: number) => boolean): ((key: K, depth: number) => boolean) => {
    const known = new Map<K, boolean>();
    return (key, depth) => {
      const answer = known.get(key);
      if (answer !== undefined) return answer;
      known.set(key, false);
      const found = depth < MAX_FOLLOWED && compute(key, depth);
      known.set(key, found);
      return found;
    };
  };
  const isOwn = (binding: Binding): boolean => !hasWith && !globals.mayBeReached(binding, ctx);
  /** True when a variable an element is kept in, or given to as a parameter, is only read. */
  const variableStays = once<Binding>((binding, depth) => isOwn(binding) && flow.usesOf(binding).every((use) => useStays(use, depth + 1)));
  /** The same of a variable that gets what a list holds: an element, or an object with one. */
  const itemStays = once<Binding>(
    (binding, depth) => !replacesTrusted && isOwn(binding) && flow.usesOf(binding).every((use) => useStays(use, depth + 1) || isListUse(use, depth + 1)),
  );
  /** True when a list or an object of the script, in one variable, gives what it holds to no other code. */
  const listStays = once<Binding>((binding, depth) => {
    const value = onlyDefinition(binding)?.value;
    return !replacesTrusted && value !== undefined && isPlainList(unwrap(value)) && flow.usesOf(binding).every((use) => isListUse(use, depth + 1));
  });
  /** {@link listStays} for the variable a list is in, by itself or as a member that holds nothing but a list written there in any object of the script (`var o = { rows: [] }; o.rows.push(…)`). */
  const isKeptList = (target: AnyNode, depth: number): boolean => {
    const node = unwrap(target);
    const inner = node.type === "MemberExpression" ? staticPropertyName(node) : undefined;
    const root = node.type === "MemberExpression" ? unwrap(node.object) : node;
    const binding = root.type === "Identifier" ? scopes.resolve(root) : undefined;
    if (!binding || !listStays(binding, depth)) return false;
    return node.type !== "MemberExpression" || (inner !== undefined && !refilled(binding) && isListMember(inner, depth));
  };
  const refills = new Map<Binding, boolean>();
  /**
   * True when the script changes what a list holds in a way this module does not model (FIX-285): it
   * writes the list's `length` or a member by a name the analyzer cannot read, puts a value into it that
   * is no list or literal written there ({@link LIST_FILLS}, a spread too), or sorts it by a function. A
   * member read from it may then be a value other code made, so it holds no list the script wrote. A list
   * the script only puts its own lists and literals into keeps them, however it moves them.
   */
  const refilled = (binding: Binding): boolean => {
    let answer = refills.get(binding);
    if (answer === undefined) {
      answer = flow.usesOf(binding).some(({ into }) => {
        if (into?.type !== "MemberExpression") return false;
        const name = staticPropertyName(into);
        const at = flow.useOf(into);
        const written = (at?.into?.type === "AssignmentExpression" && at.into.left === into) || at?.into?.type === "UpdateExpression";
        if (name === undefined || name === "length") return written;
        const call = at?.into?.type === "CallExpression" && unwrap(at.into.callee) === into ? at.into : undefined;
        if (!call) return false;
        const fills = LIST_FILLS.get(name);
        if (!fills) return name === "sort" && call.arguments.length > 0;
        const [from, count] = fills;
        return call.arguments.some(
          (argument, i) =>
            argument.type === "SpreadElement" || (i >= from && i < from + count && !["ArrayExpression", "Literal"].includes(unwrap(argument).type)),
        );
      });
      refills.set(binding, answer);
    }
    return answer;
  };
  const ownMembers = new Map<string, boolean>();
  /** True when every member of a name holds a list written in the script: one read from a variable needs an object there that no other code gets. */
  const isListMember = (name: string, depth: number): boolean => {
    if (listMembers.get(name) !== true) return false;
    let own = ownMembers.get(name);
    if (own === undefined) {
      const sources = new Set([...(listSources.get(name) ?? [])].map((id) => (id.type === "Identifier" ? scopes.resolve(id) : undefined)));
      own = [...sources].every((binding) => binding !== undefined && listStays(binding, depth));
      ownMembers.set(name, own);
    }
    return own;
  };
  /** True when what a function of the script returns is only read where each call of it stands. */
  const resultStays = once<AnyNode>(
    (fn, depth) =>
      entered.entries(fn, ctx)?.every(({ call, iterated }) => {
        const use = iterated ? undefined : flow.useOf(call);
        if (!use) return false;
        return valueStays(use, depth + 1);
      }) === true,
  );
  /** True when a value that may be a list, an object or an element is only read where it goes, a variable too (`var rows = main();`). */
  const valueStays = (use: Use, depth: number): boolean => {
    if (use.into?.type !== "VariableDeclarator" || use.holder !== use.node) return useStays(use, depth) || isListUse(use, depth);
    const binding = use.into.id.type === "Identifier" ? scopes.resolve(use.into.id) : undefined;
    return binding !== undefined && (variableStays(binding, depth) || itemStays(binding, depth));
  };
  const calledStays = new Map<unknown, Map<readonly AnyNode[], Map<number, boolean>>>();
  /** True when each function a callee may be only reads what it gets at `index`. */
  const parametersStay = (fns: readonly AnyNode[], index: number, depth: number, stays: (binding: Binding, depth: number) => boolean): boolean => {
    let byFunctions = calledStays.get(stays);
    if (!byFunctions) calledStays.set(stays, (byFunctions = new Map()));
    let known = byFunctions.get(fns);
    if (!known) byFunctions.set(fns, (known = new Map()));
    let answer = known.get(index);
    if (answer === undefined) {
      answer =
        fns.length > 0 &&
        fns.every((fn) => {
          const param = flow.parameterAt(fn, index);
          return param === undefined || (param !== "lost" && stays(param, depth));
        });
      known.set(index, answer);
    }
    return answer;
  };

  /** True when an element is only read where it goes: there, in a plain variable, in a function of the script, or by the wrapper that gets the script's result. */
  const useStays = (use: Use, depth: number): boolean => {
    const { into, node, holder, gets } = use;
    if (use.returned || isRead(use)) return true;
    const isPlain = holder === node || (!replacesTrusted && isPlainList(holder));
    if (use.resultOf) return isPlain && resultStays(use.resultOf, depth);
    // In a list or an object the script only fills, reads back as a text and returns.
    if (holder !== node && gets?.type === "VariableDeclarator") return isKeptList(gets.id, depth);
    if (gets?.type === "CallExpression" && gets.arguments.includes(holder as never)) {
      const callee = unwrap(gets.callee);
      if (callee.type === "MemberExpression" && staticPropertyName(callee) === "push") return isPlain && isKeptList(callee.object, depth);
      if (holder !== node) return isPlain && onlyReads(gets, holder);
    }
    if (gets?.type === "AssignmentExpression" && gets.right === holder && gets.operator === "=" && gets.left.type === "MemberExpression") {
      if (isPlain && isKeptList(gets.left.object, depth)) return true;
    }
    if (holder !== node) return false;
    const kept = (target: AnyNode): boolean => {
      const binding = target.type === "Identifier" ? scopes.resolve(target) : undefined;
      return binding !== undefined && variableStays(binding, depth);
    };
    switch (into?.type) {
      case "MemberExpression":
        return ELEMENT_READS.has(staticPropertyName(into) ?? "");
      case "VariableDeclarator":
        return kept(into.id);
      case "AssignmentExpression":
        if (into.operator !== "=") return into.operator === "+=";
        // Another record's field takes the value only.
        if (into.left.type === "MemberExpression") return isOfOtherTable(into.left.object, ctx);
        return plain.has(into) && kept(into.left);
      case "CallExpression": {
        const index = into.arguments.indexOf(node as never);
        if (index < 0) return false;
        const callee = unwrap(into.callee);
        if (firstSpread(into) <= index) return false;
        // A method of another record, as the value of its condition or field.
        if (callee.type === "MemberExpression") return VALUE_METHODS.has(staticPropertyName(callee) ?? "") && isOfOtherTable(callee.object, ctx);
        const fns = functionsOf(callee);
        return parametersStay(fns, index, depth, variableStays);
      }
      default:
        return false;
    }
  };
  /** True when a use of a list, of an object or of one it holds gives what it holds to no other code. */
  const isListUse = (use: Use, depth: number): boolean => {
    const { into, node, holder, gets } = use;
    if (use.returned || isRead(use)) return true;
    const isPlain = holder === node || (!replacesTrusted && isPlainList(holder));
    if (use.resultOf) return isPlain && resultStays(use.resultOf, depth);
    if (into?.type === "MemberExpression") {
      const name = staticPropertyName(into);
      const at = flow.useOf(into);
      if (!at) return false;
      const call = at.into?.type === "CallExpression" && unwrap(at.into.callee) === into ? at.into : undefined;
      if (at.into?.type === "AssignmentExpression" && at.into.left === into && at.into.operator === "=") return name !== undefined;
      // A number of it, or one kept in it (`o.count++`).
      if ((name === "length" && !call && !listMembers.has(name)) || at.into?.type === "UpdateExpression") return true;
      // A method taken without a call may run anywhere.
      if (name !== undefined && LIST_READS.has(name)) return call !== undefined;
      if (call && name !== undefined && LIST_COPIES.has(name)) {
        if (name === "sort" && call.arguments.length > 0) return false;
        const copy = flow.useOf(call);
        return copy !== undefined && valueStays(copy, depth + 1);
      }
      if (call && name !== undefined && LIST_LOOPS.has(name)) {
        const [callback, ...others] = call.arguments;
        if (!callback || callback.type === "SpreadElement" || others.length > 0) return false;
        const fns = functionsOf(callback);
        return parametersStay(fns, 0, depth, itemStays) && fns.every((fn) => flow.parameterAt(fn, 2) === undefined);
      }
      return valueStays(at, depth + 1);
    }
    // `for (var x of list)`.
    if (into?.type === "ForOfStatement" && into.right === node) {
      const target = into.left.type === "VariableDeclaration" ? into.left.declarations[0]?.id : into.left;
      const item = target?.type === "Identifier" ? scopes.resolve(target) : undefined;
      return item !== undefined && itemStays(item, depth);
    }
    if (gets?.type === "CallExpression" && gets.arguments.includes(holder as never)) {
      const callee = unwrap(gets.callee);
      // A list in a list, or in what is made a text.
      if (callee.type === "MemberExpression" && staticPropertyName(callee) === "push") return isPlain && isKeptList(callee.object, depth);
      return holder !== node && isPlain && onlyReads(gets, holder);
    }
    return false;
  };

  /**
   * True when the record's element `member` is only read where it goes. Its `sys_id` says which record
   * it is and is logged and looked up, so it may go anywhere in a script that changes no element.
   */
  const elementStays = (member: MemberExpression, field: string): boolean => {
    if (field === "sys_id" && !setsElement) return true;
    const use = flow.useOf(member);
    return use !== undefined && useStays(use, 0);
  };

  /** A variable a record is in: where it gets it, the function that holds it, and whether one run of that function may give it several. */
  interface Home {
    readonly node: AnyNode;
    readonly fn: AnyNode;
    readonly repeated: boolean;
    readonly after: number;
  }

  /**
   * True when `binding` holds the record of its one definition `node`, an alias of the variable at
   * `home`, whenever it is used: both belong to one run of the same function, which makes the record
   * once, or the alias is written right where the record is created.
   */
  const isAlias = (binding: Binding, node: AnyNode, home: Home): boolean =>
    onlyDefinition(binding)?.node === node &&
    functionOf(binding.scope) === (home.fn.type === "Program" ? null : home.fn) &&
    (!home.repeated || (defined.get(node) !== undefined && defined.get(node) === defined.get(home.node)));

  /**
   * What the script does with the record a variable holds, through its aliases and the functions it
   * is given to; undefined when a use is not followed.
   */
  const followRecord = (root: Binding, home: Home, depth: number): Reading | undefined => {
    const members: MemberUse[] = [];
    const helpers: Array<{ at: Omit<Condition, "end">; reading: Reading }> = [];
    const group = new Set<Binding>([root]);
    for (const binding of group) {
      for (const member of tracker.membersOf(binding)) members.push(member);
      for (const use of flow.usesOf(binding)) {
        const { into, node, passed } = use;
        if (into?.type === "MemberExpression" && into.object === node) {
          if (passed || unwrap(into.object) !== into.object) return undefined;
          continue;
        }
        if (isRead(use)) continue;
        if (passed) return undefined;
        const target = into?.type === "VariableDeclarator" ? into.id : into?.type === "AssignmentExpression" && plain.has(into) ? into.left : undefined;
        if (target) {
          const alias = target.type === "Identifier" ? scopes.resolve(target) : undefined;
          if (!alias || !isAlias(alias, into!, home)) return undefined;
          group.add(alias);
          continue;
        }
        if (into?.type !== "CallExpression") return undefined;
        const index = into.arguments.indexOf(node as never);
        const fns = index < 0 || firstSpread(into) <= index ? [] : functionsOf(into.callee);
        if (fns.length === 0) return undefined;
        const reading = calledReading(fns, index, depth + 1);
        if (!reading) return undefined;
        if (reading !== NOTHING) helpers.push({ at: { start: into.start, loops: use.loops, fn: use.fn }, reading });
      }
    }
    return readUses(members, home.after, home.fn, helpers);
  };

  const NOTHING: Reading = { names: [], loads: false, resets: false, helpers: new Set() };
  const called = new Map<readonly AnyNode[], Map<number, Reading | undefined>>();
  /** What the functions a callee may be do with the record they get at `index`, all together; undefined when one is not followed. */
  const calledReading = (fns: readonly AnyNode[], index: number, depth: number): Reading | undefined => {
    let known = called.get(fns);
    if (!known) called.set(fns, (known = new Map()));
    if (known.has(index)) return known.get(index);
    known.set(index, undefined);
    const found = new Set<Reading>();
    for (const fn of fns) {
      const param = flow.parameterAt(fn, index);
      if (param === undefined) continue;
      const reading = param === "lost" ? undefined : readingOf(param, fn, depth);
      if (!reading) return undefined;
      found.add(reading);
    }
    const [first, ...others] = found;
    const all = [...found];
    const reading =
      others.length === 0 ? (first ?? NOTHING) : { names: [], loads: all.some((one) => one.loads), resets: all.some((one) => one.resets), helpers: found };
    known.set(index, reading);
    return reading;
  };

  const readings = new Map<Binding, Reading | undefined>();
  /** What a function of the script does with the record its parameter gets. */
  const readingOf = (param: Binding, fn: AnyNode, depth: number): Reading | undefined => {
    if (readings.has(param)) return readings.get(param);
    // A function that gives the record to itself is not followed, nor one past the bound.
    readings.set(param, undefined);
    const reading =
      depth < MAX_FOLLOWED && param.definitions.length === 1 ? followRecord(param, { node: fn, fn, repeated: false, after: fn.start }, depth) : undefined;
    readings.set(param, reading);
    return reading;
  };

  /** True when every row a record is loaded with, and every name it is given, is known and not listed. */
  const isNamedRecord = (binding: Binding, definition: Binding["definitions"][number]): boolean => {
    const fn = tracker.writeAt(definition.node)?.fn;
    if (!fn || functionOf(binding.scope) !== (fn.type === "Program" ? null : fn)) return false;
    const home = { node: definition.node, fn, repeated: repeated.has(definition.node), after: definition.node.end };
    const reading = followRecord(binding, home, 0);
    if (!reading) return false;
    const all = new Set([reading]);
    let hasName = reading.loads;
    for (const { names, helpers } of all) {
      if (!names.every((name) => stringsOf(name)?.every((text) => !table.isListed(text) && !/javascript:/i.test(text)) === true)) return false;
      hasName ||= names.length > 0;
      for (const helper of helpers) all.add(helper);
    }
    return hasName;
  };

  const namedVariables = new Map<Binding, boolean>();
  const isNamed = (record: AnyNode, depth = 0): boolean => {
    const node = unwrap(record);
    if (hasWith || depth >= MAX_FOLLOWED || globals.mayChange(node, ctx)) return false;
    if (isOfOtherTable(node, ctx)) return true;
    const binding = node.type === "Identifier" ? scopes.resolve(node) : undefined;
    if (!binding) return false;
    const known = namedVariables.get(binding);
    if (known !== undefined) return known;
    // A variable that reaches itself is not followed.
    namedVariables.set(binding, false);
    const definition = binding.definitions[0];
    let answer = false;
    if (binding.definitions.length === 1 && definition?.kind === "param") answer = isGivenNamed(binding, definition.node, depth + 1);
    else {
      const only = onlyDefinition(binding);
      const value = only?.value && unwrap(only.value);
      if (value?.type === "Identifier") answer = isNamed(value, depth + 1);
      else if (value && isFreshRecord(value, ctx.values, ctx)) answer = isNamedRecord(binding, only!);
    }
    namedVariables.set(binding, answer);
    return answer;
  };

  /** True when every call of a function gives its parameter a record that is named, or of another table. */
  const isGivenNamed = (param: Binding, fn: AnyNode, depth: number): boolean => {
    if (!isFunction(fn)) return false;
    const index = fn.params.findIndex((p) => p.type === "Identifier" && scopes.resolve(p) === param);
    const entries = index < 0 || flow.parameterAt(fn, index) !== param ? undefined : entered.entries(fn, ctx);
    return (
      entries?.every(({ call, iterated }) => {
        const callee = unwrap(call.callee);
        // `.call`, `.apply` and `forEach` do not pass the parameters in place; another function may stand under the name.
        if (iterated || callee.type === "MemberExpression" || !functionsOf(callee).includes(fn)) return false;
        const argument = call.arguments[index];
        return argument !== undefined && firstSpread(call) > index && isNamed(argument, depth);
      }) === true
    );
  };

  let kept: Set<AnyNode> | undefined;
  return {
    isNamed: (record) => isNamed(record),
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

const plainLists = new WeakMap<AnyNode, boolean>();

/** True for an array or an object written out with no member, at any depth written there, that runs when a text is made of it; what it holds is followed on its own. */
function isPlainList(node: AnyNode): boolean {
  if (node.type !== "ArrayExpression" && node.type !== "ObjectExpression") return false;
  let answer = plainLists.get(node);
  if (answer === undefined) plainLists.set(node, (answer = hasPlainMembers(node)));
  return answer;
}

function hasPlainMembers(list: AnyNode): boolean {
  const stack: AnyNode[] = [list];
  while (stack.length > 0) {
    const node = unwrap(stack.pop()!);
    if (node.type === "ArrayExpression") {
      for (const element of node.elements) if (element) stack.push(element);
    } else if (node.type === "ObjectExpression") {
      for (const property of node.properties) {
        if (property.type !== "Property" || property.computed || property.kind !== "init") return false;
        const key = property.key.type === "Identifier" ? property.key.name : property.key.type === "Literal" ? String(property.key.value) : "";
        if (MADE_TEXT.has(key) || key === "__proto__") return false;
        stack.push(property.value);
      }
    }
  }
  return true;
}

/** The index of a call's first spread argument; past its arguments when it has none. */
function firstSpread(call: CallExpression): number {
  const found = call.arguments.findIndex((argument) => argument.type === "SpreadElement");
  return found < 0 ? call.arguments.length : found;
}

/** `A4S.mustInsert` or `A4S.mustUpdate`, also through an alias of `A4S`. */
function isWriteHelper(callee: AnyNode, ctx: WalkContext): boolean {
  if (callee.type !== "MemberExpression") return false;
  const name = staticPropertyName(callee);
  if (name !== "mustInsert" && name !== "mustUpdate") return false;
  return (globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes)) === "A4S";
}
