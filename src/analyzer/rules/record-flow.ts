// Where the script takes a variable's value (FIX-111), for the preference records of
// property-rows.ts: each use of a variable, and of a record's member, with the place its value goes
// to. Pure: no I/O.
//
// The rule joins a walk and keeps, per use, the first node around it that does more than pass the
// value on (`p || q`, `c ? p : q`, `(x, p)`, parentheses), and how it holds the value. What becomes
// of the value there is the reader's question, asked after the walk.

import type { AnyNode, CallExpression, MemberExpression } from "../../../vendor/acorn/acorn.mjs";
import { isFunction, isVariableName, staticPropertyName } from "../ast.js";
import type { Binding, ScopeAnalysis } from "../scope.js";
import type { WalkContext, WalkRule } from "../walk.js";
import { unwrap } from "./records.js";

/** A use of a value: the node that gets it, and where that stands. */
export interface Use {
  /** The node whose value goes there: the use itself, or what passes it on. */
  readonly node: AnyNode;
  /** What gets it; undefined when the value is dropped or only tested. */
  readonly into: AnyNode | undefined;
  /** The value is one of several, or the value of a larger expression: not the use's own place. */
  readonly passed: boolean;
  /** A template that holds the value is a tag's argument. */
  readonly tagged: boolean;
  /** The object or array written there that holds the value, the outermost; the value itself without one. */
  readonly holder: AnyNode;
  /** What gets the holder. */
  readonly gets: AnyNode | undefined;
  /** The script's own `return`, outside any function, gives it to the wrapper: by itself, or in an object or an array written there. */
  readonly returned: boolean;
  /** The function of the script whose result the holder is, by a `return` or as an arrow function's body. */
  readonly resultOf: AnyNode | undefined;
  /** The loops of its function around it, and the function. */
  readonly loops: readonly AnyNode[];
  readonly fn: AnyNode;
}

export interface RecordFlow {
  readonly rule: WalkRule;
  /** The uses of a variable's value, in source order: every reference but the ones that only write it. */
  usesOf(binding: Binding): readonly Use[];
  /** Where the value of a member, of a call by a name or of a function written there, or of a list's `sort`, `reverse` or `slice` goes. */
  useOf(node: MemberExpression | CallExpression): Use | undefined;
  /** The variable of a function's parameter at a position; undefined when it has none, "lost" when the value is not followed there. */
  parameterAt(fn: AnyNode, index: number): Binding | "lost" | undefined;
}

/** Methods of a list whose result holds its elements. */
const COPIES: ReadonlySet<string> = new Set(["sort", "reverse", "slice"]);

/** True when `child` of `parent` is tested there: its value goes no further. */
const isTest = (parent: AnyNode, child: AnyNode): boolean => "test" in parent && parent.test === child;

function useAt(node: AnyNode, ctx: WalkContext): Use {
  const around = ctx.ancestors;
  const fn = ctx.fn.node;
  const loops = ctx.loops.filter((loop) => loop.fn.node === fn).map((loop) => loop.node);
  let child = node;
  let passed = false;
  const dropped = (): Use => ({
    node: child,
    into: undefined,
    passed,
    tagged: false,
    holder: child,
    gets: undefined,
    returned: false,
    resultOf: undefined,
    loops,
    fn,
  });
  let i = around.length - 1;
  for (; i >= 0; i--) {
    const parent = around[i]!;
    if (unwrap(parent) === parent) {
      if (isTest(parent, child)) return dropped();
      if (parent.type === "SequenceExpression") {
        if (parent.expressions[parent.expressions.length - 1] !== child) return dropped();
      } else if (parent.type !== "LogicalExpression" && parent.type !== "ConditionalExpression") break;
      passed = true;
    }
    child = parent;
  }
  const into = around[i];
  const tagged = into?.type === "TemplateLiteral" && around[i - 1]?.type === "TaggedTemplateExpression";
  return { node: child, into: into?.type === "ExpressionStatement" ? undefined : into, passed, tagged, ...holderOf(around, i, child, fn), loops, fn };
}

