// Masking of code that is stored or shown as code (B-240, OD-36 C8). Pure: no I/O.
//
// The vendored parser reads the source at the record's ES level. Only the tokens that can hold a
// literal change: string literals, the text of templates, comments and regular expressions. Names,
// numbers, operators, quotes and line breaks stay, so masked code parses as before, with the same
// tokens and the same number of lines; that is checked before anything is returned.
//
// - A literal in a secret's place becomes one marker: the value of a secret-named variable, member,
//   property, parameter or argument, what such a name is compared with, what a secret-named function
//   returns, the credential of a sink (masking.json credentialCalls), and what is joined to any of
//   these. The name of a property or a field stays: `var token = gs.getProperty('x.api.token')`.
// - Any other literal is read as the text it stands for, its escapes resolved and the literals joined to
//   it by `+`, `.concat(`, `[…].join(` or a template read along with it, so a credential cut in two is
//   found. Only the part that is a credential goes, from the literal it stands in.
// - A comment is read as a log line, and the stricter way where it names a secret (broken.ts).
// - A regular expression that holds a credential becomes one marker.
//
// What identifies a person is masked by other rules over the same literals (maskLiterals, B-292: person-fields.ts).
//
// Source that does not parse is refused, with no text: plain-text masking of it would not know what is a
// name and what a value. Its callers keep an outline and metadata only. As every mask here it is an
// accident guard, not a boundary.

import { parse, type AnyNode, type Literal, type Options, type TemplateElement } from "../../vendor/acorn/acorn.mjs";
import { maskProse } from "./broken.js";
import { MARKER } from "./marker.js";
import {
  isComparedOperator,
  isCredentialKey,
  isSecretName,
  keptLiteral,
  maskCodeText,
  maskResultString,
  sinkArgument,
  takesValue,
  type MaskContext,
} from "./text.js";

/** The ES level of a record's script; the newest the parser reads when the record does not say. */
export type SourceLevel = Options["ecmaVersion"];

export interface SourceContext extends MaskContext {
  level?: SourceLevel;
}

/** Masked source and how many values were masked, or why there is none: never a part of the source. */
export type MaskedSource = { ok: true; value: string; count: number } | { ok: false; reason: string };

/** Other rules than the secrets' for the literals of source (person-fields.ts): what goes, and what stands in its place. */
export interface LiteralRules {
  marker: string;
  /** The parts of a text that go, in order: of literals joined to each other, of a comment, of a regular expression's pattern. */
  ranges(text: string): Array<[number, number]>;
  /** The parts of a comment that go, with what opens and closes it; by `ranges` when absent. */
  comment?(text: string): Array<[number, number]>;
  /** Called for each node, the program first: `hide` marks a string literal, a part of a template or a regular expression that goes whole. */
  place?(node: AnyNode, hide: (node: AnyNode) => void): void;
}

/** Longer source is refused: the parser's time grows with the square of some texts. */
const MAX_SOURCE = 262_144;
/** Passes at most until masking again changes nothing. */
const PASSES = 4;

const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/g;
const lineBreaks = (text: string): string[] => text.match(LINE_BREAK) ?? [];

interface SourceToken {
  label: string;
  text: string;
}

interface CommentRange {
  block: boolean;
  start: number;
  end: number;
}

interface Source {
  program: AnyNode;
  tokens: SourceToken[];
  comments: CommentRange[];
}

/** Tokens whose text masking may change. */
const LITERAL_TOKENS = new Set(["string", "template", "invalidTemplate", "regexp"]);

function read(text: string, level: SourceLevel): Source {
  const tokens: SourceToken[] = [];
  const comments: CommentRange[] = [];
  const program = parse(text, {
    ecmaVersion: level,
    sourceType: "script",
    allowReturnOutsideFunction: true,
    onToken: (token) => {
      tokens.push({ label: token.type.label, text: LITERAL_TOKENS.has(token.type.label) ? "" : text.slice(token.start, token.end) });
    },
    onComment: (block, _text, start, end) => {
      comments.push({ block, start, end });
    },
  });
  return { program, tokens, comments };
}

