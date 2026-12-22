// The conditions written in JavaScript that the knowledge keeps on `confidential` (B-292): a UI action's
// condition, a `javascript:` qualifier and a value that a script gives in a query. person-fields.ts says which
// field is a person's, reads encoded queries and calls this module. Pure: no I/O.
//
// The rule is not a list of the forms a comparison can take. It goes by what an expression holds:
//
// - A person's value is a path of the record to a person's field, a getter of the signed-in user
//   (masking.json `getters`), a variable, a member or a function with such a name, the record as a whole on a
//   table of users, and a text that reads as a part of an encoded query with a term on such a field, alone or
//   with the texts joined to it (`queried`).
// - In an expression that holds one (a comparison, a call, an array, joined texts) every literal goes: text,
//   templates, regular expressions, whatever stands between it and the person's value. `&&`, `||`, `!` and
//   `? :` separate expressions, so `current.state == 3` beside one keeps its literal.
// - Where a script holds a person's value and a construct this module does not know (a variable, a function, a
//   statement, a call outside the lists below), nothing says where that value goes, so the literals of the whole
//   script go. So do those of a script that gives what a person's field is compared with (`given`).
// - What a call or a place shows to be the name of a field, a table or a property stays, as does the operator
//   of a query method; so does a text that reads whole as a part of an encoded query, where the script's
//   value is a query: the values in it are masked by their fields. A role's name stays but in a `given` script.
// - A number is no text a marker can replace, so a script with one that may be a phone number is refused, and
//   its caller masks it whole. The same goes for an object's keys.
//
// A script that holds no such value keeps its literals but for addresses, and a person's name that only
// another script include knows to be one shows.

import type { AnyNode } from "../../vendor/acorn/acorn.mjs";
import { childrenOf, maskLiterals } from "./code.js";
import { PERSON_MARKER } from "./marker.js";
import maskingData from "./masking.json" with { type: "json" };
import { normalizeName } from "./names.js";
import { isComparedOperator } from "./text.js";

const { getters } = maskingData.person;
const GETTER = new RegExp(getters.pattern, getters.flags);

/**
 * Whether what a field is compared with identifies a person. `any`: nobody knows the field, and every
 * literal goes but the ones that can be nobody's (a small number, a date).
 */
export type Compared = "person" | "any" | false;

/** The stricter of two answers. */
export const strongest = (a: Compared, b: Compared): Compared => (a === "person" || b === "person" ? "person" : a || b);

export interface PersonFields {
  /** For a dotted path from `table` ("" when the table is not known). */
  compares(table: string, path: readonly string[]): Compared;
  /** For a column of a database view, `<prefix>_<field>`. */
  column(name: string): Compared;
  /** For a name that is on no table, as the last part of a property's. */
  named(name: string): Compared;
  /** Whether the records of a table are persons. */
  users(table: string): Compared;
}

/** What person-fields.ts knows of literals and queries. */
export interface CodeContext {
  /** The table of `current`; "" when it is not known. */
  table: string;
  fields: PersonFields;
  /** The script gives what a person's field is compared with. */
  given: Compared;
  /** A literal that can be nobody's. */
  keeps(text: string, compared: Compared): boolean;
  /** The parts of a literal, or of joined ones, that go wherever it stands: addresses, and values in a query. */
  ranges(text: string): Array<[number, number]>;
  /** True for a text that is a part of an encoded query from its start to its end. */
  isQuery(text: string): boolean;
  /** The terms of a text that reads as an encoded query or as a part of one, those that compare nothing left out. */
  terms(text: string): readonly QueryText[];
}

/** A term of an encoded query in a text: its field's place and its value's. */
export interface QueryText {
  path: readonly string[];
  compared: Compared;
  start: number;
  end: number;
  /** "" when no operator follows the field. */
  operator: string;
  valueStart: number;
  valueEnd: number;
}

