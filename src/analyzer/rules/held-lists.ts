// The list and object literals a variable holds that nothing in the script changes (FIX-198), for
// the names a condition's field may have (condition-names.ts). Pure: no I/O.
//
// Each use of the variable is looked at once, and counts as a read only where it is one listed in
// `readUse`: a use known neither to hand on a part of the list nor to run code of it. A use may also
// put a part of it in a variable, whose uses are then looked at too. Every other use changes it.
// An object with a member that a read of it runs (`toString`, `toJSON`, a `join` of its own) is left
// to the caller: `RUN_BY_READS` (script-writes.ts) names those members.

import type { AnyNode, Identifier } from "../../../vendor/acorn/acorn.mjs";
import { isFunction, parentMap, staticPropertyName, unwrap } from "../ast.js";
import type { Binding } from "../scope.js";
import { aliasedGlobalName, globalName } from "../values.js";
import type { FinishContext } from "../walk.js";
import { multipleRecord } from "./multiple-class.js";
import { COPIES, isTarget, TEXT_READS, type ScriptWrites } from "./script-writes.js";
import { ELEMENT_CALLBACKS } from "./table-args.js";

/** Variables that hold a part of one list, looked at, at most: past it the list may be changed. */
const MAX_HOLDERS = 64;

/** Those that run a function on each element and give none of them back. */
const WALKS: ReadonlySet<string> = new Set(["every", "findIndex", "forEach", "map", "some"]);
/** GlideQuery methods that only read the object of values they write. */
const QUERY_WRITES: ReadonlySet<string> = new Set(["insert", "insertOrUpdate", "update", "updateMultiple"]);
const CONVERSIONS: ReadonlySet<string> = new Set(["Boolean", "Number", "Object.keys", "String", "parseFloat", "parseInt"]);

export interface HeldLists {
  /** The list or object literal the variable holds, when nothing changes its own elements or members; those in them may be. */
  literal(binding: Binding): AnyNode | undefined;
  /** What a list in the variable holds that is filled with `push` or `unshift` and otherwise only read. */
  filled(binding: Binding): readonly AnyNode[] | undefined;
  /** Nothing changes what the variable holds, nor a list or an object in it at any depth. */
  still(binding: Binding): boolean;
}

interface Use {
  /** What becomes of it and of its parts: they are only read, are put in a variable, or are lost sight of. */
  readonly to: "read" | Identifier | undefined;
  /** Its own elements or members stay as they are. */
  readonly kept: boolean;
  /** What `push` or `unshift` adds to it. */
  readonly added?: readonly AnyNode[];
}