// --- literals -------------------------------------------------------------------------------

/** One character or escape of a literal: as written, and the text it stands for (none for a line continuation). */
interface Unit {
  raw: string;
  cooked: string;
}

/** A string literal or a part of a template: where its content stands, and its text unit by unit. */
interface Slot {
  start: number;
  end: number;
  units: Unit[];
  text: string;
}

const SIMPLE_ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v" };
const ESCAPE = /\\(?:\r\n|u\{([0-9A-Fa-f]+)\}|u([0-9A-Fa-f]{4})|x([0-9A-Fa-f]{2})|([0-3][0-7]{0,2}|[4-7][0-7]?)|[\s\S])/y;

/** The units of a literal's content; undefined when they do not make up `cooked`, the text the parser read. */
function unitsOf(raw: string, cooked: string, template: boolean): Unit[] | undefined {
  const units: Unit[] = [];
  for (let at = 0; at < raw.length;) {
    if (raw[at] !== "\\") {
      const wide = template && raw.startsWith("\r\n", at);
      const part = wide ? "\r\n" : (raw[at] as string);
      units.push({ raw: part, cooked: template && part.startsWith("\r") ? "\n" : part });
      at += part.length;
      continue;
    }
    ESCAPE.lastIndex = at;
    const match = ESCAPE.exec(raw);
    if (!match) return undefined;
    const [whole, long, four, two, octal] = match;
    const code = long ?? four ?? two;
    const next = whole.charAt(1);
    const value =
      code !== undefined
        ? String.fromCodePoint(Number.parseInt(code, 16))
        : octal !== undefined
          ? String.fromCharCode(Number.parseInt(octal, 8))
          : /[\r\n\u2028\u2029]/.test(next)
            ? ""
            : (SIMPLE_ESCAPES[next] ?? next);
    units.push({ raw: whole, cooked: value });
    at += whole.length;
  }
  return units.map((unit) => unit.cooked).join("") === cooked ? units : undefined;
}

/** The slot of a literal; one whose escapes cannot be told apart has its raw text as its only unit, so it stays or goes whole. */
function slotOf(source: string, start: number, end: number, cooked: string, template: boolean): Slot {
  const raw = source.slice(start, end);
  return { start, end, units: unitsOf(raw, cooked, template) ?? [{ raw, cooked }], text: cooked };
}

/** A slot's content with the characters of `hidden` (by their index in its text) masked, each run as one marker; line breaks in a run stay after it. */
function render(slot: Slot, hidden: (index: number) => boolean, marker: string): string {
  let out = "";
  let at = 0;
  let run: string | undefined;
  const close = (): void => {
    if (run !== undefined) out += marker + run;
    run = undefined;
  };
  for (const { raw, cooked } of slot.units) {
    let masked = cooked === "" && run !== undefined;
    for (let i = 0; i < cooked.length && !masked; i++) masked = hidden(at + i);
    at += cooked.length;
    if (!masked) {
      close();
      out += raw;
      continue;
    }
    // A line break as it is written: in a string a continuation, in a template the break itself.
    const breaks = raw.length <= 3 ? lineBreaks(raw).map((lineBreak) => (raw.startsWith("\\") ? `\\${lineBreak}` : lineBreak)) : lineBreaks(raw);
    run = (run ?? "") + breaks.join("");
  }
  close();
  return out;
}

// --- what is joined ---------------------------------------------------------------------------

/** A part of a joined text: a literal, or code, whose place a `${…}` placeholder holds. */
type Piece = Slot | { code: string };
const isSlot = (piece: Piece): piece is Slot => "units" in piece;
const CODE_PIECE: Piece = { code: "${x}" };

/** `text` with each of `ranges`, which are in order, replaced by `marker`. */
export function replaceRanges(text: string, ranges: ReadonlyArray<readonly [number, number]>, marker: string): string {
  let out = "";
  let at = 0;
  for (const [from, to] of ranges) {
    out += text.slice(at, from) + marker;
    at = to;
  }
  return out + text.slice(at);
}