/** Objects of the platform that say nothing of a person by themselves. */
const ROOTS: ReadonlySet<string> = new Set(["current", "previous", "gs", "g_user", "JSUtil", "undefined", "NaN"]);
/** The record a condition is about. */
const RECORDS: ReadonlySet<string> = new Set(["current", "previous"]);
/** Functions that give a value back in another type. */
const CONVERSIONS: ReadonlySet<string> = new Set(["String", "Number", "Boolean", "parseInt", "parseFloat"]);
/** Methods of a value that give the same value back. */
const SAME_VALUE: ReadonlySet<string> = new Set(["toString", "valueOf", "trim", "toLowerCase", "toUpperCase", "getDisplayValue"]);
/** Methods of a text, a list or a regular expression: what they give comes from what they are called on and their arguments. */
const VALUE_METHODS: ReadonlySet<string> = new Set([
  ...SAME_VALUE,
  ...["charAt", "charCodeAt", "concat", "contains", "endsWith", "equals", "equalsIgnoreCase", "exec", "includes", "indexOf", "isEmpty", "join"],
  ...["lastIndexOf", "localeCompare", "match", "matches", "replace", "replaceAll", "search", "slice", "split", "startsWith", "substr", "substring", "test"],
]);
/** Methods of a record that read the field their first argument names. */
const READS_FIELD: ReadonlySet<string> = new Set(["getValue", "getDisplayValue", "getElement"]);
/** Methods of a record or of a field that say something of it, and give no person. */
const RECORD_METHODS: ReadonlySet<string> = new Set([
  ...["canCreate", "canDelete", "canRead", "canWrite", "changes", "changesFrom", "changesTo", "getRecordClassName", "getRowCount", "getTableName"],
  ...["getUniqueValue", "hasAttachments", "hasNext", "hasValue", "instanceOf", "isActionAborted", "isNewRecord", "isValid", "isValidField"],
  ...["isValidRecord", "nil", "notNil", "operation"],
]);
/** Methods of `gs` that give no person. */
const SYSTEM_METHODS: ReadonlySet<string> = new Set([
  ...["getProperty", "hasRole", "hasRoleExactly", "hasRoles", "isDebugging", "isInteractive", "isLoggedIn", "isMobile", "nil", "tableExists"],
  ...["beginningOfToday", "dateGenerate", "daysAgo", "daysAgoEnd", "daysAgoStart", "endOfToday", "hoursAgo", "minutesAgo", "monthsAgo"],
  ...["monthsAgoStart", "now", "nowDateTime"],
]);
/** Methods of the signed-in user that say what the user may do, or of which group they are. */
const USER_METHODS: ReadonlySet<string> = new Set(["hasRole", "hasRoleExactly", "hasRoleFromList", "hasRoles", "isMemberOf"]);
const ROLE_METHODS: ReadonlySet<string> = new Set(["hasRole", "hasRoleExactly", "hasRoleFromList"]);
/** Methods whose first argument is a field's name, with the value it is compared with or set to after it. */
const FIELD_FIRST: ReadonlySet<string> = new Set(["addCondition", "addOrCondition", "addQuery"]);
/** Methods of a record that do the same; another object can have one of that name. */
const FIELD_FIRST_OF_RECORD: ReadonlySet<string> = new Set(["get", "setDisplayValue", "setValue"]);
/** Methods of a query whose first argument is a field's name and nothing else. */
const FIELD_ONLY: ReadonlySet<string> = new Set(["addNotNullQuery", "addNullQuery", "groupBy", "orderBy", "orderByDesc"]);
/** Methods that take an encoded query. */
const QUERY_METHODS: ReadonlySet<string> = new Set(["addEncodedQuery"]);
/** Classes whose constructor takes a table's name. */
const TABLE_CLASSES: ReadonlySet<string> = new Set(["GlideAggregate", "GlideRecord", "GlideRecordSecure"]);
/** Properties of a value that give no person. */
const VALUE_PROPERTIES: ReadonlySet<string> = new Set(["length"]);
/** Fields in a path, at most: no condition of an instance walks as far. */
const MAX_PATH = 32;
const FIELD_PATH = /^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/;
/** A regular expression's classes and counts: what is left names nothing when it has no letter and no digit. */
const PATTERN_SYNTAX = /\\[sSdDwWbBnrt]|\{\d+(?:,\d*)?\}/g;

/** What stands for a value that only the script's run knows in a text put together from parts: it can be a part of a field's name. */
const HOLE = "hole0";
/** Alternatives of one joined text that are read, at most; with more nobody knows its fields. */
const MAX_CHOICES = 8;
/** A text whose end can be the start of a field's name in a query: `caller_id.na`, `active=true^caller_`. */
const OPEN_FIELD = /(?:^|\^)(?:OR|NQ)?[a-z0-9_.]*[a-z][a-z0-9_.]*$/;

/** The start of a term after its `^`: what stands before it, and only the script knows, ends in one. */
const JOINED_TERM = /^(?:OR|NQ)(?=[a-z0-9])/;
/** How many parts before a text JOINED_TERM looks back for one only the script knows: empty texts and a lone `OR` between. */
const JOINED_BACK = 4;
/** Starts of fields' names and what can go on with them that are tried with each other, at most; with more all of them can. */
const MAX_TRIES = 10_000;

/** A part of a text that a script puts together: its text, or HOLE. */
interface Part {
  /** The literal, when it is one. */
  node?: AnyNode;
  text: string;
  hole: boolean;
  /** One of several texts that can stand there. */
  choice: boolean;
  /** A hole that is what the variable of `q += text` held before: what its declarations give is read apart (joinsField). */
  before?: true;
}

const literalText = (node: AnyNode | null | undefined): string | undefined =>
  node?.type === "Literal" && typeof node.value === "string" ? node.value : undefined;

