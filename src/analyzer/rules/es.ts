// ES rules (reviews/07 §3.3, §4.1): ES-LEVEL, ES-RESERVED-KEY, ES-BUILTIN-API,
// ES-UNSUPPORTED and ES-RHINO-EXT. Pure: no I/O.
//
// The script is parsed once at ES2022 (parse.ts), so one walk reports every construct
// above the target, not just the first. The rule emits one finding per occurrence, as
// the policy expects; groupFindings() (group.ts) folds them into one entry per feature.
// The target defaults to ES5 (R-22): only a capability probe raises it (B-613).
//
// Edits are offered only where the rewrite cannot change behaviour: quoting a reserved
// key, a template literal without a tag → concatenation, an arrow without `this` or
// `arguments` → `function`, `let`/`const` → `var` when no clash or loop closure exists,
// shorthand properties and methods written out, and a trailing comma removed. Edits of
// different findings never overlap: an edit inside an earlier one is dropped, and the
// next run offers it again.

import type { AnyNode, Pattern, Program } from "../../../vendor/acorn/acorn.mjs";
import { ES_FEATURES, isReservedPropertyWord, missingBuiltins, unsupportedFeatures, type EsApi } from "../api.js";
import { childrenOf, isFunction, isVariableName, patternIdentifiers, staticPropertyName, type FunctionNode, type NodeOf } from "../ast.js";
import { syntaxFinding, type ParseOptions, type SyntaxProblem } from "../parse.js";
import type { RuleDef } from "../policy/prerun.js";
import type { Binding, Scope, ScopeAnalysis } from "../scope.js";
import type { Source } from "../source.js";
import type { Edit, EsLevel, Finding } from "../types.js";
import type { WalkContext, WalkRule } from "../walk.js";

/** The ES rules as the policy knows them: all tier R; ES-SYNTAX cannot be suppressed (§7.2). */
export const ES_RULE_DEFS: readonly RuleDef[] = [
  { id: "ES-SYNTAX", tier: "R", suppressible: false },
  { id: "ES-LEVEL", tier: "R", suppressible: true },
  { id: "ES-RESERVED-KEY", tier: "R", suppressible: true },
  { id: "ES-BUILTIN-API", tier: "R", suppressible: true },
  { id: "ES-UNSUPPORTED", tier: "R", suppressible: true },
  { id: "ES-RHINO-EXT", tier: "R", suppressible: true },
];

export interface EsRuleOptions {
  /** The target level; ES5 unless a capability probe proved otherwise. */
  es: EsLevel;
  source: Source;
  /**
   * The script runs in the global scope: `let`/`const` stay reported above ES5 too, because
   * Rhino compiles them there with its legacy semantics (function-scoped, no TDZ) (§3.3).
   */
  global?: boolean;
}

// ---------------------------------------------------------------------------------------
// Levels and texts

/** Numeric order of an ES edition name: `es5` → 5, `es2015` → 2015. */
export function esRank(level: string): number {
  return level === "es5" ? 5 : Number(level.slice(2));
}

const esName = (level: string): string => level.toUpperCase();