/** `[from, to)` of `text` that a masked copy shows as markers; undefined when the copy is not `text` with parts replaced. */
function hiddenRanges(text: string, masked: string): Array<[number, number]> | undefined {
  const kept = masked.split(/\[REDACTED:[a-z]+\]/);
  const first = kept[0] as string;
  const last = kept[kept.length - 1] as string;
  if (kept.length === 1 || !text.startsWith(first) || !text.endsWith(last)) return undefined;
  const ranges: Array<[number, number]> = [];
  const limit = text.length - last.length;
  let at = first.length;
  for (const piece of kept.slice(1, -1)) {
    const found = text.indexOf(piece, at);
    if (found < 0 || found + piece.length > limit) return undefined;
    ranges.push([at, found]);
    at = found + piece.length;
  }
  if (at > limit) return undefined;
  ranges.push([at, limit]);
  return ranges;
}

const memberName = (node: AnyNode): string | undefined => {
  if (node.type !== "MemberExpression") return undefined;
  if (!node.computed && node.property.type === "Identifier") return node.property.name;
  return stringOf(node.property);
};
const stringOf = (node: AnyNode | null | undefined): string | undefined =>
  node?.type === "Literal" && typeof node.value === "string"
    ? node.value
    : node?.type === "TemplateLiteral" && node.expressions.length === 0
      ? (node.quasis[0]?.value.cooked ?? undefined)
      : undefined;
/** The name a call is made by: `setValue` in `current.setValue(…)`. */
const calleeName = (callee: AnyNode): string | undefined => (callee.type === "Identifier" ? callee.name : memberName(callee));

/** Methods that give the same value back: what they are called on is compared or assigned. */
const SAME_VALUE = new Set(["toString", "valueOf", "trim", "toLowerCase", "toUpperCase", "getValue", "getDisplayValue"]);
const COMPARISONS = new Set(["==", "===", "!=", "!==", "<", ">", "<=", ">="]);
/** Members that name what their object's `value` holds: `{ name: "Authorization", value: "…" }`. */
const NAMING_KEYS = new Set(["name", "key", "header", "field", "property", "id"]);
const VALUE_KEYS = new Set(["value", "val", "defaultvalue", "default_value"]);

/** The scheme before a credential that code adds: `"Bearer " + token`. */
const SCHEME = /^\s*(?:Basic|Bearer|Digest|Token|ApiKey|Key|OAuth|SSWS|GenieKey|Splunk|Negotiate|NTLM)\s+$/i;
/** True for a literal in a secret's place that says nothing about it. */
const saysNothing = (text: string): boolean => keptLiteral(text) || SCHEME.test(text);

/** A word of letters only, as an item of a list of names is (`["pass", "warn"]`). */
const PLAIN_WORD = /^[A-Za-z]+$/;

const namesCredential = (name: string | undefined): boolean => name !== undefined && (isSecretName(name) || isCredentialKey(name));

/** True when an expression is a secret's value by its name: `token`, `current.u_token.toString()`, `gs.getProperty('x.api_key')`. */
function isSecretOperand(node: AnyNode): boolean {
  switch (node.type) {
    case "Identifier":
      return isSecretName(node.name);
    case "MemberExpression":
      return namesCredential(memberName(node));
    case "ChainExpression":
      return isSecretOperand(node.expression);
    case "BinaryExpression":
      return node.operator === "+" && (isSecretOperand(node.left) || isSecretOperand(node.right));
    case "CallExpression": {
      const name = calleeName(node.callee);
      const [argument] = node.arguments;
      if (node.callee.type === "MemberExpression" && SAME_VALUE.has(name ?? "") && node.arguments.length === 0) return isSecretOperand(node.callee.object);
      if (name !== "concat" && takesValue(name ?? "") && argument) return isSecretOperand(argument);
      return namesCredential(stringOf(argument)) || isSecretName(name ?? "");
    }
    default:
      return false;
  }
}

/** The name an assignment, a declaration or a property gives its value. */
function targetNamesSecret(node: AnyNode): boolean {
  if (node.type === "Identifier") return isSecretName(node.name);
  if (node.type === "PrivateIdentifier") return isSecretName(node.name);
  if (node.type === "MemberExpression") return namesCredential(memberName(node));
  return namesCredential(stringOf(node));
}

