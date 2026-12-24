// Whether a value read at run time, or code the analyzer does not see, may reach a value of a parsed script (FIX-292).
// Pure: no I/O.
//
// The walk's one reader of the script's own literals (rules/unmodeled.ts, readOf) spells what a value may be. Where it
// cannot spell a part of the script's own code, the part is one it cannot tell (TELL_PART) only where this predicate
// holds, and the script's own text otherwise (OWN_PART: any text, by FIX-152's ruling (A)). Its inputs (FIX-152's
// review, round 9): a platform's or unseen code's value (a global outside the language's, what a call of one gives, a
// member of one), the clock and chance, code run from a text; a name the script does not declare, read before it is
// written; a parameter (and `this`) of a function handed to code the analyzer does not see; a name read inside `with`;
// a value caught from a `try` whose block may run such code. A value reaches what the script computes from it, through
// every route of the script's own code, each node read once:
//   - its variables, operators, templates, choices and destructuring patterns;
//   - calls: an argument reaches its parameter (by position, a spread or an `apply` every position), `arguments` and a
//     rest parameter, a return its call, a receiver `this`; `.call`, `.apply`, `.bind` and `Reflect.apply` too, a tag its
//     strings and substitutions, `new` its object; a plain call's `this` is the global object;
//   - the language's functions and methods: their result of all they are given, a callback's parameters of the receiver's
//     elements and the other arguments, a filling method's or `Object.assign`'s values into its target;
//   - objects and lists: what is written into one, read back through any alias of it. Objects are read in classes, one
//     class per set of values one may alias (Steensgaard's unification): a variable, a parameter, a return, an element and
//     a member each join the class of what they hold; a member is any member of its object's class (field-insensitive);
//     prototypes, classes, `super`, getters, setters and conversion methods are members.
//   - generators (what a `next` gives a `yield`), promises (what a `then` callback is given) and thrown values (what a
//     `catch` gets of its block, through the script's own functions it calls).
// An object handed to code the analyzer does not see (an argument, a member of such code's object, a global the script
// does not declare) is exposed: its members, and its functions' parameters and `this`, may be any value; so is every
// object reachable from it.
//
// Flow- and context-insensitive by design: a route that carries a run-time value anywhere in the script carries one
// everywhere, and an object handed to unseen code is one that code may change, wherever it is read. So the predicate
// also gives the script's own values that may reach a value through the same routes (origins: each a value the reader
// reads by itself), which the reader reads beside the part it cannot tell (the lead's call of 05:02, 2026-12-18): a
// run-time value in the same object, or in another call of the same function, leaves the script's own text its form.
// A value the predicate does not reach is the script's own, any text where the reader cannot spell it, so a route it
// misses errs toward a block, never a pass. Linear in the program: each node is read once, each union of classes
// merges a bounded number of parts, the answer is one walk over the edges, and the origins one walk back over them.

import type { AnyNode, MemberExpression, Program } from "../../vendor/acorn/acorn.mjs";
import { childrenOf, isFunction, isVariableName, treeNodes, unwrap } from "./ast.js";
import { ELEMENT_CALLBACKS, FILLING_METHODS, READING_FUNCTIONS } from "./never-text.js";
import type { Binding, ScopeAnalysis } from "./scope.js";

/** The part of a function a reader asks about besides its nodes: what it returns, what its generator objects yield. */
export type ReachProbe = { readonly returns: AnyNode } | { readonly yields: AnyNode } | { readonly contents: AnyNode | Binding };
/** What the predicate answers for: a value's node, a variable, or a function's returns or yields. */
export type ReachKey = AnyNode | Binding | ReachProbe;
/** What a global name the script does not declare gives: the language's value, a value read at run time (the instance's, unseen code's), or no value. */
export type GlobalKind = "language" | "foreign" | "none";

export interface ReachOptions {
  readonly program: Program;
  readonly scopes: ScopeAnalysis;
  readonly parents: ReadonlyMap<AnyNode, AnyNode>;
  /** A member's name where the analyzer reads it (a computed key it folds too). */
  readonly memberName: (member: MemberExpression) => string | undefined;
  /** What a global name gives (see GlobalKind). */
  readonly globalKind: (name: string) => GlobalKind;
}

export interface Reach {
  /** Whether a value read at run time, or code the analyzer does not see, may reach the value (see the module's header). */
  readonly reaches: (key: ReachKey) => boolean;
  /**
   * The script's own values that may reach the value, each a value the reader reads by itself (a literal, a template, an
   * operator's, a call's), through the same routes: at most MAX_ORIGINS of them, undefined past it (any of the
   * script's text, fail closed). The key's own node is none of them, and a value read by itself has none.
   */
  readonly origins: (key: ReachKey) => readonly AnyNode[] | undefined;
}

/** The values the reader reads by themselves, which an origin of a value is (Reach.origins): no route goes through one. */
const PRODUCERS: ReadonlySet<string> = new Set([
  "Literal",
  "TemplateLiteral",
  "TaggedTemplateExpression",
  "BinaryExpression",
  "UnaryExpression",
  "UpdateExpression",
  "CallExpression",
  "NewExpression",
]);
/** The script's own values one value's origins hold at most: past it, any of the script's text (fail closed). */
const MAX_ORIGINS = 256;
/** The parameter positions kept apart; the rest, a spread and an `apply`'s list share the last slot. */
const SLOTS = 8;
const REST = SLOTS;
/** Where a call's static path starts a value read at run time: the clock, chance; code run from a text. */
const RUNTIME_PATHS: ReadonlySet<string> = new Set(["Date", "Date.now", "Math.random", "eval", "Function"]);
/** The language's functions that write what their other arguments give into their first. */
const WRITING_FUNCTIONS: ReadonlySet<string> = new Set([
  "Object.assign",
  "Object.defineProperty",
  "Object.defineProperties",
  "Object.setPrototypeOf",
  "Reflect.set",
  "Reflect.defineProperty",
  "Reflect.setPrototypeOf",
]);
/** The language's methods whose callback (the first argument, `replace`'s second) the language runs. */
const CALLBACK_METHODS: ReadonlySet<string> = new Set([
  ...ELEMENT_CALLBACKS,
  "reduce",
  "reduceRight",
  "sort",
  "toSorted",
  "replace",
  "replaceAll",
  "then",
  "catch",
  "finally",
]);
/** A list's or a `Map`'s methods that give one of its elements. */
const ELEMENT_METHODS: ReadonlySet<string> = new Set(["at", "shift", "pop", "find", "findLast", "get"]);
/** The language's methods whose result is their receiver, a copy of it or a promise of it: of its class. */
const RECEIVER_METHODS: ReadonlySet<string> = new Set([
  "concat",
  "copyWithin",
  "entries",
  "fill",
  "filter",
  "flat",
  "flatMap",
  "keys",
  "map",
  "reverse",
  "slice",
  "sort",
  "splice",
  "toReversed",
  "toSorted",
  "toSpliced",
  "values",
  "with",
  "valueOf",
  "then",
  "catch",
  "finally",
]);
/** The language's functions whose result is their first argument, a copy of it, or a list of its parts. */
const RECEIVER_FUNCTIONS: ReadonlySet<string> = new Set([
  "Object",
  "Object.freeze",
  "Object.seal",
  "Object.preventExtensions",
  "Object.keys",
  "Object.values",
  "Object.entries",
  "Object.getOwnPropertyNames",
  "Object.fromEntries",
  "Object.groupBy",
  "Array.of",
  "Promise.resolve",
  "Promise.all",
  "Promise.allSettled",
  "Promise.any",
  "Promise.race",
  "structuredClone",
]);
/** The language's functions whose result is a member of their first argument, a descriptor of one, or its prototype. */
const MEMBER_FUNCTIONS: ReadonlySet<string> = new Set([
  "Reflect.get",
  "Reflect.getOwnPropertyDescriptor",
  "Reflect.getPrototypeOf",
  "Object.getOwnPropertyDescriptor",
  "Object.getOwnPropertyDescriptors",
  "Object.getPrototypeOf",
]);
/** The language's functions whose result is none of their inputs nor a member of one: a new value of what they read. */
const FRESH_FUNCTIONS: ReadonlySet<string> = new Set([
  "Array",
  "Array.from",
  "Object.create",
  "Reflect.apply",
  "Reflect.construct",
  "JSON.parse",
  "Symbol",
  "Symbol.for",
  "Reflect.has",
  "Reflect.ownKeys",
  "Reflect.deleteProperty",
  "Reflect.isExtensible",
  "Reflect.preventExtensions",
  "Object.is",
  "Object.hasOwn",
  "Object.isFrozen",
  "Object.isSealed",
  "Object.isExtensible",
  "Object.getOwnPropertySymbols",
]);
/** Methods whose result is never an object: a text's, a number's, a truth's. */
const PRIMITIVE_METHODS: ReadonlySet<string> = new Set([
  "join",
  "toString",
  "toLocaleString",
  "toFixed",
  "toPrecision",
  "toExponential",
  "charAt",
  "charCodeAt",
  "codePointAt",
  "toUpperCase",
  "toLowerCase",
  "toLocaleUpperCase",
  "toLocaleLowerCase",
  "trim",
  "trimStart",
  "trimEnd",
  "trimLeft",
  "trimRight",
  "padStart",
  "padEnd",
  "repeat",
  "replace",
  "replaceAll",
  "substring",
  "substr",
  "normalize",
  "indexOf",
  "lastIndexOf",
  "includes",
  "startsWith",
  "endsWith",
  "search",
  "localeCompare",
  "test",
  "push",
  "unshift",
  "findIndex",
  "findLastIndex",
  "some",
  "every",
  "has",
]);
/** Methods whose result is a text where their receiver is one, a list's part where it is a list. */
const PART_METHODS: ReadonlySet<string> = new Set(["slice", "concat", "at", "valueOf"]);
/** The language's functions whose result is never an object. */
const PRIMITIVE_FUNCTIONS: ReadonlySet<string> = new Set([
  "String",
  "Number",
  "Boolean",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "encodeURI",
  "encodeURIComponent",
  "decodeURI",
  "decodeURIComponent",
  "escape",
  "unescape",
  "JSON.stringify",
  "String.fromCharCode",
  "String.fromCodePoint",
  "String.raw",
  "Array.isArray",
  "Date.now",
  "Date.parse",
  "Date.UTC",
]);
/** The conversion methods the engine runs where it turns an object into a text, a number or JSON. */
const CONVERSIONS: ReadonlySet<string> = new Set(["toString", "valueOf", "toJSON", "toLocaleString"]);
/** Operators whose result is a truth, whatever they read. */
const TRUTH_OPERATORS: ReadonlySet<string> = new Set(["==", "!=", "===", "!==", "<", ">", "<=", ">=", "in", "instanceof"]);
const LOGICAL_ASSIGNMENTS: ReadonlySet<string> = new Set(["&&=", "||=", "??="]);
/** Levels of a value the inference of a primitive reads, at most: past it, a value may be an object (no class is spared). */
const MAX_PRIMITIVE_DEPTH = 32;
/** Rounds of reading calls of the language's functions by another name (see the answer), at most. */
const MAX_LANGUAGE_ROUNDS = 4;

