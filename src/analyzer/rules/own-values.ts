// Whether a method's receiver is a value of the script's own, for CORR-UPDATE-UNLOADED (FIX-315): a call of
// `push` or `indexOf` keeps the record it is given only where the receiver may be nothing but a list, an object
// or a text the script made, and nothing but the script had it. Pure: no I/O.
//
// Fail closed: every node of the script is read, and what this module does not know makes what it touches
// foreign, that is, what other code may have made, or changed. A node type, a method, a function of the
// language or a use of a value with no case below hands on what is in it and gives a foreign value.
//
// Values are read in classes, one class for all that may be one value (Steensgaard's unification): an
// assignment, an argument and its parameter, a return and its call join the classes of both sides, so an alias
// needs no search. A class has a class for each member by its name, one for the elements (an index, a key the
// analyzer cannot read, what `push` puts in), and for a function its parameters, its `this` and its result. A
// foreign class has foreign members, elements, parameters and results. Joining is union by size, so the whole
// is near linear in the script; it is built once, the first time a receiver is asked about.

import type { AnyNode, CallExpression, MemberExpression, NewExpression, Property } from "../../../vendor/acorn/acorn.mjs";
import { serverGlobal, stripGlobal } from "../api.js";
import { isFunction, isVariableName, treeNodes, unwrap, type FunctionNode } from "../ast.js";
import { CONVERTERS, CONVERTS, memberNameOf, runsOnJson, scriptWrites, type InvocationContext } from "../invocations.js";
import { READ_ONLY_SINKS } from "../record-escapes.js";
import type { Binding } from "../scope.js";
import { globalName } from "../values.js";

/** The methods of a list or a text that give a number, a text or a truth value, and keep nothing they are given. */
const PLAIN_RESULTS: ReadonlySet<string> = new Set([
  "indexOf",
  "lastIndexOf",
  "includes",
  "join",
  "toString",
  "trim",
  "toLowerCase",
  "toUpperCase",
  "substring",
  "substr",
  "charAt",
  "hasOwnProperty",
  "propertyIsEnumerable",
  // A list of texts.
  "split",
]);
/** The list methods whose result is read as the list itself: it, or a new one of the same elements. */
const SAME_LIST: ReadonlySet<string> = new Set(["slice", "reverse", "splice", "concat", "sort", "filter", "fill", "valueOf"]);
/** The list methods that give an element. */
const ELEMENT_RESULTS: ReadonlySet<string> = new Set(["pop", "shift", "find"]);
/** The list methods that put in what they are given. */
const FILLERS: ReadonlySet<string> = new Set(["push", "unshift", "splice", "fill"]);
/** The list methods that run a function on each element, its index and the list. */
const EACH: ReadonlySet<string> = new Set(["forEach", "map", "filter", "some", "every", "find"]);
/** The methods read as the language's own on a list, an object or a text of the script. */
const METHODS: ReadonlySet<string> = new Set([...PLAIN_RESULTS, ...SAME_LIST, ...ELEMENT_RESULTS, ...FILLERS, ...EACH]);
/** The language's functions that give a text, a number, or a list or an object made from a text, and keep nothing they are given. */
const PLAIN_FUNCTIONS: ReadonlySet<string> = new Set(["Object.keys", "JSON.parse"]);
/** The read-only functions that hand out what is in the value they are given. */
const HANDS_OUT: ReadonlySet<string> = new Set(["Object.values", "Object.entries"]);
/** The members that lead to a prototype of the language's, where a method may be replaced under any name. */
const TO_PROTOTYPE: ReadonlySet<string> = new Set(["__proto__", "constructor", "getPrototypeOf", "setPrototypeOf"]);
/** The operators that write the value itself, not a number or a text made from it. */
const GIVES_VALUE: ReadonlySet<string> = new Set(["=", "||=", "&&=", "??="]);
/** The nodes that use a value for nothing but a test, a number, a text or a step of the script, and the ones their parents read. */
const NEUTRAL: ReadonlySet<AnyNode["type"]> = new Set<AnyNode["type"]>([
  "Program",
  "ExpressionStatement",
  "BlockStatement",
  "EmptyStatement",
  "IfStatement",
  "ForStatement",
  "WhileStatement",
  "DoWhileStatement",
  "SwitchStatement",
  "SwitchCase",
  "BreakStatement",
  "ContinueStatement",
  "LabeledStatement",
  "TryStatement",
  "VariableDeclaration",
  "Literal",
  "TemplateLiteral",
  "TemplateElement",
  "UnaryExpression",
  "BinaryExpression",
  "UpdateExpression",
  "Property",
  // Read by the list, the object or the call it is in.
  "SpreadElement",
]);

