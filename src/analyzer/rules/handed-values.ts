// The values that code the analyzer does not see hands the script (FIX-111), for the never list's
// judgement of a method chosen at run time (never.ts): `u[m](name, v)` may save a preference when
// `u` may be a GlideUser, and a script include may have handed the script one without the script
// ever naming it. Pure: no I/O.
//
// A value is handed when it comes from a call of, or a member of, a global the script does not
// declare and the caller does not know (`kgLib()`, `kgLib.owner()`, `kgLib.owner`), or from a method
// of an object made by such a class (`new KgLib().owner()`), or when such code gets a function of the
// script, for its parameters (`kgLib.each(function (owner) { … })`). The object itself is not: a method
// of it is that code's own. What is handed stays so through the script's variables, parameters, returns,
// the arrays and objects it is put in, and the members and method results read from it. Where it
// goes through `arguments`, `.call` or `.apply` of a function of the script, another name of the global
// (`var get = kgLib; get()`) or an object it is put in under another name later, is not followed.
//
// Each expression that gives a variable or a function a value is read once, and each variable or
// function is marked once, so the cost is linear in the script.

import type { AnyNode } from "../../../vendor/acorn/acorn.mjs";
import { isFunction, staticPropertyName, unwrap } from "../ast.js";
import type { Binding, ScopeAnalysis } from "../scope.js";

/** Where the script gives its variables and functions their values, as a walk of it found them. */
export interface GivenValues {
  /** The calls and tags: the callee, with what each parameter gets, in order. */
  readonly calls: ReadonlyArray<{ readonly callee: AnyNode; readonly args: readonly AnyNode[] }>;
  /** The values a function returns. */
  readonly returns: ReadonlyArray<{ readonly fn: AnyNode; readonly value: AnyNode }>;
  /** The values put into a member of an object, and the object. */
  readonly stored: ReadonlyArray<{ readonly object: AnyNode; readonly value: AnyNode }>;
  /** The defaults of parameters and patterns. */
  readonly defaults: ReadonlyArray<{ readonly left: AnyNode; readonly right: AnyNode }>;
}

export interface HandedOptions {
  /** The functions of the script a callee may be; none when it may be another. */
  functionsOf(callee: AnyNode): readonly AnyNode[];
  /** The values an expression may be, through `a || b`, `c ? a : b`, `(x, a)` and `a = b`. */
  rootsOf(expr: AnyNode): readonly AnyNode[];
  /** True for a global whose code the analyzer does not know. */
  isUnseen(name: string): boolean;
  /** True for a member of a known object whose name the analyzer cannot tell (`gs[m]`): its result may be any. */
  isUnread(member: AnyNode): boolean;
}

/** A variable (a function's name too: for what it returns), a function for what it returns, or a place of a function's arguments. */
type Holder = Binding | AnyNode | { readonly argument: number };

/** The place of an argument whose position is not known. */
const ANY = -1;

/** The object a chain of members and calls starts at, and whether the chain has any. */
function startOf(expr: AnyNode): { start: AnyNode; steps: AnyNode[] } {
  const steps: AnyNode[] = [];
  let node = unwrap(expr);
  for (;;) {
    if (node.type === "MemberExpression") {
      steps.push(node);
      node = unwrap(node.object);
    } else if (node.type === "CallExpression") {
      steps.push(node);
      node = unwrap(node.callee);
    } else if (node.type === "TaggedTemplateExpression") {
      steps.push(node);
      node = unwrap(node.tag);
    } else return { start: node, steps };
  }
}