// --- one pass ---------------------------------------------------------------------------------

/** The children of a node, in order. */
export function* childrenOf(node: AnyNode): Generator<AnyNode> {
  for (const value of Object.values(node) as unknown[]) {
    for (const item of Array.isArray(value) ? (value as unknown[]) : [value]) {
      if (typeof item === "object" && item !== null && typeof (item as { type?: unknown }).type === "string") yield item as AnyNode;
    }
  }
}

/** A regular expression's plain text that reads like a value: eight characters or more in a row, letters and digits. */
const plainValue = (pattern: string): boolean =>
  (pattern.replace(/\[(?:\\.|[^\]\\])*\]/g, " ").match(/[A-Za-z0-9+_-]{8,}/g) ?? []).some((run) => /[0-9]/.test(run) && /[A-Za-z]/.test(run));

class Pass {
  count = 0;
  private readonly slots = new Map<number, Slot>();
  /** The new text of each range that changes, by its start. */
  private readonly changes = new Map<number, { end: number; text: string }>();
  /** Literals in a secret's place: masked whole. */
  private readonly secret = new Set<Slot>();
  private readonly joins: Piece[][] = [];
  private readonly joined = new Set<AnyNode>();

  constructor(
    private readonly source: string,
    private readonly context: MaskContext,
    private readonly rules?: LiteralRules,
  ) {
    this.marker = rules?.marker ?? MARKER;
  }
  private readonly marker: string;

  run({ program, comments }: Source): string {
    this.visit(program, false);
    for (const pieces of this.joins) this.maskJoin(pieces);
    for (const slot of this.secret) {
      if (this.rules ? slot.text === "" : saysNothing(slot.text)) continue;
      this.change(
        slot.start,
        slot.end,
        render(slot, () => true, this.marker),
      );
    }
    for (const comment of comments) this.maskComment(comment);
    let out = "";
    let from = 0;
    for (const [start, { end, text }] of [...this.changes].sort(([a], [b]) => a - b)) {
      out += this.source.slice(from, start) + text;
      from = end;
    }
    return out + this.source.slice(from);
  }

  private change(start: number, end: number, text: string): void {
    if (this.source.slice(start, end) === text) return;
    this.count++;
    this.changes.set(start, { end, text });
  }

  private literalSlot(node: Literal): Slot {
    return this.slot(node.start + 1, node.end - 1, node.value as string, false);
  }

  private quasiSlot(node: TemplateElement): Slot {
    const { cooked } = node.value;
    return this.slot(node.start, node.end, typeof cooked === "string" ? cooked : node.value.raw, typeof cooked === "string");
  }

  private slot(start: number, end: number, cooked: string, template: boolean): Slot {
    // An empty part of a template can start where the next one does: it holds nothing to mask.
    const known = this.slots.get(start);
    if (known?.end === end) return known;
    const slot = slotOf(this.source, start, end, cooked, template);
    this.slots.set(start, slot);
    return slot;
  }

  /** Marks the literals of a value that a secret's name takes: its own, those joined to it, its alternatives, a call's default. */
  private hide(node: AnyNode | null | undefined): void {
    if (!node) return;
    switch (node.type) {
      case "Literal":
        if (typeof node.value === "string") this.secret.add(this.literalSlot(node));
        return;
      case "TemplateLiteral":
        for (const quasi of node.quasis) this.secret.add(this.quasiSlot(quasi));
        for (const expression of node.expressions) this.hide(expression);
        return;
      case "BinaryExpression":
        if (node.operator !== "+") return;
        this.hide(node.left);
        this.hide(node.right);
        return;
      case "LogicalExpression":
        this.hide(node.left);
        this.hide(node.right);
        return;
      case "ConditionalExpression":
        this.hide(node.consequent);
        this.hide(node.alternate);
        return;
      case "AssignmentExpression":
        this.hide(node.right);
        return;
      case "SequenceExpression":
        this.hide(node.expressions[node.expressions.length - 1]);
        return;
      case "ArrayExpression":
        for (const element of node.elements) this.hide(element);
        return;
      case "ChainExpression":
        this.hide(node.expression);
        return;
      case "AwaitExpression":
        this.hide(node.argument);
        return;
      case "TaggedTemplateExpression":
        this.hide(node.quasi);
        return;
      case "MemberExpression":
        // A part of a literal: `"…".length`, `["…"][0]`.
        this.hide(node.object);
        return;
      case "NewExpression":
      case "CallExpression": {
        const name = calleeName(node.callee);
        if (node.callee.type === "MemberExpression") this.hide(node.callee.object);
        // The first argument of any other call names a property or a field; the ones after it are its default.
        for (const argument of takesValue(name ?? "") ? node.arguments : node.arguments.slice(1)) this.hide(argument);
        return;
      }
      default:
        return;
    }
  }

