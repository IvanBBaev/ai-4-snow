// The calls of the script's own functions, for CORR-UPDATE-UNLOADED (FIX-252): where a value given to
// a call goes, which functions a function may run again before it returns, and which may unload a
// record they get in a way no parameter shows. Pure: no I/O.
//
// A function is reached through what holds it: a variable, a function's own name, a property's name
// (on any object: `Helper.reset(gr)`), a class (its constructor; `initialize` for one Class.create()
// makes), or the place it is written in. One pass over the script gives each holder its functions and
// the holders it is written with (`var f = reset`), each call its holder, and each function the holders
// it names. A value given to a call goes to a place, the holder's argument at an index, and from there
// to a parameter of each function the holder may hold, or it is `lost`: behind a spread, a rest
// parameter, a pattern or a `.bind` with arguments, inside a list or an object, as `this`.
//
// A holder has at most MAX_ARGUMENTS + 2 places, each made once however many calls and arguments
// there are (the arguments past MAX_ARGUMENTS share one), so the places are linear in the script.
//
// What no holder shows is read as a class: a function that a parameter, another function's result or
// a list's element runs may be any function the script gives to its own calls, returns or puts in a
// list; and code the analyzer does not see may run each function it is given on the call's other
// values. Those runs count only as possible unloads: a write on what they are given is not judged
// through them.
//
// Naming a function counts as running it there (`ids.forEach(save)`, `later(save)`): fail closed.

import type { AnyNode, Property } from "../../../vendor/acorn/acorn.mjs";
import { childrenOf, isFunction, isVariableName, unwrap, type FunctionNode } from "../ast.js";
import { memberNameOf } from "../invocations.js";
import type { Binding, ScopeAnalysis } from "../scope.js";
import type { Values } from "../values.js";

/** What may hold functions of the script. */
interface Holder {
  readonly fns: FunctionNode[];
  /** The holders it is written with. */
  readonly also: Holder[];
  /** The holders it is written with in a way that hides which argument is which: a `.bind` with arguments. */
  readonly lost: Holder[];
  /** What else it may hold, as bits: LOOSE_ARGUED, LOOSE_KEPT, and the same behind such a `.bind`. */
  loose: number;
  readonly places: Map<number, Place>;
}

/** An argument of the calls of a holder. */
export interface Place {
  /** The parameters it reaches. */
  readonly params: Binding[];
  /** The functions it reaches without a parameter that shows it. */
  readonly lost: FunctionNode[];
  /** The places of the holders this one is written with. */
  readonly also: Place[];
  /** The values the calls give it. */
  readonly given: Array<{ readonly call: AnyNode; readonly value: AnyNode }>;
}

export interface OwnCalls {
  /**
   * The places `value` goes to: an argument of the call, or a part of one (in a list or an object
   * written there), or the list whose method the call runs, which are lost. Undefined when the call
   * runs no function of the script. `bound`: `.bind` keeps it for a later call. `seen`: the analyzer
   * sees which functions the call runs.
   */
  placesOf(call: AnyNode, value: AnyNode): { readonly places: readonly Place[]; readonly bound: boolean; readonly seen: boolean } | undefined;
  /** Every place the script's calls give a value to. */
  readonly places: readonly Place[];
  /** Where `fn` names a function through which `fn` may run again, by position. */
  reentries(fn: AnyNode): readonly AnyNode[];
  /** Whether `fn`, or a function it may run, calls an unloading method on a value the analyzer cannot type. */
  unloadsUntyped(fn: AnyNode): boolean;
  /** The functions `fn` may run, itself too; undefined past `most` steps. */
  runs(fn: AnyNode, most: number): ReadonlySet<AnyNode> | undefined;
}

export interface OwnCallsOptions {
  readonly program: AnyNode;
  readonly scopes: ScopeAnalysis;
  readonly values: Values;
  /** Methods that may unload a record. */
  readonly unloads: ReadonlySet<string>;
}

/** The index of a value that reaches a function in no position the analyzer can tell. */
const LOST = -1;
/** The arguments of a call told apart by position; the ones past it share one place (fail closed). */
export const MAX_ARGUMENTS = 16;