type Context = {
  /** The innermost function (an arrow too): its returns and yields. */
  readonly fn: AnyNode | undefined;
  /** What `this` is: the innermost function that is no arrow, or a class's body for a field (`static`: its constructor). */
  readonly self: { readonly fn: AnyNode } | { readonly cls: AnyNode; readonly static: boolean } | undefined;
  /** The class around (its constructor's class), for `super`. */
  readonly cls: { readonly node: AnyNode; readonly static: boolean } | undefined;
  /** Where a thrown value goes: the innermost `catch` around in the same function, else the function's throws. */
  readonly thrown: number;
};

/** Edges sorted by one of their ends, in the order they were made: `v`'s are `ends[first[v]]` up to `ends[first[v + 1]]`. */
interface Edges {
  readonly first: Int32Array;
  readonly ends: Int32Array;
}

function edgesBy(variables: number, by: ArrayLike<number>, other: ArrayLike<number>): Edges {
  const first = new Int32Array(variables + 1);
  for (let i = 0; i < by.length; i++) first[by[i]! + 1]!++;
  for (let v = 0; v < variables; v++) first[v + 1]! += first[v]!;
  const next = first.slice();
  const ends = new Int32Array(by.length);
  for (let i = 0; i < by.length; i++) ends[next[by[i]!]!++] = other[i]!;
  return { first, ends };
}