  /** The parts of the text a `+`, a template, `.concat(` or `[…].join(` makes, in order. */
  private pieces(node: AnyNode, out: Piece[]): Piece[] {
    if (node.type === "Literal" && typeof node.value === "string") {
      this.joined.add(node);
      out.push(this.literalSlot(node));
    } else if (node.type === "Literal" && typeof node.value === "number") out.push({ code: String(node.value) });
    else if (node.type === "TemplateLiteral") {
      this.joined.add(node);
      node.quasis.forEach((quasi, n) => {
        out.push(this.quasiSlot(quasi));
        const expression = node.expressions[n];
        if (expression) this.pieces(expression, out);
      });
    } else if (node.type === "BinaryExpression" && node.operator === "+") {
      this.joined.add(node);
      this.pieces(node.left, out);
      this.pieces(node.right, out);
    } else if (node.type === "CallExpression" && node.callee.type === "MemberExpression" && memberName(node.callee) === "concat") {
      this.joined.add(node);
      this.pieces(node.callee.object, out);
      for (const argument of node.arguments) this.pieces(argument, out);
    } else if (
      node.type === "CallExpression" &&
      node.callee.type === "MemberExpression" &&
      memberName(node.callee) === "join" &&
      node.callee.object.type === "ArrayExpression"
    ) {
      this.joined.add(node);
      const separator = node.arguments.length === 0 ? "," : stringOf(node.arguments[0]);
      node.callee.object.elements.forEach((element, n) => {
        if (n > 0) out.push(separator === undefined ? CODE_PIECE : { code: separator });
        if (element) this.pieces(element, out);
      });
    } else out.push(CODE_PIECE);
    return out;
  }

  private visit(node: AnyNode, returnsSecret: boolean): void {
    if (!this.joined.has(node)) {
      const pieces = this.pieces(node, []);
      if (pieces.some(isSlot)) this.joins.push(pieces);
    }
    this.hideIn(node, returnsSecret);
    const inner = this.functionReturnsSecret(node) ?? returnsSecret;
    for (const child of childrenOf(node)) this.visit(child, inner);
  }

  /** For a function, or what names one: whether the name says it returns a secret (`getPassword`); undefined for any other node. */
  private functionReturnsSecret(node: AnyNode): boolean | undefined {
    const isFunction = (value: AnyNode | null | undefined): boolean => value?.type === "FunctionExpression" || value?.type === "ArrowFunctionExpression";
    switch (node.type) {
      case "FunctionDeclaration":
        return node.id ? isSecretName(node.id.name) : false;
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        return this.named.get(node) ?? (node.type === "FunctionExpression" && node.id ? isSecretName(node.id.name) : false);
      case "VariableDeclarator":
        if (node.init && isFunction(node.init)) this.named.set(node.init, targetNamesSecret(node.id));
        return undefined;
      case "AssignmentExpression":
        if (isFunction(node.right)) this.named.set(node.right, targetNamesSecret(node.left));
        return undefined;
      case "Property":
      case "PropertyDefinition":
      case "MethodDefinition":
        if (node.value && isFunction(node.value)) this.named.set(node.value, targetNamesSecret(node.key));
        return undefined;
      default:
        return undefined;
    }
  }
  private readonly named = new Map<AnyNode, boolean>();

