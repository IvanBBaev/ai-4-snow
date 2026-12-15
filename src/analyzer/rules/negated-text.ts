// Where the strings of a script that negate a condition go (FIX-120), for the query reader of
// conditions.ts. Pure: no I/O.
//
// The reader takes a part of an encoded query that it cannot read for a value. That holds only
// while no string the script spells can be that part with a condition in it
// (`'state=1' + extra`, `extra` being `'^assigned_to!=…'` given to a function). So each string that
// negates a condition is followed up from where it is written: into variables, lists, the script's
// functions and what they return. It ends well where nothing of it gets into a query (a log, a
// comparison, an error, the script's result, a record's value) or where the reader reads it itself.
// It ends badly where a query may get it as a part that is not read, and wherever this module does
// not follow it. Each node is passed at most once per Form, so the work is linear.

import type { AnyNode, Identifier } from "../../../vendor/acorn/acorn.mjs";
import { childrenOf, isFunction, staticPropertyName, type FunctionNode } from "../ast.js";
import type { Binding } from "../scope.js";
import type { FinishContext } from "../walk.js";
import { unwrap } from "./records.js";
import { ELEMENT_CALLBACKS } from "./table-args.js";

/** What the module needs of conditions.ts. */
export interface TextContext {
  readonly ctx: FinishContext;
  globalOf(node: AnyNode): string | undefined;
  /** Whether `method` adds a condition. */
  adds(method: string | undefined): boolean;
  /** Whether the conditions added on `receiver` are read: it is a record's, or may be one's. */
  isQuery(receiver: AnyNode): boolean;
}

/** Text that negates a condition of an encoded query. */
const NEGATION = /!=|<>|NOT ?(?:IN|LIKE|CONTAIN|BETWEEN|SAME|STARTS|ENDS)|DOES NOT|IS NOT(?! ?EMPTY)/;
/** Platform functions that write out, queue or count what they are given and return none of it. */
const SINKS: ReadonlySet<string> = new Set([
  "gs.info",
  "gs.warn",
  "gs.error",
  "gs.debug",
  "gs.print",
  "gs.log",
  "gs.addInfoMessage",
  "gs.addErrorMessage",
  "gs.eventQueue",
  "gs.eventQueueScheduled",
  "A4S.count",
]);
/** Globals whose functions only return what they make of their arguments. */
const RETURNING = /^(?:gs\.|A4S\.|JSON\.|(?:String|Number|Boolean|Error|TypeError|RangeError|encodeURIComponent|decodeURIComponent)$)/;
/** Methods of text or a list that return no part of either. */
const TESTS: ReadonlySet<string> = new Set(["indexOf", "lastIndexOf", "includes", "startsWith", "endsWith", "charCodeAt", "test"]);
/** Methods that return text or a list of what they are called on and given. */
const COPIES: ReadonlySet<string> = new Set([
  "slice",
  "concat",
  "toString",
  "split",
  "trim",
  "substring",
  "substr",
  "replace",
  "toLowerCase",
  "toUpperCase",
  "charAt",
  "join",
  "reverse",
  "sort",
]);
const PUSHES: ReadonlySet<string> = new Set(["push", "unshift"]);

/** How the text is held: as written, where the reader reads it; as a whole value it does not read; or as a part of one. */
type Form = 0 | 1 | 2;
const WRITTEN = 0;
const WHOLE = 1;
const PART = 2;