export function programReach(options: ReachOptions): Reach {
  const { program, scopes, parents } = options;
  // The names inside a `with` statement's body: each may be a member of the statement's object.
  const withNames = new Set<AnyNode>();
  {
    const { nodes, types, parents: above, keys } = treeNodes(program);
    if (types.includes("WithStatement")) {
      const within: boolean[] = [];
      for (let at = 0; at < nodes.length; at++) {
        const parent = above[at]!;
        within.push(at > 0 && (within[parent]! || (types[parent] === "WithStatement" && keys[at] === "body")));
        if (within[at] && types[at] === "Identifier") withNames.add(nodes[at]!);
      }
    }
  }
  const insideWith = (id: AnyNode): boolean => withNames.size > 0 && withNames.has(id);

  // Taint: one variable per value, an edge where a value reaches another; SOURCE reaches what a run-time read gives.
  // The edges are two columns, sorted by an end where they are walked (FIX-317): a list for each variable is most of
  // the memory of a long script's analysis.
  let variables = 0;
  const edgeFrom: number[] = [];
  const edgeTo: number[] = [];
  const variable = (): number => variables++;
  const flow = (from: number, to: number): void => {
    if (from === to) return;
    edgeFrom.push(from);
    edgeTo.push(to);
  };
  const SOURCE = variable();
  const sourced: boolean[] = [];
  const source = (to: number): void => {
    if (sourced[to]) return;
    sourced[to] = true;
    flow(SOURCE, to);
  };

  // Classes of objects (union-find): their members (`contents`), and as functions their parameters, return and `this`.
  // Each holds variables: what its members may hold (ct), what its parameters (pt), return (rt), `this` (tt), throws (xt)
  // are given, what a generator's `next` gives (yt).
  const parent: number[] = [];
  const rank: number[] = [];
  const ct: number[] = [];
  const contents: number[] = [];
  const ret: number[] = [];
  const self: number[] = [];
  const slots: Array<number[] | undefined> = [];
  const pt: Array<number[] | undefined> = [];
  const rt: number[] = [];
  const tt: number[] = [];
  const xt: number[] = [];
  const yt: number[] = [];
  const exposed: boolean[] = [];
  const ofFunction = [rt, tt, xt, yt];
  const ofClass = [contents, ret, self];
  const newClass = (): number => {
    const id = parent.length;
    parent.push(id);
    rank.push(0);
    ct.push(variable());
    contents.push(-1);
    ret.push(-1);
    self.push(-1);
    slots.push(undefined);
    pt.push(undefined);
    rt.push(-1);
    tt.push(-1);
    xt.push(-1);
    yt.push(-1);
    exposed.push(false);
    return id;
  };
  const find = (c: number): number => {
    let at = c;
    while (parent[at] !== at) {
      parent[at] = parent[parent[at]!]!;
      at = parent[at]!;
    }
    return at;
  };
  const childOf = (array: number[], c: number): number => {
    const r = find(c);
    let k = array[r]!;
    if (k < 0) {
      k = newClass();
      array[r] = k;
      if (exposed[r]) expose(k);
    }
    return find(k);
  };
  const contentsOf = (c: number): number => childOf(contents, c);
  const retOf = (c: number): number => childOf(ret, c);
  const selfOf = (c: number): number => childOf(self, c);
  const slotOf = (c: number, i: number): number => {
    const r = find(c);
    let list = slots[r];
    if (!list) slots[r] = list = new Array<number>(REST + 1).fill(-1);
    let k = list[i]!;
    if (k < 0) {
      k = newClass();
      list[i] = k;
      if (exposed[r]) expose(k);
    }
    return find(k);
  };
  const varIn = (array: number[], c: number): number => {
    const r = find(c);
    let v = array[r]!;
    if (v < 0) {
      v = variable();
      array[r] = v;
      if (exposed[r]) source(v);
    }
    return v;
  };
  const ctOf = (c: number): number => ct[find(c)]!;
  const rtOf = (c: number): number => varIn(rt, c);
  const ttOf = (c: number): number => varIn(tt, c);
  const xtOf = (c: number): number => varIn(xt, c);
  const ytOf = (c: number): number => varIn(yt, c);
  const ptOf = (c: number, i: number): number => {
    const r = find(c);
    let list = pt[r];
    if (!list) pt[r] = list = new Array<number>(REST + 1).fill(-1);
    let v = list[i]!;
    if (v < 0) {
      v = variable();
      list[i] = v;
      if (exposed[r]) source(v);
    }
    return v;
  };
  /** Exposes a class and every class reachable from it: unseen code may read and write them, and call their functions with any value. */
  const exposing: number[] = [];
  const expose = (c: number): void => {
    exposing.push(c);
    while (exposing.length > 0) {
      const r = find(exposing.pop()!);
      exposed[r] = true;
      source(ct[r]!);
      for (const array of ofFunction) if (array[r]! >= 0) source(array[r]!);
      for (const v of pt[r] ?? []) if (v >= 0) source(v);
      for (const array of ofClass) if (array[r]! >= 0 && !exposed[find(array[r]!)]) exposing.push(array[r]!);
      for (const k of slots[r] ?? []) if (k >= 0 && !exposed[find(k)]) exposing.push(k);
    }
  };
  const unifying: Array<[number, number]> = [];
  const mergeVar = (array: number[], r: number, o: number): void => {
    const a = array[r]!;
    const b = array[o]!;
    if (b < 0) return;
    if (a < 0) array[r] = b;
    else {
      flow(a, b);
      flow(b, a);
    }
  };
  const mergeChild = (array: number[], r: number, o: number): void => {
    const a = array[r]!;
    const b = array[o]!;
    if (b < 0) return;
    if (a < 0) array[r] = b;
    else unifying.push([a, b]);
  };
  /** One class for two (Steensgaard): their variables reach each other, their parts are one class each. */
  const unify = (a: number, b: number): void => {
    unifying.push([a, b]);
    while (unifying.length > 0) {
      const [x, y] = unifying.pop()!;
      let r = find(x);
      let o = find(y);
      if (r === o) continue;
      if (rank[r]! < rank[o]!) [r, o] = [o, r];
      parent[o] = r;
      if (rank[r] === rank[o]) rank[r]!++;
      flow(ct[r]!, ct[o]!);
      flow(ct[o]!, ct[r]!);
      for (const array of ofFunction) mergeVar(array, r, o);
      const ptR = pt[r];
      const ptO = pt[o];
      if (ptO && !ptR) pt[r] = ptO;
      else if (ptO && ptR)
        for (let i = 0; i <= REST; i++) {
          const a = ptR[i]!;
          const b = ptO[i]!;
          if (b < 0) continue;
          if (a < 0) ptR[i] = b;
          else {
            flow(a, b);
            flow(b, a);
          }
        }
      for (const array of ofClass) mergeChild(array, r, o);
      const slotsR = slots[r];
      const slotsO = slots[o];
      if (slotsO) {
        if (!slotsR) slots[r] = slotsO;
        else
          for (let i = 0; i <= REST; i++) {
            const a = slotsR[i]!;
            const b = slotsO[i]!;
            if (b < 0) continue;
            if (a < 0) slotsR[i] = b;
            else unifying.push([a, b]);
          }
      }
      // Two exposed classes have only exposed parts already.
      if (exposed[r] !== exposed[o]) expose(r);
    }
  };

  // The classes no node of the script makes: a value read at run time (a global outside the language's, what unseen code
  // gives, the global object), whose parts are itself; the language's values (`Math`, `JSON`, `Array.prototype`).
  const FOREIGN = newClass();
  contents[FOREIGN] = ret[FOREIGN] = self[FOREIGN] = FOREIGN;
  slots[FOREIGN] = new Array<number>(REST + 1).fill(FOREIGN);
  expose(FOREIGN);
  const LANGUAGE = newClass();
  contents[LANGUAGE] = ret[LANGUAGE] = self[LANGUAGE] = LANGUAGE;

  // Each value's variable and class, by its node; a variable's by its binding.
  const nodeVar = new Map<AnyNode, number>();
  const nodeClass = new Map<AnyNode, number>();
  const bindingVar = new Map<Binding, number>();
  const bindingClass = new Map<Binding, number>();
  const ofBinding = (binding: Binding): number => {
    let v = bindingVar.get(binding);
    if (v === undefined) bindingVar.set(binding, (v = variable()));
    return v;
  };
  const classOfBinding = (binding: Binding): number => {
    let c = bindingClass.get(binding);
    if (c === undefined) bindingClass.set(binding, (c = newClass()));
    return c;
  };
  const varOf = (node: AnyNode): number => {
    const at = unwrap(node);
    let v = nodeVar.get(at);
    if (v !== undefined) return v;
    if (at.type === "Identifier") {
      const binding = scopes.resolve(at);
      if (binding && !insideWith(at)) return ofBinding(binding);
    }
    nodeVar.set(at, (v = variable()));
    return v;
  };
  const classOf = (node: AnyNode): number => {
    const at = unwrap(node);
    const c = nodeClass.get(at);
    if (c !== undefined) return find(c);
    if (at.type === "Identifier") {
      const binding = scopes.resolve(at);
      if (binding) return find(classOfBinding(binding));
    }
    const made = newClass();
    nodeClass.set(at, made);
    return made;
  };

  /** A static path of a callee (`JSON.stringify`, `Array.prototype.join`), from a global the script does not declare. */
  const pathOf = (node: AnyNode): string | undefined => {
    const at = unwrap(node);
    // `arguments` is a function's own list (its walk reads it so), no global's path.
    if (at.type === "Identifier") return scopes.resolve(at) || at.name === "arguments" ? undefined : at.name;
    if (at.type !== "MemberExpression") return undefined;
    const name = options.memberName(at);
    const base = pathOf(at.object);
    if (base === undefined || name === undefined) return undefined;
    return base === "global" || base === "globalThis" ? name : `${base}.${name}`;
  };
  const kindOfPath = (path: string): GlobalKind => options.globalKind(path.split(".")[0]!);

  // Whether a value is never an object, by its form: its class need not join a container's (a text is no alias).
  const primitiveMemo = new Map<AnyNode | Binding, boolean>();
  const primitive = (node: AnyNode, depth = 0): boolean => {
    const at = unwrap(node);
    if (depth > MAX_PRIMITIVE_DEPTH) return false;
    switch (at.type) {
      case "Literal":
        return !("regex" in at && at.regex);
      case "TemplateLiteral":
      case "BinaryExpression":
      case "UnaryExpression":
      case "UpdateExpression":
        return true;
      case "LogicalExpression":
        return primitive(at.left, depth + 1) && primitive(at.right, depth + 1);
      case "ConditionalExpression":
        return primitive(at.consequent, depth + 1) && primitive(at.alternate, depth + 1);
      case "SequenceExpression":
        return primitive(at.expressions[at.expressions.length - 1]!, depth + 1);
      case "AssignmentExpression":
        if (at.operator === "=") return primitive(at.right, depth + 1);
        return LOGICAL_ASSIGNMENTS.has(at.operator) ? primitive(at.right, depth + 1) && primitive(at.left, depth + 1) : true;
      case "Identifier": {
        const binding = scopes.resolve(at);
        if (!binding) return at.name === "undefined" || at.name === "NaN" || at.name === "Infinity";
        return insideWith(at) ? false : primitiveBinding(binding, depth + 1);
      }
      case "MemberExpression":
        return !at.computed && options.memberName(at) === "length";
      case "TaggedTemplateExpression":
        return pathOf(at.tag) === "String.raw";
      case "CallExpression": {
        const callee = unwrap(at.callee);
        const path = pathOf(callee);
        if (path !== undefined && (PRIMITIVE_FUNCTIONS.has(path) || /^Math\.[A-Za-z0-9_$]+$/.test(path) || /^Number\.[A-Za-z]+$/.test(path))) return true;
        if (callee.type === "MemberExpression") {
          let name = options.memberName(callee);
          let receiver: AnyNode | undefined = callee.object;
          // A method run by `.call` or `.apply` (`Array.prototype.join.call(list, '')`): as on its first argument.
          const method = unwrap(callee.object);
          if ((name === "call" || name === "apply") && method.type === "MemberExpression") {
            name = options.memberName(method);
            const [given] = at.arguments;
            receiver = given === undefined || given.type === "SpreadElement" ? undefined : given;
          }
          if (name !== undefined && PRIMITIVE_METHODS.has(name)) return true;
          if (name !== undefined && PART_METHODS.has(name)) return receiver !== undefined && primitive(receiver, depth + 1);
          return false;
        }
        return ownReturnsPrimitive(callee, depth + 1);
      }
      default:
        return false;
    }
  };
  const primitiveBinding = (binding: Binding, depth: number): boolean => {
    const known = primitiveMemo.get(binding);
    if (known !== undefined) return known;
    // While it is read: what its other writes give.
    primitiveMemo.set(binding, true);
    const answer =
      binding.kind !== "implicit" &&
      binding.definitions.every((d) => {
        if (d.kind === "compound" || d.kind === "update") return true;
        if (d.kind === "iterate") return d.node.type === "ForInStatement";
        return (d.kind === "init" || d.kind === "assign") && d.value !== undefined && primitive(d.value, depth + 1);
      });
    primitiveMemo.set(binding, answer);
    return answer;
  };
  /** Whether a call of the script's own function by its name gives no object: each of its returns gives none. */
  const ownReturnsPrimitive = (callee: AnyNode, depth: number): boolean => {
    if (callee.type !== "Identifier") return false;
    const binding = scopes.resolve(callee);
    if (!binding || binding.definitions.length !== 1) return false;
    const [d] = binding.definitions;
    const fn = d!.kind === "function" ? d!.node : (d!.kind === "init" || d!.kind === "assign") && d!.value ? unwrap(d!.value) : undefined;
    if (!fn || !isFunction(fn) || fn.async || fn.generator) return false;
    const known = primitiveMemo.get(fn);
    if (known !== undefined) return known;
    primitiveMemo.set(fn, true);
    let answer = true;
    if (fn.type === "ArrowFunctionExpression" && fn.expression) answer = primitive(fn.body, depth + 1);
    else {
      const left: AnyNode[] = [fn.body];
      while (left.length > 0 && answer) {
        const next = left.pop()!;
        if (next.type === "ReturnStatement" && next.argument) answer = primitive(next.argument, depth + 1);
        for (const child of childrenOf(next)) if (!isFunction(child.node)) left.push(child.node);
      }
    }
    primitiveMemo.set(fn, answer);
    return answer;
  };
  /** A value's class joins `into` where the value may be an object. */
  const join = (into: number, value: AnyNode): void => {
    if (!primitive(value)) unify(into, classOf(value));
  };
  /** A value's variable and, where it may be an object, what its members may hold. */
  const reach = (value: AnyNode, to: number): void => {
    flow(varOf(value), to);
    if (!primitive(value)) flow(ctOf(classOf(value)), to);
  };

  // A function's parts it reads by its own nodes: `arguments`, its catches.
  const argumentsClasses = new Map<AnyNode, number>();
  const argumentsOf = (fn: AnyNode): number => {
    let a = argumentsClasses.get(fn);
    if (a === undefined) {
      a = newClass();
      argumentsClasses.set(fn, a);
      const f = classOf(fn);
      for (let i = 0; i <= REST; i++) {
        flow(ptOf(f, i), ctOf(a));
        unify(contentsOf(a), slotOf(f, i));
      }
    }
    return a;
  };
  const catches = new Map<AnyNode, number>();
  const catchOf = (tryNode: AnyNode): number => {
    let v = catches.get(tryNode);
    if (v === undefined) catches.set(tryNode, (v = variable()));
    return v;
  };

  /** A pattern's names get a value's variable and class (`var { a: [b] } = v`, a parameter's, a loop's head, a catch's). */
  const bind = (pattern: AnyNode, v: number, c: number, prim: boolean): void => {
    const left: Array<{ pattern: AnyNode; v: number; c: number; prim: boolean }> = [{ pattern, v, c, prim }];
    while (left.length > 0) {
      const next = left.pop()!;
      const at = unwrap(next.pattern);
      switch (at.type) {
        case "Identifier": {
          const binding = scopes.resolve(at);
          if (!binding) break;
          flow(next.v, ofBinding(binding));
          if (!next.prim) unify(classOfBinding(binding), next.c);
          break;
        }
        case "MemberExpression": {
          const object = classOf(at.object);
          flow(next.v, ctOf(object));
          if (at.computed) flow(varOf(at.property), ctOf(object));
          if (!next.prim) unify(contentsOf(object), next.c);
          break;
        }
        case "ObjectPattern":
        case "ArrayPattern": {
          const inner = variable();
          flow(next.v, inner);
          flow(ctOf(next.c), inner);
          const members = contentsOf(next.c);
          const parts = at.type === "ObjectPattern" ? at.properties : at.elements;
          for (const part of parts) {
            if (!part) continue;
            if (part.type === "RestElement") left.push({ pattern: part.argument, v: inner, c: next.c, prim: false });
            else if (part.type === "Property") left.push({ pattern: part.value, v: inner, c: members, prim: false });
            else left.push({ pattern: part, v: inner, c: members, prim: false });
          }
          break;
        }
        case "AssignmentPattern": {
          const both = variable();
          flow(next.v, both);
          reach(at.right, both);
          join(next.c, at.right);
          left.push({ pattern: at.left, v: both, c: next.c, prim: next.prim && primitive(at.right) });
          break;
        }
        case "RestElement":
          left.push({ pattern: at.argument, v: next.v, c: next.c, prim: false });
          break;
        default:
          break;
      }
    }
  };

  /** A value written into a target: a variable, a member, a pattern. */
  const assign = (target: AnyNode, value: AnyNode): void => {
    const at = unwrap(target);
    if (at.type === "MemberExpression") {
      const object = classOf(at.object);
      reach(value, ctOf(object));
      if (at.computed) flow(varOf(at.property), ctOf(object));
      join(contentsOf(object), value);
      // `o.__proto__ = p`: o answers with p's members.
      if (!at.computed && options.memberName(at) === "__proto__") unify(contentsOf(object), contentsOf(classOf(value)));
      return;
    }
    bind(at, varOf(value), classOf(value), primitive(value));
  };

  /**
   * A call of a function of class `k`: its arguments to its parameters (a spread or an `apply`'s list to every one), its
   * return to the call, `this` to its receiver (a plain call's is the global object).
   */
  /** The calls of a class, with what they give it: one that turns out the language's (an alias of its function) gives its call all of them. */
  const invoked: Array<{ call: AnyNode; k: number; inputs: AnyNode[] }> = [];
  /** The classes the script's own code runs: a call's callee, a callback the language runs, a getter, a setter, a conversion. */
  const called: number[] = [];
  /** The script's functions, by their nodes. */
  const functionNodes: AnyNode[] = [];
  /** The functions `bind` makes, with the function each is bound from. */
  const bound: Array<[number, number]> = [];
  const invoke = (
    call: AnyNode,
    k: number,
    self: { readonly node: AnyNode } | "global" | "made" | undefined,
    args: ReadonlyArray<AnyNode | null>,
    listed?: AnyNode,
    result = true,
  ): void => {
    const inputs: AnyNode[] = [];
    for (const arg of args) if (arg !== null) inputs.push(arg.type === "SpreadElement" ? arg.argument : arg);
    if (listed !== undefined) inputs.push(listed);
    if (self !== undefined && self !== "global" && self !== "made") inputs.push(self.node);
    invoked.push({ call, k, inputs });
    called.push(k);
    let position = 0;
    for (const arg of args) {
      if (arg === null) {
        position++;
        continue;
      }
      if (arg.type === "SpreadElement") {
        for (let j = Math.min(position, REST); j <= REST; j++) {
          reach(arg.argument, ptOf(k, j));
          unify(slotOf(k, j), contentsOf(classOf(arg.argument)));
        }
        position = REST;
        continue;
      }
      const j = Math.min(position, REST);
      flow(varOf(arg), ptOf(k, j));
      join(slotOf(k, j), arg);
      position++;
    }
    if (listed !== undefined)
      for (let j = 0; j <= REST; j++) {
        reach(listed, ptOf(k, j));
        unify(slotOf(k, j), contentsOf(classOf(listed)));
      }
    if (self === "global") source(ttOf(k));
    else if (self !== undefined && self !== "made") {
      flow(varOf(self.node), ttOf(k));
      join(selfOf(k), self.node);
    }
    if (!result) return;
    flow(rtOf(k), varOf(call));
    unify(classOf(call), retOf(k));
    if (self === "made") {
      // An object made by `new`: its constructor's `this`, which holds the members of its prototype.
      unify(classOf(call), selfOf(k));
      unify(contentsOf(classOf(call)), contentsOf(contentsOf(k)));
      flow(ttOf(k), varOf(call));
    }
  };

  /** The language's method run on a receiver: its result of all it is given; what it puts into its receiver; its callback's parameters. */
  const languageMethod = (call: AnyNode, receiver: AnyNode, name: string, args: ReadonlyArray<AnyNode>, listed?: AnyNode): void => {
    const v = varOf(call);
    const r = classOf(receiver);
    reach(receiver, v);
    const inputs: AnyNode[] = [receiver];
    for (const arg of args) {
      const value = arg.type === "SpreadElement" ? arg.argument : arg;
      reach(value, v);
      inputs.push(value);
      if (FILLING_METHODS.has(name)) {
        reach(value, ctOf(r));
        if (arg.type === "SpreadElement") unify(contentsOf(r), contentsOf(classOf(value)));
        else join(contentsOf(r), value);
      }
    }
    if (listed !== undefined) {
      reach(listed, v);
      inputs.push(listed);
      if (FILLING_METHODS.has(name)) {
        reach(listed, ctOf(r));
        unify(contentsOf(r), contentsOf(classOf(listed)));
      }
    }
    if (!primitive(call)) {
      if (RECEIVER_METHODS.has(name)) unify(classOf(call), r);
      if (ELEMENT_METHODS.has(name)) unify(classOf(call), contentsOf(r));
    }
    if (name === "next" || name === "send") for (const arg of args) if (arg.type !== "SpreadElement") flow(varOf(arg), ytOf(r));
    // A callback the language runs gets the receiver's elements and the other inputs; what it returns, the call. All the
    // inputs flow through one variable (review round 1's finding 7: linear in the call's arguments).
    const at = name === "replace" || name === "replaceAll" ? 1 : 0;
    let given: number | undefined;
    const inputsVar = (): number => {
      if (given === undefined) {
        given = variable();
        for (const input of inputs) reach(input, given);
      }
      return given;
    };
    args.forEach((arg, i) => {
      if (arg.type === "SpreadElement" || primitive(arg)) return;
      const f = classOf(arg);
      called.push(f);
      const all = inputsVar();
      for (let j = 0; j <= REST; j++) flow(all, ptOf(f, j));
      flow(rtOf(f), v);
      if (i !== at || !CALLBACK_METHODS.has(name)) {
        source(ttOf(f));
        return;
      }
      const reduce = name === "reduce" || name === "reduceRight";
      const elements = contentsOf(r);
      if (name === "then" || name === "catch" || name === "finally") unify(slotOf(f, 0), r);
      else if (name !== "replace" && name !== "replaceAll") {
        unify(slotOf(f, reduce ? 1 : 0), elements);
        unify(slotOf(f, reduce ? 3 : 2), r);
        if (name === "sort" || name === "toSorted") unify(slotOf(f, 1), elements);
        if (reduce) {
          unify(slotOf(f, 0), retOf(f));
          flow(rtOf(f), ptOf(f, 0));
          const start = args[1];
          if (start !== undefined && start.type !== "SpreadElement") {
            flow(varOf(start), ptOf(f, 0));
            join(slotOf(f, 0), start);
          }
        }
      }
      if (name === "map" || name === "flatMap") {
        unify(contentsOf(classOf(call)), retOf(f));
        flow(rtOf(f), ctOf(classOf(call)));
      }
      // `this` of an element callback: its second argument, else the global object.
      const thisArg = ELEMENT_CALLBACKS.has(name) ? args[1] : undefined;
      if (thisArg !== undefined && thisArg.type !== "SpreadElement") {
        flow(varOf(thisArg), ttOf(f));
        join(selfOf(f), thisArg);
      } else source(ttOf(f));
    });
  };

  /** The language's function: its result of all it is given, what it writes into its first argument, a callback's inputs. */
  const languageFunction = (call: AnyNode, path: string, args: ReadonlyArray<AnyNode>): void => {
    const v = varOf(call);
    const values = args.map((arg) => (arg.type === "SpreadElement" ? arg.argument : arg));
    for (const value of values) reach(value, v);
    const [first] = values;
    if (first !== undefined && WRITING_FUNCTIONS.has(path)) {
      const target = classOf(first);
      for (const value of values.slice(1)) {
        reach(value, ctOf(target));
        if (!primitive(value)) unify(contentsOf(target), contentsOf(classOf(value)));
      }
      join(classOf(call), first);
    } else if (path === "Object.create" && first !== undefined) {
      unify(contentsOf(classOf(call)), contentsOf(classOf(first)));
      flow(ctOf(classOf(first)), ctOf(classOf(call)));
      const properties = values[1];
      if (properties !== undefined) {
        reach(properties, ctOf(classOf(call)));
        unify(contentsOf(classOf(call)), contentsOf(contentsOf(classOf(properties))));
      }
    } else if (path === "Reflect.apply" && first !== undefined) {
      invoke(call, classOf(first), values[1] === undefined ? "global" : { node: values[1] }, [], values[2]);
      return;
    } else if (path === "Reflect.construct" && first !== undefined) {
      invoke(call, classOf(first), "made", [], values[1]);
      return;
    } else if (path === "Array.from" && first !== undefined) {
      const fn = values[1];
      if (fn !== undefined && !primitive(fn)) {
        const f = classOf(fn);
        called.push(f);
        for (let j = 0; j <= REST; j++) reach(first, ptOf(f, j));
        unify(slotOf(f, 0), contentsOf(classOf(first)));
        flow(rtOf(f), v);
        unify(contentsOf(classOf(call)), retOf(f));
        source(ttOf(f));
      }
      join(classOf(call), first);
      return;
    } else if (path === "Array" || path === "Array.of") {
      // A list of what it is given.
      for (const value of values) {
        reach(value, ctOf(classOf(call)));
        join(contentsOf(classOf(call)), value);
      }
    } else if (first !== undefined && RECEIVER_FUNCTIONS.has(path)) {
      join(classOf(call), first);
      if (!primitive(first)) unify(contentsOf(classOf(call)), contentsOf(classOf(first)));
    } else if (first !== undefined && MEMBER_FUNCTIONS.has(path)) {
      // A member of its first argument, a descriptor of one or its prototype: of its members' class.
      if (!primitive(first)) {
        const members = contentsOf(classOf(first));
        unify(classOf(call), members);
        unify(contentsOf(classOf(call)), members);
      }
    } else if (path === "JSON.stringify") {
      // A replacer is given each value the text holds, and its holder as `this`.
      const replacer = values[1];
      if (first !== undefined && replacer !== undefined && !primitive(replacer) && !primitive(first)) {
        const held = classOf(first);
        unify(held, contentsOf(held));
        const f = classOf(replacer);
        unify(slotOf(f, 1), held);
        unify(selfOf(f), held);
        reach(first, ttOf(f));
      }
    } else if (!knownFunction(path)) unknownResult(call, values);
    // A function given to the language's function (a replacer, a mapping): any input reaches its parameters, through one
    // variable for all of them (review round 1's finding 7).
    let given: number | undefined;
    values.forEach((value) => {
      if (primitive(value)) return;
      const f = classOf(value);
      called.push(f);
      if (given === undefined) {
        given = variable();
        for (const input of values) reach(input, given);
      }
      for (let j = 0; j <= REST; j++) flow(given, ptOf(f, j));
      flow(rtOf(f), v);
    });
  };
  /** A language's function whose result is never an object. */
  const primitiveFunction = (path: string): boolean => PRIMITIVE_FUNCTIONS.has(path) || /^(?:Math|Number)\.[A-Za-z0-9_$]+$/.test(path);
  /** A language's function the walk reads by its path above, or whose result is never an object (a text, a number). */
  const knownFunction = (path: string): boolean =>
    WRITING_FUNCTIONS.has(path) ||
    RECEIVER_FUNCTIONS.has(path) ||
    MEMBER_FUNCTIONS.has(path) ||
    RUNTIME_PATHS.has(path) ||
    FRESH_FUNCTIONS.has(path) ||
    primitiveFunction(path);
  /**
   * What a function of the language gives where the walk does not read it by its path (one reached by another path,
   * `Math.constructor.values`, or by another name): any of its inputs or a member of one, so of their classes.
   */
  const unknownResult = (call: AnyNode, inputs: ReadonlyArray<AnyNode>): void => {
    const c = classOf(call);
    for (const input of inputs) {
      if (primitive(input)) continue;
      const k = classOf(input);
      if (find(k) === find(LANGUAGE)) continue;
      unify(c, k);
      unify(c, contentsOf(k));
    }
  };

  /** The language's `new` (`new Map(list)`, `new Error(text)`, `new Promise(executor)`): of all it is given. */
  const languageNew = (made: AnyNode, path: string, args: ReadonlyArray<AnyNode>): void => {
    const v = varOf(made);
    const c = classOf(made);
    for (const arg of args) {
      const value = arg.type === "SpreadElement" ? arg.argument : arg;
      reach(value, v);
      reach(value, ctOf(c));
      if (!primitive(value)) unify(contentsOf(c), contentsOf(classOf(value)));
    }
    const [first] = args;
    if (path === "Object" && first !== undefined && first.type !== "SpreadElement") join(c, first);
    if (path === "Promise" && first !== undefined && first.type !== "SpreadElement") {
      // The executor's `resolve` gives the promise its value.
      called.push(classOf(first));
      const resolve = slotOf(classOf(first), 0);
      flow(ptOf(resolve, 0), v);
      flow(ptOf(resolve, 0), ctOf(c));
      unify(slotOf(resolve, 0), c);
    }
    if (path === "Proxy") {
      if (first !== undefined && first.type !== "SpreadElement") join(c, first);
      for (const arg of args.slice(1)) if (arg.type !== "SpreadElement" && !primitive(arg)) expose(classOf(arg));
    }
  };

  /** A call, a `new` or a tag: by what its callee is (see invoke, languageMethod, languageFunction). */
  const call = (node: AnyNode, calleeNode: AnyNode, args: ReadonlyArray<AnyNode>, made: boolean, context: Context): void => {
    const callee = unwrap(calleeNode);
    const v = varOf(node);
    const path = pathOf(callee);
    const kind = path === undefined ? undefined : kindOfPath(path);
    if (path !== undefined && kind === "language" && RUNTIME_PATHS.has(path)) source(v);
    if (callee.type === "Super") {
      // `super(…)`: the class it extends, on this object.
      const k = classOf(callee);
      invoke(node, k, undefined, args, undefined);
      const self = selfOfContext(context);
      if (self !== undefined) unify(selfOf(k), self);
      flow(xtOf(k), context.thrown);
      return;
    }
    if (made) {
      if (path !== undefined && kind === "language") languageNew(node, path, args);
      else {
        const k = classOf(callee);
        invoke(node, k, "made", args);
        flow(varOf(callee), v);
        flow(xtOf(k), context.thrown);
      }
      return;
    }
    if (path !== undefined && kind === "language") {
      // `Array.prototype.join.call(list, '')`: the method on its first argument; `Object.values.call(null, o)` (or by
      // `.apply`): the function on what it is given.
      const run = path === "Reflect.apply" ? null : /^(.+)\.(call|apply)$/.exec(path);
      const [receiver, ...rest] = args;
      if (run && run[1]!.includes(".prototype.")) {
        if (receiver !== undefined && receiver.type !== "SpreadElement")
          languageMethod(node, receiver, run[1]!.split(".").pop()!, run[2] === "call" ? rest : [], run[2] === "apply" ? rest[0] : undefined);
        else for (const arg of args) reach(arg.type === "SpreadElement" ? arg.argument : arg, v);
      } else if (run && run[2] === "call") {
        if (receiver !== undefined) reach(receiver.type === "SpreadElement" ? receiver.argument : receiver, v);
        languageFunction(node, run[1]!, rest);
      } else if (run) {
        for (const arg of args) reach(arg.type === "SpreadElement" ? arg.argument : arg, v);
        const listed = rest[0];
        if (listed !== undefined && !primitiveFunction(run[1]!)) unknownResult(node, [listed.type === "SpreadElement" ? listed.argument : listed]);
      } else languageFunction(node, path, args);
      for (const arg of args) reach(arg.type === "SpreadElement" ? arg.argument : arg, context.thrown);
      return;
    }
    // The platform's code that only reads what it is given (`gs.info`): nothing is handed on; what it gives is its own.
    if (path !== undefined && READING_FUNCTIONS.has(path)) {
      if (kind === "foreign") source(v);
      return;
    }
    const method = callee.type === "MemberExpression" ? options.memberName(callee) : undefined;
    if (callee.type === "MemberExpression" && (method === "call" || method === "apply" || method === "bind")) {
      const k = classOf(callee.object);
      const [thisArg, ...rest] = args;
      const self = thisArg === undefined || thisArg.type === "SpreadElement" ? ("global" as const) : { node: thisArg };
      if (method === "bind") {
        // A bound function, a class of its own: the bound `this` and arguments go to the function (no result: the call's
        // value is the bound function); a call's arguments go after the bound ones; it returns what the function does.
        const b = classOf(node);
        invoke(node, k, self, rest, undefined, false);
        const spread = rest.some((arg) => arg.type === "SpreadElement");
        for (let j = 0; j <= REST; j++)
          for (let to = Math.min(j + rest.length, REST); to <= (spread ? REST : Math.min(j + rest.length, REST)); to++) {
            flow(ptOf(b, j), ptOf(k, to));
            unify(slotOf(b, j), slotOf(k, to));
          }
        flow(rtOf(k), rtOf(b));
        unify(retOf(b), retOf(k));
        flow(xtOf(k), xtOf(b));
        unify(selfOf(b), selfOf(k));
        bound.push([b, k]);
      } else invoke(node, k, self, method === "call" ? rest : [], method === "apply" ? rest[0] : undefined);
      // A function that may be a value read at run time (unseen code) gives one.
      flow(varOf(callee.object), v);
      // The language's method of a value, run on another (`[].join.call(list)`): as on it.
      if (thisArg !== undefined && thisArg.type !== "SpreadElement" && callee.object.type === "MemberExpression") {
        const name = options.memberName(callee.object);
        if (name !== undefined && method !== "bind")
          languageMethod(node, thisArg, name, method === "call" ? rest : [], method === "apply" ? rest[0] : undefined);
      }
      flow(xtOf(k), context.thrown);
      return;
    }
    const k = classOf(callee);
    invoke(node, k, callee.type === "MemberExpression" ? { node: callee.object } : "global", args);
    flow(varOf(callee), v);
    if (callee.type === "MemberExpression" && method !== undefined) languageMethod(node, callee.object, method, args);
    else if (callee.type === "MemberExpression") {
      // A method by a name the analyzer cannot tell: any of the language's, on its receiver.
      reach(callee.object, v);
      for (const arg of args) reach(arg.type === "SpreadElement" ? arg.argument : arg, v);
    }
    flow(xtOf(k), context.thrown);
  };

  /** The class `this` is in a context: a function's own, or a class's objects (a field) or the class (a static one). */
  const selfOfContext = (context: Context): number | undefined => {
    const owner = context.self;
    if (owner === undefined) return undefined;
    if ("fn" in owner) return selfOf(classOf(owner.fn));
    return owner.static ? classOf(owner.cls) : selfOf(classOf(owner.cls));
  };

  // Each binding's own writes the walk below does not see: a function's or a class's name, an undeclared name's reads.
  for (const binding of scopes.bindings) {
    const v = ofBinding(binding);
    const c = classOfBinding(binding);
    for (const d of binding.definitions) if (d.kind === "function" || d.kind === "class") unify(c, classOf(d.node));
    if (binding.kind === "implicit") {
      // A name the script does not declare: read before its first write, other code may have set it; and it is the
      // global object's, which code the analyzer does not see may read and change.
      if (binding.references[0] !== binding.definitions[0]?.target) source(v);
      expose(c);
    }
  }

  // The walk: each node once, what is around it read on the way down, what it gives on the way back.
  const TOP: Context = { fn: undefined, self: undefined, cls: undefined, thrown: variable() };
  {
    const { nodes, types, parents: above, keys } = treeNodes(program);
    /** What each node still open sees around it, and what its children see. */
    const around: Context[] = [];
    const inside: Context[] = [];
    const open: number[] = [];
    const leave = (): void => {
      const at = open.pop()!;
      exit(nodes[at]!, around.pop()!, keys[at]!);
      inside.pop();
    };
    for (let at = 0; at < nodes.length; at++) {
      const up = above[at]!;
      while (open.length > 0 && open[open.length - 1] !== up) leave();
      const node = nodes[at]!;
      const context = up < 0 ? TOP : contextOf(node, nodes[up]!, keys[at]!, inside[inside.length - 1]!);
      // A name or a literal has nothing below it.
      if (types[at] === "Identifier" || types[at] === "Literal") {
        exit(node, context, keys[at]!);
        continue;
      }
      open.push(at);
      around.push(context);
      inside.push(enter(node, context));
    }
    while (open.length > 0) leave();
  }

  /** What a node's children see around them: a function's own `this`, returns and throws. */
  function enter(node: AnyNode, context: Context): Context {
    if (isFunction(node)) {
      const arrow = node.type === "ArrowFunctionExpression";
      return {
        fn: node,
        self: arrow ? context.self : { fn: node },
        cls: arrow ? context.cls : (methodClass(node) ?? context.cls),
        thrown: xtOf(classOf(node)),
      };
    }
    if (node.type === "TryStatement" && node.handler) flow(catchOf(node), context.thrown);
    return context;
  }
  /** What one child sees where its siblings see something else: a `catch`'s block its throws, a class's member its `this`. */
  function contextOf(node: AnyNode, parent: AnyNode, key: string, context: Context): Context {
    if (parent.type === "TryStatement") return key === "block" && parent.handler ? { ...context, thrown: catchOf(parent) } : context;
    if (parent.type !== "ClassBody") return context;
    const isStatic = "static" in node && node.static === true;
    const cls = parents.get(parent)!;
    const field = node.type === "PropertyDefinition" || node.type === "StaticBlock";
    return {
      ...context,
      cls: { node: cls, static: isStatic },
      self: field ? { cls, static: isStatic || node.type === "StaticBlock" } : context.self,
    };
  }
  /** The class a method is written in (for `super`), with whether it is static. */
  function methodClass(fn: AnyNode): { node: AnyNode; static: boolean } | undefined {
    const method = parents.get(fn);
    if (method?.type !== "MethodDefinition") return undefined;
    const body = parents.get(method);
    const cls = body ? parents.get(body) : undefined;
    return cls ? { node: cls, static: method.static } : undefined;
  }

  /** What a node gives, from what its children give (see the module's header). */
  function exit(node: AnyNode, context: Context, key: string): void {
    switch (node.type) {
      case "Identifier": {
        if (!isVariableName(parents.get(node), key)) return;
        const binding = scopes.resolve(node);
        if (binding) {
          if (insideWith(node)) {
            const v = varOf(node);
            flow(ofBinding(binding), v);
            source(v);
          }
          return;
        }
        const v = varOf(node);
        if (insideWith(node)) source(v);
        if (node.name === "arguments") {
          const owner = context.self;
          if (owner && "fn" in owner) {
            const a = argumentsOf(owner.fn);
            flow(ctOf(a), v);
            unify(classOf(node), a);
          } else {
            source(v);
            unify(classOf(node), FOREIGN);
          }
          return;
        }
        const kind = node.name === "global" || node.name === "globalThis" ? "foreign" : options.globalKind(node.name);
        if (kind === "foreign") {
          source(v);
          unify(classOf(node), FOREIGN);
        } else if (kind === "language") unify(classOf(node), LANGUAGE);
        return;
      }
      case "ThisExpression": {
        const v = varOf(node);
        const owner = context.self;
        if (owner === undefined) {
          // The top level's `this`: the global object.
          source(v);
          unify(classOf(node), FOREIGN);
          return;
        }
        const c = selfOfContext(context)!;
        unify(classOf(node), c);
        if ("fn" in owner) flow(ttOf(classOf(owner.fn)), v);
        return;
      }
      case "Super": {
        const around = context.cls;
        const base = around && (around.node.type === "ClassDeclaration" || around.node.type === "ClassExpression") ? around.node.superClass : null;
        if (!base) return;
        const used = parents.get(node);
        const k = classOf(base);
        // `super(…)` is the class it extends; `super.m` a member of its prototype (of the class, in a static method).
        if (used?.type === "CallExpression" && used.callee === node) unify(classOf(node), k);
        else unify(classOf(node), around!.static ? k : contentsOf(k));
        return;
      }
      case "TemplateLiteral": {
        const v = varOf(node);
        for (const expression of node.expressions) reach(expression, v);
        return;
      }
      case "TaggedTemplateExpression": {
        // A tag's call: its strings (the script's own), then its substitutions.
        const strings = newClass();
        nodeClass.set(node.quasi, strings);
        call(node, node.tag, [node.quasi, ...node.quasi.expressions], false, context);
        return;
      }
      case "ArrayExpression": {
        const c = classOf(node);
        for (const element of node.elements) {
          if (!element) continue;
          if (element.type === "SpreadElement") {
            reach(element.argument, ctOf(c));
            unify(contentsOf(c), contentsOf(classOf(element.argument)));
          } else {
            reach(element, ctOf(c));
            join(contentsOf(c), element);
          }
        }
        flow(ctOf(c), varOf(node));
        return;
      }
      case "ObjectExpression": {
        const c = classOf(node);
        for (const property of node.properties) {
          if (property.type === "SpreadElement") {
            reach(property.argument, ctOf(c));
            unify(contentsOf(c), contentsOf(classOf(property.argument)));
            continue;
          }
          const value = property.value as AnyNode;
          if (property.computed) flow(varOf(property.key), ctOf(c));
          reach(value, ctOf(c));
          join(contentsOf(c), value);
          const key = property.computed
            ? undefined
            : property.key.type === "Identifier"
              ? property.key.name
              : property.key.type === "Literal"
                ? String(property.key.value)
                : undefined;
          if (isFunction(unwrap(value)) && unwrap(value).type !== "ArrowFunctionExpression") unify(selfOf(classOf(value)), c);
          if (property.kind === "get" || (property.kind === "init" && isFunction(unwrap(value)) && (key === undefined || CONVERSIONS.has(key)))) {
            flow(rtOf(classOf(value)), ctOf(c));
            called.push(classOf(value));
            // A getter's member is what it returns.
            if (property.kind === "get") unify(contentsOf(c), retOf(classOf(value)));
          }
          if (property.kind === "set") {
            flow(ctOf(c), ptOf(classOf(value), 0));
            called.push(classOf(value));
          }
          if (key === "__proto__" && property.kind === "init" && !property.method && !property.shorthand) unify(contentsOf(c), contentsOf(classOf(value)));
        }
        flow(ctOf(c), varOf(node));
        return;
      }
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        const f = classOf(node);
        functionNodes.push(node);
        node.params.forEach((param, i) => {
          if (param.type === "RestElement") {
            const rest = newClass();
            const v = variable();
            for (let j = Math.min(i, REST); j <= REST; j++) {
              flow(ptOf(f, j), ctOf(rest));
              unify(contentsOf(rest), slotOf(f, j));
            }
            flow(ctOf(rest), v);
            bind(param.argument, v, rest, false);
            return;
          }
          const j = Math.min(i, REST);
          bind(param, ptOf(f, j), slotOf(f, j), false);
        });
        if (node.type === "ArrowFunctionExpression" && node.expression) {
          flow(varOf(node.body), rtOf(f));
          join(retOf(f), node.body);
        }
        return;
      }
      case "ClassDeclaration":
      case "ClassExpression": {
        const k = classOf(node);
        const instances = selfOf(k);
        if (node.superClass) {
          const base = classOf(node.superClass);
          unify(contentsOf(contentsOf(k)), contentsOf(contentsOf(base)));
          unify(contentsOf(k), contentsOf(base));
          unify(instances, selfOf(base));
          flow(varOf(node.superClass), ctOf(k));
        }
        let constructs = false;
        for (const member of node.body.body) {
          if (member.type === "StaticBlock") continue;
          const isStatic = member.static;
          const owner = isStatic ? k : instances;
          if (member.computed) flow(varOf(member.key), ctOf(owner));
          if (member.type === "MethodDefinition") {
            const fn = member.value;
            if (member.kind === "constructor") {
              constructs = true;
              unify(classOf(fn), k);
              continue;
            }
            unify(isStatic ? contentsOf(k) : contentsOf(contentsOf(k)), classOf(fn));
            unify(selfOf(classOf(fn)), owner);
            const key = member.computed
              ? undefined
              : member.key.type === "Identifier"
                ? member.key.name
                : member.key.type === "Literal"
                  ? String(member.key.value)
                  : undefined;
            if (member.kind === "get" || key === undefined || CONVERSIONS.has(key)) {
              flow(rtOf(classOf(fn)), ctOf(owner));
              called.push(classOf(fn));
              if (member.kind === "get") unify(contentsOf(owner), retOf(classOf(fn)));
            }
            if (member.kind === "set") {
              flow(ctOf(owner), ptOf(classOf(fn), 0));
              called.push(classOf(fn));
            }
          } else if (member.type === "PropertyDefinition" && member.value) {
            reach(member.value, ctOf(owner));
            join(contentsOf(owner), member.value);
          }
        }
        // No constructor of its own: the one it extends, given every argument (`constructor(...a) { super(...a); }`).
        if (!constructs && node.superClass) {
          const base = classOf(node.superClass);
          for (let j = 0; j <= REST; j++) {
            flow(ptOf(k, j), ptOf(base, j));
            unify(slotOf(k, j), slotOf(base, j));
          }
        }
        return;
      }
      case "UnaryExpression":
        if (node.operator === "-" || node.operator === "+" || node.operator === "~") reach(node.argument, varOf(node));
        return;
      case "UpdateExpression":
        flow(varOf(node.argument), varOf(node));
        return;
      case "BinaryExpression":
        if (TRUTH_OPERATORS.has(node.operator)) return;
        if (node.left.type !== "PrivateIdentifier") reach(node.left, varOf(node));
        reach(node.right, varOf(node));
        return;
      case "LogicalExpression":
      case "ConditionalExpression":
      case "SequenceExpression": {
        const v = varOf(node);
        const c = classOf(node);
        const values =
          node.type === "LogicalExpression"
            ? [node.left, node.right]
            : node.type === "ConditionalExpression"
              ? [node.consequent, node.alternate]
              : [node.expressions[node.expressions.length - 1]!];
        for (const value of values) {
          flow(varOf(value), v);
          join(c, value);
        }
        return;
      }
      case "AssignmentExpression": {
        const v = varOf(node);
        flow(varOf(node.right), v);
        if (node.operator === "=" || LOGICAL_ASSIGNMENTS.has(node.operator)) {
          join(classOf(node), node.right);
          if (node.operator !== "=") {
            flow(varOf(node.left), v);
            join(classOf(node), node.left);
          }
          assign(node.left, node.right);
          return;
        }
        // `x += v`: what the target holds and the value, joined or computed.
        reach(node.right, v);
        flow(varOf(node.left), v);
        const target = unwrap(node.left);
        if (target.type === "Identifier") {
          const binding = scopes.resolve(target);
          if (binding) reach(node.right, ofBinding(binding));
        } else if (target.type === "MemberExpression") reach(node.right, ctOf(classOf(target.object)));
        return;
      }
      case "VariableDeclarator":
        if (node.init) bind(node.id, varOf(node.init), classOf(node.init), primitive(node.init));
        return;
      case "MemberExpression": {
        const v = varOf(node);
        const object = classOf(node.object);
        if (node.object.type !== "Super") flow(varOf(node.object), v);
        flow(ctOf(object), v);
        if (node.computed) flow(varOf(node.property), v);
        unify(classOf(node), contentsOf(object));
        flow(xtOf(object), context.thrown);
        return;
      }
      case "ChainExpression":
      case "ParenthesizedExpression":
        return;
      case "CallExpression":
        call(node, node.callee, node.arguments, false, context);
        return;
      case "NewExpression":
        call(node, node.callee, node.arguments, true, context);
        return;
      case "AwaitExpression": {
        reach(node.argument, varOf(node));
        join(classOf(node), node.argument);
        return;
      }
      case "YieldExpression": {
        const fn = context.fn;
        if (!fn) return;
        const steps = retOf(classOf(fn));
        if (node.argument) {
          reach(node.argument, ctOf(steps));
          if (node.delegate) {
            unify(contentsOf(steps), contentsOf(classOf(node.argument)));
            flow(ytOf(steps), ytOf(classOf(node.argument)));
          } else join(contentsOf(steps), node.argument);
        }
        flow(ytOf(steps), varOf(node));
        return;
      }
      case "ReturnStatement": {
        const fn = context.fn;
        if (!fn || !node.argument) return;
        const f = classOf(fn);
        flow(varOf(node.argument), rtOf(f));
        join(retOf(f), node.argument);
        return;
      }
      case "ThrowStatement":
        reach(node.argument, context.thrown);
        return;
      case "CatchClause": {
        if (!node.param) return;
        const tryNode = parents.get(node);
        if (tryNode?.type !== "TryStatement") return;
        const caught = newClass();
        flow(catchOf(tryNode), ctOf(caught));
        const v = variable();
        flow(catchOf(tryNode), v);
        bind(node.param, v, caught, false);
        return;
      }
      case "ForOfStatement":
      case "ForInStatement": {
        const head = node.left.type === "VariableDeclaration" ? node.left.declarations[0]?.id : node.left;
        if (!head) return;
        const v = variable();
        reach(node.right, v);
        if (node.type === "ForOfStatement") {
          if (unwrap(head).type === "MemberExpression") assignFrom(head, v, contentsOf(classOf(node.right)));
          else bind(head, v, contentsOf(classOf(node.right)), false);
        } else if (unwrap(head).type === "MemberExpression") assignFrom(head, v, newClass());
        else bind(head, v, newClass(), true);
        return;
      }
      case "ImportExpression":
        source(varOf(node));
        return;
      default:
        return;
    }
  }
  /** A loop's member target (`for (o.k of list)`): its object's members get the element. */
  function assignFrom(target: AnyNode, v: number, c: number): void {
    const at = unwrap(target);
    if (at.type !== "MemberExpression") return;
    const object = classOf(at.object);
    flow(v, ctOf(object));
    unify(contentsOf(object), c);
  }

  // The answer: every variable a run-time value reaches, by one walk over the edges.
  // A call of the language's function by another name (an alias, a bound one, one `Reflect.apply` runs) gives what it is
  // given, and any of its inputs or a member of one (unknownResult). Such a result may make another call one of the
  // language's: a few rounds at most (a call past them stays the script's own, which errs toward a block).
  const done = new Uint8Array(invoked.length);
  for (let round = 0, changed = true; changed && round < MAX_LANGUAGE_ROUNDS; round++) {
    changed = false;
    const boundFrom = new Map<number, number[]>();
    for (const [b, k] of bound) {
      const from = boundFrom.get(find(k));
      if (from) from.push(find(b));
      else boundFrom.set(find(k), [find(b)]);
    }
    const language = new Set<number>([find(LANGUAGE)]);
    for (const left = [find(LANGUAGE)]; left.length > 0;)
      for (const b of boundFrom.get(left.pop()!) ?? [])
        if (!language.has(b)) {
          language.add(b);
          left.push(b);
        }
    invoked.forEach(({ call, k, inputs }, i) => {
      if (done[i] || !language.has(find(k))) return;
      done[i] = 1;
      changed = true;
      for (const input of inputs) reach(input, varOf(call));
      unknownResult(call, inputs);
    });
  }
  // A function the script's own code never runs (no call of its class, no callback the language runs, no getter): only
  // code the analyzer does not see may run it, so what it is given and its `this` are values read at run time.
  const runs = new Set<number>(called.map(find));
  {
    // A bound function's run runs the function it is bound from.
    const boundTo = new Map<number, number[]>();
    for (const [b, k] of bound) {
      const to = boundTo.get(find(b));
      if (to) to.push(find(k));
      else boundTo.set(find(b), [find(k)]);
    }
    for (const left = [...runs]; left.length > 0;)
      for (const k of boundTo.get(left.pop()!) ?? [])
        if (!runs.has(k)) {
          runs.add(k);
          left.push(k);
        }
  }
  for (const fn of functionNodes) {
    const f = find(classOf(fn));
    if (runs.has(f)) continue;
    for (let j = 0; j <= REST; j++) source(ptOf(f, j));
    source(ttOf(f));
  }
  const onward = edgesBy(variables, edgeFrom, edgeTo);
  const reached = new Uint8Array(variables);
  const queue: number[] = [SOURCE];
  reached[SOURCE] = 1;
  while (queue.length > 0) {
    const from = queue.pop()!;
    for (let at = onward.first[from]!; at < onward.first[from + 1]!; at++) {
      const to = onward.ends[at]!;
      if (reached[to]) continue;
      reached[to] = 1;
      queue.push(to);
    }
  }
  const classes = parent.length;
  /** A variable the walk made, by whether a run-time value reaches it; one it never made (a node it did not read) may be any. */
  const reachedVar = (v: number | undefined): boolean => v === undefined || v >= reached.length || reached[v] === 1;
  /** A function's part (its returns, a generator object's steps): none where nothing ever gave it a value. */
  const reachedPart = (fn: AnyNode, part: (c: number) => number): boolean => {
    const known = nodeClass.get(unwrap(fn));
    if (known === undefined || known >= classes) return true;
    const v = part(find(known));
    return v >= 0 && reachedVar(v);
  };
  /** The contents of an object a node or a variable holds: what the object itself is, and what its members may hold. */
  const reachedContents = (holder: AnyNode | Binding): boolean => {
    if ("references" in holder) {
      const c = bindingClass.get(holder);
      return reachedVar(bindingVar.get(holder)) || c === undefined || c >= classes || reachedVar(ct[find(c)]);
    }
    const at = unwrap(holder);
    const binding = at.type === "Identifier" && !insideWith(at) ? scopes.resolve(at) : undefined;
    if (binding) return reachedContents(binding);
    const c = nodeClass.get(at);
    return reachedVar(nodeVar.get(at)) || c === undefined || c >= classes || reachedVar(ct[find(c)]);
  };
  const reaches = (key: ReachKey): boolean => {
    if ("returns" in key) return reachedPart(key.returns, (c) => rt[c]!);
    if ("yields" in key)
      return reachedPart(key.yields, (c) => {
        const steps = ret[c]!;
        return steps < 0 ? -1 : ct[find(steps)]!;
      });
    if ("contents" in key) return reachedContents(key.contents);
    if ("references" in key) return reachedVar(bindingVar.get(key));
    const at = unwrap(key);
    const binding = at.type === "Identifier" && !insideWith(at) ? scopes.resolve(at) : undefined;
    return reachedVar(binding ? bindingVar.get(binding) : nodeVar.get(at));
  };

  // The script's own values that may reach a variable (FIX-292, the lead's call of 05:02, 2026-12-18): the values a
  // reader reads by themselves whose variables flow to it through others, by one walk of the edges back from it. The
  // variables that reach one another (a cycle) share their origins, read once (Tarjan's components), so the answers
  // for all variables cost one walk over the edges, each set at most MAX_ORIGINS long.
  let back: Edges | undefined;
  let producerOf: Map<number, AnyNode> | undefined;
  const originMemo = new Map<number, readonly AnyNode[] | null>();
  const originsOfVar = (start: number): readonly AnyNode[] | null => {
    const memo = originMemo.get(start);
    if (memo !== undefined) return memo;
    if (!back || !producerOf) {
      // Sorted by their start first, so that each variable's edges back are in the order of their starts.
      const starts = new Int32Array(edgeFrom.length);
      for (let v = 0; v < variables; v++) starts.fill(v, onward.first[v]!, onward.first[v + 1]!);
      back = edgesBy(variables, onward.ends, starts);
      producerOf = new Map();
      for (const [node, v] of nodeVar) if (PRODUCERS.has(node.type)) producerOf.set(v, node);
    }
    const { first, ends } = back;
    /** Whether the walk goes back over a variable's edges. */
    const passes = (v: number): boolean => v !== SOURCE && !producerOf!.has(v);
    const index = new Map<number, number>();
    const low = new Map<number, number>();
    const open: number[] = [];
    const onOpen = new Set<number>();
    const frames: Array<{ v: number; next: number; end: number }> = [];
    const enter = (v: number): void => {
      index.set(v, index.size);
      low.set(v, index.get(v)!);
      open.push(v);
      onOpen.add(v);
      frames.push({ v, next: first[v]!, end: passes(v) ? first[v + 1]! : first[v]! });
    };
    enter(start);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      if (frame.next < frame.end) {
        const w = ends[frame.next++]!;
        if (originMemo.has(w)) continue;
        if (!index.has(w)) enter(w);
        else if (onOpen.has(w)) low.set(frame.v, Math.min(low.get(frame.v)!, index.get(w)!));
        continue;
      }
      frames.pop();
      const v = frame.v;
      const parent = frames[frames.length - 1];
      if (parent) low.set(parent.v, Math.min(low.get(parent.v)!, low.get(v)!));
      if (low.get(v) !== index.get(v)) continue;
      const members = new Set<number>();
      for (;;) {
        const w = open.pop()!;
        onOpen.delete(w);
        members.add(w);
        if (w === v) break;
      }
      const found = new Set<AnyNode>();
      let many = false;
      for (const w of members) {
        const node = producerOf!.get(w);
        if (node !== undefined) found.add(node);
        if (!passes(w)) continue;
        for (let at = first[w]!; at < first[w + 1]! && !many; at++) {
          const p = ends[at]!;
          if (members.has(p)) continue;
          const theirs = originMemo.get(p);
          if (theirs === null) many = true;
          else if (theirs !== undefined) for (const node of theirs) found.add(node);
          if (found.size > MAX_ORIGINS) many = true;
        }
      }
      const answer = many ? null : [...found];
      for (const w of members) originMemo.set(w, answer);
    }
    return originMemo.get(start)!;
  };
  const originsOf = (v: number | undefined, self: AnyNode | undefined): readonly AnyNode[] | undefined => {
    if (v === undefined || v < 0 || v >= variables) return [];
    // The edges back, made once. A value read by itself (a call's, an operator's) has none: what reaches it are its
    // inputs, which a call of code the analyzer does not see gives no text of the script's.
    originsOfVar(SOURCE);
    if (producerOf!.has(v)) return [];
    const sets = [originsOfVar(v)];
    const out = new Set<AnyNode>();
    for (const set of sets) {
      if (set === null) return undefined;
      for (const node of set) if (node !== self) out.add(node);
      if (out.size > MAX_ORIGINS) return undefined;
    }
    return [...out];
  };
  const origins = (key: ReachKey): readonly AnyNode[] | undefined => {
    const part = (fn: AnyNode, of: (c: number) => number): readonly AnyNode[] | undefined => {
      const known = nodeClass.get(unwrap(fn));
      if (known === undefined || known >= classes) return [];
      const v = of(find(known));
      return v < 0 ? [] : originsOf(v, undefined);
    };
    if ("returns" in key) return part(key.returns, (c) => rt[c]!);
    if ("yields" in key)
      return part(key.yields, (c) => {
        const steps = ret[c]!;
        return steps < 0 ? -1 : ct[find(steps)]!;
      });
    if ("contents" in key || "references" in key) {
      const holder = "contents" in key ? key.contents : key;
      const at = "references" in holder ? undefined : unwrap(holder);
      const binding = "references" in holder ? holder : at!.type === "Identifier" && !insideWith(at!) ? scopes.resolve(at!) : undefined;
      const v = binding ? bindingVar.get(binding) : nodeVar.get(at!);
      const c = binding ? bindingClass.get(binding) : nodeClass.get(at!);
      const both = [originsOf(v, at), ...("contents" in key && c !== undefined && c < classes ? [originsOf(ct[find(c)], at)] : [])];
      if (both.some((one) => one === undefined)) return undefined;
      return [...new Set(both.flatMap((one) => one!))];
    }
    const at = unwrap(key);
    // A call: what the script's own function it runs returns (not its inputs, which unseen code may take).
    if (at.type === "CallExpression" || at.type === "NewExpression") {
      let callee = unwrap(at.callee);
      if (callee.type === "MemberExpression" && !callee.computed && ["call", "apply", "bind"].includes(options.memberName(callee) ?? ""))
        callee = unwrap(callee.object);
      const named = callee.type === "Identifier" && !insideWith(callee) ? scopes.resolve(callee) : undefined;
      // Its function's class may hold others (members read as one): only their returns' own texts, not their calls.
      const c = named ? bindingClass.get(named) : nodeClass.get(callee);
      const returned = c === undefined || c >= classes ? [] : originsOf(rt[find(c)], at);
      return returned?.filter((node) => node.type !== "CallExpression" && node.type !== "NewExpression");
    }
    const binding = at.type === "Identifier" && !insideWith(at) ? scopes.resolve(at) : undefined;
    return originsOf(binding ? bindingVar.get(binding) : nodeVar.get(at), at);
  };
  return { reaches, origins };
}