  /** Marks the literals that stand in a secret's place by the structure at `node`. */
  private hideIn(node: AnyNode, returnsSecret: boolean): void {
    if (this.rules) {
      const regex = (value: AnyNode): void => {
        if (value.type === "Literal" && value.regex) this.change(value.start, value.end, `/${this.marker}/${value.regex.flags}`);
      };
      if (node.type === "Literal" && node.regex && this.rules.ranges(node.regex.pattern.replace(/\\([^\w\s])/g, "$1")).length > 0) regex(node);
      this.rules.place?.(node, (value) => {
        if (value.type === "TemplateElement") this.secret.add(this.quasiSlot(value));
        else if (value.type === "Literal" && typeof value.value === "string") this.secret.add(this.literalSlot(value));
        else regex(value);
      });
      return;
    }
    switch (node.type) {
      case "VariableDeclarator":
        if (targetNamesSecret(node.id)) this.hide(node.init);
        return;
      case "AssignmentExpression":
      case "AssignmentPattern":
        if (targetNamesSecret(node.left)) this.hide(node.right);
        return;
      case "Property":
      case "PropertyDefinition":
        if (targetNamesSecret(node.key) || (node.key.type === "Identifier" && !node.computed && isCredentialKey(node.key.name))) this.hide(node.value);
        return;
      case "ObjectExpression": {
        const entries = node.properties.flatMap((property) => {
          if (property.type !== "Property") return [];
          const name = property.key.type === "Identifier" ? property.key.name : stringOf(property.key);
          return name === undefined ? [] : [{ name: name.toLowerCase(), value: property.value as AnyNode }];
        });
        if (entries.some(({ name, value }) => NAMING_KEYS.has(name) && namesCredential(stringOf(value))))
          for (const { name, value } of entries) if (VALUE_KEYS.has(name)) this.hide(value);
        return;
      }
      case "ArrayExpression":
        // A pair: `["X-API-Key", "…"]`; two plain words are a list of names.
        if (node.elements.length === 2 && namesCredential(stringOf(node.elements[0]))) {
          if (!PLAIN_WORD.test(stringOf(node.elements[0]) ?? "") || !PLAIN_WORD.test(stringOf(node.elements[1]) ?? "")) this.hide(node.elements[1]);
        }
        return;
      case "BinaryExpression":
        if (!COMPARISONS.has(node.operator)) return;
        if (isSecretOperand(node.left)) this.hide(node.right);
        if (isSecretOperand(node.right)) this.hide(node.left);
        return;
      case "SwitchStatement":
        if (isSecretOperand(node.discriminant)) for (const branch of node.cases) this.hide(branch.test);
        return;
      case "ReturnStatement":
        if (returnsSecret) this.hide(node.argument);
        return;
      case "ArrowFunctionExpression":
        if (this.named.get(node) === true && node.body.type !== "BlockStatement") this.hide(node.body);
        return;
      case "NewExpression":
      case "CallExpression":
        this.hideArguments(node.callee, node.arguments);
        return;
      case "Literal":
        if (node.regex) this.maskRegex(node, node.regex.pattern, node.regex.flags);
        return;
      default:
        return;
    }
  }

  /** The arguments of a call that hold a credential: a sink's, those after a secret's name, and what a secret is compared with (`equals`). */
  private hideArguments(callee: AnyNode, args: readonly AnyNode[]): void {
    const name = calleeName(callee) ?? "";
    const sink = sinkArgument(name);
    if (sink !== undefined) this.hide(args[sink - 1]);
    if (namesCredential(stringOf(args[0]))) {
      // addQuery("u_token", "CONTAINS", "…"): the operator is no value.
      const from = args.length > 2 && isComparedOperator(stringOf(args[1]) ?? "") ? 2 : 1;
      for (const argument of args.slice(from)) this.hide(argument);
    }
    if (callee.type === "MemberExpression" && (name === "equals" || name === "equalsIgnoreCase") && args[0]) {
      if (isSecretOperand(callee.object)) this.hide(args[0]);
      if (isSecretOperand(args[0])) this.hide(callee.object);
    }
  }