const propertyName = (node: AnyNode): string | undefined => {
  if (node.type !== "MemberExpression") return undefined;
  return !node.computed && node.property.type === "Identifier" ? node.property.name : literalText(node.property);
};

/** `gs.getUser()` and `g_user`: the signed-in user. */
const isSignedIn = (node: AnyNode): boolean =>
  node.type === "Identifier"
    ? node.name === "g_user"
    : node.type === "CallExpression" &&
      node.callee.type === "MemberExpression" &&
      node.callee.object.type === "Identifier" &&
      node.callee.object.name === "gs" &&
      propertyName(node.callee) === "getUser";

const isRecordName = (node: AnyNode): boolean => node.type === "Identifier" && RECORDS.has(node.name);

/** What a text is joined from: `a + b`, a template, `a.concat(b)`, `[a, b].join('^')` with its separator; undefined for another node. */
function joinedBy(node: AnyNode): AnyNode[] {
  if (node.type === "BinaryExpression") return [node.left, node.right];
  if (node.type === "TemplateLiteral") return node.quasis.flatMap((quasi, n) => [quasi, ...(node.expressions[n] ? [node.expressions[n]] : [])]);
  if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression") return [];
  const { object } = node.callee;
  return object.type === "ArrayExpression" ? [...object.elements.filter((element) => element !== null), ...node.arguments] : [object, ...node.arguments];
}

const isJoin = (node: AnyNode): boolean => {
  if (node.type === "BinaryExpression") return node.operator === "+";
  if (node.type !== "CallExpression") return node.type === "TemplateLiteral";
  const name = propertyName(node.callee);
  return node.callee.type === "MemberExpression" && (name === "concat" || (name === "join" && node.callee.object.type === "ArrayExpression"));
};

/** The texts that `a ? b : c` or `a || b` can be, those of nested ones too. */
function alternativesOf(node: AnyNode): AnyNode[] {
  const found: AnyNode[] = [];
  const open = [node];
  for (let at = open.pop(); at; at = open.pop()) {
    if (at.type === "ConditionalExpression") open.push(at.alternate, at.consequent);
    else if (at.type === "LogicalExpression") open.push(at.right, at.left);
    else found.push(at);
  }
  return found;
}

/** Thrown for what no marker can stand for: a number that may be a phone number, the keys of an object. */
class Unreadable extends Error {}

/** One script: what in it is a person's, and from that the literals that go. */
class Reading {
  /** The literals that go whole. */
  readonly hidden = new Set<AnyNode>();
  /** The script holds a person's value, or gives one: its comments go too. */
  readonly personal: boolean;
  /** The script holds a construct that this module does not know. */
  private unknown = false;
  /** Whether an expression holds a person's value. */
  private readonly holds = new Map<AnyNode, Compared>();
  /** Literals that name a field, a table or a property, or an operator. */
  private readonly names = new Set<AnyNode>();
  private readonly roles = new Set<AnyNode>();
  /** The arguments that are encoded queries. */
  private readonly queries = new Set<AnyNode>();
  /** `gs.getUser()` where only the user's roles or groups are asked. */
  private readonly asked = new Set<AnyNode>();
  private readonly paths = new Map<AnyNode, readonly string[] | undefined>();
  /** The variables that hold a record. */
  private readonly records = new Set<string>();
  /** The nodes whose text is read as a part of a longer one. */
  private readonly joined = new Set<AnyNode>();
  /** The literals whose end can be a field's name in a query, or the start of one, with that end; variables can join them to another text. */
  private readonly fieldTexts = new Map<AnyNode, string>();
  /** The fields' names in queries that go on from a text that only the script knows: `x + 'me='`. */
  private readonly fieldEnds = new Set<string>();
  /** The literals that start with the field and the operator of a term, with that field: what stands before them can be the start of its name. */
  private readonly fieldStarts = new Map<AnyNode, string>();
  /** The literals directly after a text that only the script knows, where a field's name goes on. */
  private readonly glued = new Set<AnyNode>();
  /** Those that can go on with a field's name of which another literal is the start: no query by themselves. */
  private readonly continuing = new Set<AnyNode>();
  /** A literal starts with an operator: a variable before it can be the field. */
  private operatorText = false;
  /** What the record as a whole says of a person: its display value. On no one table it can be a user's. */
  private readonly record: Compared;

  constructor(
    program: AnyNode,
    private readonly context: CodeContext,
  ) {
    this.record = context.table === "" || context.table === "global" ? "any" : context.fields.users(context.table);
    this.findRecords(program);
    let held = this.survey(program);
    if (this.unknown && this.joinsField() && !held) held = "any";
    const { given } = context;
    this.personal = Boolean(given || held);
    if (given) this.mask(program, given);
    else if (held) this.separate(program);
  }