/** Any function the script gives to its own calls. */
const LOOSE_ARGUED = 1;
/** Any function the script returns or puts in a list. */
const LOOSE_KEPT = 2;
/** How far left the same two are where a `.bind` hides the arguments' positions. */
const BEHIND = 2;
const LOOSE_BEHIND = (LOOSE_ARGUED | LOOSE_KEPT) << BEHIND;
const hidden = (loose: number): number => ((loose << BEHIND) | loose) & LOOSE_BEHIND;

/** The array methods, and the like, that put a function given to them in a list. */
const KEEPERS: ReadonlySet<string> = new Set(["push", "unshift", "splice", "concat", "add", "set"]);

/**
 * The values an expression may be, through `(x, a)`, `c ? a : b`, `a || b` and `x = a`; with `names`,
 * `x = a` is `x`, whose own write gives it `a` (so a chain of assignments is read once).
 */
export function leavesOf(expr: AnyNode, names = false): AnyNode[] {
  const out: AnyNode[] = [];
  const stack: AnyNode[] = [expr];
  while (stack.length > 0) {
    const e = unwrap(stack.pop()!);
    if (e.type === "SequenceExpression") stack.push(e.expressions[e.expressions.length - 1]!);
    else if (e.type === "ConditionalExpression") stack.push(e.alternate, e.consequent);
    else if (e.type === "LogicalExpression") stack.push(e.right, e.left);
    else if (e.type === "AssignmentExpression" && (e.operator === "=" || e.operator === "||=" || e.operator === "&&=" || e.operator === "??=")) {
      if (names && e.left.type === "Identifier") {
        out.push(e.left);
        continue;
      }
      stack.push(e.right);
      if (e.operator !== "=") stack.push(e.left);
    } else out.push(e);
  }
  return out;
}