/** A test of an expression: true when its value may be one that code the analyzer does not see hands the script. */
export function handedValues(scopes: ScopeAnalysis, given: GivenValues, options: HandedOptions): (expr: AnyNode) => boolean {
  /** What an expression's value comes from: unseen code, or one of these holders. */
  const sourcesOf = (expr: AnyNode): { unseen: boolean; holders: Holder[] } => {
    const holders: Holder[] = [];
    let unseen = false;
    const stack: AnyNode[] = [expr];
    while (stack.length > 0) {
      for (const root of options.rootsOf(stack.pop()!)) {
        if (root.type === "ArrayExpression") {
          for (const element of root.elements) if (element) stack.push(element.type === "SpreadElement" ? element.argument : element);
          continue;
        }
        if (root.type === "ObjectExpression") {
          for (const property of root.properties) stack.push(property.type === "SpreadElement" ? property.argument : property.value);
          continue;
        }
        const { start, steps } = startOf(root);
        if (steps.some(options.isUnread)) unseen = true;
        if (start.type === "Identifier") {
          const binding = scopes.resolve(start);
          if (!binding) unseen ||= isUnseenStart(start.name, steps);
          else {
            holders.push(binding);
            // A method of an object an unseen class made; the object's own methods are that code's.
            if (steps.length > 0) unseen ||= holdsUnseenObject(binding);
          }
        } else if (isFunction(start)) holders.push(start);
        else if (start.type === "NewExpression") unseen ||= steps.length > 0 && isUnseenObject(start);
        else if (steps.length > 0) stack.push(start);
      }
    }
    return { unseen, holders };
  };
  /** True for a chain of members and calls that starts at an unseen global, `global.kgLib()` too. */
  const isUnseenStart = (name: string, steps: readonly AnyNode[]): boolean => {
    if (name !== "global" && name !== "globalThis") return steps.length > 0 && options.isUnseen(name);
    const first = steps[steps.length - 1];
    const member = first?.type === "MemberExpression" ? staticPropertyName(first) : undefined;
    return steps.length > 1 && (member === undefined || options.isUnseen(member));
  };
  const isUnseenObject = (expr: AnyNode): boolean => {
    if (expr.type !== "NewExpression") return false;
    const { start, steps } = startOf(expr.callee);
    // The class itself is the chain's end: one step more than its name.
    return start.type === "Identifier" && !scopes.resolve(start) && isUnseenStart(start.name, [expr, ...steps]);
  };

  const unseenObjects = new Map<Binding, boolean>();
  const holdsUnseenObject = (binding: Binding): boolean => {
    let answer = unseenObjects.get(binding);
    if (answer === undefined) {
      answer = binding.definitions.some((d) => d.value !== undefined && options.rootsOf(d.value).some(isUnseenObject));
      unseenObjects.set(binding, answer);
    }
    return answer;
  };

  const held = new Set<Holder>();
  const queue: Holder[] = [];
  const flows = new Map<Holder, Holder[]>();
  const hold = (holder: Holder): void => {
    if (held.has(holder)) return;
    held.add(holder);
    queue.push(holder);
  };
  const flow = (from: Holder, to: Holder): void => {
    const list = flows.get(from);
    if (list) list.push(to);
    else flows.set(from, [to]);
  };
  const note = (value: AnyNode, to: Holder): void => {
    const { unseen, holders } = sourcesOf(value);
    if (unseen) hold(to);
    for (const holder of holders) flow(holder, to);
  };

  /** A value put into a member of an object, or given to a method of it: the variable at its start holds it. */
  const putInto = (object: AnyNode, value: AnyNode): void => {
    const { start } = startOf(object);
    const binding = start.type === "Identifier" ? scopes.resolve(start) : undefined;
    if (binding) note(value, binding);
  };

  /** The variables of each function's parameters, in patterns and rests too. */
  const params = new Map<AnyNode, Binding[]>();
  for (const binding of scopes.bindings) {
    for (const { kind, node, value } of binding.definitions) {
      if (value) note(value, binding);
      else if (kind === "function") flow(node, binding);
      else if (kind === "pattern" && node.type === "VariableDeclarator" && node.init) note(node.init, binding);
      else if (kind === "pattern" && node.type === "AssignmentExpression") note(node.right, binding);
      else if (kind === "iterate" && (node.type === "ForOfStatement" || node.type === "ForInStatement")) note(node.right, binding);
      else if (kind === "param") {
        const list = params.get(node);
        if (list) list.push(binding);
        else params.set(node, [binding]);
      }
    }
  }
  /** The variables the argument at `index` may reach: the parameter's own, or every one a pattern or a rest there holds. */
  const paramsAt = (fn: AnyNode, index: number): readonly Binding[] => {
    if (!isFunction(fn)) return [];
    const last = fn.params[fn.params.length - 1];
    const param = fn.params[index] ?? (last?.type === "RestElement" ? last : undefined);
    return param ? (params.get(fn) ?? []).filter(({ declarations }) => declarations.some((id) => id.start >= param.start && id.end <= param.end)) : [];
  };
  /** The place of an argument of a function, by its name or where it is written: each is tied to the parameters once, however often it is called. */
  const places = new Map<Holder, Map<number, Holder>>();
  const placeOf = (callee: AnyNode, index: number): Holder | undefined => {
    const node = unwrap(callee);
    const key = node.type === "Identifier" ? scopes.resolve(node) : isFunction(node) ? node : undefined;
    if (!key) return undefined;
    let known = places.get(key);
    if (!known) places.set(key, (known = new Map()));
    let place = known.get(index);
    if (!place) {
      known.set(index, (place = { argument: index }));
      for (const fn of options.functionsOf(node)) for (const param of index === ANY ? (params.get(fn) ?? []) : paramsAt(fn, index)) flow(place, param);
    }
    return place;
  };
  for (const { callee, args } of given.calls) {
    const target = unwrap(callee);
    let spread = false;
    args.forEach((arg, index) => {
      // After a spread, an argument may stand anywhere.
      spread ||= arg.type === "SpreadElement";
      const value = arg.type === "SpreadElement" ? arg.argument : arg;
      const place = placeOf(target, spread ? ANY : index);
      if (place) note(value, place);
      // `list.forEach(function (u) { … })`: the callback gets what the list holds, and what unseen code
      // gives it (`kgLib.each(function (u) { … })`); `list.push(u)`: the list holds it.
      const callback = placeOf(value, ANY);
      if (callback && target.type === "MemberExpression") note(target, callback);
      else if (callback && target.type === "Identifier" && !scopes.resolve(target) && options.isUnseen(target.name)) hold(callback);
      if (target.type !== "MemberExpression") return;
      putInto(target.object, value);
    });
  }
  for (const { fn, value } of given.returns) note(value, fn);
  for (const { left, right } of given.defaults) {
    const binding = left.type === "Identifier" ? scopes.resolve(left) : undefined;
    if (binding) note(right, binding);
  }
  for (const { object, value } of given.stored) putInto(object, value);
  while (queue.length > 0) (flows.get(queue.pop()!) ?? []).forEach(hold);

  return (expr) => {
    const { unseen, holders } = sourcesOf(expr);
    return unseen || holders.some((holder) => held.has(holder));
  };
}