  private findRecords(node: AnyNode): void {
    const isRecord = (value: AnyNode | null | undefined): boolean =>
      value?.type === "NewExpression" && value.callee.type === "Identifier" && TABLE_CLASSES.has(value.callee.name);
    if (node.type === "VariableDeclarator" && node.id.type === "Identifier" && isRecord(node.init)) this.records.add(node.id.name);
    if (node.type === "AssignmentExpression" && node.left.type === "Identifier" && isRecord(node.right)) this.records.add(node.left.name);
    const text = node.type === "TemplateElement" ? node.value.raw : literalText(node);
    if (text !== undefined && OPEN_FIELD.test(text)) this.fieldTexts.set(node, text.slice(text.lastIndexOf("^") + 1).replace(/^(?:OR|NQ)/, ""));
    if (text !== undefined && /[=<>A-Z]/.test(text)) {
      // As it reads after a text that only the script knows.
      const [term] = this.context.terms(HOLE + text);
      if (term?.start === 0 && term.operator) {
        if (term.end === HOLE.length) this.operatorText = true;
        else this.fieldStarts.set(node, text.slice(0, term.end - HOLE.length));
      }
    }
    for (const child of childrenOf(node)) this.findRecords(child);
  }

  /**
   * The path a chain of members names from `current` or `previous`: `current.caller_id.email`,
   * `current.caller_id.getRefRecord().email`. Undefined for any other node, and for a path longer than MAX_PATH.
   */
  private recordPath(node: AnyNode): readonly string[] | undefined {
    if (this.paths.has(node)) return this.paths.get(node);
    const path = this.readPath(node);
    const kept = path && path.length <= MAX_PATH ? path : undefined;
    this.paths.set(node, kept);
    return kept;
  }

  private readPath(node: AnyNode): readonly string[] | undefined {
    if (node.type === "Identifier") return RECORDS.has(node.name) ? [] : undefined;
    if (node.type === "ChainExpression") return this.recordPath(node.expression);
    if (node.type === "CallExpression" && node.callee.type === "MemberExpression") {
      const path = this.recordPath(node.callee.object);
      const name = propertyName(node.callee) ?? "";
      if (!path) return undefined;
      if (SAME_VALUE.has(name) && node.arguments.length === 0) return path;
      if (name === "getRefRecord" || name === "getGlideObject") return path;
      const field = READS_FIELD.has(name) ? literalText(node.arguments[0]) : undefined;
      return field !== undefined && FIELD_PATH.test(field) ? [...path, ...field.split(".", MAX_PATH + 1)] : undefined;
    }
    if (node.type !== "MemberExpression") return undefined;
    const path = this.recordPath(node.object);
    const name = propertyName(node);
    return path && name !== undefined ? [...path, name] : undefined;
  }

  // --- what holds a person's value -------------------------------------------------------------------

  /** Whether a name that is on no record is a person's: a variable (`userEmail`), a function (`getUserName`), a member of another object. */
  private named(name: string, bare: boolean): Compared {
    const field = normalizeName(name.replace(/^get(?=[A-Z])/, ""));
    if (GETTER.test(field)) return "person";
    return bare && field === "name" ? false : this.context.fields.compares("", [field]);
  }

  private survey(node: AnyNode): Compared {
    const parts = this.joined.has(node) ? undefined : this.joinOf(node);
    const held = strongest(parts ? this.queried(parts) : false, this.own(node));
    this.holds.set(node, held);
    return held;
  }

  private surveyAll(nodes: Iterable<AnyNode | null>): Compared {
    let held: Compared = false;
    for (const node of nodes) if (node) held = strongest(held, this.survey(node));
    return held;
  }

  private own(node: AnyNode): Compared {
    switch (node.type) {
      case "Program":
        if (node.body.filter(({ type }) => type !== "EmptyStatement").length !== 1) this.unknown = true;
        return this.surveyAll(node.body);
      case "Identifier":
        if (RECORDS.has(node.name)) return this.record;
        if (ROOTS.has(node.name)) return false;
        this.unknown = true;
        return this.named(node.name, true);
      case "BinaryExpression":
        if (node.operator === "in" || node.operator === "instanceof") this.unknown = true;
        return this.surveyAll(childrenOf(node));
      case "EmptyStatement":
      case "ExpressionStatement":
      case "ChainExpression":
      case "UnaryExpression":
      case "LogicalExpression":
      case "ConditionalExpression":
      case "ArrayExpression":
      case "TemplateLiteral":
      case "TemplateElement":
      case "Literal":
        return this.surveyAll(childrenOf(node));
      case "MemberExpression":
        return this.member(node);
      case "NewExpression": {
        this.unknown = true;
        const { callee } = node;
        const table = callee.type === "Identifier" && TABLE_CLASSES.has(callee.name) ? literalText(node.arguments[0]) : undefined;
        const held = this.surveyAll([callee.type === "Identifier" ? null : callee, ...node.arguments]);
        if (table === undefined || !FIELD_PATH.test(table)) return held;
        this.names.add(node.arguments[0] as AnyNode);
        return strongest(held, this.context.fields.users(table));
      }
      case "CallExpression":
        return this.call(node.callee, node.arguments, node);
      case "Property":
        this.unknown = true;
        return this.surveyAll([node.computed ? node.key : null, node.value]);
      default:
        this.unknown = true;
        return this.surveyAll(childrenOf(node));
    }
  }