export function ownCalls({ program, scopes, values, unloads }: OwnCallsOptions): OwnCalls {
  const newHolder = (): Holder => ({ fns: [], also: [], lost: [], loose: 0, places: new Map() });
  const byBinding = new Map<Binding, Holder>();
  const byName = new Map<string, Holder>();
  const inline = new Map<AnyNode, Holder>();
  /** Every function a property holds: what a member by a name the analyzer cannot read may be. */
  const anyMember = newHolder();
  /** What LOOSE_ARGUED and LOOSE_KEPT stand for. */
  const argued = newHolder();
  const kept = newHolder();
  const of = <K>(map: Map<K, Holder>, key: K): Holder => {
    let holder = map.get(key);
    if (!holder) map.set(key, (holder = newHolder()));
    return holder;
  };

  const RUNNERS: ReadonlySet<string> = new Set(["call", "apply", "bind"]);
  /** True where a member may be the script's own function: its object is no value of a known platform type. */
  const mayBeOwn = (object: AnyNode): boolean => values.valueOf(object).every((v) => v.kind === "Unknown" || v.kind === "Plain");
  const itself = (fn: FunctionNode): Holder => {
    const holder = of(inline, fn);
    if (holder.fns.length === 0) holder.fns.push(fn);
    return holder;
  };
  /** `Class.create()`: a class whose constructor runs `initialize`. */
  const makesClass = (e: AnyNode): boolean => {
    const callee = e.type === "CallExpression" ? unwrap(e.callee) : undefined;
    if (callee?.type !== "MemberExpression" || memberNameOf(callee, values) !== "create") return false;
    const object = unwrap(callee.object);
    if (object.type === "MemberExpression") return memberNameOf(object, values) === "Class";
    return object.type === "Identifier" && object.name === "Class" && !scopes.resolve(object);
  };
  /** A class: its constructor, else the class it extends. */
  const classOf = (cls: AnyNode & { type: "ClassExpression" | "ClassDeclaration" }): Holder => {
    let holder = inline.get(cls);
    if (holder) return holder;
    inline.set(cls, (holder = newHolder()));
    const own = cls.body.body.find((m) => m.type === "MethodDefinition" && m.kind === "constructor");
    if (own?.type === "MethodDefinition" && isFunction(own.value)) holder.fns.push(own.value);
    else if (cls.superClass) connect(holder, cls.superClass);
    return holder;
  };
  /** Links a holder with what a value may hold; `behind`: by a `.bind` that hides the positions. */
  const connect = (holder: Holder, value: AnyNode, behind = false): void => {
    const stack: Array<{ leaf: AnyNode; behind: boolean }> = leavesOf(value, true).map((leaf) => ({ leaf, behind }));
    for (let at = stack.pop(); at; at = stack.pop()) {
      const { leaf } = at;
      const to = at.behind ? holder.lost : holder.also;
      const loosen = (loose: number): void => {
        holder.loose |= at!.behind ? hidden(loose) : loose;
      };
      if (isFunction(leaf)) to.push(itself(leaf));
      else if (leaf.type === "ClassExpression") to.push(classOf(leaf));
      else if (leaf.type === "Identifier") {
        const binding = scopes.resolve(leaf);
        if (binding) to.push(of(byBinding, binding));
      } else if (leaf.type === "MemberExpression") {
        if (!mayBeOwn(leaf.object)) continue;
        const name = memberNameOf(leaf, values);
        if (name === undefined || /^\d+$/.test(name)) loosen(LOOSE_KEPT);
        to.push(name === undefined ? anyMember : of(byName, name));
      } else if (leaf.type === "CallExpression") {
        const callee = unwrap(leaf.callee);
        if (callee.type === "MemberExpression" && memberNameOf(callee, values) === "bind") {
          // `save.bind(null)` is `save`; with arguments of its own, a later call's come after them.
          const hides = at.behind || leaf.arguments.length > 1 || leaf.arguments[0]?.type === "SpreadElement";
          for (const inner of leavesOf(callee.object, true)) stack.push({ leaf: inner, behind: hides });
        } else if (makesClass(leaf)) to.push(of(byName, "initialize"));
        else loosen(LOOSE_KEPT);
      }
    }
  };

  /** The variables written with Class.create(), and what their prototypes give them as `initialize`. */
  const created = new Map<Binding, Holder[]>();
  for (const binding of scopes.bindings) {
    for (const d of binding.definitions) {
      const holder = of(byBinding, binding);
      if (d.kind === "function" && isFunction(d.node)) holder.fns.push(d.node);
      else if (d.node.type === "ClassDeclaration" || d.node.type === "ClassExpression") holder.also.push(classOf(d.node));
      else if (d.value && makesClass(unwrap(d.value))) created.set(binding, []);
      else if (d.value) connect(holder, d.value);
      else if (d.kind === "param") holder.loose |= LOOSE_ARGUED | LOOSE_KEPT;
      else if (d.kind === "pattern" || d.kind === "iterate") {
        holder.loose |= LOOSE_KEPT;
        holder.also.push(anyMember);
      }
    }
  }

  /** What a function names, and where: the edges of the call graph. */
  const named = new Map<AnyNode, Array<{ at: AnyNode; to: Holder }>>();
  const untyped = new Set<AnyNode>();
  const readsArguments = new Set<AnyNode>();
  const calls: Array<{ call: AnyNode; callee: AnyNode; args: readonly AnyNode[]; fn: AnyNode }> = [];
  const put = (name: string | undefined, value: AnyNode): void => connect(name === undefined ? anyMember : of(byName, name), value);
  const keyOf = (node: { computed?: boolean; key: AnyNode }): string | undefined =>
    node.computed ? values.stringOf(node.key) : node.key.type === "Identifier" ? node.key.name : String((node.key as { value?: unknown }).value);

  /** Notes the `initialize` that a prototype gives a class of Class.create(): an object's own, else the one of a class it is made from. */
  const notePrototype = (left: AnyNode & { type: "MemberExpression" }, value: AnyNode): void => {
    const name = memberNameOf(left, values);
    const inner = unwrap(left.object);
    const target =
      name === "prototype"
        ? inner
        : name === "initialize" && inner.type === "MemberExpression" && memberNameOf(inner, values) === "prototype"
          ? unwrap(inner.object)
          : undefined;
    const binding = target?.type === "Identifier" ? scopes.resolve(target) : undefined;
    const found = binding && created.get(binding);
    if (!found) return;
    const holder = newHolder();
    found.push(holder);
    if (name === "initialize") return connect(holder, value);
    const given = unwrap(value);
    // `Object.extendsObject(Parent, { … })`
    const parts: readonly AnyNode[] = given.type === "CallExpression" ? given.arguments : [given];
    const own = parts.flatMap((part) => (part.type === "ObjectExpression" ? part.properties : []));
    const initialize = own.find((p) => p.type === "Property" && keyOf(p) === "initialize");
    if (initialize?.type === "Property") return connect(holder, initialize.value);
    for (const part of parts) {
      const parent = part.type === "NewExpression" ? part.callee : part;
      if (parent.type === "Identifier" || parent.type === "MemberExpression") connect(holder, parent);
    }
    // One the analyzer cannot read may be any.
    if (own.some((p) => p.type !== "Property" || keyOf(p) === undefined)) holder.also.push(of(byName, "initialize"));
  };

  const stack: Array<{ node: AnyNode; parent: AnyNode | undefined; key: string; fn: AnyNode; own: AnyNode; base: AnyNode | undefined }> = [
    { node: program, parent: undefined, key: "", fn: program, own: program, base: undefined },
  ];
  while (stack.length > 0) {
    const { node, parent, key, fn, own, base } = stack.pop()!;
    const mention = (to: Holder): void => {
      const list = named.get(fn);
      if (list) list.push({ at: node, to });
      else named.set(fn, [{ at: node, to }]);
    };
    let inner = fn;
    let innerOwn = own;
    let innerBase = base;
    switch (node.type) {
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        if (node.type !== "FunctionDeclaration") mention(itself(node));
        inner = node;
        // An arrow function has no `arguments` of its own.
        if (node.type !== "ArrowFunctionExpression") innerOwn = node;
        else if (node.body.type !== "BlockStatement") connect(kept, node.body);
        break;
      case "ClassDeclaration":
      case "ClassExpression":
        innerBase = node.superClass ?? undefined;
        break;
      case "ReturnStatement":
        if (node.argument) connect(kept, node.argument);
        break;
      case "ArrayExpression":
        for (const element of node.elements) if (element && element.type !== "SpreadElement") connect(kept, element);
        break;
      case "Identifier": {
        if (!isVariableName(parent, key)) break;
        const binding = scopes.resolve(node);
        if (!binding) {
          if (node.name === "arguments") readsArguments.add(own);
          break;
        }
        const written = (key === "id" && parent?.type === "VariableDeclarator") || (key === "left" && parent?.type === "AssignmentExpression");
        const holder = written || (parent && isFunction(parent) && key !== "body") ? undefined : byBinding.get(binding);
        if (holder) mention(holder);
        break;
      }
      case "MemberExpression": {
        const name = memberNameOf(node, values);
        if (name === "callee" && node.object.type === "Identifier" && node.object.name === "arguments") {
          if (isFunction(own)) mention(itself(own));
          break;
        }
        const written = key === "left" && parent?.type === "AssignmentExpression";
        const run = (key === "callee" && parent?.type === "CallExpression") || (key === "tag" && parent?.type === "TaggedTemplateExpression");
        if (written || (name === undefined && !run) || !mayBeOwn(node.object)) break;
        mention(name === undefined ? anyMember : of(byName, name));
        const receiver = unwrap(node.object);
        const known = receiver.type === "NewExpression" || (receiver.type === "Identifier" && !scopes.resolve(receiver) && receiver.name !== "arguments");
        if (!known && (name === undefined || unloads.has(name)) && values.valueOf(node.object).some((v) => v.kind === "Unknown")) untyped.add(fn);
        break;
      }
      case "Property":
        if (parent?.type === "ObjectExpression") put(keyOf(node as Property), node.value);
        break;
      case "MethodDefinition":
      case "PropertyDefinition":
        if (node.value) put(keyOf(node as { computed: boolean; key: AnyNode }), node.value);
        break;
      case "AssignmentExpression":
        if (node.left.type === "MemberExpression") {
          put(memberNameOf(node.left, values), node.right);
          notePrototype(node.left, node.right);
        }
        break;
      case "CallExpression":
      case "NewExpression": {
        // `super(…)` runs the constructor of the class this one extends.
        const callee = node.callee.type === "Super" ? base : node.callee;
        if (callee) calls.push({ call: node, callee, args: node.arguments, fn });
        const name = node.callee.type === "MemberExpression" ? memberNameOf(node.callee, values) : undefined;
        if (name !== undefined && KEEPERS.has(name)) for (const arg of node.arguments) if (arg.type !== "SpreadElement") connect(kept, arg);
        break;
      }
      case "TaggedTemplateExpression":
        // A tag's first argument is the list of the template's strings.
        calls.push({ call: node, callee: node.tag, args: [node.quasi, ...node.quasi.expressions], fn });
        break;
    }
    for (const child of childrenOf(node)) stack.push({ node: child.node, parent: node, key: child.key, fn: inner, own: innerOwn, base: innerBase });
  }
  for (const holder of byName.values()) anyMember.also.push(holder);

  for (const [binding, given] of created) of(byBinding, binding).also.push(...(given.length > 0 ? given : [of(byName, "initialize")]));

  // ---------------------------------------------------------------------------------------
  // What each call runs

  /** How a call runs its callee: as it is written, or by `.call`, `.apply` or `.bind`. */
  interface Candidate {
    readonly holder: Holder;
    readonly how: string | undefined;
  }
  /** The holder of what `expr` may be: the one it is written with, or one of its own. */
  const extra: Holder[] = [];
  const holderOf = (expr: AnyNode): Holder => {
    const holder = newHolder();
    connect(holder, expr);
    if (holder.also.length === 1 && holder.lost.length === 0 && holder.loose === 0) return holder.also[0]!;
    extra.push(holder);
    return holder;
  };
  const candidates = calls.map(({ callee }): Candidate[] => {
    const called = unwrap(callee);
    const name = called.type === "MemberExpression" ? memberNameOf(called, values) : undefined;
    const own: Candidate = { holder: holderOf(called), how: undefined };
    return called.type === "MemberExpression" && name !== undefined && RUNNERS.has(name) ? [own, { holder: holderOf(called.object), how: name }] : [own];
  });

  const holdersNow = (): Holder[] => [...byBinding.values(), ...byName.values(), ...inline.values(), ...created.values()].flat().concat(anyMember, extra);
  const usersOf = (holders: readonly Holder[]): Map<Holder, Array<{ user: Holder; behind: boolean }>> => {
    const users = new Map<Holder, Array<{ user: Holder; behind: boolean }>>();
    const use = (from: Holder, user: Holder, behind: boolean): void => {
      const list = users.get(from);
      if (list) list.push({ user, behind });
      else users.set(from, [{ user, behind }]);
    };
    for (const holder of holders) {
      for (const from of new Set(holder.also)) use(from, holder, false);
      for (const from of new Set(holder.lost)) use(from, holder, true);
    }
    return users;
  };
  /** The holders that lead to a function of the script; the others hold values of another kind. */
  const leading = (holders: readonly Holder[], users: ReturnType<typeof usersOf>): Set<Holder> => {
    const found = new Set<Holder>(holders.filter((holder) => holder.fns.length > 0));
    const open = [...found];
    for (let holder = open.pop(); holder; holder = open.pop()) {
      for (const { user } of users.get(holder) ?? []) {
        if (found.has(user)) continue;
        found.add(user);
        open.push(user);
      }
    }
    return found;
  };

  const before = holdersNow();
  const usersBefore = usersOf(before);
  const loosened = before.filter((holder) => holder.loose !== 0);
  for (let holder = loosened.pop(); holder; holder = loosened.pop()) {
    for (const { user, behind } of usersBefore.get(holder) ?? []) {
      const loose = user.loose | (behind ? hidden(holder.loose) : holder.loose);
      if (loose === user.loose) continue;
      user.loose = loose;
      loosened.push(user);
    }
  }
  const leads = leading(before, usersBefore);
  /** For each call, what it runs; and what code the analyzer does not see may run in it: the functions it is given. */
  const running = calls.map(({ args }, i): { run: Candidate | undefined; given: Holder | undefined } => {
    const [own, through] = candidates[i]!;
    const run =
      leads.has(own!.holder) || own!.holder.loose !== 0 ? own : through && (leads.has(through.holder) || through.holder.loose !== 0) ? through : undefined;
    const given = run ? argued : newHolder();
    for (const arg of args) if (arg.type !== "SpreadElement" && arg.type !== "TemplateLiteral") connect(given, arg, run === undefined);
    if (run) return { run, given: undefined };
    extra.push(given);
    return { run, given };
  });

  const holders = holdersNow().concat(argued, kept);
  const holding = leading(holders, usersOf(holders));

  // ---------------------------------------------------------------------------------------
  // Where an argument goes

  const places: Place[] = [];
  const bindingOf = (fn: FunctionNode, index: number): Binding | "lost" | undefined => {
    // A rest parameter is the last one.
    if (index === LOST || (index >= fn.params.length - 1 && fn.params[fn.params.length - 1]?.type === "RestElement")) return "lost";
    const param = fn.params[index];
    if (!param) return undefined;
    const target = param.type === "AssignmentPattern" ? param.left : param;
    return (target.type === "Identifier" && scopes.resolve(target)) || "lost";
  };
  const placeAt = (holder: Holder, index: number): Place => {
    const known = holder.places.get(index);
    if (known) return known;
    const queue: Array<{ at: Holder; index: number; place: Place }> = [];
    const make = (at: Holder, i: number): Place => {
      const made = at.places.get(i);
      if (made) return made;
      const place: Place = { params: [], lost: [], also: [], given: [] };
      at.places.set(i, place);
      places.push(place);
      queue.push({ at, index: i, place });
      return place;
    };
    const first = make(holder, index);
    for (let next = queue.pop(); next; next = queue.pop()) {
      const { at, index: i, place } = next;
      for (const fn of at.fns) {
        let lost = readsArguments.has(fn);
        const last = i === MAX_ARGUMENTS ? Math.max(i, fn.params.length - 1) : i;
        for (let k = i; k <= last; k++) {
          const param = bindingOf(fn, k);
          if (param === "lost") lost = true;
          else if (param) place.params.push(param);
        }
        if (lost) place.lost.push(fn);
      }
      for (const from of new Set(at.also)) if (holding.has(from)) place.also.push(make(from, i));
      for (const from of new Set(at.lost)) if (holding.has(from)) place.also.push(make(from, LOST));
    }
    return first;
  };

  interface Target {
    /** What the call runs, when a holder leads to it. */
    readonly holder: Holder | undefined;
    /** What else it may run. */
    readonly loose: number;
    /** How it is run: called, or by `.call`, `.apply` or `.bind`. */
    readonly how: string | undefined;
    readonly indexes: Map<AnyNode, number>;
  }
  const targets = new Map<AnyNode, Target>();
  /** The places of a target at an index, or where the index is lost. */
  const placesAt = ({ holder, loose }: Pick<Target, "holder" | "loose">, index: number): Place[] => {
    const found = holder ? [placeAt(holder, index)] : [];
    for (const [bit, from] of [
      [LOOSE_ARGUED, argued],
      [LOOSE_KEPT, kept],
    ] as const) {
      if (!holding.has(from)) continue;
      if (loose & bit) found.push(placeAt(from, index));
      if (loose & (bit << BEHIND)) found.push(placeAt(from, LOST));
    }
    return found;
  };
  calls.forEach(({ call, args, fn }, i) => {
    const { run, given } = running[i]!;
    const indexes = new Map<AnyNode, number>();
    const how = run?.how;
    if (!run) {
      if (!given || !holding.has(given)) return;
      placeAt(given, LOST);
      targets.set(call, { holder: given, loose: 0, how: "given", indexes });
      return;
    }
    const holder = holding.has(run.holder) ? run.holder : undefined;
    const { loose } = run.holder;
    if (!holder && placesAt({ holder, loose }, LOST).length === 0) return;
    const number = (list: ReadonlyArray<AnyNode | null>, shift: number): void => {
      let spread = false;
      list.forEach((arg, k) => {
        if (!arg) return;
        spread ||= arg.type === "SpreadElement";
        indexes.set(arg, spread || k < shift ? LOST : Math.min(k - shift, MAX_ARGUMENTS));
      });
    };
    if (how !== "apply") number(args, how === undefined ? 0 : 1);
    else {
      // Only a list written there shows which argument is which.
      const list = args[1] && unwrap(args[1]);
      if (list?.type === "ArrayExpression") number(list.elements, 0);
    }
    targets.set(call, { holder, loose, how, indexes });
    // Every place is made here, before any is asked for: what the places lead to is then read once.
    placesAt({ holder, loose }, LOST);
    for (const [value, index] of indexes) {
      placesAt({ holder, loose }, index);
      if (holder && index !== LOST) placeAt(holder, index).given.push({ call, value });
    }
    if (loose !== 0) {
      const runs = named.get(fn) ?? [];
      named.set(fn, runs);
      if (loose & (LOOSE_ARGUED | (LOOSE_ARGUED << BEHIND))) runs.push({ at: call, to: argued });
      if (loose & (LOOSE_KEPT | (LOOSE_KEPT << BEHIND))) runs.push({ at: call, to: kept });
    }
  });

  // ---------------------------------------------------------------------------------------
  // The call graph: functions, and the holders between them

  type Vertex = AnyNode | Holder;
  const next = (v: Vertex): readonly Vertex[] => {
    if (!("places" in v)) return (named.get(v) ?? []).map(({ to }) => to).filter((to) => holding.has(to));
    return [...v.fns, ...new Set([...v.also, ...v.lost])].filter((to) => !("places" in to) || holding.has(to));
  };
  /** The strongly connected component of each vertex (Tarjan's, without recursion). */
  let components: Map<Vertex, number> | undefined;
  const loops = new Set<number>();
  const componentsOf = (): Map<Vertex, number> => {
    if (components) return components;
    const found = (components = new Map<Vertex, number>());
    const order = new Map<Vertex, number>();
    const low = new Map<Vertex, number>();
    const path: Vertex[] = [];
    let count = 0;
    for (const root of named.keys()) {
      if (order.has(root)) continue;
      const work: Array<{ v: Vertex; to: readonly Vertex[]; i: number }> = [];
      const enter = (v: Vertex): void => {
        order.set(v, order.size);
        low.set(v, order.get(v)!);
        path.push(v);
        work.push({ v, to: next(v), i: 0 });
      };
      enter(root);
      while (work.length > 0) {
        const top = work[work.length - 1]!;
        const to = top.to[top.i++];
        if (to !== undefined) {
          if (!order.has(to)) enter(to);
          else if (!found.has(to)) low.set(top.v, Math.min(low.get(top.v)!, order.get(to)!));
          continue;
        }
        work.pop();
        const above = work[work.length - 1];
        if (above) low.set(above.v, Math.min(low.get(above.v)!, low.get(top.v)!));
        if (low.get(top.v) !== order.get(top.v)) continue;
        let size = 0;
        for (let v = path.pop(); v; v = path.pop()) {
          found.set(v, count);
          size++;
          if (v === top.v) break;
        }
        // Between two functions there is always a holder: a component of one vertex is no loop.
        if (size > 1) loops.add(count);
        count++;
      }
    }
    return found;
  };

  const again = new Map<AnyNode, readonly AnyNode[]>();
  let reaches: Set<Vertex> | undefined;
  return {
    placesOf(call, value) {
      const target = targets.get(call);
      if (!target) return undefined;
      const index = target.indexes.get(value) ?? LOST;
      return { places: placesAt(target, index), bound: target.how === "bind", seen: target.how !== "given" && target.loose === 0 };
    },
    places,
    reentries(fn) {
      let known = again.get(fn);
      if (!known) {
        const component = componentsOf();
        const own = component.get(fn);
        known =
          own === undefined || !loops.has(own)
            ? []
            : named
                .get(fn)!
                .filter(({ to }) => component.get(to) === own)
                .map(({ at }) => at)
                .sort((a, b) => a.start - b.start);
        again.set(fn, known);
      }
      return known;
    },
    unloadsUntyped(fn) {
      if (!reaches) {
        const from = new Map<Vertex, Vertex[]>();
        for (const v of [...named.keys(), ...holding] as Vertex[]) for (const to of next(v)) from.get(to)?.push(v) ?? from.set(to, [v]);
        reaches = new Set<Vertex>(untyped);
        const queue = [...reaches];
        for (let v = queue.pop(); v; v = queue.pop()) {
          for (const user of from.get(v) ?? []) {
            if (reaches.has(user)) continue;
            reaches.add(user);
            queue.push(user);
          }
        }
      }
      return reaches.has(fn);
    },
    runs(fn, most) {
      const found = new Set<Vertex>([fn]);
      const queue: Vertex[] = [fn];
      for (let v = queue.pop(); v; v = queue.pop()) {
        for (const to of next(v)) {
          if (found.has(to)) continue;
          if (found.size >= most) return undefined;
          found.add(to);
          queue.push(to);
        }
      }
      return new Set([...found].filter((v): v is AnyNode => !("places" in v)));
    },
  };
}