  private maskRegex(node: AnyNode, pattern: string, flags: string): void {
    const holds = maskResultString(pattern, this.context).count > 0 || (plainValue(pattern) && maskCodeText(pattern, this.context) !== pattern);
    if (holds) this.change(node.start, node.end, `/${MARKER}/${flags}`);
  }

  /** The text that literals and code make together, masked; what goes is taken out of the literals it stands in. */
  private maskJoin(pieces: readonly Piece[]): void {
    const text = pieces.map((piece) => (isSlot(piece) ? piece.text : piece.code)).join("");
    let ranges: Array<[number, number]> | undefined;
    if (this.rules) {
      ranges = this.rules.ranges(text);
      if (ranges.length === 0) return;
    } else {
      const masked = maskCodeText(text, this.context);
      if (masked === text) return;
      ranges = hiddenRanges(text, masked);
    }
    let at = 0;
    /** The first range that ends after the piece starts: both run in the text's order, so one walk over each is enough. */
    let next = 0;
    const spans = pieces.map((piece) => {
      const start = at;
      at += isSlot(piece) ? piece.text.length : piece.code.length;
      const own: Array<[number, number]> = [];
      if (ranges) {
        while (next < ranges.length && (ranges[next] as [number, number])[1] <= start) next++;
        for (let i = next; i < ranges.length && (ranges[i] as [number, number])[0] < at; i++) {
          const [from, to] = ranges[i] as [number, number];
          own.push([from - start, to - start]);
        }
      }
      return { piece, length: at - start, own };
    });
    // A mask that ends inside the place of some code leaves no telling what it covers: every literal goes.
    const whole = ranges === undefined || spans.some(({ piece, length, own }) => !isSlot(piece) && own.some(([from, to]) => from > 0 || to < length));
    for (const { piece, own } of spans) {
      if (!isSlot(piece) || this.secret.has(piece) || piece.text === "" || (!this.rules && SCHEME.test(piece.text))) continue;
      if (!whole && own.length === 0) continue;
      let range = 0;
      // `render` asks for the characters in order.
      const hidden = (index: number): boolean => {
        while (range < own.length && (own[range] as [number, number])[1] <= index) range++;
        return index >= (own[range]?.[0] ?? Infinity);
      };
      this.change(piece.start, piece.end, render(piece, whole ? () => true : hidden, this.marker));
    }
  }

  private maskComment({ block, start, end }: CommentRange): void {
    const text = this.source.slice(start, end);
    if (this.rules) {
      this.change(start, end, replaceRanges(text, this.rules.comment?.(text) ?? this.rules.ranges(text), this.marker));
      return;
    }
    const count = { n: 0 };
    let masked = maskProse(text, count, (part) => maskCodeText(part, this.context));
    if (masked === text) return;
    // What opens and closes the comment stays, and so does the number of its lines.
    const open = /^(?:\/\*|\/\/|<!--|-->|#!)/.exec(text)?.[0] ?? "";
    const close = block ? "*/" : "";
    if (!masked.startsWith(open) || !masked.endsWith(close) || masked.length < open.length + close.length) masked = `${open} ${MARKER} ${close}`;
    const lost = lineBreaks(text).slice(lineBreaks(masked).length).join("");
    this.change(start, end, masked.slice(0, masked.length - close.length) + lost + close);
  }
}

// --- the source -------------------------------------------------------------------------------

/** True when masked source is the same code: the same tokens, only the text of its literals changed, on as many lines. */
function sameCode(before: Source, after: Source, source: string, masked: string): boolean {
  return (
    lineBreaks(source).length === lineBreaks(masked).length &&
    before.comments.length === after.comments.length &&
    before.tokens.length === after.tokens.length &&
    before.tokens.every((token, n) => token.label === after.tokens[n]?.label && token.text === after.tokens[n].text)
  );
}

/**
 * Source with the secrets of its literals, comments and regular expressions masked, and how many were
 * (see the head of this file); it masks to itself. Refused, with no text, when it does not parse at
 * its level, when it is longer than MAX_SOURCE, and when the masked code would not be the same code.
 */
export function maskSource(source: string, { level = "latest", ...context }: SourceContext = {}): MaskedSource {
  return maskWith(source, level, context);
}

/** Source with what `rules` say of its literals, comments and regular expressions masked; refused as maskSource refuses it. */
export function maskLiterals(source: string, rules: LiteralRules): MaskedSource {
  return maskWith(source, "latest", {}, rules);
}

function maskWith(source: string, level: SourceLevel, context: MaskContext, rules?: LiteralRules): MaskedSource {
  if (source.length > MAX_SOURCE) return { ok: false, reason: `the source is longer than ${MAX_SOURCE} characters` };
  let parsed: Source;
  try {
    parsed = read(source, level);
  } catch {
    // A syntax error, whose message can quote the source, or nesting past the parser's stack.
    return { ok: false, reason: "the source does not parse" };
  }
  try {
    const first = parsed;
    let value = source;
    let count = 0;
    for (let n = 0; n < PASSES; n++) {
      const pass = new Pass(value, context, rules);
      const masked = pass.run(parsed);
      if (masked === value)
        return sameCode(first, parsed, source, value) ? { ok: true, value, count } : { ok: false, reason: "the masked source is other code" };
      count += pass.count;
      value = masked;
      parsed = read(value, level);
    }
    return { ok: false, reason: "the masked source masks further" };
  } catch {
    return { ok: false, reason: "the source could not be masked" };
  }
}

// --- error.source: a secret over several lines (FIX-249) ---

/** The index of the first backtick of `text` that no backslash escapes; -1 when there is none. */
function backtick(text: string): number {
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "`") return i;
  }
  return -1;
}