/** What a function gets and gives. */
interface Call {
  readonly params: Value[];
  readonly self: Value;
  readonly result: Value;
  /** A call of it is known; without one its parameters come from code this module does not see. */
  ran?: true;
  /** It stands in an object of the script's, which is its `this`. */
  held?: true;
}

/** All that may be one value. */
interface Value {
  /** The class it has joined, when it has. */
  into?: Value;
  size: number;
  foreign?: true;
  members?: Map<string, Value>;
  elements?: Value;
  /** A key the analyzer cannot read is used: each member may be any element. */
  mixed?: true;
  call?: Call;
  /** What is foreign where this is. */
  tied?: Value[];
  /** It was read by a key the analyzer cannot read, so it may be a method of the language's. */
  taken?: true;
  /** It may be an object, a class or a function, which `concat` puts in whole, not by its elements. */
  whole?: true;
  /** The elements of the lists `concat` puts it into. */
  puts?: Value[];
}

/** Tells whether an expression may be nothing but a value of the script's own, whose method of the name is the language's. */
export function ownValues(ctx: InvocationContext & { readonly program: AnyNode }, raw = false): (receiver: AnyNode, method: string) => boolean {
  const { program, scopes, values } = ctx;
  const written = scriptWrites(ctx);
  /** The language's own prototypes may have been changed, or any variable written. */
  let unsafe = written.withs || written.evals;

  // -------------------------------------------------------------------------------------
  // The classes

  const fresh = (): Value => ({ size: 1 });
  const whole = (): Value => ({ size: 1, whole: true });
  const FOREIGN: Value = { size: 1, foreign: true };
  const find = (value: Value): Value => {
    let root = value;
    while (root.into) root = root.into;
    for (let at = value; at.into;) {
      const next = at.into;
      at.into = root;
      at = next;
    }
    return root;
  };
  /** The classes still to join; joining is done one pair at a time, never in depth. */
  const pairs: Array<[Value, Value]> = [];
  const join = (a: Value, b: Value): void => {
    pairs.push([a, b]);
    for (let pair = pairs.pop(); pair; pair = pairs.pop()) {
      let to = find(pair[0]);
      let from = find(pair[1]);
      if (to === from) continue;
      if (from.size > to.size) [to, from] = [from, to];
      from.into = to;
      to.size += from.size;
      if (from.elements) to.elements ? pairs.push([to.elements, from.elements]) : (to.elements = from.elements);
      if (from.members) {
        if (!to.members || to.members.size < from.members.size) [to.members, from.members] = [from.members, to.members];
        for (const [name, member] of from.members ?? []) {
          const known = to.members!.get(name);
          if (known) pairs.push([known, member]);
          else to.members!.set(name, member);
        }
      }
      if (from.call && to.call) {
        const [kept, lost] = from.call.params.length > to.call.params.length ? [from.call, to.call] : [to.call, from.call];
        lost.params.forEach((param, i) => pairs.push([kept.params[i]!, param]));
        pairs.push([kept.self, lost.self], [kept.result, lost.result]);
        if (lost.ran) kept.ran = true;
        if (lost.held) kept.held = true;
        to.call = kept;
      } else to.call ??= from.call;
      if (from.tied) {
        if (!to.tied || to.tied.length < from.tied.length) [to.tied, from.tied] = [from.tied, to.tied];
        for (const tied of from.tied ?? []) to.tied!.push(tied);
      }
      if (from.puts) {
        if (!to.puts || to.puts.length < from.puts.length) [to.puts, from.puts] = [from.puts, to.puts];
        for (const put of from.puts ?? []) to.puts!.push(put);
      }
      if (from.whole) to.whole = true;
      if (from.taken) to.taken = true;
      if (from.foreign) to.foreign = true;
      if (from.mixed) to.mixed = true;
      if (to.foreign) {
        // Nothing of a foreign value is told apart.
        const { members, elements, call, tied } = to;
        to.members = to.elements = to.call = to.tied = to.puts = undefined;
        for (const part of [elements, call?.self, call?.result]) if (part) pairs.push([to, part]);
        for (const parts of [members?.values(), call?.params, tied]) for (const part of parts ?? []) pairs.push([to, part]);
        continue;
      }
      if (to.mixed) mix(to);
      if (to.whole && to.puts) {
        for (const put of to.puts) pairs.push([to, put]);
        to.puts = undefined;
      }
    }
  };
  /** Makes the members of a class one with its elements: a key the analyzer cannot read is used on it. */
  const mix = (at: Value): void => {
    const { members } = at;
    at.mixed = true;
    at.members = undefined;
    at.elements ??= fresh();
    for (const member of members?.values() ?? []) pairs.push([at.elements, member]);
  };
  const expose = (value: Value): void => join(FOREIGN, value);
  const elementsOf = (value: Value): Value => {
    const at = find(value);
    return at.foreign ? at : (at.elements ??= fresh());
  };
  const memberOf = (value: Value, name: string): Value => {
    const at = find(value);
    if (at.foreign) return at;
    if (at.mixed) return elementsOf(at);
    at.members ??= new Map();
    let member = at.members.get(name);
    if (!member) at.members.set(name, (member = fresh()));
    return member;
  };
  /** Any member, by a key the analyzer cannot read. */
  const anyOf = (value: Value): Value => {
    const at = find(value);
    if (!at.foreign && !at.mixed) {
      mix(at);
      join(at, at);
    }
    return elementsOf(value);
  };
  const callOf = (value: Value, count: number): Call => {
    const at = find(value);
    if (at.foreign) return { params: Array.from({ length: count }, () => at), self: at, result: at };
    const call: Call = (at.call ??= { params: [], self: fresh(), result: fresh() });
    while (call.params.length < count) call.params.push(fresh());
    return call;
  };
  /** Makes `value` foreign where `cause` is. */
  const tie = (cause: Value, value: Value): void => {
    const at = find(cause);
    if (at.foreign) expose(value);
    else (at.tied ??= []).push(value);
  };

  const byNode = new Map<AnyNode | Binding, Value>();
  const of = (node: AnyNode | Binding): Value => {
    let value = byNode.get(node);
    if (!value) byNode.set(node, (value = fresh()));
    return value;
  };

  // -------------------------------------------------------------------------------------
  // What each node does

  /** The language's or the platform's function or class an expression names, where the script puts nothing in its place. */
  const platformName = (expr: AnyNode): string | undefined => {
    const name = globalName(unwrap(expr), scopes);
    if (name === undefined) return undefined;
    const path = stripGlobal(name).split(".");
    const [root, ...rest] = path;
    if (written.members.has(root!) || serverGlobal(root!) === undefined) return undefined;
    // A member of that name written on another object is no matter where nothing is written on this one.
    return (written.anyUnnamed || rest.some((part) => written.members.has(part))) && (written.on.has(root!) || aliased().has(root!))
      ? undefined
      : path.join(".");
  };
  /** The globals used otherwise than for a member of them, a call or a test, and all read as a member (`global.Object`). */
  let aliases: Set<string> | undefined;
  const aliased = (): ReadonlySet<string> => {
    if (aliases) return aliases;
    aliases = new Set();
    const { nodes, parents, keys } = treeNodes(program);
    nodes.forEach((node, i) => {
      const parent = nodes[parents[i]!];
      if (node.type === "MemberExpression") aliases!.add(memberNameOf(node, values) ?? "");
      if (node.type !== "Identifier" || !isVariableName(parent, keys[i]!) || scopes.resolve(node)) return;
      if (parent?.type === "BinaryExpression" || parent?.type === "UnaryExpression" || keys[i] === "callee") return;
      if (parent?.type !== "MemberExpression" || parent.object !== node) aliases!.add(node.name);
    });
    return aliases;
  };
  const isLanguage = (name: string): boolean => serverGlobal(name)?.id === "ecmascript";

  /** What a call gives a list: each argument, and each element of one that is spread. */
  const fill = (into: Value, args: ReadonlyArray<AnyNode | null>): void => {
    for (const arg of args) if (arg) join(into, arg.type === "SpreadElement" ? elementsOf(of(arg.argument)) : of(arg));
  };
  /** What `concat` puts in: the elements of a list, and a value that is none. */
  const concat = (into: Value, arg: AnyNode): void => {
    const given = arg.type === "SpreadElement" ? elementsOf(of(arg.argument)) : of(arg);
    join(into, elementsOf(given));
    join(given, { size: 1, puts: [into] });
  };
  /** Hands the arguments to code this module does not know. */
  const handOn = (args: readonly AnyNode[]): void => {
    for (const arg of args) expose(of(arg.type === "SpreadElement" ? arg.argument : arg));
  };
  /** What the script runs. */
  const callees: Value[] = [];
  /** Runs what `callee` may be on `self`. */
  const run = (callee: Value, args: readonly AnyNode[], self: Value, result: Value): void => {
    if (args.some((arg) => arg.type === "SpreadElement")) {
      // Which parameter gets which is not known.
      expose(callee);
      handOn(args);
    }
    const call = callOf(callee, args.length);
    const { params, self: own, result: returned } = call;
    call.ran = true;
    callees.push(callee);
    args.forEach((arg, i) => {
      if (arg.type !== "SpreadElement") join(params[i]!, of(arg));
    });
    join(own, self);
    join(returned, result);
  };

  /** A method of the language on a list, an object or a text of the script; where it is another's, all is handed on. */
  const runMethod = (method: string, list: Value, args: readonly AnyNode[], result: Value): void => {
    tie(list, result);
    for (const arg of args) tie(list, of(arg.type === "SpreadElement" ? arg.argument : arg));
    if (FILLERS.has(method)) fill(elementsOf(list), args);
    if (method === "concat") for (const arg of args) concat(elementsOf(list), arg);
    if (SAME_LIST.has(method)) join(result, list);
    if (ELEMENT_RESULTS.has(method)) join(result, elementsOf(list));
    if (!EACH.has(method) && method !== "sort") return;
    const [callback, on] = args;
    if (!callback) return;
    if (args.some((arg) => arg.type === "SpreadElement")) return handOn(args);
    // `rows.filter(Boolean)`: it makes a new value of the element and keeps nothing.
    if (CONVERTERS.has(platformName(callback) ?? "")) return;
    const call = callOf(of(callback), 3);
    const { params, self, result: returned } = call;
    call.ran = true;
    join(params[0]!, elementsOf(list));
    if (method === "sort") join(params[1]!, elementsOf(list));
    else join(params[2]!, list);
    join(self, on && method !== "sort" ? of(on) : FOREIGN);
    if (method === "map") join(elementsOf(result), returned);
  };

  /** A method by a key the analyzer cannot read: it may be any, and put what it is given into any value it has. */
  const runAny = (callee: MemberExpression, args: readonly AnyNode[], result: Value): void => {
    expose(of(callee.object));
    handOn(args);
    expose(result);
  };

  const readCall = (node: CallExpression): void => {
    const callee = unwrap(node.callee);
    const args = node.arguments;
    const result = of(node);
    const name = platformName(callee);
    if (name !== undefined) {
      if (name === "Class.create" && args.length === 0) return join(result, whole());
      if (name === "Array") return fill(elementsOf(result), args);
      // `Object.extendsObject(Parent, { … })`: an object with the members of both.
      if (name === "Object.extendsObject" && args.length === 2 && args.every((arg) => arg.type !== "SpreadElement")) {
        join(result, memberOf(of(args[0]!), "prototype"));
        return join(result, of(args[1]!));
      }
      if (name === "Object.values" && args.length === 1 && args[0]!.type !== "SpreadElement") return join(elementsOf(result), anyOf(of(args[0]!)));
      // A second argument may be a function that is given what is in the first (`JSON.parse(text, f)`).
      const alone = !(name.startsWith("JSON.") && runsOnJson(args));
      if (alone && (PLAIN_FUNCTIONS.has(name) || (READ_ONLY_SINKS.has(name) && !HANDS_OUT.has(name)))) return join(result, whole());
    }
    if (callee.type === "MemberExpression") {
      const method = memberNameOf(callee, values);
      if (method === undefined) return runAny(callee, args, result);
      const known = METHODS.has(method);
      if (known) runMethod(method, of(callee.object), args, result);
      if (known && !written.members.has(method)) return;
      return run(of(callee), args, of(callee.object), result);
    }
    // A function run by itself has the global object as its `this`.
    run(of(callee), args, FOREIGN, result);
  };

  const readNew = (node: NewExpression): void => {
    const name = platformName(node.callee);
    const made = of(node);
    if (name === "Array") return fill(elementsOf(made), node.arguments);
    join(made, whole());
    if (name === "Object" && node.arguments.length === 0) return;
    const maker = of(node.callee);
    const callee = unwrap(node.callee);
    if (callee.type === "MemberExpression" && memberNameOf(callee, values) === undefined) return runAny(callee, node.arguments, made);
    join(made, memberOf(maker, "prototype"));
    run(maker, node.arguments, made, made);
    // A class of `Class.create()` runs the `initialize` of its prototype.
    if (written.members.has("initialize")) run(memberOf(made, "initialize"), node.arguments, made, fresh());
  };

  /** The objects written by a key the analyzer cannot read. */
  const open: Value[] = [];
  /** A member written so may be a method, which the object then holds under any name. */
  const writeAny = (object: Value, value: Value): void => {
    join(anyOf(object), value);
    tie(value, object);
    open.push(object);
  };

  /** The members of each name the script writes, where they are used, and the ones it writes on a prototype. */
  const byName = new Map<string, Value[]>();
  const onPrototype: Array<[Value, string]> = [];

  /** A text, a number or JSON made of an object runs its method of such a name on it. */
  const converts = (name: string, method: Value, object: Value): void => {
    if (CONVERTS.includes(name)) run(method, [], object, fresh());
  };

  const readMember = (node: MemberExpression, called: boolean, target: boolean): void => {
    const object = of(node.object);
    const name = memberNameOf(node, values);
    if (node.object.type === "Super" || node.property.type === "PrivateIdentifier") return expose(of(node));
    if (name === undefined) {
      if (target) return writeAny(object, of(node));
      join(anyOf(object), { size: 1, taken: true });
      return join(of(node), anyOf(object));
    }
    if (target) converts(name, of(node), object);
    if (/^\d+$/.test(name)) return join(of(node), elementsOf(object));
    if (written.members.has(name)) {
      const reads = byName.get(name);
      if (reads) reads.push(of(node));
      else byName.set(name, [of(node)]);
      const from = unwrap(node.object);
      if (target && from.type === "MemberExpression" && memberNameOf(from, values) === "prototype") onPrototype.push([object, name]);
    }
    if (name === "prototype" || (written.members.has(name) && name !== "__proto__")) return join(of(node), memberOf(object, name));
    if (name === "length") return tie(object, of(node));
    if (called && METHODS.has(name)) return;
    // A member the script never writes: the language's, or other code's.
    if (TO_PROTOTYPE.has(name)) unsafe = true;
    // A function's own list of what it was given.
    if (name === "arguments") expose(object);
    expose(of(node));
  };

  const keyOf = (node: Property): string | undefined =>
    node.computed ? values.stringOf(node.key) : node.key.type === "Identifier" ? node.key.name : String((node.key as { value?: unknown }).value);

  const readFunction = (node: FunctionNode): void => {
    const value = of(node);
    join(value, whole());
    if (node.type !== "ArrowFunctionExpression" && node.id) join(value, bindingOf(node.id));
    if (node.async || node.generator) return expose(value);
    const { params } = callOf(value, node.params.length);
    node.params.forEach((param, i) => {
      const target = param.type === "AssignmentPattern" ? param.left : param;
      if (target.type === "Identifier") {
        join(params[i]!, bindingOf(target));
        if (param.type === "AssignmentPattern") join(params[i]!, of(param.right));
      } else {
        // The names in a pattern are foreign by their own nodes (`ObjectPattern`, `ArrayPattern`).
        if (param.type === "AssignmentPattern") expose(of(param.right));
        // A rest parameter takes every argument from here on.
        expose(param.type === "RestElement" ? value : params[i]!);
      }
    });
    if (node.type === "ArrowFunctionExpression" && node.body.type !== "BlockStatement") join(callOf(value, 0).result, of(node.body));
  };
  const bindingOf = (id: AnyNode): Value => {
    const binding = id.type === "Identifier" ? scopes.resolve(id) : undefined;
    // A name the script never declares may have a value before the script writes it.
    return !binding || binding.kind === "implicit" ? FOREIGN : of(binding);
  };

  const readScript = (): void => {
    const tree = treeNodes(program);
    /** The function whose `return` each node's is, and the one whose `this`. */
    const functions: Array<FunctionNode | undefined> = [];
    const owners: Array<FunctionNode | undefined> = [];
    tree.nodes.forEach((node, i) => {
      const parent = tree.nodes[tree.parents[i]!];
      const key = tree.keys[i]!;
      const outer = functions[tree.parents[i]!];
      const owner = owners[tree.parents[i]!];
      functions.push(isFunction(node) ? node : outer);
      owners.push(isFunction(node) && node.type !== "ArrowFunctionExpression" ? node : owner);
      if (NEUTRAL.has(node.type)) return;
      switch (node.type) {
        case "Identifier": {
          if (!isVariableName(parent, key)) return;
          if (node.name === "arguments" && !scopes.resolve(node)) {
            // It writes and hands on every parameter.
            if (owner) expose(of(owner));
            return expose(of(node));
          }
          if (node.name === "undefined" && !scopes.resolve(node)) return;
          return join(of(node), bindingOf(node));
        }
        case "ThisExpression":
          return join(of(node), owner ? callOf(of(owner), 0).self : FOREIGN);
        case "FunctionDeclaration":
        case "FunctionExpression":
        case "ArrowFunctionExpression":
          return readFunction(node);
        case "ReturnStatement":
          if (outer && node.argument) join(callOf(of(outer), 0).result, of(node.argument));
          return;
        case "ParenthesizedExpression":
        case "ChainExpression":
          return join(of(node), of(node.expression));
        case "SequenceExpression":
          return join(of(node), of(node.expressions[node.expressions.length - 1]!));
        case "ConditionalExpression":
          join(of(node), of(node.consequent));
          return join(of(node), of(node.alternate));
        case "LogicalExpression":
          join(of(node), of(node.left));
          return join(of(node), of(node.right));
        case "ArrayExpression":
          return fill(elementsOf(of(node)), node.elements);
        case "ObjectExpression":
          join(of(node), whole());
          for (const property of node.properties) {
            if (property.type === "SpreadElement") {
              join(of(node), of(property.argument));
              continue;
            }
            const name = keyOf(property);
            const value = of(property.value);
            // A getter or a setter gives what it likes; `__proto__` gives another's members.
            if (property.kind !== "init" || name === "__proto__") {
              expose(value);
              expose(name === undefined || name === "__proto__" ? of(node) : memberOf(of(node), name));
            } else if (name === undefined) {
              writeAny(of(node), value);
            } else join(/^\d+$/.test(name) ? elementsOf(of(node)) : memberOf(of(node), name), value);
            if (name !== undefined) converts(name, value, of(node));
            hold(property.value, of(node));
          }
          return;
        case "VariableDeclarator":
          if (node.id.type !== "Identifier") {
            if (node.init) expose(of(node.init));
          } else if (node.init) join(bindingOf(node.id), of(node.init));
          return;
        case "AssignmentExpression":
          if (node.left.type === "ArrayPattern" || node.left.type === "ObjectPattern") {
            expose(of(node.right));
            return expose(of(node));
          }
          if (!GIVES_VALUE.has(node.operator)) return;
          join(of(node.left), of(node.right));
          if (node.left.type === "MemberExpression") hold(node.right, of(node.left.object));
          return join(of(node), of(node.right));
        // Whatever a pattern writes is not followed; its default is handed on.
        case "ArrayPattern":
          for (const element of node.elements) if (element) expose(targetOf(element));
          return;
        case "ObjectPattern":
          for (const property of node.properties) expose(targetOf(property.type === "Property" ? property.value : property));
          return;
        case "AssignmentPattern":
          if (parent && isFunction(parent)) return;
          expose(of(node.right));
          return expose(targetOf(node.left));
        case "RestElement":
          return expose(targetOf(node.argument));
        case "ForInStatement":
          // It writes a text; a pattern's names are foreign by their own nodes.
          return;
        case "ForOfStatement": {
          const left = node.left.type === "VariableDeclaration" ? node.left.declarations[0]!.id : node.left;
          if (node.await || (left.type !== "Identifier" && left.type !== "MemberExpression")) return expose(of(node.right));
          return join(targetOf(left), elementsOf(of(node.right)));
        }
        case "MemberExpression":
          if (written.withs) return expose(of(node));
          noteLanguage(node, parent);
          return readMember(node, isCallee(i), isTarget(i));
        case "CallExpression":
          return readCall(node);
        case "NewExpression":
          return readNew(node);
        case "CatchClause":
          if (node.param) expose(targetOf(node.param));
          return;
        case "TaggedTemplateExpression":
          expose(of(node.tag));
          // It is the tag's `this`.
          if (node.tag.type === "MemberExpression") expose(of(node.tag.object));
          expose(of(node));
          return handOn(node.quasi.expressions);
        case "MetaProperty":
          // `new.target` is the function itself.
          if (owner) expose(of(owner));
          return expose(of(node));
        default:
          // Not known: it hands on each value in it, and gives a foreign one.
          expose(of(node));
          if ("id" in node && node.id) expose(targetOf(node.id));
          foreignParents.add(i);
      }
    });
    tree.parents.forEach((at, i) => {
      if (foreignParents.has(at) && !NEUTRAL.has(tree.nodes[i]!.type)) expose(of(tree.nodes[i]!));
    });
  };
  /** The nodes with no case, whose children are handed on. */
  const foreignParents = new Set<number>();
  /** What an assignment writes: a variable, or a member. */
  const targetOf = (node: AnyNode): Value => (node.type === "Identifier" ? bindingOf(node) : of(node));
  /** True for what an assignment, a loop or a pattern writes. */
  const isTarget = (index: number): boolean => {
    const { types, parents, keys } = treeNodes(program);
    const at = parents[index]!;
    const type = types[at];
    if (type === "Property") return keys[index] === "value" && types[parents[at]!] === "ObjectPattern";
    if (type === "ArrayPattern" || type === "RestElement") return true;
    return (
      keys[index] === "left" && (type === "AssignmentExpression" || type === "AssignmentPattern" || type === "ForInStatement" || type === "ForOfStatement")
    );
  };
  /** True for a member that is called where it stands, in parentheses or not. */
  const isCallee = (index: number): boolean => {
    const { nodes, parents, keys } = treeNodes(program);
    let at = index;
    while (nodes[parents[at]!]?.type === "ParenthesizedExpression" || nodes[parents[at]!]?.type === "ChainExpression") at = parents[at]!;
    return nodes[parents[at]!]?.type === "CallExpression" && keys[at] === "callee";
  };
  /** A prototype of the language's used for more than one of its members may be changed under any name. */
  const noteLanguage = (node: MemberExpression, parent: AnyNode | undefined): void => {
    if (memberNameOf(node, values) !== "prototype") return;
    const owner = globalName(unwrap(node.object), scopes);
    if (owner === undefined || !isLanguage(stripGlobal(owner))) return;
    const name = parent?.type === "MemberExpression" && parent.object === node ? memberNameOf(parent, values) : undefined;
    // An index there is an element of every list.
    if (name === undefined || /^\d+$/.test(name)) unsafe = true;
  };

  /** Puts a function written in place into the object it stands in. */
  const hold = (fn: AnyNode, object: Value): void => {
    if (!isFunction(fn) || fn.type === "ArrowFunctionExpression") return;
    const call = callOf(of(fn), 0);
    call.held = true;
    join(call.self, object);
  };
  /** What only the whole script tells. */
  const settle = (): void => {
    for (const callee of callees) if (find(callee).taken) expose(callee);
    for (const object of open) if (find(elementsOf(object)).call) expose(object);
    for (const node of treeNodes(program).nodes) {
      const call = isFunction(node) ? find(of(node)).call : undefined;
      if (!call || call.ran) continue;
      call.ran = true;
      call.params.forEach(expose);
      if (!call.held) expose(call.self);
    }
    // A member put on a prototype of the language's, or of other code's, is one of any value.
    for (const name of new Set(onPrototype.filter(([object]) => find(object).foreign).map(([, name]) => name))) byName.get(name)?.forEach(expose);
    // The wrapper runs the script as the body of a function; posted without it, its outer variables are the global
    // object's, which any code writes.
    if (raw) for (const binding of scopes.program.bindings.values()) expose(of(binding));
  };

  readScript();
  settle();
  return (receiver, method) => !unsafe && !written.members.has(method) && !find(of(unwrap(receiver))).foreign;
}
