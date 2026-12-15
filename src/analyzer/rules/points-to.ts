// What the expressions of a script can hold, for the tables a constructor's argument can name
// (FIX-124; table-args.ts). Pure: no I/O.
//
// `values.ts` gives an expression a value only when the analyzer is sure of it. This module answers
// another question: which strings written in the script can reach an expression, through any of its
// forms: a variable, an element, a property, a helper's argument or return value, `.call`,
// `.apply` and `.bind`, a method of an object, `this`, a callback's element, and the string and
// array methods that build a text out of others (`join`, `concat`, `split`, …). An expression gets a
// slot: the texts, functions, lists and objects that can reach it. A part the script does not hold
// (`A4S.params`, a field of a record) adds nothing, so a text with such a part is not built.
//
// The slots are filled from the whole script until nothing changes, whatever the order the script
// runs in (flow-insensitive): a parameter stands for every call of its function, and a property for
// all that is ever stored in it. Each slot holds at most MAX_TEXTS texts of each rank and MAX_THINGS
// functions, lists and objects, and the work stops after MAX_STEPS steps per node of the script (at
// least MIN_ALL_STEPS and at most MAX_ALL_STEPS in all), what the search allocates included, so time
// and memory stay linear. What a slot has no room for is not known, as any name the analyzer cannot
// follow. When the steps run out, what is missing is not known either, so every huge table the
// script names is given (fail closed).

import type { AnyNode, CallExpression, MemberExpression, NewExpression, Pattern, Program } from "../../../vendor/acorn/acorn.mjs";
import { childrenOf, isFunction, staticPropertyName, type FunctionNode } from "../ast.js";
import type { Binding, ScopeAnalysis } from "../scope.js";
import { unwrap } from "./records.js";

/** Texts a slot holds at most: huge tables, large ones, and any others. */
export const MAX_TEXTS = 64;
/** Functions, lists and objects a slot holds one by one at most; one list and one object stand for all the others. */
export const MAX_THINGS = 64;
/** Lists made from one another (`a.concat(b).reverse()`) whose order is followed, at most. */
export const MAX_LISTS = 8;
/** Lists that one call of a list method is followed on one by one, at most. */
export const MAX_SOURCES = 4;
/** Texts built from one operation at most: the combinations of what its parts can hold. */
export const MAX_COMBINATIONS = 256;
/** A text built by the script is kept up to this length: a list of tables to split, or a name. */
export const MAX_BUILT_LENGTH = 4096;
/** The steps taken, per node of the script: a value that reaches a slot, or a part of a text that is built. */
export const MAX_STEPS = 256;
/** The steps taken in all, at most: only a script of more than about 60,000 nodes has fewer per node. */
export const MAX_ALL_STEPS = 2 ** 24;
/** The steps any script may take: a short one that reads the same values again and again needs more per node. */
export const MIN_ALL_STEPS = 2 ** 20;
/** What a new slot costs, in steps. */
const SLOT_STEPS = 8;

/** Array methods whose callback gets each element as a parameter, and that parameter's index. */
export const ELEMENT_CALLBACKS = new Map([
  ["forEach", 0],
  ["map", 0],
  ["filter", 0],
  ["some", 0],
  ["every", 0],
  ["find", 0],
  ["findIndex", 0],
  ["flatMap", 0],
  ["reduce", 1],
  ["reduceRight", 1],
]);

/** Array methods that change the list itself, so that an element may stand at another index after. */
const IN_PLACE = new Set(["reverse", "sort", "shift", "unshift", "splice", "copyWithin", "fill"]);

/** A function, a list or an object made at one place of the script. */
interface Thing {
  /** The function, when it is one. */
  fn?: FunctionNode;
  /** What its parameters can be; `from[i]` is what the i-th one and all after it can be. */
  params?: readonly Slot[];
  from?: Slot[];
  /** What `this` can be in the function, and what it returns. */
  self?: Slot;
  returns?: Slot;
  /** The properties by name, and the names given to them; `rest` holds what is stored under a name the analyzer cannot read. */
  fields: Map<string, Slot>;
  names: Slot;
  rest: Slot;
  /** Every property's value, or every element. */
  all: Slot;
  list: boolean;
  /** A Map or a Set: a list of its values. `names` holds a Map's keys, and `fields` its values by known key. */
  collection?: "map" | "set";
  /** A Map's pairs, as a loop over it gives them. */
  pairs?: Slot;
  /** The objects whose properties it has too (`{...parent}`, `Object.assign`). */
  parents?: Set<Thing>;
  /** The elements of a list in order, when the analyzer knows it. */
  items?: (() => readonly Slot[]) | undefined;
  /** The elements a list is made with, each at its index, when they are written there. */
  own?: readonly Slot[];
  /** On the list that stands for others: what their elements at an index can be, by that index once it is read. */
  columns?: Map<number, Slot>;
  /** The elements that a list gets afterwards, and all of them once it is changed in place. */
  later: Slot;
  /** The ways a list is turned round in place. */
  turns?: Set<"reverse" | "sort">;
  /** The slots that build a text from the elements, to build it again when the list gets another. */
  changed?: Set<Build>;
}

type Held = string | Thing;

/** What can reach one expression, variable, property or element. */
interface Slot {
  held?: Set<Held>;
  /** The values of `held` already handed to `uses`. */
  passed?: Held[];
  /** How many texts of each rank, and how many things, it was given. */
  huge: number;
  large: number;
  texts: number;
  things: number;
  /** Called once for each value the slot holds or gets. */
  uses?: Array<(value: Held) => void>;
  copies?: Set<Slot>;
  builds?: Build[];
  /** What is read from the slot's values, shared by all who read it: properties by name, elements, and one object with all their properties. */
  loads?: Map<string | undefined, Slot>;
  elements?: Slot;
  merged?: Thing;
  /** What stands for the lists, and for the objects, it has no room for. */
  others?: { list?: Thing; object?: Thing };
  /** A text written in the script: the slot never gets another value. */
  constant?: boolean;
  /** It keeps every text given to it: the names of an object's properties. */
  open?: boolean;
}

/** A text built from others: built again when a part gets another value. */
interface Build {
  run(): void;
  queued: boolean;
}

/** What the search is for. */
export interface Wanted {
  /** The tables a rule asks for: the huge ones are kept apart, so that no number of large ones hides one. */
  rank(text: string): "huge" | "large" | undefined;
  /** True when every text that starts with this one is a huge table (`syslog` and what follows it). */
  startsHuge(text: string): boolean;
  /** Every string an expression can be, if all are known (values.ts): the keys of `tables[kind]`. */
  stringsOf(expr: AnyNode): readonly string[] | undefined;
}