/** The first string that negates a condition and may get into a query unseen, if any. */
export function unseenNegation({ ctx, globalOf, adds, isQuery }: TextContext): AnyNode | undefined {
  const parents = new Map<AnyNode, AnyNode>();
  const usesArguments = new Set<AnyNode>();
  const strings: AnyNode[] = [];
  const stack: Array<{ readonly node: AnyNode; readonly fn: AnyNode | undefined }> = [{ node: ctx.program, fn: undefined }];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const { node, fn } = next;
    const text =
      node.type === "Literal" && typeof node.value === "string"
        ? node.value
        : node.type === "TemplateElement"
          ? (node.value.cooked ?? node.value.raw)
          : undefined;
    if (text !== undefined && NEGATION.test(text)) strings.push(node);
    if (node.type === "Identifier" && node.name === "arguments" && fn) usesArguments.add(fn);
    const inner = isFunction(node) && node.type !== "ArrowFunctionExpression" ? node : fn;
    for (const child of childrenOf(node)) {
      parents.set(child.node, node);
      stack.push({ node: child.node, fn: inner });
    }
  }
  if (strings.length === 0) return undefined;
  strings.sort((a, b) => a.start - b.start);

  const passed: ReadonlyArray<Set<AnyNode>> = [new Set(), new Set(), new Set()];
  const held: ReadonlyArray<Set<Binding>> = [new Set(), new Set(), new Set()];
  let queue: Array<{ readonly node: AnyNode; readonly form: Form }> = [];

  /** The text is in the variable `id` names: every use of it is followed. */
  const into = (id: AnyNode | null | undefined, form: Form): boolean => {
    const binding = id?.type === "Identifier" ? ctx.scopes.resolve(id) : undefined;
    if (!binding) return false;
    if (held[form]!.has(binding)) return true;
    held[form]!.add(binding);
    const own = new Set<Identifier>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
    for (const use of binding.references) if (!own.has(use)) queue.push({ node: use, form });
    return true;
  };
  /** The text is put in the list or object `holder` names, which only the variable holds at first. */
  const intoHolder = (holder: AnyNode): boolean => {
    const n = unwrap(holder);
    const binding = n.type === "Identifier" ? ctx.scopes.resolve(n) : undefined;
    const fresh =
      binding !== undefined &&
      binding.definitions.length > 0 &&
      binding.definitions.every(
        (d) => (d.kind === "init" || d.kind === "assign") && d.value && ["ArrayExpression", "ObjectExpression"].includes(unwrap(d.value).type),
      );
    return fresh && into(n, WHOLE);
  };
  /** The one function of the script `expr` names or is. */
  const ownFunction = (expr: AnyNode): FunctionNode | undefined => {
    const n = unwrap(expr);
    if (isFunction(n)) return n;
    const binding = n.type === "Identifier" ? ctx.scopes.resolve(n) : undefined;
    const only = binding?.definitions.length === 1 ? binding.definitions[0]! : undefined;
    const fn = only?.kind === "function" ? only.node : only?.kind === "init" && only.value ? unwrap(only.value) : undefined;
    return fn && isFunction(fn) ? fn : undefined;
  };
  const intoParameter = (fn: FunctionNode, at: number, form: Form): boolean => {
    if (usesArguments.has(fn) || fn.params.slice(0, at + 1).some((p) => p.type === "RestElement")) return false;
    const param = fn.params[at];
    // A function given more than it has parameters does not see the rest.
    return param === undefined || into(param.type === "AssignmentPattern" ? param.left : param, form);
  };
  const onRecord = (receiver: AnyNode): boolean => ctx.valueOf(receiver).every((v) => v.kind === "GR" || v.kind === "GQ");
  const hidden = (form: Form): Form => (form === WRITTEN ? WHOLE : form);

  /** What becomes of `child`, held in `form`, in its parent: done with, unseen, or held in another form by a node further up. */
  const step = (child: AnyNode, form: Form): "done" | "unseen" | { readonly node: AnyNode; readonly form: Form } => {
    const p = parents.get(child);
    if (!p) return "done";
    const on = (to: Form, node: AnyNode = p): { readonly node: AnyNode; readonly form: Form } => ({ node, form: to });
    const when = (seen: boolean): "done" | "unseen" => (seen ? "done" : "unseen");
    switch (p.type) {
      case "ChainExpression":
      case "ParenthesizedExpression":
      case "LogicalExpression":
        return on(form);
      case "ConditionalExpression":
        return p.test === child ? "done" : on(form);
      case "SequenceExpression":
        return p.expressions[p.expressions.length - 1] === child ? on(hidden(form)) : "done";
      case "TemplateLiteral":
        if (parents.get(p)?.type === "TaggedTemplateExpression") return "unseen";
        return on(form === WRITTEN ? form : PART);
      case "BinaryExpression":
        return p.operator !== "+" ? "done" : on(form === WRITTEN ? form : PART);
      case "UnaryExpression":
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "ForStatement":
      case "SwitchStatement":
      case "SwitchCase":
      case "ExpressionStatement":
      case "ThrowStatement":
        return "done";
      case "ForOfStatement":
      case "ForInStatement": {
        const left = p.left.type === "VariableDeclaration" ? p.left.declarations[0]?.id : p.left;
        return p.right === child ? when(into(left, WHOLE)) : "done";
      }
      case "VariableDeclarator":
        return when(into(p.id, form));
      case "AssignmentExpression": {
        if (p.left === child) return "done";
        if (p.operator !== "=" && p.operator !== "+=") return "unseen";
        const left = unwrap(p.left);
        const kept =
          left.type === "Identifier"
            ? into(left, p.operator === "+=" && form !== WRITTEN ? PART : form)
            : left.type === "MemberExpression" && (onRecord(left.object) || intoHolder(left.object));
        return kept ? on(hidden(form)) : "unseen";
      }
      case "Property":
      case "ObjectExpression":
      case "SpreadElement":
        return on(hidden(form));
      case "ArrayExpression": {
        const member = parents.get(p);
        const call = member && parents.get(member);
        const joined =
          form === WRITTEN &&
          member?.type === "MemberExpression" &&
          member.object === p &&
          staticPropertyName(member) === "join" &&
          call?.type === "CallExpression" &&
          call.callee === member &&
          call.arguments.length <= 1 &&
          call.arguments.every((a) => a.type !== "SpreadElement" && ctx.values.stringOf(a) !== undefined) &&
          p.elements.every((e) => e !== null && e.type !== "SpreadElement");
        // `['state!=7', 'active=true'].join('^')` is read as the text it gives.
        return joined ? on(form, call) : on(hidden(form));
      }
      case "MemberExpression": {
        const outer = parents.get(p);
        if (p.object !== child) {
          // A key: what it names is another value, but a key that is written can be read back.
          const written = outer?.type === "AssignmentExpression" && outer.left === p;
          return when(!written || onRecord(p.object) || intoHolder(p.object));
        }
        const name = staticPropertyName(p) ?? (p.computed ? ctx.values.stringOf(p.property) : undefined);
        if (outer?.type !== "CallExpression" || outer.callee !== p) return name === "length" ? "done" : on(hidden(form));
        if (name === undefined) return "unseen";
        if (TESTS.has(name) || PUSHES.has(name)) return "done";
        // The reader reads the elements of a list it joins, so each is a part of the text.
        if (COPIES.has(name)) return on(name === "join" ? PART : hidden(form), outer);
        const element = ELEMENT_CALLBACKS.get(name);
        const fn = element !== undefined && !name.startsWith("reduce") && outer.arguments[0] ? ownFunction(outer.arguments[0]) : undefined;
        if (!fn || !intoParameter(fn, 0, hidden(form)) || !intoParameter(fn, 2, hidden(form))) return "unseen";
        return on(hidden(form), outer);
      }
      case "NewExpression":
      case "CallExpression": {
        // What a function of the script returns: `into` its name led here.
        if (p.callee === child) return on(hidden(form));
        const callee = unwrap(p.callee);
        const at = (p.arguments as readonly AnyNode[]).indexOf(child);
        if (child.type === "SpreadElement" || p.arguments.slice(0, at).some((a) => a.type === "SpreadElement")) return "unseen";
        const global = globalOf(callee);
        if (global !== undefined) {
          if (SINKS.has(global)) return "done";
          if (global === "GlideQuery.parse") return when(form !== PART);
          if (RETURNING.test(global)) return on(hidden(form));
        }
        const fn = ownFunction(callee);
        if (fn) return when(intoParameter(fn, at, hidden(form)));
        if (callee.type !== "MemberExpression") return "unseen";
        const name = staticPropertyName(callee) ?? (callee.computed ? ctx.values.stringOf(callee.property) : undefined);
        // A value the reader does not read is a query it does not read, but a part of one is taken for a value.
        if (adds(name)) return when(form !== PART && isQuery(callee.object));
        if (name === undefined) return "unseen";
        if (TESTS.has(name) || (onRecord(callee.object) && name !== "call" && name !== "apply" && name !== "bind")) return "done";
        if (PUSHES.has(name)) return when(intoHolder(callee.object));
        return COPIES.has(name) ? on(hidden(form)) : "unseen";
      }
      case "ArrowFunctionExpression":
        return p.body === child ? returned(p, form) : "unseen";
      case "ReturnStatement": {
        let fn: AnyNode | undefined = parents.get(p);
        while (fn && !isFunction(fn)) fn = parents.get(fn);
        // The script's own result.
        return fn ? returned(fn, form) : "done";
      }
      default:
        return "unseen";
    }
  };
  /** The text is what `fn` returns: it goes to where the function is called. */
  const returned = (fn: FunctionNode, form: Form): "done" | "unseen" | { readonly node: AnyNode; readonly form: Form } => {
    if (fn.type === "FunctionDeclaration") return into(fn.id, hidden(form)) ? "done" : "unseen";
    let child: AnyNode = fn;
    let p = parents.get(child);
    while (p && unwrap(p) !== p) p = parents.get((child = p));
    if (p?.type === "VariableDeclarator" && p.id.type === "Identifier") return into(p.id, hidden(form)) ? "done" : "unseen";
    if (p?.type !== "CallExpression") return "unseen";
    if (p.callee === child) return { node: p, form: hidden(form) };
    // `list.map(function (x) { return … })`: an element of what the call returns.
    const callee = unwrap(p.callee);
    return callee.type === "MemberExpression" && ELEMENT_CALLBACKS.has(staticPropertyName(callee) ?? "") && globalOf(callee) === undefined
      ? { node: p, form: hidden(form) }
      : "unseen";
  };

  for (const string of strings) {
    queue = [{ node: string, form: WRITTEN }];
    for (let next = queue.pop(); next; next = queue.pop()) {
      let at: "done" | "unseen" | { readonly node: AnyNode; readonly form: Form } = next;
      while (typeof at !== "string") {
        if (passed[at.form]!.has(at.node)) at = "done";
        else {
          passed[at.form]!.add(at.node);
          at = step(at.node, at.form);
        }
      }
      if (at === "unseen") return string;
    }
  }
  return undefined;
}
