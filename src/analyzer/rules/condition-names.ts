// Where a condition's field and its record come from (FIX-198), for the checks of kb.ts on a write
// whose condition the platform may drop. Pure: no I/O.
//
// The value model (values.ts) is flow-insensitive and stops at a function's parameter, so it cannot
// tell which of the names a variable is given reach a condition, nor what a helper is called with.
// After the walk this module answers, for one expression where it is read:
// - `names`: the texts it may hold there, from the writes of its variables that reach it, the
//   arguments of every call of its function, the elements of a list, the keys and members of an
//   object, also in a list of them, a local function's results; a test before it (`if (!f) return`,
//   `if (!f) f = 'number'`, `list.indexOf(f) < 0`) counts. `open` when a part of it cannot be read
//   or it may be undefined there (assigned.ts; `unset`: only that);
// - `records`: the variables and the places that make the record it may hold, through the calls of
//   its function too, with the tables of those it follows; `open` when a part cannot be followed;
// - `noRecord`: true only when nothing it may hold is a record, as for an object of a class the
//   script or a script include defines, whose `query(…)` is its own. A class of the script proves it
//   only while every use of it is one that leaves its prototype alone, and a script include's name
//   only while nothing the script writes may be that name (script-writes.ts).
//
// Every answer is kept by expression, and by variable for a parameter; a variable's writes are
// looked at up to MAX_LOOK from where it is read and an answer holds at most MAX_NAMES names or
// MAX_FOLLOWED records, past which it is `open`: the cost is linear in the script.

import type { AnyNode, Identifier } from "../../../vendor/acorn/acorn.mjs";
import { childrenOf, isFunction, isLoop, parentMap, staticPropertyName, unwrap } from "../ast.js";
import { serverGlobal } from "../api.js";
import { parseEncodedQuery } from "../encoded-query.js";
import type { Binding, Definition } from "../scope.js";
import { aliasedGlobalName, globalName } from "../values.js";
import type { FinishContext } from "../walk.js";
import type { Assigned } from "./assigned.js";
import { multipleName, multipleRecord } from "./multiple-class.js";
import { RUN_BY_READS, type ScriptWrites } from "./script-writes.js";
import type { Runs } from "./runs.js";
import { ELEMENT_CALLBACKS } from "./table-args.js";

/** Variables and parts followed one from inside the other, at most. */
const MAX_DEPTH = 64;
/** Names an expression may hold, at most: past it the others are not known. */
export const MAX_NAMES = 64;
/** Values a parameter gets by all the calls of its function, at most: past it they are not known. */
const MAX_GIVEN = 256;
/** The part of a condition before its operator that is read, at most: no field's name and operator are longer. */
const MAX_TERM = 512;
/** Ways an encoded query may end, kept for each part of it, at most: past it the part is not read. */
const MAX_ENDS = 16;
/** Variables and places that make a record followed from one expression, at most. */
export const MAX_FOLLOWED = 64;
/** Writes of one variable looked at before a read of it, and after it in a loop around it, at most: past it every write reaches the read. */
export const MAX_LOOK = 64;
/** Parts of one test (`a && b && …`) looked at for an index, from its end, at most: past it the others prove nothing. */
const MAX_COMPARED = 64;

/** The texts an expression may hold; `open`: it may hold another value too, or none. */
export interface HeldNames {
  readonly names: ReadonlySet<string>;
  readonly open: boolean;
}
/** What is read of an expression: `unset` and `nil`: it may be `undefined` or `null` there, which a test or `||` may rule out. */
interface Names extends HeldNames {
  readonly unset?: boolean;
  readonly nil?: boolean;
}
/** A part of the script, by its places in the source. */
type Span = Pick<AnyNode, "start" | "end">;

/** The records an expression may hold: their keys as `recordKeys` in kb.ts gives them, and their tables, null for one that is not a literal. */
export interface HeldRecords {
  readonly keys: ReadonlySet<string>;
  readonly tables: ReadonlySet<string | null>;
  /** One of them is a record or a query the analyzer types. */
  readonly record: boolean;
  readonly open: boolean;
}

export interface ConditionNames {
  names(expr: AnyNode): HeldNames;
  records(expr: AnyNode): HeldRecords;
  noRecord(expr: AnyNode): boolean;
  /** The expression may hold no value there: a variable written on some paths only, a function that may end without a `return`. */
  unset(expr: AnyNode): boolean;
  /** An encoded query one of whose conditions is on a field the analyzer cannot read: `A4S.params.q`, `f + '=1'`; a part after an operator is a value. */
  fieldUnread(query: AnyNode): boolean;
  /** The variable is written in the function that reads it here only, and not by an outer call of it. */
  isLocal(id: Identifier): boolean;
}

export interface NameSources {
  readonly calls: Runs;
  /** What the script writes, by name. */
  readonly script: ScriptWrites;
  /** The list or object literal a variable holds, when nothing in the script changes it. */
  readonly held: (binding: Binding) => AnyNode | undefined;
  /** What a list in a variable holds that the script fills with `push` or `unshift` and otherwise only reads: undefined where it may be changed unseen. */
  readonly filled: (binding: Binding) => readonly AnyNode[] | undefined;
  /** Nothing changes what the variable holds at any depth. */
  readonly still: (binding: Binding) => boolean;
  /** Where a variable surely has a value: `before` also through the calls of the function the use is in. */
  readonly written: Assigned;
  /** Every variable in the expression surely has a value there. */
  readonly whole: (expr: AnyNode) => boolean;
  /** The key of the place that makes a record: a `new`, a call of the wrapper's helper, …; undefined for any other expression. */
  readonly made: (node: AnyNode) => string | undefined;
  /** What the script runs a function on with `.call`, `.apply`, `.bind` or `Reflect.apply`; undefined for one it cannot see. */
  readonly ranOn: () => ReadonlyArray<AnyNode | undefined>;
}

const OPEN: Names = { names: new Set(), open: true };
const UNSET: Names = { names: new Set(), open: false, unset: true };
const NIL: Names = { names: new Set(), open: false, nil: true };
const NOT_FOLLOWED: HeldRecords = { keys: new Set(), tables: new Set(), record: false, open: true };
const isNothing = (n: AnyNode): boolean => (n.type === "Literal" && n.value === null && !n.regex) || (n.type === "Identifier" && n.name === "undefined");

