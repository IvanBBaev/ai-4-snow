// Where a call may run the wrapper's `table` or `count` helper without naming it on `A4S` (FIX-142).
// Pure: no I/O.
//
// `A4S.table('syslog')`, and the same on a variable that holds `A4S` (FIX-089), is the wrapper's
// record on `syslog`. The helper runs as well where it is taken as a value: into a variable
// (`var t = A4S.table; t('syslog')`), by a pattern (`var { table } = A4S`), through a sequence
// (`(0, A4S.table)(…)`, `(0, A4S).table(…)`, `var api = (0, A4S)`), a choice or an assignment, bound
// by `.bind`, run by `.call`, `.apply`, `Reflect.apply` or `Reflect.construct`, after `new` (the
// helper returns its record, so `new A4S.table('syslog')` is that record), and under a member name the
// analyzer cannot read (`A4S[k]`, either helper). `helperRun` finds these; the value model gives such
// a call the helper's record beside the unknown value, as the form may run something else, so a rule
// that refuses what it cannot type still refuses it there (fail closed).
//
// Whether a value is `A4S` is helper-alias.ts's to decide (`isHelper`), and so is the doubt about the
// helper; this module only follows the helper's function from there.

import type { AnyNode, TemplateLiteral } from "../../vendor/acorn/acorn.mjs";
import { staticPropertyName, unwrap } from "./ast.js";
import { isHelper } from "./helper-alias.js";
import { createResolver } from "./resolve.js";
import type { Binding, Definition, ScopeAnalysis } from "./scope.js";
import { aliasedGlobalName, globalName } from "./values.js";

/** `table`, which makes a record on its table (B-614). */
export const TABLE_HELPER = 1;
/** `count`, which counts the rows of a table (B-614, B-253). */
export const COUNT_HELPER = 2;
const HELPER_BITS: ReadonlyMap<string, number> = new Map([
  ["table", TABLE_HELPER],
  ["count", COUNT_HELPER],
]);
/** A member of `A4S` whose name the analyzer cannot read may be either. */
const ANY_HELPER = TABLE_HELPER | COUNT_HELPER;
/** How deep an expression is followed; past it, it may be the helper (fail closed). */
const MAX_HELPER_DEPTH = 32;
const LOGICAL_ASSIGNMENTS: ReadonlySet<string> = new Set(["||=", "&&=", "??="]);
const REFLECT_APPLY: ReadonlySet<string> = new Set(["Reflect.apply", "global.Reflect.apply"]);
const REFLECT_CONSTRUCT: ReadonlySet<string> = new Set(["Reflect.construct", "global.Reflect.construct"]);

const bitsOf = (name: string | undefined): number => (name === undefined ? ANY_HELPER : (HELPER_BITS.get(name) ?? 0));

/** An argument of a run; undefined for one the analyzer does not see. */
type Argument = AnyNode | undefined;

/** One run of a helper that a call, a template's tag or a `new` may make. */
export interface HelperRun {
  /** The helpers it may run: {@link TABLE_HELPER}, {@link COUNT_HELPER}, or both. */
  readonly helpers: number;
  /** Its arguments as far as the analyzer sees them, the table first, then `count`'s query; a spread hides its own and what follows. */
  readonly args: readonly Argument[];
  /** The template whose text is the table, for a tag that gets it as its first argument. */
  readonly template?: TemplateLiteral;
  /**
   * Arguments `.bind` gave the helper, which the analyzer cannot read, may come before `args`: the
   * table may be one of these expressions, or one it does not know.
   */
  readonly unbound?: readonly AnyNode[];
}

/** The expression whose value `expr` is: `(0, A4S)`, `(A4S)` and `(x = A4S)` are `A4S`. */
function valueNode(expr: AnyNode): AnyNode {
  let e = unwrap(expr);
  for (let i = 0; i < MAX_HELPER_DEPTH; i++) {
    if (e.type === "SequenceExpression") e = unwrap(e.expressions[e.expressions.length - 1]!);
    else if (e.type === "AssignmentExpression" && e.operator === "=") e = unwrap(e.right);
    else break;
  }
  return e;
}

/** The variables every write of which is `A4S` behind a sequence or an assignment (`var api = (0, A4S)`), also through other variables. */
const sequenceAliases = new WeakMap<ScopeAnalysis, (binding: Binding) => boolean>();