export function heldLists(ctx: FinishContext, writes: ScriptWrites): HeldLists {
  const parents = parentMap(ctx.program);
  const globalOf = (n: AnyNode): string | undefined => (globalName(n, ctx.scopes) ?? aliasedGlobalName(n, ctx.scopes))?.replace(/^global\./, "");
  const isPlatform = (n: AnyNode): boolean => ctx.valueOf(n).every((v) => v.kind === "GR" || v.kind === "GQ") || multipleRecord(n, ctx) !== undefined;

  const readUse = (id: Identifier): Use => {
    /** A member of it was read, or an element taken: what is changed from here on is a part of it. */
    let part = false;
    const lost = (): Use => ({ to: undefined, kept: part });
    const read: Use = { to: "read", kept: true };
    const into = (target: AnyNode | null | undefined): Use => (target?.type === "Identifier" ? { to: target, kept: part } : lost());
    let child: AnyNode = id;
    for (let at = parents.get(id); at; child = at, at = parents.get(at)) {
      switch (at.type) {
        case "ParenthesizedExpression":
        case "ChainExpression":
        case "LogicalExpression":
          continue;
        case "ConditionalExpression":
          if (at.test === child) return read;
          continue;
        case "SequenceExpression":
          if (at.expressions[at.expressions.length - 1] !== child) return read;
          continue;
        case "MemberExpression": {
          if (at.object !== child) return read;
          const around = parents.get(at);
          if (isTarget(at, parents) || (around?.type === "TaggedTemplateExpression" && around.tag === at)) return lost();
          if ((around?.type !== "CallExpression" && around?.type !== "NewExpression") || around.callee !== at) {
            part = true;
            continue;
          }
          const name = staticPropertyName(at);
          const args = around.arguments as readonly AnyNode[];
          if (around.type === "NewExpression" || name === undefined) return lost();
          if (TEXT_READS.has(name)) return read;
          if (COPIES.has(name)) {
            part = true;
            at = around;
            continue;
          }
          if ((name === "push" || name === "unshift") && !part && !args.some((a) => a.type === "SpreadElement"))
            return { to: undefined, kept: false, added: args };
          const element = ELEMENT_CALLBACKS.get(name);
          const fn = args[0] && unwrap(args[0]);
          // The callback's parameter after the index is the list itself.
          if (element === undefined || !fn || !isFunction(fn) || writes.usesArguments(fn) || fn.params.length > element + 2) return lost();
          if (fn.params.some((p) => p.type === "RestElement")) return lost();
          const param = fn.params[element];
          if (WALKS.has(name) && param?.type !== "AssignmentPattern" && !(param && param.type !== "Identifier"))
            return { to: (param as Identifier | undefined) ?? "read", kept: true };
          return { to: undefined, kept: true };
        }
        case "BinaryExpression":
        case "UnaryExpression":
        case "IfStatement":
        case "WhileStatement":
        case "DoWhileStatement":
        case "ForStatement":
        case "ForInStatement":
        case "SwitchStatement":
        case "ExpressionStatement":
          return read;
        case "TemplateLiteral":
          return parents.get(at)?.type === "TaggedTemplateExpression" ? lost() : read;
        case "ForOfStatement":
          if (at.right !== child) return lost();
          part = true;
          return into(at.left.type === "VariableDeclaration" ? at.left.declarations[0]?.id : at.left);
        case "VariableDeclarator":
          return into(at.id);
        case "AssignmentExpression":
          if (at.operator === "+=" && at.right === child) return read;
          return at.operator === "=" && at.right === child && parents.get(at)?.type === "ExpressionStatement" ? into(at.left) : lost();
        case "SpreadElement":
          return parents.get(at)?.type === "ObjectExpression" ? { to: undefined, kept: true } : lost();
        case "NewExpression":
          return at.callee !== child && isPlatform(at) ? read : lost();
        case "CallExpression": {
          if (at.callee === child) return lost();
          const callee = unwrap(at.callee);
          const global = globalOf(callee);
          if (global !== undefined) {
            if (global.startsWith("gs.") || global.startsWith("A4S.") || CONVERSIONS.has(global)) return read;
            // A second argument is a function that is given every part, or a list of keys.
            if (global === "JSON.stringify" && (at.arguments.length === 1 || unwrap(at.arguments[1]!).type === "Literal")) return read;
            return global === "Object.assign" && at.arguments[0] !== child ? { to: undefined, kept: true } : lost();
          }
          if (callee.type !== "MemberExpression" || !isPlatform(callee.object)) return lost();
          return QUERY_WRITES.has(staticPropertyName(callee) ?? "") ? { to: undefined, kept: true } : read;
        }
        default:
          return lost();
      }
    }
    return lost();
  };
  const uses = new Map<Identifier, Use>();
  const useOf = (id: Identifier): Use => {
    let use = uses.get(id);
    if (!use) uses.set(id, (use = readUse(id)));
    return use;
  };
  /** The uses of a variable that do not write it. */
  const usesOf = (binding: Binding): Use[] => {
    const own = new Set<Identifier>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
    return binding.references.filter((id) => !own.has(id)).map(useOf);
  };
  const valueOf = (binding: Binding): AnyNode | undefined => {
    const only = binding.definitions.length === 1 ? binding.definitions[0]! : undefined;
    return only?.kind === "init" && only.value && !writes.builtins() ? unwrap(only.value) : undefined;
  };

  const literals = new Map<Binding, AnyNode | undefined>();
  const fills = new Map<Binding, readonly AnyNode[] | undefined>();
  const stills = new Map<Binding, boolean>();
  return {
    literal(binding) {
      if (!literals.has(binding)) {
        const value = valueOf(binding);
        const isLiteral = value?.type === "ArrayExpression" || value?.type === "ObjectExpression";
        literals.set(binding, isLiteral && usesOf(binding).every((use) => use.kept) ? value : undefined);
      }
      return literals.get(binding);
    },
    filled(binding) {
      if (!fills.has(binding)) {
        const value = valueOf(binding);
        const elements =
          value?.type === "ArrayExpression" && value.elements.every((e) => e !== null && e.type !== "SpreadElement") ? value.elements : undefined;
        const found = elements ? usesOf(binding) : [];
        const read = elements && found.every((use) => use.kept || use.added);
        fills.set(binding, read ? [...(elements as readonly AnyNode[]), ...found.flatMap((use) => use.added ?? [])] : undefined);
      }
      return fills.get(binding);
    },
    still(binding) {
      const known = stills.get(binding);
      if (known !== undefined) return known;
      const all = new Set([binding]);
      let answer = !writes.builtins();
      for (const of of all) {
        if (!answer) break;
        if (stills.get(of) === true) continue;
        // `arguments[0]` is a parameter by another name.
        if (all.size > MAX_HOLDERS || of.definitions.some((d) => d.kind === "param" && writes.usesArguments(d.node))) answer = false;
        else
          for (const { to } of usesOf(of)) {
            const holder = to !== undefined && to !== "read" ? ctx.scopes.resolve(to) : undefined;
            if (holder) all.add(holder);
            else if (to !== "read") answer = false;
          }
      }
      if (answer) for (const of of all) stills.set(of, true);
      else stills.set(binding, false);
      return answer;
    },
  };
}