  private member(node: Extract<AnyNode, { type: "MemberExpression" }>): Compared {
    const { fields, table } = this.context;
    const held = this.surveyAll([isRecordName(node.object) ? null : node.object, node.computed ? node.property : null]);
    const path = this.recordPath(node);
    if (path) {
      if (node.computed) this.names.add(node.property);
      return strongest(held, fields.compares(table, path));
    }
    const name = propertyName(node);
    if (isSignedIn(node.object)) {
      if (node.computed && name !== undefined && FIELD_PATH.test(name)) this.names.add(node.property);
      return "person";
    }
    // `….split(' ')[0]`: a part of what the object holds.
    if (node.property.type === "Literal" && typeof node.property.value === "number") return held;
    if (name === undefined || !VALUE_PROPERTIES.has(name)) this.unknown = true;
    // `current[field]`: which field it is only the script knows.
    if (name === undefined) return this.recordPath(node.object) ? strongest(held, "any") : held;
    return VALUE_PROPERTIES.has(name) ? held : strongest(held, this.named(name, false));
  }

  private call(callee: AnyNode, args: readonly AnyNode[], node: AnyNode): Compared {
    const { fields, table } = this.context;
    if (callee.type === "Identifier") {
      const held = strongest(this.surveyAll(args), this.valueAfterField("", args));
      if (CONVERSIONS.has(callee.name)) return held;
      this.unknown = true;
      return strongest(held, this.named(callee.name, true));
    }
    if (callee.type !== "MemberExpression") {
      this.unknown = true;
      return this.surveyAll([callee, ...args]);
    }
    const { object } = callee;
    const name = propertyName(callee);
    if (name === undefined) {
      this.unknown = true;
      return this.surveyAll([callee, ...args]);
    }
    const signedIn = isSignedIn(object);
    if (signedIn && USER_METHODS.has(name)) this.asked.add(object);
    let held = this.surveyAll([isRecordName(object) ? null : object, ...args]);
    const [first] = args;
    const text = literalText(first);
    const field = text !== undefined && FIELD_PATH.test(text) ? text : undefined;
    const onRecord = this.recordPath(object) !== undefined;

    if (QUERY_METHODS.has(name) || (name === "addQuery" && args.length === 1)) for (const argument of args) this.queries.add(argument);
    if (first && field !== undefined) {
      const isRecord = onRecord || (object.type === "Identifier" && this.records.has(object.name));
      if (FIELD_ONLY.has(name) || ((FIELD_FIRST.has(name) || (isRecord && FIELD_FIRST_OF_RECORD.has(name))) && args.length > 1)) this.names.add(first);
      if (FIELD_FIRST.has(name) && args.length > 2 && isComparedOperator(literalText(args[1]) ?? "")) this.names.add(args[1] as AnyNode);
      if (isRecord && (READS_FIELD.has(name) || name === "isValidField")) this.names.add(first);
      if (READS_FIELD.has(name) && !onRecord) held = strongest(held, fields.compares("", field.split(".")));
    }
    if (object.type === "Identifier" && object.name === "gs") {
      if (ROLE_METHODS.has(name) && first) this.roles.add(first);
      if (name === "getProperty" && first && text !== undefined && /^[\w.]+$/.test(text)) {
        this.names.add(first);
        return strongest(held, this.namedProperty(text));
      }
      if (SYSTEM_METHODS.has(name)) return held;
      if (this.asked.has(node)) return held;
      const own = this.named(name, false);
      if (!GETTER.test(normalizeName(name.replace(/^get(?=[A-Z])/, "")))) this.unknown = true;
      return strongest(held, own);
    }
    if (signedIn) {
      if (!USER_METHODS.has(name)) return "person";
      if (ROLE_METHODS.has(name) && first) this.roles.add(first);
      return held;
    }
    held = strongest(held, this.valueAfterField(onRecord ? table : "", args, this.recordPath(object)));
    const path = this.recordPath(node);
    if (path) return strongest(held, path.length ? fields.compares(table, path) : this.record);
    // `addQuery(field, 'Jane')`: which field it is only the script knows.
    const takesField = FIELD_FIRST.has(name) || (onRecord && FIELD_FIRST_OF_RECORD.has(name));
    if (takesField && args.length > 1 && text === undefined) held = strongest(held, "any");
    // So with `current.getValue(field)`.
    if (onRecord && READS_FIELD.has(name) && args.length > 0) held = strongest(held, "any");
    else if (RECORD_METHODS.has(name)) return held;
    else if (isRecordName(object)) held = strongest(held, this.record);
    if (VALUE_METHODS.has(name)) return held;
    // `form.getDisplayBox('caller_id')`
    if (field !== undefined && /^get[A-Z]/.test(name)) held = strongest(held, fields.compares(onRecord ? table : "", field.split(".")));
    this.unknown = true;
    return strongest(held, this.named(name, false));
  }