function isSequenceAlias(binding: Binding, scopes: ScopeAnalysis): boolean {
  let resolve = sequenceAliases.get(scopes);
  if (!resolve) {
    resolve = createResolver<boolean>({
      definitions: ({ definitions }) => definitions.map((d) => (d.kind === "init" || d.kind === "assign" ? d.value : undefined)),
      read: (value) => holdsHelper(value, scopes),
      union: (all) => all.length > 0 && all.every(Boolean),
      same: (a, b) => a === b,
      turn: (next) => next,
      // Variables that only name each other hold nothing.
      unknown: false,
      withUnknown: () => false,
      work: () => 0,
    });
    sequenceAliases.set(scopes, resolve);
  }
  return resolve(binding);
}

/** True when the value of `expr` is `A4S` as helper-alias.ts decides it, also behind a sequence or an assignment, and through a variable that holds only such a value. */
function holdsHelper(expr: AnyNode, scopes: ScopeAnalysis): boolean {
  const e = valueNode(expr);
  if (isHelper(e, scopes)) return true;
  const binding = e.type === "Identifier" ? scopes.resolve(e) : undefined;
  return binding !== undefined && isSequenceAlias(binding, scopes);
}

/** The name of a member or of a pattern's key; undefined for one computed at run time. */
function keyOf(key: AnyNode, computed: boolean): string | undefined {
  if (key.type === "Literal" && (typeof key.value === "string" || typeof key.value === "number")) return String(key.value);
  return !computed && key.type === "Identifier" ? key.name : undefined;
}

/** The helper functions each variable may hold, as bits, read once for each. */
const holders = new WeakMap<ScopeAnalysis, (binding: Binding) => number>();
/** The value an element of a pattern takes its member from: `A4S` of `var { table: t } = A4S`. */
const patternSources = new WeakMap<AnyNode, AnyNode>();

function heldFunction(binding: Binding, scopes: ScopeAnalysis): number {
  let resolve = holders.get(scopes);
  if (!resolve) {
    resolve = createResolver<number>({
      definitions: ({ definitions }) =>
        definitions.map((d) => (d.kind === "init" || d.kind === "assign" ? d.value : d.kind === "pattern" ? patternElement(d) : undefined)),
      read: (value) => helperFunction(value, scopes, 0),
      union: (all) => all.reduce((bits, one) => bits | one, 0),
      same: (a, b) => a === b,
      turn: (next) => next,
      unknown: 0,
      withUnknown: (value) => value,
      work: () => 0,
    });
    holders.set(scopes, resolve);
  }
  return resolve(binding);
}

/**
 * The property of an object pattern, right below the value it takes apart, that writes the variable
 * of `definition` (`table: t` of `var { table: t } = A4S`, with a default too); undefined for any
 * other place in a pattern.
 */
function patternElement({ node, target }: Definition): AnyNode | undefined {
  const pattern = node.type === "VariableDeclarator" ? node.id : node.type === "AssignmentExpression" ? node.left : undefined;
  const source = node.type === "VariableDeclarator" ? node.init : node.type === "AssignmentExpression" ? node.right : undefined;
  if (pattern?.type !== "ObjectPattern" || !source) return undefined;
  for (const property of pattern.properties) {
    if (property.type !== "Property") continue;
    const value = property.value.type === "AssignmentPattern" ? property.value.left : property.value;
    if (value !== target) continue;
    patternSources.set(property, source);
    return property;
  }
  return undefined;
}

/**
 * The helpers the function `expr` may be, as bits: a member `table` or `count` of `A4S` (either under
 * a name the analyzer cannot read), and that member taken into variables, by a pattern, in a sequence,
 * a choice or an assignment, or bound. Every part is read (resolve.ts).
 */
function helperFunction(expr: AnyNode, scopes: ScopeAnalysis, depth: number): number {
  if (depth > MAX_HELPER_DEPTH) return ANY_HELPER;
  const e = unwrap(expr);
  const next = (node: AnyNode): number => helperFunction(node, scopes, depth + 1);
  switch (e.type) {
    case "MemberExpression":
      if (e.property.type === "PrivateIdentifier" || !holdsHelper(e.object, scopes)) return 0;
      return bitsOf(keyOf(e.property, e.computed));
    case "Identifier": {
      const binding = scopes.resolve(e);
      return binding ? heldFunction(binding, scopes) : 0;
    }
    case "SequenceExpression":
      return next(e.expressions[e.expressions.length - 1]!);
    case "ConditionalExpression":
      return next(e.consequent) | next(e.alternate);
    case "LogicalExpression":
      return next(e.left) | next(e.right);
    case "AssignmentExpression":
      if (e.operator === "=") return next(e.right);
      return LOGICAL_ASSIGNMENTS.has(e.operator) ? next(e.left) | next(e.right) : 0;
    case "CallExpression": {
      // `A4S.table.bind(A4S)` runs the helper.
      const callee = unwrap(e.callee);
      return callee.type === "MemberExpression" && staticPropertyName(callee) === "bind" ? next(callee.object) : 0;
    }
    case "Property": {
      const source = patternSources.get(e);
      return source && holdsHelper(source, scopes) ? bitsOf(keyOf(e.key, e.computed)) : 0;
    }
    default:
      return 0;
  }
}