export interface PointsTo {
  /**
   * The texts written in the script that can reach the expression and that have a rank. When the
   * steps ran out before all was known, every huge table the script names is one.
   */
  textsOf(expr: AnyNode): { huge: string[]; large: string[] };
  /** The steps taken so far, and the nodes of the script. */
  cost(): { steps: number; nodes: number };
}

/** The node types `gatherOne` reads. */
const GATHERED_TYPES = [
  "VariableDeclarator",
  "AssignmentExpression",
  "ForOfStatement",
  "ForInStatement",
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ReturnStatement",
  "CallExpression",
] as const;
type GatheredNode = Extract<AnyNode, { type: (typeof GATHERED_TYPES)[number] }>;
const GATHERED: ReadonlySet<AnyNode["type"]> = new Set(GATHERED_TYPES);

type Args = { list: readonly AnyNode[] } | { applied: AnyNode | undefined };

export function pointsTo(program: Program, scopes: ScopeAnalysis, wanted: Wanted): PointsTo {
  const slots = new Map<AnyNode, Slot>();
  const constants = new Map<string, Slot>();
  const variables = new Map<Binding, Slot>();
  const things = new Map<AnyNode, Thing>();
  const functionOf = new Map<AnyNode, FunctionNode>();
  /** The strings of the script, and what it adds to one (`'sys' + 'log'`, a template). */
  const written: AnyNode[] = [];
  let names: string[] | undefined;
  const fresh: Array<[Slot, Held]> = [];
  const due: Build[] = [];
  const unfilled: Array<[AnyNode, Slot]> = [];
  let nodes = 0;
  let steps = 0;
  let limit = 0;

  const ranks = new Map<string, "huge" | "large" | null>();
  const rank = (text: string): ReturnType<Wanted["rank"]> => {
    let known = ranks.get(text);
    if (known === undefined) ranks.set(text, (known = wanted.rank(text) ?? null));
    return known ?? undefined;
  };

  const newSlot = (): Slot => {
    steps += SLOT_STEPS;
    return { huge: 0, large: 0, texts: 0, things: 0 };
  };
  const NOTHING: Slot = { huge: 0, large: 0, texts: 0, things: 0, constant: true };
  /** The slot of a text written in the script. */
  const constant = (text: string): Slot => {
    let slot = constants.get(text);
    if (!slot) {
      slot = { ...newSlot(), held: new Set([text]), constant: true };
      constants.set(text, slot);
    }
    return slot;
  };

  const put = (slot: Slot, value: Held): void => {
    steps++;
    if (slot === NOTHING || slot.held?.has(value)) return;
    if (typeof value !== "string") {
      if (slot.things >= MAX_THINGS) return summarize(slot, value);
      slot.things++;
    } else if (!slot.open && slot[rank(value) ?? "texts"]++ >= MAX_TEXTS) return;
    (slot.held ??= new Set()).add(value);
    fresh.push([slot, value]);
  };
  /** Adds a list or an object the slot has no room for to the one that stands for all such; a function is left out. */
  const summarize = (slot: Slot, thing: Thing): void => {
    if (thing.fn) return;
    const kind = thing.list ? "list" : "object";
    const others = (slot.others ??= {});
    let all = others[kind];
    if (!all) {
      others[kind] = all = newThing(thing.list);
      slot.held!.add(all);
      fresh.push([slot, all]);
    }
    all.collection ??= thing.collection;
    if (all.parents?.has(thing)) return;
    inherit(all, thing);
    if (thing.list) for (const [index, column] of (all.columns ??= new Map())) elementOf(thing, index, column);
  };
  const copy = (from: Slot, to: Slot): void => {
    steps++;
    if (from === to || to === NOTHING || from.copies?.has(to)) return;
    if (!from.constant) (from.copies ??= new Set()).add(to);
    if (from.held) for (const value of from.held) put(to, value);
  };
  const each = (slot: Slot, use: (value: Held) => void): void => {
    steps++;
    const passed = slot.constant ? [...(slot.held ?? [])] : [...(slot.passed ?? [])];
    if (!slot.constant) (slot.uses ??= []).push(use);
    for (const value of passed) use(value);
  };
  const eachThing = (slot: Slot, use: (thing: Thing) => void): void =>
    each(slot, (value) => {
      if (typeof value !== "string") use(value);
    });
  const queue = (build: Build): void => {
    if (build.queued) return;
    build.queued = true;
    due.push(build);
  };
  /** Builds the texts that depend on `parts`, again whenever one of them gets another value. */
  const building = (parts: readonly Slot[], run: () => void): Build => {
    const build: Build = { run, queued: false };
    for (const part of parts) if (!part.constant) (part.builds ??= []).push(build);
    queue(build);
    return build;
  };
  const textsIn = (slot: Slot): string[] => {
    const texts: string[] = [];
    if (slot.held) for (const value of slot.held) if (typeof value === "string") texts.push(value);
    return texts;
  };
  /** Takes the steps a text of this length costs. */
  const read = (length: number): void => {
    steps += 1 + (length >> 6);
  };
  const putText = (slot: Slot, text: string): void => {
    if (text.length > MAX_BUILT_LENGTH) return;
    read(text.length);
    put(slot, text);
  };

  /** Each combination of one text per part, up to MAX_COMBINATIONS; none when a part has no text. */
  const combinations = (parts: readonly (readonly string[])[]): string[][] => {
    if (parts.some((part) => part.length === 0)) return [];
    // Most parts hold one text: those are not combined again for each of the others.
    let count = 1;
    const most = Math.min(MAX_COMBINATIONS, Math.floor((limit - steps) / Math.max(1, parts.length)));
    const taken = parts.map((part) => {
      const keep = Math.max(1, Math.floor(most / count));
      const own = part.length > keep ? part.slice(0, keep) : part;
      count *= own.length;
      return own;
    });
    steps += parts.length * count;
    const out: string[][] = [];
    for (let n = 0; n < count; n++) {
      let rest = n;
      out.push(
        taken.map((part) => {
          const text = part[rest % part.length]!;
          rest = Math.floor(rest / part.length);
          return text;
        }),
      );
    }
    return out;
  };

  /**
   * Puts in `to` each text that the parts give when joined. When a part has no text, what stands
   * before it decides only if every table that starts so is huge (`'syslog' + day`).
   */
  const compose = (parts: readonly Slot[], separators: readonly string[], to: Slot): void => {
    const texts = parts.map(textsIn);
    steps += parts.length;
    const unknown = texts.findIndex((part) => part.length === 0);
    if (unknown === 0) return;
    const known = unknown < 0 ? texts : texts.slice(0, unknown);
    for (const combination of combinations(known)) {
      for (const separator of separators) {
        if (steps > limit) return;
        steps += combination.length;
        const length = combination.reduce((sum, text) => sum + text.length + separator.length, 0);
        if (length - separator.length > MAX_BUILT_LENGTH) continue;
        const text = combination.join(separator);
        if (unknown < 0 || wanted.startsHuge(text)) putText(to, text);
      }
    }
  };

  const newThing = (list = false): Thing => {
    const thing: Thing = { fields: new Map(), names: newSlot(), rest: newSlot(), all: newSlot(), list, later: newSlot() };
    thing.names.open = true;
    return thing;
  };
  const newField = (thing: Thing, name: string): Slot => {
    const slot = newSlot();
    thing.fields.set(name, slot);
    copy(slot, thing.all);
    copy(thing.rest, slot);
    return slot;
  };
  const field = (thing: Thing, name: string): Slot => {
    const known = thing.fields.get(name);
    if (known) return known;
    const slot = newField(thing, name);
    // The property is its parents' too, theirs included.
    const open = [thing];
    for (let next = open.pop(); next && steps <= limit; next = open.pop()) {
      const to = next.fields.get(name)!;
      for (const parent of next.parents ?? []) {
        let from = parent.fields.get(name);
        if (!from) {
          from = newField(parent, name);
          open.push(parent);
        }
        copy(from, to);
      }
    }
    return slot;
  };
  const setField = (thing: Thing, name: string, from: Slot): void => {
    put(thing.names, name);
    copy(from, field(thing, name));
  };
  /** Gives `to` every property of `from`, by its name. */
  const inherit = (to: Thing, from: Thing): void => {
    steps++;
    if (to === from || to.parents?.has(from)) return;
    (to.parents ??= new Set()).add(from);
    copy(from.names, to.names);
    copy(from.rest, to.rest);
    copy(from.all, to.all);
    if (from.list) copy(from.all, to.rest);
    for (const [name, slot] of to.fields) copy(field(from, name), slot);
  };
  /** One object with the properties of all that a slot holds, whoever spreads or copies it. */
  const mergedOf = (slot: Slot): Thing => {
    if (slot.merged) return slot.merged;
    const merged = newThing();
    slot.merged = merged;
    eachThing(slot, (thing) => inherit(merged, thing));
    return merged;
  };
  /** A list with any of these elements, in no known order. */
  const listOfAny = (...all: readonly Slot[]): Thing => {
    const thing = newThing(true);
    for (const slot of all) copy(slot, thing.all);
    return thing;
  };
  /** A list with these elements at their indexes. */
  const listOf = (own: readonly Slot[]): Thing => {
    const thing = listOfAny(...own);
    steps += own.length;
    thing.own = own;
    thing.items = () => withAdded(thing, own);
    return thing;
  };
  const rebuild = (thing: Thing): void => thing.changed?.forEach(queue);
  /** A list made from another at a call: its elements come from there (all, or `elements`), in the order `items` gives. */
  const derived = (source: Thing, items: () => readonly Slot[], elements: readonly Slot[] = [source.all]): Thing => {
    const thing = listOfAny(...elements);
    thing.items = items;
    // A text built from the new list is built again when its source gets another element.
    each(source.all, () => rebuild(thing));
    return thing;
  };
  /** What a loop over a list, a Map or a Set gives. */
  const iterated = (thing: Thing): Slot => {
    if (thing.collection !== "map") return thing.all;
    if (!thing.pairs) {
      thing.pairs = newSlot();
      put(thing.pairs, listOf([thing.names, thing.all]));
    }
    return thing.pairs;
  };
  const elementsOf = (slot: Slot): Slot => {
    if (slot === NOTHING) return NOTHING;
    if (!slot.elements) {
      const elements = newSlot();
      slot.elements = elements;
      eachThing(slot, (thing) => copy(iterated(thing), elements));
    }
    return slot.elements;
  };
  /** What the lists that this one stands for can hold at an index; one of them may stand for others too. */
  const column = (list: Thing, index: number): Slot => {
    const known = list.columns!.get(index);
    if (known) return known;
    const slot = newSlot();
    list.columns!.set(index, slot);
    const open = [list];
    for (let next = open.pop(); next && steps <= limit; next = open.pop()) {
      const to = next.columns!.get(index)!;
      for (const one of next.parents ?? []) {
        if (one.columns && !one.columns.has(index)) {
          one.columns.set(index, newSlot());
          open.push(one);
        }
        elementOf(one, index, to);
      }
    }
    return slot;
  };
  /** The elements that stand at an index of a list, or all of them when the analyzer does not know. */
  const elementOf = (list: Thing, index: number, to: Slot): void => {
    if (list.columns) {
      copy(column(list, index), to);
      return copy(list.later, to);
    }
    if (!list.own) return copy(list.all, to);
    if (list.own[index]) copy(list.own[index], to);
    copy(list.later, to);
  };

  const slotOfVariable = (binding: Binding): Slot => {
    let slot = variables.get(binding);
    if (!slot) variables.set(binding, (slot = newSlot()));
    return slot;
  };

  const functionThing = (fn: FunctionNode): Thing => {
    let thing = things.get(fn);
    if (!thing) {
      thing = newThing();
      thing.fn = fn;
      thing.self = newSlot();
      thing.returns = newSlot();
      thing.params = fn.params.map(() => newSlot());
      things.set(fn, thing);
      // Each parameter is taken apart once, whatever the number of calls.
      fn.params.forEach((param, i) => bind(param.type === "RestElement" ? param.argument : param, thing!.params![i]!));
    }
    return thing;
  };
  const isRest = (thing: Thing, i: number): boolean => thing.fn?.params[i]?.type === "RestElement";
  /** What the parameters from the i-th on can be: the elements of a list whose indexes are not known. */
  const paramsFrom = (thing: Thing, i: number): Slot => {
    const params = thing.params!;
    if (i >= params.length) return NOTHING;
    if (!thing.from) {
      thing.from = params.map(() => newSlot());
      thing.from.forEach((slot, at) => {
        if (isRest(thing, at)) put(params[at]!, listOfAny(slot));
        else copy(slot, params[at]!);
        if (at + 1 < params.length) copy(slot, thing.from![at + 1]!);
      });
    }
    return thing.from[i]!;
  };
  /** Gives the function's parameters these arguments, from the first on. */
  const give = (thing: Thing, args: readonly Slot[]): void => {
    const params = thing.params!;
    for (let i = 0; i < params.length && i < args.length && steps <= limit; i++) {
      if (isRest(thing, i)) {
        put(params[i]!, listOf(args.slice(i)));
        return;
      }
      copy(args[i]!, params[i]!);
    }
  };

  /** Stores what reaches `from` in the variables of a pattern. */
  const bind = (pattern: Pattern | AnyNode, from: Slot): void => {
    switch (pattern.type) {
      case "Identifier": {
        const binding = scopes.resolve(pattern);
        if (binding) copy(from, slotOfVariable(binding));
        return;
      }
      case "MemberExpression":
        store(pattern, from);
        return;
      case "AssignmentPattern":
        bind(pattern.left, from);
        bind(pattern.left, slotOf(pattern.right));
        return;
      case "ObjectPattern":
        for (const property of pattern.properties) {
          if (property.type !== "Property") {
            // The rest of the object: any of its properties.
            bind(property.argument, from);
            continue;
          }
          const value = newSlot();
          load(from, keysOf(property.key, property.computed), value);
          bind(property.value, value);
        }
        return;
      case "ArrayPattern":
        pattern.elements.forEach((element, i) => {
          if (!element) return;
          const value = newSlot();
          if (element.type === "RestElement") {
            put(value, listOfAny(elementsOf(from)));
            bind(element.argument, value);
          } else {
            load(from, [String(i)], value);
            bind(element, value);
          }
        });
        return;
    }
  };

  /** Every name a property's key can be, if all are known. */
  const keysOf = (key: AnyNode, computed: boolean): readonly string[] | undefined => {
    if (!computed && key.type === "Identifier") return [key.name];
    if (key.type === "Literal") return [String(key.value)];
    if (!computed) return undefined;
    const number = numberOf(key);
    return number === undefined ? wanted.stringsOf(key) : [String(number)];
  };
  const memberKeys = (node: MemberExpression): readonly string[] | undefined => {
    const name = staticPropertyName(node);
    return name === undefined ? keysOf(node.property as AnyNode, node.computed) : [name];
  };
  /** The one name of a method, if known. */
  const methodName = (node: MemberExpression): string | undefined => {
    const names = memberKeys(node);
    return names?.length === 1 ? names[0] : undefined;
  };

  /** The property `name` of each object in `object`; every property when the name is not known. */
  const loaded = (object: Slot, name: string | undefined): Slot => {
    if (object === NOTHING) return NOTHING;
    let slot = object.loads?.get(name);
    if (!slot) {
      const to = newSlot();
      slot = to;
      (object.loads ??= new Map()).set(name, to);
      eachThing(object, (thing) => {
        if (name === undefined) copy(thing.all, to);
        else if (thing.list && isIndex(name)) elementOf(thing, Number(name), to);
        else copy(field(thing, name), to);
      });
    }
    return slot;
  };
  const load = (object: Slot, names: readonly string[] | undefined, to: Slot): void => {
    for (const name of names ?? [undefined]) copy(loaded(object, name), to);
  };

  /** `object.name = …`, `object[i] = …`. */
  const store = (node: MemberExpression, from: Slot): void => {
    const names = memberKeys(node);
    eachThing(slotOf(node.object), (thing) => {
      for (const name of names ?? [undefined]) {
        if (thing.list && (name === undefined || isIndex(name))) append(thing, node, from, name === undefined ? undefined : Number(name));
        else if (name !== undefined) setField(thing, name, from);
      }
      if (!names && !thing.list) setAny(thing, node.property as AnyNode, from);
    });
  };
  /** Stores a property whose name the analyzer does not know; the texts that can reach the key name it. */
  const setAny = (thing: Thing, key: AnyNode, from: Slot): void => {
    copy(slotOf(key), thing.names);
    copy(from, thing.rest);
    copy(from, thing.all);
  };

  /** The elements a list gets after it is made, by the call or assignment that adds them. */
  const added = new Map<Thing, Array<{ at: number; slot: Slot; index: number | undefined }>>();
  const append = (thing: Thing, node: AnyNode, slot: Slot, index?: number): void => {
    let list = added.get(thing);
    if (!list) added.set(thing, (list = []));
    list.push({ at: node.start, slot, index });
    copy(slot, thing.all);
    copy(slot, thing.later);
    rebuild(thing);
  };
  /** The elements of a list made by a literal: its own, then those added, in source order. */
  const withAdded = (thing: Thing, own: readonly Slot[]): readonly Slot[] => {
    const list = added.get(thing);
    if (!list) return own;
    const items = [...own];
    for (const { slot, index } of [...list].sort((a, b) => a.at - b.at)) {
      if (index === undefined) items.push(slot);
      else if (index < 0) items.unshift(slot);
      else if (index <= items.length) items[index] = slot;
    }
    return items;
  };
  /** The list is changed in place: each element may stand at any index from then on. */
  const change = (thing: Thing, method: string, plain: boolean): void => {
    copy(thing.all, thing.later);
    if (method === "reverse" || (method === "sort" && plain)) {
      (thing.turns ??= new Set()).add(method);
      rebuild(thing);
    }
  };
  /** The elements as `sort()` without a function puts them: known only when each is one text. */
  const sorted = (items: readonly Slot[]): readonly Slot[] => {
    const texts = items.map(textsIn);
    steps += items.length;
    if (items.some((item, i) => item.things > 0 || texts[i]!.length !== 1)) return [NOTHING];
    return items
      .map((item, i) => ({ item, text: texts[i]![0]! }))
      .sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0))
      .map(({ item }) => item);
  };

  /** How many lists made from one another are being read. */
  let reading = 0;
  /** The elements of a list in order; undefined when the order is not known. */
  const itemsOf = (thing: Thing): readonly Slot[] | undefined => {
    if (!thing.items || reading >= MAX_LISTS || steps > limit) return undefined;
    reading++;
    const items = thing.items();
    reading--;
    steps += items.length + 1;
    return items;
  };

  /** Binds the arguments of a call to the function's parameters, and its return value to `result`. */
  const enter = (thing: Thing, args: Args, self: Slot | undefined, result: Slot): void => {
    if (!thing.fn) return;
    if (self) copy(self, thing.self!);
    copy(thing.returns!, result);
    if ("applied" in args) {
      if (!args.applied) return;
      eachThing(slotOf(args.applied), (list) => {
        if (!list.own) return copy(list.all, paramsFrom(thing, 0));
        give(thing, list.own);
        copy(list.later, paramsFrom(thing, 0));
      });
      return;
    }
    const spread = args.list.findIndex((arg) => arg.type === "SpreadElement");
    if (spread < 0) return give(thing, args.list.map(slotOf));
    // The arguments from the first spread one on may stand at any index.
    const params = thing.params!;
    const rest = thing.fn.params.length > 0 && isRest(thing, params.length - 1) && params.length - 1 < spread ? params.length - 1 : spread;
    give(thing, args.list.slice(0, rest).map(slotOf));
    for (const arg of args.list.slice(rest)) {
      if (arg.type === "SpreadElement") copy(elementsOf(slotOf(arg.argument)), paramsFrom(thing, rest));
      else copy(slotOf(arg), paramsFrom(thing, rest));
    }
  };

  /** The name of a global the script does not declare. */
  const globalOf = (node: AnyNode): string | undefined => {
    const n = unwrap(node);
    return n.type === "Identifier" && !scopes.resolve(n) ? n.name : undefined;
  };

  /** A slot for the arguments that may hold a spread one: its elements, or the argument itself. */
  const argumentsOf = (args: readonly AnyNode[]): Slot[] => args.map((arg) => (arg.type === "SpreadElement" ? elementsOf(slotOf(arg.argument)) : slotOf(arg)));
  const listOfArguments = (args: readonly AnyNode[]): Thing => {
    const all = argumentsOf(args);
    return args.some((arg) => arg.type === "SpreadElement") ? listOfAny(...all) : listOf(all);
  };

  const call = (node: CallExpression, result: Slot): void => {
    const callee = unwrap(node.callee);
    const args = node.arguments;
    const plain: Args = { list: args };
    const first = args[0];
    if (callee.type !== "MemberExpression") {
      eachThing(slotOf(callee), (thing) => enter(thing, plain, undefined, result));
      const name = globalOf(callee);
      if (name === "String" && first && first.type !== "SpreadElement") copy(slotOf(first), result);
      else if (name === "Array") put(result, listOfArguments(args));
      return;
    }
    const object = slotOf(callee.object);
    const name = methodName(callee);
    if (name === "call" || name === "apply") {
      const given: Args = name === "call" ? { list: args.slice(1) } : { applied: args[1] };
      eachThing(object, (thing) => enter(thing, given, first && slotOf(first), result));
      // Array.prototype.push.apply(list, more), [].reverse.call(list)
      const lent = unwrap(callee.object);
      const method = lent.type === "MemberExpression" ? methodName(lent) : undefined;
      if (method !== undefined && first && (IN_PLACE.has(method) || method === "push")) {
        eachThing(slotOf(first), (list) => {
          if (!list.list) return;
          if (method !== "push") change(list, method, args.length === 1);
          if ("applied" in given) {
            if (given.applied) eachThing(slotOf(given.applied), (more) => append(list, node, more.all));
          } else for (const arg of argumentsOf(given.list)) append(list, node, arg);
        });
      }
    } else if (name === "bind") {
      // A function bound to its first arguments: taken as called with them, and as the function itself.
      eachThing(object, (thing) => {
        if (!thing.fn) return;
        if (args.length > 1) enter(thing, { list: args.slice(1) }, first && slotOf(first), NOTHING);
        else if (first) copy(slotOf(first), thing.self!);
        put(result, thing);
      });
    }
    const method = newSlot();
    load(object, memberKeys(callee), method);
    eachThing(method, (thing) => enter(thing, plain, object, result));
    if (name === undefined) return;
    const global = globalOf(callee.object);
    if (global === "Object" || global === "Array") {
      staticCall(name, args, result);
      return;
    }
    // gs.getProperty(name, default): the value the script gives.
    if (global === "gs" && name === "getProperty" && args[1] && args[1].type !== "SpreadElement") copy(slotOf(args[1]), result);
    listCall(node, name, object, result);
    textCall(node, name, object, result);
  };

  /** The functions of `Object` and `Array`. */
  const staticCall = (name: string, args: readonly AnyNode[], result: Slot): void => {
    if (name === "of") {
      put(result, listOfArguments(args));
      return;
    }
    const [first, ...others] = argumentsOf(args);
    if (!first) return;
    switch (name) {
      case "keys":
      case "values":
        eachThing(first, (thing) => put(result, listOfAny(name === "values" ? thing.all : thing.names)));
        return;
      case "entries":
        eachThing(first, (thing) => {
          const pair = newSlot();
          put(pair, listOf([thing.names, thing.all]));
          put(result, listOfAny(pair));
        });
        return;
      case "freeze":
      case "seal":
      case "preventExtensions":
        copy(first, result);
        return;
      case "assign":
        copy(first, result);
        for (const other of others) if (other !== NOTHING) eachThing(first, (to) => inherit(to, mergedOf(other)));
        return;
      case "from":
        eachThing(first, (list) => {
          if (others[0]) eachThing(others[0], (callback) => element(callback, 0, list));
          else put(result, list.items ? derived(list, () => itemsOf(list) ?? [NOTHING]) : listOfAny(iterated(list)));
        });
        if (others[0]) {
          const returned = newSlot();
          eachThing(others[0], (callback) => callback.returns && copy(callback.returns, returned));
          put(result, listOfAny(returned));
        }
    }
  };

  /** `new Array(…)`, `new String(x)`, `new Map(pairs)`, `new Set(list)`; what another constructor makes is not followed. */
  const construct = (node: NewExpression, result: Slot): void => {
    const name = globalOf(node.callee);
    const first = argumentsOf(node.arguments)[0];
    if (name === "Array") put(result, listOfArguments(node.arguments));
    else if (name === "String" && first) copy(first, result);
    else if (name === "Map" || name === "Set") {
      const thing = listOfAny();
      thing.collection = name === "Map" ? "map" : "set";
      if (first && name === "Set") copy(elementsOf(first), thing.all);
      else if (first) {
        eachThing(elementsOf(first), (pair) => {
          const key = newSlot();
          const value = newSlot();
          elementOf(pair, 0, key);
          elementOf(pair, 1, value);
          const [text] = pair.own?.[0]?.constant ? textsIn(pair.own[0]) : [];
          setEntry(thing, key, text === undefined ? undefined : [text], value);
        });
      }
      put(result, thing);
    }
  };
  /** `map.set(key, value)`. */
  const setEntry = (map: Thing, key: Slot, names: readonly string[] | undefined, value: Slot): void => {
    copy(key, map.names);
    copy(value, map.all);
    if (names) for (const name of names) setField(map, name, value);
    else copy(value, map.rest);
  };

  /** Gives a callback's parameter each element of the list, and the one two after it the list itself. */
  const element = (callback: Thing, index: number, list: Thing): void => {
    if (!callback.fn) return;
    const params = callback.params!;
    const at = params.findIndex((_, i) => isRest(callback, i));
    if (at >= 0 && at <= index) put(params[at]!, listOfAny(list.all));
    else if (params[index]) copy(list.all, params[index]);
    if (list.collection === "map" && params[index + 1] && !isRest(callback, index + 1)) copy(list.names, params[index + 1]!);
    if (params[index + 2] && !isRest(callback, index + 2)) put(params[index + 2]!, list);
  };

  /** What an argument of `concat` adds to a list: the elements of its one list, or the value itself. */
  const partItems = (part: Slot): readonly Slot[] => {
    if (part.things === 0) return [part];
    const held = [...(part.held ?? [])];
    const [list] = held;
    return held.length > 1 || typeof list !== "object" ? [NOTHING] : list.list ? (itemsOf(list) ?? [NOTHING]) : [part];
  };

  /** The methods of a list, a Map or a Set. */
  const listCall = (node: CallExpression, name: string, object: Slot, result: Slot): void => {
    const args = node.arguments;
    const first = args[0];
    // A call makes one list per list it is made on, up to MAX_SOURCES; then one for all the others,
    // in no known order.
    let sources = 0;
    let common: Thing | undefined;
    const derive = (source: Thing, items: () => readonly Slot[], elements: readonly Slot[] = [source.all]): Thing => {
      if (++sources <= MAX_SOURCES) return derived(source, items, elements);
      common ??= listOfAny();
      for (const element of elements) copy(element, common.all);
      return common;
    };
    const index = ELEMENT_CALLBACKS.get(name);
    if (index !== undefined && first) {
      const value = slotOf(first);
      const returned = newSlot();
      eachThing(value, (callback) => {
        if (!callback.fn) return;
        eachThing(object, (list) => element(callback, index, list));
        copy(callback.returns!, returned);
      });
      if (name === "reduce" || name === "reduceRight") {
        copy(returned, result);
        // Without a start value the first element is one.
        if (args[1]) copy(slotOf(args[1]), result);
        else eachThing(object, (list) => copy(list.all, result));
        eachThing(value, (callback) => callback.params?.[0] && copy(result, callback.params[0]));
      } else if (name === "map" || name === "flatMap") {
        if (name === "flatMap") put(result, listOfAny(returned, elementsOf(returned)));
        else {
          put(result, listOfAny(returned));
          eachThing(object, (list) => {
            // As many elements as the list has, each any of what the callback returns.
            const made = derive(list, () => (itemsOf(list) ?? [NOTHING]).map((item) => (item === NOTHING ? item : returned)), [returned]);
            each(returned, () => rebuild(made));
            put(result, made);
          });
        }
      }
    }
    /** What the arguments of `concat` add to the list, and the elements they hold. */
    const parts = name === "concat" ? args.map((arg) => (arg.type === "SpreadElement" ? NOTHING : slotOf(arg))) : [];
    const partsAll = parts.length > 0 ? newSlot() : NOTHING;
    for (const part of parts) {
      each(part, (value) => {
        if (typeof value === "string") put(partsAll, value);
        else copy(value.all, partsAll);
      });
    }
    eachThing(object, (list) => {
      if (!list.list) return;
      const items = (): readonly Slot[] => itemsOf(list) ?? [NOTHING];
      if (IN_PLACE.has(name)) change(list, name, args.length === 0);
      switch (name) {
        case "push":
          for (const arg of argumentsOf(args)) append(list, node, arg);
          return;
        case "unshift":
          for (const arg of argumentsOf(args).reverse()) append(list, node, arg, -1);
          return;
        case "fill":
        case "add":
          if (first && first.type !== "SpreadElement" && (name === "fill" || list.collection === "set")) append(list, node, slotOf(first));
          return;
        case "set":
          if (list.collection === "map" && first && args[1] && args[1].type !== "SpreadElement")
            setEntry(list, slotOf(first), keysOf(first, true), slotOf(args[1]));
          return;
        case "get":
          if (list.collection === "map")
            for (const key of (first && keysOf(first, true)) ?? [undefined]) copy(key === undefined ? list.all : field(list, key), result);
          return;
        case "values":
          put(result, listOfAny(list.all));
          return;
        case "keys":
          if (list.collection) put(result, listOfAny(list.collection === "map" ? list.names : list.all));
          return;
        case "entries": {
          const pair = newSlot();
          put(pair, listOf([list.collection === "map" ? list.names : NOTHING, list.all]));
          put(result, listOfAny(pair));
          return;
        }
        case "flat":
          put(result, listOfAny(list.all, elementsOf(list.all)));
          return;
        case "at": {
          const at = numberOf(first);
          if (at !== undefined && at >= 0) elementOf(list, at, result);
          else copy(list.all, result);
          return;
        }
        case "pop":
        case "shift":
        case "find":
        case "findLast":
          copy(list.all, result);
          return;
        case "filter":
          put(result, derive(list, items));
          return;
        case "sort":
        case "toSorted":
          put(
            result,
            derive(list, () => (args.length > 0 ? [NOTHING] : sorted(items()))),
          );
          return;
        case "reverse":
        case "toReversed":
          put(
            result,
            derive(list, () => [...items()].reverse()),
          );
          return;
        case "slice":
        case "splice": {
          const [from, to] = args.map(numberOf);
          const end = to === undefined ? undefined : name === "slice" ? to : (from ?? 0) + to;
          // slice(n, m) of a list written in the script holds those elements only.
          const exact = name === "slice" && list.own && args.every((arg) => (numberOf(arg) ?? -1) >= 0);
          put(
            result,
            derive(list, () => items().slice(from, end), exact ? [...list.own!.slice(from, end), list.later] : undefined),
          );
          // splice(i, n, more…) also puts the others in the list.
          if (name === "splice") for (const arg of argumentsOf(args.slice(2))) append(list, node, arg);
          return;
        }
        case "concat": {
          const made = derive(list, () => [...items(), ...parts.flatMap(partItems)]);
          copy(partsAll, made.all);
          each(partsAll, () => rebuild(made));
          put(result, made);
          return;
        }
        case "join":
        case "toString": {
          const separator = name === "join" && first && first.type !== "SpreadElement" ? slotOf(first) : undefined;
          const build = building([list.all, ...(separator ? [separator] : [])], () => {
            const known = items();
            const orders = [known];
            if (list.turns?.has("reverse")) orders.push([...known].reverse());
            if (list.turns?.has("sort")) orders.push(sorted(known));
            for (const order of orders) compose(order, separator ? textsIn(separator) : [","], result);
          });
          (list.changed ??= new Set()).add(build);
        }
      }
    });
  };

  /** A whole number written in the script: `2`, `-1`, or a variable that is only ever given one. */
  const numberOf = (node: AnyNode | undefined): number | undefined => {
    if (!node) return undefined;
    const n = unwrap(node);
    if (n.type === "Literal" && typeof n.value === "number") return n.value;
    if (n.type === "UnaryExpression" && n.operator === "-" && n.argument.type === "Literal" && typeof n.argument.value === "number") return -n.argument.value;
    if (n.type !== "Identifier") return undefined;
    const [definition, other] = scopes.resolve(n)?.definitions ?? [];
    const written = !other && definition?.kind === "init" ? definition.value : undefined;
    return written?.type === "Literal" && typeof written.value === "number" ? written.value : undefined;
  };

  /** The string methods whose result is a text, or a list of texts, made of what the script holds. */
  const textCall = (node: CallExpression, name: string, object: Slot, result: Slot): void => {
    const args = node.arguments;
    const numbers = args.map(numberOf);
    const callee = unwrap(node.callee) as MemberExpression;
    if (name === "fromCharCode" && numbers.every((n) => n !== undefined)) {
      if (globalOf(callee.object) === "String") putText(result, String.fromCharCode(...(numbers as number[]).slice(0, MAX_BUILT_LENGTH)));
      return;
    }
    const simple = TEXT_METHODS.get(name);
    if (simple) {
      const given = numbers.filter((n) => n !== undefined);
      if (given.length !== args.length) return;
      building([object], () => {
        for (const text of textsIn(object)) {
          read(text.length);
          putText(result, simple(text, given));
        }
      });
      return;
    }
    if (name === "concat") {
      const parts = [object, ...args.map((arg) => (arg.type === "SpreadElement" ? NOTHING : operand(arg)))];
      building(parts, () => compose(parts, [""], result));
      return;
    }
    if (name === "split") {
      const separator = args[0] && args[0].type !== "SpreadElement" ? slotOf(args[0]) : NOTHING;
      const done = new Map<string, Set<string>>();
      let count = 0;
      building([object, separator], () => {
        for (const [text, by] of combinations([textsIn(object), textsIn(separator)]) as Array<[string, string]>) {
          let texts = done.get(by);
          if (!texts) done.set(by, (texts = new Set()));
          if (texts.has(text) || count >= MAX_TEXTS) continue;
          count++;
          texts.add(text);
          read(text.length);
          put(result, listOf(text.split(by).map(constant)));
        }
      });
      return;
    }
    if (name === "replace" || name === "replaceAll") {
      const [from, to] = args;
      if (!from || !to || from.type === "SpreadElement" || to.type === "SpreadElement") return;
      const pattern = from.type === "Literal" && from.regex ? plainPattern(from.regex) : undefined;
      const search = pattern ? constant("") : slotOf(from);
      const replacement = slotOf(to);
      const every = pattern ? pattern.global : name === "replaceAll";
      building([object, search, replacement], () => {
        for (const [text, by, what] of combinations([object, replacement, search].map(textsIn)) as Array<[string, string, string]>) {
          // A `$` in the replacement may stand for a part of the text.
          if (text.length > MAX_BUILT_LENGTH || by.includes("$")) continue;
          read(text.length * (1 + (pattern ? Math.min(pattern.source.length, MAX_BUILT_LENGTH) : 0)));
          const times = !every ? 1 : pattern ? (text.match(pattern)?.length ?? 0) : text.split(what).length;
          if (text.length + times * by.length > 2 * MAX_BUILT_LENGTH) continue;
          putText(result, pattern || !every ? text.replace(pattern ?? what, by) : text.split(what).join(by));
        }
      });
    }
  };

  /** Fills the slot of an expression from its parts. */
  const fill = (node: AnyNode, slot: Slot): void => {
    switch (node.type) {
      case "TemplateLiteral": {
        const parts = node.quasis.flatMap((quasi, i) => {
          const text = constant(quasi.value.cooked ?? quasi.value.raw);
          const expression = node.expressions[i];
          return expression ? [text, operand(expression)] : [text];
        });
        building(parts, () => compose(parts, [""], slot));
        return;
      }
      case "BinaryExpression":
        if (node.operator === "+") plus(node, slot);
        return;
      case "ThisExpression": {
        const fn = functionOf.get(node);
        if (fn) copy(functionThing(fn).self!, slot);
        return;
      }
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        put(slot, functionThing(node));
        return;
      case "ArrayExpression": {
        const elements = node.elements.map((element) => element ?? undefined);
        if (elements.some((element) => element?.type === "SpreadElement")) {
          // What follows a spread element stands at an index the analyzer does not know; alone, its
          // order is that of the one list it spreads.
          const given = elements.filter((element) => element !== undefined);
          const all = argumentsOf(given);
          const thing = listOfAny(...all);
          const spread = given.map((element, i) => (element.type === "SpreadElement" ? slotOf(element.argument) : all[i]!));
          thing.items = () =>
            withAdded(
              thing,
              spread.flatMap((item, i) => (given[i]!.type === "SpreadElement" ? partItems(item) : [item])),
            );
          each(thing.all, () => rebuild(thing));
          put(slot, thing);
        } else put(slot, listOf(elements.map((element) => (element ? slotOf(element) : NOTHING))));
        return;
      }
      case "ObjectExpression": {
        const thing = newThing();
        for (const property of node.properties) {
          if (property.type !== "Property") {
            const from = slotOf(property.argument);
            if (from !== NOTHING) inherit(thing, mergedOf(from));
            continue;
          }
          if (property.kind === "set") continue;
          const names = keysOf(property.key, property.computed);
          let value = slotOf(property.value);
          if (property.kind === "get") {
            // A getter's value is what it returns.
            const getter = value;
            value = newSlot();
            const returned = value;
            eachThing(getter, (fn) => fn.returns && copy(fn.returns, returned));
          }
          if (names) for (const name of names) setField(thing, name, value);
          else setAny(thing, property.key, value);
        }
        put(slot, thing);
        return;
      }
      case "MemberExpression":
        load(slotOf(node.object), memberKeys(node), slot);
        return;
      case "CallExpression":
        call(node, slot);
        return;
      case "NewExpression":
        construct(node, slot);
        return;
      case "ConditionalExpression":
        copy(slotOf(node.consequent), slot);
        copy(slotOf(node.alternate), slot);
        return;
      case "LogicalExpression":
        copy(slotOf(node.left), slot);
        copy(slotOf(node.right), slot);
        return;
      case "SequenceExpression":
        copy(slotOf(node.expressions[node.expressions.length - 1]!), slot);
        return;
      case "AssignmentExpression":
        if (node.operator === "+=") copy(slotOf(node.left as AnyNode), slot);
        else copy(slotOf(node.right), slot);
        return;
      case "AwaitExpression":
        copy(slotOf(node.argument), slot);
        return;
    }
  };

  /** A part of a `+` or a template: its slot, or a literal number as the text it gives. */
  const operand = (node: AnyNode): Slot => {
    const n = unwrap(node);
    return n.type === "Literal" && typeof n.value === "number" ? constant(String(n.value)) : slotOf(n);
  };

  /** A chain of `+` is built as one text: `a + b + c` does not build `a + b` on the way. */
  const plus = (node: AnyNode, slot: Slot): void => {
    const parts: Slot[] = [];
    const stack: AnyNode[] = [node];
    while (stack.length > 0) {
      const n = unwrap(stack.pop()!);
      if (n.type === "BinaryExpression" && n.operator === "+") stack.push(n.right, n.left as AnyNode);
      else parts.push(operand(n));
    }
    building(parts, () => compose(parts, [""], slot));
  };

  let filling = false;
  const slotOf = (expr: AnyNode): Slot => {
    const node = unwrap(expr);
    if (node.type === "Literal") return typeof node.value === "string" ? constant(node.value) : NOTHING;
    if (node.type === "Identifier") {
      const binding = scopes.resolve(node);
      return binding ? slotOfVariable(binding) : NOTHING;
    }
    let slot = slots.get(node);
    if (!slot) {
      slots.set(node, (slot = newSlot()));
      unfilled.push([node, slot]);
    }
    // In a loop, not by recursion: an expression may be nested at any depth.
    if (!filling) {
      filling = true;
      for (let next = unfilled.pop(); next; next = unfilled.pop()) fill(...next);
      filling = false;
    }
    return slot;
  };

  /** The huge tables the script names, also by a text that values.ts builds. */
  const named = (): string[] => {
    if (!names) {
      const texts = written.flatMap((node) => (node.type === "Literal" ? [node.value as string] : (wanted.stringsOf(node) ?? [])));
      names = [...new Set(texts)].filter((text) => rank(text) === "huge");
    }
    return names;
  };

  /** What the statements do: writes, calls, returns and loops, once for the whole script. */
  const gather = (root: Program): void => {
    // `part`: the node is a part of a `+` or a template, whose text is read as a whole.
    const stack: Array<{ node: AnyNode; fn: FunctionNode | undefined; self: FunctionNode | undefined; part: boolean }> = [
      { node: root, fn: undefined, self: undefined, part: false },
    ];
    const all: Array<[GatheredNode, FunctionNode | undefined]> = [];
    while (stack.length > 0) {
      const { node, fn, self, part } = stack.pop()!;
      nodes++;
      const inner = isFunction(node) ? node : fn;
      // An arrow function has its outer function's `this`.
      const own = isFunction(node) && node.type !== "ArrowFunctionExpression" ? node : self;
      if (node.type === "ThisExpression" && self) functionOf.set(node, self);
      const built = node.type === "TemplateLiteral" || (node.type === "BinaryExpression" && node.operator === "+");
      if (built ? !part : node.type === "Literal" && typeof node.value === "string") written.push(node);
      if (GATHERED.has(node.type)) all.push([node as GatheredNode, fn]);
      const children = childrenOf(node);
      for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i]!.node, fn: inner, self: own, part: built });
    }
    limit = Math.min(Math.max(MAX_STEPS * nodes, MIN_ALL_STEPS), MAX_ALL_STEPS);
    for (const [node, fn] of all) gatherOne(node, fn);
  };

  // A case for each of GATHERED's types and for no other: the compiler refuses the rest.
  const gatherOne = (node: GatheredNode, fn: FunctionNode | undefined): void => {
    switch (node.type) {
      case "VariableDeclarator":
        if (node.init) bind(node.id, slotOf(node.init));
        return;
      case "AssignmentExpression": {
        if (node.operator !== "+=") {
          if (!/^[-*/%&|^<>]+=$/.test(node.operator) || /^(?:&&|\|\|)=$/.test(node.operator)) bind(node.left, slotOf(node.right));
          return;
        }
        const sum = newSlot();
        const parts = [slotOf(node.left as AnyNode), operand(node.right)];
        building(parts, () => compose(parts, [""], sum));
        bind(node.left, sum);
        return;
      }
      case "ForOfStatement":
      case "ForInStatement": {
        const target = node.left.type === "VariableDeclaration" ? node.left.declarations[0]!.id : node.left;
        const value = newSlot();
        if (node.type === "ForOfStatement") copy(elementsOf(slotOf(node.right)), value);
        else eachThing(slotOf(node.right), (thing) => copy(thing.names, value));
        bind(target, value);
        return;
      }
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        const thing = functionThing(node);
        if (node.type !== "ArrowFunctionExpression" && node.id) {
          const binding = scopes.resolve(node.id);
          if (binding) put(slotOfVariable(binding), thing);
        }
        if (node.body.type !== "BlockStatement") copy(slotOf(node.body), thing.returns!);
        return;
      }
      case "ReturnStatement":
        if (fn && node.argument) copy(slotOf(node.argument), functionThing(fn).returns!);
        return;
      case "CallExpression":
        slotOf(node);
        return;
      default:
        node satisfies never;
    }
  };

  /** Passes every new value on, and builds the texts that depend on one, until nothing changes. */
  const settle = (): void => {
    while (steps <= limit && (fresh.length > 0 || due.length > 0)) {
      for (let next = fresh.pop(); next && steps <= limit; next = fresh.pop()) {
        const [slot, value] = next;
        (slot.passed ??= []).push(value);
        if (slot.copies) for (const to of slot.copies) put(to, value);
        // A use added meanwhile gets the value from `passed`.
        const count = slot.uses?.length ?? 0;
        for (let i = 0; i < count && steps <= limit; i++) {
          steps++;
          slot.uses![i]!(value);
        }
        slot.builds?.forEach(queue);
      }
      // Texts are built once every value that is known so far has arrived.
      for (const build of due.splice(0)) {
        build.queued = false;
        if (steps++ > limit) continue;
        build.run();
      }
    }
  };

  let ready = false;
  return {
    textsOf(expr) {
      if (!ready) {
        ready = true;
        gather(program);
      }
      const slot = slotOf(expr);
      settle();
      const texts = textsIn(slot);
      // Out of steps: any of the huge tables the script names may be the one.
      if (steps > limit) texts.push(...named());
      return { huge: texts.filter((text) => rank(text) === "huge"), large: texts.filter((text) => rank(text) === "large") };
    },
    cost: () => ({ steps, nodes }),
  };
}

