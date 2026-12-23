// The members and globals a script writes, by name (FIX-198): a class's or a script include's name
// proves that a value is no record only while the script writes nothing there (condition-names.ts).
// Pure: no I/O.
//
// Every place that writes counts: an assignment, a destructuring pattern, the head of a `for…in` or
// a `for…of`, an update, and `Object.assign`. A write under a key the analyzer cannot read counts
// for every name, unless it is on a record or on a variable that holds only literals of the script's,
// or what it writes is text: neither changes what a class or a global is.

import type { AnyNode, Identifier, MemberExpression } from "../../../vendor/acorn/acorn.mjs";
import { isFunction, parentMap, staticPropertyName, unwrap } from "../ast.js";
import type { Binding } from "../scope.js";
import { aliasedGlobalName, globalName } from "../values.js";
import type { FinishContext } from "../walk.js";
import { ELEMENT_CALLBACKS } from "./table-args.js";

export interface ScriptWrites {
  /** Something other than text may be written under a name of the path (`x_acme.Db`). */
  has(path: string): boolean;
  /** The members written under that name. */
  of(name: string): readonly MemberExpression[];
  /** The script writes a member whose name the analyzer cannot read on more than its own literals and records. */
  unread(): boolean;
  /** The script may give an object another prototype, or a member that is computed. */
  reshapes(): boolean;
  /** The script may replace what the platform's lists, texts or `gs`, `JSON` and `A4S` do. */
  builtins(): boolean;
  /** The variables of literals that a member with a name the analyzer cannot read is written on: `__proto__` may be one. */
  dynamic(): ReadonlySet<Binding>;
  /** The function may write a parameter through its `arguments`. */
  argumentsOf(fn: AnyNode): boolean;
  /** The function uses its `arguments` for more than their number. */
  usesArguments(fn: AnyNode): boolean;
  /** A member of that name is read as a value, not only called. */
  taken(name: string): boolean;
}

/** Names of the functions, of `Object` and `Reflect` or an object's own, that write members or a prototype unseen. */
const RESHAPING: ReadonlySet<string> = new Set(["__defineGetter__", "__defineSetter__", "__proto__", "defineProperties", "defineProperty", "setPrototypeOf"]);
/** Methods of a list or a text that give a text, a number or a truth value and change nothing. */
export const TEXT_READS: ReadonlySet<string> = new Set([
  "charAt",
  "hasOwnProperty",
  "includes",
  "indexOf",
  "join",
  "lastIndexOf",
  "replace",
  "split",
  "substr",
  "substring",
  "toLowerCase",
  "toString",
  "toUpperCase",
  "trim",
]);
/** Those that give a new list of the same elements. */
export const COPIES: ReadonlySet<string> = new Set(["concat", "slice"]);
/** Members that a use counted as a read (held-lists.ts) may run, on the object itself or as the platform's. */
export const RUN_BY_READS: ReadonlySet<string> = new Set([...TEXT_READS, ...COPIES, ...ELEMENT_CALLBACKS.keys(), "push", "toJSON", "unshift", "valueOf"]);
/** Platform objects whose functions are taken for what they are. */
const PLATFORM: ReadonlySet<string> = new Set(["A4S", "Array", "Boolean", "JSON", "Number", "Object", "String", "gs"]);

/** The node is what an assignment, a pattern, an update or a loop's head writes. */
export function isTarget(node: AnyNode, parents: ReadonlyMap<AnyNode, AnyNode>): boolean {
  const parent = parents.get(node);
  switch (parent?.type) {
    case "AssignmentExpression":
    case "AssignmentPattern":
    case "ForInStatement":
    case "ForOfStatement":
      return parent.left === node;
    case "UpdateExpression":
    case "ArrayPattern":
    case "RestElement":
      return true;
    case "UnaryExpression":
      return parent.operator === "delete";
    case "Property":
      return parent.value === node && parents.get(parent)?.type === "ObjectPattern";
    default:
      return false;
  }
}