/** The arguments the analyzer sees: a spread hides its own and what follows. */
function argumentList(args: ReadonlyArray<AnyNode | null>): Argument[] {
  const seen: Argument[] = [];
  for (const arg of args) {
    if (arg?.type === "SpreadElement") return [...seen, undefined];
    seen.push(arg ?? undefined);
  }
  return seen;
}

/** The arguments of a list given to `.apply` or `Reflect`: an array literal's elements. */
function listArguments(list: Argument): Argument[] {
  const array = list && unwrap(list);
  return array?.type === "ArrayExpression" ? argumentList(array.elements) : [undefined];
}

/** The expressions read to find the arguments `.bind` gave one function, at most; past it they are not known. */
const MAX_BOUND_STEPS = 256;
/** The variables of a chain, each written once with the next, followed as one step, at most. */
const MAX_CHAIN = 100_000;

/**
 * What `.bind` gave a function before its call's own arguments: `args` where the analyzer reads them,
 * else `firsts`, the expressions that may be the first of them, and the table there.
 */
type Bound = { readonly args: readonly Argument[] } | { readonly firsts: readonly AnyNode[] };

const NOT_BOUND: Bound = { args: [] };

/** The expressions that may be the first argument once `bound` comes first, with a call's own `first`; none for one the analyzer does not see. */
function firstsOf(bound: Bound, first: Argument): AnyNode[] {
  if (!("args" in bound)) return first ? [...bound.firsts, first] : [...bound.firsts];
  const head = bound.args.length > 0 ? bound.args[0] : first;
  return head ? [head] : [];
}

/** What each variable's function was given by `.bind`, where reading it was not cut short. */
const boundOf = new WeakMap<ScopeAnalysis, Map<Binding, Bound>>();

/** The one value a variable written once is written with; undefined for any other. */
function onlyValue(binding: Binding): AnyNode | undefined {
  if (binding.definitions.length !== 1) return undefined;
  const [d] = binding.definitions;
  return (d!.kind === "init" || d!.kind === "assign") && d!.value ? d!.value : undefined;
}

/**
 * The arguments `.bind` gives the function `expr` holds before those of its call, through variables
 * and sequences. Where they may differ, or the reading is past its bound, only the expressions that
 * may come first are kept. A variable met again on the way (a cycle) adds none.
 */