export function conditionNames(ctx: FinishContext, { calls, script: writes, held, filled, still, written, whole, made, ranOn }: NameSources): ConditionNames {
  const parents = parentMap(ctx.program);
  const bindingOf = (id: Identifier): Binding | undefined => ctx.scopes.resolve(id);

  const functionOf = new Map<AnyNode, AnyNode>();
  /** The function a node is in; the program for the script's body. */
  const inside = (node: AnyNode): AnyNode => {
    const passed: AnyNode[] = [];
    let at = parents.get(node);
    let answer: AnyNode | undefined;
    for (; at && !answer; at = parents.get(at)) {
      answer = functionOf.get(at) ?? (isFunction(at) || at.type === "Program" ? at : undefined);
      if (!answer) passed.push(at);
    }
    answer ??= ctx.program;
    for (const n of passed) functionOf.set(n, answer);
    return answer;
  };

  // -------------------------------------------------------------------------------------
  // The writes of a variable that reach a read of it

  /** The function a variable is declared in: each run of it has its own. */
  const homeOf = (binding: Binding): AnyNode => {
    const at = binding.scope.node ?? ctx.program;
    return isFunction(at) ? at : inside(at);
  };
  /** For a variable written in one function, that function; null where a write may run at any time beside the read. */
  const writtenIn = new Map<Binding, AnyNode | null>();
  const writerOf = (binding: Binding): AnyNode | null => {
    let fn = writtenIn.get(binding);
    if (fn === undefined) {
      const own = homeOf(binding);
      // A variable of an outer function keeps what an earlier call of the writing one gave it.
      const here = binding.definitions.every((d) => d.kind === "function" || d.kind === "param" || inside(d.node) === own);
      const inOrder = binding.definitions.every((d, i, all) => i === 0 || all[i - 1]!.target.start <= d.target.start);
      // `arguments[0] = …` writes the parameter at a place that is not one of its definitions.
      const seen = binding.definitions.every((d) => d.kind !== "param" || !writes.argumentsOf(d.node));
      fn = here && inOrder && seen ? own : null;
      writtenIn.set(binding, fn);
    }
    return fn;
  };
  /** The block a plain write is a statement of: what follows it there runs after it. */
  const blockOf = (d: Definition): AnyNode | undefined => {
    if ((d.kind !== "init" && d.kind !== "assign") || (d.kind === "assign" && d.operator !== "=")) return undefined;
    const statement = parents.get(d.node);
    if (statement?.type !== (d.node.type === "VariableDeclarator" ? "VariableDeclaration" : "ExpressionStatement")) return undefined;
    const block = parents.get(statement);
    return block && ["Program", "BlockStatement", "SwitchCase", "ForStatement"].includes(block.type) ? block : undefined;
  };
  /** The place in `all`, in source order, of the first write from `start` on. */
  const firstFrom = (all: readonly Definition[], start: number): number => {
    let [low, high] = [0, all.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (all[mid]!.target.start < start) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  /** The writes that may give the variable what it holds at `use`: every one, but for those that another write surely replaces before it. */
  const reaching = (binding: Binding, use: AnyNode): readonly Definition[] => {
    const all = binding.definitions;
    if (all.length < 2 || writerOf(binding) !== inside(use)) return all;
    // The first write after the read, by its place in the source.
    let low = firstFrom(all, use.start);
    // A write whose own value holds the read (`q = q + '^…'`) runs after it.
    while (low > 0 && all[low - 1]!.node.start <= use.start && use.end <= all[low - 1]!.node.end) low--;
    const found: Definition[] = [];
    let sure: Definition | undefined;
    for (let i = low - 1; i >= 0 && !sure; i--) {
      if (low - i > MAX_LOOK) return all;
      const d = all[i]!;
      found.push(d);
      const block = blockOf(d);
      if (block && d.node.end <= use.start && block.start <= use.start && use.end <= block.end) sure = d;
    }
    // A loop around the read that the sure write is not run again in brings the later writes back to it.
    let loop: AnyNode | undefined;
    for (let at = parents.get(use), child: AnyNode = use; at && !isFunction(at); child = at, at = parents.get(at)) {
      if (!isLoop(at) || (at.type === "ForStatement" && child === at.init)) continue;
      const again =
        sure !== undefined &&
        at.start <= sure.node.start &&
        sure.node.end <= at.end &&
        !(at.type === "ForStatement" && at.init && sure.node.end <= at.init.end);
      if (!again) loop = at;
    }
    for (let i = low; loop && i < all.length && all[i]!.target.start < loop.end; i++) {
      if (i - low > MAX_LOOK) return all;
      found.push(all[i]!);
    }
    return found;
  };

  // -------------------------------------------------------------------------------------
  // What a function is called with, and what it returns

  type Given = readonly AnyNode[] | undefined;
  /** The arguments of a function that leaves one out: it is undefined there. */
  const leftOut = new Set<Definition>();
  const givenTo = new Map<Definition, Given>();
  /** Every value a parameter gets, but for none (`leftOut`); undefined when one cannot be seen. */
  const given = (d: Definition): Given => {
    if (givenTo.has(d)) return givenTo.get(d);
    const answer = ((): Given => {
      const fn = d.node;
      if (!isFunction(fn)) return undefined;
      const index = fn.params.findIndex((p) => p === d.target || (p.type === "AssignmentPattern" && p.left === d.target));
      const entries = index < 0 ? undefined : calls.entries(fn, ctx);
      // `arguments[0] = …` changes the parameter too.
      if (!entries || writes.argumentsOf(fn)) return undefined;
      const out: AnyNode[] = [];
      for (const { call } of entries) {
        const callee = unwrap(call.callee);
        const method = callee.type === "MemberExpression" ? staticPropertyName(callee) : undefined;
        if (callee.type === "MemberExpression" && !isFunction(unwrap(callee.object))) {
          // An array's element callback.
          if (method === undefined || ELEMENT_CALLBACKS.get(method) !== index) return undefined;
          // The parameter after the index is the list itself, which the callback may change.
          if (writes.usesArguments(fn) || fn.params.length > index + 2 || fn.params.some((p) => p.type === "RestElement")) return undefined;
          const elements = elementsOf(callee.object);
          if (!elements || elements.length > MAX_GIVEN) return undefined;
          for (const element of elements) out.push(element);
          continue;
        }
        if (method === "apply") return undefined;
        const at = method === "call" ? index + 1 : index;
        const args = call.arguments.slice(0, at + 1);
        if (args.some((a) => a.type === "SpreadElement")) return undefined;
        if (args.length > at) out.push(args[at]!);
        else if (!defaultFor(d)) leftOut.add(d);
      }
      const otherwise = defaultFor(d);
      if (otherwise) out.push(otherwise);
      return out.length > MAX_GIVEN ? undefined : out;
    })();
    givenTo.set(d, answer);
    return answer;
  };
  /** `'number'` of a parameter `f = 'number'`. */
  const defaultFor = (d: Definition): AnyNode | undefined => {
    const param = isFunction(d.node) ? d.node.params.find((p) => p.type === "AssignmentPattern" && p.left === d.target) : undefined;
    return param?.type === "AssignmentPattern" ? param.right : undefined;
  };
  const elementMemo = new Map<AnyNode, Given>();
  /** The elements of a list written in place, or held in a variable that nothing changes; of one only filled and walked, what it is filled with too. */
  const elementsOf = (expr: AnyNode): Given => {
    // Its methods may be the script's own.
    if (writes.builtins()) return undefined;
    const list = literalOf(expr);
    if (!list) return listed(expr);
    if (list.type !== "ArrayExpression") return undefined;
    if (!elementMemo.has(list)) {
      const read = list.elements.every((e) => e !== null && e.type !== "SpreadElement");
      elementMemo.set(list, read ? (list.elements as readonly AnyNode[]) : undefined);
    }
    return elementMemo.get(list);
  };
  const listed = (expr: AnyNode): Given => {
    const n = unwrap(expr);
    const binding = n.type === "Identifier" ? bindingOf(n) : undefined;
    return binding && filled(binding);
  };
  const literalOf = (expr: AnyNode): AnyNode | undefined => {
    const n = unwrap(expr);
    if (n.type === "ArrayExpression" || n.type === "ObjectExpression") return n;
    const binding = n.type === "Identifier" ? bindingOf(n) : undefined;
    return binding && held(binding);
  };
  type Literal = Extract<AnyNode, { type: "ObjectExpression" | "ArrayExpression" }>;
  /** `Object.freeze({ … })` is what it is given. */
  const thawed = (expr: AnyNode): AnyNode => {
    const n = unwrap(expr);
    const name = n.type === "CallExpression" && n.arguments.length === 1 ? globalName(unwrap(n.callee), ctx.scopes) : undefined;
    return (name === "Object.freeze" || name === "Object.seal") && !writes.has(name)
      ? unwrap((n as Extract<AnyNode, { type: "CallExpression" }>).arguments[0]!)
      : n;
  };
  const literalMemo = new Map<AnyNode | Definition, readonly Literal[] | undefined>();
  /**
   * The list and object literals an expression may hold, none of which anything changes: in place,
   * in a variable, an element of a list, a member of an object, what a parameter is called with
   * (`conditions.forEach(function (c) { gr.addQuery(c.field, c.value); })`). Undefined when it may hold another value.
   */
  const literalsOf = (expr: AnyNode, depth = 0): readonly Literal[] | undefined => {
    const n = thawed(expr);
    if (n.type === "ObjectExpression" || n.type === "ArrayExpression") return [n];
    if (depth > MAX_DEPTH) return undefined;
    if (literalMemo.has(n)) return literalMemo.get(n);
    literalMemo.set(n, undefined);
    const answer = ((): readonly Literal[] | undefined => {
      if (n.type === "ConditionalExpression") return literalsIn([n.consequent, n.alternate], depth);
      if (n.type === "MemberExpression") return literalsIn(partsOf(n, depth), depth);
      const binding = n.type === "Identifier" ? bindingOf(n) : undefined;
      const only = binding?.definitions.length === 1 && binding.reshapes.length === 0 && still(binding) ? binding.definitions[0]! : undefined;
      if (!only) return undefined;
      if (!literalMemo.has(only)) {
        literalMemo.set(only, undefined);
        const values =
          (only.kind === "init" || only.kind === "assign") && only.value
            ? [only.value]
            : only.kind === "param"
              ? givenStill(only, depth)
              : only.kind === "iterate" && only.node.type === "ForOfStatement"
                ? itemsOf(only.node.right, depth)
                : undefined;
        literalMemo.set(only, leftOut.has(only) ? undefined : literalsIn(values, depth));
      }
      return literalMemo.get(only);
    })();
    literalMemo.set(n, answer);
    return answer;
  };
  const literalsIn = (parts: Given, depth: number): readonly Literal[] | undefined => {
    if (!parts || parts.length === 0 || parts.length > MAX_GIVEN) return undefined;
    const out = new Set<Literal>();
    for (const part of parts) {
      const found = literalsOf(part, depth + 1);
      if (!found || out.size + found.length > MAX_GIVEN) return undefined;
      for (const literal of found) out.add(literal);
    }
    return [...out];
  };
  /** As `given`, for a callback only where nothing changes an element of the list it walks. */
  const givenStill = (d: Definition, depth: number): Given => {
    const values = given(d);
    const lists = (values && isFunction(d.node) ? (calls.entries(d.node, ctx) ?? []) : []).flatMap(({ call }) => {
      const callee = unwrap(call.callee);
      return callee.type === "MemberExpression" && !isFunction(unwrap(callee.object)) ? [callee.object] : [];
    });
    return lists.every((list) => literalsOf(list, depth + 1) !== undefined) ? values : undefined;
  };
  /** The elements of every list an expression may hold. */
  const itemsOf = (expr: AnyNode, depth: number): Given => {
    const lists = literalsOf(expr, depth + 1);
    const out: AnyNode[] = [];
    for (const list of lists ?? []) {
      if (list.type !== "ArrayExpression" || out.length + list.elements.length > MAX_GIVEN) return undefined;
      for (const e of list.elements) {
        if (e === null || e.type === "SpreadElement") return undefined;
        out.push(e);
      }
    }
    return lists && out;
  };
  /** What a member of the literals an expression may hold gives; undefined when one of them has none of that name. */
  const partsOf = (n: Extract<AnyNode, { type: "MemberExpression" }>, depth: number): Given => {
    const at = n.computed && n.property.type === "Literal" && typeof n.property.value === "number" ? n.property.value : undefined;
    const name = staticPropertyName(n) ?? (n.computed ? ctx.values.stringOf(n.property) : undefined);
    if (name === undefined) return itemsOf(n.object, depth);
    const out: AnyNode[] = [];
    for (const holder of literalsOf(n.object, depth + 1) ?? [undefined]) {
      const element = holder?.type === "ArrayExpression" && at !== undefined ? holder.elements[at] : undefined;
      const spread = holder?.type === "ArrayExpression" && holder.elements.some((e) => e?.type === "SpreadElement");
      const value = holder?.type === "ObjectExpression" ? fieldsOf(holder)?.get(name) : spread ? undefined : element;
      if (!value) return undefined;
      out.push(value);
    }
    return out;
  };

  // -------------------------------------------------------------------------------------
  // The tests a use of a variable comes after

  type Region = Map<AnyNode, { readonly from: number; readonly names: Given }>;
  interface Tested {
    /** Where the variable holds text that is not empty. */
    readonly some: Region;
    /** Where it holds an element of a list. */
    readonly among: Region;
  }
  const leaves = (node: AnyNode | null | undefined): boolean => {
    let last = node;
    while (last?.type === "BlockStatement") last = last.body[last.body.length - 1];
    return last?.type === "ReturnStatement" || last?.type === "ThrowStatement" || last?.type === "BreakStatement" || last?.type === "ContinueStatement";
  };
  /** Notes where `test` is known to be `truth`: what runs only then, and what follows an `if` that leaves otherwise. */
  const cover = (region: Region, test: AnyNode, wanted: boolean, names: Given): void => {
    const put = (part: AnyNode, from = part.start): void => {
      const known = region.get(part);
      if (!known || from < known.from) region.set(part, { from, names });
    };
    let truth = wanted;
    for (let child = test, at = parents.get(test); at; child = at, at = parents.get(at)) {
      if (at.type === "ParenthesizedExpression") continue;
      if (at.type === "UnaryExpression" && at.operator === "!") truth = !truth;
      else if (at.type === "LogicalExpression" && at.operator === (truth ? "&&" : "||")) {
        if (at.left === child) put(at.right);
      } else {
        if ((at.type === "IfStatement" || at.type === "ConditionalExpression") && at.test === child) {
          const then = truth ? at.consequent : at.alternate;
          if (then) put(then);
          const block = parents.get(at);
          if (at.type === "IfStatement" && (block?.type === "BlockStatement" || block?.type === "Program") && leaves(truth ? at.alternate : at.consequent))
            put(block, at.end);
        }
        return;
      }
    }
  };
  const isMinusOne = (n: AnyNode): boolean => n.type === "UnaryExpression" && n.operator === "-" && n.argument.type === "Literal" && n.argument.value === 1;
  const isZero = (n: AnyNode): boolean => n.type === "Literal" && n.value === 0;
  const testedIn = new Map<Binding, Tested | undefined>();
  /** The tests of a variable that nothing writes after them, and that only its own function writes. */
  const testsOf = (binding: Binding): Tested | undefined => {
    if (testedIn.has(binding)) return testedIn.get(binding);
    const last = binding.definitions[binding.definitions.length - 1];
    const fn = writerOf(binding);
    const found: Tested | undefined = last && fn ? { some: new Map(), among: new Map() } : undefined;
    testedIn.set(binding, found);
    for (const id of found ? binding.references : []) {
      if (id.start <= last!.target.start || inside(id) !== fn) continue;
      const parent = parents.get(id);
      if (parent?.type === "MemberExpression" && parent.object === id) continue;
      if (parent?.type === "BinaryExpression" && parent.left === id && isNothing(unwrap(parent.right)) && /^[!=]=$/.test(parent.operator))
        cover(found!.some, parent, parent.operator === "!=", undefined);
      else if (parent?.type === "CallExpression" && parent.arguments.length === 1 && parent.arguments[0] === id) {
        const callee = unwrap(parent.callee);
        const method = callee.type === "MemberExpression" ? staticPropertyName(callee) : undefined;
        const names = callee.type === "MemberExpression" && (method === "indexOf" || method === "includes") ? elementsOf(callee.object) : undefined;
        if (!names) continue;
        if (method === "includes") {
          cover(found!.among, parent, true, names);
          continue;
        }
        const test = parents.get(parent);
        if (test?.type !== "BinaryExpression" || test.left !== parent) continue;
        const { operator: op } = test;
        const right = unwrap(test.right);
        if (isMinusOne(right) ? ["==", "===", "<="].includes(op) : isZero(right) && op === "<") cover(found!.among, test, false, names);
        else if (isMinusOne(right) ? ["!=", "!==", ">"].includes(op) : isZero(right) && op === ">=") cover(found!.among, test, true, names);
      } else cover(found!.some, id, true, undefined);
    }
    return found;
  };
  const inRegion = (region: Region | undefined, use: AnyNode): { readonly names: Given } | undefined => {
    if (!region || region.size === 0) return undefined;
    for (let at: AnyNode | undefined = use; at && !isFunction(at); at = parents.get(at)) {
      const known = region.get(at);
      if (known && use.start >= known.from) return known;
    }
    return undefined;
  };
  /** The `if (!f) f = 'number';` before a use that gives the variable a value where it has none; `nil`: also in place of `null`. */
  const defaultOf = (binding: Binding, use: AnyNode): { readonly at: AnyNode; readonly nil: boolean } | undefined => {
    if (writerOf(binding) !== inside(use)) return undefined;
    const before = firstFrom(binding.definitions, use.start);
    for (const d of binding.definitions.slice(Math.max(0, before - MAX_LOOK), before)) {
      if (d.kind !== "assign" || d.node.end > use.start) continue;
      let at = parents.get(d.node);
      while (at && (at.type === "ExpressionStatement" || at.type === "BlockStatement" || at.type === "SequenceExpression")) at = parents.get(at);
      if (at?.type !== "IfStatement" || !written.writes(binding, at.consequent)) continue;
      const block = parents.get(at);
      if (!block || (block.type !== "BlockStatement" && block.type !== "Program") || block.start > use.start || use.end > block.end) continue;
      const nil = isAbsent(unwrap(at.test), binding);
      if (nil !== undefined) return { at, nil };
    }
    return undefined;
  };
  /** The test holds wherever the variable is undefined, and for `true` also where it is null. */
  const isAbsent = (test: AnyNode, binding: Binding): boolean | undefined => {
    const isIt = (n: AnyNode): boolean => n.type === "Identifier" && bindingOf(n) === binding;
    if (test.type === "UnaryExpression" && test.operator === "!") return isIt(unwrap(test.argument)) ? true : undefined;
    if (test.type === "LogicalExpression" && test.operator === "||") return isAbsent(unwrap(test.left), binding) ?? isAbsent(unwrap(test.right), binding);
    if (test.type !== "BinaryExpression" || (test.operator !== "==" && test.operator !== "===")) return undefined;
    const left = unwrap(test.left);
    const right = unwrap(test.right);
    if (left.type === "UnaryExpression" && left.operator === "typeof")
      return isIt(unwrap(left.argument)) && right.type === "Literal" && right.value === "undefined" ? false : undefined;
    if (!isIt(left) || !isNothing(right)) return undefined;
    return test.operator === "==" ? true : right.type === "Identifier" ? false : undefined;
  };

  /** Whether two expressions name the same variable, or the same member of one. */
  const isSame = (a: AnyNode, b: AnyNode): boolean => {
    let [x, y] = [unwrap(a), unwrap(b)];
    for (; x.type === "MemberExpression" && y.type === "MemberExpression"; [x, y] = [unwrap(x.object), unwrap(y.object)]) {
      const name = staticPropertyName(x);
      if (name === undefined || name !== staticPropertyName(y)) return false;
    }
    return x.type === "Identifier" && y.type === "Identifier" && bindingOf(x) !== undefined && bindingOf(x) === bindingOf(y);
  };
  /** The writes of a variable at a place in the source, by their order there. */
  const writtenFrom = (binding: Binding, start: number, end: number): readonly Definition[] =>
    binding.definitions.slice(firstFrom(binding.definitions, start), firstFrom(binding.definitions, end));
  /** How many elements the literal lists an expression may hold have, the fewest and the most: nothing changes them. */
  const sizeOf = (expr: AnyNode): readonly [number, number] | undefined => {
    const only = literalOf(expr);
    let [least, most] = [Infinity, 0];
    for (const list of only ? [only] : (literalsOf(expr) ?? [])) {
      const size = list.type === "ArrayExpression" ? elementsOf(list)?.length : undefined;
      if (size === undefined) return undefined;
      [least, most] = [Math.min(least, size), Math.max(most, size)];
    }
    return least === Infinity ? undefined : [least, most];
  };
  const numberOf = (n: AnyNode): number | undefined =>
    n.type === "Literal" && typeof n.value === "number" && Number.isInteger(n.value) ? n.value : isMinusOne(n) ? -1 : undefined;
  const wroteIn = (binding: Binding, start: number, end: number): boolean => firstFrom(binding.definitions, start) < firstFrom(binding.definitions, end);
  /**
   * The variable of `list` holds the same one all through `span` in one run of the function the list
   * is read in. Only the function that declares it writes it: a call of any function then gives a
   * variable of its own a value, and one around this function waits for it. In this function it is
   * not written in `span`, or, where `span` is the whole of it, not in a loop.
   */
  const isFixed = (list: AnyNode, span: Span): boolean => {
    let root = unwrap(list);
    while (root.type === "MemberExpression") root = unwrap(root.object);
    const binding = root.type === "Identifier" ? bindingOf(root) : undefined;
    const own = inside(list);
    if (!binding || (isFunction(own) && (own.generator || own.async))) return false;
    const home = homeOf(binding);
    return binding.definitions.every((d) => {
      if (d.kind === "param") return true;
      if (inside(d.node) !== home) return false;
      if (home !== own) return true;
      return span === own ? loopOf(d.target) === undefined : d.target.start < span.start || d.target.start >= span.end;
    });
  };
  /**
   * Where what a plain write gives is what `use` finds, from the write to the end of the statement
   * `use` is in: that statement stands in the block of the write, after it, or in the `for` the
   * write is the start of. So whenever `use` runs, the write ran before it in the same turn.
   */
  const reachOf = (d: Definition, use: AnyNode): Span | undefined => {
    if (d.kind === "assign" && d.operator !== "=") return undefined;
    let child: AnyNode = d.node;
    let at = parents.get(child);
    for (; at?.type === "SequenceExpression" || at?.type === "VariableDeclaration" || at?.type === "ExpressionStatement"; at = parents.get(at)) child = at;
    if (!at || use.start < d.node.end || use.end > at.end) return undefined;
    if (at.type === "ForStatement") return at.init === child ? { start: d.node.start, end: at.end } : undefined;
    if (at.type !== "BlockStatement" && at.type !== "Program") return undefined;
    const body: readonly AnyNode[] = at.body;
    let [low, high] = [0, body.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if (body[mid]!.end < use.end) low = mid + 1;
      else high = mid;
    }
    const holder = body[low];
    return holder && { start: d.node.start, end: holder.end };
  };
  /**
   * The most a whole number may be above the length of the list: 0 for its `length`, -1 for the last
   * index. Undefined when it is not known. A `length` is this list's only where the list's variable
   * keeps it through `span`, from where the number is read to where it is used; any other list's, or
   * one read in another turn or call, counts by the sizes both may have.
   */
  const aboveLength = (expr: AnyNode, list: AnyNode, span: Span | undefined, depth = 0): number | undefined => {
    const n = unwrap(expr);
    const number = numberOf(n);
    if (number !== undefined) return number <= 0 ? number : number - (sizeOf(list)?.[0] ?? -Infinity);
    if (n.type === "MemberExpression" && staticPropertyName(n) === "length") {
      if (span && isSame(n.object, list) && isFixed(list, span)) return 0;
      const [size, other] = [sizeOf(list), sizeOf(n.object)];
      return size && other && other[1] - size[0];
    }
    if (n.type === "BinaryExpression" && n.operator === "-") {
      const less = numberOf(unwrap(n.right));
      const from = aboveLength(n.left, list, span, depth);
      return less === undefined || from === undefined ? undefined : from - less;
    }
    const binding = n.type === "Identifier" && depth === 0 ? bindingOf(n) : undefined;
    const only = binding?.definitions.length === 1 ? binding.definitions[0]! : undefined;
    if (!binding || !only?.value || (only.kind !== "init" && only.kind !== "assign")) return undefined;
    // `n = l.length`, a variable of this function's own, set before the use in the same turn and before it is read for it (in `span`).
    const reach = span && homeOf(binding) === inside(n) ? reachOf(only, list) : undefined;
    const near = reach && reach.start <= span!.start ? reach : undefined;
    return near || written.before(binding, n) ? aboveLength(only.value, list, near, 1) : undefined;
  };
  /** The expression is no less than 0: a number, a `length`, or a variable set to one. */
  const isCount = (expr: AnyNode): boolean => {
    let n = unwrap(expr);
    if (n.type === "Identifier") n = unwrap(bindingOf(n)?.definitions[0]?.value ?? n);
    return n.type === "MemberExpression" || (numberOf(n) ?? -1) >= 0;
  };
  /** What a write does to a whole number: sets it, or adds to it; undefined for any other. */
  const stepBy = (d: Definition): { readonly set: AnyNode } | { readonly add: number } | undefined => {
    if (d.kind === "update") return { add: d.operator === "++" ? 1 : -1 };
    if ((d.kind === "init" || (d.kind === "assign" && d.operator === "=")) && d.value) return { set: unwrap(d.value) };
    const by = d.kind === "compound" && d.node.type === "AssignmentExpression" ? numberOf(unwrap(d.node.right)) : undefined;
    return by !== undefined && (d.operator === "+=" || d.operator === "-=") ? { add: d.operator === "+=" ? by : -by } : undefined;
  };
  /** The comparisons that all hold where `test` does, the variable on their left. */
  const comparisons = (test: AnyNode, binding: Binding): ReadonlyArray<{ readonly op: string; readonly to: AnyNode }> => {
    const isIt = (n: AnyNode): boolean => n.type === "Identifier" && bindingOf(n) === binding;
    const out: Array<{ op: string; to: AnyNode }> = [];
    let n = unwrap(test);
    for (let last: AnyNode | undefined, seen = 0; n !== last && seen < MAX_COMPARED; seen++) {
      last = n;
      const part = n.type === "LogicalExpression" && n.operator === "&&" ? unwrap(n.right) : n;
      if (part.type === "BinaryExpression") {
        const [left, right] = [unwrap(part.left), unwrap(part.right)];
        if (isIt(left)) out.push({ op: part.operator, to: right });
        else if (isIt(right))
          out.push({ op: ({ "<": ">", "<=": ">=", ">": "<", ">=": "<=" } as Record<string, string>)[part.operator] ?? part.operator, to: left });
      }
      if (n.type === "LogicalExpression" && n.operator === "&&") n = unwrap(n.left);
    }
    return out;
  };
  /** The parameter is the index of an array's element callback, over a list with no more elements than this one. */
  const isCallbackIndex = (d: Definition, list: AnyNode): boolean => {
    const fn = d.node;
    const entries = isFunction(fn) ? calls.entries(fn, ctx) : undefined;
    return (
      entries !== undefined &&
      entries.length > 0 &&
      entries.every(({ call }) => {
        const callee = unwrap(call.callee);
        const element = callee.type === "MemberExpression" ? ELEMENT_CALLBACKS.get(staticPropertyName(callee) ?? "") : undefined;
        if (callee.type !== "MemberExpression" || element === undefined || !isFunction(fn) || fn.params[element + 1] !== d.target) return false;
        if (isSame(callee.object, list) && isFixed(list, fn)) return true;
        const [size, other] = [sizeOf(list), sizeOf(callee.object)];
        return size !== undefined && other !== undefined && other[1] <= size[0];
      })
    );
  };
  /**
   * The index is surely one of an element the list has, which nothing makes shorter: a whole number
   * that every write keeps from going below 0 or that a test around the use does, and in the same
   * two ways one that stays below the list's length; or a key of `for (var i in list)`.
   */
  const isIndex = (index: AnyNode, list: AnyNode): boolean => {
    const n = unwrap(index);
    const id = n.type === "UpdateExpression" && !n.prefix ? unwrap(n.argument) : n;
    const binding = id.type === "Identifier" ? bindingOf(id) : undefined;
    if (!binding || writerOf(binding) !== inside(id)) return false;
    const [only] = binding.definitions;
    if (only?.kind === "param") return binding.definitions.length === 1 && isCallbackIndex(only, list);
    // Those of the `for` around it that sets the variable at its start, or all of them.
    let held: readonly Definition[] = binding.definitions;
    let span: AnyNode = inside(id);
    for (let child: AnyNode = id, at = parents.get(id); at && !isFunction(at); child = at, at = parents.get(at)) {
      if (at.type === "ForInStatement" && at.body === child && wroteIn(binding, at.start, at.body.start)) {
        if (wroteIn(binding, at.body.start, at.end)) return false;
        const [size, other] = [sizeOf(list), sizeOf(at.right)];
        return (isSame(at.right, list) && isFixed(list, at)) || (size !== undefined && other !== undefined && other[1] <= size[0]);
      }
      if (at.type === "ForStatement" && at.init && at.init !== child && wroteIn(binding, at.init.start, at.init.end)) {
        held = writtenFrom(binding, at.start, at.end);
        span = at;
        break;
      }
    }
    if (held.length > MAX_LOOK || !written.before(binding, id)) return false;
    let [low, high] = [true, true];
    /** It starts at 0 and one write alone adds 1 to it: it passes no number on its way. */
    let single: Definition | undefined;
    let steps = 0;
    for (const d of held) {
      // `var i;` leaves it as it is.
      if (d.kind === "init" && !d.value) continue;
      const step = stepBy(d);
      if (!step) return false;
      if ("add" in step) {
        steps++;
        single = step.add === 1 ? d : undefined;
        if (step.add < 0) low = false;
        if (step.add > 0) high = false;
        continue;
      }
      const above = aboveLength(step.set, list, reachOf(d, id) ?? span);
      const number = numberOf(step.set);
      if (above === undefined && number === undefined) return false;
      if (number !== 0) steps++;
      if (number === undefined || number < 0) low = false;
      if (above === undefined || above > -1) high = false;
    }
    for (let child: AnyNode = n, at = parents.get(n); at && !isFunction(at) && !(low && high); child = at, at = parents.get(at)) {
      const test =
        ((at.type === "LogicalExpression" && at.operator === "&&" && at.right === child && at.left) ||
          ((at.type === "IfStatement" || at.type === "ConditionalExpression") && at.consequent === child && at.test) ||
          ((at.type === "WhileStatement" || at.type === "ForStatement") && at.body === child && at.test)) ??
        undefined;
      if (test) {
        // A write between the test and the use, or in the test itself (`i < fs.length && i++ < 5`).
        if (wroteIn(binding, child.start, id.start) || wroteIn(binding, test.start, test.end)) break;
        for (const { op, to } of comparisons(test, binding)) {
          const above = aboveLength(to, list, { start: test.start, end: at.end });
          const number = numberOf(to);
          if (above !== undefined && ((op === "<" && above <= 0) || (op === "<=" && above <= -1))) high = true;
          if (number !== undefined && ((op === ">=" && number >= 0) || (op === ">" && number >= -1))) low = true;
          if ((op === "!=" || op === "!==") && above !== undefined && above <= 0 && isCount(to) && steps === 1 && single && loopOf(single.node) === at)
            high = true;
        }
      }
      // Another turn of an inner loop runs its writes after the test.
      if (isLoop(at) && wroteIn(binding, at.start, at.end)) break;
    }
    return low && high;
  };
  const loopOf = (node: AnyNode): AnyNode | undefined => {
    let at = parents.get(node);
    while (at && !isLoop(at)) at = parents.get(at);
    return at;
  };

  const returned = new Map<AnyNode, readonly AnyNode[]>();
  /** The functions with a `return;`, once `returnsOf` read them. */
  const bareReturn = new Set<AnyNode>();
  /** The values a function returns, but for no value. */
  const returnsOf = (fn: AnyNode): readonly AnyNode[] => {
    const known = returned.get(fn);
    if (known) return known;
    const out: AnyNode[] = [];
    if (fn.type === "ArrowFunctionExpression" && fn.body.type !== "BlockStatement") out.push(fn.body);
    else {
      const stack = childrenOf(fn).map((c) => c.node);
      for (let next = stack.pop(); next; next = stack.pop()) {
        if (next.type === "ReturnStatement") {
          if (next.argument) out.push(next.argument);
          else bareReturn.add(fn);
        } else if (!isFunction(next) && next.type !== "ClassBody") for (const c of childrenOf(next)) stack.push(c.node);
      }
    }
    returned.set(fn, out);
    return out;
  };
  /** A call of the function may give no value: it ends without a `return`, or at a `return;`. */
  const givesNone = (fn: AnyNode): boolean => {
    returnsOf(fn);
    return bareReturn.has(fn) || written.runsOut(fn);
  };
  /** The one function of the script a callee is; undefined when it may be another. */
  const localFunction = (callee: AnyNode): AnyNode | undefined => {
    const n = unwrap(callee);
    if (isFunction(n)) return n.generator || n.async ? undefined : n;
    const binding = n.type === "Identifier" ? bindingOf(n) : undefined;
    const only = binding?.definitions.length === 1 ? binding.definitions[0]! : undefined;
    const fn = only?.kind === "function" ? only.node : only?.value && unwrap(only.value);
    return fn && isFunction(fn) && !fn.generator && !fn.async ? fn : undefined;
  };

  // -------------------------------------------------------------------------------------
  // The names

  const join = (parts: Iterable<Names>): Names => {
    const names = new Set<string>();
    let open = false;
    let unset = false;
    let nil = false;
    for (const part of parts) {
      open ||= part.open;
      unset ||= part.unset === true;
      nil ||= part.nil === true;
      for (const name of part.names) {
        if (names.size >= MAX_NAMES && !names.has(name)) return { names, open: true };
        names.add(name);
      }
    }
    return { names, open, unset, nil };
  };
  /** As `part`, where it holds a value: what `f || 'number'` keeps of `f`, and what a test of it leaves. */
  const some = ({ names, open }: Names): Names => ({ names: new Set([...names].filter((name) => name !== "")), open });
  const nameMemo = new Map<AnyNode | Definition | Binding, Names>();
  const kept = (key: AnyNode | Definition | Binding, read: () => Names): Names => {
    const known = nameMemo.get(key);
    if (known) return known;
    // A value read while it is being read (a variable written from itself) is not known.
    nameMemo.set(key, OPEN);
    const answer = read();
    nameMemo.set(key, answer);
    return answer;
  };
  const namesIn = (parts: Given, depth: number): Names => (parts && parts.length > 0 ? join(parts.map((p) => namesAt(p, depth + 1))) : OPEN);
  const namesOf = (d: Definition, depth: number): Names => {
    if ((d.kind === "init" || d.kind === "assign") && d.value) return namesAt(d.value, depth + 1);
    if (d.kind === "param")
      return kept(d, () => {
        const keys = keysGiven(d);
        if (keys) return keys;
        const values = given(d);
        const otherwise = defaultFor(d);
        if (otherwise && values) return join([{ ...namesIn(values, depth), unset: false }, namesAt(otherwise, depth + 1)]);
        return leftOut.has(d) ? join([UNSET, ...(values?.length === 0 ? [] : [namesIn(values, depth)])]) : namesIn(values, depth);
      });
    if (d.kind !== "iterate") return OPEN;
    return kept(d, () => {
      if (d.node.type === "ForOfStatement") {
        const elements = elementsOf(d.node.right);
        return elements && elements.length <= MAX_GIVEN ? namesIn(elements, depth) : OPEN;
      }
      return d.node.type === "ForInStatement" ? keysIn(d.node.right) : OPEN;
    });
  };
  const lackMemo = new Map<Binding, ReadonlyArray<{ readonly unset: boolean; readonly nil: boolean }>>();
  /** Whether one of the writes `from`, at `start` or later, may leave the variable without a value; where they are all its writes, read once for them. */
  const lackingFrom = (binding: Binding, from: readonly Definition[], start: number, depth: number): { readonly unset: boolean; readonly nil: boolean } => {
    if (from !== binding.definitions) {
      const { unset, nil } = join(from.filter((d) => d.target.start >= start).map((d) => namesOf(d, depth)));
      return { unset: unset === true, nil: nil === true };
    }
    let lacks = lackMemo.get(binding);
    if (!lacks) {
      const out: Array<{ unset: boolean; nil: boolean }> = [];
      let last = { unset: false, nil: false };
      for (let i = from.length - 1; i >= 0; i--) {
        const { unset, nil } = namesOf(from[i]!, depth);
        out.push((last = { unset: last.unset || unset === true, nil: last.nil || nil === true }));
      }
      lackMemo.set(binding, (lacks = out.reverse()));
    }
    return lacks[firstFrom(from, start)] ?? { unset: false, nil: false };
  };
  /** The keys of an object literal, in place or in a variable nothing changes. */
  const keysIn = (expr: AnyNode): Names => {
    const only = literalOf(expr);
    const objects = only ? [only] : (literalsOf(expr) ?? []);
    if (objects.length === 0) return OPEN;
    return join(
      objects.map((object) => {
        if (object.type !== "ObjectExpression" || object.properties.length > MAX_NAMES || !fieldsOf(object)) return OPEN;
        return join(object.properties.map((p) => (p.type !== "Property" || p.computed ? OPEN : { names: new Set([keyOf(p) ?? ""]), open: false })));
      }),
    );
  };
  /** `Object.keys(values).forEach(function (f) { … })`: the callback's names are the object's keys. */
  const keysGiven = (d: Definition): Names | undefined => {
    const entries = isFunction(d.node) && d.node.params[0] === d.target ? calls.entries(d.node, ctx) : undefined;
    if (entries?.length !== 1) return undefined;
    const callee = unwrap(entries[0]!.call.callee);
    const list = callee.type === "MemberExpression" && ELEMENT_CALLBACKS.get(staticPropertyName(callee) ?? "") === 0 ? unwrap(callee.object) : undefined;
    const object =
      list?.type === "CallExpression" && globalName(unwrap(list.callee), ctx.scopes) === "Object.keys" && !writes.builtins() ? list.arguments[0] : undefined;
    return object && object.type !== "SpreadElement" ? keysIn(object) : undefined;
  };
  const keyOf = (m: { readonly computed: boolean; readonly key: AnyNode }): string | undefined =>
    m.computed ? undefined : m.key.type === "Identifier" ? m.key.name : m.key.type === "Literal" ? String(m.key.value) : undefined;
  /** The names of all of a list's elements, read once for the list. */
  const anyOf = new Map<readonly AnyNode[], Names>();
  /** One of a list's elements, or none where the index may be another's. */
  const elementAt = (n: Extract<AnyNode, { type: "MemberExpression" }>, elements: readonly AnyNode[], depth: number): Names => {
    let all = anyOf.get(elements);
    if (!all) anyOf.set(elements, (all = namesIn(elements, depth)));
    return isIndex(n.property, n.object) ? all : join([all, UNSET]);
  };
  const namesAt = (expr: AnyNode, depth = 0): Names => {
    const n = unwrap(expr);
    if (depth > MAX_DEPTH) return OPEN;
    return kept(n, () => {
      if (n.type === "Identifier") {
        const binding = bindingOf(n);
        if (!binding) return n.name === "undefined" ? UNSET : OPEN;
        if (binding.definitions.length === 0 || binding.reshapes.length > 0) return OPEN;
        const listed = inRegion(testsOf(binding)?.among, n);
        if (listed) return namesIn(listed.names, depth);
        const from = reaching(binding, n);
        const read = (): Names => join(from.map((d) => namesOf(d, depth)));
        // Where every write reaches the read, the answer is the variable's.
        const all = from === binding.definitions ? kept(binding, read) : read();
        const unset = all.unset === true || !written.before(binding, n);
        if (!unset && !all.nil) return all;
        if (inRegion(testsOf(binding)?.some, n)) return some(all);
        const given = defaultOf(binding, n);
        if (!given) return { ...all, unset };
        // Only the default itself, or a write after it, may leave the variable without one.
        const later = lackingFrom(binding, from, given.at.start, depth);
        return { names: all.names, open: all.open, unset: later.unset, nil: later.nil || (all.nil === true && !given.nil) };
      }
      if (isNothing(n)) return NIL;
      if (n.type === "ConditionalExpression") return join([namesAt(n.consequent, depth + 1), namesAt(n.alternate, depth + 1)]);
      if (n.type === "LogicalExpression") {
        const left = namesAt(n.left, depth + 1);
        const right = namesAt(n.right, depth + 1);
        if (n.operator === "&&") return join([left, right]);
        return join([n.operator === "||" ? some(left) : { names: left.names, open: left.open }, right]);
      }
      if (n.type === "AssignmentExpression" && n.operator === "=") return namesAt(n.right, depth + 1);
      const values = ctx.valueOf(n);
      if (values.every((v) => v.kind === "Str") && whole(n)) return { names: new Set(values.map((v) => (v as { value: string }).value)), open: false };
      if (n.type === "MemberExpression") {
        const holder = literalOf(n.object);
        if (holder?.type === "ArrayExpression") {
          const elements = elementsOf(holder);
          const at = n.computed && n.property.type === "Literal" && typeof n.property.value === "number" ? n.property.value : undefined;
          if (!elements || !n.computed) return OPEN;
          if (at !== undefined) return elements[at] ? namesAt(elements[at], depth + 1) : OPEN;
          return elementAt(n, elements, depth);
        }
        // A list that is filled as well holds one of what is put in it.
        const filledWith = n.computed && !holder ? listed(n.object) : undefined;
        if (filledWith) return elementAt(n, filledWith, depth);
        const name = staticPropertyName(n) ?? (n.computed ? ctx.values.stringOf(n.property) : undefined);
        if (holder?.type === "ObjectExpression" && name !== undefined) {
          const value = fieldsOf(holder)?.get(name);
          return value ? namesAt(value, depth + 1) : OPEN;
        }
        const parts = partsOf(n, depth) ?? (name === undefined ? undefined : setOn(n, name));
        if (!parts) return OPEN;
        const read = parts.length <= MAX_NAMES ? namesIn(parts, depth) : OPEN;
        return name !== undefined || isIndex(n.property, n.object) ? read : join([read, UNSET]);
      }
      if (n.type === "CallExpression") {
        const callee = unwrap(n.callee);
        if (globalName(callee, ctx.scopes) === "String" && !writes.has("String") && n.arguments.length === 1 && n.arguments[0]!.type !== "SpreadElement") {
          const read = namesAt(n.arguments[0]!, depth + 1);
          return read.unset || read.nil ? OPEN : read;
        }
        if (callee.type === "MemberExpression" && staticPropertyName(callee) === "trim") {
          // Of no value it throws.
          const { names, open } = namesAt(callee.object, depth + 1);
          return { names: new Set([...names].map((name) => name.trim())), open };
        }
        const fn = localFunction(callee);
        if (fn) return kept(fn, () => (givesNone(fn) ? join([namesIn(returnsOf(fn), depth), UNSET]) : namesIn(returnsOf(fn), depth)));
      }
      return OPEN;
    });
  };
  const fieldMemo = new Map<AnyNode, ReadonlyMap<string, AnyNode> | undefined>();
  /** What an object literal holds by name; undefined when a member of it cannot be read, or is one that a read of the object runs and that may change it. */
  const fieldsOf = (object: Extract<AnyNode, { type: "ObjectExpression" }>): ReadonlyMap<string, AnyNode> | undefined => {
    if (!fieldMemo.has(object)) {
      const fields = new Map<string, AnyNode>();
      let read = true;
      for (const p of object.properties) {
        if (p.type !== "Property" || p.computed || p.kind !== "init" || RUN_BY_READS.has(keyOf(p) ?? "")) read = false;
        else fields.set(keyOf(p) ?? "", p.value);
      }
      fieldMemo.set(object, read ? fields : undefined);
    }
    return fieldMemo.get(object);
  };

  /**
   * What `U.F = 'number';` gives a function, a class or an empty object of the script, where that is the one write
   * of the name in the script, in the function that reads it, and nothing hands the variable on.
   */
  const setOn = (n: Extract<AnyNode, { type: "MemberExpression" }>, name: string): Given => {
    const id = unwrap(n.object);
    const binding = id.type === "Identifier" ? bindingOf(id) : undefined;
    const only = binding?.definitions.length === 1 ? binding.definitions[0]! : undefined;
    const value = only?.value && unwrap(only.value);
    if (!binding || !only || !(only.kind === "function" || only.kind === "class" || (value && (isFunction(value) || value.type === "ObjectExpression"))))
      return undefined;
    if (value?.type === "ObjectExpression" && value.properties.length > 0) return undefined;
    const at = writes.of(name);
    const write = at.length === 1 ? parents.get(at[0]!) : undefined;
    if (write?.type !== "AssignmentExpression" || write.operator !== "=" || inside(write) !== inside(n)) return undefined;
    const target = unwrap((write.left as Extract<AnyNode, { type: "MemberExpression" }>).object);
    const statement = parents.get(write);
    const block = statement && parents.get(statement);
    if (target.type !== "Identifier" || bindingOf(target) !== binding || statement?.type !== "ExpressionStatement" || !block) return undefined;
    if ((block.type !== "Program" && block.type !== "BlockStatement") || write.end > n.start || n.end > block.end) return undefined;
    return onlyNamed(binding) && !writes.unread() ? [write.right] : undefined;
  };
  const namedMemo = new Map<Binding, boolean>();
  /** Each use of the variable is a member under a name the analyzer reads, or a `new` of it. */
  const onlyNamed = (binding: Binding): boolean => {
    let answer = namedMemo.get(binding);
    if (answer === undefined) {
      const own = new Set<Identifier>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
      answer = binding.references.every((id) => {
        const parent = own.has(id) ? undefined : parents.get(id);
        return (
          own.has(id) ||
          (parent?.type === "MemberExpression"
            ? parent.object === id && staticPropertyName(parent) !== undefined
            : parent?.type === "NewExpression" && parent.callee === id)
        );
      });
      namedMemo.set(binding, answer);
    }
    return answer;
  };

  // -------------------------------------------------------------------------------------
  // The fields of an encoded query built from parts

  /**
   * What a text does to the query it is part of, kept no further, so that one built step by step
   * costs what its parts do. `start`: it begins with a part that is not read, a value after an
   * operator and a field's name anywhere else. `end`: the condition it ends in, up to its operator:
   * VALUE from there on, `^` before one that begins in it, UNREAD once one of its conditions is on a
   * field that is not read.
   */
  interface End {
    readonly start: boolean;
    readonly end: string;
  }
  type Ends = readonly End[];
  const VALUE = "\u0000value";
  const UNREAD = "\u0000unread";
  const NOT_READ: Ends = [{ start: true, end: VALUE }];
  const NOTHING: Ends = [{ start: false, end: "" }];
  const isValue = (end: string): boolean => {
    const term = end.replace(/^\^/, "");
    return (
      /[=<>!]/.test(term) ||
      /^(?:OR|NQ)?(?:ORDERBY|GROUPBY)/.test(term) ||
      parseEncodedQuery(`${term}x`).groups.some((g) => g.terms.some((t) => t.field && t.operator))
    );
  };
  const addText = (from: End, text: string): End => {
    const at = text.lastIndexOf("^");
    if (from.end === UNREAD || (at < 0 && from.end === VALUE)) return from;
    const end = at < 0 ? from.end + text : text.slice(at);
    return { start: from.start, end: end.length > MAX_TERM || /[=<>!]/.test(end) ? VALUE : end };
  };
  const addUnread = ({ start, end }: End): End => {
    if (end === UNREAD || end === VALUE) return { start, end };
    if (end !== "" && isValue(end)) return { start, end: VALUE };
    // Before any condition of its own begins, what it is part of says whether it is a value.
    return end.startsWith("^") ? { start, end: UNREAD } : { start: true, end: VALUE };
  };
  const addEnd = (from: End, piece: End): End => {
    const on = piece.start ? addUnread(from) : from;
    if (on.end === UNREAD || piece.end === UNREAD) return { start: on.start, end: UNREAD };
    if (piece.end === VALUE) return { start: on.start, end: VALUE };
    return addText(on, piece.end);
  };
  const oneOf = (parts: Iterable<Ends>): Ends => {
    const ends = new Map<string, End>();
    for (const part of parts) for (const end of part) ends.set(`${end.start} ${end.end}`, end);
    return ends.size > MAX_ENDS ? NOT_READ : [...ends.values()];
  };
  const joined = (pieces: Iterable<Ends>): Ends => {
    let ends = NOTHING;
    for (const piece of pieces) ends = oneOf(ends.map((from) => piece.map((end) => addEnd(from, end))));
    return ends;
  };
  const textEnds = (text: string): Ends => [addText({ start: false, end: "" }, text)];
  const joins = new Map<readonly AnyNode[], Map<string, Ends>>();
  const endMemo = new Map<AnyNode | Binding, Ends>();
  const endsOf = (expr: AnyNode, depth = 0): Ends => {
    const n = unwrap(expr);
    if (depth > MAX_DEPTH) return NOT_READ;
    const known = endMemo.get(n);
    if (known) return known;
    endMemo.set(n, NOT_READ);
    const answer = readEnds(n, depth);
    endMemo.set(n, answer);
    return answer;
  };
  /** The parts of a chain of `+`, in order; any other expression is one. */
  const operands = (node: AnyNode): readonly AnyNode[] => {
    const parts: AnyNode[] = [];
    let left = unwrap(node);
    for (; left.type === "BinaryExpression" && left.operator === "+"; left = unwrap(left.left)) parts.push(unwrap(left.right));
    parts.push(left);
    return parts.reverse();
  };
  /** What a step adds to the query a variable holds (`q += '^…'`, `q = q + '^…'`); undefined for a write of the whole of it. */
  const stepOf = (d: Definition): readonly AnyNode[] | undefined => {
    if (d.kind === "compound" && d.operator === "+=" && d.node.type === "AssignmentExpression") return operands(d.node.right);
    const parts = (d.kind === "init" || d.kind === "assign") && d.value ? operands(d.value) : [];
    const [first] = parts;
    return parts.length > 1 && first?.type === "Identifier" && bindingOf(first) === bindingOf(d.target) ? parts.slice(1) : undefined;
  };
  const readEnds = (n: AnyNode, depth: number): Ends => {
    if (n.type === "Literal") return n.regex ? NOT_READ : textEnds(String(n.value));
    if (n.type === "BinaryExpression" && n.operator === "+") return joined(operands(n).map((part) => endsOf(part, depth + 1)));
    if (n.type === "TemplateLiteral")
      return joined(
        n.quasis.flatMap((q, i): Ends[] => [textEnds(q.value.cooked ?? q.value.raw), ...(n.expressions[i] ? [endsOf(n.expressions[i], depth + 1)] : [])]),
      );
    if (n.type === "ConditionalExpression") return oneOf([endsOf(n.consequent, depth + 1), endsOf(n.alternate, depth + 1)]);
    if (n.type === "LogicalExpression") return oneOf([endsOf(n.left, depth + 1), endsOf(n.right, depth + 1)]);
    const held = namesAt(n, depth);
    if (!held.open && !held.unset && !held.nil) return oneOf([...held.names].map(textEnds));
    if (n.type === "Identifier") {
      const binding = bindingOf(n);
      if (!binding || binding.definitions.length === 0) return NOT_READ;
      const writes = reaching(binding, n);
      const read = (): Ends => {
        const steps: Ends[] = [];
        const whole: Ends[] = [];
        for (const d of writes) {
          const step = stepOf(d);
          const values = d.kind === "param" ? given(d) : (d.kind === "init" || d.kind === "assign") && d.value ? [d.value] : [];
          if (step) steps.push(joined(step.map((part) => endsOf(part, depth + 1))));
          else whole.push(values && values.length > 0 ? oneOf(values.map((v) => endsOf(v, depth + 1))) : NOT_READ);
        }
        // A step that begins with a part that is not read goes on with a value where every text before it may end in one.
        const inValue = steps.length > 0 && [...whole, ...steps].every((ends) => ends.every(({ end }) => end === VALUE || (end !== "" && isValue(end))));
        return oneOf([...whole, ...steps.map((ends) => (inValue ? ends.map(({ end }) => ({ start: false, end })) : ends))]);
      };
      if (writes !== binding.definitions) return read();
      let all = endMemo.get(binding);
      if (!all) endMemo.set(binding, (all = read()));
      return all;
    }
    if (n.type === "CallExpression") {
      const callee = unwrap(n.callee);
      const method = callee.type === "MemberExpression" ? staticPropertyName(callee) : undefined;
      // The conditions of another record, which are read there.
      if (method === "getEncodedQuery") return [{ start: false, end: VALUE }];
      if (callee.type === "MemberExpression" && method === "join") {
        const elements = elementsOf(callee.object) ?? listed(callee.object);
        const between = n.arguments.length === 0 ? "," : n.arguments[0]!.type === "SpreadElement" ? undefined : ctx.values.stringOf(n.arguments[0]!);
        if (elements && between !== undefined) {
          let bySeparator = joins.get(elements);
          if (!bySeparator) joins.set(elements, (bySeparator = new Map()));
          let ends = bySeparator.get(between);
          if (!ends)
            bySeparator.set(between, (ends = joined(elements.flatMap((e, i): Ends[] => [...(i > 0 ? [textEnds(between)] : []), endsOf(e, depth + 1)]))));
          return ends;
        }
      }
      const fn = localFunction(callee);
      const values = fn && returnsOf(fn);
      if (values && values.length > 0) return oneOf(values.map((v) => endsOf(v, depth + 1)));
    }
    return NOT_READ;
  };

  // -------------------------------------------------------------------------------------
  // The records

  const variableKeys = new Map<Binding, string>(ctx.scopes.bindings.map((binding, i) => [binding, `var@${i}`]));
  const recordMemo = new Map<AnyNode, HeldRecords>();
  const records = (expr: AnyNode): HeldRecords => {
    const start = unwrap(expr);
    const known = recordMemo.get(start);
    if (known) return known;
    const keys = new Set<string>();
    const tables = new Set<string | null>();
    let open = false;
    let record = false;
    let steps = 0;
    const seen = new Set<Binding>();
    const stack: AnyNode[] = [start];
    for (let next = stack.pop(); next; next = stack.pop()) {
      const n = unwrap(next);
      if (++steps > MAX_FOLLOWED) {
        open = true;
        break;
      }
      if (isNothing(n)) continue;
      const key = made(n);
      if (key !== undefined) {
        keys.add(key);
        const multiple = multipleRecord(n, ctx);
        record ||= multiple !== undefined;
        if (multiple) for (const table of multiple.open ? [null] : multiple.tables) tables.add(table);
        else
          for (const v of ctx.valueOf(n)) {
            const typed = v.kind === "GR" || v.kind === "GQ";
            record ||= typed;
            tables.add(typed ? v.table : null);
          }
        continue;
      }
      if (n.type === "Identifier") {
        const binding = bindingOf(n);
        if (!binding) {
          open = true;
          continue;
        }
        keys.add(variableKeys.get(binding)!);
        if (seen.has(binding)) continue;
        seen.add(binding);
        if (binding.definitions.length === 0 || binding.definitions.length > MAX_FOLLOWED) open = true;
        else
          for (const d of binding.definitions) {
            const values = d.kind === "param" ? given(d) : (d.kind === "init" || d.kind === "assign") && d.value ? [d.value] : undefined;
            if (!values || stack.length + values.length > MAX_FOLLOWED) open = true;
            else stack.push(...values);
          }
      } else if (n.type === "ConditionalExpression") stack.push(n.consequent, n.alternate);
      else if (n.type === "LogicalExpression") stack.push(n.left, n.right);
      else if (n.type === "SequenceExpression") stack.push(n.expressions[n.expressions.length - 1]!);
      else if (n.type === "AssignmentExpression" && n.operator === "=") stack.push(n.right);
      else if (n.type === "CallExpression" && unwrap(n.callee).type === "MemberExpression" && ctx.valueOf(n).every((v) => v.kind === "GQ"))
        // A GlideQuery's chained call returns the same query with one more step.
        stack.push((unwrap(n.callee) as Extract<AnyNode, { type: "MemberExpression" }>).object);
      else open = true;
    }
    const answer = keys.size === 0 && open ? NOT_FOLLOWED : { keys, tables, record, open };
    recordMemo.set(start, answer);
    return answer;
  };

  /** A name that is a class's or a namespace's of a script include, not a variable's. */
  const isClassName = (name: string): boolean => /^[A-Z]/.test(name.slice(name.lastIndexOf(".") + 1));
  const isQuery = (name: string | undefined): boolean => name === "query" || name === "_query";
  /** The names of a chain of members, as `Util.prototype`; undefined for any other object. */
  const pathOf = (node: AnyNode): string | undefined => {
    const names: string[] = [];
    let n = unwrap(node);
    for (; n.type === "MemberExpression"; n = unwrap(n.object)) {
      const name = staticPropertyName(n);
      if (name === undefined) return undefined;
      names.push(name);
    }
    return n.type === "Identifier" ? [n.name, ...names.reverse()].join(".") : undefined;
  };
  /** The objects given a `query` function of their own, by where it is written: a literal, a class's body, or a path (`Util.prototype.query = function …`). */
  let queried: ReadonlySet<AnyNode | string> | undefined;
  const withQuery = (): ReadonlySet<AnyNode | string> => {
    if (queried) return queried;
    const found = new Set<AnyNode | string>();
    for (const [node, parent] of parents) {
      if (
        node.type === "AssignmentExpression" &&
        node.left.type === "MemberExpression" &&
        isQuery(staticPropertyName(node.left)) &&
        isFunction(unwrap(node.right))
      ) {
        const path = pathOf(node.left.object);
        if (path !== undefined) found.add(path);
      } else if ((node.type === "Property" || node.type === "MethodDefinition") && isQuery(keyOf(node)) && isFunction(node.value)) found.add(parent);
    }
    return (queried = found);
  };
  let onRecords: boolean | undefined;
  /** No function of the script is run on what may be a record; `this` stands for the object of the method around it. */
  const runsOnNone = (): boolean => (onRecords ??= !ranOn().every((on) => on !== undefined && (on.type === "ThisExpression" || noRecord(on)))) === false;
  /** `this` in a method of an object that has a `query` function of its own, in a script that runs no function on a record: `this.query(…)` calls that one. */
  const ownThis = (at: AnyNode): boolean => {
    let fn: AnyNode | undefined = inside(at);
    while (fn.type === "ArrowFunctionExpression") fn = inside(fn);
    const parent = parents.get(fn);
    const [holder, method] =
      parent?.type === "Property" || parent?.type === "MethodDefinition"
        ? [parents.get(parent), keyOf(parent)]
        : parent?.type === "AssignmentExpression" && parent.left.type === "MemberExpression"
          ? [pathOf(parent.left.object), staticPropertyName(parent.left)]
          : [];
    // A method read as a value may be put on a record and run there.
    if (holder === undefined || method === undefined || writes.reshapes() || writes.taken(method)) return false;
    return hasQuery(holder) && runsOnNone();
  };
  /** The object has a `query` function of its own, or gets one from another class of the script it extends. */
  const hasQuery = (holder: AnyNode | string): boolean => {
    let at: AnyNode | string | undefined = holder;
    for (let steps = 0; at !== undefined && steps < MAX_DEPTH; steps++) {
      if (withQuery().has(at)) return true;
      const around: AnyNode | undefined = typeof at === "string" ? undefined : parents.get(at);
      let base: AnyNode | undefined;
      if (around?.type === "ClassDeclaration" || around?.type === "ClassExpression") base = around.superClass ?? undefined;
      // `B.prototype = Object.extendsObject(A, { … })`.
      else if (around?.type === "CallExpression" && globalName(unwrap(around.callee), ctx.scopes) === "Object.extendsObject") base = around.arguments[0];
      const id: AnyNode | undefined = base && unwrap(base);
      const binding: Binding | undefined = id?.type === "Identifier" ? bindingOf(id) : undefined;
      const only: Definition | undefined = binding?.definitions.length === 1 ? binding.definitions[0]! : undefined;
      if (!binding || !only || !isPlainClass(binding)) return false;
      if (only.kind === "class") at = (only.node as Extract<AnyNode, { type: "ClassDeclaration" }>).body;
      else if (withQuery().has(`${binding.name}.prototype`)) return true;
      else at = prototypes.get(binding);
    }
    return false;
  };
  /** The object literal a class of the script has for its prototype, once `isPlainClass` read it. */
  const prototypes = new Map<Binding, AnyNode>();
  const plainMemo = new Map<Binding, boolean>();
  /**
   * What `new` makes of the variable is an object of a class of the script's own, never a record:
   * no constructor of it, or of what it extends, returns one, nothing else is its prototype, and it
   * is used in no way that could change that. Anything not listed here is no proof.
   */
  const isPlainClass = (binding: Binding): boolean => {
    const known = plainMemo.get(binding);
    if (known !== undefined) return known;
    plainMemo.set(binding, false);
    const own = new Set<Identifier>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
    const answer =
      binding.definitions.length > 0 &&
      binding.definitions.length <= MAX_FOLLOWED &&
      binding.reshapes.length === 0 &&
      !writes.reshapes() &&
      !writes.has(binding.name) &&
      binding.definitions.every((d) => {
        const value = d.kind === "class" || d.kind === "function" ? d.node : d.value && unwrap(d.value);
        if (!value) return false;
        if (isFunction(value)) return makesOwn(value, binding);
        if (value.type === "ClassDeclaration" || value.type === "ClassExpression") {
          const base = value.superClass && unwrap(value.superClass);
          const from = base?.type === "Identifier" ? bindingOf(base) : undefined;
          if (base && !(from && isPlainClass(from))) return false;
          return value.body.body.every((m) => m.type !== "MethodDefinition" || m.kind !== "constructor" || makesOwn(m.value, binding));
        }
        return value.type === "CallExpression" && globalName(unwrap(value.callee), ctx.scopes) === "Class.create" && !writes.has("Class.create");
      }) &&
      binding.references.every((id) => own.has(id) || keepsClass(id, binding));
    plainMemo.set(binding, answer);
    return answer;
  };
  /** A constructor returns no record: nothing, the object it makes, or another of the same class. */
  const makesOwn = (fn: AnyNode, binding: Binding): boolean =>
    returnsOf(fn).every((value) => {
      const n = unwrap(value);
      const callee = n.type === "NewExpression" ? unwrap(n.callee) : undefined;
      return n.type === "ThisExpression" || (callee?.type === "Identifier" && bindingOf(callee) === binding) || noRecord(n);
    });
  /** A use of a class that leaves its prototype as it is, or gives it one that is no record. */
  const keepsClass = (id: Identifier, binding: Binding): boolean => {
    const parent = parents.get(id);
    switch (parent?.type) {
      case "NewExpression":
        return parent.callee === id;
      case "ClassDeclaration":
      case "ClassExpression":
        return parent.superClass === id;
      case "BinaryExpression":
        return parent.operator === "instanceof";
      case "CallExpression":
        return isExtension(parent);
      case "MemberExpression": {
        const name = parent.object === id ? staticPropertyName(parent) : undefined;
        if (name !== "prototype") return name !== undefined;
        const around = parents.get(parent);
        if (around?.type === "MemberExpression") return around.object === parent && staticPropertyName(around) !== undefined;
        if (around?.type === "CallExpression") return isExtension(around);
        if (around?.type !== "AssignmentExpression" || around.left !== parent || around.operator !== "=" || !noRecord(around.right)) return false;
        let made = unwrap(around.right);
        if (made.type === "CallExpression" && isExtension(made)) made = unwrap(made.arguments[made.arguments.length - 1] ?? made);
        if (made.type === "ObjectExpression") prototypes.set(binding, made);
        return true;
      }
      default:
        return false;
    }
  };
  /** `Object.extendsObject(A, { … })` and `Object.create(A.prototype)` make an object and leave what they are given. */
  const isExtension = (call: AnyNode): boolean => {
    const name = call.type === "CallExpression" ? globalName(unwrap(call.callee), ctx.scopes) : undefined;
    return (name === "Object.extendsObject" || name === "Object.create") && !writes.has(name);
  };
  const noRecordMemo = new Map<AnyNode | Definition, boolean>();
  const noRecord = (expr: AnyNode, depth = 0): boolean => {
    const n = unwrap(expr);
    const known = noRecordMemo.get(n);
    if (known !== undefined) return known;
    if (depth > MAX_DEPTH) return false;
    noRecordMemo.set(n, false);
    const answer = isNoRecord(n, depth);
    noRecordMemo.set(n, answer);
    return answer;
  };
  const all = (parts: Given, depth: number): boolean => parts !== undefined && parts.every((p) => noRecord(p, depth + 1));
  const isNoRecord = (n: AnyNode, depth: number): boolean => {
    if (isNothing(n)) return true;
    const values = ctx.valueOf(n);
    if (values.some((v) => v.kind === "GR" || v.kind === "GQ" || multipleName(v) !== undefined)) return false;
    if (isFunction(n)) return true;
    // Where a member is written under a name the analyzer cannot read, a literal is followed to where it is made.
    if (values.every((v) => v.kind !== "Unknown" && (v.kind !== "Plain" || writes.dynamic().size === 0)))
      // An object may get a record for its prototype, and a class of a script include is a name the script may write.
      return values.every((v) => (v.kind === "Plain" ? !writes.reshapes() : v.kind !== "Class" || (!writes.reshapes() && !writes.has(v.name))));
    const global = globalName(n, ctx.scopes) ?? aliasedGlobalName(n, ctx.scopes);
    if (global !== undefined)
      return (isClassName(global.replace(/\.prototype$/, "")) || serverGlobal(global) !== undefined) && !writes.has(global) && !writes.reshapes();
    switch (n.type) {
      case "Literal":
      case "TemplateLiteral":
      case "BinaryExpression":
      case "UnaryExpression":
      case "UpdateExpression":
      case "ClassExpression":
        return true;
      case "ObjectExpression":
      case "ArrayExpression":
        return !writes.reshapes();
      case "ConditionalExpression":
        return noRecord(n.consequent, depth + 1) && noRecord(n.alternate, depth + 1);
      case "LogicalExpression":
        return noRecord(n.left, depth + 1) && noRecord(n.right, depth + 1);
      case "SequenceExpression":
        return noRecord(n.expressions[n.expressions.length - 1]!, depth + 1);
      case "AssignmentExpression":
        return n.operator === "=" && noRecord(n.right, depth + 1);
      case "ThisExpression":
        return ownThis(n);
      case "NewExpression": {
        const callee = unwrap(n.callee);
        const binding = callee.type === "Identifier" ? bindingOf(callee) : undefined;
        return binding !== undefined && isPlainClass(binding);
      }
      case "Identifier": {
        const binding = bindingOf(n);
        if (!binding || binding.definitions.length === 0 || binding.definitions.length > MAX_FOLLOWED) return false;
        // An object in it may be given a record for its prototype.
        if (binding.reshapes.length > 0 || writes.dynamic().has(binding)) return false;
        return binding.definitions.every((d) => {
          if (d.kind === "function" || d.kind === "class") return true;
          if ((d.kind === "init" || d.kind === "assign") && d.value) return noRecord(d.value, depth + 1);
          if (d.kind !== "param") return false;
          let known = noRecordMemo.get(d);
          if (known === undefined) {
            noRecordMemo.set(d, false);
            noRecordMemo.set(d, (known = all(given(d), depth)));
          }
          return known;
        });
      }
      case "MemberExpression": {
        const holder = literalOf(n.object);
        const name = staticPropertyName(n);
        const of = unwrap(n.object);
        const cls = name === "prototype" && of.type === "Identifier" ? bindingOf(of) : undefined;
        if (cls) return isPlainClass(cls);
        const value = holder?.type === "ObjectExpression" && name !== undefined ? fieldsOf(holder)?.get(name) : undefined;
        return value !== undefined && noRecord(value, depth + 1);
      }
      case "CallExpression": {
        const global = globalName(unwrap(n.callee), ctx.scopes);
        if (global === "Class.create" || global === "JSON.parse" || global === "String") return !writes.has(global) && !writes.reshapes();
        if (isExtension(n)) return !writes.reshapes() && all(n.arguments, depth);
        const fn = localFunction(n.callee);
        return fn !== undefined && all(returnsOf(fn), depth);
      }
      default:
        return false;
    }
  };

  const isLocal = (id: Identifier): boolean => {
    const binding = bindingOf(id);
    return binding !== undefined && writerOf(binding) === inside(id);
  };

  return {
    names: (expr) => {
      const { names, open, unset, nil } = namesAt(expr);
      return { names, open: open || unset === true || nil === true };
    },
    records,
    noRecord: (expr) => noRecord(expr),
    unset: (expr) => {
      const { unset, nil } = namesAt(expr);
      return unset === true || nil === true;
    },
    fieldUnread: (query) => endsOf(query).some(({ start, end }) => start || end === UNREAD),
    isLocal,
  };
}