  /** `addQuery('email', …)`, `check('email', …)`: what comes after a field's name is compared with it. */
  private valueAfterField(table: string, args: readonly AnyNode[], path: readonly string[] = []): Compared {
    const field = literalText(args[0]);
    if (field === undefined || args.length < 2 || !FIELD_PATH.test(field)) return false;
    return this.context.fields.compares(table, [...path, ...field.split(".")]);
  }

  /** `x_acme.approver_email`: by the last part of a property's name. */
  private namedProperty(property: string): Compared {
    const last = normalizeName(property.slice(property.lastIndexOf(".") + 1));
    return last === "name" ? false : this.context.fields.named(last);
  }

  // --- texts that are put together --------------------------------------------------------------------

  /**
   * The texts that the value of `node` can be, when it is one: of a literal, of joined texts, and of `q += text` with what the
   * variable holds before. Each is read as an encoded query (queried). Undefined for another node.
   */
  private joinOf(node: AnyNode): Part[][] | undefined {
    const added = node.type === "AssignmentExpression" && node.operator === "+=";
    if (!added && !isJoin(node) && literalText(node) === undefined) return undefined;
    const read = (choice: number): { parts: Part[]; choices: number } => {
      const parts: Part[] = added ? [{ text: HOLE, hole: true, choice: false, before: true }] : [];
      return { choices: this.parts(added ? node.right : node, parts, choice, false), parts };
    };
    const first = read(0);
    if (first.choices > MAX_CHOICES) return [];
    return [first.parts, ...Array.from({ length: first.choices - 1 }, (_, n) => read(n + 1).parts)];
  }

  /** The parts of one text that `node` can be, with the nth of each place's alternatives; gives back how many there are at most. */
  private parts(node: AnyNode, out: Part[], n: number, choice: boolean): number {
    const all = (nodes: Iterable<AnyNode | null>): number => {
      let most = 1;
      for (const part of nodes) if (part) most = Math.max(most, this.parts(part, out, n, choice));
      return most;
    };
    const text = (value: string): number => {
      // The texts since the last part only the script knows, a few back: an empty one or a lone `OR` does not part them.
      let joined = value;
      for (let at = out.length - 1; at >= Math.max(0, out.length - JOINED_BACK); at--) {
        const before = out[at];
        if (!before) break;
        if (before.hole) {
          if (JOINED_TERM.test(joined)) before.text = `${HOLE}^`;
          break;
        }
        joined = before.text + joined;
      }
      out.push({ node, text: value, hole: false, choice });
      return 1;
    };
    this.joined.add(node);
    if (node.type === "Literal" && !node.regex) return text(String(node.value));
    if (node.type === "TemplateElement") return text(node.value.cooked ?? node.value.raw);
    if (node.type === "ConditionalExpression" || node.type === "LogicalExpression") {
      const alternatives = alternativesOf(node);
      if (alternatives.length > MAX_CHOICES) return alternatives.length;
      const before = out.length;
      let most = alternatives.length;
      for (const [at, alternative] of alternatives.entries()) {
        // Every one is gone through, so that each of its nodes is known to be a part of this text.
        const kept = out.length;
        most = Math.max(most, this.parts(alternative, out, n, true));
        if (at !== n % alternatives.length) out.length = kept;
      }
      if (out.length === before) out.push({ text: "", hole: false, choice: true });
      return most;
    }
    if (node.type === "TemplateLiteral") return all(node.quasis.flatMap((quasi, at) => [quasi, node.expressions[at] ?? null]));
    if (node.type === "BinaryExpression" && node.operator === "+") return all([node.left, node.right]);
    if (node.type === "CallExpression") {
      const { callee, arguments: args } = node;
      const [first] = args;
      if (callee.type === "Identifier" && CONVERSIONS.has(callee.name) && first) return all([first]);
      if (callee.type === "MemberExpression") {
        const { object } = callee;
        const name = propertyName(callee) ?? "";
        if (name === "concat" && object.type !== "ArrayExpression") return all([object, ...args]);
        if (name === "toString" && args.length === 0 && this.recordPath(node) === undefined) return all([object]);
        if (name === "join" && object.type === "ArrayExpression") {
          this.joined.add(object);
          const separator = first ? literalText(first) : ",";
          let most = 1;
          for (const [at, element] of object.elements.entries()) {
            if (at > 0) out.push({ text: separator ?? HOLE, hole: separator === undefined, choice: false });
            if (element) most = Math.max(most, this.parts(element, out, n, choice));
          }
          return most;
        }
      }
    }
    // Its own texts are no parts of this one.
    this.joined.delete(node);
    out.push({ text: HOLE, hole: true, choice });
    return 1;
  }