/** How to write each ES-LEVEL feature in ES5. */
const FEATURE_FIX: Readonly<Record<string, string>> = {
  "let-const": "Replace let/const with var; rename the variable if the name is already used in the function.",
  arrow: "Write a function expression: function (a) { return …; }. Keep `this` in a var (var self = this) if the arrow used it.",
  template: 'Concatenate strings with +: "a" + b + "c".',
  class: "Use a constructor function and assign the methods to its prototype.",
  destructuring: "Assign each value separately: var a = o.a;",
  "spread-rest": "Use fn.apply(null, args), array.concat() or the arguments object.",
  "default-param": "Set the default in the body: if (x === undefined) x = …;",
  "for-of": "Loop with an index: for (var i = 0; i < list.length; i++).",
  "shorthand-property": "Write the key and the value: { a: a }.",
  "computed-property": "Create the object first, then assign obj[key] = value.",
  method: "Write the method as a property: { m: function () { … } }.",
  generator: "Rewrite without a generator, e.g. build and return an array.",
  "regex-flag-u-y": "Remove the u/y flag and write the pattern without it.",
  "binary-octal-literal": "Use a decimal or hex literal.",
  "unicode-escape": "Use \\uXXXX escapes (a surrogate pair above U+FFFF).",
  "new-target": "Pass the information as an argument instead of reading new.target.",
  exponent: "Use Math.pow(a, b).",
  async: "Remove async/await: server-side scripts run synchronously.",
  "trailing-comma": "Remove the comma after the last argument or parameter.",
  "regex-flag-s": "Replace . with [\\s\\S] and remove the s flag.",
  "optional-catch-binding": "Name the catch parameter: catch (e).",
  "optional-chaining": "Test each step: (a && a.b).",
  nullish: "Test explicitly: (a !== null && a !== undefined ? a : b).",
  bigint: "Use a Number, or a string for large values.",
  "logical-assignment": "Write it out: a = a || b;",
  "numeric-separator": "Remove the _ from the number.",
  "class-field": "Assign fields in the constructor of a constructor function.",
  "regex-flag-d": "Remove the d flag; compute match positions with indexOf.",
};

const API_FIX: Readonly<Record<string, string>> = {
  "Array.from": "Copy in a loop, or use Array.prototype.slice.call(x).",
  "Array.of": "Use an array literal: [a, b].",
  "Object.assign": "Copy the keys in a for…in loop with hasOwnProperty.",
  "Object.entries": "Loop with for…in and hasOwnProperty.",
  "Object.values": "Loop with for…in and hasOwnProperty.",
  "Number.isInteger": "Use typeof n === 'number' && n % 1 === 0.",
  "Number.isNaN": "Use n !== n.",
  "Number.isFinite": "Use typeof n === 'number' && isFinite(n).",
  includes: "Use indexOf(x) !== -1.",
  startsWith: "Use s.indexOf(prefix) === 0.",
  endsWith: "Use s.slice(-suffix.length) === suffix.",
  padStart: "Prepend the padding in a loop.",
  padEnd: "Append the padding in a loop.",
  repeat: "Use new Array(n + 1).join(s).",
  findIndex: "Loop with an index.",
  flatMap: "Use map(), then concat the results.",
  Promise: "Call the code directly: server-side scripts run synchronously.",
  Map: "Use a plain object with hasOwnProperty.",
  Set: "Use a plain object as a set.",
  WeakMap: "Use a plain object, or a property on the key object.",
  Symbol: "Use a string key.",
  await: "Remove await: server-side scripts run synchronously.",
  yield: "Rewrite without a generator, e.g. build and return an array.",
  "Promise.any": "Call the code directly: server-side scripts run synchronously.",
};

const features = new Map(ES_FEATURES.syntax.map((f) => [f.id, f]));

// ---------------------------------------------------------------------------------------
// The walk rule

interface RawEdit {
  start: number;
  end: number;
  text: string;
}

interface Occurrence {
  offset: number;
  finding: Pick<Finding, "rule" | "action" | "resolve" | "message" | "fix">;
  edits?: RawEdit[];
}

interface ApiTable {
  rule: "ES-BUILTIN-API" | "ES-UNSUPPORTED";
  byKind: (kind: EsApi["kind"], name: string) => EsApi | undefined;
}

function apiTable(rule: ApiTable["rule"], list: readonly EsApi[]): ApiTable {
  const index = new Map(list.map((entry) => [`${entry.kind}:${entry.name}`, entry]));
  return { rule, byKind: (kind, name) => index.get(`${kind}:${name}`) };
}