/** True when `text` opens a template literal that it does not close: an odd number of unescaped backticks. */
function opens(text: string): boolean {
  let open = false;
  for (let rest = text, at = backtick(rest); at >= 0; at = backtick(rest)) {
    open = !open;
    rest = rest.slice(at + 1);
  }
  return open;
}

/** A line of a PEM block's body: base64, 32 characters or more (a block's lines are 64 or 76 wide). */
const PEM_BODY = /^\s*[A-Za-z0-9+/]{32,}={0,2}\s*$/;

/**
 * `lines` each through `line` (a log line's masking). A line that line masks and that opens a template literal, or a line
 * that starts a PEM block, takes the lines after it to the literal's (or the block's) end as one secret: their text is
 * the marker, and what follows the end goes through `line` again. A window can start inside a block (FIX-283): an END line
 * with no BEGIN before it in the window masks the lines from the window's start, and so does a run of PEM-body-shaped
 * lines at the window's start.
 */
export function maskSourceLines(lines: readonly string[], line: (text: string) => string): string[] {
  const out: string[] = [];
  let inside: "literal" | "pem" | undefined;
  let begun = false;
  let first = 0;
  while (first < lines.length && PEM_BODY.test(lines[first]!) && /[G-Zg-z+/]/.test(lines[first]!)) first += 1;
  if (first >= 2) for (let i = 0; i < first; i += 1) out.push(MARKER);
  else first = 0;
  for (const text of lines.slice(first)) {
    const begins = /-----BEGIN [A-Z ]{0,40}-----/.test(text);
    if (begins) begun = true;
    if (inside === "pem") {
      if (!/-----END /.test(text)) {
        out.push(MARKER);
        continue;
      }
      inside = undefined;
      out.push(line(text));
      continue;
    }
    if (inside === "literal") {
      const close = backtick(text);
      if (close < 0) {
        out.push(MARKER);
        continue;
      }
      const rest = text.slice(close);
      out.push(MARKER + line(rest));
      inside = opens(rest.slice(1)) ? "literal" : undefined;
      continue;
    }
    if (!begun && /-----END [A-Z ]{0,40}-----/.test(text) && !/-----BEGIN /.test(text)) {
      out.fill(MARKER);
      out.push(line(text));
      continue;
    }
    const masked = line(text);
    out.push(masked);
    if (begins && !/-----END /.test(text)) inside = "pem";
    else if (masked !== text && opens(text)) inside = "literal";
  }
  return out;
}