  /** Whether one of `texts` reads as a part of an encoded query with a term on a person's field, or on one that only the script knows; no text at all: nobody read them. */
  private queried(texts: readonly Part[][]): Compared {
    let held: Compared = texts.length ? false : "any";
    for (const parts of texts) {
      const text = parts.map((part) => part.text).join("");
      if (!/[=<>A-Z]/.test(text) && !parts.some(({ hole }) => hole)) continue;
      let at = 0;
      const places = parts.map((part) => ({ ...part, start: at, end: (at += part.text.length) }));
      /** The first part that ends after a term starts: both run in the text's order. */
      let next = 0;
      for (const term of this.context.terms(text)) {
        while (next < places.length && (places[next]?.end ?? 0) <= term.start) next++;
        const own: typeof places = [];
        for (let n = next; n < places.length && (places[n]?.start ?? 0) < term.end; n++) own.push(places[n] as (typeof places)[number]);
        held = strongest(held, this.termHolds(term, text, own));
      }
    }
    return held;
  }

  private compares(name: string): Compared {
    const { fields, table } = this.context;
    const path = name.split(".").filter((part) => part !== "");
    return path.length ? strongest(fields.compares(table, path), fields.compares("", path)) : false;
  }

  /**
   * Whether variables can join the script's literals to a person's field in a query: `var f = 'caller_id.name', o = '='; f + o + x`,
   * `var q = 'caller_id.na'; q += 'me='`. With two that can be the start of one name nobody knows which, or how they follow.
   * Finds the literals that go on with such a name (`continuing`).
   */
  private joinsField(): boolean {
    const texts = [...new Set([...this.fieldTexts].filter(([node]) => !this.names.has(node) && !this.roles.has(node)).map(([, text]) => text))];
    const many = texts.length * this.fieldStarts.size > MAX_TRIES;
    for (const [node, end] of this.fieldStarts) {
      const held = this.compares(end);
      // Such a field's value is masked already, where the text reads as a term by itself.
      if (held && !end.startsWith(".")) continue;
      if (held || many || (texts.length > 1 && this.glued.has(node)) || texts.some((text) => this.compares(text + end))) this.continuing.add(node);
    }
    if (this.continuing.size > 0) return true;
    if (this.operatorText && texts.some((text) => this.compares(text))) return true;
    const [only] = texts;
    if (only === undefined || this.fieldEnds.size === 0) return false;
    return texts.length > 1 || [...this.fieldEnds].some((end) => this.compares(only + end));
  }

  /** `own`: the parts that the term's field is made of. */
  private termHolds(term: QueryText, text: string, own: ReadonlyArray<Part & { start: number; end: number }>): Compared {
    const { start, end, operator, compared } = term;
    const hole = own.find((part) => part.hole);
    // `'caller_id.name' + operator + 'Jane'`
    if (!operator) return hole ? this.compares(text.slice(start, Math.max(start, hole.start))) : false;
    // `(x ? 'caller_id' : 'state') + '='`: another alternative can make another field.
    const open = own.some((part) => part.choice && (part.start > start || part.end < end)) ? "any" : false;
    if (!hole) return strongest(compared, open);
    let known = "";
    let at = start;
    for (const part of own) {
      if (!part.hole) continue;
      known += text.slice(at, Math.max(at, part.start));
      at = part.end;
    }
    known += text.slice(at, end);
    // A field's path that goes on, or starts, at a dot beside a part only the script knows can be any field's.
    if (known === "" || known.endsWith(".") || (known.startsWith(".") && !hole.before)) return strongest(compared, "any");
    if (hole.start === start) {
      this.fieldEnds.add(known);
      const next = own[own.indexOf(hole) + 1]?.node;
      if (next) this.glued.add(next);
    }
    return strongest(strongest(compared, this.compares(known)), open);
  }

  // --- what goes --------------------------------------------------------------------------------------