export function scriptWrites(ctx: FinishContext): ScriptWrites {
  interface Found {
    readonly named: Map<string, MemberExpression[]>;
    /** Names under which something other than text is written. */
    readonly values: Set<string>;
    readonly taken: Set<string>;
    readonly dynamic: Set<Binding>;
    readonly changed: Set<AnyNode>;
    readonly used: Set<AnyNode>;
    any: boolean;
    unread: boolean;
    reshapes: boolean;
    builtins: boolean;
  }
  let found: Found | undefined;
  const read = (): Found => {
    if (found) return found;
    const parents = parentMap(ctx.program);
    const out: Found = {
      named: new Map(),
      values: new Set(),
      taken: new Set(),
      dynamic: new Set(),
      changed: new Set(),
      used: new Set(),
      any: false,
      unread: false,
      reshapes: false,
      builtins: false,
    };
    found = out;
    const pathOf = (n: AnyNode): string[] | undefined => {
      const path = (globalName(n, ctx.scopes) ?? aliasedGlobalName(n, ctx.scopes))?.replace(/^(?:global|globalThis)\.(?=.)/, "").split(".");
      return path?.[0] === "arguments" ? undefined : path;
    };
    /** A text, a number or a truth value, or a parameter of the script, which is given as JSON. */
    const isText = (n: AnyNode): boolean =>
      ["Literal", "TemplateLiteral", "BinaryExpression", "UnaryExpression", "UpdateExpression"].includes(n.type) ||
      pathOf(n)?.slice(0, 2).join(".") === "A4S.params" ||
      ctx.valueOf(n).every((v) => v.kind === "Str");
    const isLiteral = (n: AnyNode): boolean => n.type === "ObjectExpression" || n.type === "ArrayExpression";
    const literals = new Map<Binding, boolean>();
    /** The variable of the script's that `n` is, when it holds literals only: no class, no prototype and no global object. */
    const literalIn = (n: AnyNode): Binding | undefined => {
      const binding = n.type === "Identifier" ? ctx.scopes.resolve(n) : undefined;
      if (!binding) return undefined;
      if (!literals.has(binding)) {
        const values = binding.definitions.map((d) => ((d.kind === "init" || d.kind === "assign") && d.value ? unwrap(d.value) : undefined));
        literals.set(binding, values.length > 0 && values.every((v) => v !== undefined && isLiteral(v)));
      }
      return literals.get(binding) ? binding : undefined;
    };
    /** A write of a member of `n` under any name changes no class and no global. */
    const isOwn = (n: AnyNode): boolean => isLiteral(n) || literalIn(n) !== undefined || ctx.valueOf(n).every((v) => v.kind === "GR");
    /** The variable is a class or a function of the script by its own name. */
    const isClass = (n: AnyNode): boolean => {
      const binding = n.type === "Identifier" ? ctx.scopes.resolve(n) : undefined;
      return (
        binding !== undefined &&
        binding.definitions.every((d) => {
          const value = d.kind === "class" || d.kind === "function" ? d.node : d.value && unwrap(d.value);
          if (!value || d.kind === "param") return false;
          return (
            isFunction(value) ||
            value.type.startsWith("Class") ||
            (value.type === "CallExpression" && globalName(unwrap(value.callee), ctx.scopes) === "Class.create")
          );
        })
      );
    };
    const onArguments = (id: Identifier): void => {
      let fn = parents.get(id);
      while (fn && !(isFunction(fn) && fn.type !== "ArrowFunctionExpression")) fn = parents.get(fn);
      if (!fn) return;
      const parent = parents.get(id)!;
      const member = parent.type === "MemberExpression" && parent.object === id ? parent : undefined;
      if (member && staticPropertyName(member) === "length" && !isTarget(member, parents)) return;
      out.used.add(fn);
      // `f.apply(this, arguments)` hands on what they hold.
      const callee = parent.type === "CallExpression" && parent.arguments[1] === id ? unwrap(parent.callee) : undefined;
      if (callee?.type === "MemberExpression" && staticPropertyName(callee) === "apply") return;
      const around = member && parents.get(member);
      const called = (around?.type === "CallExpression" && around.callee === member) || (around?.type === "TaggedTemplateExpression" && around.tag === member);
      if (!member || called || isTarget(member, parents)) out.changed.add(fn);
    };
    const onMember = (node: MemberExpression, parent: AnyNode): void => {
      const known = staticPropertyName(node);
      const names = known !== undefined ? [known] : ctx.valueOf(node.property).map((v) => (v.kind === "Str" ? v.value : undefined));
      const object = unwrap(node.object);
      // `f.arguments[0] = …` writes a parameter of a function the analyzer does not look for.
      if (names.some((name) => name !== undefined && (RESHAPING.has(name) || name === "arguments"))) out.reshapes = out.any = true;
      if (!isTarget(node, parents)) {
        const callee = parent.type === "CallExpression" && parent.callee === node;
        if (!callee && !(parent.type === "MemberExpression" && parent.object === node)) for (const name of names) if (name !== undefined) out.taken.add(name);
        const from = pathOf(object)?.join(".");
        if (from !== "Object" && from !== "Reflect") return;
        if (names.includes(undefined)) out.reshapes = out.any = true;
        if (!names.includes("assign") && !names.includes("set")) return;
        const into = callee ? parent.arguments[0] : undefined;
        if (!into || into.type === "SpreadElement" || !isOwn(unwrap(into))) out.any = true;
        return;
      }
      const value = parent.type === "AssignmentExpression" && parent.operator === "=" ? unwrap(parent.right) : undefined;
      const text = value !== undefined && isText(value);
      const path = pathOf(object);
      // A method that nothing here relies on may be added to a prototype.
      const added = path?.[1] === "prototype" && path.length === 2 && names.every((name) => name !== undefined && !RUN_BY_READS.has(name));
      if (path && PLATFORM.has(path[0]!) && !added) out.builtins = out.any = true;
      for (const name of names) {
        if (name === undefined) {
          const holder = literalIn(object);
          if (holder && !text) out.dynamic.add(holder);
          if (isOwn(object)) continue;
          out.unread = true;
          if (!text) out.any = true;
          continue;
        }
        const held = out.named.get(name);
        if (held) held.push(node);
        else out.named.set(name, [node]);
        if (text) continue;
        out.values.add(name);
        // Another prototype for a class: by its own name it is that one's, a literal is no record, any other may be any class's.
        if (name !== "prototype" || isClass(object) || (value && isLiteral(value))) continue;
        if (path) for (const part of path) out.values.add(part);
        else out.reshapes = out.any = true;
      }
    };
    for (const [node, parent] of parents) {
      if (node.type === "MemberExpression") onMember(node, parent);
      else if (node.type === "Identifier" && node.name === "arguments" && !ctx.scopes.resolve(node)) {
        if (!(parent.type === "MemberExpression" && parent.property === node && !parent.computed)) onArguments(node);
      } else if (node.type === "Identifier" && node.name === "__proto__") out.reshapes = out.any = true;
      else if (node.type === "Literal" && typeof node.value === "string" && RESHAPING.has(node.value)) out.reshapes = out.any = true;
      else if (node.type === "Property" && parent.type === "ObjectPattern" && !node.computed) {
        const name = node.key.type === "Identifier" ? node.key.name : node.key.type === "Literal" ? String(node.key.value) : "";
        out.taken.add(name);
        if (RESHAPING.has(name)) out.reshapes = out.any = true;
        if (name === "assign") out.any = true;
      }
    }
    // A name written without a declaration is a global's.
    for (const binding of ctx.scopes.bindings) if (binding.kind === "implicit" && binding.definitions.length > 0) out.values.add(binding.name);
    return out;
  };
  return {
    has(path) {
      const { any, values } = read();
      return any || path.split(".").some((name) => values.has(name));
    },
    of: (name) => read().named.get(name) ?? [],
    unread: () => read().unread || read().any,
    reshapes: () => read().reshapes,
    builtins: () => read().builtins,
    dynamic: () => read().dynamic,
    argumentsOf: (fn) => read().changed.has(fn),
    usesArguments: (fn) => read().used.has(fn),
    taken: (name) => read().taken.has(name),
  };
}