function boundArguments(expr: AnyNode, scopes: ScopeAnalysis, state = { steps: 0, cut: false, open: new Set<Binding>() }): Bound {
  if (++state.steps > MAX_BOUND_STEPS) {
    state.cut = true;
    return { firsts: [] };
  }
  const e = unwrap(expr);
  const next = (node: AnyNode): Bound => boundArguments(node, scopes, state);
  /** One of `parts`: the same arguments when each gives none, else what may come first in any. */
  const either = (parts: readonly AnyNode[]): Bound => {
    const all = parts.map(next);
    if (all.every((bound) => "args" in bound && bound.args.length === 0)) return NOT_BOUND;
    return { firsts: all.flatMap((bound) => firstsOf(bound, undefined)) };
  };
  switch (e.type) {
    case "CallExpression": {
      const callee = unwrap(e.callee);
      if (callee.type !== "MemberExpression" || staticPropertyName(callee) !== "bind") return NOT_BOUND;
      const before = next(callee.object);
      const given = argumentList(e.arguments).slice(1);
      return "args" in before ? { args: [...before.args, ...given] } : { firsts: firstsOf(before, given[0]) };
    }
    case "Identifier": {
      let known = boundOf.get(scopes);
      if (!known) boundOf.set(scopes, (known = new Map()));
      // A chain of variables, each written once with the next, is one step.
      const chain = new Set<Binding>();
      let binding = scopes.resolve(e);
      for (let value = binding && onlyValue(binding); binding && value?.type === "Identifier" && !known.has(binding); value = binding && onlyValue(binding)) {
        if (state.open.has(binding) || chain.has(binding) || chain.size >= MAX_CHAIN) break;
        chain.add(binding);
        binding = scopes.resolve(value);
      }
      if (!binding) return NOT_BOUND;
      if (state.open.has(binding) || chain.has(binding) || chain.size >= MAX_CHAIN) {
        // A cycle adds no arguments; a chain past its bound may hold any.
        state.cut = true;
        return chain.size >= MAX_CHAIN ? { firsts: [] } : NOT_BOUND;
      }
      let found = known.get(binding);
      if (!found) {
        const cut = state.cut;
        state.cut = false;
        state.open.add(binding);
        const only = onlyValue(binding);
        const values = binding.definitions.flatMap((d) => ((d.kind === "init" || d.kind === "assign") && d.value ? [d.value] : []));
        found = only ? next(only) : either(values);
        state.open.delete(binding);
        if (!state.cut) known.set(binding, found);
        state.cut ||= cut;
      }
      if (!state.cut) for (const link of chain) known.set(link, found);
      return found;
    }
    case "SequenceExpression":
      return next(e.expressions[e.expressions.length - 1]!);
    case "ConditionalExpression":
      return either([e.consequent, e.alternate]);
    case "LogicalExpression":
      return either([e.left, e.right]);
    case "AssignmentExpression":
      return e.operator === "=" ? next(e.right) : either([e.left, e.right]);
    default:
      return NOT_BOUND;
  }
}

/** The run of the helpers `fn` may be, with the arguments its call gives after the ones `.bind` gave it. */
function runOf(fn: AnyNode, given: readonly Argument[], scopes: ScopeAnalysis, template?: TemplateLiteral): HelperRun | undefined {
  const helpers = helperFunction(fn, scopes, 0);
  if (!helpers) return undefined;
  const bound = boundArguments(fn, scopes);
  if ("args" in bound)
    return bound.args.length > 0 ? { helpers, args: [...bound.args, ...given] } : { helpers, args: given, ...(template ? { template } : {}) };
  // Bound arguments the analyzer cannot read may come first: the table may be one of them, or the call's own.
  return { helpers, args: given, ...(template ? { template } : {}), unbound: bound.firsts };
}

/**
 * The helper a call, a template's tag or a `new` may run: `table` or `count` called on `A4S` (a
 * member it cannot name may be either; `nameOf` reads a key computed from known strings), and that
 * member taken into a variable, by a pattern, into a sequence or a choice, bound, run by `.call`,
 * `.apply`, `Reflect.apply` or `Reflect.construct`, or after `new`. Undefined where no helper may run.
 */
export function helperRun(node: AnyNode, scopes: ScopeAnalysis, nameOf?: (key: AnyNode) => string | undefined): HelperRun | undefined {
  if (node.type === "NewExpression") return runOf(node.callee, argumentList(node.arguments), scopes);
  if (node.type !== "CallExpression" && node.type !== "TaggedTemplateExpression") return undefined;
  const call = node.type === "CallExpression";
  const callee = unwrap(call ? node.callee : node.tag);
  // A tag's first argument is the list of its template's strings, the later ones its `${…}`.
  const given: readonly Argument[] = call ? argumentList(node.arguments) : [undefined, ...node.quasi.expressions];
  const template = call ? undefined : node.quasi;
  if (callee.type !== "MemberExpression") return runOf(callee, given, scopes, template);
  if (callee.property.type === "PrivateIdentifier") return undefined;
  const name = keyOf(callee.property, callee.computed) ?? (callee.computed ? nameOf?.(callee.property) : undefined);
  if (call && (name === "call" || name === "apply")) {
    const run = runOf(callee.object, name === "call" ? given.slice(1) : listArguments(given[1]), scopes);
    if (run) return run;
  }
  if (call && given[0] && (name === "apply" || name === "construct")) {
    const owner = globalName(callee, scopes) ?? aliasedGlobalName(callee, scopes) ?? "";
    if (REFLECT_APPLY.has(owner)) return runOf(given[0], listArguments(given[2]), scopes);
    if (REFLECT_CONSTRUCT.has(owner)) return runOf(given[0], listArguments(given[1]), scopes);
  }
  const helpers = holdsHelper(callee.object, scopes) ? bitsOf(name) : 0;
  return helpers ? { helpers, args: given, ...(template ? { template } : {}) } : undefined;
}