  /** Follows what separates expressions, to the ones that hold a person's value. */
  private separate(node: AnyNode): void {
    const each = (nodes: Iterable<AnyNode | null | undefined>): void => {
      for (const child of nodes) if (child) this.separate(child);
    };
    const held = this.holds.get(node) || "any";
    switch (node.type) {
      case "Literal":
      case "TemplateElement":
        // What the script gives, or a part of it, or a variable's value: a query stays.
        return this.literal(node, "any", true);
      case "UnaryExpression":
        if (node.operator === "!") return each(childrenOf(node));
        break;
      case "BinaryExpression":
      case "TemplateLiteral":
        if (!isJoin(node)) break;
        return this.holds.get(node) || this.unknown ? this.join(node, held) : each(childrenOf(node));
      case "CallExpression":
        if (isJoin(node) && (this.holds.get(node) || this.unknown)) return this.join(node, held);
        if (node.callee.type === "FunctionExpression" || node.callee.type === "ArrowFunctionExpression") {
          this.separate(node.callee);
          for (const argument of node.arguments) this.mask(argument, held);
          return;
        }
        break;
      case "ArrayExpression":
      case "MemberExpression":
      case "NewExpression":
      case "ObjectExpression":
      case "SwitchStatement":
      case "TaggedTemplateExpression":
        break;
      default:
        // `&&`, `||`, `? :`, and where the script is unknown its statements, declarations and functions.
        return each(childrenOf(node));
    }
    if (this.holds.get(node) || this.unknown) this.mask(node, held);
  }

  /** Every literal under `node` goes, but names and what can be nobody's. */
  private mask(node: AnyNode, compared: Compared): void {
    if (this.queries.has(node)) return this.join(node, compared);
    if (node.type === "Literal" || node.type === "TemplateElement") return this.literal(node, compared, false);
    // An identifier that is a key can be a name as well, and no marker can stand for it.
    if (node.type === "Property" && !node.computed && node.key.type !== "Literal") throw new Unreadable();
    for (const child of childrenOf(node)) this.mask(child, compared);
  }

  /**
   * Joined texts, or the argument of addEncodedQuery: the texts that read as parts of a query stay, with the values in them masked
   * by their fields, unless they go on with what stands before them (`follows`); every other literal goes.
   */
  private join(node: AnyNode, compared: Compared, follows = false): void {
    if (node.type === "Literal" || node.type === "TemplateElement") {
      const text = literalText(node) ?? (node.type === "TemplateElement" ? (node.value.cooked ?? node.value.raw) : "");
      return this.literal(node, compared, !follows || text.startsWith("^"));
    }
    if (node.type === "ConditionalExpression" || node.type === "LogicalExpression") {
      // The condition is no part of the text.
      if (node.type === "ConditionalExpression") this.separate(node.test);
      for (const alternative of node.type === "ConditionalExpression" ? [node.consequent, node.alternate] : [node.left, node.right]) {
        this.join(alternative, compared, follows);
      }
      return;
    }
    if (!isJoin(node)) return this.mask(node, compared);
    const separator = node.type === "CallExpression" && propertyName(node.callee) === "join" ? literalText(node.arguments[0]) : undefined;
    let open = follows;
    for (const part of joinedBy(node)) {
      this.join(part, compared, open && !separator?.endsWith("^"));
      const text = part.type === "TemplateElement" ? (part.value.cooked ?? part.value.raw) : literalText(part);
      if (text !== "") open = !text?.endsWith("^");
    }
  }

  private literal(node: Extract<AnyNode, { type: "Literal" | "TemplateElement" }>, compared: Compared, query: boolean): void {
    const { keeps, isQuery, given } = this.context;
    if (this.names.has(node) || (!given && this.roles.has(node))) return;
    const { value } = node;
    if (node.type === "Literal") {
      if (typeof value === "number" || typeof value === "bigint") {
        // As long as a phone number, however it is written.
        if (String(value).replace(/\D/g, "").length > 6) throw new Unreadable();
        return;
      }
      if (node.regex) {
        if (/[\p{L}\p{N}]/u.test(node.regex.pattern.replace(PATTERN_SYNTAX, ""))) this.hidden.add(node);
        return;
      }
      if (typeof value !== "string") return;
    }
    const text = typeof value === "string" ? value : ((value as { cooked?: string | null; raw: string }).cooked ?? (value as { raw: string }).raw);
    if (!keeps(text, compared) && !(query && isQuery(text) && !this.continuing.has(node))) this.hidden.add(node);
  }
}

/** The literals of a script masked: its text, or undefined when it cannot be read. */
export function maskCode(text: string, context: CodeContext): string | undefined {
  let reading: Reading | undefined;
  const masked = maskLiterals(text, {
    marker: PERSON_MARKER,
    ranges: (literal) => context.ranges(literal),
    comment: (comment) => {
      if (!reading?.personal) return context.ranges(comment);
      const open = /^(?:\/\*|\/\/|<!--|-->|#!)/.exec(comment)?.[0].length ?? 0;
      const close = comment.startsWith("/*") ? 2 : 0;
      return context.keeps(comment.slice(open, comment.length - close), "any") ? [] : [[open, comment.length - close]];
    },
    place: (node, hide) => {
      if (node.type === "Program") reading = new Reading(node, context);
      if (reading?.hidden.has(node)) hide(node);
    },
  });
  return masked.ok ? masked.value : undefined;
}