/** The ES walk rule for a target level. Its findings are reported, in source order, by `finish`. */
export function esRule(options: EsRuleOptions): WalkRule {
  const { es, source } = options;
  const text = source.text;
  const targetRank = esRank(es);
  const occurrences: Occurrence[] = [];
  const tables = [apiTable("ES-BUILTIN-API", missingBuiltins(es)), apiTable("ES-UNSUPPORTED", unsupportedFeatures(es))];

  const level = (id: string, offset: number, edits?: RawEdit[]): void => {
    const feature = features.get(id);
    if (!feature || esRank(feature.since) <= targetRank) return;
    occurrences.push({
      offset,
      finding: {
        rule: "ES-LEVEL",
        action: "block",
        resolve: "fix",
        message: `${esName(feature.since)} syntax (${feature.label}) is above the ${esName(es)} target.`,
        fix: FEATURE_FIX[id] ?? `Rewrite it in ${esName(es)} syntax.`,
      },
      edits,
    });
  };

  const legacyLetConst = (offset: number, edits?: RawEdit[]): void => {
    occurrences.push({
      offset,
      finding: {
        rule: "ES-LEVEL",
        action: "block",
        resolve: "fix",
        message:
          "let/const in the global scope compile with Rhino's legacy semantics (function-scoped, no temporal dead zone), not as in ES2015, even where ES2021 syntax is accepted.",
        fix: FEATURE_FIX["let-const"] ?? "Use var.",
      },
      edits,
    });
  };

  const api = (kind: EsApi["kind"], name: string, offset: number): boolean => {
    let found = false;
    for (const { rule, byKind } of tables) {
      const entry = byKind(kind, name);
      if (!entry) continue;
      found = true;
      const shown = kind === "method" ? `.${name}()` : name;
      occurrences.push({
        offset,
        finding: {
          rule,
          action: "warn",
          resolve: "fix",
          message:
            rule === "ES-BUILTIN-API"
              ? `${shown} is not defined on an ${esName(es)} target; the call fails at run time.`
              : `${shown} is not supported by the platform at ${esName(es)}.`,
          fix: API_FIX[name] ?? `Rewrite it without ${shown}.`,
        },
      });
    }
    return found;
  };

  const reservedKey = (word: string, offset: number, form: "key" | "member", edits?: RawEdit[]): void => {
    occurrences.push({
      offset,
      finding: {
        rule: "ES-RESERVED-KEY",
        action: "block",
        resolve: "fix",
        message: `'${word}' is a reserved word: an ${esName(es)} target rejects it as ${form === "key" ? "an unquoted property key" : "a dotted member"}.`,
        fix: form === "key" ? `Quote the key: { "${word}": … }.` : `Use brackets: o["${word}"].`,
      },
      edits,
    });
  };

  const trailing = (from: number | undefined, to: number): void => {
    const comma = trailingComma(text, from, to);
    if (comma !== undefined) level("trailing-comma", comma, [{ start: comma, end: comma + 1, text: "" }]);
  };

  const onFunction = (node: FunctionNode, ctx: WalkContext): void => {
    const owner = ctx.parent;
    const start =
      node.type === "FunctionExpression" && owner && (owner.type === "Property" || owner.type === "MethodDefinition") && ctx.key === "value"
        ? owner.start
        : node.start;
    if (node.async) level("async", start);
    if (node.generator) level("generator", start);
    for (const param of node.params) if (param.type === "AssignmentPattern") level("default-param", param.start);
    trailing(node.params.at(-1)?.end, node.body.start);
  };

  const onCall = (node: NodeOf<"CallExpression" | "NewExpression">, ctx: WalkContext): void => {
    const callee = node.callee;
    if (callee.type === "MemberExpression") {
      const member = staticPropertyName(callee);
      if (member !== undefined) {
        const object = callee.object;
        const isStatic = object.type === "Identifier" && !ctx.binding(object);
        if (!(isStatic && api("static", `${object.name}.${member}`, callee.start))) api("method", member, callee.property.start);
      }
    }
    const last = node.arguments.at(-1);
    if (last && text[node.end - 1] === ")") trailing(last.end, node.end - 1);
  };

  return {
    name: "es",
    enter: {
      VariableDeclaration(node, ctx) {
        if (node.kind === "var") return;
        const edit = letConstIsSafe(node, ctx) ? [{ start: node.start, end: node.start + node.kind.length, text: "var" }] : undefined;
        if (options.global && targetRank > esRank("es5")) legacyLetConst(node.start, edit);
        else level("let-const", node.start, edit);
      },
      ArrowFunctionExpression(node, ctx) {
        level("arrow", node.start, arrowEdits(node, ctx, text));
        onFunction(node, ctx);
      },
      FunctionDeclaration: onFunction,
      FunctionExpression: onFunction,
      TemplateLiteral(node, ctx) {
        const tag = ctx.parent?.type === "TaggedTemplateExpression" ? ctx.parent : undefined;
        level("template", tag ? tag.start : node.start, tag ? undefined : templateEdits(node, ctx, text));
      },
      ClassDeclaration(node) {
        level("class", node.start);
      },
      ClassExpression(node) {
        level("class", node.start);
      },
      ObjectPattern(node, ctx) {
        if (!insidePattern(ctx)) level("destructuring", node.start);
      },
      ArrayPattern(node, ctx) {
        if (!insidePattern(ctx)) level("destructuring", node.start);
      },
      SpreadElement(node) {
        level("spread-rest", node.start);
      },
      RestElement(node) {
        level("spread-rest", node.start);
      },
      ForOfStatement(node) {
        level("for-of", node.start);
        if (node.await) {
          level("async", node.start);
          api("syntax", "await", node.start);
        }
      },
      Property(node, ctx) {
        if (ctx.parent?.type !== "ObjectExpression") return;
        const key = node.key;
        if (node.shorthand && key.type === "Identifier") {
          level("shorthand-property", node.start, [{ start: key.start, end: key.end, text: `${key.name}: ${key.name}` }]);
        }
        if (node.computed) level("computed-property", node.start);
        if (node.method) {
          const value = node.value;
          const plain = !node.computed && value.type === "FunctionExpression" && !value.async && !value.generator && !uses(value, SUPER);
          level("method", node.start, plain ? [{ start: key.end, end: key.end, text: ": function" }] : undefined);
        }
        // A shorthand cannot name a reserved word, so the key is never also the value.
        if (!node.computed && key.type === "Identifier" && isReservedPropertyWord(key.name, es)) {
          reservedKey(key.name, key.start, "key", [{ start: key.start, end: key.end, text: JSON.stringify(key.name) }]);
        }
      },
      MemberExpression(node) {
        const property = node.property;
        if (node.computed || property.type !== "Identifier" || !isReservedPropertyWord(property.name, es)) return;
        const gap = text.slice(node.object.end, property.start);
        const dot = gap.trim();
        const dotStart = node.object.end + gap.indexOf(dot);
        const edits =
          dot === "." || dot === "?."
            ? [{ start: dotStart, end: property.end, text: `${dot === "?." ? "?." : ""}[${JSON.stringify(property.name)}]` }]
            : undefined;
        reservedKey(property.name, property.start, "member", edits);
      },
      BinaryExpression(node) {
        if (node.operator === "**") level("exponent", node.start);
        if (node.left.type === "PrivateIdentifier") level("class-field", node.left.start);
      },
      AssignmentExpression(node) {
        if (node.operator === "**=") level("exponent", node.start);
        if (node.operator === "??=" || node.operator === "||=" || node.operator === "&&=") level("logical-assignment", node.start);
      },
      LogicalExpression(node) {
        if (node.operator === "??") level("nullish", node.start);
      },
      ChainExpression(node) {
        level("optional-chaining", node.start);
      },
      CatchClause(node) {
        if (!node.param) level("optional-catch-binding", node.start);
      },
      MetaProperty(node) {
        if (node.meta.name === "new") level("new-target", node.start);
      },
      PropertyDefinition(node) {
        level("class-field", node.start);
      },
      StaticBlock(node) {
        level("class-field", node.start);
      },
      MethodDefinition(node) {
        if (node.key.type === "PrivateIdentifier") level("class-field", node.start);
      },
      Literal(node) {
        const raw = node.raw ?? "";
        if (node.regex) {
          const { flags } = node.regex;
          if (/[uy]/.test(flags)) level("regex-flag-u-y", node.start);
          if (flags.includes("s")) level("regex-flag-s", node.start);
          if (flags.includes("d")) level("regex-flag-d", node.start);
          return;
        }
        if (node.bigint !== undefined) level("bigint", node.start);
        if (typeof node.value === "number" || node.bigint !== undefined) {
          if (raw.includes("_")) level("numeric-separator", node.start);
          if (/^0[bBoO]/.test(raw)) level("binary-octal-literal", node.start);
        }
        if (typeof node.value === "string" && /(?:^|[^\\])(?:\\\\)*\\u\{/.test(raw)) level("unicode-escape", node.start);
      },
      AwaitExpression(node) {
        api("syntax", "await", node.start);
      },
      YieldExpression(node) {
        api("syntax", "yield", node.start);
      },
      CallExpression: onCall,
      NewExpression: onCall,
      Identifier(node, ctx) {
        const parent = ctx.parent;
        if (!isVariableName(parent, ctx.key) || ctx.binding(node)) return;
        // `typeof Map` is a feature test; a function expression's own name is not a global.
        if (parent?.type === "UnaryExpression" && parent.operator === "typeof") return;
        if (parent && isFunction(parent) && ctx.key === "id") return;
        api("global", node.name, node.start);
      },
    },
    finish(ctx) {
      occurrences.sort((a, b) => a.offset - b.offset);
      const accepted = new AcceptedEdits();
      for (const { offset, finding, edits } of occurrences) {
        const { line, column } = source.positionAt(offset);
        const full: Finding = { ...finding, line, column, snippet: source.snippet(line, column) };
        if (edits && edits.length > 0 && !edits.some((e) => accepted.overlaps(e))) {
          for (const e of edits) accepted.add(e);
          full.edits = edits.map((e) => toEdit(source, e));
        }
        ctx.report(full);
      }
    },
  };
}

function toEdit(source: Source, edit: RawEdit): Edit {
  const { line, column } = source.positionAt(edit.start);
  return { line, column, length: edit.end - edit.start, text: edit.text, safe: true };
}

// Two insertions at one offset overlap, since their order would be ambiguous.
function overlaps(a: RawEdit, b: RawEdit): boolean {
  const aEmpty = a.start === a.end;
  const bEmpty = b.start === b.end;
  if (aEmpty && bEmpty) return a.start === b.start;
  if (aEmpty) return b.start < a.start && a.start < b.end;
  if (bEmpty) return a.start < b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

// Accepted edits, disjoint and sorted by start (an insertion before a range at the same offset).
class AcceptedEdits {
  private readonly edits: RawEdit[] = [];

  private lowerBound(edit: RawEdit): number {
    let low = 0;
    let high = this.edits.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const other = this.edits[mid]!;
      if (other.start < edit.start || (other.start === edit.start && other.end - other.start < edit.end - edit.start)) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  overlaps(edit: RawEdit): boolean {
    const i = this.lowerBound(edit);
    if (i > 0 && overlaps(this.edits[i - 1]!, edit)) return true;
    for (let j = i; j < this.edits.length && this.edits[j]!.start <= edit.end; j++) if (overlaps(this.edits[j]!, edit)) return true;
    return false;
  }

  add(edit: RawEdit): void {
    this.edits.splice(this.lowerBound(edit), 0, edit);
  }
}

function insidePattern(ctx: WalkContext): boolean {
  return ctx.ancestors.some((node) => node.type === "ObjectPattern" || node.type === "ArrayPattern");
}

/**
 * Offset of a trailing comma between the last argument or parameter (`from`) and the end
 * of the list (`to`), outside comments. Only parentheses, whitespace and comments can
 * otherwise sit there.
 */
function trailingComma(text: string, from: number | undefined, to: number): number | undefined {
  if (from === undefined) return undefined;
  for (let i = from; i < to; i++) {
    if (text[i] === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return undefined;
      i = end + 1;
    } else if (text[i] === "/" && text[i + 1] === "/") {
      const end = text.indexOf("\n", i + 2);
      if (end < 0) return undefined;
      i = end;
    } else if (text[i] === ",") {
      return i;
    }
  }
  return undefined;
}

/** True when the expression is the first token of its statement (a `function` or `(` there changes the parse). */
function startsStatement(node: AnyNode, ctx: WalkContext): boolean {
  const ancestors = ctx.ancestors;
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const ancestor = ancestors[i]!;
    if (ancestor.type === "ExpressionStatement") return ancestor.start === node.start;
    if (ancestor.start !== node.start) return false;
  }
  return false;
}

// ---------------------------------------------------------------------------------------
// Safe edits

const OWN_CONTEXT = (node: AnyNode): boolean =>
  node.type === "ThisExpression" || node.type === "Super" || node.type === "MetaProperty" || (node.type === "Identifier" && node.name === "arguments");
const SUPER = (node: AnyNode): boolean => node.type === "Super";

/** Does the subtree contain a matching node? Nested non-arrow functions have their own context and are skipped. */
function uses(node: AnyNode, match: (node: AnyNode) => boolean): boolean {
  if (match(node)) return true;
  return childrenOf(node).some(({ node: child }) => (child.type === "FunctionExpression" || child.type === "FunctionDeclaration" ? false : uses(child, match)));
}

// `(a, b) => expr` → `function (a, b) { return expr; }`; `a => { … }` → `function (a) { … }`.
function arrowEdits(node: NodeOf<"ArrowFunctionExpression">, ctx: WalkContext, text: string): RawEdit[] | undefined {
  if (node.async || uses(node, OWN_CONTEXT) || startsStatement(node, ctx)) return undefined;
  const first = node.params[0];
  const parenthesized = text[node.start] === "(";
  if (!parenthesized && !(first?.type === "Identifier" && first.start === node.start)) return undefined;
  const paramsEnd = node.params.at(-1)?.end ?? node.start + 1;
  const arrowAt = text.indexOf("=>", paramsEnd);
  if (arrowAt < 0 || arrowAt >= node.body.start) return undefined;
  if (!(parenthesized ? /^\s*\)\s*$/ : /^\s*$/).test(text.slice(paramsEnd, arrowAt))) return undefined;
  let bodyStart = arrowAt + 2;
  while (bodyStart < node.body.start && /\s/.test(text[bodyStart]!)) bodyStart++;

  const expression = node.body.type !== "BlockStatement";
  const edits: RawEdit[] = parenthesized
    ? [{ start: node.start, end: node.start, text: "function " }]
    : [{ start: first!.start, end: first!.end, text: `function (${(first as NodeOf<"Identifier">).name})` }];
  edits.push({ start: arrowAt, end: bodyStart, text: expression ? "{ return " : "" });
  if (expression) edits.push({ start: node.end, end: node.end, text: "; }" });
  return edits;
}

// Places where `"a" + b` can replace a template literal without parentheses.
function concatNeedsParens(ctx: WalkContext): boolean {
  const { parent, key } = ctx;
  switch (parent?.type) {
    case "VariableDeclarator":
      return key !== "init";
    case "AssignmentExpression":
      return key !== "right";
    case "CallExpression":
    case "NewExpression":
      return key !== "arguments";
    case "ReturnStatement":
    case "ThrowStatement":
    case "ArrayExpression":
    case "SequenceExpression":
      return false;
    case "Property":
      return key !== "value";
    case "ConditionalExpression":
      return key === "test";
    case "ArrowFunctionExpression":
      return key !== "body";
    default:
      return true;
  }
}

// Operands of `+` that need no parentheses.
const PRIMARY = new Set(["Identifier", "Literal", "MemberExpression", "CallExpression", "ThisExpression", "ArrayExpression"]);

function stringLiteral(value: string): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// `a${b}c` → `"a" + b + "c"`. The result starts with a string, so `+` always concatenates.
function templateEdits(node: NodeOf<"TemplateLiteral">, ctx: WalkContext, text: string): RawEdit[] | undefined {
  if (startsStatement(node, ctx)) return undefined;
  const parts: string[] = [];
  for (let i = 0; i < node.quasis.length; i++) {
    const cooked = node.quasis[i]!.value.cooked;
    if (typeof cooked !== "string") return undefined;
    if (cooked !== "" || i === 0) parts.push(stringLiteral(cooked));
    const expr = node.expressions[i];
    if (expr) {
      const exprText = text.slice(expr.start, expr.end);
      parts.push(PRIMARY.has(expr.type) ? exprText : `(${exprText})`);
    }
  }
  const joined = parts.join(" + ");
  const wrap = node.expressions.length > 0 && concatNeedsParens(ctx);
  return [{ start: node.start, end: node.end, text: wrap ? `(${joined})` : joined }];
}

function functionScopeOf(scope: Scope): Scope {
  let current = scope;
  while (current.kind !== "function" && current.kind !== "program" && current.parent) current = current.parent;
  return current;
}

function isAncestorScope(ancestor: Scope, scope: Scope): boolean {
  for (let current = scope.parent; current; current = current.parent) if (current === ancestor) return true;
  return false;
}

function within(outer: AnyNode, inner: AnyNode): boolean {
  return inner.start >= outer.start && inner.end <= outer.end;
}

function functionNodesUnder(scope: Scope): AnyNode[] {
  const found: AnyNode[] = [];
  const visit = (s: Scope): void => {
    for (const child of s.children) {
      if (child.kind === "function" && child.node && isFunction(child.node)) found.push(child.node);
      visit(child);
    }
  };
  visit(scope);
  return found;
}

// `let`/`const` → `var` keeps the behaviour only when the hoisted `var` cannot clash with
// another binding of the name in the function, captures no outer name, a `const` is never
// reassigned, and inside a loop no closure captures it and every declarator has an
// initializer (a `var` would carry the previous iteration's value over).
function letConstIsSafe(node: NodeOf<"VariableDeclaration">, ctx: WalkContext): boolean {
  const parent = ctx.parent;
  const inLoopHead =
    (parent?.type === "ForStatement" && ctx.key === "init") || ((parent?.type === "ForInStatement" || parent?.type === "ForOfStatement") && ctx.key === "left");
  const fnNode = ctx.fn.node;
  const inLoop = inLoopHead || ctx.loops.some((loop) => loop.fn.node === fnNode);
  if (inLoop && !inLoopHead && node.declarations.some((d) => !d.init)) return false;

  for (const declarator of node.declarations) {
    for (const id of patternIdentifiers(declarator.id as Pattern)) {
      const binding = ctx.binding(id);
      if (!binding || !canHoist(binding, ctx.scopes, ctx.program)) return false;
      if (binding.kind === "const" && binding.definitions.length > 1) return false;
      if (inLoop) {
        const closures = functionNodesUnder(binding.scope);
        if (binding.references.some((ref) => closures.some((fn) => within(fn, ref)))) return false;
      }
    }
  }
  return true;
}

// Bindings and unresolved identifiers by name, built once per scope analysis.
const namesCache = new WeakMap<ScopeAnalysis, { bindings: Map<string, Binding[]>; unresolved: Map<string, AnyNode[]> }>();

function namesOf(scopes: ScopeAnalysis): { bindings: Map<string, Binding[]>; unresolved: Map<string, AnyNode[]> } {
  let names = namesCache.get(scopes);
  if (!names) {
    names = { bindings: new Map(), unresolved: new Map() };
    const add = <T>(map: Map<string, T[]>, name: string, item: T): void => {
      const list = map.get(name);
      if (list) list.push(item);
      else map.set(name, [item]);
    };
    for (const b of scopes.bindings) add(names.bindings, b.name, b);
    for (const id of scopes.unresolved) add(names.unresolved, id.name, id);
    namesCache.set(scopes, names);
  }
  return names;
}

function canHoist(binding: Binding, scopes: ScopeAnalysis, program: Program): boolean {
  const fnScope = functionScopeOf(binding.scope);
  const region: AnyNode = fnScope.node ?? program;
  const names = namesOf(scopes);
  for (const other of names.bindings.get(binding.name) ?? []) {
    if (other === binding) continue;
    if (functionScopeOf(other.scope) === fnScope) return false;
    if (isAncestorScope(other.scope, fnScope) && other.references.some((ref) => within(region, ref))) return false;
  }
  return !(names.unresolved.get(binding.name) ?? []).some((id) => within(region, id));
}

// ---------------------------------------------------------------------------------------
// Unparseable scripts: Rhino-only syntax (ES-RHINO-EXT)

const RHINO_PATTERNS: ReadonlyArray<{ pattern: RegExp; message: string; fix: string }> = [
  {
    pattern: /\bfor\s+each\s*\(/g,
    message: "Rhino-only syntax (for each … in) cannot be analyzed.",
    fix: "Use for (var k in o) { var v = o[k]; … } or a for loop with an index.",
  },
  {
    pattern: /(?:^|[=(,:?\[{};!&|]|\breturn)\s*(<\s*[A-Za-z_][\w.:-]*(?:\s[^<>]*)?\/?>)/gm,
    message: "Rhino-only syntax (an E4X XML literal) cannot be analyzed.",
    fix: "Build the XML as a string, or with XMLDocument2.",
  },
  {
    pattern: /\.@[\w*]|(?<=[\w$)\]])\.\.(?=[A-Za-z_$])/g,
    message: "Rhino-only syntax (an E4X .@ or .. operator) cannot be analyzed.",
    fix: "Read the XML with XMLDocument2 instead of E4X operators.",
  },
];

/** The text with comments, strings, templates and regex literals blanked; offsets and line breaks are kept. */
export function maskCode(text: string): string {
  const out = text.split("");
  const blank = (from: number, to: number): void => {
    for (let i = from; i < to && i < out.length; i++) if (out[i] !== "\n") out[i] = " ";
  };
  let previous = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (ch === "/" && (next === "/" || next === "*")) {
      const end = next === "/" ? text.indexOf("\n", i) : text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : next === "/" ? end : end + 2;
      blank(i, stop);
      i = stop;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== ch && (ch === "`" || text[j] !== "\n")) j += text[j] === "\\" ? 2 : 1;
      blank(i + 1, j);
      i = j + 1;
      previous = "a";
    } else if (ch === "/" && (previous === "" || /[(,=:[!&|?{};+\-*%<>~^]/.test(previous))) {
      let j = i + 1;
      let inClass = false;
      while (j < text.length && text[j] !== "\n" && (inClass || text[j] !== "/")) {
        if (text[j] === "\\") j++;
        else if (text[j] === "[") inClass = true;
        else if (text[j] === "]") inClass = false;
        j++;
      }
      blank(i + 1, j);
      i = j + 1;
      previous = "a";
    } else {
      if (!/\s/.test(ch)) previous = /[\w$]/.test(ch) ? "a" : ch;
      i++;
    }
  }
  return out.join("");
}

/** ES-RHINO-EXT findings for every Rhino-only construct in the text, in source order. */
export function rhinoExtensionFindings(source: Source): Finding[] {
  const masked = maskCode(source.text);
  const hits: Array<{ offset: number; message: string; fix: string }> = [];
  for (const { pattern, message, fix } of RHINO_PATTERNS) {
    for (const match of masked.matchAll(pattern)) {
      const offset = match.index + (match[1] ? match[0].lastIndexOf(match[1]) : 0);
      hits.push({ offset, message, fix });
    }
  }
  hits.sort((a, b) => a.offset - b.offset);
  return hits.map(({ offset, message, fix }) => {
    const { line, column } = source.positionAt(offset);
    return { rule: "ES-RHINO-EXT", action: "block", resolve: "fix", line, column, snippet: source.snippet(line, column), message, fix };
  });
}

/**
 * The findings for a script that did not parse: ES-RHINO-EXT when the parse error sits on
 * a line with Rhino-only syntax (the analysis degrades to the fallback scanner, and
 * `--force` may send it, only with `--write`: FIX-009), else ES-SYNTAX.
 */
export function unparsedFindings(source: Source, error: SyntaxProblem, options: ParseOptions = {}): Finding[] {
  const rhino = rhinoExtensionFindings(source);
  return rhino.some((f) => f.line === error.line) ? rhino : [syntaxFinding(source, error, options)];
}