/**
 * Where the value of `child`, whose parent is `around[at]`, goes with the objects and arrays written
 * around it: the outermost of them, and what gets that.
 */
function holderOf(around: readonly AnyNode[], at: number, child: AnyNode, fn: AnyNode): Pick<Use, "holder" | "gets" | "returned" | "resultOf"> {
  let holder = child;
  for (let i = at; i >= 0; i--) {
    const parent = around[i]!;
    const holds =
      (parent.type === "Property" && parent.value === holder && around[i - 1]?.type === "ObjectExpression") ||
      parent.type === "ObjectExpression" ||
      parent.type === "ArrayExpression" ||
      parent.type === "ParenthesizedExpression" ||
      parent.type === "LogicalExpression" ||
      (parent.type === "ConditionalExpression" && parent.test !== holder);
    if (!holds) {
      const isResult = parent.type === "ReturnStatement" || (parent.type === "ArrowFunctionExpression" && parent.body === holder);
      const resultOf = isResult && isFunction(fn) ? fn : undefined;
      return { holder, gets: parent, returned: isResult && !resultOf, resultOf };
    }
    holder = parent;
  }
  return { holder, gets: undefined, returned: false, resultOf: undefined };
}

export function recordFlow(scopes: ScopeAnalysis): RecordFlow {
  const uses = new Map<Binding, Use[]>();
  const members = new Map<AnyNode, Use>();
  /** The functions that read `arguments`, through which a parameter is reached without its name. */
  const readsArguments = new Set<AnyNode>();
  /** The script reads a member `arguments`, which may be a running function's. */
  let readsAnyArguments = false;

  /** True where a name only gets a value: a declaration, `p = …`, a parameter. */
  const isWritten = ({ parent, key }: WalkContext): boolean =>
    (parent?.type === "VariableDeclarator" && key === "id") ||
    (parent?.type === "AssignmentExpression" && key === "left" && parent.operator === "=") ||
    (parent !== undefined && isFunction(parent) && (key === "id" || key === "params"));

  return {
    rule: {
      name: "record-flow",
      enter: {
        Identifier(node, ctx) {
          if (!isVariableName(ctx.parent, ctx.key)) return;
          const binding = ctx.binding(node);
          if (!binding) {
            if (node.name !== "arguments") return;
            // An arrow function has no `arguments` of its own: it is the enclosing function's.
            const owner = [...ctx.ancestors].reverse().find((a) => a.type === "FunctionDeclaration" || a.type === "FunctionExpression");
            if (owner) readsArguments.add(owner);
            return;
          }
          if (isWritten(ctx)) return;
          const list = uses.get(binding);
          if (list) list.push(useAt(node, ctx));
          else uses.set(binding, [useAt(node, ctx)]);
        },
        MemberExpression(node, ctx) {
          members.set(node, useAt(node, ctx));
          readsAnyArguments ||= staticPropertyName(node) === "arguments";
        },
        CallExpression(node, ctx) {
          const callee = unwrap(node.callee);
          const ofMember = callee.type === "MemberExpression" && (isFunction(unwrap(callee.object)) || COPIES.has(staticPropertyName(callee) ?? ""));
          if (callee.type === "Identifier" || isFunction(callee) || ofMember) members.set(node, useAt(node, ctx));
        },
      },
    },
    usesOf: (binding) => uses.get(binding) ?? [],
    useOf: (node) => members.get(node),
    parameterAt(fn, index) {
      // A generator's or an async function's body runs later than its call.
      if (!isFunction(fn) || fn.generator || fn.async || readsAnyArguments || readsArguments.has(fn)) return "lost";
      if (fn.params.slice(0, index + 1).some((param) => param.type === "RestElement")) return "lost";
      const param = fn.params[index];
      if (!param) return undefined;
      return (param.type === "Identifier" && scopes.resolve(param)) || "lost";
    },
  };
}