const isIndex = (name: string): boolean => /^\d+$/.test(name);

/** String methods that take numbers only, and give a text made of the receiver's. */
const TEXT_METHODS = new Map<string, (text: string, args: readonly number[]) => string>([
  ["toLowerCase", (text) => text.toLowerCase()],
  ["toUpperCase", (text) => text.toUpperCase()],
  ["toLocaleLowerCase", (text) => text.toLowerCase()],
  ["toLocaleUpperCase", (text) => text.toUpperCase()],
  ["trim", (text) => text.trim()],
  ["trimStart", (text) => text.trimStart()],
  ["trimEnd", (text) => text.trimEnd()],
  ["toString", (text) => text],
  ["valueOf", (text) => text],
  ["slice", (text, args) => text.slice(...(args as [number?, number?]))],
  ["substring", (text, args) => text.substring(...(args as [number, number?]))],
  ["substr", (text, args) => text.substr(...(args as [number, number?]))],
  ["charAt", (text, args) => text.charAt(args[0] ?? 0)],
]);

/** A regular expression with no repetition, group or alternative: it is matched in one pass. */
function plainPattern(regex: { pattern: string; flags: string }): RegExp | undefined {
  if (/[*+?{(|]/.test(regex.pattern.replace(/\\./g, ""))) return undefined;
  try {
    return new RegExp(regex.pattern, regex.flags);
  } catch {
    return undefined;
  }
}
