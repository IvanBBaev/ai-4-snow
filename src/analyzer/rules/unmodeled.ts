// EXEC-UNMODELED (FIX-152; OD-68 E8-Q7): a form the analyzer's model of a parsed script completes
// and resolves, but to a value the run may not give it. Pure: no I/O.
//
// FIX-112 refuses what the walk cannot complete or resolve. These forms complete: the model reads
// them, and reads a write or a never-list switch behind them as data or as no effect. One rule, tier
// X and never suppressible, closes the class: outside a story frame a script that uses any of its
// forms runs only with the user's `--allow EXEC-UNMODELED`, on a profile that is not protected; a
// protected profile refuses it (OD-11), and so does an instance that says it is production (B-268).
// Inside a frame the rule does not run: the forms are outside B-967's positive list, and
// FRAME-READ-STRICT refuses them. A script of the class whose text can name a target of the never
// list (never-text.ts: a listed table, property, preference, a call matcher's class or method, a
// namespace class word, in code, strings or comments, in every decoding the engine applies, also
// spelled in parts, and in a `--file`) is refused on every profile, as the never list is, under the
// rule of each row it can name: the form may reach any write it hides.
//
// The class's forms, each a case of the rule (a later finding of the class is a case of its tests):
//   - `with`, inside which a name may be a member of the object;
//   - reflection: `Reflect`, `Proxy`, the descriptor and prototype APIs (`defineProperty`,
//     `getOwnPropertyDescriptor`, `setPrototypeOf`, …), the legacy accessors (`__proto__`,
//     `__defineGetter__`, …) and `constructor`, on any value, and `Object` itself taken as a value or
//     read by a name the analyzer cannot tell;
//   - a copy of a value that is not the script's own data (an object spread, `Object.assign`,
//     `Object(x)`, `new Object(x)`, `Object.create` of a prototype the script does not own), and
//     `Object.values` or `Object.entries` of one; destructuring of one; a thrown value that is no
//     error or text;
//   - a getter or a setter the script gives an object or a class, and a function given to
//     `JSON.stringify` as the replacer: each turns a read into a call with a value the analyzer
//     does not follow (a conversion method of the script's own object is its own function, walked
//     where it stands; one written on a built-in's prototype is a write below);
//   - a write (an assignment, `++`, `delete`, a loop's head) of a name the script does not declare,
//     of a member of the global object (`global`, `globalThis`, a `this` that may be it, an alias), or
//     of a member of a global or of an alias of one: a built-in, a platform global or its
//     prototype; one under such a name or `prototype` on a value the analyzer cannot type; the global
//     object or a built-in's prototype handed where the alias model does not follow it (a call's or a
//     tag's argument, a return, a container, a choice); a prototype given a value that is not the
//     script's own (the platform's class helper over a closed or catalogued class too);
//     `Object.freeze`, `seal` or `preventExtensions` of one; on a `--raw` run, a top-level
//     declaration under a platform global's name, which replaces it;
//   - on a `--raw` run, where a top-level variable is a member of the global object: a member of the
//     global object by a top-level variable's name, or by a name the analyzer cannot tell, and a
//     computed member whose key holds a top-level variable in a script that calls code the analyzer
//     does not see, which may rewrite it;
//   - a value from code the analyzer does not see where it may be a namespace, a class, the global
//     object, `Object` or `Reflect`: a capitalised class-word member of a value the analyzer cannot
//     type; a function such code gives, run by `.call`, `.apply` or `.bind`, or called, with a value
//     that is not the script's own data; a callback's `thisArg` that is not; a reflective or
//     enumerating method's name (`values`, `entries`, `assign`, `get` with an object, …) called on
//     such a value with one; a member written by a name the analyzer cannot tell on an object an
//     unseen constructor built;
//   - a member of a platform object that is no record (`gs`, the user, the session, a closed
//     class, a `GlideQuery`) read by a name the analyzer cannot tell, which may be any method;
//   - a call matcher's method name (`setCurrentApplicationId`) kept in a container: an array's
//     element, an object's value, any key of an object or a class (the script's own method's too),
//     read with the one reader below (readOf), so a name joined, folded or held in a variable counts;
//   - a method of a closed catalogue class that the platform's API reference does not list for it
//     (data/platform-methods.json, B-026) and no catalogue row names: an unknown effect.
// Code the analyzer does not see is a global outside the groups it knows (a script include, an
// application's namespace) and each of Java's ways whatever its group (FIX-159's one set,
// java-roots.ts, which EXEC-JAVA refuses beside); what Java gives is no run-time read, as Java
// reaches the script's own text.
// The script's own data, which no form above reads as anything else, is a literal, a template, a
// string, `JSON.parse`'s result, `A4S.params`, the script's own function, or a variable every write
// of which is such data and which the script only reads (no member written, passed to code, stored
// elsewhere or returned), within MAX_DATA_STEPS steps; a parameter is when each call of the script's
// own function gives it such data. A pattern on the wrapper's own `A4S`, whose members the analyzer
// knows, is none of the forms: its write helpers so taken are writes.
// Every reader takes each operand a choice, a logical operator, a comma, an assignment or parentheses
// may give (candidatesOf): a form where one of them may be one, data where all of them are.
// One reader of the script's own literals (readOf, review round 6) reads what a value may be, as text,
// for the container form, the text test (each `+` join, template, `+=`, `concat`, `join`, `reduce` and
// decoding) and a decoder's input alike, as the never rule reads a table argument: a literal is its
// text; a `+` join, `+=`, `concat` and a template are their parts in order; a choice is the choice of
// its candidates; a variable is the choice of all its writes, itself among them where it grows; an array
// is its elements (a literal's, a copy's, what `push` and the like put in), an object its keys and
// values; iterating either (every loop, `values()`, `entries()` with a destructured head, `keys()`,
// `shift`, `pop`, `at`, an index, every array callback, `reduce`'s and `reduceRight`'s sum) gives the
// choice of them, and a join of them is their text in the order the reader knows, else any number of
// them; a text's `split` gives its parts (where the text is no known one, any number of its fragments).
// Past MAX_SPELL_DEPTH a value is unread (fail closed), a list or an object inside it too. A part it
// cannot spell is read at run time (an ordinary unknown), the script's own text (a number, a character,
// a slice, a split by a pattern), or one it cannot tell from a read. A decoding (the engine's,
// JSON.parse's, the platform's decoders, a decryption, XML parsing) of a known input is its fold; of a
// value read at run time an unknown part; of any other a mark (never-text.ts): of the script's own text
// (every part of the input is, ruling (b)) it may be any name, and kept in a container it is the
// container form itself (the lead's reading, review round 4); of one the reader cannot tell from a read
// (a join with a run-time read too) it makes no form, and may be any name in a script of the class.

import type {
  AnyNode,
  ArrayExpression,
  AssignmentExpression,
  CallExpression,
  Identifier,
  MemberExpression,
  NewExpression,
  Program,
  TaggedTemplateExpression,
} from "../../../vendor/acorn/acorn.mjs";
import { closedClass, knownClass, lookupMethod, serverGlobal, stripGlobal } from "../api.js";
import { childrenOf, isFunction, isVariableName, parentMap, patternIdentifiers, unwrap } from "../ast.js";
import platformMethodsData from "../data/platform-methods.json" with { type: "json" };
import dangerousData from "../data/dangerous.json" with { type: "json" };
import { globalAliases, type GlobalAliases } from "../global-object.js";
import { memberNameOf } from "../invocations.js";
import { JAVA_ROOTS } from "../java-roots.js";
import { programReach, type GlobalKind, type Reach, type ReachKey } from "../reach.js";
import {
  BOOLEAN_METHODS,
  BOOLEAN_TEXT,
  CASE_METHODS,
  CHARACTER_METHODS,
  DECODED_OPEN,
  ELEMENT_CALLBACKS,
  EMPTY_TEXT,
  FILLING_METHODS,
  FOLD_METHODS,
  FUNCTION_TEXT,
  MARK_SHORT,
  MARK_TEXT,
  MARK_UNKNOWN,
  NULL_TEXT,
  NUMBER_METHODS,
  NUMBER_TEXT,
  radixText,
  OBJECT_TEXT,
  JSON_PART,
  OWN_PART,
  READING_FUNCTIONS,
  SHORTEST_SWITCH,
  TELL_PART,
  TEXT_METHODS,
  TYPE_TEXT,
  UNDEFINED_TEXT,
  allUnknown,
  base64Text,
  characterBound,
  containerNames,
  decodedInput,
  derivedName,
  engineDecoding,
  foldTextCall,
  holdsText,
  htmlText,
  inProgress,
  joinedElement,
  jsonStrings,
  letterRuns,
  decodedRuns,
  groupTexts,
  maySpellSwitchMethod,
  mixedOnly,
  mixedSilentView,
  neverTextHits,
  ownText,
  repeated,
  rewriteLeaves,
  splitFragments,
  switchRuns,
  textView,
  textsOf,
  urlText,
  type FoldValue,
  type NeverTextHit,
  type LetterEscapes,
  type TextDecoding,
} from "../never-text.js";
import type { PolicyFinding, RuleDef } from "../policy/prerun.js";
import { isScriptFunction, type Binding, type Definition } from "../scope.js";
import { UNKNOWN_NAME, UNREAD_NAME, textName, type SpelledName } from "../spelled.js";
import type { Position } from "../types.js";
import { aliasedGlobalName, globalName, isUntyped, type AbstractValue } from "../values.js";
import type { FinishContext, WalkContext, WalkRule } from "../walk.js";
import { NEVER_LIST, neverCallHit } from "../../never/index.js";
import { thisNodeMayBeGlobalByFunction } from "./dangerous.js";
import { neverClassWordMember, neverFixOf, neverRowWhat } from "./never.js";

export const UNMODELED_RULE = "EXEC-UNMODELED";

/** The rule this module adds, for the policy's rule catalogue. */
export const UNMODELED_RULES: readonly RuleDef[] = [{ id: UNMODELED_RULE, tier: "X", suppressible: false }];

/** The never findings the rule's text test reports, which a row the never rule itself reports in the script makes redundant. */
const TEXT_NEVER = new WeakSet<object>();

/**
 * The findings without a never finding of the text test whose row the never list already refuses
 * the script under (the same rule from another check): one refusal per row is enough.
 */
export function withoutRepeatedNever<F extends { rule: string; never?: true }>(findings: F[]): F[] {
  const refused = new Set(findings.filter((f) => f.never && !TEXT_NEVER.has(f)).map((f) => f.rule));
  return findings.filter((f) => !TEXT_NEVER.has(f) || !refused.has(f.rule));
}

/** Variables, and literals inside literals, followed to tell the script's own data, at most: past it a value is not data. */
export const MAX_DATA_STEPS = 64;

/** The kinds of form, each with what it is and how to write the script without it. */
const FORMS = {
  with: {
    what: "a with statement, inside which a name may be a member of its object",
    fix: "Write it without with: read the object's members as members (o.name).",
  },
  reflection: {
    what: "reflection (Reflect, Proxy, a property descriptor or prototype API, __proto__ or constructor), whose member or result is not the one the analyzer reads",
    fix: "Read and write members by their names (o.name, o.m()), without Reflect, Proxy, the descriptor and prototype APIs, __proto__ or constructor.",
  },
  object: {
    what: "Object taken as a value, or read by a name the analyzer cannot tell, which may be any of its reflective functions",
    fix: "Call Object's functions by name where they stand (Object.keys(o)), with the script's own data.",
  },
  copy: {
    what: "a copy of the members of a value that is not the script's own data (a spread, Object.assign, Object(x), Object.create), which the analyzer types as the script's own object",
    fix: "Use the value itself, or copy only the script's own data.",
  },
  enumerate: {
    what: "the members of a value that is not the script's own data handed out at once (Object.values, Object.entries), which may be its methods",
    fix: "Read the members you need by their names.",
  },
  destructure: {
    what: "a destructuring pattern on a value that is not the script's own data, which takes its members, methods too, where the analyzer does not follow them",
    fix: "Read the member from its object and call a method on it (o.m()).",
  },
  thrown: {
    what: "a thrown value that is no error or text, which the analyzer does not follow to its catch clause",
    fix: "Throw an error (throw new Error('…')) or a text, not a member or a function.",
  },
  accessor: {
    what: "a getter or a setter, which turns a read or a write of a member into a call of it",
    fix: "Use plain properties, and call the script's own functions by name.",
  },
  replacer: {
    what: "a function given to JSON.stringify, which runs with each value as this, where the analyzer does not follow the values",
    fix: "Give JSON.stringify no function: an array of names, or none.",
  },
  shared: {
    what: "a write to a name the script does not declare, to the global object, to a built-in or a platform global, or to a prototype, which other code and later scripts may see",
    fix: "Declare the script's own variables with var, and change no global, built-in or prototype.",
  },
  raw: {
    what: "on a --raw run, a top-level variable reached through the global object or rewritten by code the analyzer does not see, while the analyzer reads its declaration",
    fix: "Read the script's variables by their names, or run it with the wrapper (without --raw).",
  },
  unseen: {
    what: "a value from code the analyzer does not see where it may be a namespace, a class, the global object, Object or Reflect",
    fix: "Call methods of values from script includes and other code by name, and hand that code no platform object.",
  },
  computed: {
    what: "a member of a platform object that is no record read by a name the analyzer cannot tell, which may be any of its methods",
    fix: "Name the member where it is used (o.m()); read a record's fields by name with getValue().",
  },
  container: {
    what: "a never-list method's name kept in an array or an object, by which code may call it",
    fix: "Remove the name.",
  },
  unlisted: {
    what: "a method the platform's API reference does not list for its class, whose effect is not known",
    fix: "Use a method the API reference documents for the class.",
  },
} as const;
type FormKind = keyof typeof FORMS;

interface Form {
  kind: FormKind;
  position: Position;
  /** The form in a few words, for the message: `with`, `Reflect`, `gs.kgfixMethod()`. */
  detail: string;
  /**
   * A container form that only decodings the script's own text and a value read at run time both reach make (the lead's
   * call on decodings, mixedOnly): where every form is one, the text test reads such a decoding as no text.
   */
  mixed?: true;
}

/** Member names that read or set a member, a prototype or a descriptor under a name of their own, on any value. */
const REFLECTIVE_MEMBERS: ReadonlySet<string> = new Set([
  "Reflect",
  "Proxy",
  "getOwnPropertyDescriptor",
  "getOwnPropertyDescriptors",
  "defineProperty",
  "defineProperties",
  "setPrototypeOf",
  "getPrototypeOf",
  "getOwnPropertySymbols",
  "constructor",
  "__proto__",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);
/** Object's functions whose result, given the script's own data, is data. */
const DATA_FROM_DATA: ReadonlySet<string> = new Set([
  "Object.assign",
  "Object.freeze",
  "Object.seal",
  "Object.preventExtensions",
  "Object.fromEntries",
  "Object.keys",
  "Object.values",
  "Object.entries",
]);
/** Object's functions that change another value's attributes. */
const OBJECT_SEALERS: ReadonlySet<string> = new Set(["freeze", "seal", "preventExtensions"]);
/** Methods every object has, which no catalogue lists. */
const OBJECT_METHODS: ReadonlySet<string> = new Set(["hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toString", "toLocaleString", "valueOf"]);
/** Array methods that take a `thisArg` after their callback. */
const THIS_ARG_METHODS: ReadonlySet<string> = new Set([
  "forEach",
  "map",
  "filter",
  "some",
  "every",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flatMap",
]);
/** Function methods that run it with another `this`. */
const RUN_METHODS: ReadonlySet<string> = new Set(["call", "apply", "bind"]);
/** Names of Object's and Reflect's functions that a value from code the analyzer does not see may be, with the arguments that make the call one of them. */
const REFLECTIVE_LOOKALIKES: Readonly<Record<string, number>> = {
  values: 1,
  entries: 1,
  assign: 2,
  get: 2,
  apply: 3,
  construct: 2,
  ownKeys: 1,
  has: 2,
  set: 3,
};
/** The server-global groups whose code the analyzer knows: ECMAScript's, Rhino's, the platform's catalogue and the wrapper. */
const SEEN_GROUPS: ReadonlySet<string> = new Set(["ecmascript", "rhino", "platform", "platform-internal", "wrapper", "business-rule-context"]);
/** A global whose code the analyzer knows: one of SEEN_GROUPS, and none of FIX-159's one set of Java's ways (java-roots.ts), whose code it does not see. */
const seenGlobal = (name: string): boolean => !JAVA_ROOTS.has(name) && SEEN_GROUPS.has(serverGlobal(name)?.id ?? "");
/** The language's globals past ES5, which no server-global group lists: their values are what the script gives them (FIX-292). */
const LANGUAGE_GLOBALS: ReadonlySet<string> = new Set([
  "Symbol",
  "Reflect",
  "Proxy",
  "Promise",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "WeakRef",
  "FinalizationRegistry",
  "BigInt",
  "ArrayBuffer",
  "SharedArrayBuffer",
  "DataView",
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
  "AggregateError",
  "Atomics",
  "Intl",
]);
/**
 * What a global name the script does not declare gives, for the predicate of a run-time reach (FIX-292, reach.ts): the
 * language's value (its globals), no value (`undefined`, `NaN`, `Infinity`), and any other a value read at run time or
 * code the analyzer does not see (Java's ways too, FIX-159's one set).
 */
const globalKindOf = (name: string): GlobalKind =>
  name === "undefined" || name === "NaN" || name === "Infinity"
    ? "none"
    : !JAVA_ROOTS.has(name) && (serverGlobal(name)?.id === "ecmascript" || LANGUAGE_GLOBALS.has(name))
      ? "language"
      : "foreign";
/** The server-global groups a `--raw` run's top-level declaration replaces: the wrapper's A4S and a business rule's or a client's names are none there. */
const REPLACEABLE_GROUPS: ReadonlySet<string> = new Set(["ecmascript", "rhino", "platform", "platform-internal"]);
/** The logical assignments, which give the variable's value or the right side's. */
const LOGICAL_ASSIGNMENTS: ReadonlySet<string> = new Set(["&&=", "||=", "??="]);
/** The language's prototypes whose methods heldMethodOf reads a value as (`String.prototype.replace`, `[].push`). */
const LANGUAGE_PROTOTYPES: ReadonlyArray<Readonly<Record<string, unknown>>> = [
  Array.prototype,
  String.prototype,
  Object.prototype,
  Number.prototype,
  Function.prototype,
].map((prototype) => prototype as unknown as Readonly<Record<string, unknown>>);
/** The functions that make a text of character codes, folded where their arguments are numbers. */
const CHAR_CODES: Readonly<Record<string, (...codes: number[]) => string>> = {
  "String.fromCharCode": String.fromCharCode,
  "String.fromCodePoint": String.fromCodePoint,
};
/**
 * The decoders of one text, by their paths (FIX-152, review round 3): the engine's (`decodeURIComponent`, `decodeURI`,
 * `unescape`, `JSON.parse`) and the platform's documented ones (the system API's base64 and URL decoders, the string
 * utility's base64 decoders and HTML unescape), which the reader folds for a known input (never-text.ts: `undefined`
 * where the engine throws, `null` where the platform's answer is not known); the platform's decryption and XML
 * parsing, which no reader folds.
 */
const DECODERS: Readonly<Record<string, TextDecoding | undefined>> = {
  decodeURIComponent: engineDecoding(decodeURIComponent),
  decodeURI: engineDecoding(decodeURI),
  unescape: engineDecoding(unescape),
  "JSON.parse": jsonStrings,
  "gs.base64Decode": base64Text,
  "GlideStringUtil.base64Decode": base64Text,
  "GlideStringUtil.base64DecodeAsBytes": base64Text,
  "gs.urlDecode": urlText,
  "GlideStringUtil.unEscapeHTML": htmlText,
  "GlideEncrypter.decrypt": undefined,
  "gs.xmlToJSON": undefined,
  "gs.getXMLText": undefined,
};
/**
 * The decoders that keep a text's letters as they stand (a URL's, HTML's and JSON's escapes), by the escapes they read:
 * a derivation keeps the runs their known parts spell (letterRuns).
 */
const LETTER_DECODERS: Readonly<Record<string, LetterEscapes>> = {
  decodeURIComponent: "uriComponent",
  decodeURI: "uri",
  unescape: "unescape",
  "JSON.parse": "json",
  "gs.urlDecode": "plus",
  "GlideStringUtil.unEscapeHTML": "html",
};
/** The text methods whose result is one character or none of its receiver's runs: no derivation of them keeps a run (kept). */
const CHARACTER_PICKS: ReadonlySet<string> = new Set(["at", "charAt", "charCodeAt", "codePointAt", "split"]);
/** The platform's objects whose methods decode their input, which no reader folds: a decryption, XML parsing. */
const OBJECT_DECODERS: Readonly<Record<string, ReadonlySet<string>>> = {
  GlideEncrypter: new Set(["decrypt"]),
  XMLDocument2: new Set(["parseXML"]),
};
/** The names of OBJECT_DECODERS' methods, which the readers look for before they type the object. */
const OBJECT_DECODER_METHODS: ReadonlySet<string> = new Set(Object.values(OBJECT_DECODERS).flatMap((methods) => [...methods]));
/** An array's elements as the one reader reads them (FIX-152 round 6): in order where it knows them all, and any one of them. */
interface TextList {
  readonly items?: readonly SpelledName[];
  readonly any: SpelledName;
  /** `[key, value]` pairs (`entries()`): what a destructured loop head takes of each. */
  readonly pairs?: { readonly key: SpelledName; readonly value: SpelledName };
}
/** An object's keys and values as the one reader reads them; a `Map`'s too (`map`). */
interface TextObject {
  readonly keys: SpelledName;
  readonly values: SpelledName;
  readonly map?: true;
}
/** Functions that make a list: a copy of one, a list of their arguments, an object's keys, values or entries. */
const LIST_FUNCTIONS: ReadonlySet<string> = new Set([
  "Array",
  "Array.from",
  "Array.of",
  "Object.keys",
  "Object.values",
  "Object.entries",
  "Object.getOwnPropertyNames",
]);
/** A list's methods that make a list of its elements (or of a callback's returns). */
const LIST_METHODS: ReadonlySet<string> = new Set([
  "concat",
  "copyWithin",
  "entries",
  "fill",
  "filter",
  "flat",
  "flatMap",
  "keys",
  "map",
  "reverse",
  "slice",
  "sort",
  "splice",
  "toReversed",
  "toSorted",
  "toSpliced",
  "values",
  "with",
]);
/** A list's methods that give one of its elements, or none (`undefined`). */
const LIST_ELEMENT_METHODS: ReadonlySet<string> = new Set(["at", "shift", "pop", "find", "findLast"]);
/** A list's methods that read it, change nothing and run no callback (memberList). */
const LIST_READS: ReadonlySet<string> = new Set(["join", "toString", "slice", "concat", "indexOf", "lastIndexOf", "includes", "at", "flat"]);
/** A generator's methods that give a step (`{ value, done }`). */
const GENERATOR_STEPS: ReadonlySet<string> = new Set(["next", "return", "throw"]);
/** The language's error constructors: an error made by one holds its message (FIX-292). */
const ERROR_CONSTRUCTORS: ReadonlySet<string> = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "EvalError", "URIError"]);
/** Nodes that may throw a value another than the script's own (the platform's, the engine's): a call, a `new`, a member's read. */
const THROWING: ReadonlySet<string> = new Set(["CallExpression", "NewExpression", "TaggedTemplateExpression", "MemberExpression", "ImportExpression"]);
/** Values whose members are the language's (a list, a text, a number, a truth, a function, a class), no object of the script's. */
const LANGUAGE_VALUES: ReadonlySet<string> = new Set([
  "ArrayExpression",
  "Literal",
  "TemplateLiteral",
  "TaggedTemplateExpression",
  "BinaryExpression",
  "UnaryExpression",
  "UpdateExpression",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ClassExpression",
  "AwaitExpression",
  "YieldExpression",
]);
/** A list's methods that give a list of its elements (review round 8's object sources). */
const LIST_COPIES: ReadonlySet<string> = new Set(["slice", "filter", "reverse", "sort", "concat", "flat", "toReversed", "toSorted", "splice", "values"]);
/** A list's methods that change the order of its elements, or take some out. */
const REORDERING_METHODS: ReadonlySet<string> = new Set(["reverse", "sort", "shift", "pop"]);
/** The levels of objects and lists inside one another through which the fill reader follows a container (FIX-292). */
const MAX_HOLD_DEPTH = 4;
/** A member by a name the reader cannot tell, or a list's element: any member (the fill reader's path, FIX-292). */
const ANY_MEMBER = "\u0000*";
/** What a replacement the reader folds with a hole puts in each match's place (holedReplace): no script's text holds it. */
const HOLE = "\uE000\uE001";
/** The methods the engine runs where it turns an object into a text, a number or JSON (FIX-292). */
const CONVERSION_KEYS: ReadonlySet<string> = new Set(["toString", "valueOf", "toJSON", "toLocaleString"]);
/** The language's functions that read an object or a list they are given and change none of it, nor give it back (FIX-292). */
const READ_ONLY_FUNCTIONS: ReadonlySet<string> = new Set([
  "Object.create",
  "Object.isFrozen",
  "Object.isSealed",
  "Object.isExtensible",
  "Object.is",
  "Object.hasOwn",
  "Object.getOwnPropertySymbols",
  "Object.getOwnPropertyDescriptor",
  "Object.getOwnPropertyDescriptors",
  "Object.getPrototypeOf",
  "Object.fromEntries",
  "Reflect.has",
  "Reflect.ownKeys",
  "Reflect.get",
  "Reflect.getOwnPropertyDescriptor",
  "Reflect.getPrototypeOf",
  "Reflect.isExtensible",
  "structuredClone",
  "encodeURI",
  "encodeURIComponent",
  "escape",
]);
/** The language's functions that give back the object they are given (FIX-292). */
const SAME_OBJECT_FUNCTIONS: ReadonlySet<string> = new Set(["Object.freeze", "Object.seal", "Object.preventExtensions"]);
/** The language's functions that write into an argument, run code from one, or hand one on to a function (FIX-292). */
const WRITING_LANGUAGE_FUNCTIONS: ReadonlySet<string> = new Set([
  "Object.assign",
  "Object.defineProperty",
  "Object.defineProperties",
  "Object.setPrototypeOf",
  "Reflect.set",
  "Reflect.defineProperty",
  "Reflect.deleteProperty",
  "Reflect.setPrototypeOf",
  "Reflect.apply",
  "Reflect.construct",
  "eval",
  "Function",
]);
/** Methods whose result is their receiver's text: a conversion. */
const IDENTITY_METHODS: ReadonlySet<string> = new Set(["toString", "valueOf"]);
/** The language's functions whose result is a number. */
const NUMBER_FUNCTIONS: ReadonlySet<string> = new Set(["Number", "parseInt", "parseFloat", "Number.parseInt", "Number.parseFloat", "Date.parse", "Date.UTC"]);
/** The language's functions whose result is a truth. */
const BOOLEAN_FUNCTIONS: ReadonlySet<string> = new Set([
  "Boolean",
  "isNaN",
  "isFinite",
  "Array.isArray",
  "Number.isInteger",
  "Number.isFinite",
  "Number.isNaN",
  "Number.isSafeInteger",
  "Object.is",
  "Object.isFrozen",
  "Object.isSealed",
  "Object.isExtensible",
]);
/** The language's functions whose result is their first argument. */
const IDENTITY_FUNCTIONS: ReadonlySet<string> = new Set([
  "Object.freeze",
  "Object.seal",
  "Object.preventExtensions",
  "Object.defineProperty",
  "Object.defineProperties",
  "Object.setPrototypeOf",
]);
/** The language's functions that give an object of their own: its text is `[object Object]` (round 8). */
const OBJECT_FUNCTIONS: ReadonlySet<string> = new Set([
  "Object.create",
  "Object.getPrototypeOf",
  "Object.getOwnPropertyDescriptor",
  "Object.getOwnPropertyDescriptors",
  "Object.fromEntries",
  "Object.groupBy",
  "Reflect.getPrototypeOf",
  "Reflect.getOwnPropertyDescriptor",
]);
/** The language's encoders of one string, folded on known texts. */
const ENCODERS: Readonly<Record<string, (text: string) => string>> = { encodeURIComponent, encodeURI, escape };
/** What the clock or chance gives: a value read at run time, as the instance's are. */
const RUNTIME_FUNCTIONS: ReadonlySet<string> = new Set(["Math.random", "Date.now", "Date"]);
/** The language's own text methods, by the engine's list. */
const STRING_METHODS: ReadonlySet<string> = new Set(Object.getOwnPropertyNames(String.prototype));
/** A pattern's members that are truths (`global`, `ignoreCase` and the rest). */
const PATTERN_TRUTHS: ReadonlySet<string> = new Set(["global", "ignoreCase", "multiline", "sticky", "unicode", "unicodeSets", "dotAll", "hasIndices"]);
/** Operators whose result is a truth. */
const COMPARISONS: ReadonlySet<string> = new Set(["==", "!=", "===", "!==", "<", ">", "<=", ">=", "in", "instanceof"]);
/** The calls whose text the text test reads as a join: a text's `concat`, a list's `join`, `reduce`'s sum. */
const JOIN_CALLS: ReadonlySet<string> = new Set(["concat", "join", "reduce", "reduceRight"]);
/** The elements of a list the reader keeps in order, at most: past it, in an order it does not follow. */
const MAX_ITEMS = 256;
/** A call that decodes a text: a decoder or a character-code function. */
const foldPath = (path: string): boolean => Object.hasOwn(DECODERS, path) || Object.hasOwn(CHAR_CODES, path);
/**
 * The methods whose result is a value read at run time: a record's or a field's, a property's, an attachment's, a
 * request's or a response's, a parsed document's; on a platform object, a decoder's input so read is a run-time part.
 */
const RUNTIME_READS: ReadonlySet<string> = new Set([
  "getValue",
  "getDisplayValue",
  "getUniqueValue",
  "getProperty",
  "getContent",
  "getContentBase64",
  "getContentStream",
  "getDecryptedValue",
  "getBody",
  "getParameter",
  "getHeader",
  "getTextContent",
  "getNodeText",
]);
/** The errors a thrown call may make, whose value is an error. */
const ERRORS = /^(?:Error|TypeError|RangeError|SyntaxError|ReferenceError|EvalError|URIError)$/;
/** A member name that writes what the platform or the language shares: a closed or catalogued class, a built-in or platform global, a prototype. */
const sharedMemberName = (name: string): boolean => {
  if (name === "prototype" || name === "__proto__" || closedClass(name) || knownClass(name)) return true;
  const group = serverGlobal(name)?.id;
  return group !== undefined && REPLACEABLE_GROUPS.has(group);
};
/** Calls whose arguments only read them: a variable given to one stays the script's own data. */
const READING_CALLS: ReadonlySet<string> = new Set([
  "JSON.stringify",
  "String",
  "Number",
  "Boolean",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "encodeURIComponent",
  "encodeURI",
  "Array.isArray",
  "Object.keys",
  "gs.info",
  "gs.warn",
  "gs.error",
  "gs.debug",
  "gs.log",
  "gs.print",
  "gs.addInfoMessage",
  "gs.addErrorMessage",
]);
const GLOBAL_OBJECTS: ReadonlySet<string> = new Set((dangerousData as { globalObjects: string[] }).globalObjects);

/** The methods platform-methods.json lists for each global, with the globals it extends. */
const PLATFORM_METHODS: ReadonlyMap<string, { exact: ReadonlySet<string>; prefixes: readonly string[]; extends?: string }> = new Map(
  (platformMethodsData as { globals: Array<{ name: string; extends?: string; methods: Array<{ method: string }> }> }).globals.map((g) => [
    g.name,
    {
      exact: new Set(g.methods.map((m) => m.method).filter((m) => !m.endsWith("*"))),
      prefixes: g.methods
        .map((m) => m.method)
        .filter((m) => m.endsWith("*"))
        .map((m) => m.slice(0, -1)),
      ...(g.extends ? { extends: g.extends } : {}),
    },
  ]),
);

/** The platform's internal record-like classes, which no page documents: the analyzer reads their query and field methods as GlideRecord's (conditions.ts). */
const RECORD_LIKE: Readonly<Record<string, string>> = { GlideMultipleUpdate: "GlideRecord", GlideMultipleDelete: "GlideRecord" };

/** True when platform-methods.json lists `method` for `cls` or a global it extends. */
function listedMethod(cls: string, method: string): boolean {
  if (Object.hasOwn(RECORD_LIKE, cls) && listedMethod(RECORD_LIKE[cls]!, method)) return true;
  for (let name: string | undefined = cls, steps = 0; name && steps < 8; steps++) {
    const entry = PLATFORM_METHODS.get(name);
    if (!entry) return false;
    if (entry.exact.has(method) || entry.prefixes.some((p) => method.startsWith(p))) return true;
    name = entry.extends;
  }
  return false;
}

/**
 * Whether a method of a closed catalogue class is one the platform's API reference does not list
 * for it (platform-methods.json) and no catalogue row names (B-026): an unknown effect. False for a
 * class that is not closed or not listed, and for a method every object or function has.
 */
export function unlistedMethodOf(cls: string, method: string): boolean {
  const name = stripGlobal(cls);
  if (OBJECT_METHODS.has(method) || RUN_METHODS.has(method) || !closedClass(name) || !PLATFORM_METHODS.has(name)) return false;
  return !listedMethod(name, method) && lookupMethod(name, method).length === 0;
}

/** The closed catalogue classes a typed value is an instance of, by platform-methods.json's names; undefined for a value with none. */
function closedClassesOf(value: AbstractValue): readonly string[] | undefined {
  switch (value.kind) {
    case "GR":
      return [value.class];
    case "GQ":
      return ["GlideQuery", "Stream", "Optional"];
    case "Element":
      return ["GlideElement"];
    case "User":
      return ["GlideUser"];
    case "Session":
      return ["GlideSession"];
    case "Class":
      return closedClass(value.name) && PLATFORM_METHODS.has(stripGlobal(value.name)) ? [stripGlobal(value.name)] : undefined;
    default:
      return undefined;
  }
}

const positionOf = (node: AnyNode): Position => ({ line: node.loc!.start.line, column: node.loc!.start.column + 1 });

/** The parent of every node, built once per program when a rule first asks. */
const PARENTS = new WeakMap<Program, ReadonlyMap<AnyNode, AnyNode>>();
const parentsOf = (program: Program): ReadonlyMap<AnyNode, AnyNode> => {
  let parents = PARENTS.get(program);
  if (!parents) PARENTS.set(program, (parents = parentMap(program)));
  return parents;
};

export interface UnmodeledRuleOptions {
  /** The script runs without the wrapper (`--raw`): its top-level variables are members of the global object. */
  raw?: boolean;
  /** The text of each `--file`: a string of the script for the never list (FIX-064). */
  files?: Readonly<Record<string, string>>;
  /** The text of the script around a `javascript:` value's script this walk judges: that script's own text too (FIX-113). */
  around?: string;
  /**
   * The text test's hits of `around` and the `--file` texts, worked out once for every script of the values a judge
   * reads (query-body.ts): those texts are not read again for each (FIX-156 review round 12's finding 3).
   */
  aroundHits?: () => readonly NeverTextHit[];
  /** Where the rule leaves its one reader at its finish, for FIX-156's step 6 (query-script.ts `queryGrowthRule`). */
  reader?: UnmodeledReader;
  /** The reader only: the rule reports nothing (in a story frame, where FRAME-READ-STRICT judges the forms). */
  readerOnly?: boolean;
}

/**
 * The rule's one reader of the script's own literals (readOf), and the values the script builds that its text test
 * reads (its joins, `+=`, joining and other calls, decoders, `new`s), left at its finish, after its own readings: a
 * reading memoizes what it reads, within its depth bound, so a reading before the rule's own could change them.
 */
export interface UnmodeledReader {
  read?: (node: AnyNode) => SpelledName;
  values?: () => readonly AnyNode[];
}

/** What the readers of a value need, during the walk and at its finish. */
type Readers = Pick<WalkContext, "program" | "scopes" | "values">;

export function unmodeledRule(options: UnmodeledRuleOptions = {}): WalkRule {
  const forms: Form[] = [];
  /** Strings and names as the engine decodes them, for the never list's text test. */
  const decoded: string[] = [];
  /**
   * The outermost `+` joins and templates with a `${…}`, `+=` and the joining calls (JOIN_CALLS), whose values the
   * finish reads.
   */
  const joins: AnyNode[] = [];
  /** The bodies of `with` statements, disjoint and in order: a name inside one may be a member of its object. */
  const withBodies: Array<[start: number, end: number]> = [];
  const calls: AnyNode[] = [];
  /** The functions written on a prototype under each name (`String.prototype.m = function`): a call of `m` may run them. */
  const prototypeWrites = new Map<string, AnyNode[]>();
  /** Every `new`, whose value the text test reads (round 8). */
  const news: AnyNode[] = [];
  /** The calls of a decoder or a character-code function, and those functions' names where they are not called. */
  const foldCalls: CallExpression[] = [];
  const foldReferences: AnyNode[] = [];
  const calledFolds = new Set<AnyNode>();
  /** What a container holds (an element, a value, a key) and where, read at the finish. */
  const held: Array<{ value?: AnyNode; text?: string; at: AnyNode }> = [];
  /** What the script writes into a container of its own (a member, a filling method's arguments), by the variable that holds it (round 8). */
  const written: Array<{ value?: AnyNode; text?: string; at: AnyNode; root: AnyNode }> = [];
  /**
   * What the script writes into a member or by a filling method, with the object written (FIX-292, the review's round 9
   * finding 1(d)): the finish reads the objects it may be (objectSourcesOf, through every wrapper), and a write is one
   * into each container a variable of the script holds; one it cannot resolve to such holders is handed on.
   */
  const targetWrites: Array<{ object: AnyNode; root: AnyNode | undefined; entries: Array<{ value?: AnyNode; text?: string; at: AnyNode }> }> = [];
  /** On a `--raw` run, computed keys that hold a top-level variable, and whether the script calls code the analyzer does not see. */
  const rawKeys: AnyNode[] = [];
  let callsUnseen = false;
  /** Whether the text holds a backslash at all, which a name with an escape needs. */
  let escapes: boolean | undefined;
  let globalHanded = false;
  let aliases: GlobalAliases | undefined;
  const dataMemo = new Map<Binding, boolean>();
  /** The bindings of a script's own functions and classes, whose prototypes are its own. */
  const unseenInstances = new Map<Binding, boolean>();

  /**
   * Whether a `this` may be the global object (B-234, by its own function): not in a constructor
   * whose name is only constructed or names its prototype (`new F()`, `F.prototype.m = …`,
   * `F.prototype = {…}`), which no plain call runs.
   */
  const thisNodeMayBeGlobal = (node: AnyNode, ctx: WalkContext): boolean => {
    if (!thisNodeMayBeGlobalByFunction(node, ctx)) return false;
    const parents = parentsOf(ctx.program);
    let fn: AnyNode | undefined = parents.get(node);
    while (fn && !(isFunction(fn) && fn.type !== "ArrowFunctionExpression")) fn = parents.get(fn);
    if (!fn) return true;
    let name: Identifier | undefined;
    if (fn.type === "FunctionDeclaration") name = fn.id ?? undefined;
    else {
      const holder = parents.get(fn);
      if (holder?.type === "VariableDeclarator" && holder.init === fn && holder.id.type === "Identifier") name = holder.id;
    }
    const binding = name && ctx.scopes.resolve(name);
    if (!binding || binding.definitions.length !== 1) return true;
    return !binding.references.every((id) => {
      if (binding.declarations.includes(id) || binding.definitions[0]!.target === id) return true;
      const parent = parents.get(id);
      if (parent?.type === "NewExpression" && parent.callee === id) return true;
      if (parent?.type !== "MemberExpression" || parent.object !== id || nameOf(parent, ctx) !== "prototype") return false;
      const outer = parents.get(parent);
      return (outer?.type === "MemberExpression" && outer.object === parent) || (outer?.type === "AssignmentExpression" && outer.left === parent);
    });
  };

  /** The script's own function (scope.ts's isScriptFunction), once per variable: one may be written thousands of times. */
  const ownFunctions = new Map<Binding, boolean>();
  const ownFunction = (node: AnyNode, ctx: Readers): boolean => {
    const at = unwrap(node);
    if (isFunction(at)) return true;
    if (at.type !== "Identifier") return false;
    const binding = ctx.scopes.resolve(at);
    if (!binding) return false;
    let own = ownFunctions.get(binding);
    if (own === undefined) ownFunctions.set(binding, (own = isScriptFunction(at, ctx.scopes)));
    return own;
  };

  const note = (kind: FormKind, node: AnyNode, detail: string): void => {
    forms.push({ kind, position: positionOf(node), detail });
  };
  const nameOf = (member: MemberExpression, ctx: Readers): string | undefined => memberNameOf(member, ctx.values);
  const aliasesOf = (ctx: WalkContext): GlobalAliases =>
    (aliases ??= globalAliases(ctx.program, ctx.scopes, GLOBAL_OBJECTS, (member) => memberNameOf(member, ctx.values)));

  /** True when `node` is, or may be, the global object: `global`, `globalThis`, a `this` that may be it (B-234), an alias (FIX-049). */
  const isGlobalObject = (node: AnyNode, ctx: WalkContext): boolean => {
    const at = unwrap(node);
    const leaves = wrapped(at);
    if (leaves) return leaves.length === 0 || leaves.some((leaf) => isGlobalObject(leaf, ctx));
    if (at.type === "ThisExpression") return thisNodeMayBeGlobal(at, ctx);
    if (at.type === "Identifier" && GLOBAL_OBJECTS.has(at.name) && !ctx.scopes.resolve(at)) return true;
    return (at.type === "Identifier" || at.type === "MemberExpression") && aliasesOf(ctx).holds(at);
  };

  /**
   * The script's own class: its own function, or a variable every write of which is a function, a class, or the
   * platform's class helper (`Class.create()`, `Object.extendsObject(…)`), whose prototype the script writes itself.
   */
  const ownClasses = new Map<Binding, boolean>();
  const ownClass = (node: AnyNode, ctx: WalkContext): boolean => {
    const at = unwrap(node);
    if (ownFunction(at, ctx)) return true;
    if (at.type !== "Identifier") return false;
    const binding = ctx.scopes.resolve(at);
    if (!binding || binding.kind === "implicit" || binding.kind === "param" || binding.definitions.length === 0) return false;
    let own = ownClasses.get(binding);
    if (own === undefined) {
      own = binding.definitions.every((d) => {
        if (d.kind === "function" || d.kind === "class") return true;
        if ((d.kind !== "init" && d.kind !== "assign") || d.value === undefined) return false;
        const value = unwrap(d.value);
        if (isFunction(value) || value.type === "ClassExpression") return true;
        return value.type === "CallExpression" && ownClassHelper(value, ctx);
      });
      ownClasses.set(binding, own);
    }
    return own;
  };

  /**
   * The platform's class helper making the script's own class: `Class.create()`, and `Object.extendsObject(base, …)`
   * where the base is the script's own class or a global outside the closed and catalogued classes (whose methods,
   * a drop or a write among them, the class would take as its own).
   */
  const ownClassHelper = (call: CallExpression, ctx: WalkContext): boolean => {
    if (everyPath(call.callee, ctx, (path) => path === "Class.create")) return true;
    if (!everyPath(call.callee, ctx, (path) => path === "Object.extendsObject")) return false;
    const base = call.arguments[0];
    if (base === undefined || base.type === "SpreadElement") return false;
    return ownClass(base, ctx) || everyPath(base, ctx, (path) => !closedClass(path) && !knownClass(path));
  };

  /** A built-in's or a platform global's prototype (`String.prototype`, `GlideRecord.prototype`), not the script's own function's. */
  const globalPrototype = (node: AnyNode, ctx: WalkContext): boolean => {
    const at = unwrap(node);
    if (at.type !== "MemberExpression" || nameOf(at, ctx) !== "prototype" || ownFunction(at.object, ctx)) return false;
    return pathsOf(at.object, ctx).some((path) => path === ANY || (path !== undefined && sharedMemberName(path.split(".").pop()!)));
  };

  /**
   * Whether the value at the walk's node goes where the analyzer does not follow it (FIX-049's limits): to a call,
   * returned, thrown, into a container, a member, a choice, a logical operator, a comma, a default or a variable the
   * alias model does not hold. A member access, a test, an operand of a comparison or `typeof` read it where it stands.
   */
  const handedOn = (node: AnyNode, ctx: WalkContext): boolean => {
    let child: AnyNode = node;
    for (let i = ctx.ancestors.length - 1; i >= 0; i--) {
      const parent = ctx.ancestors[i]!;
      if (parent.type === "ParenthesizedExpression" || parent.type === "ChainExpression") {
        child = parent;
        continue;
      }
      const at = child;
      switch (parent.type) {
        case "MemberExpression":
        case "ExpressionStatement":
        case "IfStatement":
        case "WhileStatement":
        case "DoWhileStatement":
        case "SwitchStatement":
        case "SwitchCase":
        case "UnaryExpression":
        case "BinaryExpression":
        case "ForStatement":
        case "WithStatement":
          return false;
        case "TemplateLiteral": {
          // A tagged template hands its substitutions to the tag as arguments; any other makes them text.
          const tag = ctx.ancestors[i - 1];
          return tag?.type === "TaggedTemplateExpression" && tag.quasi === parent;
        }
        case "TaggedTemplateExpression":
          return parent.tag !== at;
        case "ConditionalExpression":
          return parent.test !== at;
        case "CallExpression":
        case "NewExpression": {
          if (parent.callee === at) return false;
          // The `this` given to `.call`, `.apply` or `.bind`: the run is judged by its function (the script's own is
          // walked, one from code the analyzer does not see is a form of its own).
          const callee = unwrap(parent.callee);
          const run = callee.type === "MemberExpression" && RUN_METHODS.has(nameOf(callee, ctx) ?? "");
          return !(run && parent.arguments[0] === at);
        }
        case "VariableDeclarator":
          return parent.init === at && !(parent.id.type === "Identifier" && aliasesOf(ctx).holds(parent.id));
        case "AssignmentExpression":
          return parent.right === at && !(parent.left.type === "Identifier" && aliasesOf(ctx).holds(parent.left));
        case "ForInStatement":
        case "ForOfStatement":
          return parent.right === at;
        default:
          return true;
      }
    }
    return false;
  };

  /** The value written to a prototype, which its objects answer with: the script's own (data, its functions, its classes, a literal of those). */
  const ownPrototypeValue = (node: AnyNode, ctx: WalkContext): boolean => {
    const at = unwrap(node);
    if (isFunction(at) || ownFunction(at, ctx) || ownObject(at, ctx) || isData(at, ctx)) return true;
    if (at.type === "MemberExpression" && nameOf(at, ctx) === "prototype" && ownClass(at.object, ctx)) return true;
    if (at.type === "ObjectExpression")
      return at.properties.every(
        (p) =>
          p.type === "Property" && !setsPrototype(p, ctx) && (p.kind !== "init" || p.method || isFunction(unwrap(p.value)) || ownPrototypeValue(p.value, ctx)),
      );
    if (at.type === "NewExpression") return ownClass(at.callee, ctx);
    if (at.type === "CallExpression") {
      // Object.create is judged where it stands (a copy); the platform's class helper makes the script's own class.
      if (everyPath(at.callee, ctx, (path) => path === "Object.create")) return true;
      if (!ownClassHelper(at, ctx)) return false;
      const members = at.arguments[1];
      return members === undefined || (members.type !== "SpreadElement" && ownPrototypeValue(members, ctx));
    }
    return false;
  };

  /**
   * The globals a chain of members may start at, one per candidate of its base (through a local alias of one:
   * `GlideQuery` for `G.prototype` with `var G = GlideQuery`); undefined for one that is no global, ANY past the bound.
   */
  const rootsOf = (node: AnyNode, ctx: Readers): Array<string | undefined> => {
    let at = unwrap(node);
    while (at.type === "MemberExpression") at = unwrap(at.object);
    const leaves = wrapped(at);
    if (leaves) return leaves.length === 0 ? [ANY] : leaves.flatMap((leaf) => rootsOf(leaf, ctx));
    if (at.type !== "Identifier") return [undefined];
    const binding = ctx.scopes.resolve(at);
    // A function's own arguments, or the wrapper's at the top level (META-WRAPPER-INTERNAL's).
    if (!binding) return [at.name === "arguments" ? undefined : at.name];
    if (binding.kind === "implicit") return [undefined];
    return [aliasedGlobalName(at, ctx.scopes)?.split(".")[0]];
  };
  /** A global some candidate's chain starts at (ANY past the bound), not the wrapper's `A4S`; undefined for none. */
  const sharedRoot = (node: AnyNode, ctx: Readers): string | undefined => rootsOf(node, ctx).find((root) => root !== undefined && stripGlobal(root) !== "A4S");

  /**
   * The dotted global paths an expression may name (`JSON.stringify`, `gs.info`, through local aliases), one per
   * candidate, a member's built on each of its object's; undefined for one that names none, ANY past the bound. Each
   * node is read once, so a chain of members costs one step a link.
   */
  const pathMemo = new Map<AnyNode, Array<string | undefined>>();
  const pathsOf = (node: AnyNode, ctx: Readers): Array<string | undefined> => {
    const at = unwrap(node);
    let paths = pathMemo.get(at);
    if (paths) return paths;
    if (at.type === "Identifier") {
      const direct = globalName(at, ctx.scopes) ?? aliasedGlobalName(at, ctx.scopes);
      paths = [direct === undefined ? undefined : stripGlobal(direct)];
    } else if (at.type === "MemberExpression") {
      const name = nameOf(at, ctx);
      paths = pathsOf(at.object, ctx).map((path) =>
        path === ANY ? ANY : path === undefined || name === undefined ? undefined : stripGlobal(`${path}.${name}`),
      );
    } else {
      const leaves = wrapped(at);
      paths = !leaves ? [undefined] : leaves.length === 0 ? [ANY] : leaves.flatMap((leaf) => pathsOf(leaf, ctx));
    }
    pathMemo.set(at, paths);
    return paths;
  };
  /** Every candidate names a path `test` takes (an exemption). */
  const everyPath = (node: AnyNode, ctx: Readers, test: (path: string) => boolean): boolean => {
    const paths = pathsOf(node, ctx);
    return paths.length > 0 && paths.every((path) => path !== undefined && path !== ANY && test(path));
  };
  /** Some candidate names a path under one of Java's ways (`Packages.…`, `global.org.…`, through local aliases): FIX-159's one set. */
  const javaPath = (node: AnyNode, ctx: Readers): boolean =>
    pathsOf(node, ctx).some((path) => path !== undefined && path !== ANY && JAVA_ROOTS.has(path.split(".")[0]!));

  /**
   * True for a call of code the analyzer does not see: a global outside the groups it knows (a script include, an
   * application's namespace), and Java's every way (FIX-159's one set), whatever its group.
   */
  const unseenCallee = (callee: AnyNode, ctx: Readers): boolean => {
    const at = unwrap(callee);
    const leaves = wrapped(at);
    if (leaves) return leaves.length === 0 || leaves.some((leaf) => unseenCallee(leaf, ctx));
    if (isFunction(at) || ownFunction(at, ctx)) return false;
    if (javaPath(at, ctx)) return true;
    const roots = rootsOf(at, ctx);
    if (roots.every((root) => root === undefined)) return at.type === "CallExpression" || at.type === "NewExpression";
    return roots.some((root) => root !== undefined && (root === ANY || !seenGlobal(stripGlobal(root))));
  };

  /**
   * True when a binding holds only the script's own data and the script only reads it: every write
   * is data, nothing reshapes it, and no use writes a member of it, hands it to code, stores it in
   * another place or returns it.
   */
  const bindingData = (binding: Binding, ctx: WalkContext, steps: number): boolean => {
    const known = dataMemo.get(binding);
    if (known !== undefined) return known;
    if (steps >= MAX_DATA_STEPS) return false;
    dataMemo.set(binding, false);
    let answer = binding.kind !== "implicit" && binding.kind !== "catch" && binding.reshapes.length === 0;
    if (answer && binding.kind === "param") answer = paramData(binding, ctx, steps);
    for (const definition of binding.definitions) {
      if (!answer) break;
      if (
        definition.kind === "function" ||
        definition.kind === "class" ||
        definition.kind === "compound" ||
        definition.kind === "update" ||
        definition.kind === "param"
      )
        continue;
      answer = (definition.kind === "init" || definition.kind === "assign") && definition.value !== undefined && isData(definition.value, ctx, steps + 1);
    }
    if (answer) {
      const written = new Set<AnyNode>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
      const parents = parentsOf(ctx.program);
      answer = binding.references.every((id) => written.has(id) || onlyRead(id, parents, ctx, steps));
    }
    dataMemo.set(binding, answer);
    return answer;
  };

  /**
   * True when a parameter of the script's own function holds the script's own data: the function is
   * only called by its name, and each call gives data at the parameter's place (or nothing).
   */
  const paramData = (binding: Binding, ctx: WalkContext, steps: number): boolean =>
    paramEvery(binding, ctx, (arg) => arg.type !== "SpreadElement" && isData(arg, ctx, steps + 1));

  /** True when the script's own function is only called by its name, and each call gives, at the parameter's place, nothing or what `test` accepts. */
  const paramEvery = (binding: Binding, ctx: WalkContext, test: (arg: AnyNode) => boolean): boolean => {
    const fn = binding.scope.node;
    if (!fn || !isFunction(fn)) return false;
    const index = fn.params.findIndex((p) => p.type === "Identifier" && binding.declarations.includes(p));
    if (index < 0) return false;
    const parents = parentsOf(ctx.program);
    let name: Identifier | undefined;
    if (fn.type === "FunctionDeclaration") name = fn.id ?? undefined;
    else {
      const holder = parents.get(fn);
      if (holder?.type === "VariableDeclarator" && holder.init === fn && holder.id.type === "Identifier") name = holder.id;
    }
    const callee = name && ctx.scopes.resolve(name);
    if (!callee || callee.definitions.length !== 1) return false;
    const written = new Set<AnyNode>([...callee.declarations, ...callee.definitions.map((d) => d.target)]);
    let called = false;
    for (const ref of callee.references) {
      if (written.has(ref)) continue;
      const call = parents.get(ref);
      if (call?.type !== "CallExpression" || call.callee !== ref) return false;
      const arg = call.arguments[index];
      if (arg !== undefined && !test(arg)) return false;
      called = true;
    }
    return called;
  };

  /** True when the use of a variable at `id` reads it and lets it go nowhere: a member read, an operand, a test, a reading call's argument, a copy's source. */
  const onlyRead = (id: AnyNode, parents: ReadonlyMap<AnyNode, AnyNode>, ctx: WalkContext, steps: number, links = 0): boolean => {
    let child: AnyNode = id;
    let parent = parents.get(child);
    while (parent && (parent.type === "ParenthesizedExpression" || parent.type === "ChainExpression")) parent = parents.get((child = parent));
    if (!parent) return false;
    switch (parent.type) {
      case "MemberExpression": {
        if (parent.object !== child) return true;
        // A member read, not written, and not a method called with what is not data.
        let top: AnyNode = parent;
        let above = parents.get(top);
        while (above?.type === "MemberExpression" && above.object === top) above = parents.get((top = above));
        if (!above) return true;
        if (above.type === "AssignmentExpression" && above.left === top) return false;
        if (above.type === "UpdateExpression" || (above.type === "UnaryExpression" && above.operator === "delete")) return false;
        if ((above.type === "ForInStatement" || above.type === "ForOfStatement") && above.left === top) return false;
        if (above.type === "CallExpression" && above.callee === top)
          return above.arguments.every((arg) => arg.type !== "SpreadElement" && isData(arg, ctx, steps + 1));
        return true;
      }
      case "BinaryExpression":
      case "UnaryExpression":
      case "TemplateLiteral":
      case "IfStatement":
      case "WhileStatement":
      case "DoWhileStatement":
      case "SwitchStatement":
      case "SwitchCase":
      case "ExpressionStatement":
        return !(parent.type === "UnaryExpression" && parent.operator === "delete");
      case "ConditionalExpression":
        return parent.test === child;
      case "ForStatement":
        return parent.test === child;
      case "ForInStatement":
      case "ForOfStatement":
        return parent.right === child;
      case "SpreadElement":
        return parents.get(parent)?.type === "ObjectExpression";
      case "VariableDeclarator":
        if (parent.init !== child) return false;
        return parent.id.type === "ObjectPattern" || (parent.id.type === "Identifier" && aliasOnlyRead(parent.id, ctx, steps, links + 1));
      case "AssignmentExpression":
        if (parent.right !== child || parent.operator !== "=") return false;
        return parent.left.type === "ObjectPattern" || (parent.left.type === "Identifier" && aliasOnlyRead(parent.left, ctx, steps, links + 1));
      case "CallExpression":
      case "NewExpression": {
        if (parent.callee === child) return parent.type === "CallExpression";
        const index = parent.arguments.indexOf(child as never);
        if (parent.type === "CallExpression" && ownParameterRead(parent.callee, index, ctx, steps)) return true;
        if (everyPath(parent.callee, ctx, (path) => path === "Object.assign")) return parent.arguments.indexOf(child as never) > 0;
        return everyPath(parent.callee, ctx, (path) => READING_CALLS.has(path) || path === "Object.values" || path === "Object.entries");
      }
      default:
        return false;
    }
  };

  /** True when the script's own function, called by its name, only reads the parameter at `index`. */
  const parameterReads = new Map<Binding, boolean>();
  const ownParameterRead = (callee: AnyNode, index: number, ctx: WalkContext, steps: number): boolean => {
    const at = unwrap(callee);
    if (at.type !== "Identifier" || index < 0 || steps >= MAX_DATA_STEPS) return false;
    const binding = ctx.scopes.resolve(at);
    const only = binding?.definitions.length === 1 ? binding.definitions[0] : undefined;
    const fn = only?.kind === "function" ? only.node : only?.kind === "init" ? only.value : undefined;
    if (!fn || !isFunction(fn)) return false;
    const param = fn.params[index];
    // A pattern takes the members it names into variables of its own: it only reads the value.
    if (param?.type === "ObjectPattern" || param?.type === "ArrayPattern") return true;
    const own = param?.type === "Identifier" ? ctx.scopes.resolve(param) : undefined;
    if (!own || own.definitions.some((d) => d.kind !== "param")) return false;
    const known = parameterReads.get(own);
    if (known !== undefined) return known;
    parameterReads.set(own, false);
    const parents = parentsOf(ctx.program);
    const answer = own.references.every((id) => own.declarations.includes(id) || onlyRead(id, parents, ctx, steps + 1));
    parameterReads.set(own, answer);
    return answer;
  };

  /** A variable another one's value is copied to, which the script only reads too (`var a1 = a0`). */
  const aliasReads = new Map<Binding, boolean>();
  const aliasOnlyRead = (id: Identifier, ctx: WalkContext, steps: number, links: number): boolean => {
    const binding = ctx.scopes.resolve(id);
    if (!binding || binding.kind === "implicit" || links >= MAX_DATA_STEPS) return false;
    const known = aliasReads.get(binding);
    if (known !== undefined) return known;
    aliasReads.set(binding, false);
    const written = new Set<AnyNode>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
    const parents = parentsOf(ctx.program);
    const answer = binding.reshapes.length === 0 && binding.references.every((ref) => written.has(ref) || onlyRead(ref, parents, ctx, steps, links));
    aliasReads.set(binding, answer);
    return answer;
  };

  /** True for the script's own data: see the header. */
  const isData = (node: AnyNode, ctx: WalkContext, steps = 0): boolean => {
    const at = unwrap(node);
    if (steps > MAX_DATA_STEPS) return false;
    switch (at.type) {
      case "Literal":
      case "TemplateLiteral":
      case "BinaryExpression":
      case "UpdateExpression":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        return true;
      case "UnaryExpression":
        return true;
      case "ArrayExpression":
        return at.elements.every((e) => e === null || isData(e.type === "SpreadElement" ? e.argument : e, ctx, steps + 1));
      case "ObjectExpression":
        return at.properties.every((p) =>
          p.type === "SpreadElement"
            ? isData(p.argument, ctx, steps + 1)
            : p.kind === "init" && !setsPrototype(p, ctx) && (p.method || isData(p.value, ctx, steps + 1)),
        );
      case "ConditionalExpression":
      case "LogicalExpression":
      case "SequenceExpression": {
        const leaves = wrapped(at);
        return leaves !== undefined && leaves.length > 0 && leaves.every((leaf) => isData(leaf, ctx, steps + 1));
      }
      case "AssignmentExpression": {
        // `a ||= b` gives a's value or b's; an arithmetic or a string assignment gives a primitive.
        const leaves = wrapped(at);
        if (!leaves) return true;
        return leaves.length > 0 && leaves.every((leaf) => isData(leaf, ctx, steps + 1));
      }
      case "CallExpression": {
        if (everyPath(at.callee, ctx, (path) => path === "JSON.parse" || path === "String" || path === "Number" || path === "Boolean")) return true;
        // Object's functions that make or hand back data from data.
        if (everyPath(at.callee, ctx, (path) => DATA_FROM_DATA.has(path)))
          return at.arguments.every((a) => a.type !== "SpreadElement" && isData(a, ctx, steps + 1));
        return ctx.values.valueOf(at).every((v) => v.kind === "Str");
      }
      case "MemberExpression": {
        const path = globalName(at, ctx.scopes);
        if (path !== undefined && stripGlobal(path).startsWith("A4S.params.")) return true;
        // A member of the script's own data is data; a reflective one is a form of its own.
        if (path === undefined && aliasedGlobalName(at, ctx.scopes) === undefined && isData(at.object, ctx, steps + 1)) return true;
        return ctx.values.valueOf(at).every((v) => v.kind === "Str");
      }
      case "Identifier": {
        const binding = ctx.scopes.resolve(at);
        if (!binding) return at.name === "undefined" || at.name === "NaN" || at.name === "Infinity";
        return bindingData(binding, ctx, steps + 1);
      }
      default:
        return false;
    }
  };

  /** `{ __proto__: x }` sets the literal's prototype. */
  const setsPrototype = (property: Extract<AnyNode, { type: "Property" }>, ctx: WalkContext): boolean =>
    keyName(property, ctx) === "__proto__" && !property.shorthand && !property.method;

  /** A literal's or a class's member name: its identifier or literal, a computed one's folded string; undefined for one the analyzer cannot tell. */
  const keyName = (node: { key: AnyNode; computed: boolean }, ctx: WalkContext): string | undefined => {
    if (node.computed) return ctx.values.stringOf(node.key);
    return node.key.type === "Identifier" ? node.key.name : node.key.type === "Literal" ? String(node.key.value) : undefined;
  };

  /** True for a value the analyzer cannot type that is not the script's own data nor a global's path (which the never rule judges by its name). */
  const untypedValue = (node: AnyNode, ctx: WalkContext): boolean => {
    const at = unwrap(node);
    const leaves = wrapped(at);
    if (leaves) return leaves.length === 0 || leaves.some((leaf) => untypedValue(leaf, ctx));
    if (at.type === "Super") return false;
    // The `this` of the script's own method or constructor (B-234) is its own object.
    if (at.type === "ThisExpression") return thisNodeMayBeGlobal(at, ctx);
    if (globalName(at, ctx.scopes) !== undefined || aliasedGlobalName(at, ctx.scopes) !== undefined) return false;
    if (isData(at, ctx)) return false;
    return ctx.values.valueOf(at).some((v) => isUntyped(v) || (v.kind === "Class" && !knownClass(v.name)));
  };

  /**
   * A platform object that is no record or field: an instance of another platform class, a user, a
   * session, a GlideQuery, a platform global or its prototype (B-035); a record's or a field's
   * member by a computed name is a field, as the write rules read it.
   */
  const platformObject = (node: AnyNode, ctx: WalkContext): boolean => {
    const at = unwrap(node);
    const leaves = wrapped(at);
    if (leaves) return leaves.length === 0 || leaves.some((leaf) => platformObject(leaf, ctx));
    const path = globalName(at, ctx.scopes) ?? aliasedGlobalName(at, ctx.scopes);
    if (path !== undefined) {
      const group = serverGlobal(stripGlobal(path).split(".")[0]!)?.id;
      return group === "platform" || group === "platform-internal";
    }
    const values = ctx.values.valueOf(at);
    return (
      values.length > 0 && !values.some(isUntyped) && values.some((v) => v.kind === "Class" || v.kind === "User" || v.kind === "Session" || v.kind === "GQ")
    );
  };

  /** The script's own object: the `this` of its own method or constructor, an instance of its own constructor, its own function's prototype. */
  const ownObject = (node: AnyNode, ctx: WalkContext): boolean => {
    const at = unwrap(node);
    const leaves = wrapped(at);
    if (leaves) return leaves.length > 0 && leaves.every((leaf) => ownObject(leaf, ctx));
    if (at.type === "ThisExpression") return !thisNodeMayBeGlobal(at, ctx);
    if (at.type === "MemberExpression") return nameOf(at, ctx) === "prototype" && ownFunction(at.object, ctx);
    if (at.type !== "Identifier") return false;
    const binding = ctx.scopes.resolve(at);
    return (
      binding !== undefined &&
      binding.definitions.length > 0 &&
      binding.definitions.every((d) => d.value?.type === "NewExpression" && ownFunction(d.value.callee, ctx))
    );
  };

  /** A function the analyzer does not see where it runs: not the script's own, and from code it does not see (unseenValue). */
  const unseenFunction = (node: AnyNode, ctx: WalkContext): boolean => {
    const at = unwrap(node);
    return !isFunction(at) && !ownFunction(at, ctx) && unseenValue(at, ctx, 0);
  };

  /**
   * A value from code the analyzer does not see: what a call or `new` of such code gives, such a
   * global, a member of such a value, a variable written with one, a parameter a call of the
   * script's own function gives one (or of a function the script lets go where it does not follow
   * its calls), and what a loop, a pattern or a catch clause gives a variable, which it does not follow.
   */
  const unseenMemo = new Map<Binding, boolean>();
  const unseenValue = (node: AnyNode, ctx: WalkContext, steps: number): boolean => {
    const at = unwrap(node);
    if (steps > MAX_DATA_STEPS) return true;
    const leaves = wrapped(at);
    if (leaves) return leaves.length === 0 || leaves.some((leaf) => unseenValue(leaf, ctx, steps + 1));
    switch (at.type) {
      case "CallExpression":
      case "NewExpression": {
        const callee = unwrap(at.callee);
        if (unseenCallee(callee, ctx)) return true;
        const calls = wrapped(callee) ?? [callee];
        return calls.some(
          (leaf) => !isFunction(leaf) && !ownFunction(leaf, ctx) && leaf.type === "MemberExpression" && unseenValue(leaf.object, ctx, steps + 1),
        );
      }
      case "MemberExpression": {
        // A member of a choice of objects is unseen where one of them is.
        let base = unwrap(at.object);
        while (base.type === "MemberExpression") base = unwrap(base.object);
        const bases = wrapped(base);
        if (bases) return bases.length === 0 || bases.some((leaf) => unseenValue(leaf, ctx, steps + 1));
        return rootsOf(at, ctx)[0] !== undefined ? unseenCallee(at, ctx) : unseenValue(at.object, ctx, steps + 1);
      }
      case "Identifier": {
        const binding = ctx.scopes.resolve(at);
        if (!binding) return unseenCallee(at, ctx);
        const known = unseenMemo.get(binding);
        if (known !== undefined) return known;
        unseenMemo.set(binding, false);
        let answer: boolean;
        if (binding.kind === "param") answer = !paramEvery(binding, ctx, (arg) => arg.type !== "SpreadElement" && !unseenValue(arg, ctx, steps + 1));
        else
          answer = binding.definitions.some((d) =>
            d.kind === "init" || d.kind === "assign"
              ? d.value !== undefined && unseenValue(d.value, ctx, steps + 1)
              : d.kind === "iterate" || d.kind === "pattern" || d.kind === "catch",
          );
        unseenMemo.set(binding, answer);
        return answer;
      }
      default:
        return false;
    }
  };

  /**
   * True when an object may have been built by `new` of a constructor the analyzer does not see
   * (FIX-110's unseen constructor): directly, through a choice, a logical operator, a comma or an
   * assignment, or in a variable any write of which is one; past MAX_DATA_STEPS it may (fail closed).
   */
  const fromUnseenConstructor = (node: AnyNode, ctx: WalkContext, steps = 0): boolean => {
    const at = unwrap(node);
    if (steps > MAX_DATA_STEPS) return true;
    const leaves = wrapped(at);
    if (leaves) return leaves.length === 0 || leaves.some((leaf) => fromUnseenConstructor(leaf, ctx, steps + 1));
    switch (at.type) {
      case "NewExpression":
        return unseenConstructor(at, ctx);
      case "Identifier": {
        const binding = ctx.scopes.resolve(at);
        if (!binding) return false;
        let answer = unseenInstances.get(binding);
        if (answer === undefined) {
          unseenInstances.set(binding, false);
          answer = binding.definitions.some((d) => d.value !== undefined && fromUnseenConstructor(d.value, ctx, steps + 1));
          unseenInstances.set(binding, answer);
        }
        return answer;
      }
      default:
        return false;
    }
  };
  const unseenConstructor = (node: NewExpression, ctx: WalkContext): boolean => {
    const callee = unwrap(node.callee);
    const leaves = wrapped(callee) ?? [callee];
    return (
      leaves.length === 0 ||
      leaves.some((leaf) => {
        if (isFunction(leaf) || ownFunction(leaf, ctx)) return false;
        return !everyPath(leaf, ctx, (path) => knownClass(path) !== undefined || seenGlobal(path.split(".")[0]!));
      })
    );
  };

  /** `Object` used where it stands: a member called by name is judged by the call, a literal instanceof or typeof is a test. */
  const objectUse = (node: AnyNode, ctx: WalkContext, parent: AnyNode | undefined, key: string): void => {
    if (parent?.type === "MemberExpression" && key === "object") {
      const name = nameOf(parent, ctx);
      if (name === undefined) note("object", parent, "Object[…]");
      return;
    }
    if ((parent?.type === "CallExpression" || parent?.type === "NewExpression") && key === "callee") {
      if (parent.arguments.some((arg) => arg.type === "SpreadElement" || !(unwrap(arg).type === "Literal" || unwrap(arg).type === "TemplateLiteral")))
        note("copy", parent, parent.type === "NewExpression" ? "new Object(…)" : "Object(…)");
      return;
    }
    if (parent?.type === "BinaryExpression" && parent.operator === "instanceof") return;
    if (parent?.type === "UnaryExpression" && parent.operator === "typeof") return;
    note("object", node, "Object");
  };

  /** A write of `target`: see the header. */
  const writeTarget = (target: AnyNode, ctx: WalkContext): void => {
    const at = unwrap(target);
    if (at.type === "Identifier") {
      if (ctx.scopes.resolve(at)?.kind === "implicit") note("shared", at, `${at.name}, which the script does not declare`);
      return;
    }
    if (at.type === "ObjectPattern" || at.type === "ArrayPattern" || at.type === "AssignmentPattern" || at.type === "RestElement") {
      for (const id of patternIdentifiers(at as never)) writeTarget(id, ctx);
      return;
    }
    if (at.type !== "MemberExpression") return;
    const name = nameOf(at, ctx);
    if (isGlobalObject(at.object, ctx)) {
      note("shared", at, name === undefined ? "a member of the global object" : `${name} of the global object`);
      return;
    }
    const root = sharedRoot(at.object, ctx);
    if (root !== undefined) {
      note("shared", at, `a member of ${root === ANY ? "a global" : root}`);
      return;
    }
    let base = unwrap(at.object);
    while (base.type === "MemberExpression") base = unwrap(base.object);
    if (base.type === "ThisExpression" && base !== unwrap(at.object) && thisNodeMayBeGlobal(base, ctx)) {
      note("shared", at, "a member of a global through this");
      return;
    }
    // A member written under the name of a class, a built-in, a platform global or a prototype, or a member of a
    // prototype, on a value the analyzer cannot type: the global object or a prototype reached where the alias model
    // does not follow it (FIX-049's limits: a parameter, a call's value, a container, a choice).
    const object = unwrap(at.object);
    const ofPrototype =
      object.type === "MemberExpression" && nameOf(object, ctx) === "prototype" && !ownClass(object.object, ctx) && untypedValue(object.object, ctx);
    if ((name !== undefined && sharedMemberName(name) && !(name === "prototype" && ownClass(at.object, ctx)) && untypedValue(at.object, ctx)) || ofPrototype) {
      note("shared", at, `${name ?? "a member"} written on a value the analyzer cannot type`);
      return;
    }
    if (at.computed && name === undefined && !numeric(at.property, ctx) && fromUnseenConstructor(at.object, ctx))
      note("unseen", at, "a member written by a name the analyzer cannot tell on an object an unseen constructor built");
  };
  /** A key the values fold to known names, none a reflective one (`gs[c ? 'info' : 'warn']`). */
  const knownNames = (node: AnyNode, ctx: WalkContext): boolean => {
    const values = ctx.values.valueOf(node);
    return values.length > 0 && values.every((v) => v.kind === "Str" && !REFLECTIVE_MEMBERS.has(v.value));
  };

  /** An index: a number, a counter, arithmetic. Each variable is read once (a cycle is none), within MAX_DATA_STEPS steps. */
  const numericMemo = new Map<Binding, boolean>();
  const numeric = (node: AnyNode, ctx: WalkContext, steps = 0): boolean => {
    const at = unwrap(node);
    if (at.type === "Literal") return typeof at.value === "number";
    if (at.type === "UpdateExpression") return true;
    if (at.type === "UnaryExpression") return at.operator === "-" || at.operator === "+";
    if (steps >= MAX_DATA_STEPS) return false;
    if (at.type === "BinaryExpression") return at.operator !== "+" || (numeric(at.left, ctx, steps + 1) && numeric(at.right, ctx, steps + 1));
    if (at.type !== "Identifier") return false;
    const binding = ctx.scopes.resolve(at);
    if (binding === undefined || binding.definitions.length === 0) return false;
    const known = numericMemo.get(binding);
    if (known !== undefined) return known;
    numericMemo.set(binding, false);
    const answer = binding.definitions.every(
      (d) =>
        d.kind === "update" ||
        d.kind === "compound" ||
        ((d.kind === "init" || d.kind === "assign") && d.value !== undefined && numeric(d.value, ctx, steps + 1)),
    );
    numericMemo.set(binding, answer);
    return answer;
  };

  /** A key of an object literal or a class: its name where it is written as one, else the expression the finish spells. */
  const holdKey = (member: { key: AnyNode; computed: boolean }, ctx: WalkContext): void => {
    const text = member.computed ? undefined : keyName(member, ctx);
    if (text !== undefined) held.push({ text, at: member.key });
    else if (member.key.type !== "PrivateIdentifier") held.push({ value: member.key, at: member.key });
  };

  /** A call of Object's function by its name: the copy, the enumeration, the prototype and the attributes it is given. */
  const objectCall = (node: AnyNode, args: ReadonlyArray<AnyNode>, name: string, ctx: WalkContext): void => {
    const spread = args.some((a) => a.type === "SpreadElement");
    switch (name) {
      case "assign":
        if (spread || args.some((a, i) => (i === 0 ? !freshTarget(a, ctx) : !isData(a, ctx)))) note("copy", node, "Object.assign(…)");
        return;
      case "values":
      case "entries":
        if (spread || (args[0] !== undefined && !isData(args[0], ctx))) note("enumerate", node, `Object.${name}(…)`);
        return;
      case "create": {
        const proto = args[0];
        const own =
          proto === undefined ||
          (proto.type !== "SpreadElement" &&
            (isData(proto, ctx) ||
              everyCandidate(
                proto,
                (leaf) =>
                  (leaf.type === "Literal" && leaf.value === null) ||
                  leaf.type === "ObjectExpression" ||
                  isData(leaf, ctx) ||
                  (leaf.type === "MemberExpression" && nameOf(leaf, ctx) === "prototype" && ownFunction(leaf.object, ctx)) ||
                  everyPath(leaf, ctx, (path) => path === "Object.prototype"),
              )));
        if (spread || !own || args.length > 1) note("copy", node, "Object.create(…)");
        return;
      }
      default:
        if (OBJECT_SEALERS.has(name) && args[0] !== undefined && args[0].type !== "SpreadElement" && sharedValue(args[0], ctx))
          note("shared", node, `Object.${name}(…) of a shared value`);
    }
  };
  /** The target of `Object.assign` that changes nothing shared: the script's own data, a fresh literal. */
  const freshTarget = (node: AnyNode, ctx: WalkContext): boolean => node.type !== "SpreadElement" && isData(node, ctx);
  /** A global, its member or prototype, or the global object. */
  const sharedValue = (node: AnyNode, ctx: WalkContext): boolean => isGlobalObject(node, ctx) || sharedRoot(node, ctx) !== undefined;

  /**
   * True for a thrown value the analyzer follows: an error, a text, a number, a caught value thrown
   * again, a variable of those. Each variable is read once (a cycle is none), within MAX_DATA_STEPS steps.
   */
  const thrownMemo = new Map<Binding, boolean>();
  const plainThrown = (node: AnyNode, ctx: WalkContext, steps = 0): boolean => {
    const at = unwrap(node);
    if (steps >= MAX_DATA_STEPS) return false;
    const leaves = wrapped(at);
    if (leaves) return leaves.length > 0 && leaves.every((leaf) => plainThrown(leaf, ctx, steps + 1));
    if (at.type === "NewExpression" || at.type === "Literal" || at.type === "TemplateLiteral" || at.type === "BinaryExpression") return true;
    if (at.type === "ObjectExpression") return isData(at, ctx);
    if (at.type === "CallExpression") return everyPath(at.callee, ctx, (path) => ERRORS.test(path));
    if (at.type !== "Identifier") return false;
    const binding = ctx.scopes.resolve(at);
    if (!binding) return false;
    if (binding.kind === "catch") return true;
    if (binding.definitions.length === 0) return false;
    const known = thrownMemo.get(binding);
    if (known !== undefined) return known;
    thrownMemo.set(binding, false);
    const answer = binding.definitions.every(
      (d) => (d.kind === "init" || d.kind === "assign") && d.value !== undefined && plainThrown(d.value, ctx, steps + 1),
    );
    thrownMemo.set(binding, answer);
    return answer;
  };

  /**
   * True when a destructuring pattern is a parameter of the script's own function, only called by
   * its name, each call of which gives the script's own data at its place (or nothing).
   */
  /** The wrapper's own `A4S`, whose members the analyzer knows (its write helpers taken by a pattern are writes). */
  const isWrapperApi = (source: AnyNode, ctx: WalkContext): boolean => {
    const node = unwrap(source);
    return node.type === "Identifier" && node.name === "A4S" && !ctx.scopes.resolve(node);
  };

  const parameterPatternData = (pattern: AnyNode, ctx: WalkContext): boolean => {
    const ancestors = ctx.ancestors;
    let child: AnyNode = pattern;
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const node = ancestors[i]!;
      if (
        node.type === "ObjectPattern" ||
        node.type === "ArrayPattern" ||
        node.type === "Property" ||
        node.type === "RestElement" ||
        node.type === "AssignmentPattern"
      ) {
        child = node;
        continue;
      }
      if (!isFunction(node)) return false;
      const index = node.params.indexOf(child as never);
      if (index < 0) return false;
      const parents = parentsOf(ctx.program);
      let name: Identifier | undefined;
      if (node.type === "FunctionDeclaration") name = node.id ?? undefined;
      else {
        const holder = parents.get(node);
        if (holder?.type === "VariableDeclarator" && holder.init === node && holder.id.type === "Identifier") name = holder.id;
      }
      const callee = name && ctx.scopes.resolve(name);
      if (!callee || callee.definitions.length !== 1) return false;
      const written = new Set<AnyNode>([...callee.declarations, ...callee.definitions.map((d) => d.target)]);
      let called = false;
      for (const ref of callee.references) {
        if (written.has(ref)) continue;
        const call = parents.get(ref);
        if (call?.type !== "CallExpression" || call.callee !== ref) return false;
        const arg = call.arguments[index];
        if (arg !== undefined && (arg.type === "SpreadElement" || !isData(arg, ctx))) return false;
        called = true;
      }
      return called;
    }
    return false;
  };

  /** The value a destructuring pattern takes its members from, if one: a declaration's or assignment's right side. A parameter's, a loop's or a caught value's is none the analyzer follows. */
  const patternSource = (ctx: WalkContext): AnyNode | undefined => {
    const ancestors = ctx.ancestors;
    let child: AnyNode | undefined;
    for (let i = ancestors.length - 1; i >= 0; i--) {
      const node = ancestors[i]!;
      if (
        node.type === "ObjectPattern" ||
        node.type === "ArrayPattern" ||
        node.type === "Property" ||
        node.type === "RestElement" ||
        node.type === "AssignmentPattern"
      ) {
        if (node.type === "AssignmentPattern" && child !== undefined && node.right === child) return undefined;
        child = node;
        continue;
      }
      if (node.type === "VariableDeclarator") return node.init ?? undefined;
      if (node.type === "AssignmentExpression") return node.right;
      return undefined;
    }
    return undefined;
  };

  /**
   * A call, or a tagged template, which calls its tag with the template's strings and its substitutions: `args` are
   * what the callee is given (a template's strings stand as the template itself, which is data).
   */
  const visitCall = (node: CallExpression | TaggedTemplateExpression, calleeNode: AnyNode, args: ReadonlyArray<AnyNode>, ctx: WalkContext): void => {
    calls.push(node);
    const callee = unwrap(calleeNode);
    const leaves = wrapped(callee) ?? [callee];
    if (node.type === "CallExpression" && decoderOf(node, ctx) !== undefined) {
      foldCalls.push(node);
      for (const leaf of leaves) calledFolds.add(leaf);
    }
    if (unseenCallee(callee, ctx)) callsUnseen = true;
    const notData = (a: AnyNode): boolean => a.type === "SpreadElement" || !isData(a, ctx);
    const members = leaves.filter((leaf): leaf is MemberExpression => leaf.type === "MemberExpression");
    for (const member of members) {
      const name = nameOf(member, ctx);
      const owners = pathsOf(member.object, ctx);
      if (name !== undefined && owners.some((owner) => owner === "Object" || owner === ANY)) objectCall(node, args, name, ctx);
      if (name === "stringify" && owners.some((owner) => owner === "JSON" || owner === ANY)) {
        const replacer = args[1];
        if (replacer && (replacer.type === "SpreadElement" || replacerFunction(replacer, ctx))) note("replacer", node, "JSON.stringify(…, function)");
      }
      if (name !== undefined && RUN_METHODS.has(name) && !owners.every((owner) => owner === "Reflect") && unseenFunction(member.object, ctx)) {
        const self = args[0];
        if (self !== undefined && notData(self)) note("unseen", node, `.${name}(…) of a function from code the analyzer does not see`);
      }
      if (name !== undefined && THIS_ARG_METHODS.has(name) && args.length >= 2) {
        const self = args[1]!;
        const at = unwrap(self.type === "SpreadElement" ? self.argument : self);
        if (self.type === "SpreadElement" || (!isData(at, ctx) && !(at.type === "ThisExpression" && !thisNodeMayBeGlobal(at, ctx))))
          note("unseen", node, `${name}(…) given a this that is not the script's own data`);
      }
      if (name !== undefined && Object.hasOwn(REFLECTIVE_LOOKALIKES, name) && args.length >= REFLECTIVE_LOOKALIKES[name]!) {
        if (untypedValue(member.object, ctx) && args.some(notData))
          note("unseen", node, `${name}(…) of a value from code the analyzer does not see, which may be Object's or Reflect's`);
      }
      if (name !== undefined && node.type === "CallExpression") unlistedMethod(node, member, name, ctx);
    }
    // A function such code gives, called with what is not the script's own data (a tag with a substitution too).
    if (leaves.some((leaf) => (leaf.type === "CallExpression" || leaf.type === "TaggedTemplateExpression") && unseenFunction(leaf, ctx)) && args.some(notData))
      note("unseen", node, "a function from code the analyzer does not see, given a value that is not the script's own data");
  };

  /** A replacer the language calls with each value: any function, or a value the analyzer cannot tell is none. */
  const replacerFunction = (node: AnyNode, ctx: WalkContext): boolean => {
    const at = unwrap(node);
    const leaves = wrapped(at);
    if (leaves) return leaves.length === 0 || leaves.some((leaf) => replacerFunction(leaf, ctx));
    if (at.type === "Literal" || at.type === "ArrayExpression" || at.type === "TemplateLiteral") return false;
    if (at.type === "Identifier" && at.name === "undefined" && !ctx.scopes.resolve(at)) return false;
    if (isFunction(at)) return true;
    return !ctx.values.valueOf(at).every((v) => v.kind === "Str" || v.kind === "Plain") || ownFunction(at, ctx);
  };

  /** A method of a closed catalogue class that platform-methods.json does not list for it and no catalogue row names (B-026). */
  const unlistedMethod = (node: CallExpression, callee: MemberExpression, name: string, ctx: WalkContext): void => {
    if (OBJECT_METHODS.has(name) || RUN_METHODS.has(name)) return;
    const unlisted = (cls: string): boolean => !listedMethod(cls, name) && lookupMethod(cls, name).length === 0;
    const owners = pathsOf(callee.object, ctx);
    if (owners.includes("gs") && unlisted("gs")) {
      note("unlisted", node, `gs.${name}()`);
      return;
    }
    if (!owners.includes(undefined)) return;
    const values = ctx.values.valueOf(unwrap(callee.object));
    if (values.length === 0 || values.some(isUntyped)) return;
    const each = values.map(closedClassesOf);
    if (each.some((c) => c === undefined)) return;
    for (const of of each) {
      if (of!.every(unlisted)) {
        note("unlisted", node, `${of![0]}.${name}()`);
        return;
      }
    }
  };

  /** On a `--raw` run: the names the script declares at its top level, members of the global object. */
  const topLevel = (ctx: WalkContext, name: string): boolean => ctx.scopes.program.bindings.get(name)?.kind !== undefined;

  /** True when an expression holds a top-level variable of the script: on a `--raw` run, a member of the global object. */
  const holdsTopLevel = (node: AnyNode, ctx: WalkContext): boolean => {
    const left: AnyNode[] = [node];
    for (let next = left.pop(), steps = 0; next && steps < 256; next = left.pop(), steps++) {
      const at = unwrap(next);
      if (at.type === "Identifier") {
        if (ctx.scopes.resolve(at)?.scope === ctx.scopes.program) return true;
      } else if (at.type === "BinaryExpression" || at.type === "LogicalExpression") left.push(at.left, at.right);
      else if (at.type === "ConditionalExpression") left.push(at.consequent, at.alternate);
      else if (at.type === "TemplateLiteral") left.push(...at.expressions);
      else if (at.type === "MemberExpression") left.push(at.object);
      else if (at.type === "CallExpression") left.push(at.callee);
    }
    return false;
  };

  /** Whether a name stands inside a `with` statement's body, where it may be a member of the statement's object. */
  const insideWith = (node: AnyNode): boolean => {
    let low = 0;
    let high = withBodies.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const [start, end] = withBodies[middle]!;
      if (node.start < start) high = middle - 1;
      else if (node.start >= end) low = middle + 1;
      else return true;
    }
    return false;
  };

  /** A number the script writes, or computes from numbers it writes, directly or in a variable written once. */
  /**
   * Whether a value is a number by its form (FIX-292, the review's round 9 finding 1(b)): a number literal, an
   * arithmetic operator's value, a `+` of two numbers, an update, a length, a number function's or method's value, an
   * element of a list of numbers, a variable every write of which is one. Read once a node; past MAX_DATA_STEPS levels,
   * not one (a `+` is then read as a join, as before).
   */
  const numberForms = new Map<AnyNode | Binding, boolean>();
  let numberFormsBounded = false;
  const numericNode = (node: AnyNode, ctx: Readers, depth = 0): boolean => {
    const at = unwrap(node);
    const known = numberForms.get(at);
    if (known !== undefined) return known;
    if (depth > MAX_DATA_STEPS) {
      numberFormsBounded = true;
      return false;
    }
    const outer = numberFormsBounded;
    numberFormsBounded = false;
    const answer = numericFresh(at, ctx, depth);
    if (!numberFormsBounded) numberForms.set(at, answer);
    numberFormsBounded ||= outer;
    return answer;
  };
  const numericFresh = (at: AnyNode, ctx: Readers, depth: number): boolean => {
    const leaves = wrapped(at);
    if (leaves) return leaves.length > 0 && leaves.every((leaf) => numericNode(leaf, ctx, depth + 1));
    switch (at.type) {
      case "Literal":
        return typeof at.value === "number";
      case "UnaryExpression":
        return at.operator === "-" || at.operator === "+" || at.operator === "~";
      case "UpdateExpression":
        return true;
      case "BinaryExpression":
        if (COMPARISONS.has(at.operator)) return false;
        return at.operator !== "+" || (at.left.type !== "PrivateIdentifier" && numericNode(at.left, ctx, depth + 1) && numericNode(at.right, ctx, depth + 1));
      case "AssignmentExpression":
        return at.operator === "+=" ? numericNode(at.left, ctx, depth + 1) && numericNode(at.right, ctx, depth + 1) : !LOGICAL_ASSIGNMENTS.has(at.operator);
      case "Identifier": {
        const binding = insideWith(at) ? undefined : ctx.scopes.resolve(at);
        if (!binding) return at.name === "NaN" || at.name === "Infinity";
        // An implicit global may supply its own initial value. A cycle cannot prove it numeric.
        if (binding.kind === "implicit") return false;
        const known = numberForms.get(binding);
        if (known !== undefined) return known;
        // While it is read: what its other writes give.
        numberForms.set(binding, true);
        const answer =
          binding.definitions.length > 0 &&
          binding.definitions.every((d) => {
            if (d.kind === "update") return true;
            if (d.kind === "compound") return d.node.type === "AssignmentExpression" && (d.operator !== "+=" || numericNode(d.node.right, ctx, depth + 1));
            if ((d.kind === "init" || d.kind === "assign") && d.value) return numericNode(d.value, ctx, depth + 1);
            if (d.kind === "iterate") return d.node.type === "ForOfStatement" && loopHead(d.node) === d.target && numericElements(d.node.right, ctx, depth + 1);
            if (d.kind === "param" && isFunction(d.node)) {
              const holder = callbackHolder(d.node, ctx);
              const index = d.node.params.indexOf(d.target as (typeof d.node.params)[number]);
              return (
                holder !== undefined &&
                languageCallback(holder) &&
                holder.position === 0 &&
                index === (holder.name === "reduce" || holder.name === "reduceRight" ? 1 : 0) &&
                (ELEMENT_CALLBACKS.has(holder.name) || holder.name === "reduce" || holder.name === "reduceRight" || holder.name === "sort") &&
                numericElements(holder.receiver, ctx, depth + 1)
              );
            }
            return false;
          });
        numberForms.set(binding, answer);
        return answer;
      }
      case "MemberExpression":
        // A length of the script's own list or text only (FIX-292, review round 1's finding 1): an object's member of
        // that name may hold anything.
        if (!at.computed) return nameOf(at, ctx) === "length" && lengthOwner(at.object, ctx, depth + 1);
        return numericElements(at.object, ctx, depth + 1);
      case "CallExpression": {
        const callee = unwrap(at.callee);
        if (everyPath(callee, ctx, (path) => NUMBER_FUNCTIONS.has(path) || /^Math\.[A-Za-z0-9_$]+$/.test(path) || path === "Date.now")) return true;
        const name = callee.type === "MemberExpression" ? nameOf(callee, ctx) : undefined;
        if (name !== undefined && NUMBER_METHODS.has(name) && name !== "push" && name !== "unshift") return true;
        // An element of a list of numbers (`codes.at(0)`, `codes.pop()`).
        return name !== undefined && LIST_ELEMENT_METHODS.has(name) && numericElements((callee as MemberExpression).object, ctx, depth + 1);
      }
      default:
        return false;
    }
  };
  /** Whether every element of a list is a number by its form (numericNode): a literal's, a mapping by a number function's, a copy's, a variable's. */
  const numericLists = new Map<AnyNode | Binding, boolean>();
  const numericElements = (node: AnyNode, ctx: Readers, depth: number): boolean => {
    const at = unwrap(node);
    if (depth > MAX_DATA_STEPS) {
      numberFormsBounded = true;
      return false;
    }
    // Read once a node, and once a variable (review round 1's finding 7); while a variable is read, not one.
    const binding = at.type === "Identifier" && !insideWith(at) ? ctx.scopes.resolve(at) : undefined;
    const key: AnyNode | Binding = binding ?? at;
    const known = numericLists.get(key);
    if (known !== undefined) return known;
    if (binding) numericLists.set(binding, false);
    const outer = numberFormsBounded;
    numberFormsBounded = false;
    const answer = numericListFresh(at, binding, ctx, depth);
    if (!numberFormsBounded) numericLists.set(key, answer);
    else if (binding) numericLists.delete(binding);
    numberFormsBounded ||= outer;
    return answer;
  };
  const numericListFresh = (at: AnyNode, binding: Binding | undefined, ctx: Readers, depth: number): boolean => {
    if (at.type === "ArrayExpression")
      return (
        at.elements.length > 0 &&
        at.elements.every((e) => e !== null && (e.type === "SpreadElement" ? numericElements(e.argument, ctx, depth + 1) : numericNode(e, ctx, depth + 1)))
      );
    if (at.type === "Identifier") {
      if (!binding || binding.definitions.length === 0) return false;
      return (
        binding.definitions.every(
          (d) => (d.kind === "init" || d.kind === "assign") && d.value !== undefined && d.value !== at && numericElements(d.value, ctx, depth + 1),
        ) && numericFills(binding, ctx, depth + 1)
      );
    }
    if (at.type !== "CallExpression") return false;
    const callee = unwrap(at.callee);
    const name = callee.type === "MemberExpression" ? nameOf(callee, ctx) : undefined;
    if (name === "map" || name === "flatMap") {
      const [fn] = at.arguments;
      if (fn === undefined || fn.type === "SpreadElement") return false;
      if (everyPath(fn, ctx, (path) => NUMBER_FUNCTIONS.has(path) || /^Math\.[A-Za-z0-9_$]+$/.test(path))) return true;
      const own = functionsOf(fn, ctx);
      return (
        !untold(own) &&
        !own.unfollowed &&
        own.fns.length > 0 &&
        own.fns.every((one) => returnNodesOf(one).length > 0 && returnNodesOf(one).every((value) => numericNode(value, ctx, depth + 1)))
      );
    }
    if (name !== undefined && LIST_COPIES.has(name)) return numericElements((callee as MemberExpression).object, ctx, depth + 1);
    return false;
  };
  /**
   * Whether no use of a list a variable holds may put anything but a number into it (FIX-292, review round 1's finding 1):
   * an element written, a filling method's values, each a number by its form (numericNode); reads, reorderings, a loop, a
   * spread, an operand and a reading function's argument change nothing. Any other use (an alias, an argument of other
   * code, a callback that may reach the list, a store) may put text into it: not a list of numbers (fail closed, the `+`
   * read as a join). Read once a binding; while it is read, not one.
   */
  const numericFilled = new Map<Binding, boolean>();
  const numericFills = (binding: Binding, ctx: Readers, depth: number): boolean => {
    const known = numericFilled.get(binding);
    if (known !== undefined) return known;
    numericFilled.set(binding, false);
    const parents = parentsOf(ctx.program);
    const writes = new Set<AnyNode>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
    const numeric = (node: AnyNode | null | undefined): boolean =>
      node !== null && node !== undefined && node.type !== "SpreadElement" && numericNode(node, ctx, depth + 1);
    const use = (reference: Identifier): boolean => {
      let child: AnyNode = reference;
      let parent = parents.get(child);
      while (parent?.type === "ParenthesizedExpression" || parent?.type === "ChainExpression") [child, parent] = [parent, parents.get(parent)];
      if (!parent) return true;
      if (parent.type === "MemberExpression" && parent.object === child) {
        let top: AnyNode = parent;
        let around = parents.get(top);
        while (around?.type === "ParenthesizedExpression" || around?.type === "ChainExpression") [top, around] = [around, parents.get(around)];
        if (around?.type === "AssignmentExpression" && around.left === top) {
          if (!parent.computed) return true;
          return LOGICAL_ASSIGNMENTS.has(around.operator) || around.operator === "=" || around.operator === "+=" ? numeric(around.right) : true;
        }
        if (around?.type !== "CallExpression" || around.callee !== top) return true;
        const method = parent.computed ? undefined : nameOf(parent, ctx);
        if (method === undefined) return false;
        const args = around.arguments;
        if (FILLING_METHODS.has(method)) {
          if (args.some((a) => a.type === "SpreadElement")) return false;
          const values =
            method === "splice"
              ? args.slice(2)
              : method === "set"
                ? args.slice(1, 2)
                : method === "fill" || method === "add"
                  ? args.slice(0, 1)
                  : method === "copyWithin"
                    ? []
                    : args;
          return values.every(numeric);
        }
        if (ELEMENT_CALLBACKS.has(method) || method === "reduce" || method === "reduceRight" || method === "sort") {
          const fn = args[0];
          if (fn === undefined || fn.type === "SpreadElement") return method === "sort";
          if (everyPath(fn, ctx, (path) => NUMBER_FUNCTIONS.has(path) || /^Math\.[A-Za-z0-9_$]+$/.test(path) || READING_FUNCTIONS.has(path))) return true;
          const own = functionsOf(fn, ctx);
          if (untold(own) || own.unfollowed || own.fns.length === 0) return false;
          // A callback that may reach the list through its array parameter, or its `arguments`, may fill it.
          const at = method === "reduce" || method === "reduceRight" ? 3 : 2;
          return own.fns.every((one) => isFunction(one) && !readsArguments(one) && one.params.length <= at && one.params.every((p) => p.type === "Identifier"));
        }
        return (
          REORDERING_METHODS.has(method) ||
          LIST_READS.has(method) ||
          LIST_ELEMENT_METHODS.has(method) ||
          LIST_COPIES.has(method) ||
          method === "map" ||
          method === "flatMap"
        );
      }
      if (parent.type === "ForOfStatement" && parent.right === child) return true;
      if (parent.type === "SpreadElement" || parent.type === "BinaryExpression" || parent.type === "TemplateLiteral" || parent.type === "UnaryExpression")
        return true;
      if (parent.type === "CallExpression" && parent.callee !== child) {
        const callee = unwrap(parent.callee);
        if (everyPath(callee, ctx, (path) => READING_FUNCTIONS.has(path) || NUMBER_FUNCTIONS.has(path) || /^Math\.[A-Za-z0-9_$]+$/.test(path))) return true;
        // A function of the language's run by `.apply` on it, which writes none of its arguments (`Math.max.apply(null, l)`).
        if (callee.type === "MemberExpression" && nameOf(callee, ctx) === "apply" && parent.arguments[1] === child) {
          const fnPaths = pathsOf(unwrap(callee.object), ctx);
          return (
            fnPaths.length === 1 &&
            fnPaths[0] !== ANY &&
            serverGlobal(fnPaths[0]!.split(".")[0]!)?.id === "ecmascript" &&
            !WRITING_LANGUAGE_FUNCTIONS.has(fnPaths[0]!)
          );
        }
      }
      return false;
    };
    const answer = binding.references.every((reference) => writes.has(reference) || use(reference));
    numericFilled.set(binding, answer);
    return answer;
  };
  /**
   * Whether a value is the script's own list or text, whose `length` is a number (FIX-292, review round 1's finding 1): a
   * list's or a text's literal, a variable every write of which is one, `arguments`, or what a list's or a text's method
   * gives of one. Any other value's member of that name may hold anything.
   */
  const lengthOwners = new Map<AnyNode, Array<Asked<boolean> | undefined>>();
  const lengthOwner = (node: AnyNode, ctx: Readers, depth: number): boolean => {
    const at = unwrap(node);
    return depth <= MAX_DATA_STEPS && askedOnce(lengthOwners, at, depth, () => lengthOwnerFresh(at, ctx, depth));
  };
  const lengthOwnerFresh = (at: AnyNode, ctx: Readers, depth: number): boolean => {
    if (at.type === "ArrayExpression" || at.type === "TemplateLiteral" || (at.type === "Literal" && typeof at.value === "string")) return true;
    if (at.type === "Identifier") {
      const binding = insideWith(at) ? undefined : ctx.scopes.resolve(at);
      if (!binding) return at.name === "arguments";
      return (
        binding.definitions.length > 0 &&
        binding.definitions.every(
          (d) => (d.kind === "init" || d.kind === "assign") && d.value !== undefined && d.value !== at && lengthOwner(d.value, ctx, depth + 1),
        )
      );
    }
    if (at.type !== "CallExpression") return false;
    const callee = unwrap(at.callee);
    const name = callee.type === "MemberExpression" ? nameOf(callee, ctx) : undefined;
    const made = name !== undefined && (LIST_COPIES.has(name) || name === "map" || name === "flatMap" || name === "split" || TEXT_METHODS.has(name));
    return made && lengthOwner((callee as MemberExpression).object, ctx, depth + 1);
  };
  /**
   * A `+` of two numbers (FIX-292): their sums where the reader knows the few numbers each side may be, else a number of
   * the kinds its sides are (the script's own number's digits, one read at run time, one the reader cannot tell).
   */
  const numberSum = (at: Extract<AnyNode, { type: "BinaryExpression" }>, ctx: Readers): SpelledName => {
    if (at.left.type === "PrivateIdentifier") return NUMBER_TEXT;
    const left = textsOf(readOf(at.left, ctx));
    const right = left === undefined ? undefined : textsOf(readOf(at.right, ctx));
    if (left !== undefined && right !== undefined && left.length * right.length <= MAX_ITEMS) {
      const sums = new Set<string>();
      for (const a of left) for (const b of right) sums.add(String(Number(a) + Number(b)));
      return choiceOf([...sums].map(textName));
    }
    const kinds = numberKinds(at, ctx);
    return choiceOf([...(kinds & OWN_KIND ? [NUMBER_TEXT] : []), ...(kinds & RUNTIME_KIND ? [UNKNOWN_NAME] : []), ...(kinds & TELL_KIND ? [tell()] : [])]);
  };
  const numbers = new Map<Binding, number | undefined>();
  const numberOf = (node: AnyNode, ctx: Readers, steps = 0): number | undefined => {
    const at = unwrap(node);
    if (steps > MAX_SPELL_DEPTH) return undefined;
    switch (at.type) {
      case "Literal":
        return typeof at.value === "number" ? at.value : undefined;
      case "UnaryExpression": {
        const value = at.operator === "-" || at.operator === "+" || at.operator === "~" ? numberOf(at.argument, ctx, steps + 1) : undefined;
        return value === undefined ? undefined : at.operator === "-" ? -value : at.operator === "~" ? ~value : value;
      }
      case "BinaryExpression": {
        const left = numberOf(at.left, ctx, steps + 1);
        const right = left === undefined ? undefined : numberOf(at.right, ctx, steps + 1);
        return right === undefined ? undefined : arithmetic(at.operator, left!, right);
      }
      case "Identifier": {
        const binding = ctx.scopes.resolve(at);
        const [definition, other] = binding?.definitions ?? [];
        if (!binding || other || definition?.kind !== "init" || !definition.value) return undefined;
        if (numbers.has(binding)) return numbers.get(binding);
        numbers.set(binding, undefined);
        const value = numberOf(definition.value, ctx, steps + 1);
        numbers.set(binding, value);
        return value;
      }
      case "MemberExpression": {
        // A known list's or text's length (round 8).
        if (at.computed || nameOf(at, ctx) !== "length") return undefined;
        const list = listOf(at.object, ctx);
        if (list) return list.items?.length;
        const texts = textsOf(readOf(at.object, ctx));
        return texts?.length === 1 && !objectish(readOf(at.object, ctx)) ? texts[0]!.length : undefined;
      }
      default:
        return undefined;
    }
  };

  /**
   * The decoder a call runs, if any: by its path (an engine's or the platform's decoder, a character-code function),
   * or a decoding method of a platform object (`new GlideEncrypter().decrypt(x)`, an XML document's `parseXML`).
   */
  const decoderOf = (call: CallExpression, ctx: Readers): { paths: string[]; others: boolean } | undefined => {
    const callee = unwrap(call.callee);
    const paths: string[] = [];
    let others = false;
    for (const path of pathsOf(callee, ctx)) {
      if (path === ANY) return { paths: [ANY], others: true };
      if (path !== undefined && foldPath(path)) paths.push(path);
      else others = true;
    }
    const leaves = wrapped(callee) ?? [callee];
    let decoders = 0;
    for (const leaf of leaves) {
      if (leaf.type !== "MemberExpression") continue;
      const name = nameOf(leaf, ctx);
      if (name === undefined || !OBJECT_DECODER_METHODS.has(name)) continue;
      const values = ctx.values.valueOf(leaf.object);
      for (const value of values)
        if (value.kind === "Class" && OBJECT_DECODERS[stripGlobal(value.name)]?.has(name)) paths.push(`${stripGlobal(value.name)}.${name}`);
      if (values.length > 0 && values.every((value) => value.kind === "Class" && OBJECT_DECODERS[stripGlobal(value.name)]?.has(name) === true)) decoders++;
    }
    // A decoding method of an object every value of which is the decoder's (`new GlideEncrypter().decrypt`): no other.
    if (others && leaves.length === 1 && decoders === 1 && pathsOf(callee, ctx).every((path) => path === undefined)) others = false;
    return paths.length === 0 ? undefined : { paths: [...new Set(paths)], others };
  };

  /**
   * What a decoder or a character-code call gives (FIX-152, rounds 2 to 6): its fold where its input is known text,
   * an unknown part where its input is read at run time (an ordinary run-time part), and else a mark: the script's own
   * text the reader cannot fold (MARK_TEXT), one it cannot tell from a read (MARK_UNKNOWN), or a character-code call too
   * short to spell a never-list method alone (MARK_SHORT). The container form reads only the first mark as a possible
   * switch; the text test reads every mark as naming every target, in a script of the class through another form.
   * Undefined for a call of no decoder.
   */
  const foldOf = (call: CallExpression, ctx: Readers): SpelledName | undefined => {
    const decoder = decoderOf(call, ctx);
    if (decoder === undefined) return undefined;
    if (decoder.paths.includes(ANY)) return tellMark();
    const args = call.arguments;
    const out: SpelledName[] = decoder.paths.map((path) => {
      const codes = CHAR_CODES[path];
      if (codes) return codesOf(codes, args, ctx);
      const argument = args[0];
      if (argument === undefined) return textName("undefined");
      if (argument.type === "SpreadElement") return tellMark();
      // A copy through JSON (`JSON.parse(JSON.stringify(x))`, round 8): the strings of x, its keys and its values.
      if (path === "JSON.parse") {
        const copied = jsonCopied(argument, ctx);
        if (copied !== undefined) return copied;
      }
      const input = readOf(argument, ctx);
      const decoded = decodedInput(DECODERS[path], input);
      const letters = Object.hasOwn(LETTER_DECODERS, path) ? LETTER_DECODERS[path] : undefined;
      if (letters !== undefined) return keptLetters(decoded, input, letters);
      // A decoder by groups (base64): the runs of a switch method's name the script's own known texts make decoded where
      // they stand, open beside a value read at run time (the straddle's X, the lead's call on decodings), a whole name
      // among them never-blocked (the lead's call of 05:02, 2026-12-18).
      const decoding = DECODERS[path];
      if (decoding === undefined || ownText(decoded) || ownText(input) || inProgress(input)) return decoded;
      const runs = decodedRuns(input, groupTexts(decoding), DECODED_OPEN, switchText);
      if (runs === undefined) return choiceOf([decoded, MARK_TEXT]);
      return runs.length === 0 ? decoded : choiceOf([decoded, ...runs]);
    });
    // Another candidate of the callee gives what the analyzer does not read here.
    if (decoder.others) out.push(UNKNOWN_NAME);
    return choiceOf(out);
  };
  /**
   * What `JSON.parse` makes of `JSON.stringify(x)` with no replacer, where x is the script's own object or list with
   * no method of its own a text conversion runs (`toJSON`, `toString`, `valueOf`): its keys and its values, as text;
   * undefined for any other input.
   */
  const jsonCopied = (argument: AnyNode, ctx: Readers, steps = 0): SpelledName | undefined => {
    const call = unwrap(argument);
    // A variable every write of which is such a text: the strings of each.
    if (call.type === "Identifier" && steps < MAX_DATA_STEPS) {
      const binding = insideWith(call) ? undefined : ctx.scopes.resolve(call);
      if (!binding || binding.definitions.length === 0) return undefined;
      const copies: SpelledName[] = [];
      for (const d of binding.definitions) {
        const copy = (d.kind === "init" || d.kind === "assign") && (d.operator ?? "=") === "=" && d.value ? jsonCopied(d.value, ctx, steps + 1) : undefined;
        if (copy === undefined) return undefined;
        copies.push(copy);
      }
      return choiceOf(copies);
    }
    if (call.type !== "CallExpression" || call.arguments.length !== 1 || call.arguments[0]!.type === "SpreadElement") return undefined;
    if (!everyPath(call.callee, ctx, (path) => path === "JSON.stringify")) return undefined;
    const source = call.arguments[0]!;
    const object = objectOf(source, ctx);
    if (object && !object.map) {
      const keys = textsOf(object.keys);
      if (keys === undefined || keys.some((key) => key === "toJSON" || key === "toString" || key === "valueOf")) return undefined;
      return choiceOf([object.keys, object.values]);
    }
    const list = listOf(source, ctx);
    return list ? list.any : undefined;
  };
  /**
   * A character-code call (review round 8): its codes in order, a spread list's elements in its place (its items, else
   * any number of its elements). Its text where every code is a number the script writes; where each code is one, or
   * one of a few numbers the reader knows (a loop's or a callback's element of a known list), each code's characters
   * joined; a run-time part where each code is a number or read at run time; else a mark: the script's own codes,
   * fewer than the shortest never-list method's name has letters (MARK_SHORT, which the container form reads as an
   * ordinary unknown only where the call stands alone), the script's own text (MARK_TEXT), or one the reader cannot
   * tell from a read.
   */
  const codesOf = (codes: (...codes: number[]) => string, args: CallExpression["arguments"], ctx: Readers): SpelledName => {
    const seq: Array<{ value?: number; read: () => SpelledName; many?: true }> = [];
    for (const arg of args) {
      if (seq.length > MAX_FOLDED) return tellMark();
      if (arg.type !== "SpreadElement") {
        const value = numberOf(arg, ctx);
        seq.push(value !== undefined ? { value, read: () => textName(String(value)) } : { read: () => readOf(arg, ctx) });
        continue;
      }
      const list = listOf(arg.argument, ctx);
      if (!list) {
        return markOf(readOf(arg.argument, ctx));
      }
      if (list.items) for (const item of list.items) seq.push({ read: () => item });
      else seq.push({ read: () => list.any, many: true });
    }
    if (seq.length > MAX_FOLDED) return tellMark();
    if (seq.every((code) => code.value !== undefined)) {
      try {
        return textName(codes(...seq.map((code) => code.value!)));
      } catch {
        // The call throws: it makes no name.
        return UNKNOWN_NAME;
      }
    }
    const parts: SpelledName[] = [];
    for (const code of seq) {
      const texts = code.value !== undefined ? [String(code.value)] : codeTexts(code.read());
      if (texts === undefined) break;
      const chars = new Set<string>();
      for (const text of texts) {
        try {
          chars.add(codes(Number(text)));
        } catch {
          // A code the call throws on gives no character.
        }
      }
      if (chars.size === 0) return UNKNOWN_NAME;
      const choice = choiceOf([...chars].map(textName));
      parts.push(code.many ? repeated(choice) : choice);
    }
    if (parts.length === seq.length) return parts.length === 1 ? parts[0]! : { kind: "join", parts };
    const read = seq.map((code) => code.read());
    if (read.every((name, i) => seq[i]!.value !== undefined || allUnknown(name))) return UNKNOWN_NAME;
    const own = read.every(ownText);
    if (seq.length < SHORTEST_SWITCH && !seq.some((code) => code.many)) return own ? MARK_SHORT : MARK_UNKNOWN;
    if (own) return MARK_TEXT;
    // The script's own codes beside a value read at run time (the lead's call on decodings): the runs of a switch
    // method's name its known codes spell together, open where another code stands beside them (the straddle's X).
    const segments: SpelledName[] = [];
    let known: number[] = [];
    const spell = (): void => {
      try {
        if (known.length > 0) segments.push(textName(codes(...known)));
      } catch {
        // Codes the call throws on give no characters.
      }
      known = [];
    };
    for (const code of seq) {
      if (code.value !== undefined) known.push(code.value);
      else {
        spell();
        segments.push(DECODED_OPEN);
      }
    }
    spell();
    const runs = letterRuns({ kind: "join", parts: segments }, "none", DECODED_OPEN, switchText);
    return runs === undefined ? choiceOf([MARK_UNKNOWN, MARK_TEXT]) : choiceOf([MARK_UNKNOWN, ...runs]);
  };
  /**
   * The mark a decoding the reader cannot fold makes of a value (FIX-152 rounds 3 and 4): a value read at run time
   * alone, an unknown part; the script's own text alone, MARK_TEXT; else one it cannot tell.
   */
  const markOf = (reading: SpelledName): SpelledName => (allUnknown(reading) ? UNKNOWN_NAME : ownText(reading) ? MARK_TEXT : MARK_UNKNOWN);
  /** The few texts a code may be (codesOf): a text, a choice of them, at most MAX_ITEMS; undefined for any other. */
  const codeTexts = (reading: SpelledName): string[] | undefined => {
    const out = new Set<string>();
    const seen = new Set<SpelledName>();
    const left: SpelledName[] = [reading];
    while (left.length > 0) {
      const name = left.pop()!;
      if (seen.has(name)) continue;
      seen.add(name);
      if (name.kind === "text") out.add(name.text);
      else if (name.kind === "choice" && name.of.length > 0) left.push(...name.of);
      else {
        const texts = name.kind === "join" ? textsOf(name) : undefined;
        if (texts === undefined) return undefined;
        for (const text of texts) out.add(text);
      }
      if (out.size > MAX_ITEMS) return undefined;
    }
    return [...out];
  };

  /**
   * The predicate of a run-time reach (FIX-292, reach.ts): whether a value read at run time, or code the analyzer does
   * not see, may reach a value of the script. Built once for the program, at the first part the reader cannot spell.
   */
  let reachMemo: Reach | undefined;
  const reachOf = (ctx: Readers): Reach =>
    (reachMemo ??= programReach({
      program: ctx.program,
      scopes: ctx.scopes,
      parents: parentsOf(ctx.program),
      memberName: (member) => nameOf(member, ctx),
      globalKind: globalKindOf,
    }));
  /**
   * What the reader reads, innermost last (FIX-292): a value's node (readOf), a list's or an object's, a variable's, a
   * function's returns or a generator's yields, a `reduce`'s sum. A part the reader cannot spell is a part of it.
   */
  const subjects: ReachKey[] = [];
  let subjectReaders: Readers | undefined;
  const about = <T>(subject: ReachKey, ctx: Readers | undefined, read: () => T): T => {
    subjectReaders = ctx ?? subjectReaders;
    subjects.push(subject);
    try {
      return read();
    } finally {
      subjects.pop();
    }
  };
  /**
   * A part of what the reader reads that it cannot spell (FIX-292, the review's round 9 ruling 4 as one default): one it
   * cannot tell (TELL_PART) only where a value read at run time or code the analyzer does not see may reach what it
   * reads; else the script's own text it cannot spell (OWN_PART: any text, by the lead's ruling (A)).
   */
  const tell = (): SpelledName => {
    const subject = subjects[subjects.length - 1];
    if (subject === undefined || subjectReaders === undefined) return TELL_PART;
    return reachOf(subjectReaders).reaches(subject) ? mixedTell(subject, subjectReaders) : OWN_PART;
  };
  /**
   * A part a run-time read may reach that the script's own values may reach too (the lead's call of 05:02, 2026-12-18):
   * one the reader cannot tell, or any of those values as the reader reads each (Reach.origins), so that the script's
   * own text there keeps its form: never-blocked where it alone spells a switch method's name, the straddle's X where
   * the name is whole only with the run-time part. Past the origins' bound, the script's own text it cannot spell too.
   * Only where no own value reaches it is it one the reader cannot tell alone.
   */
  const mixedTells = new Map<AnyNode | Binding, SpelledName | null>();
  const mixedTell = (subject: ReachKey, ctx: Readers): SpelledName => {
    const keyed = "returns" in subject || "yields" in subject ? undefined : "contents" in subject ? undefined : subject;
    const known = keyed === undefined ? undefined : mixedTells.get(keyed);
    if (known !== undefined) return known ?? TELL_PART;
    if (keyed !== undefined) mixedTells.set(keyed, null);
    const origins = reachOf(ctx).origins(subject);
    const readings: SpelledName[] = [];
    for (const origin of origins ?? []) {
      // An object `new` makes is no text of the script's here (its own text is read where it is converted). A call's
      // value keeps its known text; what the reader cannot spell of it, through objects the predicate reads as one
      // class with this value, is one it cannot tell.
      if (origin.type === "NewExpression") continue;
      const reading = about(origin, ctx, () => readOf(origin, ctx));
      const call = origin.type === "CallExpression" || origin.type === "TaggedTemplateExpression";
      // One read while it is read (a cycle back to this value) gives what this value gives already, or one it cannot tell.
      readings.push(!call ? reading : inProgress(reading) ? TELL_PART : toldOwn(reading));
    }
    const out = origins === undefined ? choiceOf([TELL_PART, OWN_PART]) : readings.length === 0 ? TELL_PART : choiceOf([TELL_PART, ...readings]);
    if (keyed !== undefined) mixedTells.set(keyed, out);
    return out;
  };
  /** A reading with each part the reader cannot spell of the script's own (any text, a decoding's mark, a part past a bound) one it cannot tell. */
  const toldOwn = (reading: SpelledName): SpelledName =>
    rewriteLeaves([reading], (leaf) => (leaf === OWN_PART || leaf === MARK_TEXT || leaf.kind === "unread" ? TELL_PART : leaf))[0]!;
  /** A decoding the reader cannot fold of a value it cannot tell (tell): of the script's own text where the script's own values may reach it. */
  const tellMark = (): SpelledName => {
    const told = tell();
    return told === OWN_PART ? MARK_TEXT : told === TELL_PART ? MARK_UNKNOWN : choiceOf([MARK_UNKNOWN, MARK_TEXT]);
  };
  /**
   * What derivedName makes of parts: a part it cannot tell given by tell, but one computed from values the reader reads
   * as read at run time alone (a global's member, as before), which stays one it cannot tell.
   */
  const derivedOf = (names: readonly SpelledName[]): SpelledName => {
    const made = derivedName(names);
    return made !== TELL_PART || (names.length > 0 && names.every(allUnknown)) ? made : tell();
  };
  /**
   * What a text, JSON or encoding operation the reader cannot fold keeps of the script's own text beside a part it does
   * not know (FIX-292, review round 1's finding 6, folded by OD-77 E17-Q1): `made`, or any run of a switch method's name
   * its inputs' known texts hold with any text around it (switchRuns). So a literal that alone spells a switch method's
   * whole name keeps the whole-name form through a trim, a slice, a pad, an encoding or JSON, and an own prefix beside a
   * run-time part keeps the straddle; past switchRuns' bounds, the script's own text it cannot spell (fail closed).
   */
  const kept = (made: SpelledName, inputs: readonly SpelledName[]): SpelledName => {
    if (ownText(made) || inputs.every(ownText)) return made;
    const runs = switchRuns(inputs);
    if (runs === undefined) return choiceOf([made, OWN_PART]);
    return runs.length === 0 ? made : choiceOf([made, ...runs.map((run): SpelledName => ({ kind: "join", parts: [TELL_PART, textName(run), TELL_PART] }))]);
  };
  /**
   * What a decoder that keeps a text's letters makes of the script's own text beside a part it does not know (FIX-292
   * round 3, a fold with a hole): `decoded`, and the runs of a switch method's name its known parts spell decoded where
   * they stand, each open only on a side where a part beside it, or an escape cut by its edge, stands (letterRuns): so
   * an escape of the script's own (`%73et…`) keeps the name it spells, and a word bounded where it stands (`"date"` in a
   * JSON text, `Set ` before a value) is no part of one. Past letterRuns' bounds, kept's reading.
   */
  const keptLetters = (decoded: SpelledName, input: SpelledName, escapes: LetterEscapes): SpelledName => {
    if (ownText(decoded) || ownText(input)) return decoded;
    const runs = inProgress(input) ? undefined : letterRuns(input, escapes, DECODED_OPEN, switchText);
    if (runs === undefined) return kept(decoded, [input]);
    return runs.length === 0 ? decoded : choiceOf([decoded, ...runs]);
  };
  /**
   * An encoding of a value whose parts the reader may not all know (FIX-292 round 3, a fold with a hole): the engine's
   * URL encoders and JSON's string escapes encode a join part by part, so each known text is encoded where it stands
   * and each other part stays as it is. Undefined where the reader is still reading the value, or a text throws (a lone
   * surrogate): the caller reads it as kept.
   */
  const holesEncoded = (input: SpelledName, encode: (text: string) => string): SpelledName | undefined => {
    if (inProgress(input)) return undefined;
    let broken = false;
    const [out] = rewriteLeaves([input], (leaf) => {
      if (leaf.kind !== "text" || leaf === FUNCTION_TEXT) return leaf;
      try {
        return textName(encode(leaf.text));
      } catch {
        broken = true;
        return leaf;
      }
    });
    return broken ? undefined : out;
  };

  /**
   * The one reader of the script's own literals (FIX-152 review round 6): what a value may be, as text, read the same
   * way for the container form, the text test and a decoder's input (the script's own text, ruling (b)), so that a
   * form that reaches one reaches the others (see the module's header). Each node is read once; past MAX_SPELL_DEPTH
   * a value is unread (fail closed), also where a list's or an object's reader inside it is past it (PAST_BOUND). A
   * variable, a list and a `reduce` that hold themselves hold their own reading, a
   * graph, which stays empty while it is read: the helpers of never-text.ts read such a choice as the script's own
   * text, not as a run-time read.
   */
  const readings = new Map<AnyNode, SpelledName>();
  let readDepth = 0;
  /** A value read again while it is read (a list that holds its own join): its reading, a choice filled once it is read (round 8). */
  const readingNow = new Map<AnyNode, { kind: "choice"; of: SpelledName[] }>();
  const readOf = (node: AnyNode, ctx: Readers): SpelledName => {
    const at = unwrap(node);
    const known = readings.get(at);
    if (known) return known;
    const now = readingNow.get(at);
    if (now) return now;
    if (readDepth >= MAX_SPELL_DEPTH) return UNREAD_NAME;
    readDepth++;
    const self: { kind: "choice"; of: SpelledName[] } = { kind: "choice", of: [] };
    readingNow.set(at, self);
    let name: SpelledName;
    try {
      name = about(at, ctx, () => readFresh(at, ctx));
    } catch (error) {
      if (error !== PAST_BOUND) throw error;
      // A list or an object inside it past the bound: the whole value is unread (fail closed).
      name = UNREAD_NAME;
    } finally {
      readDepth--;
      readingNow.delete(at);
    }
    self.of.push(name);
    readings.set(at, name);
    return name;
  };
  /**
   * One more level of a reader that gives no text (a list's, an object's), under the bound the text's reader keeps:
   * past it the reader throws PAST_BOUND, and the nearest value read (readOf) is unread.
   */
  const deeper = <T>(read: () => T): T => {
    if (readDepth >= MAX_SPELL_DEPTH) throw PAST_BOUND;
    readDepth++;
    try {
      return read();
    } finally {
      readDepth--;
    }
  };
  /**
   * What a reader that holds its own reading while it reads it (a variable's, a list's, an object's, a sum's) does
   * where a reader inside it is past the bound: what it holds is unread too, for every reading that took it already.
   */
  const unreadPast = <T>(fill: () => void, read: () => T): T => {
    try {
      return read();
    } catch (error) {
      if (error === PAST_BOUND) fill();
      throw error;
    }
  };
  const readFresh = (at: AnyNode, ctx: Readers): SpelledName => {
    const leaves = wrapped(at);
    if (leaves) return leaves.length === 0 ? UNREAD_NAME : choiceOf(leaves.map((leaf) => readOf(leaf, ctx)));
    switch (at.type) {
      case "Literal":
        if ("regex" in at && at.regex) return textName(at.raw ?? "");
        return at.value === null ? NULL_TEXT : textName(String(at.value));
      case "TemplateLiteral":
        return joinRead(at, ctx);
      case "BinaryExpression":
        if (at.operator === "+") return numericNode(at.left, ctx) && numericNode(at.right, ctx) ? numberSum(at, ctx) : joinRead(at, ctx);
        // Any other operator gives a truth or a number, whatever it reads (ruling (A): digits only).
        return COMPARISONS.has(at.operator) ? BOOLEAN_TEXT : NUMBER_TEXT;
      case "AssignmentExpression":
        // `=` and the logical ones give a candidate of theirs (wrapped); `+=` the target's text followed by the value's;
        // any other a number.
        if (at.operator === "+=") return { kind: "join", parts: [readOf(at.left, ctx), readOf(at.right, ctx)] };
        return NUMBER_TEXT;
      case "UnaryExpression":
        if (at.operator === "void") return UNDEFINED_TEXT;
        if (at.operator === "typeof") return TYPE_TEXT;
        return at.operator === "!" || at.operator === "delete" ? BOOLEAN_TEXT : NUMBER_TEXT;
      case "UpdateExpression":
        return NUMBER_TEXT;
      case "Identifier":
        return identifierRead(at, ctx);
      case "MemberExpression":
        return memberRead(at, ctx);
      case "CallExpression":
        return callRead(at, ctx);
      case "NewExpression":
        return newRead(at, ctx);
      case "TaggedTemplateExpression":
        return taggedRead(at, ctx);
      case "ArrayExpression":
        return listText(listOf(at, ctx) ?? { any: tell() });
      case "ObjectExpression":
        return objectText(at, ctx);
      case "FunctionExpression":
      case "ArrowFunctionExpression":
      case "ClassExpression":
        return FUNCTION_TEXT;
      case "AwaitExpression":
        return settledOf(at.argument, ctx);
      case "YieldExpression":
        return yieldValue(at, ctx);
      default:
        return folded(at, ctx) ?? tell();
    }
  };
  /**
   * The value a `yield` gives back (review round 8): what each `next(v)` on the generator's objects passes, where the
   * script's own code drives them (a loop, a spread and `Array.from` pass nothing); one the reader cannot tell where
   * code it does not follow may drive one.
   */
  const yieldValue = (at: AnyNode, ctx: Readers): SpelledName => {
    const parents = parentsOf(ctx.program);
    const fn = enclosingFunction(at, parents);
    if (!fn || !isFunction(fn) || !fn.generator) return tell();
    const outer = (node: AnyNode): [AnyNode, AnyNode | undefined] => {
      let [child, parent] = [node, parents.get(node)];
      while (parent?.type === "ParenthesizedExpression") [child, parent] = [parent, parents.get(parent)];
      return [child, parent];
    };
    const sites = callSitesOf(fn, ctx);
    const out: SpelledName[] = [UNDEFINED_TEXT];
    let other = sites.escaped;
    for (const { call } of sites.calls) {
      const [made, holder] = outer(call);
      const uses: AnyNode[] = [];
      if (holder?.type === "VariableDeclarator" && holder.init === made && holder.id.type === "Identifier") {
        const binding = ctx.scopes.resolve(holder.id);
        for (const reference of binding?.references ?? []) if (reference !== holder.id) uses.push(reference);
        if (!binding || binding.definitions.length !== 1) other = true;
      } else uses.push(made);
      for (const use of uses) {
        const [self, parent] = outer(use);
        const caller = parent ? parents.get(parent) : undefined;
        if (
          parent?.type === "MemberExpression" &&
          parent.object === self &&
          nameOf(parent, ctx) === "next" &&
          caller?.type === "CallExpression" &&
          caller.callee === parent
        ) {
          const [given] = caller.arguments;
          if (given !== undefined) out.push(argumentRead(given, ctx));
        } else if (
          !(parent?.type === "ForOfStatement" && parent.right === self) &&
          parent?.type !== "SpreadElement" &&
          !(parent?.type === "CallExpression" && parent.arguments[0] === self && everyPath(unwrap(parent.callee), ctx, (path) => path === "Array.from"))
        )
          other = true;
      }
    }
    // What the script gives the generator's objects wherever it drives them, through any route (review round 9).
    for (const given of drivenWith(ctx).get(fn) ?? []) out.push(argumentRead(given, ctx));
    if (other) out.push(tell());
    return choiceOf(out);
  };
  /**
   * What each of the script's own generators is given by a `next` call on an object it makes, through any route
   * (objectSourcesOf), in the script (review round 9). Read once.
   */
  const drivenMemo = new WeakMap<AnyNode, Map<AnyNode, AnyNode[]>>();
  const drivenWith = (ctx: Readers): Map<AnyNode, AnyNode[]> => {
    const known = drivenMemo.get(ctx.program);
    if (known) return known;
    const out = new Map<AnyNode, AnyNode[]>();
    drivenMemo.set(ctx.program, out);
    const left: AnyNode[] = [ctx.program];
    while (left.length > 0) {
      const node = left.pop()!;
      const callee = node.type === "CallExpression" ? unwrap(node.callee) : undefined;
      const [given] = node.type === "CallExpression" ? node.arguments : [];
      if (callee?.type === "MemberExpression" && given !== undefined && nameOf(callee, ctx) === "next")
        for (const fn of generatorsOf(callee.object, ctx)?.fns ?? []) out.set(fn, [...(out.get(fn) ?? []), given]);
      for (const child of childrenOf(node)) left.push(child.node);
    }
    return out;
  };
  /** A `+` join's or a template's parts in order, by a stack: a join of thousands of parts is no deeper than one. */
  const joinRead = (at: AnyNode, ctx: Readers): SpelledName => {
    const parts: SpelledName[] = [];
    const stack: Array<AnyNode | string> = [at];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (typeof next === "string") {
        parts.push(textName(next));
        continue;
      }
      const part = unwrap(next);
      // A `+` of two numbers is a number (FIX-292): one part, its sum.
      if (part.type === "BinaryExpression" && part.operator === "+" && part !== unwrap(at) && numericNode(part.left, ctx) && numericNode(part.right, ctx))
        parts.push(readOf(part, ctx));
      else if (part.type === "BinaryExpression" && part.operator === "+") stack.push(part.right, part.left);
      else if (part.type === "TemplateLiteral") {
        for (let i = part.quasis.length - 1; i >= 0; i--) {
          stack.push(part.quasis[i]!.value.cooked ?? "");
          if (i > 0) stack.push(part.expressions[i - 1]!);
        }
      } else parts.push(part.type === "PrivateIdentifier" ? tell() : readOf(part, ctx));
    }
    return { kind: "join", parts };
  };
  /**
   * A value computed from others that the reader does not spell (an operator's, a character's, a slice's, a number's):
   * a decoding's mark where one of them holds one, else the script's own text where every one is, else one the reader
   * cannot tell from a read.
   */
  const derived = (inputs: readonly AnyNode[], ctx: Readers): SpelledName =>
    derivedOf(inputs.map((input) => (input.type === "PrivateIdentifier" || input.type === "SpreadElement" ? tell() : readOf(input, ctx))));
  /**
   * What a method of the language the reader does not fold makes of its receiver and arguments (FIX-292 round 3, the
   * lead's call of 05:02, 2026-12-18): derived, and the runs of a switch method's name they hold beside it (kept), but
   * of a method that picks one character or none of its receiver's runs (CHARACTER_PICKS).
   */
  const keptDerived = (inputs: readonly AnyNode[], ctx: Readers, method: string): SpelledName => {
    const names = inputs.map((input) => (input.type === "PrivateIdentifier" || input.type === "SpreadElement" ? tell() : readOf(input, ctx)));
    const made = derivedOf(names);
    return CHARACTER_PICKS.has(method) ? made : kept(made, names);
  };
  /** The strings the values fold an expression to (values.ts), as a choice of them; undefined for any other. */
  const folded = (at: AnyNode, ctx: Readers): SpelledName | undefined => {
    const set = ctx.values.valueOf(at);
    if (set.length === 0 || set.length > MAX_CHOICES || set.some((value) => value.kind !== "Str")) return undefined;
    return choiceOf(set.map((value) => textName((value as { value: string }).value)));
  };

  /** A name: a variable's writes; one the script never declares nor writes is the instance's global, read at run time. */
  const identifierRead = (at: Identifier, ctx: Readers): SpelledName => {
    const binding = ctx.scopes.resolve(at);
    // Inside `with` a name may be a member of the object, or the variable it names outside (FIX-152 round 8).
    if (insideWith(at)) return binding ? choiceOf([bindingRead(binding, ctx), tell()]) : tell();
    const parsed = xmlParsed(at, ctx);
    if (parsed !== undefined) return parsed;
    if (binding) return bindingRead(binding, ctx);
    if (at.name === "undefined") return UNDEFINED_TEXT;
    return at.name === "NaN" || at.name === "Infinity" ? textName(at.name) : UNKNOWN_NAME;
  };
  /**
   * A variable: the choice of what each write gives it, as the never list's table reader reads a table argument; one
   * that grows holds itself (`e += p` is `e` followed by `p`, `e = e + p` holds `e` where it stands), any number of
   * times over. One declared without a value, or only grown, may be `undefined` (round 8); one the script does not
   * declare and reads before its first write may be set by other code, as may a caught value's name: one the reader
   * cannot tell (the never list's reader takes such a name so). A function's or a class's name is its source's text.
   */
  const bindingReadings = new Map<Binding, SpelledName>();
  const bindingRead = (binding: Binding, ctx: Readers): SpelledName => {
    const known = bindingReadings.get(binding);
    if (known) return known;
    const of: SpelledName[] = [];
    const made: SpelledName = { kind: "choice", of };
    bindingReadings.set(binding, made);
    const candidates: SpelledName[] = [];
    about(binding, ctx, () => {
      unreadPast(
        () => of.push(UNREAD_NAME),
        () => {
          for (const definition of binding.definitions) candidates.push(definitionRead(binding, definition, made, ctx));
        },
      );
      if (binding.kind === "implicit") {
        if (binding.references[0] !== binding.definitions[0]?.target) candidates.push(tell());
      } else if (binding.kind === "var" || binding.kind === "let") {
        const parents = parentsOf(ctx.program);
        const unset = binding.declarations.some((id) => {
          const declarator = parents.get(id);
          const loop = declarator && parents.get(parents.get(declarator)!);
          return (
            declarator?.type === "VariableDeclarator" &&
            declarator.id === id &&
            !declarator.init &&
            !(loop?.type === "ForInStatement" || loop?.type === "ForOfStatement")
          );
        });
        if (unset || binding.definitions.every((d) => d.kind === "compound" || d.kind === "update")) candidates.push(UNDEFINED_TEXT);
      }
      if (candidates.length === 0) candidates.push(tell());
    });
    // Filled once read: while it is read, the choice is empty (in progress).
    of.push(...candidates);
    return made;
  };
  const definitionRead = (binding: Binding, definition: Definition, self: SpelledName, ctx: Readers): SpelledName => {
    switch (definition.kind) {
      case "init":
      case "assign":
        return definition.value ? readOf(definition.value, ctx) : tell();
      case "compound": {
        const write = definition.node;
        if (write.type !== "AssignmentExpression") return tell();
        return write.operator === "+=" ? { kind: "join", parts: [self, readOf(write.right, ctx)] } : NUMBER_TEXT;
      }
      case "update":
        return NUMBER_TEXT;
      case "iterate":
        return iterateRead(definition, ctx);
      case "pattern":
        return patternRead(definition, ctx);
      case "param":
        return paramRead(definition, ctx);
      case "function":
      case "class":
        return FUNCTION_TEXT;
      case "catch":
        return caughtRead(definition, ctx);
      default:
        return tell();
    }
  };
  /**
   * A caught value (review round 8): what the block it guards throws, the script's own values; one the reader cannot
   * tell besides where the block may throw another's (a call, a `new`, a member's read, which the platform or the engine
   * may throw from), or the name stands in the catch's pattern.
   */
  const caughtRead = (definition: Definition, ctx: Readers): SpelledName => {
    const thrown = thrownNodes(definition, ctx);
    if (!thrown) return tell();
    const out = thrown.nodes.map((node) => readOf(node, ctx));
    if (thrown.other) out.push(tell());
    return out.length === 0 ? UNDEFINED_TEXT : choiceOf(out);
  };
  /**
   * What a caught value may be: each `throw`'s value in its block, and in the script's own functions the block calls
   * (FIX-292), through their own calls too; `other` where a node may throw another's value (a call or a `new` of code
   * that is not the script's own, a member's read, the engine's), or past MAX_RETURN_NODES. The language's error made
   * by `new Error(…)` throws nothing. Undefined for a name that is no catch clause's.
   */
  const thrownNodes = (definition: Definition, ctx: Readers): { nodes: AnyNode[]; other: boolean } | undefined => {
    const clause = definition.node;
    const guarded = parentsOf(ctx.program).get(clause);
    if (clause.type !== "CatchClause" || guarded?.type !== "TryStatement" || clause.param !== definition.target) return undefined;
    const outer = { throwStack, throwLow, throwPending };
    [throwStack, throwLow, throwPending] = [new Map(), Infinity, []];
    try {
      return throwsIn(guarded.block, ctx);
    } finally {
      ({ throwStack, throwLow, throwPending } = outer);
    }
  };
  /**
   * What code throws (thrownNodes): each `throw`'s value in it and in the script's own functions it calls, `other` where it
   * may throw another's value, past MAX_RETURN_NODES nodes of one body, or past calls MAX_SPELL_DEPTH deep (fail closed).
   * Each function is read once, its callees with it (review round 1's finding 7: k catches of one chain read it once);
   * the functions of a cycle each throw what all of them throw, given to each once the first of them is read.
   */
  type Throws = { nodes: AnyNode[]; other: boolean };
  const functionThrows = new Map<AnyNode, Throws>();
  /** The functions being read, by depth; the least depth a call inside the one read now goes back to; a cycle's members read. */
  let throwStack = new Map<AnyNode, number>();
  let throwLow = Infinity;
  let throwPending: AnyNode[] = [];
  const throwsIn = (start: AnyNode, ctx: Readers): Throws => {
    const nodes: AnyNode[] = [];
    let other = false;
    const left: AnyNode[] = [start];
    for (let count = 0; left.length > 0 && !other; count++) {
      const next = left.pop()!;
      if (count > MAX_RETURN_NODES) other = true;
      else if (
        (next.type === "NewExpression" || next.type === "CallExpression") &&
        everyPath(unwrap(next.callee), ctx, (path) => ERROR_CONSTRUCTORS.has(path))
      ) {
        // The language's error made: no throw of its own.
      } else if (next.type === "CallExpression" || next.type === "NewExpression") {
        const own = functionsOf(next.callee, ctx);
        if (own.fns.length === 0 || untold(own) || own.unfollowed) other = true;
        else
          for (const fn of own.fns) {
            if (!isFunction(fn)) continue;
            const inner = throwsOfFunction(fn, ctx);
            nodes.push(...inner.nodes);
            if (inner.other) other = true;
          }
      } else if (THROWING.has(next.type)) other = true;
      else if (next.type === "ThrowStatement") nodes.push(next.argument);
      for (const child of childrenOf(next)) if (!isFunction(child.node)) left.push(child.node);
    }
    return { nodes: nodes.slice(0, MAX_ITEMS), other: other || nodes.length > MAX_ITEMS };
  };
  const throwsOfFunction = (fn: AnyNode & { body: AnyNode }, ctx: Readers): Throws => {
    const known = functionThrows.get(fn);
    if (known) return known;
    const back = throwStack.get(fn);
    if (back !== undefined) {
      throwLow = Math.min(throwLow, back);
      return { nodes: [], other: false };
    }
    if (throwStack.size >= MAX_SPELL_DEPTH) return { nodes: [], other: true };
    const depth = throwStack.size;
    const [outerLow, pendingFrom] = [throwLow, throwPending.length];
    throwStack.set(fn, depth);
    throwLow = Infinity;
    let answer: Throws;
    try {
      answer = throwsIn(fn.body, ctx);
    } finally {
      throwStack.delete(fn);
    }
    if (throwLow < depth) {
      // On a cycle with a function read below it: what the first of the cycle throws, once it is read.
      throwPending.push(fn);
      throwLow = Math.min(outerLow, throwLow);
    } else {
      functionThrows.set(fn, answer);
      for (const member of throwPending.splice(pendingFrom)) functionThrows.set(member, answer);
      throwLow = outerLow;
    }
    return answer;
  };
  /**
   * The messages of the language's errors a value may be (FIX-292): each `new Error(text)` it is made by (or a call of
   * the constructor), through a variable's writes and a caught value's throws; undefined where it may be another value.
   */
  const errorMessages = (node: AnyNode, ctx: Readers): SpelledName[] | undefined =>
    errorsMade(node, ctx, 0)?.map(({ arguments: [first] }) =>
      first === undefined ? EMPTY_TEXT : first.type === "SpreadElement" ? tell() : readOf(first, ctx),
    );
  /** The calls that make the errors a value may be, each once (errorMessages). */
  const errorsMemo = new Map<AnyNode, Array<Asked<Array<NewExpression | CallExpression> | undefined> | undefined>>();
  const errorsMade = (node: AnyNode, ctx: Readers, depth: number): Array<NewExpression | CallExpression> | undefined => {
    if (depth > MAX_DATA_STEPS) return undefined;
    const at = unwrap(node);
    return askedOnce(errorsMemo, at, depth, () => errorsFresh(at, ctx, depth));
  };
  const errorsFresh = (at: AnyNode, ctx: Readers, depth: number): Array<NewExpression | CallExpression> | undefined => {
    if ((at.type === "NewExpression" || at.type === "CallExpression") && everyPath(unwrap(at.callee), ctx, (path) => ERROR_CONSTRUCTORS.has(path))) return [at];
    const binding = at.type === "Identifier" && !insideWith(at) ? ctx.scopes.resolve(at) : undefined;
    if (!binding || binding.definitions.length === 0) return undefined;
    const out = new Set<NewExpression | CallExpression>();
    for (const d of binding.definitions) {
      const values =
        (d.kind === "init" || d.kind === "assign") && d.value && (d.operator ?? "=") === "="
          ? [d.value]
          : d.kind === "catch"
            ? (() => {
                const thrown = thrownNodes(d, ctx);
                return thrown && !thrown.other ? thrown.nodes : undefined;
              })()
            : undefined;
      if (!values) return undefined;
      for (const value of values) {
        const inner = errorsMade(value, ctx, depth + 1);
        if (!inner) return undefined;
        for (const made of inner) out.add(made);
      }
    }
    return [...out];
  };
  /** The steps from a pattern to a name in it: an array pattern's index, an object pattern's key; undefined past a rest, a default or a computed key. */
  const patternPath = (pattern: AnyNode, target: Identifier): Array<number | string> | undefined => {
    if (pattern === target) return [];
    if (pattern.type === "ArrayPattern") {
      for (let i = 0; i < pattern.elements.length; i++) {
        const element = pattern.elements[i];
        const inner = element ? patternPath(element, target) : undefined;
        if (inner) return [i, ...inner];
      }
      return undefined;
    }
    if (pattern.type === "ObjectPattern") {
      for (const property of pattern.properties) {
        if (property.type !== "Property" || property.computed) continue;
        const key = property.key.type === "Identifier" ? property.key.name : property.key.type === "Literal" ? String(property.key.value) : undefined;
        const inner = key === undefined ? undefined : patternPath(property.value, target);
        if (inner) return [key!, ...inner];
      }
    }
    return undefined;
  };
  /** A name a destructuring declaration or assignment writes (`var [a, b] = parts`): the part of its value, where the reader reads it. */
  const patternRead = (definition: Definition, ctx: Readers): SpelledName => {
    const write = definition.node;
    const [pattern, value] =
      write.type === "VariableDeclarator" ? [write.id, write.init] : write.type === "AssignmentExpression" ? [write.left, write.right] : [undefined, undefined];
    const path = pattern && value ? patternPath(pattern, definition.target) : undefined;
    if (!path) return tell();
    // A name deeper in the pattern: the values at its path, by the objects and lists the value holds (review round 8).
    if (path.length !== 1) return pathRead(value!, path, ctx);
    const [step] = path;
    if (typeof step === "number") {
      const list = listOf(value!, ctx);
      if (!list) return tell();
      return list.items && step < list.items.length ? list.items[step]! : list.any;
    }
    return objectOf(value!, ctx)?.values ?? tell();
  };
  /** The values at a pattern's path off a value, by the nodes of the objects and lists it holds; besides, as the sources say. */
  const pathRead = (value: AnyNode, path: ReadonlyArray<number | string>, ctx: Readers): SpelledName => {
    let nodes: AnyNode[] = [value];
    const flags = noSources();
    for (const step of path) {
      const next: AnyNode[] = [];
      for (const node of nodes) {
        const inner = typeof step === "number" ? elementNodesOf(node, ctx, 0) : membersOf(node, [step], ctx, 0);
        next.push(...inner.nodes);
        flags.other ||= inner.other;
        flags.unfollowed ||= inner.unfollowed;
      }
      nodes = next.slice(0, MAX_ITEMS);
    }
    const out = [...nodes.map((node) => readOf(node, ctx)), ...(flags.other ? [tell()] : []), ...(flags.unfollowed ? [OWN_PART] : [])];
    return out.length === 0 ? UNDEFINED_TEXT : choiceOf(out);
  };
  /** A loop's variable: each element of what `for…of` iterates (a part of one, for a destructured head), each key of what `for…in` does. */
  const iterateRead = (definition: Definition, ctx: Readers): SpelledName => {
    const loop = definition.node;
    if (loop.type !== "ForOfStatement" && loop.type !== "ForInStatement") return tell();
    const head = loop.left.type === "VariableDeclaration" ? loop.left.declarations[0]?.id : loop.left;
    const path = head ? patternPath(head, definition.target) : undefined;
    if (path === undefined) return tell();
    if (loop.type === "ForInStatement") return path.length === 0 ? keysOf(loop.right, ctx) : tell();
    const elements = elementsOf(loop.right, ctx);
    if (path.length === 0) return elements.any;
    if (path.length === 1 && elements.pairs && (path[0] === 0 || path[0] === 1)) return path[0] === 0 ? elements.pairs.key : elements.pairs.value;
    return tell();
  };
  /**
   * The holder of a callback: the call it is an argument of, its position, the method's name and its receiver (the
   * list `Array.from` copies, for its mapping); undefined for a function that is no argument of a method's call.
   */
  const callbackHolder = (fn: AnyNode, ctx: Readers): { call: CallExpression; position: number; name: string; receiver: AnyNode } | undefined => {
    const parents = parentsOf(ctx.program);
    let child: AnyNode = fn;
    let holder = parents.get(fn);
    while (holder?.type === "ParenthesizedExpression") [child, holder] = [holder, parents.get(holder)];
    if (holder?.type !== "CallExpression") return undefined;
    const position = holder.arguments.indexOf(child as (typeof holder.arguments)[number]);
    if (position < 0) return undefined;
    const callee = unwrap(holder.callee);
    if (everyPath(callee, ctx, (path) => path === "Array.from")) {
      const source = holder.arguments[0];
      return source === undefined || source.type === "SpreadElement" ? undefined : { call: holder, position, name: "Array.from", receiver: source };
    }
    if (callee.type !== "MemberExpression") return undefined;
    const name = nameOf(callee, ctx);
    return name === undefined ? undefined : { call: holder, position, name, receiver: callee.object };
  };
  /**
   * A parameter (FIX-152 round 8, the lead's ruling (A)): a callback's gets an element, an index, the array, of the list
   * it is called over (an array callback's, every one of ELEMENT_CALLBACKS, `sort`'s, `Array.from`'s mapping), `reduce`'s
   * and `reduceRight`'s sum, a replacer's match, a `Map`'s `forEach` its values and keys; the script's own function's
   * gets what each call gives it (ownCallValue), and its default where a call may give none; a name inside a parameter's
   * pattern (`function ([k, v])`), an entry's key or value where the list's entries are pairs, else any sequence of the
   * texts the parameter's value is made of. A rest parameter, and one of a function code the analyzer does not see
   * calls, is one the reader cannot tell.
   */
  const paramRead = (definition: Definition, ctx: Readers): SpelledName => {
    const fn = definition.node;
    if (!isFunction(fn)) return tell();
    let index = -1;
    let path: Array<number | string> | undefined;
    let fallback: AnyNode | undefined;
    for (let i = 0; i < fn.params.length && index < 0; i++) {
      const param = fn.params[i]!;
      if (param.type === "RestElement") {
        if (patternPath(param.argument, definition.target)) return tell();
        continue;
      }
      const left = param.type === "AssignmentPattern" ? param.left : param;
      path = patternPath(left, definition.target);
      if (path) {
        index = i;
        if (param.type === "AssignmentPattern") fallback = param.right;
      }
    }
    if (index < 0 || !path) return tell();
    // A callback of the language's method (where it stands, or a variable that holds it handed to such methods only):
    // what the method gives it; the script's own function's, what each of its calls gives it (review round 8).
    const holders = callbackHoldersOf(fn, ctx);
    let value: { name: SpelledName; pairs?: TextList["pairs"] } =
      holders.length > 0
        ? holders.length === 1
          ? paramValue(holders[0]!, index, ctx)
          : { name: choiceOf(holders.map((holder) => paramValue(holder, index, ctx).name)) }
        : { name: ownCallValue(fn, index, fallback !== undefined, ctx) };
    if (fallback !== undefined) value = { name: choiceOf([value.name, readOf(fallback, ctx)]) };
    if (path.length === 0) return value.name;
    if (path.length === 1 && value.pairs && (path[0] === 0 || path[0] === 1)) return path[0] === 0 ? value.pairs.key : value.pairs.value;
    // A member of an object the reader does not follow to its literal: one it cannot tell (a literal that holds a name
    // is a container the form reads where it stands).
    if (typeof path[0] === "string" && objectish(value.name)) return tell();
    // A part of the value, as an element of a list it holds is: any sequence of the texts it is made of (a character of
    // a text element is not spelled).
    return splitFragments(value.name, []) ?? derivedOf([value.name]);
  };
  /**
   * The language's methods a function is a callback of (review round 8): the one it stands in, or, for a function a
   * variable holds, the one each use of the variable stands in, where every use is such an argument. None where the
   * function is the script's own one's (its calls give its parameters) or is used another way.
   */
  const callbackHoldersOf = (fn: AnyNode, ctx: Readers): Array<NonNullable<ReturnType<typeof callbackHolder>>> => {
    const holder = callbackHolder(fn, ctx);
    if (holder) return languageCallback(holder) ? [holder] : [];
    const parents = parentsOf(ctx.program);
    let [child, parent] = [fn, parents.get(fn)];
    while (parent?.type === "ParenthesizedExpression") [child, parent] = [parent, parents.get(parent)];
    const id =
      parent?.type === "VariableDeclarator" && parent.init === child && parent.id.type === "Identifier"
        ? parent.id
        : fn.type === "FunctionDeclaration"
          ? (fn.id ?? undefined)
          : undefined;
    const binding = id ? ctx.scopes.resolve(id) : undefined;
    if (!binding || binding.definitions.length !== 1) return [];
    const out: Array<NonNullable<ReturnType<typeof callbackHolder>>> = [];
    for (const reference of binding.references) {
      if (reference === id) continue;
      const use = callbackHolder(reference, ctx);
      if (!use || !languageCallback(use)) return [];
      out.push(use);
    }
    return out;
  };
  /** What a callback's parameter at `index` gets from its holder (see paramRead), and the pairs of a list of entries. */
  const paramValue = (
    holder: NonNullable<ReturnType<typeof callbackHolder>>,
    index: number,
    ctx: Readers,
  ): { name: SpelledName; pairs?: TextList["pairs"] } => {
    const { call, position, name, receiver } = holder;
    const element = (): { name: SpelledName; pairs?: TextList["pairs"] } => {
      const list = elementsOf(receiver, ctx);
      return { name: list.any, ...(list.pairs ? { pairs: list.pairs } : {}) };
    };
    const cannot = (): { name: SpelledName } => ({ name: tell() });
    if ((name === "replace" || name === "replaceAll") && position === 1) {
      const pattern = call.arguments[0];
      return pattern === undefined || pattern.type === "SpreadElement" ? cannot() : { name: derived([receiver, pattern], ctx) };
    }
    if (name === "Array.from") return position !== 1 ? cannot() : index === 0 ? element() : index === 1 ? { name: NUMBER_TEXT } : cannot();
    if (position !== 0) return cannot();
    // A promise's `then`: what it settles to (review round 8).
    if (name === "then") return index === 0 ? { name: settledOf(receiver, ctx) } : cannot();
    if (name === "reduce" || name === "reduceRight") {
      if (index === 0) return { name: sumOf(call, ctx) };
      return index === 1 ? element() : index === 2 ? { name: NUMBER_TEXT } : index === 3 ? { name: readOf(receiver, ctx) } : cannot();
    }
    if (name === "sort") return index <= 1 ? element() : cannot();
    // A `Map`'s `forEach` gives each value, then its key.
    const map = name === "forEach" ? objectOf(receiver, ctx) : undefined;
    if (map?.map) return index === 0 ? { name: map.values } : index === 1 ? { name: map.keys } : index === 2 ? { name: OBJECT_TEXT } : cannot();
    if (!ELEMENT_CALLBACKS.has(name)) return cannot();
    return index === 0 ? element() : index === 1 ? { name: NUMBER_TEXT } : index === 2 ? { name: readOf(receiver, ctx) } : cannot();
  };
  /**
   * What the script's own function's parameter at `index` gets (FIX-152 round 8, the lead's ruling (A)): each call's
   * argument there, where every call is the script's (a call of its name, of the function where it stands, of an own
   * object's method, by `.call` or `.apply`); `undefined` where a call gives none (and the function has no default
   * there). Where the function goes elsewhere (handed on, stored, returned), code the reader does not follow may call
   * it: one the reader cannot tell besides.
   */
  const ownCallValue = (fn: AnyNode, index: number, defaulted: boolean, ctx: Readers): SpelledName => {
    const sites = callSitesOf(fn, ctx);
    const out: SpelledName[] = [];
    for (const { call, offset, apply, bound } of sites.calls) {
      // An argument a `bind` gave it first (review round 8).
      if (index < bound.length) {
        out.push(readOf(bound[index]!, ctx));
        continue;
      }
      const position = index - bound.length;
      const args = call.arguments;
      if (apply) {
        const given = args[1];
        const list = given === undefined || given.type === "SpreadElement" ? undefined : listOf(given, ctx);
        out.push(!list ? tell() : list.items ? (list.items[position] ?? (defaulted ? EMPTY_TEXT : UNDEFINED_TEXT)) : choiceOf([list.any, UNDEFINED_TEXT]));
        continue;
      }
      const at = position + offset;
      if (args.slice(0, at + 1).some((a) => a.type === "SpreadElement")) out.push(spreadArgument(args, at, defaulted, ctx));
      else if (at < args.length) out.push(readOf(args[at]!, ctx));
      else if (!defaulted) out.push(UNDEFINED_TEXT);
    }
    if (sites.escaped) out.push(tell());
    return out.length === 0 ? (defaulted ? EMPTY_TEXT : tell()) : choiceOf(out);
  };
  /**
   * The argument at a position of a call with a spread before it (review round 8): a spread list's items stand in its
   * place; past a spread of a list the reader does not count, any of its elements, or a later argument, or none.
   */
  const spreadArgument = (args: CallExpression["arguments"], at: number, defaulted: boolean, ctx: Readers): SpelledName => {
    let index = 0;
    const loose: SpelledName[] = [];
    for (const arg of args) {
      if (arg.type !== "SpreadElement") {
        if (loose.length > 0) loose.push(readOf(arg, ctx));
        else if (index === at) return readOf(arg, ctx);
        index++;
        continue;
      }
      const list = listOf(arg.argument, ctx);
      if (list?.items && loose.length === 0) {
        if (at < index + list.items.length) return list.items[at - index]!;
        index += list.items.length;
      } else loose.push(list ? list.any : derived([arg.argument], ctx));
    }
    if (loose.length > 0) return choiceOf([...loose, defaulted ? EMPTY_TEXT : UNDEFINED_TEXT]);
    return defaulted ? EMPTY_TEXT : UNDEFINED_TEXT;
  };
  /**
   * The calls of the script's own function (FIX-152 round 8; review round 8: each route to it below is read as a direct
   * call is): of its name (a declaration's, a variable's it is the one value of), of the function where it stands (an
   * IIFE), of an own object's method by its name, each also by `.call` (its arguments one later) or `.apply` (a list of
   * them); of a function `bind` makes of it (the arguments it binds first); of what a call of the script's own function
   * that returns it gives; of a parameter of the script's own function it is handed to. `escaped` where it is used any
   * other way: code the reader does not follow may call it.
   */
  type CallSite = { call: CallExpression | NewExpression; offset: number; apply: boolean; bound: readonly AnyNode[] };
  type CallSites = { calls: CallSite[]; escaped: boolean };
  const callSites = new Map<AnyNode, CallSites>();
  const callSitesOf = (fn: AnyNode, ctx: Readers): CallSites => {
    const known = callSites.get(fn);
    if (known) return takenNow(known, ({ calls, escaped }) => `${calls.length},${escaped}`);
    const out: CallSites = { calls: [], escaped: false };
    callSites.set(fn, out);
    return whileOpen(out, () => callSitesFresh(fn, out, ctx));
  };
  const callSitesFresh = (fn: AnyNode, out: CallSites, ctx: Readers): CallSites => {
    const parents = parentsOf(ctx.program);
    const outer = (node: AnyNode): [AnyNode, AnyNode | undefined] => {
      let child = node;
      let parent = parents.get(node);
      while (parent?.type === "ParenthesizedExpression") [child, parent] = [parent, parents.get(parent)];
      return [child, parent];
    };
    // The expressions whose value is the function, each a use, with the arguments a `bind` gave it first.
    const uses: Array<[AnyNode, readonly AnyNode[]]> = [];
    const seen = new Set<AnyNode>();
    const use = (node: AnyNode, bound: readonly AnyNode[]): void => {
      if (seen.has(node)) return;
      if (seen.size >= MAX_USES) {
        out.escaped = true;
        return;
      }
      seen.add(node);
      uses.push([node, bound]);
    };
    const bindingUses = (id: Identifier, bound: readonly AnyNode[]): void => {
      const binding = ctx.scopes.resolve(id);
      if (!binding || binding.kind === "implicit") {
        out.escaped = true;
        return;
      }
      const writes = new Set<AnyNode>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
      for (const reference of binding.references) if (!writes.has(reference)) use(reference, bound);
    };
    if (fn.type === "FunctionDeclaration" && fn.id) bindingUses(fn.id, []);
    else {
      const [child, parent] = outer(fn);
      if (parent?.type === "Property" && parent.value === child && !parent.computed) {
        // An own object's method: each read of it by its name, off a variable that holds the object alone.
        const object = parents.get(parent);
        const [holder, around] = object ? outer(object) : [undefined, undefined];
        const key = parent.key.type === "Identifier" ? parent.key.name : parent.key.type === "Literal" ? String(parent.key.value) : undefined;
        if (key !== undefined && holder && around?.type === "VariableDeclarator" && around.init === holder && around.id.type === "Identifier") {
          const binding = ctx.scopes.resolve(around.id);
          // The object's variable, and each parameter of the script's own function it is handed to (FIX-292).
          const holders: Binding[] = binding ? [binding] : [];
          for (let h = 0; h < holders.length && h < MAX_USES; h++) {
            const holding = holders[h]!;
            const writes = new Set<AnyNode>([...holding.declarations, ...holding.definitions.map((d) => d.target)]);
            for (const reference of holding.references) {
              if (writes.has(reference)) continue;
              const [self, member] = outer(reference);
              if (member?.type === "MemberExpression" && member.object === self && nameOf(member, ctx) === key) use(member, []);
              else if (member?.type === "MemberExpression" && member.object === self && nameOf(member, ctx) !== undefined) continue;
              else if (member?.type === "CallExpression" && member.callee !== self && h < MAX_FUNCTION_STEPS) {
                const index = member.arguments.indexOf(self as (typeof member.arguments)[number]);
                const own = functionsOf(member.callee, ctx);
                if (
                  index < 0 ||
                  untold(own) ||
                  own.unfollowed ||
                  own.fns.length === 0 ||
                  member.arguments.slice(0, index).some((a) => a.type === "SpreadElement")
                ) {
                  out.escaped = true;
                  continue;
                }
                for (const receiver of own.fns) {
                  const param = isFunction(receiver) && !readsArguments(receiver) ? receiver.params[index] : undefined;
                  const next = param?.type === "Identifier" ? ctx.scopes.resolve(param) : undefined;
                  if (next && next.kind === "param") {
                    if (!holders.includes(next)) holders.push(next);
                  } else if (param !== undefined || (isFunction(receiver) && readsArguments(receiver))) out.escaped = true;
                }
              } else out.escaped = true;
            }
          }
          if (!binding) out.escaped = true;
        } else out.escaped = true;
      } else use(fn, []);
    }
    for (let i = 0; i < uses.length; i++) {
      const [node, bound] = uses[i]!;
      const [self, parent] = outer(node);
      if ((parent?.type === "CallExpression" || parent?.type === "NewExpression") && parent.callee === self) {
        out.calls.push({ call: parent, offset: 0, apply: false, bound });
        continue;
      }
      if (parent?.type === "MemberExpression" && parent.object === self) {
        const method = nameOf(parent, ctx);
        const [member, call] = outer(parent);
        if ((method === "call" || method === "apply") && call?.type === "CallExpression" && call.callee === member) {
          out.calls.push({ call, offset: 1, apply: method === "apply", bound });
          continue;
        }
        // A function `bind` makes of it: its uses, with the arguments it binds first.
        if (method === "bind" && call?.type === "CallExpression" && call.callee === member && call.arguments.every((a) => a.type !== "SpreadElement")) {
          use(call, [...bound, ...call.arguments.slice(1)]);
          continue;
        }
        // Another member of it (its `prototype`, `name`, `length`), read or written, calls it not, nor hands it on (FIX-292).
        if (method !== undefined && method !== "call" && method !== "apply" && method !== "bind") continue;
      }
      // Stored in a variable: the variable's uses (and the assignment's own value).
      if (parent?.type === "VariableDeclarator" && parent.init === self && parent.id.type === "Identifier") {
        bindingUses(parent.id, bound);
        continue;
      }
      if (parent?.type === "AssignmentExpression" && parent.right === self && parent.operator === "=" && parent.left.type === "Identifier") {
        bindingUses(parent.left, bound);
        use(parent, bound);
        continue;
      }
      // Returned by the script's own function: what each call of that function gives.
      const returner =
        parent?.type === "ReturnStatement"
          ? enclosingFunction(parent, parents)
          : parent?.type === "ArrowFunctionExpression" && parent.body === self
            ? parent
            : undefined;
      if (returner && !(returner as { async?: boolean }).async && !(returner as { generator?: boolean }).generator) {
        const sites = callSitesOf(returner, ctx);
        if (sites.escaped) out.escaped = true;
        for (const site of sites.calls) use(site.call, bound);
        continue;
      }
      // Handed to the script's own function: the uses of the parameter it is given to.
      if ((parent?.type === "CallExpression" || parent?.type === "NewExpression") && parent.callee !== self) {
        const position = parent.arguments.indexOf(self as (typeof parent.arguments)[number]);
        const callee = unwrap(parent.callee);
        const run = callee.type === "MemberExpression" && nameOf(callee, ctx) === "call";
        const index = position - (run ? 1 : 0);
        const own = functionsOf(run ? (callee as MemberExpression).object : callee, ctx);
        if (index < 0 || own.fns.length === 0 || untold(own) || own.unfollowed || parent.arguments.slice(0, position).some((a) => a.type === "SpreadElement")) {
          out.escaped = true;
          continue;
        }
        for (const receiver of own.fns) {
          const param = isFunction(receiver) ? receiver.params[index] : undefined;
          if (param?.type === "Identifier") bindingUses(param, bound);
          // A function the receiver reads off its `arguments` by its place (`arguments[0]()`, FIX-292, review round 1's
          // finding 2): each such read is a use of it; another read of `arguments` may be any.
          else if (param === undefined && isFunction(receiver) && readsArguments(receiver)) {
            if (!argumentsUses(receiver, index, (member) => use(member, bound))) out.escaped = true;
          } else out.escaped = true;
        }
        continue;
      }
      // A statement of its own (`f;`) reads it, and so does a test.
      if (parent?.type === "ExpressionStatement" || (parent?.type === "UnaryExpression" && parent.operator === "typeof")) continue;
      out.escaped = true;
    }
    return out;
  };
  /**
   * The questions whose readers call themselves on several parts (FIX-321): a list's elements (elementsOfLeaf), a
   * callee's functions (functionsOf), a held method (heldMethodOf), the errors a value may be (errorsMade),
   * whether its `length` is a number (lengthOwner) and its methods the language's (languageReceiver). A member written from itself
   * (`o.r = o.r || {}`, n times) asks each of its n values, and each value asks the member again: read afresh, that is
   * n to the power of the steps followed. So each is answered once for its node and its depth, which its bound counts
   * (MAX_FUNCTION_STEPS, MAX_DATA_STEPS): an answer never depends on the way the question was reached, and a cycle ends
   * at the bound, unfollowed, as before.
   *
   * An answer may stand on a reading that is not whole yet (the objects of a value that are being read, a variable's
   * functions). Such an answer is not kept as the question's: it is kept with what it took (`took`), each reading as it
   * was then, and given again only while each is still the same; one that has grown since makes the question read again.
   *
   * No script is known whose verdict shows five of the guards below: `pass(known.took)`, an answer that is `lost` not
   * kept, `lost` handed to the outer question, `loses()` in keyRead, and the "it grew" check. They stay as the side
   * that reads again.
   */
  type Took = Map<object, { was: unknown; now: () => unknown }>;
  type Asked<T> = { answer: T; took: Took | undefined };
  /** What each question being answered took of readings not whole yet, innermost last; `lost` where one cannot be compared. */
  const asking: Array<{ took: Took | undefined; lost: boolean }> = [];
  /** The question being answered took a reading that is not whole: `now` gives its state, for a later one to compare. */
  const takes = (reading: object, now: () => unknown): void => {
    const top = asking[asking.length - 1];
    if (top) takeInto(top, reading, now(), now);
  };
  /** The question being answered took a reading that is not whole and has no state to compare: its answer is not kept. */
  const loses = (): void => {
    const top = asking[asking.length - 1];
    if (top) top.lost = true;
  };
  /** The memos' answers that are being read: another reader may take one before it is whole. */
  const openAnswers = new Set<object>();
  const whileOpen = <T>(answer: object, read: () => T): T => {
    openAnswers.add(answer);
    try {
      return read();
    } finally {
      openAnswers.delete(answer);
    }
  };
  /** A memo's answer, taken as it is now where it is still being read: `state` tells whether it has grown since. */
  const takenNow = <T extends object>(answer: T, state: (answer: T) => string): T => {
    if (openAnswers.has(answer)) takes(answer, () => state(answer));
    return answer;
  };
  const takeInto = (top: { took: Took | undefined; lost: boolean }, reading: object, was: unknown, now: () => unknown): void => {
    const before = (top.took ??= new Map()).get(reading);
    if (!before) top.took.set(reading, { was, now });
    // It grew while the question was answered: no one state of it gives this answer.
    else if (before.was !== was) top.lost = true;
  };
  const askedOnce = <K, T>(memo: Map<K, Array<Asked<T> | undefined>>, key: K, depth: number, read: () => T): T => {
    let answers = memo.get(key);
    if (!answers) memo.set(key, (answers = []));
    const outer = asking[asking.length - 1];
    const pass = (took: Took | undefined): void => {
      if (outer && took) for (const [reading, { was, now }] of took) takeInto(outer, reading, was, now);
    };
    const known = answers[depth];
    if (known && (!known.took || [...known.took.values()].every(({ was, now }) => was === now()))) {
      pass(known.took);
      return known.answer;
    }
    const self: (typeof asking)[number] = { took: undefined, lost: false };
    asking.push(self);
    let answer: T;
    try {
      answer = read();
    } finally {
      asking.pop();
    }
    if (self.lost && outer) outer.lost = true;
    if (!self.lost) answers[depth] = { answer, took: self.took };
    pass(self.took);
    return answer;
  };
  /** A list of nodes as one key: the same nodes in the same order give the same one. */
  const nodeNumbers = new Map<AnyNode, number>();
  const nodesKey = (nodes: readonly AnyNode[]): string => {
    let key = "";
    for (const node of nodes) {
      let number = nodeNumbers.get(node);
      if (number === undefined) nodeNumbers.set(node, (number = nodeNumbers.size));
      key += `${number},`;
    }
    return key;
  };
  /**
   * The script's own functions a callee may be (FIX-152 round 8, the lead's ruling (A); review round 8: each route to
   * the script's own code below is read as a direct call is): a function where it stands, a declared one by its name, a
   * variable's whose writes give one, an own object's method by its name, a class's static method, an own
   * constructor's object's method; a function `bind` makes of one; what the script's own function returns (a function
   * returned by another, a closure); a parameter's, what each call of its function gives it there, and an array
   * callback's, each function of the list it is called over. `other` where code the reader does not see may give it
   * (a parameter of a function such code may call, a name inside `with`, a caught value, a name other code may set,
   * what such code gives): the reader cannot tell it; `unfollowed` where the script's own code gives it in a way the
   * reader does not follow: the script's own text it cannot spell.
   */
  /**
   * The functions a callee may be: the script's own (`fns`); `other` where it may be another the reader cannot tell;
   * `missing` where it may be a member no object of the script's holds, known whole (FIX-292): only a prototype gives
   * one, the language's (read by its name) or one code the analyzer does not see writes; `unfollowed` where it may be the
   * script's own the reader does not follow.
   */
  type Functions = { fns: AnyNode[]; other: boolean; unfollowed: boolean; missing?: boolean };
  /** Whether a callee may be a function the reader cannot tell, a missing member's included (see Functions). */
  const untold = (own: Functions): boolean => own.other || own.missing === true;
  const functionsMemo = new Map<AnyNode, Array<Asked<Functions> | undefined>>();
  const functionsOf = (callee: AnyNode, ctx: Readers, depth = 0): Functions => {
    if (depth > MAX_FUNCTION_STEPS) return { fns: [], other: false, unfollowed: true };
    const at = unwrap(callee);
    return askedOnce(functionsMemo, at, depth, () => functionsFresh(at, ctx, depth));
  };
  /** Adds the functions another part of a callee may be, each once. */
  const addFunctions = (into: Functions, from: Functions): void => {
    for (const fn of from.fns) if (!into.fns.includes(fn)) into.fns.push(fn);
    into.other ||= from.other;
    into.unfollowed ||= from.unfollowed;
    if (from.missing) into.missing = true;
  };
  /** The functions any of the nodes may be (functionsOf), read once for the same nodes. */
  const functionsOfAllMemo = new Map<string, Array<Asked<Functions> | undefined>>();
  const functionsOfAll = (nodes: readonly AnyNode[], ctx: Readers, depth: number): Functions =>
    askedOnce(functionsOfAllMemo, nodesKey(nodes), depth, () => {
      const out: Functions = { fns: [], other: false, unfollowed: false };
      for (const node of new Set(nodes)) addFunctions(out, functionsOf(node, ctx, depth));
      return out;
    });
  const functionsFresh = (callee: AnyNode, ctx: Readers, depth: number): Functions => {
    const out: Functions = { fns: [], other: false, unfollowed: false };
    const leaves = candidatesOf(callee);
    if (leaves === undefined) return { fns: [], other: false, unfollowed: true };
    const add = (inner: Functions): void => addFunctions(out, inner);
    for (const leaf of leaves) {
      if (isFunction(leaf)) add({ fns: [leaf], other: false, unfollowed: false });
      else if (leaf.type === "Identifier") {
        const binding = ctx.scopes.resolve(leaf);
        if (insideWith(leaf)) out.other = true;
        if (!binding || binding.kind === "catch" || binding.kind === "implicit") out.other = true;
        else if (binding.kind === "param") add(paramFunctions(binding, ctx, depth));
        else add(bindingFunctions(binding, ctx, depth));
      } else if (leaf.type === "MemberExpression") add(memberFunctions(leaf, ctx, depth));
      else if (leaf.type === "CallExpression") add(calledFunctions(leaf, ctx, depth));
      // Calling a value of the language's or an object throws (it gives nothing); `this`, a module, another's value.
      else if (!LANGUAGE_VALUES.has(leaf.type) && leaf.type !== "ObjectExpression") out.other = true;
    }
    return out;
  };
  /** A member's functions: an own object's, a class's static one, an own constructor's object's (see functionsOf). */
  const memberFunctions = (leaf: MemberExpression, ctx: Readers, depth: number): Functions => {
    const out: Functions = { fns: [], other: false, unfollowed: false };
    if (nameOf(leaf, ctx) === undefined && !leaf.computed) return { ...out, other: true };
    const members = memberNodesOf(leaf, ctx, depth + 1);
    addFunctions(out, functionsOfAll(members.nodes, ctx, depth + 1));
    out.other ||= members.other;
    out.unfollowed ||= members.unfollowed;
    // A member no object of the script's holds: the language's (a prototype's), or code's the reader does not see; one
    // of objects the reader knows whole, a prototype's alone (FIX-292).
    if (members.nodes.length === 0 && !members.unfollowed) {
      if (members.other || leaf.computed || !knownWhole(leaf.object, ctx) || protoWritten(leaf.object, ctx)) out.other = true;
      else out.missing = true;
    }
    return out;
  };
  /** The functions a call gives: a function `bind` makes of one, what the script's own function returns (see functionsOf). */
  const calledFunctions = (call: CallExpression, ctx: Readers, depth: number): Functions => {
    const callee = unwrap(call.callee);
    const method = callee.type === "MemberExpression" ? nameOf(callee, ctx) : undefined;
    if (method === "bind") return functionsOf((callee as MemberExpression).object, ctx, depth + 1);
    const own = functionsOf(method === "call" || method === "apply" ? (callee as MemberExpression).object : callee, ctx, depth + 1);
    const out: Functions = { fns: [], other: own.other, unfollowed: own.unfollowed, missing: own.missing };
    for (const fn of own.fns) addFunctions(out, returnedFunctions(fn, ctx, depth + 1));
    return out;
  };
  /** The functions the script's own function returns: each `return`'s; none of an async function or a generator (their values are objects). */
  const returnedFunctions = (fn: AnyNode, ctx: Readers, depth: number): Functions => {
    const out: Functions = { fns: [], other: false, unfollowed: false };
    if (!isFunction(fn) || fn.async || fn.generator) return out;
    const add = (value: AnyNode): void => addFunctions(out, functionsOf(value, ctx, depth + 1));
    if (fn.type === "ArrowFunctionExpression" && fn.expression) {
      add(fn.body);
      return out;
    }
    const left: AnyNode[] = [fn.body];
    for (let count = 0; left.length > 0; count++) {
      if (count > MAX_RETURN_NODES) return { ...out, unfollowed: true };
      const next = left.pop()!;
      if (next.type === "ReturnStatement") {
        if (next.argument) add(next.argument);
        continue;
      }
      for (const child of childrenOf(next)) if (!isFunction(child.node)) left.push(child.node);
    }
    return out;
  };
  /**
   * A parameter's functions: of an array callback, each function of the list it is called over; of the script's own
   * function, what each call gives it there (a `bind`'s argument too) and its default; `other` where code the reader
   * does not see may call the function, or give it the value (see functionsOf).
   */
  const paramFunctions = (binding: Binding, ctx: Readers, depth: number): Functions => {
    const out: Functions = { fns: [], other: false, unfollowed: false };
    const definition = binding.definitions.find((d) => d.kind === "param");
    const fn = definition?.node;
    if (!fn || !isFunction(fn)) return { ...out, other: true };
    const index = fn.params.findIndex((param) => param === definition.target || (param.type === "AssignmentPattern" && param.left === definition.target));
    if (index < 0) return { ...out, other: true };
    const add = (inner: Functions): void => addFunctions(out, inner);
    const param = fn.params[index]!;
    if (param.type === "AssignmentPattern") add(functionsOf(param.right, ctx, depth + 1));
    const holder = callbackHolder(fn, ctx);
    if (holder) {
      // An array callback's element: each function of an array literal it is called over.
      const list = holder.receiver && unwrap(holder.receiver);
      if (holder.position === 0 && index === 0 && ELEMENT_CALLBACKS.has(holder.name) && list?.type === "ArrayExpression") {
        for (const element of list.elements) {
          if (element === null) continue;
          if (element.type === "SpreadElement") out.other = true;
          else add(functionsOf(element, ctx, depth + 1));
        }
      } else out.other = true;
      return out;
    }
    const sites = callSitesOf(fn, ctx);
    if (sites.escaped) out.other = true;
    for (const { call, offset, apply, bound } of sites.calls) {
      const args = call.arguments;
      if (index < bound.length) {
        add(functionsOf(bound[index]!, ctx, depth + 1));
        continue;
      }
      const at = index - bound.length + offset;
      if (apply) {
        const given = args[1] === undefined ? undefined : unwrap(args[1]);
        if (given?.type !== "ArrayExpression") out.other = true;
        else {
          const element = given.elements[index - bound.length];
          if (element && element.type !== "SpreadElement") add(functionsOf(element, ctx, depth + 1));
          else if (element) out.other = true;
        }
        continue;
      }
      if (args.slice(0, at + 1).some((a) => a.type === "SpreadElement")) out.other = true;
      else if (at < args.length) add(functionsOf(args[at]!, ctx, depth + 1));
    }
    return out;
  };
  /** The script's own functions a variable may hold, each write's (memoised: a variable called often is read once; one read again while it is read adds nothing). */
  const bindingFunctionsMemo = new Map<Binding, Functions | null>();
  const bindingFunctions = (binding: Binding, ctx: Readers, depth: number): Functions => {
    const known = bindingFunctionsMemo.get(binding);
    if (known === null) {
      takes(binding, () => bindingFunctionsMemo.get(binding) === null);
      return { fns: [], other: false, unfollowed: false };
    }
    if (known) return known;
    bindingFunctionsMemo.set(binding, null);
    const out: Functions = { fns: [], other: false, unfollowed: false };
    for (const d of binding.definitions) {
      if (d.kind === "function" && isFunction(d.node)) addFunctions(out, { fns: [d.node], other: false, unfollowed: false });
      else if ((d.kind === "init" || d.kind === "assign") && d.value) {
        const { fns, other, unfollowed } = functionsOf(d.value, ctx, depth + 1);
        addFunctions(out, { fns, other, unfollowed });
      } else out.other = true;
    }
    bindingFunctionsMemo.set(binding, out);
    return out;
  };
  /**
   * The values an object a variable holds keeps under each name: its literals' members (a class's static ones), the
   * members written later (`o.m = …`); `unknown` where a member's name is not known, a write gives no literal, or a use
   * hands the object on (code may write one). Read once for each variable.
   */
  const memberValuesMemo = new Map<Binding, Members>();
  /** What an object's members read so far are (takenNow). */
  const membersState = ({ byName, unknown }: Members): string => {
    let values = 0;
    for (const nodes of byName.values()) values += nodes.length;
    return `${values},${unknown}`;
  };
  const memberValues = (binding: Binding, ctx: Readers): Members => {
    const known = memberValuesMemo.get(binding);
    if (known) return takenNow(known, membersState);
    const out: Members = { byName: new Map(), unknown: false };
    memberValuesMemo.set(binding, out);
    return whileOpen(out, () => memberValuesFresh(binding, out, ctx));
  };
  const memberValuesFresh = (binding: Binding, out: Members, ctx: Readers): Members => {
    const keep = (name: string, value: AnyNode): void => {
      const list = out.byName.get(name);
      if (list) list.push(value);
      else out.byName.set(name, [value]);
    };
    for (const d of binding.definitions) {
      const value = (d.kind === "init" || d.kind === "assign") && d.value ? unwrap(d.value) : d.kind === "class" ? d.node : undefined;
      // An object the script's own constructor makes: its members (review round 8).
      if (value?.type === "NewExpression") {
        const made = instanceOf(value, ctx);
        for (const [name, values] of made.byName) for (const one of values) keep(name, one);
        out.unknown ||= made.unknown;
        continue;
      }
      const members =
        value?.type === "ObjectExpression"
          ? value.properties
          : value?.type === "ClassDeclaration" || value?.type === "ClassExpression"
            ? value.body.body
            : undefined;
      if (!members) {
        out.unknown = true;
        continue;
      }
      for (const member of members) {
        if (member.type !== "Property" && member.type !== "MethodDefinition") {
          out.unknown = true;
          continue;
        }
        if (member.type === "MethodDefinition" && !member.static) continue;
        const key = member.computed
          ? undefined
          : member.key.type === "Identifier"
            ? member.key.name
            : member.key.type === "Literal"
              ? String(member.key.value)
              : undefined;
        if (key === undefined) out.unknown = true;
        else keep(key, member.value as AnyNode);
      }
    }
    const parents = parentsOf(ctx.program);
    const writes = new Set<AnyNode>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
    for (const reference of binding.references) {
      if (writes.has(reference)) continue;
      const member = parents.get(reference);
      if (member?.type !== "MemberExpression" || member.object !== reference) {
        out.unknown = true;
        continue;
      }
      const assign = parents.get(member);
      if (assign?.type === "AssignmentExpression" && assign.left === member) {
        const written = nameOf(member, ctx);
        if (written === undefined) out.unknown = true;
        else keep(written, assign.right);
      }
    }
    return out;
  };
  /**
   * The members of an object the script's own class or function-style constructor makes (review round 8): a class's
   * methods and fields and what its constructor writes on `this`, of the class it extends too; a function's writes on
   * `this` and its prototype's members. `unknown` where another may stand there: a key the reader does not know, `this`
   * used another way (handed on), a prototype given another value, a constructor or a class extended that is not the
   * script's own.
   */
  type Members = { byName: Map<string, AnyNode[]>; unknown: boolean };
  const instanceMemo = new Map<AnyNode, Members>();
  const instanceOf = (made: NewExpression, ctx: Readers): Members => {
    const known = instanceMemo.get(made);
    if (known) return takenNow(known, membersState);
    const out: Members = { byName: new Map(), unknown: false };
    instanceMemo.set(made, out);
    return whileOpen(out, () => instanceFresh(made, out, ctx));
  };
  const instanceFresh = (made: NewExpression, out: Members, ctx: Readers): Members => {
    const ctors = constructorsOf(made.callee, ctx);
    out.unknown = ctors.other;
    for (const ctor of ctors.nodes) {
      const members = constructorMembers(ctor, ctx);
      for (const [name, values] of members.byName) out.byName.set(name, [...(out.byName.get(name) ?? []), ...values]);
      out.unknown ||= members.unknown;
    }
    return out;
  };
  /** The script's own classes and functions a `new` may make an object of; `other` where it may be another's. */
  const constructorsOf = (callee: AnyNode, ctx: Readers): { nodes: AnyNode[]; other: boolean } => {
    const leaf = unwrap(callee);
    const nodes: AnyNode[] = [];
    if (leaf.type === "ClassExpression") nodes.push(leaf);
    else if (leaf.type === "Identifier" && !insideWith(leaf)) {
      for (const d of ctx.scopes.resolve(leaf)?.definitions ?? []) {
        if (d.kind === "class") nodes.push(d.node);
        else if ((d.kind === "init" || d.kind === "assign") && d.value && unwrap(d.value).type === "ClassExpression") nodes.push(unwrap(d.value));
      }
    }
    if (nodes.length > 0) return { nodes, other: false };
    const own = functionsOf(callee, ctx);
    return { nodes: own.fns, other: own.other || own.unfollowed || own.fns.length === 0 };
  };
  const constructorMemo = new Map<AnyNode, Members>();
  const constructorMembers = (ctor: AnyNode, ctx: Readers, depth = 0): Members => {
    const known = constructorMemo.get(ctor);
    if (known) return takenNow(known, membersState);
    const out: Members = { byName: new Map(), unknown: false };
    constructorMemo.set(ctor, out);
    return whileOpen(out, () => constructorFresh(ctor, out, ctx, depth));
  };
  const constructorFresh = (ctor: AnyNode, out: Members, ctx: Readers, depth: number): Members => {
    const keep = (name: string | undefined, value: AnyNode | null | undefined): void => {
      if (name === undefined) out.unknown = true;
      else if (value) out.byName.set(name, [...(out.byName.get(name) ?? []), value]);
    };
    const keyOf = (member: { computed: boolean; key: AnyNode }): string | undefined =>
      member.computed ? undefined : member.key.type === "Identifier" ? member.key.name : member.key.type === "Literal" ? String(member.key.value) : undefined;
    const parents = parentsOf(ctx.program);
    // What a body writes on `this` (an arrow's `this` is its own): each member by its name; any other use hands it on.
    const thisWrites = (body: AnyNode): void => {
      const left: AnyNode[] = [body];
      for (let count = 0; left.length > 0; count++) {
        if (count > MAX_RETURN_NODES) {
          out.unknown = true;
          return;
        }
        const next = left.pop()!;
        if (next.type === "ThisExpression") {
          const member = parents.get(next);
          const assign = member ? parents.get(member) : undefined;
          if (member?.type !== "MemberExpression" || member.object !== next) out.unknown = true;
          else if (assign?.type === "AssignmentExpression" && assign.left === member)
            keep(nameOf(member, ctx), assign.operator === "=" || LOGICAL_ASSIGNMENTS.has(assign.operator) ? assign.right : assign);
          continue;
        }
        for (const child of childrenOf(next)) if (!isFunction(child.node) || child.node.type === "ArrowFunctionExpression") left.push(child.node);
      }
    };
    if (ctor.type === "ClassDeclaration" || ctor.type === "ClassExpression") {
      for (const member of ctor.body.body) {
        if (member.type === "MethodDefinition" && !member.static) {
          if (member.kind === "constructor") thisWrites(member.value.body);
          else keep(keyOf(member as { computed: boolean; key: AnyNode }), member.value);
        } else if (member.type === "PropertyDefinition" && !member.static) keep(keyOf(member as { computed: boolean; key: AnyNode }), member.value);
        else if (member.type !== "MethodDefinition" && member.type !== "PropertyDefinition") out.unknown = true;
      }
      if (ctor.superClass) {
        const parent = depth < MAX_FUNCTION_STEPS ? constructorsOf(ctor.superClass, ctx) : { nodes: [], other: true };
        out.unknown ||= parent.other;
        for (const node of parent.nodes) {
          const inherited = constructorMembers(node, ctx, depth + 1);
          for (const [name, values] of inherited.byName) out.byName.set(name, [...(out.byName.get(name) ?? []), ...values]);
          out.unknown ||= inherited.unknown;
        }
      }
      return out;
    }
    if (!isFunction(ctor)) {
      out.unknown = true;
      return out;
    }
    thisWrites(ctor.body);
    // The prototype's members: `F.prototype.m = …`, `F.prototype = { … }`, by the function's name.
    const [child, holder] = [ctor, parents.get(ctor)];
    const id =
      ctor.type === "FunctionDeclaration"
        ? ctor.id
        : holder?.type === "VariableDeclarator" && holder.init === child && holder.id.type === "Identifier"
          ? holder.id
          : undefined;
    const binding = id ? ctx.scopes.resolve(id) : undefined;
    for (const reference of binding?.references ?? []) {
      const member = parents.get(reference);
      if (member?.type !== "MemberExpression" || member.object !== reference || nameOf(member, ctx) !== "prototype") continue;
      const outerMember = parents.get(member);
      if (outerMember?.type === "AssignmentExpression" && outerMember.left === member) {
        const value = unwrap(outerMember.right);
        if (value.type !== "ObjectExpression") out.unknown = true;
        else
          for (const property of value.properties) {
            if (property.type === "SpreadElement") out.unknown = true;
            else keep(keyOf(property as { computed: boolean; key: AnyNode }), property.value as AnyNode);
          }
      } else if (outerMember?.type === "MemberExpression" && outerMember.object === member) {
        const assign = parents.get(outerMember);
        if (assign?.type === "AssignmentExpression" && assign.left === outerMember) keep(nameOf(outerMember, ctx), assign.right);
      } else out.unknown = true;
    }
    return out;
  };
  /** `reduce`'s or `reduceRight`'s sum: its start (else the first element) and what its callback returns, which reads the sum itself. */
  const sums = new Map<AnyNode, SpelledName>();
  const sumOf = (call: CallExpression, ctx: Readers): SpelledName => {
    const known = sums.get(call);
    if (known) return known;
    const of: SpelledName[] = [];
    const made: SpelledName = { kind: "choice", of };
    sums.set(call, made);
    const callee = unwrap(call.callee);
    const [fn, start] = call.arguments;
    const candidates: SpelledName[] = [];
    about(call, ctx, () =>
      unreadPast(
        () => of.push(UNREAD_NAME),
        () => {
          if (start === undefined) candidates.push(callee.type === "MemberExpression" ? elementsOf(callee.object, ctx).any : tell());
          else candidates.push(start.type === "SpreadElement" ? tell() : readOf(start, ctx));
          candidates.push(fn === undefined || fn.type === "SpreadElement" ? tell() : callbackReturns(fn, ctx));
        },
      ),
    );
    of.push(...candidates);
    return made;
  };
  /**
   * What a function returns: each `return`'s value, `undefined` where its body may end without one; a generator's or
   * an async function's value is an object (its yields are a list, listCall); past MAX_RETURN_NODES one the reader
   * cannot tell. A function that calls itself holds its own reading (a choice it fills once read).
   */
  const returnsMemo = new Map<AnyNode, SpelledName>();
  const flatReturnsMemo = new Map<AnyNode, SpelledName>();
  const settledReturnsMemo = new Map<AnyNode, SpelledName>();
  const returnsOf = (fn: AnyNode, ctx: Readers): SpelledName => returnsWith(fn, returnsMemo, (value) => readOf(value, ctx));
  /** What a `flatMap` callback returns, as elements: an array's elements, any other value whole. */
  const flatReturnsOf = (fn: AnyNode, ctx: Readers): SpelledName => returnsWith(fn, flatReturnsMemo, (value) => listOf(value, ctx)?.any ?? readOf(value, ctx));
  /** What an async function's promise settles to: what it returns, each value settled (review round 8). */
  const settledReturnsOf = (fn: AnyNode, ctx: Readers): SpelledName => returnsWith(fn, settledReturnsMemo, (value) => settledOf(value, ctx), true);
  /**
   * What a promise settles to, or a value `await` gives (review round 8): of a call of the script's own async function,
   * what it returns; of the script's own function, what it returns; of `Promise.resolve(x)`, x; of a `then`, what its
   * callback returns; of any other value, the value itself (code the reader does not see gives a run-time value).
   */
  const settledOf = (node: AnyNode, ctx: Readers): SpelledName => {
    const at = unwrap(node);
    if (at.type === "CallExpression") {
      const callee = unwrap(at.callee);
      const paths = pathsOf(callee, ctx);
      if (paths.length === 1 && paths[0] === "Promise.resolve") return at.arguments[0] === undefined ? UNDEFINED_TEXT : argumentRead(at.arguments[0], ctx);
      const method = callee.type === "MemberExpression" ? nameOf(callee, ctx) : undefined;
      if (method === "then" && at.arguments[0] !== undefined && at.arguments[0].type !== "SpreadElement") {
        const own = functionsOf(at.arguments[0], ctx);
        if (own.fns.length > 0 || own.unfollowed) return choiceOf([...own.fns.map((fn) => settledReturnsOf(fn, ctx)), ...besides(own)]);
      }
      const own = functionsOf(method === "call" || method === "apply" ? (callee as MemberExpression).object : callee, ctx);
      if (own.fns.length > 0 || own.unfollowed) return choiceOf([...own.fns.map((fn) => settledReturnsOf(fn, ctx)), ...besides(own)]);
    }
    return readOf(at, ctx);
  };
  const returnsWith = (fn: AnyNode, memo: Map<AnyNode, SpelledName>, read: (value: AnyNode) => SpelledName, settled = false): SpelledName => {
    const known = memo.get(fn);
    if (known) return known;
    const of: SpelledName[] = [];
    const made: SpelledName = { kind: "choice", of };
    memo.set(fn, made);
    const candidates: SpelledName[] = [];
    about({ returns: fn }, undefined, () =>
      unreadPast(
        () => of.push(UNREAD_NAME),
        () => {
          if (!isFunction(fn)) candidates.push(tell());
          else if (fn.generator && !settled) candidates.push(textName("[object Generator]"));
          else if (fn.async && !settled) candidates.push(textName("[object Promise]"));
          else if (fn.type === "ArrowFunctionExpression" && fn.expression) candidates.push(read(fn.body));
          else {
            const left: AnyNode[] = [fn.body];
            for (let count = 0; left.length > 0; count++) {
              if (count > MAX_RETURN_NODES) {
                candidates.push(tell());
                break;
              }
              const next = left.pop()!;
              if (next.type === "ReturnStatement") {
                candidates.push(next.argument ? read(next.argument) : UNDEFINED_TEXT);
                continue;
              }
              for (const child of childrenOf(next)) if (!isFunction(child.node)) left.push(child.node);
            }
            const body = fn.body.type === "BlockStatement" ? fn.body.body : [];
            const last = body[body.length - 1];
            if (last?.type !== "ReturnStatement" && last?.type !== "ThrowStatement") candidates.push(UNDEFINED_TEXT);
          }
        },
      ),
    );
    of.push(...candidates);
    return made;
  };

  /**
   * A member: a run's parameter, a record's field and unseen code's are read at run time; a list's element (or none
   * past its end), its length; an object's value (or none, where it may lack the key), a `Map`'s size; a text's
   * character, its length; any other the script's own where what it reads is (ruling (A)).
   */
  /**
   * The key and the value of an entry a name holds (FIX-292): a callback's element over a list of pairs (`Object.entries`,
   * a `Map`'s `entries()`, a list's `entries()`), a loop's variable over one; undefined for any other value.
   */
  const entryOf = (node: AnyNode, ctx: Readers): TextList["pairs"] | undefined => {
    const at = unwrap(node);
    const binding = at.type === "Identifier" && !insideWith(at) ? ctx.scopes.resolve(at) : undefined;
    if (!binding || binding.definitions.length !== 1) return undefined;
    const [definition] = binding.definitions;
    if (definition!.kind === "iterate") {
      const loop = definition!.node;
      if (loop.type !== "ForOfStatement" || loopHead(loop) !== definition!.target) return undefined;
      return elementsOf(loop.right, ctx).pairs;
    }
    if (definition!.kind !== "param" || !isFunction(definition!.node)) return undefined;
    const fn = definition!.node;
    const index = fn.params.indexOf(definition!.target as (typeof fn.params)[number]);
    const holders = index < 0 ? [] : callbackHoldersOf(fn, ctx);
    if (holders.length === 0) return undefined;
    const pairs = holders.map((holder) => paramValue(holder, index, ctx).pairs);
    if (pairs.some((pair) => pair === undefined)) return undefined;
    return { key: choiceOf(pairs.map((pair) => pair!.key)), value: choiceOf(pairs.map((pair) => pair!.value)) };
  };
  const memberRead = (at: MemberExpression, ctx: Readers): SpelledName => {
    const parsed = xmlParsed(at, ctx);
    if (parsed !== undefined) return parsed;
    if (runParameter(at, ctx) || (unseenCallee(at, ctx) && !javaPath(at, ctx))) return UNKNOWN_NAME;
    const values = ctx.values.valueOf(unwrap(at.object));
    if (values.length > 0 && values.every((v) => v.kind === "GR")) return UNKNOWN_NAME;
    const key = at.computed ? undefined : nameOf(at, ctx);
    const index = at.computed ? numberOf(at.property, ctx) : undefined;
    const keyTexts = at.computed ? (index !== undefined ? [String(index)] : textsOf(readOf(at.property, ctx))) : key !== undefined ? [key] : undefined;
    // An entry's key or value (`e[0]`, `e[1]` of `Object.entries(o)`'s, a `Map`'s, FIX-292): the pair's part, not a character.
    if (index === 0 || index === 1) {
      const pair = entryOf(at.object, ctx);
      if (pair) return index === 0 ? pair.key : pair.value;
    }
    const list = listOf(at.object, ctx);
    if (list) {
      if (keyTexts?.every((text) => text === "length")) return NUMBER_TEXT;
      if (!at.computed) return choiceOf([FUNCTION_TEXT, UNDEFINED_TEXT]);
      if (index !== undefined && list.items && Number.isInteger(index) && index >= 0) return index < list.items.length ? list.items[index]! : UNDEFINED_TEXT;
      return choiceOf([list.any, UNDEFINED_TEXT]);
    }
    const object = objectOf(at.object, ctx);
    if (object) {
      if (object.map) return keyTexts?.every((text) => text === "size") ? NUMBER_TEXT : choiceOf([FUNCTION_TEXT, UNDEFINED_TEXT]);
      const keys = textsOf(object.keys);
      return keyTexts !== undefined && keys !== undefined && keyTexts.every((text) => keys.includes(text))
        ? object.values
        : choiceOf([object.values, UNDEFINED_TEXT]);
    }
    if (keyTexts?.every((text) => text === "length")) return NUMBER_TEXT;
    // A member of an object the reader does not follow (its text is `[object Object]`, no text it holds).
    if (at.computed && !objectish(readOf(at.object, ctx))) {
      // A text's character: by a known index, else any of its characters, or none.
      const texts = textsOf(readOf(at.object, ctx));
      if (texts !== undefined && index !== undefined)
        return choiceOf(texts.map((text) => (text[index] === undefined ? UNDEFINED_TEXT : textName(text[index]!))));
      const chars = texts && charactersOf(texts);
      if (chars) return choiceOf([...chars.map(textName), UNDEFINED_TEXT]);
      // A character of a text the reader does not spell whole: one of the characters it holds (round 8).
      const bound = !objectish(readOf(at.object, ctx)) ? characterBound([readOf(at.object, ctx)]) : undefined;
      if (bound) return choiceOf([bound, UNDEFINED_TEXT]);
    }
    // A generator's step (`it.next(v).value`): what the script's own generator yields, or returns (review round 8).
    const step = unwrap(at.object);
    if (key === "value" && step.type === "CallExpression") {
      const callee = unwrap(step.callee);
      const generators = callee.type === "MemberExpression" && nameOf(callee, ctx) === "next" ? generatorsOf(callee.object, ctx) : undefined;
      if (generators) return stepValue(generators, ctx);
    }
    // A pattern's own members (round 8): its source and flags as written, its index a number, its flags' truths.
    const patterns = key === undefined ? undefined : patternValues(at.object, ctx);
    if (patterns !== undefined && key !== undefined) {
      if (key === "source") return choiceOf(patterns.map((pattern) => textName(pattern.source)));
      if (key === "flags") return choiceOf(patterns.map((pattern) => textName(pattern.flags)));
      if (key === "lastIndex") return NUMBER_TEXT;
      if (PATTERN_TRUTHS.has(key)) return BOOLEAN_TEXT;
    }
    // The message of the language's error the script makes (FIX-292): its text.
    if (key === "message") {
      const messages = errorMessages(at.object, ctx);
      if (messages && messages.length > 0) return choiceOf(messages);
    }
    // A member of an object the reader does not follow to its literal (handed in, returned, stored): its value is one
    // the reader cannot tell; a literal that holds a name is a container the form reads where it stands.
    if (objectish(readOf(at.object, ctx))) return tell();
    return derived(at.computed ? [at.object, at.property] : [at.object], ctx);
  };
  /**
   * What `JSON.stringify` gives (round 8): of the script's own object or list, its JSON text (JSON_PART: its strings are
   * read where the script builds them); of any other value, that value's text between quotes.
   */
  const jsonText = (value: CallExpression["arguments"][number] | undefined, ctx: Readers): SpelledName => {
    if (value === undefined) return UNDEFINED_TEXT;
    if (value.type === "SpreadElement") return tell();
    const container = listOf(value, ctx) !== undefined || objectOf(value, ctx) !== undefined;
    if (container) return { kind: "join", parts: [textName('"'), JSON_PART, textName('"')] };
    const reading = readOf(value, ctx);
    const escaped = holesEncoded(reading, (text) => JSON.stringify(text).slice(1, -1));
    if (escaped !== undefined) return keptLetters({ kind: "join", parts: [textName('"'), escaped, textName('"')] }, reading, "none");
    return kept({ kind: "join", parts: [textName('"'), reading, textName('"')] }, [reading]);
  };
  /** The patterns a value is, where it is a pattern the script writes, directly or as every write of its variable. */
  const patternValues = (node: AnyNode, ctx: Readers): Array<{ source: string; flags: string }> | undefined => {
    const at = unwrap(node);
    const values: AnyNode[] = [];
    if (at.type === "Identifier") {
      const binding = insideWith(at) ? undefined : ctx.scopes.resolve(at);
      if (!binding || binding.definitions.length === 0) return undefined;
      for (const d of binding.definitions) {
        if ((d.kind !== "init" && d.kind !== "assign") || (d.operator ?? "=") !== "=" || !d.value) return undefined;
        values.push(d.value);
      }
    } else values.push(at);
    const out: Array<{ source: string; flags: string }> = [];
    for (const value of values) {
      const patterns = patternsOf(value, ctx);
      if (!patterns || patterns.some((pattern) => typeof pattern !== "object" || pattern.source === "(")) return undefined;
      for (const pattern of patterns) out.push(pattern as { source: string; flags: string });
    }
    return out.length > 0 && out.length <= MAX_CHOICES ? out : undefined;
  };
  /** Whether every value a reading may be is an object's or a function's text (`[object Object]`), no text a string gives. */
  const objectish = (reading: SpelledName): boolean => {
    const seen = new Set<SpelledName>();
    const left: SpelledName[] = [reading];
    let any = false;
    while (left.length > 0) {
      const name = left.pop()!;
      if (seen.has(name)) continue;
      seen.add(name);
      if (name.kind === "choice") {
        left.push(...name.of);
        continue;
      }
      if (name !== FUNCTION_TEXT && !(name.kind === "text" && name.text.startsWith("[object "))) return false;
      any = true;
    }
    return any;
  };
  /** The characters of known texts, each once; undefined past MAX_ITEMS of them. */
  const charactersOf = (texts: readonly string[]): string[] | undefined => {
    const out = new Set<string>();
    for (const text of texts)
      for (const char of text) {
        out.add(char);
        if (out.size > MAX_ITEMS) return undefined;
      }
    return [...out];
  };
  /** `A4S.params`, a member of it, or a member of one of those. */
  const runParameter = (at: MemberExpression, ctx: Readers): boolean => {
    let base: AnyNode = at;
    while (base.type === "MemberExpression") {
      const object = unwrap(base.object);
      if (object.type === "MemberExpression" && nameOf(object, ctx) === "params" && everyPath(object.object, ctx, (path) => path === "A4S")) return true;
      base = object;
    }
    return everyPath(at, ctx, (path) => path === "A4S.params");
  };

  /**
   * A call (FIX-152 round 8, the lead's ruling (A)): a decoding (foldOf), a document's read, `String`, a list's text (its
   * elements joined by commas), what the script's own function returns, a method's result (methodOn: a list's join,
   * sum and element, a text's method folded on known texts, a number or a truth), a run-time read on a platform object,
   * what unseen code gives from none of the script's text, the language's function's result (builtinRead); any other
   * call is one the reader cannot tell.
   */
  const callRead = (call: CallExpression, ctx: Readers): SpelledName => {
    const fold = foldOf(call, ctx);
    if (fold !== undefined) return fold;
    const parsed = xmlParsed(call, ctx);
    if (parsed !== undefined) return parsed;
    const callee = unwrap(call.callee);
    const args = call.arguments;
    const [first] = args;
    const paths = pathsOf(callee, ctx);
    const path = paths.length === 1 ? paths[0] : undefined;
    if (path === "String") return first === undefined ? EMPTY_TEXT : argumentRead(first, ctx);
    const made = listOf(call, ctx);
    if (made) return listText(made);
    const own = ownCallRead(callee, ctx, call);
    if (own !== undefined) return own;
    if (callee.type === "MemberExpression") {
      const name = nameOf(callee, ctx);
      const method = name === undefined ? undefined : methodCall(call, callee, name, ctx);
      if (method !== undefined) return method;
    }
    // What code the analyzer does not see gives, from none of the script's text (not Java's): read at run time.
    if (unseenCallee(callee, ctx) && !javaPath(callee, ctx) && args.every((a) => a.type !== "SpreadElement" && !holdsText(readOf(a, ctx)))) return UNKNOWN_NAME;
    const value = folded(call, ctx);
    if (value !== undefined) return value;
    if (path !== undefined && path !== ANY) {
      // A function of the language run by `.call` or `.apply` (`Math.max.apply(null, list)`, `String.call(null, 1)`), or
      // by `Reflect.apply` (FIX-292): as called with the rest (round 8); one whose arguments the reader cannot list, by
      // what it gives alone.
      const run = path === "Reflect.apply" ? null : /^(.+)\.(call|apply)$/.exec(path);
      const reflected = path === "Reflect.apply" && first !== undefined && first.type !== "SpreadElement" ? pathsOf(unwrap(first), ctx) : [];
      const fn = run ? run[1]! : reflected.length === 1 && reflected[0] !== ANY ? reflected[0] : undefined;
      // The language's method run by `Reflect.apply` on a value (`Reflect.apply(Array.prototype.join, parts, [''])`): as on it.
      const method = reflected.length > 0 ? unwrap(first as AnyNode) : undefined;
      const given = args[1];
      const listedTo = args[2] === undefined ? undefined : unwrap(args[2]);
      if (
        method?.type === "MemberExpression" &&
        builtinOwner(method.object, ctx) &&
        given !== undefined &&
        given.type !== "SpreadElement" &&
        !nullish(given) &&
        (listedTo === undefined || (listedTo.type === "ArrayExpression" && listedTo.elements.every((e) => e !== null && e.type !== "SpreadElement")))
      ) {
        const name = nameOf(method, ctx);
        const rest = listedTo === undefined ? [] : ((listedTo as ArrayExpression).elements as CallExpression["arguments"]);
        if (name !== undefined) return methodOn(undefined, given, name, rest, ctx) ?? keptDerived([given, ...rest], ctx, name);
      }
      if (fn !== undefined && !fn.includes(".prototype")) {
        const listed = run ? (args[1] === undefined ? undefined : unwrap(args[1])) : args[2] === undefined ? undefined : unwrap(args[2]);
        const rest =
          run?.[2] === "call"
            ? args.slice(1)
            : listed === undefined
              ? []
              : listed.type === "ArrayExpression" && listed.elements.every((e) => e !== null)
                ? ((listed as ArrayExpression).elements as CallExpression["arguments"])
                : undefined;
        if (rest !== undefined && fn === "String") return rest[0] === undefined ? EMPTY_TEXT : argumentRead(rest[0], ctx);
        // Character codes run by `.apply` (FIX-292): folded where each is a number the reader knows, of a literal list or
        // of one it reads in order.
        if (Object.hasOwn(CHAR_CODES, fn)) {
          // A literal list, or a variable whose one write is one and that nothing fills or reorders.
          const literal = (node: AnyNode | undefined): ArrayExpression | undefined => {
            const at = node === undefined ? undefined : unwrap(node);
            if (at?.type === "ArrayExpression") return at;
            const binding = at?.type === "Identifier" && !insideWith(at) ? ctx.scopes.resolve(at) : undefined;
            const d = binding?.definitions.length === 1 ? binding.definitions[0] : undefined;
            const value = d && (d.kind === "init" || d.kind === "assign") && d.value ? unwrap(d.value) : undefined;
            return value?.type === "ArrayExpression" && listOf(at!, ctx)?.items ? value : undefined;
          };
          const list = rest === undefined && run?.[2] !== "call" ? literal(listed) : undefined;
          const nodes = rest ?? (list?.elements as CallExpression["arguments"] | undefined);
          const codes = nodes?.map((arg) => (arg === null || arg.type === "SpreadElement" ? undefined : numberOf(arg, ctx)));
          if (codes !== undefined && codes.length <= MAX_ITEMS && codes.every((code) => code !== undefined)) {
            try {
              return textName(CHAR_CODES[fn]!(...(codes as number[])));
            } catch {
              return EMPTY_TEXT;
            }
          }
        }
        const kindOnly = /^Math\.[A-Za-z0-9_$]+$/.test(fn) || NUMBER_FUNCTIONS.has(fn) || BOOLEAN_FUNCTIONS.has(fn) || OBJECT_FUNCTIONS.has(fn);
        if (rest !== undefined || kindOnly) {
          const builtin = builtinRead(fn, rest ?? [], ctx);
          if (builtin !== undefined) return builtin;
        }
      }
      const builtin = builtinRead(path, args, ctx);
      if (builtin !== undefined) return builtin;
    }
    if (everyPath(callee, ctx, (one) => READING_FUNCTIONS.has(one) && !one.startsWith("gs."))) return derived(args, ctx);
    return keptCall(call, tell(), ctx);
  };
  const argumentRead = (node: AnyNode, ctx: Readers): SpelledName => (node.type === "SpreadElement" ? tell() : readOf(node, ctx));
  /**
   * What a call of a function the reader does not follow gives (FIX-292 round 3, the lead's call of 05:02, 2026-12-18):
   * `made`, or any run of a switch method's name its receiver and its arguments hold, with any text around it (kept),
   * so the script's own text it is given keeps its form through it: never-blocked where a run alone spells a whole name,
   * the straddle's X where one lies in a name beside a part it does not know. A method of a platform object, or a
   * platform global's function, gives a value read at run time (FIX-152): `made` alone.
   */
  const keptCall = (call: CallExpression | TaggedTemplateExpression, made: SpelledName, ctx: Readers): SpelledName => {
    const callee = unwrap(call.type === "CallExpression" ? call.callee : call.tag);
    const platform =
      (callee.type === "MemberExpression" && platformValue(callee.object, ctx)) ||
      everyPath(callee, ctx, (path) => serverGlobal(path.split(".")[0]!)?.id !== "ecmascript" && seenGlobal(path.split(".")[0]!)) ||
      javaPath(callee, ctx);
    if (platform) return made;
    const inputs: SpelledName[] = [];
    if (callee.type === "MemberExpression") inputs.push(readOf(callee.object, ctx));
    if (call.type === "CallExpression") for (const arg of call.arguments) inputs.push(readOf(arg.type === "SpreadElement" ? arg.argument : arg, ctx));
    else {
      for (const quasi of call.quasi.quasis) inputs.push(textName(quasi.value.cooked ?? quasi.value.raw));
      for (const expression of call.quasi.expressions) inputs.push(readOf(expression, ctx));
    }
    const runs = switchRuns(inputs);
    if (runs === undefined) return choiceOf([made, OWN_PART]);
    return runs.length === 0 ? made : choiceOf([made, ...runs.map((run): SpelledName => ({ kind: "join", parts: [TELL_PART, textName(run), TELL_PART] }))]);
  };
  /** What the script's own function a callee may be returns (by `.call` and `.apply` too); undefined where it is none. */
  const ownCallRead = (callee: AnyNode, ctx: Readers, call?: CallExpression | TaggedTemplateExpression): SpelledName | undefined => {
    const run = callee.type === "MemberExpression" && (nameOf(callee, ctx) === "call" || nameOf(callee, ctx) === "apply");
    const own = functionsOf(run ? (callee as MemberExpression).object : callee, ctx);
    if (own.fns.length === 0 && !own.unfollowed) return undefined;
    // A candidate the reader cannot tell is a function it does not follow: what keptCall gives.
    const others = [
      ...(own.other ? [call === undefined ? tell() : keptCall(call, tell(), ctx)] : []),
      ...(own.missing ? [TELL_PART] : []),
      ...(own.unfollowed ? [OWN_PART] : []),
    ];
    return choiceOf([...own.fns.map((fn) => returnsOf(fn, ctx)), ...others]);
  };
  /**
   * What a callee gives besides the script's own functions the reader reads (review round 8): one the reader cannot
   * tell where code it does not see may give it, the script's own text it cannot spell where the script's own code
   * gives it in a way the reader does not follow.
   */
  const besides = (own: Functions): SpelledName[] => [
    ...(own.other ? [tell()] : []),
    ...(own.missing ? [TELL_PART] : []),
    ...(own.unfollowed ? [OWN_PART] : []),
  ];
  /** What a callback the script hands a method returns (review round 8): each of the script's own functions it may be, by `read` (what it returns); besides, as functionsOf says. */
  const callbackReturns = (node: AnyNode, ctx: Readers, read: (fn: AnyNode) => SpelledName = (fn) => returnsOf(fn, ctx)): SpelledName => {
    const own = functionsOf(node, ctx);
    if (own.fns.length === 0 && !own.unfollowed) return tell();
    return choiceOf([...own.fns.map(read), ...besides(own)]);
  };
  /**
   * A method's call, on its receiver; a method the language has run on a value by `.call` or `.apply`
   * (`Array.prototype.join.call(parts, '')`, `''.concat.apply('', parts)`) as that method on it. Undefined for a
   * method of a platform object or of a value the reader cannot tell (the caller reads it so).
   */
  const methodCall = (call: CallExpression, callee: MemberExpression, name: string, ctx: Readers): SpelledName | undefined => {
    // The language's method kept in a variable, an own object's member, an own list's element or returned by the
    // script's own function (`var r = String.prototype.replace; r.call(…)`, `o.r.call(…)`, review round 1's finding 6,
    // round 2's finding 4), or run by `Function.prototype.call` or `.apply` itself run by `.call` (round 3).
    const viaCall = name === "call" || name === "apply" ? runOfCall(callee, call.arguments, name, ctx) : undefined;
    const args = viaCall?.args ?? call.arguments;
    const runBy = viaCall?.runBy ?? name;
    const held = viaCall?.method ?? (runBy === "call" || runBy === "apply" ? heldMethodOf(callee.object, ctx) : undefined);
    const method = held;
    if ((runBy === "call" || runBy === "apply") && method !== undefined) {
      const [receiver, ...rest] = args;
      // No receiver, `null` or `undefined`: Rhino runs the method on the global object, a value read at run time.
      if (receiver === undefined || receiver.type === "SpreadElement" || nullish(receiver)) return receiver?.type === "SpreadElement" ? tell() : TELL_PART;
      if (runBy === "call") return methodOn(undefined, receiver, method, rest, ctx) ?? keptDerived([receiver, ...rest], ctx, method);
      const given = rest[0];
      // By `.apply` of a list the reader lists (FIX-292, folded by OD-77 E17-Q1): as `.call` with its elements.
      const listed = given === undefined ? [] : appliedArguments(given, ctx);
      if (listed !== undefined) return methodOn(undefined, receiver, method, listed, ctx) ?? keptDerived([receiver, ...listed], ctx, method);
      const list = given === undefined || given.type === "SpreadElement" ? undefined : listOf(given, ctx);
      if (method === "concat" && list) return { kind: "join", parts: [readOf(receiver, ctx), joinedText(list, EMPTY_TEXT)] };
      if (NUMBER_METHODS.has(method)) return NUMBER_TEXT;
      if (BOOLEAN_METHODS.has(method)) return BOOLEAN_TEXT;
      if (method === "forEach") return UNDEFINED_TEXT;
      // A replacement by a list the reader does not list (FIX-292): fail closed. It may give the receiver's text as it
      // stands, a value the reader cannot tell, or any word of the receiver's text with what a match left beside it, so
      // a name the script's own template spells whole keeps its form.
      if (method === "replace" || method === "replaceAll") {
        const reading = readOf(receiver, ctx);
        const words = new Set((textsOf(reading) ?? []).flatMap((text) => text.match(/[\w$]+/g) ?? []));
        const kept: SpelledName[] = [...words].slice(0, MAX_ITEMS).map((word) => ({ kind: "join", parts: [TELL_PART, textName(word), TELL_PART] }));
        return choiceOf([reading, TELL_PART, derived([receiver, ...rest], ctx), ...kept]);
      }
      return keptDerived([receiver, ...rest], ctx, method);
    }
    return methodOn(call, callee.object, name, call.arguments, ctx);
  };
  /**
   * The language's method a value holds (FIX-292, review round 1's finding 6 and round 2's finding 4): one off its
   * prototype or a literal of its type (`String.prototype.replace`, `''.replace`), directly or through a variable every
   * write of which holds one, an own object's member or an own list's element every value of which does, or the
   * script's own function every return of which does, the same one each time; undefined for any other value, or where
   * the reader does not know every value (code it does not see may write one), past MAX_DATA_STEPS steps too.
   */
  const heldMethods = new Map<AnyNode, Array<Asked<string | undefined> | undefined>>();
  const heldMethodOf = (node: AnyNode, ctx: Readers, depth = 0): string | undefined => {
    if (depth > MAX_DATA_STEPS) return undefined;
    const at = unwrap(node);
    return askedOnce(heldMethods, at, depth, () => heldMethodFresh(at, ctx, depth));
  };
  const heldMethodFresh = (node: AnyNode, ctx: Readers, depth: number): string | undefined => {
    const leaves = candidatesOf(node);
    if (leaves === undefined) return undefined;
    let method: string | undefined;
    const take = (one: string | undefined): boolean => {
      if (one === undefined || (method !== undefined && one !== method)) return false;
      method = one;
      return true;
    };
    for (const leaf of leaves) {
      const name = leaf.type === "MemberExpression" ? nameOf(leaf, ctx) : undefined;
      if (
        leaf.type === "MemberExpression" &&
        builtinOwner(leaf.object, ctx) &&
        name !== undefined &&
        LANGUAGE_PROTOTYPES.some((p) => typeof p[name] === "function")
      ) {
        if (!take(name)) return undefined;
      } else if (leaf.type === "Identifier") {
        if (insideWith(leaf)) return undefined;
        const binding = ctx.scopes.resolve(leaf);
        if (!binding || (binding.kind !== "var" && binding.kind !== "let" && binding.kind !== "const") || binding.definitions.length === 0) return undefined;
        for (const d of binding.definitions) {
          if ((d.kind !== "init" && d.kind !== "assign") || (d.operator ?? "=") !== "=" || !d.value) return undefined;
          if (!take(heldMethodOf(d.value, ctx, depth + 1))) return undefined;
        }
      } else if (leaf.type === "MemberExpression") {
        const members = memberNodesOf(leaf, ctx, depth + 1);
        if (members.other || members.unfollowed || members.nodes.length === 0) return undefined;
        for (const value of members.nodes) if (!take(heldMethodOf(value, ctx, depth + 1))) return undefined;
      } else if (leaf.type === "CallExpression") {
        const own = functionsOf(unwrap(leaf.callee), ctx, depth + 1);
        if (untold(own) || own.unfollowed || own.fns.length === 0) return undefined;
        for (const fn of own.fns) {
          const returns = returnNodesOf(fn);
          if (returns.length === 0) return undefined;
          for (const value of returns) if (!take(heldMethodOf(value, ctx, depth + 1))) return undefined;
        }
      } else return undefined;
    }
    return method;
  };
  /**
   * A `.call` (or `.apply`) of the language's `Function.prototype.call` or `.apply` itself (FIX-292, review round 2's
   * finding 4): `Function.prototype.call.call(f, receiver, …)` runs f by `.call` on the receiver with the rest, and
   * `Function.prototype.apply.call(f, receiver, list)` by `.apply`; `.apply` of either with a list the reader lists, as
   * `.call` with its elements. The method f holds (heldMethodOf), how it runs and its arguments; undefined where f holds
   * none, or for any other callee.
   */
  const runOfCall = (
    callee: MemberExpression,
    args: CallExpression["arguments"],
    name: string,
    ctx: Readers,
  ): { method: string; runBy: string; args: CallExpression["arguments"] } | undefined => {
    const paths = pathsOf(callee.object, ctx);
    const run = paths.length === 1 && paths[0] !== undefined && paths[0] !== ANY ? /^Function(?:\.prototype)?\.(call|apply)$/.exec(paths[0]) : null;
    if (!run) return undefined;
    const [fn] = args;
    const rest = name === "call" ? args.slice(1) : args[1] === undefined ? [] : appliedArguments(args[1], ctx);
    if (fn === undefined || fn.type === "SpreadElement" || rest === undefined) return undefined;
    const method = heldMethodOf(fn, ctx);
    return method === undefined ? undefined : { method, runBy: run[1]!, args: rest };
  };
  /**
   * The arguments a list given to `.apply` holds where the reader lists them (FIX-292): a literal's elements, with no hole
   * or spread, or those of a variable written once, where it is declared, as such a literal and read only there, so that
   * no other code changes it. Undefined for any other list.
   */
  const appliedArguments = (node: CallExpression["arguments"][number], ctx: Readers): CallExpression["arguments"] | undefined => {
    if (node.type === "SpreadElement") return undefined;
    let at = unwrap(node);
    if (at.type === "Identifier") {
      const value = onlyLiteralOf(at, ctx);
      if (value === undefined) return undefined;
      at = value;
    }
    return at.type === "ArrayExpression" && at.elements.every((e) => e !== null && e.type !== "SpreadElement")
      ? (at.elements as CallExpression["arguments"])
      : undefined;
  };
  /** The value of a variable written once, where it is declared, and read only at `use` (outside `with`); undefined for any other. */
  const onlyLiteralOf = (use: Identifier, ctx: Readers): AnyNode | undefined => {
    if (insideWith(use)) return undefined;
    const binding = ctx.scopes.resolve(use);
    const [only] = binding?.definitions ?? [];
    if (!binding || binding.definitions.length !== 1 || only?.kind !== "init" || !only.value) return undefined;
    const declared = new Set<AnyNode>([...binding.declarations, only.target]);
    return binding.references.every((reference) => reference === use || declared.has(reference)) ? unwrap(only.value) : undefined;
  };
  /**
   * The script's own generators an object a value may be is made by (`var it = gen()`), by the objects it may be
   * (objectSourcesOf: through a variable, a member, a parameter, review round 9); undefined where it is no such object.
   * Another object it may be is the script's own code the reader does not follow, or code's it does not see.
   */
  const generatorReturns = new Map<AnyNode, SpelledName>();
  const generatorsOf = (node: AnyNode, ctx: Readers, depth = 0): Functions | undefined => {
    const sources = objectSourcesOf(node, ctx, depth);
    const out: Functions = { fns: [], other: sources.other, unfollowed: sources.unfollowed };
    for (const source of sources.nodes) {
      const made = generatorObjects.get(source);
      if (made) for (const fn of made) if (!out.fns.includes(fn)) out.fns.push(fn);
      if (!made) out.unfollowed = true;
    }
    return out.fns.length > 0 ? out : undefined;
  };
  /** What a step of the script's own generators holds as its `value`: what they yield or return, `undefined`, besides. */
  const stepValue = (generators: Functions, ctx: Readers): SpelledName =>
    choiceOf([
      ...generators.fns.flatMap((fn) => [yieldsOf(fn, ctx), returnsWith(fn, generatorReturns, (value) => readOf(value, ctx), true)]),
      UNDEFINED_TEXT,
      ...besides(generators),
    ]);
  /** `null`, `undefined` or `void` of anything, as written. */
  const nullish = (node: AnyNode): boolean => {
    const at = unwrap(node);
    return (
      (at.type === "Literal" && at.value === null && !("regex" in at)) ||
      (at.type === "Identifier" && at.name === "undefined") ||
      (at.type === "UnaryExpression" && at.operator === "void")
    );
  };
  /** A value whose method is the language's: its prototype (`Array.prototype`), a list's or a text's literal. */
  const builtinOwner = (node: AnyNode, ctx: Readers): boolean => {
    const at = unwrap(node);
    if (at.type === "ArrayExpression" || at.type === "TemplateLiteral" || (at.type === "Literal" && typeof at.value === "string")) return true;
    return everyPath(at, ctx, (path) => /^(?:Array|String|Object|Number|Function)\.prototype$/.test(path));
  };
  /**
   * A method `name` run on `receiver` with `args` (`call` the call itself where it is one, for a sum that reads its
   * callback): see callRead. Undefined where the receiver is a platform object or a value the reader cannot tell.
   */
  const methodOn = (
    call: CallExpression | undefined,
    receiver: AnyNode,
    name: string,
    args: CallExpression["arguments"],
    ctx: Readers,
  ): SpelledName | undefined => {
    const [first] = args;
    const list = listOf(receiver, ctx);
    if (list) {
      if (name === "join") return joinedText(list, first === undefined ? textName(",") : argumentRead(first, ctx));
      if ((name === "toString" || name === "toLocaleString") && first === undefined) return listText(list);
      if ((name === "reduce" || name === "reduceRight") && call) return sumOf(call, ctx);
      if (LIST_ELEMENT_METHODS.has(name)) return choiceOf([list.any, UNDEFINED_TEXT]);
      if (NUMBER_METHODS.has(name)) return NUMBER_TEXT;
      if (BOOLEAN_METHODS.has(name)) return BOOLEAN_TEXT;
      if (name === "forEach") return UNDEFINED_TEXT;
      return keptDerived([receiver, ...args], ctx, name);
    }
    const object = objectOf(receiver, ctx);
    if (object?.map) {
      if (name === "get") return choiceOf([object.values, UNDEFINED_TEXT]);
      if (name === "has" || name === "delete") return BOOLEAN_TEXT;
      if (name === "forEach") return UNDEFINED_TEXT;
      return readOf(receiver, ctx);
    }
    if (name === "concat") return { kind: "join", parts: [readOf(receiver, ctx), ...args.map((a) => argumentRead(a, ctx))] };
    if ((IDENTITY_METHODS.has(name) || name === "toLocaleString") && args.length === 0) return readOf(receiver, ctx);
    if (name === "bind") return FUNCTION_TEXT;
    if (RUNTIME_READS.has(name) && platformReceiver(receiver, ctx)) return UNKNOWN_NAME;
    // A replacement in a text the platform gives (review round 1's finding 6): that text, with what the replacement gives
    // anywhere in it (a callback's returns, a value), so the script's own text there keeps its form.
    if ((name === "replace" || name === "replaceAll") && args.length >= 2 && args[1]!.type !== "SpreadElement" && platformValue(receiver, ctx)) {
      const insert = args[1]!;
      const given = mayBeFunction(insert, ctx) ? choiceOf([callbackReturns(insert, ctx), readOf(insert, ctx)]) : readOf(insert, ctx);
      return choiceOf([UNKNOWN_NAME, { kind: "join", parts: [UNKNOWN_NAME, given, UNKNOWN_NAME] }]);
    }
    // A platform object's method gives what the platform does; unseen code's value's, what that code does (TELL below).
    if (platformValue(receiver, ctx)) return undefined;
    // A pattern's own methods.
    const pattern = patternsOf(receiver, ctx);
    if (pattern !== undefined && name === "test") return BOOLEAN_TEXT;
    if (pattern !== undefined && name === "exec") {
      const list = call ? listOf(call, ctx) : undefined;
      return list ? listText(list) : keptDerived([receiver, ...args], ctx, name);
    }
    if (NUMBER_METHODS.has(name)) return NUMBER_TEXT;
    if (BOOLEAN_METHODS.has(name)) return BOOLEAN_TEXT;
    if (FOLD_METHODS.has(name)) return textFold(receiver, name, args, ctx);
    if (name === "toString" && args.length === 1) {
      // A number in a base: digits in base 10 or less; folded where the number is known.
      const radix = numberOf(args[0]!, ctx);
      const value = numberOf(receiver, ctx);
      if (radix !== undefined && radix <= 10) return NUMBER_TEXT;
      if (radix !== undefined && value !== undefined && Number.isInteger(radix) && radix >= 2 && radix <= 36) return textName(value.toString(radix));
      // In a base past 10, the script's own number's digits are letters too; a text gives itself.
      if (radix !== undefined && Number.isInteger(radix) && radix > 10 && radix <= 36) return radixRead(receiver, radix, ctx);
    }
    // A method the script writes on a prototype: what it returns (and the language's method of that name, if it has one).
    const written = prototypeWrites.get(name);
    if (written) {
      const own = written.map((value) => functionsOf(value, ctx));
      const fns = own.flatMap((one) => one.fns);
      if (fns.length > 0)
        return choiceOf([
          ...fns.map((fn) => returnsOf(fn, ctx)),
          ...(own.some((one) => one.other) || TEXT_METHODS.has(name) ? [tell()] : []),
          ...(own.some((one) => one.missing) ? [TELL_PART] : []),
          ...(own.some((one) => one.unfollowed) ? [OWN_PART] : []),
        ]);
    }
    // A step of the script's own generator (`it.next()`, FIX-292): an object of the language's, `{ value, done }`.
    if (GENERATOR_STEPS.has(name) && generatorsOf(receiver, ctx) !== undefined) return OBJECT_TEXT;
    // A method of an object or a function the reader does not follow to its code: one it cannot tell. The language's
    // method of the script's own text (ruling (A)): the script's own text where what it reads is.
    const reading = readOf(receiver, ctx);
    if (objectish(reading)) return missingMember(receiver, name, ctx) ? TELL_PART : tell();
    if (TEXT_METHODS.has(name) || STRING_METHODS.has(name)) return keptDerived([receiver, ...args], ctx, name);
    // A method no text has: only a prototype written by code the analyzer does not see gives a text one (a value the
    // reader cannot tell); on a value the reader cannot spell, which may be the script's own object, its own code's too.
    if (!ownText(reading)) return undefined;
    return textsOf(reading) !== undefined ? TELL_PART : tell();
  };
  /**
   * A number in a base past 10 (review round 8): the base keeps its input's kind, by the lead's ruling on the straddle.
   * The script's own number gives its digits, letters too (ruling (A)); a number read at run time gives a value read at
   * run time, and one the reader cannot tell from such a read one it cannot tell: neither spells a letter. A text gives
   * itself.
   */
  const radixRead = (receiver: AnyNode, radix: number, ctx: Readers): SpelledName => {
    const kinds = numberKinds(receiver, ctx);
    return choiceOf([
      ...(kinds & OWN_KIND ? [radixText(radix)] : []),
      ...(kinds & RUNTIME_KIND ? [UNKNOWN_NAME] : []),
      ...(kinds & TELL_KIND ? [tell()] : []),
      readOf(receiver, ctx),
    ]);
  };
  /**
   * The kinds of value a number may be (radixRead): a choice's, a variable's writes' and a `?:`'s each; what an operator,
   * a number function, a number method or `length` computes is the script's own only where every input is, and read at
   * run time (or one the reader cannot tell) where one is; any other value by its reading's kind. A variable read again
   * while it is read adds nothing (its other writes give its kinds). Past MAX_NUMBER_WORK steps in all, or MAX_DATA_STEPS
   * deep, the script's own (fail closed: its digits are letters).
   */
  let numberWork = 0;
  const numberKinds = (start: AnyNode, ctx: Readers): number => {
    const memo = new Map<AnyNode | Binding, number>();
    const combine = (inputs: readonly AnyNode[], depth: number): number => {
      let all = OWN_KIND;
      let other = 0;
      for (const input of inputs) {
        const kinds = kindsOf(input, depth + 1);
        if (!(kinds & OWN_KIND)) all = 0;
        other |= kinds & (RUNTIME_KIND | TELL_KIND);
      }
      return all | other;
    };
    const kindsOf = (node: AnyNode, depth: number): number => {
      const at = unwrap(node);
      const known = memo.get(at);
      if (known !== undefined) return known;
      if (++numberWork > MAX_NUMBER_WORK || depth > MAX_DATA_STEPS) return OWN_KIND;
      memo.set(at, 0);
      const kinds = kindsFresh(at, depth);
      memo.set(at, kinds);
      return kinds;
    };
    const kindsFresh = (at: AnyNode, depth: number): number => {
      const leaves = wrapped(at);
      if (leaves) return leaves.length === 0 ? OWN_KIND : leaves.reduce((kinds, leaf) => kinds | kindsOf(leaf, depth + 1), 0);
      switch (at.type) {
        case "Literal":
          return OWN_KIND;
        case "UnaryExpression":
          return at.operator === "+" || at.operator === "-" || at.operator === "~" ? kindsOf(at.argument, depth + 1) : OWN_KIND;
        case "UpdateExpression":
          return kindsOf(at.argument, depth + 1);
        case "BinaryExpression":
          return COMPARISONS.has(at.operator) || at.left.type === "PrivateIdentifier" ? OWN_KIND : combine([at.left, at.right], depth);
        case "AssignmentExpression":
          return combine([at.left, at.right], depth);
        case "Identifier": {
          const binding = ctx.scopes.resolve(at);
          if (!binding) return at.name === "NaN" || at.name === "Infinity" || at.name === "undefined" ? OWN_KIND : RUNTIME_KIND;
          let kinds = insideWith(at) ? TELL_KIND : 0;
          const known = memo.get(binding);
          if (known !== undefined) return kinds | known;
          memo.set(binding, 0);
          // A name the script does not declare, read before its first write, may be set by other code.
          if (binding.kind === "implicit" && binding.references[0] !== binding.definitions[0]?.target) kinds |= TELL_KIND;
          if (binding.definitions.length === 0 || binding.definitions.every((d) => d.kind === "update" || d.kind === "compound")) kinds |= OWN_KIND;
          for (const d of binding.definitions) {
            if ((d.kind === "init" || d.kind === "assign") && d.value) kinds |= kindsOf(d.value, depth + 1);
            else if (d.kind === "compound" && d.node.type === "AssignmentExpression") kinds |= combine([at, d.node.right], depth);
            else if (d.kind !== "update") kinds |= readingKinds(readOf(at, ctx));
          }
          memo.set(binding, kinds);
          return kinds;
        }
        case "MemberExpression":
          if (!at.computed && nameOf(at, ctx) === "length") return kindsOf(at.object, depth + 1);
          return (at.computed ? listElementKinds(at.object, ctx) : undefined) ?? readingKinds(readOf(at, ctx));
        case "CallExpression": {
          const callee = unwrap(at.callee);
          const paths = pathsOf(callee, ctx);
          const path = paths.length === 1 ? paths[0] : undefined;
          const method = callee.type === "MemberExpression" ? nameOf(callee, ctx) : undefined;
          const args = at.arguments.map((a) => (a.type === "SpreadElement" ? a.argument : a));
          if (path !== undefined && path !== ANY && (RUNTIME_FUNCTIONS.has(path) || path.split(".")[0] === "Date")) return RUNTIME_KIND;
          if (path !== undefined && path !== ANY && (NUMBER_FUNCTIONS.has(path) || /^Math\.[A-Za-z0-9_$]+$/.test(path))) return combine(args, depth);
          if (method !== undefined && NUMBER_METHODS.has(method) && !platformValue((callee as MemberExpression).object, ctx))
            return combine([(callee as MemberExpression).object, ...args], depth);
          return readingKinds(readOf(at, ctx));
        }
        default:
          return readingKinds(readOf(at, ctx));
      }
    };
    return kindsOf(start, 0);
  };
  /**
   * The kinds of an element of a list the reader has read whole (numberKinds): its elements' reading's, once a list
   * (review round 1's finding 7: a list read again at each of its sums is read once); undefined while it is read.
   */
  const elementKinds = new WeakMap<TextList, number>();
  const listElementKinds = (object: AnyNode, ctx: Readers): number | undefined => {
    const at = unwrap(object);
    if (listsNow.has(at)) return undefined;
    const list = listOf(at, ctx);
    if (!list || listsNow.has(at) || lists.get(at) !== list) return undefined;
    let kinds = elementKinds.get(list);
    if (kinds === undefined) elementKinds.set(list, (kinds = readingKinds(list.any)));
    return kinds;
  };
  /** A reading's kinds: each choice's own (a choice the reader is still filling adds the kinds of what it holds so far). */
  const readingKinds = (reading: SpelledName): number => {
    let kinds = 0;
    const seen = new Set<SpelledName>();
    const left: SpelledName[] = [reading];
    while (left.length > 0) {
      const name = left.pop()!;
      if (seen.has(name)) continue;
      seen.add(name);
      if (name.kind === "choice" && name.of.length > 0) left.push(...name.of);
      else if (name.kind === "choice") continue;
      else kinds |= allUnknown(name) ? RUNTIME_KIND : ownText(name) ? OWN_KIND : TELL_KIND;
    }
    return kinds;
  };
  /** A text method folded on the texts its receiver may be (ruling (A)); a character by an index the reader does not know is any of them. */
  const foldBudget = { calls: 0 };
  const textFold = (receiver: AnyNode, name: string, args: CallExpression["arguments"], ctx: Readers): SpelledName => {
    const reading = readOf(receiver, ctx);
    const texts = textsOf(reading);
    if (texts !== undefined) {
      // A replacement that may be a function is called, not read as its text (FIX-292): holedReplace reads it.
      const called = (name === "replace" || name === "replaceAll") && args[1] !== undefined && mayBeFunction(args[1], ctx);
      const values = called ? [] : args.map((a) => foldArgument(a, ctx));
      if (!called && values.every((value) => value !== undefined)) {
        const results = foldTextCall(name, texts, values as FoldValue[][], foldBudget, MAX_CHOICES);
        if (results !== undefined) return choiceOf(results.map(foldedText));
      }
      const chars = (name === "charAt" || name === "at") && args.length <= 1 ? charactersOf(texts) : undefined;
      if (chars) return choiceOf([...chars.map(textName), name === "charAt" ? EMPTY_TEXT : UNDEFINED_TEXT]);
    }
    // A change of case the reader does not fold is its receiver's text to the never list's names, which match in any case.
    if (CASE_METHODS.has(name)) return reading;
    // A replacement it cannot fold by a pattern it can, of known texts (FIX-292, the lead's call of 00:25): the texts
    // folded with a hole where each match goes, read as the join of the pieces with what the replacement gives there.
    if (name === "replace" || name === "replaceAll") {
      const holed = holedReplace(reading, name, args, ctx);
      if (holed !== undefined) return holed;
    }
    // Else any text of the characters the receiver and an inserted text (a pad, a replacement) hold (round 8).
    if (CHARACTER_METHODS.has(name)) {
      const insert = name === "replace" || name === "replaceAll" || name === "padStart" || name === "padEnd" ? args[1] : undefined;
      const inserted =
        insert === undefined
          ? name === "padStart" || name === "padEnd"
            ? [textName(" ")]
            : []
          : insert.type === "SpreadElement"
            ? [tell()]
            : functionsOf(insert, ctx).fns.length > 0
              ? [callbackReturns(insert, ctx)]
              : [readOf(insert, ctx)];
      const bound = characterBound([reading, ...inserted]);
      if (bound) return bound;
    }
    // Else a value computed from the receiver and the arguments, a replacement's callback by what it returns, as the
    // bound reads it (review round 9): a template a record's values fill is one the reader cannot tell, not the
    // script's own text.
    const replacement = name === "replace" || name === "replaceAll" ? args[1] : undefined;
    const inputs = [
      reading,
      ...args.map((arg) =>
        arg.type === "SpreadElement" ? tell() : arg === replacement && functionsOf(arg, ctx).fns.length > 0 ? callbackReturns(arg, ctx) : readOf(arg, ctx),
      ),
    ];
    // A pick of characters keeps no run; a pad, a slice, a trim, a repetition or a replacement keeps them (kept).
    return CHARACTER_PICKS.has(name)
      ? derivedOf(inputs)
      : kept(derivedOf(inputs), name === "padStart" || name === "padEnd" ? inputs.slice(0, 1).concat(inputs.slice(2)) : inputs);
  };
  /**
   * A replacement the reader cannot fold, by a pattern it can (`replace`, `replaceAll`; FIX-292, the lead's call of 00:25
   * on the template form): each known text of the receiver (each of a join's known parts; a part it does not spell stays
   * itself) folded with a hole in each match's place, then read as the join of the folded pieces with what the
   * replacement gives at each hole: a callback's returns, a value's reading, and the script's own text it cannot spell
   * besides where that value may hold a `$` (a pattern of the receiver's text, which the engine expands). So the
   * script's own template keeps its text beside a value read at run time that fills it, as a `+` join keeps it.
   * Undefined where the pattern or a part cannot be read so (the caller reads the call another way).
   */
  const holedReplace = (reading: SpelledName, name: string, args: CallExpression["arguments"], ctx: Readers): SpelledName | undefined => {
    const [pattern, insert] = args;
    if (pattern === undefined || insert === undefined || pattern.type === "SpreadElement" || insert.type === "SpreadElement") return undefined;
    const patterns = foldArgument(pattern, ctx);
    if (patterns === undefined) return undefined;
    // A function is called with each match, and gives what it returns (a choice of one and a text, either).
    const callback = mayBeFunction(insert, ctx);
    const text = readOf(insert, ctx);
    const given = callback ? choiceOf([callbackReturns(insert, ctx), text]) : text;
    const filled = !mayHoldDollar(text) ? given : choiceOf([given, OWN_PART]);
    // Each part read once (a graph may hold one many times, or itself), MAX_ITEMS of them at most.
    const holed = new Map<SpelledName, SpelledName | null>();
    let left = MAX_ITEMS;
    const hole = (part: SpelledName): SpelledName | undefined => {
      const known = holed.get(part);
      // A part read while it is read (one that holds itself): it stays itself.
      if (known !== undefined) return known ?? part;
      if (--left < 0) return undefined;
      holed.set(part, null);
      const made = holeFresh(part);
      if (made === undefined) return undefined;
      holed.set(part, made);
      return made;
    };
    const holeFresh = (part: SpelledName): SpelledName | undefined => {
      const texts = textsOf(part);
      if (texts === undefined) {
        // A join's or a choice's parts each; a part it does not spell stays itself, or holds what the replacement gives
        // anywhere in it (review round 1's finding 6): a value read at run time, one it cannot tell, the script's own
        // text (any text). Any other (a JSON text whose quotes a replacement may drop, a decoding's mark), the caller reads.
        if (part.kind === "join" || (part.kind === "choice" && part.of.length > 0)) {
          const inner: SpelledName[] = [];
          for (const one of part.kind === "join" ? part.parts : part.of) {
            const made = hole(one);
            if (made === undefined) return undefined;
            inner.push(made);
          }
          return part.kind === "join" ? { kind: "join", parts: inner } : choiceOf(inner);
        }
        if (part !== UNKNOWN_NAME && part !== TELL_PART && part !== OWN_PART) return undefined;
        return choiceOf([part, { kind: "join", parts: [part, filled, part] }]);
      }
      if (texts.some((text) => text.includes(HOLE))) return undefined;
      const results = foldTextCall(name, texts, [patterns, [HOLE]], foldBudget, MAX_CHOICES);
      if (results === undefined) return undefined;
      const choices: SpelledName[] = [];
      for (const result of results) {
        if (typeof result !== "string") return undefined;
        const pieces = result.split(HOLE);
        if (pieces.length === 1) {
          choices.push(textName(result));
          continue;
        }
        const joined: SpelledName[] = [];
        pieces.forEach((piece, i) => {
          if (i > 0) joined.push(filled);
          if (piece !== "") joined.push(textName(piece));
        });
        choices.push(joined.length === 1 ? joined[0]! : { kind: "join", parts: joined });
      }
      return choiceOf(choices);
    };
    return hole(reading);
  };
  /** Whether a value may be a function: the script's own, one it does not follow, or one its reading gives the text of. */
  const mayBeFunction = (node: CallExpression["arguments"][number], ctx: Readers): boolean => {
    if (node.type === "SpreadElement") return true;
    const own = functionsOf(node, ctx);
    if (own.fns.length > 0 || own.unfollowed) return true;
    const seen = new Set<SpelledName>();
    const left: SpelledName[] = [readOf(node, ctx)];
    while (left.length > 0) {
      const next = left.pop()!;
      if (seen.has(next)) continue;
      seen.add(next);
      if (next === FUNCTION_TEXT || seen.size > MAX_ITEMS) return true;
      if (next.kind === "join") left.push(...next.parts);
      else if (next.kind === "choice") left.push(...next.of);
    }
    return false;
  };
  /** Whether a reading may hold a `$` (a replacement's pattern): a text that holds one, or a part the reader does not spell. */
  const mayHoldDollar = (name: SpelledName): boolean => {
    const seen = new Set<SpelledName>();
    const left: SpelledName[] = [name];
    while (left.length > 0) {
      const next = left.pop()!;
      if (seen.has(next)) continue;
      seen.add(next);
      if (seen.size > MAX_ITEMS) return true;
      if (next.kind === "text") {
        if (next.text.includes("$")) return true;
      } else if (next.kind === "join") left.push(...next.parts);
      else if (next.kind === "choice") left.push(...next.of);
      else if (next === OWN_PART || next.kind === "unread") return true;
    }
    return false;
  };
  /** What a folded call's argument may be: a pattern, a number, the texts it is; undefined where the reader cannot tell. */
  const foldArgument = (node: CallExpression["arguments"][number], ctx: Readers): FoldValue[] | undefined => {
    if (node.type === "SpreadElement") return undefined;
    const patterns = patternsOf(node, ctx);
    if (patterns !== undefined) return patterns;
    const number = numberOf(node, ctx);
    if (number !== undefined) return [number];
    const at = unwrap(node);
    if (at.type === "Identifier" && at.name === "undefined" && !ctx.scopes.resolve(at)) return [undefined];
    if (isFunction(at)) return undefined;
    return textsOf(readOf(node, ctx));
  };
  /** The patterns a value is, where it is a pattern the script writes (`/x/g`, `new RegExp('x', 'g')`): undefined for any other value. */
  const patternsOf = (node: AnyNode, ctx: Readers): FoldValue[] | undefined => {
    const at = unwrap(node);
    if (at.type === "Literal" && "regex" in at && at.regex) return [{ source: at.regex.pattern, flags: at.regex.flags }];
    if (at.type !== "NewExpression" && at.type !== "CallExpression") return undefined;
    if (!everyPath(unwrap(at.callee), ctx, (path) => path === "RegExp")) return undefined;
    const [source, flags] = at.arguments;
    const sources = source === undefined ? ["(?:)"] : source.type === "SpreadElement" ? undefined : textsOf(readOf(source, ctx));
    const flagTexts = flags === undefined ? [""] : flags.type === "SpreadElement" ? undefined : textsOf(readOf(flags, ctx));
    if (!sources || !flagTexts || sources.length * flagTexts.length > MAX_CHOICES) return [{ source: "(", flags: "" }];
    return sources.flatMap((one) => flagTexts.map((flag) => ({ source: one, flags: flag })));
  };
  /** A folded call's result as text: the engine's own conversion of it. */
  const foldedText = (value: unknown): SpelledName =>
    value === null
      ? NULL_TEXT
      : value === undefined
        ? UNDEFINED_TEXT
        : typeof value === "object" && !Array.isArray(value)
          ? OBJECT_TEXT
          : textName(String(value));
  /** The list folded calls give (a split's, a match's): in order where there is one; a call that gives none (`null`) adds nothing. */
  const foldedList = (results: readonly unknown[]): TextList => {
    const lists = results.filter((result): result is unknown[] => Array.isArray(result));
    if (lists.length === 1 && results.length === 1 && lists[0]!.length <= MAX_ITEMS) {
      const items = lists[0]!.map(foldedText);
      return { items, any: items.length === 0 ? EMPTY_TEXT : choiceOf(items) };
    }
    const texts = new Set<SpelledName>();
    const seen = new Set<unknown>();
    for (const value of lists.flat()) {
      if (seen.has(value)) continue;
      seen.add(value);
      if (seen.size > MAX_ITEMS) return { any: OWN_PART };
      texts.add(foldedText(value));
    }
    return { any: texts.size === 0 ? EMPTY_TEXT : choiceOf([...texts]) };
  };
  /** A pattern's `exec` on each text, as a text's `match` of it without the global flag gives it. */
  const foldPatternRun = (patterns: readonly FoldValue[], texts: readonly string[]): unknown[] | undefined =>
    foldTextCall(
      "match",
      texts,
      [patterns.map((pattern) => (typeof pattern === "object" ? { source: pattern.source, flags: pattern.flags.replace("g", "") } : pattern))],
      foldBudget,
      MAX_CHOICES,
    );
  /**
   * The language's function's result (FIX-152 round 8, the lead's ruling (A)): a number, a truth, the clock's or
   * chance's value (read at run time), its first argument, an encoding folded on known texts, a JSON text (no name: it
   * holds a quote, a bracket or digits); any other of the language's functions the script's own text where what it
   * reads is. Undefined for a function that is none of the language's.
   */
  const builtinRead = (path: string, args: CallExpression["arguments"], ctx: Readers): SpelledName | undefined => {
    const [first] = args;
    if (RUNTIME_FUNCTIONS.has(path)) return UNKNOWN_NAME;
    if (/^Math\.[A-Za-z0-9_$]+$/.test(path) || NUMBER_FUNCTIONS.has(path)) return NUMBER_TEXT;
    if (BOOLEAN_FUNCTIONS.has(path)) return BOOLEAN_TEXT;
    if (IDENTITY_FUNCTIONS.has(path)) return first === undefined ? UNDEFINED_TEXT : argumentRead(first, ctx);
    const encode = Object.hasOwn(ENCODERS, path) ? ENCODERS[path] : undefined;
    if (encode) {
      const texts = first === undefined ? ["undefined"] : first.type === "SpreadElement" ? undefined : textsOf(readOf(first, ctx));
      const out: SpelledName[] = [];
      for (const text of texts ?? []) {
        try {
          out.push(textName(encode(text)));
        } catch {
          // A lone surrogate: the call throws, and makes no name.
        }
      }
      if (texts !== undefined && out.length > 0) return choiceOf(out);
      if (first === undefined || first.type === "SpreadElement") return derived(args, ctx);
      const input = readOf(first, ctx);
      const made = holesEncoded(input, encode);
      return made === undefined ? kept(derived(args, ctx), [input]) : keptLetters(made, input, "none");
    }
    if (path === "JSON.stringify") return jsonText(first, ctx);
    if (path === "Symbol" || path === "Symbol.for") return textName("Symbol()");
    if (path === "Object.assign") return first === undefined ? tell() : argumentRead(first, ctx);
    // A member read by reflection (FIX-292): of the script's own object or list, its value; else of what it reads.
    if (path === "Reflect.get" && first !== undefined && first.type !== "SpreadElement") {
      const object = objectOf(first, ctx);
      const key = args[1];
      const keys = key === undefined || key.type === "SpreadElement" ? undefined : textsOf(readOf(key, ctx));
      const known = object && !object.map ? textsOf(object.keys) : undefined;
      if (object && !object.map)
        return keys !== undefined && known !== undefined && keys.every((one) => known.includes(one))
          ? object.values
          : choiceOf([object.values, UNDEFINED_TEXT]);
      const list = listOf(first, ctx);
      if (list) return choiceOf([list.any, UNDEFINED_TEXT]);
      return derived(args, ctx);
    }
    // The rest of the language's functions by what they give: an object of their own, `Object(x)` its argument (an
    // object's text where it is none); code run from a text (`eval`, `Function`), what code the analyzer does not see
    // gives (one it cannot tell); any other (`Reflect.get`, `Reflect.apply`, a prototype's method run by `.call`) the
    // script's own text where every input is (derived).
    // An object of their own, of the script's own values; of another's (a prototype of unseen code's object), one the reader cannot tell.
    if (OBJECT_FUNCTIONS.has(path)) return args.length === 0 || derived(args, ctx) === OWN_PART ? OBJECT_TEXT : tell();
    if (path === "Object") return first === undefined || first.type === "SpreadElement" || nullish(first) ? OBJECT_TEXT : argumentRead(first, ctx);
    const root = path.split(".")[0]!;
    // The legacy accessors on a prototype (`String.prototype.__defineGetter__(…)`): nothing, or a function.
    const last = path.split(".").pop()!;
    if (last === "__defineGetter__" || last === "__defineSetter__") return UNDEFINED_TEXT;
    if (last === "__lookupGetter__" || last === "__lookupSetter__") return choiceOf([FUNCTION_TEXT, UNDEFINED_TEXT]);
    if (root === "Date") return UNKNOWN_NAME;
    if (root === "eval" || root === "Function") return tell();
    if (serverGlobal(root)?.id === "ecmascript") return derived(args, ctx);
    return undefined;
  };
  /**
   * A `new` (ruling (A)): a text, a number, a truth, an object (`[object Object]`, a `Map`'s, a `Set`'s), a list's text,
   * a pattern's or an error's text (no name), a date's (read at run time); the script's own class's or constructor's
   * object, whose text its conversion methods make; a platform object's or unseen code's, read at run time.
   */
  const newRead = (at: NewExpression, ctx: Readers): SpelledName => {
    const callee = unwrap(at.callee);
    const paths = pathsOf(callee, ctx);
    const path = paths.length === 1 ? paths[0] : undefined;
    const [first] = at.arguments;
    switch (path) {
      case "String":
        return first === undefined ? EMPTY_TEXT : argumentRead(first, ctx);
      case "Number":
        return NUMBER_TEXT;
      case "Boolean":
        return BOOLEAN_TEXT;
      case "Object":
        return first === undefined ? OBJECT_TEXT : argumentRead(first, ctx);
      case "Array":
        return listText(listOf(at, ctx) ?? { any: tell() });
      case "Set":
      case "Map":
      case "WeakMap":
      case "WeakSet":
        return textName(`[object ${path}]`);
      case "Date":
        return UNKNOWN_NAME;
      case "RegExp":
        return { kind: "join", parts: [textName("/"), first === undefined ? textName("(?:)") : argumentRead(first, ctx), textName("/")] };
      case "Function":
        return FUNCTION_TEXT;
    }
    if (path !== undefined && ERRORS.test(path))
      return { kind: "join", parts: [textName(`${path}: `), first === undefined ? EMPTY_TEXT : argumentRead(first, ctx)] };
    // An object's text is made of what it holds: of its contents (FIX-292).
    const own = about({ contents: at }, ctx, () => ownObjectText(callee, ctx));
    if (own !== undefined) return own;
    if ((unseenCallee(callee, ctx) && !javaPath(callee, ctx)) || platformReceiver(callee, ctx)) return UNKNOWN_NAME;
    return tell();
  };
  /**
   * True where a constructor's prototype written anywhere may give its objects a conversion method: one written under a
   * conversion's name or a name the reader cannot tell, or the prototype given another object (FIX-292: a method of
   * another name makes none). Read once for each constructor, not at each `new` of it (FIX-071).
   */
  const prototypeConversions = new Map<Binding, boolean>();
  const convertsByPrototype = (binding: Binding, ctx: Readers): boolean => {
    const known = prototypeConversions.get(binding);
    if (known !== undefined) return known;
    const parents = parentsOf(ctx.program);
    const conversionKey = (key: AnyNode, computed: boolean): boolean => {
      const name = computed ? undefined : key.type === "Identifier" ? key.name : key.type === "Literal" ? String(key.value) : undefined;
      return name === undefined || CONVERSION_KEYS.has(name);
    };
    const written = binding.references.some((reference) => {
      const member = parents.get(reference);
      if (member?.type !== "MemberExpression" || member.object !== reference || nameOf(member, ctx) !== "prototype") return false;
      const around = parents.get(member);
      if (around?.type === "MemberExpression" && around.object === member) {
        const write = parents.get(around);
        if (!(write?.type === "AssignmentExpression" && write.left === around)) return false;
        return around.computed
          ? nameOf(around, ctx) === undefined || CONVERSION_KEYS.has(nameOf(around, ctx)!)
          : CONVERSION_KEYS.has(nameOf(around, ctx) ?? "");
      }
      if (around?.type === "AssignmentExpression" && around.left === member) {
        const value = unwrap(around.right);
        if (value.type !== "ObjectExpression") return true;
        return value.properties.some((property) => property.type !== "Property" || conversionKey(property.key, property.computed));
      }
      return true;
    });
    prototypeConversions.set(binding, written);
    return written;
  };
  /**
   * The text of an object the script's own class or constructor makes: what its conversion methods (`toString`,
   * `valueOf`) return, else `[object Object]`; one the reader cannot tell besides where a member's name, the class it
   * extends or a prototype written elsewhere may give another. Undefined for a callee that is no such class.
   */
  const ownObjectText = (callee: AnyNode, ctx: Readers, depth = 0): SpelledName | undefined => {
    const classes: AnyNode[] = [];
    const leaf = unwrap(callee);
    if (leaf.type === "ClassExpression") classes.push(leaf);
    else if (leaf.type === "Identifier" && !insideWith(leaf)) {
      const binding = ctx.scopes.resolve(leaf);
      for (const d of binding?.definitions ?? []) {
        if (d.kind === "class") classes.push(d.node);
        else if ((d.kind === "init" || d.kind === "assign") && d.value && unwrap(d.value).type === "ClassExpression") classes.push(unwrap(d.value));
      }
    }
    if (classes.length === 0) {
      const own = functionsOf(callee, ctx);
      if (own.fns.length === 0) return undefined;
      const binding = leaf.type === "Identifier" ? ctx.scopes.resolve(leaf) : undefined;
      const written = binding !== undefined && convertsByPrototype(binding, ctx);
      return written || untold(own) || own.unfollowed ? choiceOf([OBJECT_TEXT, ...(written ? [tell()] : []), ...besides(own)]) : OBJECT_TEXT;
    }
    const out: SpelledName[] = [];
    for (const cls of classes) {
      if (cls.type !== "ClassDeclaration" && cls.type !== "ClassExpression") continue;
      let converts = false;
      for (const member of cls.body.body) {
        if (member.type !== "MethodDefinition" || member.static) continue;
        const key = member.computed
          ? undefined
          : member.key.type === "Identifier"
            ? member.key.name
            : member.key.type === "Literal"
              ? String(member.key.value)
              : undefined;
        if (key === undefined) out.push(tell());
        else if (key === "toString" || key === "valueOf") {
          converts = true;
          out.push(member.kind === "method" ? returnsOf(member.value, ctx) : tell());
        }
      }
      if (!converts) {
        const parent = cls.superClass ? (depth < 8 ? ownObjectText(cls.superClass, ctx, depth + 1) : undefined) : OBJECT_TEXT;
        out.push(parent ?? tell());
      }
    }
    return out.length === 0 ? tell() : choiceOf(out);
  };
  /** A tagged template: `String.raw`'s raw join; what the script's own tag returns; unseen code's, read at run time. */
  const taggedRead = (at: TaggedTemplateExpression, ctx: Readers): SpelledName => {
    const tag = unwrap(at.tag);
    if (everyPath(tag, ctx, (path) => path === "String.raw")) {
      const parts: SpelledName[] = [];
      at.quasi.quasis.forEach((quasi, i) => {
        parts.push(textName(quasi.value.raw));
        const expression = at.quasi.expressions[i];
        if (expression) parts.push(readOf(expression, ctx));
      });
      return { kind: "join", parts };
    }
    const own = ownCallRead(tag, ctx, at);
    if (own !== undefined) return own;
    if (unseenCallee(tag, ctx) && !javaPath(tag, ctx)) return keptCall(at, UNKNOWN_NAME, ctx);
    return keptCall(at, tell(), ctx);
  };
  /**
   * An object literal's text (ruling (A)): `[object Object]`, or what a conversion method it holds returns; one the
   * reader cannot tell besides where a key it cannot read, a getter, `__proto__` or a spread may give another.
   */
  const objectText = (at: Extract<AnyNode, { type: "ObjectExpression" }>, ctx: Readers): SpelledName =>
    about({ contents: at }, ctx, () => objectTextOf(at, ctx));
  const objectTextOf = (at: Extract<AnyNode, { type: "ObjectExpression" }>, ctx: Readers): SpelledName => {
    const out: SpelledName[] = [];
    for (const property of at.properties) {
      if (property.type === "SpreadElement") {
        const inner = objectOf(property.argument, ctx) ? readOf(property.argument, ctx) : tell();
        if (inner !== OBJECT_TEXT) out.push(inner);
        continue;
      }
      const keys = property.computed
        ? textsOf(readOf(property.key, ctx))
        : property.key.type === "Identifier"
          ? [property.key.name]
          : property.key.type === "Literal"
            ? [String(property.key.value)]
            : undefined;
      if (keys === undefined || keys.includes("__proto__")) {
        out.push(tell());
        continue;
      }
      if (!keys.includes("toString") && !keys.includes("valueOf")) continue;
      if (property.kind !== "init") {
        out.push(tell());
        continue;
      }
      const own = functionsOf(property.value, ctx);
      out.push(...own.fns.map((fn) => returnsOf(fn, ctx)), ...besides(own));
    }
    return out.length === 0 ? OBJECT_TEXT : choiceOf([OBJECT_TEXT, ...out]);
  };

  /** The text of a list: its elements joined by commas. */
  const listText = (list: TextList): SpelledName => joinedText(list, textName(","));
  /**
   * A list's elements joined by `separator`: in order where the reader knows them all, else any number of them in any
   * order; an element that is or may be `null` or `undefined` as no text, as the language joins it (round 8).
   */
  const joinedText = (list: TextList, separator: SpelledName): SpelledName => {
    if (!list.items) return repeated(joinedElement(list.any), separator);
    if (list.items.length === 0) return EMPTY_TEXT;
    if (list.items.length === 1) return joinedElement(list.items[0]!);
    const parts: SpelledName[] = [];
    list.items.forEach((item, i) => {
      if (i > 0) parts.push(separator);
      parts.push(joinedElement(item));
    });
    return { kind: "join", parts };
  };
  /**
   * What iterating a value gives: a list's elements, a `Map`'s entries, a known text's characters (in order where it is
   * one); else the script's own text where the value is (ruling (A)), or one the reader cannot tell.
   */
  const elementsOf = (node: AnyNode, ctx: Readers): TextList => {
    const list = listOf(node, ctx);
    if (list) return list;
    const object = objectOf(node, ctx);
    if (object?.map) return { any: { kind: "join", parts: [object.keys, textName(","), object.values] }, pairs: { key: object.keys, value: object.values } };
    const texts = textsOf(readOf(node, ctx));
    if (texts?.length === 1 && [...texts[0]!].length <= MAX_ITEMS) {
      const items = [...texts[0]!].map(textName);
      return { items, any: items.length === 0 ? EMPTY_TEXT : choiceOf(items) };
    }
    const chars = texts && charactersOf(texts);
    if (chars) return { any: chars.length === 0 ? EMPTY_TEXT : choiceOf(chars.map(textName)) };
    // A text the reader does not spell whole: any of the characters it holds (round 8).
    const bound = characterBound([readOf(node, ctx)]);
    return { any: bound ?? derived([node], ctx) };
  };
  /** What `for…in` gives: an object's keys, a list's or a text's indices (digits). */
  const keysOf = (node: AnyNode, ctx: Readers): SpelledName => {
    const object = objectOf(node, ctx);
    if (object) return object.map ? EMPTY_TEXT : object.keys;
    if (listOf(node, ctx)) return NUMBER_TEXT;
    // An object the reader does not follow: keys it cannot tell; a text's are its indexes.
    const reading = readOf(node, ctx);
    if (objectish(reading)) return tell();
    return textsOf(reading) ? NUMBER_TEXT : derived([node], ctx);
  };
  /** The function whose `arguments` a node reads: the nearest around it that is no arrow. */
  const ownerOfArguments = (node: AnyNode, ctx: Readers): AnyNode | undefined => {
    const parents = parentsOf(ctx.program);
    let fn = enclosingFunction(node, parents);
    while (fn?.type === "ArrowFunctionExpression") fn = enclosingFunction(fn, parents);
    return fn;
  };
  /**
   * The arguments each call of the script's own function gives it from position `from` on (its `arguments`, a rest
   * parameter; FIX-292): in order where one call gives them all, else any of them; one the reader cannot tell besides
   * where it does not follow every call (tell: code the analyzer does not see may call it).
   */
  const argumentsList = (fn: AnyNode, from: number, ctx: Readers): TextList => {
    const sites = callSitesOf(fn, ctx);
    const lists: SpelledName[][] = [];
    let loose = sites.escaped;
    for (const { call, offset, apply, bound } of sites.calls) {
      const args = call.arguments;
      const given: SpelledName[] = bound.map((value) => readOf(value, ctx));
      if (apply) {
        const listed = args[1];
        const list = listed === undefined || listed.type === "SpreadElement" ? undefined : listOf(listed, ctx);
        if (list?.items) given.push(...list.items);
        else if (listed !== undefined) {
          loose = true;
          given.push(list ? list.any : tell());
        }
      } else
        for (const arg of args.slice(offset)) {
          if (arg.type !== "SpreadElement") {
            given.push(readOf(arg, ctx));
            continue;
          }
          const list = listOf(arg.argument, ctx);
          if (list?.items) given.push(...list.items);
          else {
            loose = true;
            given.push(list ? list.any : tell());
          }
        }
      lists.push(given.slice(from));
    }
    const any = [...lists.flat(), ...(sites.escaped ? [tell()] : [])];
    return { ...(!loose && lists.length === 1 ? { items: lists[0]! } : {}), any: any.length === 0 ? textName("") : choiceOf(any) };
  };
  /** The list `Array(…)` and `new Array(…)` make: as many empty places as one number says, else the arguments. */
  const arrayOf = (args: CallExpression["arguments"], ctx: Readers): TextList => {
    const [only] = args;
    if (args.length === 1 && only!.type !== "SpreadElement") {
      const size = numberOf(only!, ctx);
      if (size !== undefined)
        return Number.isInteger(size) && size >= 0 && size <= MAX_ITEMS
          ? { items: Array<SpelledName>(size).fill(UNDEFINED_TEXT), any: UNDEFINED_TEXT }
          : { any: UNDEFINED_TEXT };
      return { any: choiceOf([readOf(only!, ctx), UNDEFINED_TEXT]) };
    }
    const items = args.map((a) => argumentRead(a, ctx));
    return items.length === 0 ? { items: [], any: EMPTY_TEXT } : { items, any: choiceOf(items) };
  };
  /** What the script's own generator yields, each value (a `yield*`'s elements); `undefined` for a bare `yield`. */
  const yieldsMemo = new Map<AnyNode, SpelledName>();
  const yieldsOf = (fn: AnyNode, ctx: Readers): SpelledName => {
    const known = yieldsMemo.get(fn);
    if (known) return known;
    const of: SpelledName[] = [];
    const made: SpelledName = { kind: "choice", of };
    yieldsMemo.set(fn, made);
    const candidates: SpelledName[] = [];
    about({ yields: fn }, ctx, () =>
      unreadPast(
        () => of.push(UNREAD_NAME),
        () => {
          if (!isFunction(fn)) return;
          const left: AnyNode[] = [fn.body];
          for (let count = 0; left.length > 0; count++) {
            if (count > MAX_RETURN_NODES) {
              candidates.push(tell());
              break;
            }
            const next = left.pop()!;
            if (next.type === "YieldExpression")
              candidates.push(next.argument ? (next.delegate ? elementsOf(next.argument, ctx).any : readOf(next.argument, ctx)) : UNDEFINED_TEXT);
            for (const child of childrenOf(next)) if (!isFunction(child.node)) left.push(child.node);
          }
        },
      ),
    );
    of.push(...(candidates.length === 0 ? [EMPTY_TEXT] : candidates));
    return made;
  };

  /**
   * A list the reader reads (FIX-152 round 6): an array literal (a spread of a list too), a copy or a change of one
   * (`Array.from`, its mapping, `slice`, `concat`, `filter`, `reverse`, `sort`, `flat`, `values()`, …), `Array.of`,
   * `Object.keys`, `values` and `entries` of an object, a list's `keys()` and `entries()`, a mapping's returns, a
   * text's `split`, a variable that holds lists (what `push` and the like put in it too), an array callback's array.
   * Undefined for any other value: not a list the reader reads.
   */
  const lists = new Map<AnyNode, TextList | null>();
  /** A value read as a list again while it is read so (a list a member of which reads its own keys): its elements, filled once it is read (round 8). */
  const listsNow = new Map<AnyNode, { any: { kind: "choice"; of: SpelledName[] } } | null>();
  const listOf = (node: AnyNode, ctx: Readers): TextList | undefined => {
    const at = unwrap(node);
    const now = listsNow.get(at);
    if (now !== undefined) {
      // Where it is no list in the end, a reader that took it for one asks again (takes).
      takes(at, () => listsNow.has(at) || Boolean(lists.get(at)));
      if (now !== null) return now;
      const filling = { any: { kind: "choice" as const, of: [] as SpelledName[] } };
      listsNow.set(at, filling);
      return filling;
    }
    const known = lists.get(at);
    if (known !== undefined) return known ?? undefined;
    return deeper(() => {
      listsNow.set(at, null);
      let out: TextList | undefined;
      try {
        out = unreadPast(
          () => lists.delete(at),
          () => about({ contents: at }, ctx, () => listFresh(at, ctx)),
        );
      } finally {
        const filling = listsNow.get(at);
        listsNow.delete(at);
        // Read again while it was read: what it holds is what it is, or any of what the value is where it is no list.
        if (filling) filling.any.of.push(out ? out.any : about({ contents: at }, ctx, () => derived([at], ctx)));
      }
      lists.set(at, out ?? null);
      return out;
    });
  };
  const listFresh = (at: AnyNode, ctx: Readers): TextList | undefined => {
    const leaves = wrapped(at);
    if (leaves) {
      const of = leaves.map((leaf) => listOf(leaf, ctx));
      if (of.every((list) => list === undefined)) return undefined;
      return { any: choiceOf(of.map((list) => list?.any ?? tell())) };
    }
    switch (at.type) {
      case "ArrayExpression": {
        let items: SpelledName[] | undefined = [];
        const any: SpelledName[] = [];
        for (const element of at.elements) {
          if (element === null) {
            items?.push(textName(""));
            continue;
          }
          if (element.type === "SpreadElement") {
            const spread = elementsOf(element.argument, ctx);
            if (spread.items && items) items.push(...spread.items);
            else items = undefined;
            any.push(spread.any);
            continue;
          }
          const item = readOf(element, ctx);
          items?.push(item);
          any.push(item);
        }
        return { ...(items && items.length <= MAX_ITEMS ? { items } : {}), any: any.length === 0 ? textName("") : choiceOf(any) };
      }
      case "Identifier": {
        const binding = ctx.scopes.resolve(at);
        // A function's `arguments` (FIX-292): what its calls give it.
        if (!binding && at.name === "arguments" && !insideWith(at)) {
          const fn = ownerOfArguments(at, ctx);
          return fn ? argumentsList(fn, 0, ctx) : undefined;
        }
        if (!binding || insideWith(at)) return undefined;
        // A rest parameter (FIX-292): what its function's calls give it from its place on.
        const definition = binding.kind === "param" ? binding.definitions.find((d) => d.kind === "param") : undefined;
        const fn = definition?.node;
        const rest = fn && isFunction(fn) ? fn.params.findIndex((param) => param.type === "RestElement" && param.argument === definition!.target) : -1;
        if (rest >= 0) return argumentsList(fn!, rest, ctx);
        const given = binding.kind === "param" ? paramList(binding, ctx) : undefined;
        if (given) return given;
        return holdsList(binding, ctx) ? bindingList(binding, ctx) : undefined;
      }
      case "CallExpression":
        return listCall(at, ctx);
      case "MemberExpression":
        return memberList(at, ctx);
      case "NewExpression": {
        if (everyPath(unwrap(at.callee), ctx, (path) => path === "Array")) return arrayOf(at.arguments, ctx);
        // A `Set` of a list's elements: the same elements, each once, in an order the reader does not keep.
        if (!everyPath(unwrap(at.callee), ctx, (path) => path === "Set")) return undefined;
        const [source] = at.arguments;
        if (source === undefined) return { items: [], any: textName("") };
        return { any: source.type === "SpreadElement" ? tell() : elementsOf(source, ctx).any };
      }
      default:
        return undefined;
    }
  };
  /**
   * A list the script keeps in a member of its own object literal (`cfg.fields`, review round 9): the lists the member
   * may hold (literals, or variables the list reader reads with their own fills), where the object has no method,
   * accessor or spread and every use of that member by the variables that hold the object reads the list and changes
   * nothing (a reading method that runs no callback, an element, its length); undefined otherwise, as any other use (an
   * alias, a fill, a write, a callback, the object handed on) may change it.
   */
  const memberList = (at: MemberExpression, ctx: Readers): TextList | undefined => {
    const keyOfMember = (member: MemberExpression): string[] | undefined =>
      member.computed ? textsOf(readOf(member.property, ctx)) : nameOf(member, ctx) === undefined ? undefined : [nameOf(member, ctx)!];
    const parents = parentsOf(ctx.program);
    // A list's element that is a list (`sets[0]`): the lists it may hold, where every use of the list reads it.
    const listed = unwrap(at.object);
    if (at.computed && listed.type === "Identifier" && listOf(listed, ctx)) {
      const binding = ctx.scopes.resolve(listed);
      const elements = elementNodesOf(at.object, ctx, 0);
      if (
        !binding ||
        elements.other ||
        elements.unfollowed ||
        elements.nodes.length === 0 ||
        !usesOnly(binding, (reference) => listReads(reference, parents, ctx))
      )
        return undefined;
      return listsOf(elements.nodes, ctx);
    }
    const key = keyOfMember(at);
    const sources = objectSourcesOf(at.object, ctx);
    if (key === undefined || sources.other || sources.unfollowed || sources.holders.length === 0) return undefined;
    if (sources.nodes.length === 0 || sources.nodes.some((node) => node.type !== "ObjectExpression")) return undefined;
    // An object with a method, an accessor or a spread may fill its member through `this`: not followed.
    const plain = (node: AnyNode): boolean =>
      node.type === "ObjectExpression" &&
      node.properties.every(
        (property) => property.type === "Property" && property.kind === "init" && !property.method && !isFunction(unwrap(property.value as AnyNode)),
      );
    if (!sources.nodes.every(plain)) return undefined;
    const members = memberNodesOf(at, ctx, 0);
    if (members.other || members.unfollowed || members.nodes.length === 0) return undefined;
    const known = memberLists.get(at);
    if (known) return known;
    const unread = sources.holders.filter(
      (holder) =>
        !usesOnly(holder, (reference) => {
          const member = parents.get(reference);
          if (member?.type !== "MemberExpression" || member.object !== reference) return false;
          const other = keyOfMember(member);
          return (other !== undefined && !other.some((name) => key.includes(name))) || listReads(member, parents, ctx);
        }),
    );
    if (unread.length === 0) return listsOf(members.nodes, ctx);
    // A holder used another way (the list stored in another variable, handed on, filled, FIX-292): the lists, and what
    // each holder's uses put into the one at this member, through aliases too (fillsOf).
    if (key.length !== 1) return undefined;
    const of: SpelledName[] = [];
    const list: TextList = { any: { kind: "choice", of } };
    memberLists.set(at, list);
    const lists = listsOf(members.nodes, ctx);
    if (!lists) {
      of.push(tell());
      return list;
    }
    of.push(lists.any);
    for (const holder of unread) of.push(...about({ contents: holder }, ctx, () => fillsOf(holder, lists.any, ctx, [key[0]!]).added));
    return list;
  };
  /** The lists at an object's members that memberList reads with their fills, by the member's node (read once). */
  const memberLists = new Map<AnyNode, TextList>();
  /** The lists of a parameter of the script's own function (`csv(list)`, review round 9): what each call gives it, where every use reads it. */
  const paramList = (binding: Binding, ctx: Readers): TextList | undefined => {
    const sources = paramSources(binding, ctx, 0, true);
    const parents = parentsOf(ctx.program);
    if (sources.other || sources.unfollowed || sources.nodes.length === 0 || !usesOnly(binding, (reference) => listReads(reference, parents, ctx)))
      return undefined;
    return listsOf(sources.nodes, ctx);
  };
  /** The lists of nodes, each a literal list or a variable the list reader reads; undefined where one is not. */
  const listsOf = (nodes: AnyNode[], ctx: Readers): TextList | undefined => {
    if (nodes.some((node) => unwrap(node).type !== "ArrayExpression" && unwrap(node).type !== "Identifier")) return undefined;
    const of = nodes.map((node) => listOf(node, ctx));
    if (of.some((list) => list === undefined)) return undefined;
    return of.length === 1 ? of[0] : { any: choiceOf(of.map((list) => list!.any)) };
  };
  /** Whether every use of a variable but its writes passes `reads`. */
  const usesOnly = (binding: Binding, reads: (reference: AnyNode) => boolean): boolean => {
    const writes = new Set<AnyNode>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
    return binding.references.every((reference) => writes.has(reference) || reads(reference));
  };
  /**
   * Whether a value that is a list is used only to read it (memberList): a reading method that runs no callback (one
   * may fill an element that is a list); its length; an element read, joined or read on the same way where it is a list
   * itself.
   */
  const listReads = (list: AnyNode, parents: ReadonlyMap<AnyNode, AnyNode>, ctx: Readers): boolean => {
    const use = parents.get(list);
    if (use?.type !== "MemberExpression" || use.object !== list) return false;
    const outer = parents.get(use);
    if ((outer?.type === "AssignmentExpression" && outer.left === use) || outer?.type === "UpdateExpression") return false;
    if (use.computed) {
      if (outer?.type === "MemberExpression" && outer.object === use) return listReads(use, parents, ctx);
      return outer?.type === "BinaryExpression" || outer?.type === "TemplateLiteral";
    }
    const name = nameOf(use, ctx);
    if (name === "length") return true;
    return name !== undefined && LIST_READS.has(name) && outer?.type === "CallExpression" && outer.callee === use;
  };
  /** A list a call makes: see listOf. */
  const listCall = (call: CallExpression, ctx: Readers): TextList | undefined => {
    const callee = unwrap(call.callee);
    let args = call.arguments;
    let [first, second] = args;
    const plain = (node: (typeof args)[number] | undefined): AnyNode | undefined => (node === undefined || node.type === "SpreadElement" ? undefined : node);
    const path = pathsOf(callee, ctx).length === 1 ? pathsOf(callee, ctx)[0] : undefined;
    if (path === "Array") return arrayOf(args, ctx);
    if (path === "Array.from") {
      const source = plain(first);
      if (!source) return { any: tell() };
      const fn = plain(second);
      // A text's characters, as `split('')` reads them (round 3): a text the reader does not spell whole keeps its
      // known parts' characters and its other parts, in any order.
      if (second === undefined && !listOf(source, ctx) && !objectOf(source, ctx) && textsOf(readOf(source, ctx)) === undefined)
        return splitOf(readOf(source, ctx), EMPTY_TEXT, false);
      if (second === undefined) return copyOf(elementsOf(source, ctx));
      return { any: fn ? callbackReturns(fn, ctx) : tell() };
    }
    if (path === "Array.of") {
      const items = args.map((a) => (a.type === "SpreadElement" ? tell() : readOf(a, ctx)));
      return items.length === 0 ? { items: [], any: textName("") } : { items, any: choiceOf(items) };
    }
    if (path === "Object.keys" || path === "Object.values" || path === "Object.entries" || path === "Object.getOwnPropertyNames") {
      const source = plain(first);
      if (!source) return { any: tell() };
      const keys = keysOf(source, ctx);
      const values = objectOf(source, ctx)?.values ?? listOf(source, ctx)?.any ?? derived([source], ctx);
      if (path === "Object.keys" || path === "Object.getOwnPropertyNames") return { any: keys };
      if (path === "Object.values") return { any: values };
      return { any: { kind: "join", parts: [keys, textName(","), values] }, pairs: { key: keys, value: values } };
    }
    // What the script's own generator yields, when it is iterated.
    const generators = functionsOf(callee, ctx);
    if (generators.fns.length > 0 && generators.fns.every((fn) => isFunction(fn) && fn.generator))
      return { any: choiceOf([...generators.fns.map((fn) => yieldsOf(fn, ctx)), ...besides(generators)]) };
    if (callee.type !== "MemberExpression") return undefined;
    let name = nameOf(callee, ctx);
    if (name === undefined) return undefined;
    let receiver: AnyNode = callee.object;
    // A method of the language's own run by `.call` or `.apply` (`[].concat.call(x, …)`, round 8): as on its receiver.
    if ((name === "call" || name === "apply") && callee.object.type === "MemberExpression" && builtinOwner(callee.object.object, ctx)) {
      const method = nameOf(callee.object, ctx);
      const [given, ...rest] = args;
      if (method === undefined || given === undefined || given.type === "SpreadElement") return undefined;
      if (name === "apply") {
        const listed = rest[0] === undefined ? undefined : unwrap(rest[0]);
        if (listed !== undefined && (listed.type !== "ArrayExpression" || listed.elements.some((e) => e === null))) return undefined;
        args = listed === undefined ? [] : ((listed as ArrayExpression).elements as CallExpression["arguments"]);
      } else args = rest;
      [first, second] = args;
      name = method;
      receiver = given;
    }
    if (name === "split") {
      if (listOf(receiver, ctx)) return undefined;
      const patterns = first === undefined ? undefined : patternsOf(first, ctx);
      if (patterns !== undefined) {
        // A pattern's cuts, folded where the reader runs it (ruling (A)); else the script's own text it cannot spell.
        const texts = textsOf(readOf(receiver, ctx));
        const limit = second === undefined ? [undefined] : foldArgument(second, ctx);
        const results = texts && limit ? foldTextCall("split", texts, [patterns, limit], foldBudget, MAX_CHOICES) : undefined;
        return results ? foldedList(results) : { any: derived([receiver, first!], ctx) };
      }
      const separator = first === undefined ? undefined : first.type === "SpreadElement" ? tell() : readOf(first, ctx);
      return splitOf(readOf(receiver, ctx), separator, second !== undefined);
    }
    // A text's match, a pattern's run: the strings they give, folded where the reader runs the pattern (ruling (A)).
    if (name === "match" || name === "exec") {
      const [text, pattern] = name === "match" ? [receiver, first] : [first, receiver];
      const patterns = pattern === undefined ? undefined : patternsOf(pattern, ctx);
      if (patterns === undefined || text === undefined || text.type === "SpreadElement") return undefined;
      const texts = textsOf(readOf(text, ctx));
      const results = texts
        ? name === "match"
          ? foldTextCall("match", texts, [patterns], foldBudget, MAX_CHOICES)
          : foldPatternRun(patterns, texts)
        : undefined;
      return results ? foldedList(results) : { any: derived([text, pattern!], ctx) };
    }
    // A `Map`'s keys, values and entries.
    const map = name === "keys" || name === "values" || name === "entries" ? objectOf(receiver, ctx) : undefined;
    if (map?.map) {
      if (name === "keys") return { any: map.keys };
      if (name === "values") return { any: map.values };
      return { any: { kind: "join", parts: [map.keys, textName(","), map.values] }, pairs: { key: map.keys, value: map.values } };
    }
    const list = LIST_METHODS.has(name) ? listOf(receiver, ctx) : undefined;
    if (!list) return undefined;
    switch (name) {
      case "slice":
        return args.length === 0 ? copyOf(list) : { any: list.any };
      case "reverse":
      case "toReversed":
        return list.items ? { items: [...list.items].reverse(), any: list.any } : { any: list.any };
      case "keys":
        return { any: NUMBER_TEXT };
      case "entries":
        return { any: { kind: "join", parts: [NUMBER_TEXT, textName(","), list.any] }, pairs: { key: NUMBER_TEXT, value: list.any } };
      case "values":
        return copyOf(list);
      case "flat":
        // A nested list's elements: its text's parts between commas, at any depth.
        return { any: splitFragments(list.any, [","]) ?? derivedOf([list.any]) };
      case "concat": {
        let items: SpelledName[] | undefined = list.items ? [...list.items] : undefined;
        const any: SpelledName[] = [list.any];
        for (const a of args) {
          const other = a.type === "SpreadElement" ? undefined : listOf(a, ctx);
          if (other) {
            if (other.items && items) items.push(...other.items);
            else items = undefined;
            any.push(other.any);
          } else {
            const item = a.type === "SpreadElement" ? tell() : readOf(a, ctx);
            items?.push(item);
            any.push(item);
          }
        }
        return { ...(items && items.length <= MAX_ITEMS ? { items } : {}), any: choiceOf(any) };
      }
      case "map":
      case "flatMap": {
        const fn = plain(first);
        if (fn && foldReference(fn, ctx)) return { any: markOf(list.any) };
        // `String` gives a text element as it is, another the script's own text the reader does not spell.
        if (fn && everyPath(fn, ctx, (path) => path === "String")) return { any: list.any };
        if (!fn) return { any: tell() };
        return { any: callbackReturns(fn, ctx, name === "map" ? (one) => returnsOf(one, ctx) : (one) => flatReturnsOf(one, ctx)) };
      }
      case "fill":
      case "splice":
      case "toSpliced":
      case "with": {
        // What they put in besides (round 8): `fill`'s value, `splice`'s and `toSpliced`'s items, `with`'s value.
        const from = name === "fill" ? 0 : name === "with" ? 1 : 2;
        const to = name === "fill" ? 1 : name === "with" ? 2 : args.length;
        const inserted = args.slice(from, to).map((a) => argumentRead(a, ctx));
        return { any: choiceOf([list.any, ...inserted]) };
      }
      default:
        // `filter`, `sort`, `flat`, `copyWithin` and the like: elements of the list, in an order the reader does not follow.
        return { any: list.any };
    }
  };
  /** A copy of a list: its elements, in its order. */
  const copyOf = (list: TextList): TextList => ({ ...(list.items ? { items: list.items } : {}), any: list.any, ...(list.pairs ? { pairs: list.pairs } : {}) });
  /**
   * A text split by a separator (FIX-152 round 6): its parts, in order where the text and the separator are one known
   * text each and no limit cuts them (at most MAX_ITEMS kept in order); where either may be several known texts, every
   * part of each; where the text is not, any sequence of its known texts' fragments and its other parts (splitFragments).
   * A separator the reader cannot spell (a pattern) may cut anywhere: the script's own text it cannot spell.
   */
  const splitOf = (text: SpelledName, separator: SpelledName | undefined, limited: boolean): TextList => {
    const by = separator === undefined ? undefined : textsOf(separator);
    const texts = textsOf(text);
    if (separator !== undefined && by === undefined) return { any: derivedOf([text, separator]) };
    if (texts === undefined) {
      if (by === undefined) return { any: text };
      return { any: splitFragments(text, by) ?? derivedOf([text]) };
    }
    const parts = texts.flatMap((one) => (by === undefined ? [one] : by.flatMap((cut) => one.split(cut))));
    if (texts.length === 1 && (by?.length ?? 1) === 1 && !limited && parts.length <= MAX_ITEMS) {
      const items = parts.map(textName);
      return { items, any: items.length === 0 ? textName("") : choiceOf(items) };
    }
    const unique = [...new Set(parts)];
    return { any: unique.length === 0 ? textName("") : choiceOf(unique.map(textName)) };
  };
  /**
   * Whether a variable holds lists: a write of it is one, or it is an array callback's array, or a write of it is
   * another variable that does (an alias, a list method's result of it). Read once for every variable the question
   * reaches, by a worklist, the least answer that holds (no depth, and no answer read while another is in progress).
   */
  const listHolders = new Map<Binding, boolean>();
  const holdsList = (binding: Binding, ctx: Readers): boolean => {
    const known = listHolders.get(binding);
    if (known !== undefined) return known;
    // Each variable reached, with the variables whose lists would make one of its writes a list.
    const users = new Map<Binding, Binding[]>();
    const holding: Binding[] = [];
    const reached = new Set<Binding>([binding]);
    const left: Binding[] = [binding];
    while (left.length > 0) {
      const next = left.pop()!;
      const deps: Binding[] = [];
      if (listWritten(next, deps, ctx)) {
        holding.push(next);
        continue;
      }
      for (const dep of deps) {
        const answer = listHolders.get(dep);
        if (answer === true) holding.push(next);
        if (answer !== undefined) continue;
        let of = users.get(dep);
        if (!of) users.set(dep, (of = []));
        of.push(next);
        if (!reached.has(dep)) {
          reached.add(dep);
          left.push(dep);
        }
      }
    }
    for (const one of reached) listHolders.set(one, false);
    while (holding.length > 0) {
      const next = holding.pop()!;
      if (listHolders.get(next) === true) continue;
      listHolders.set(next, true);
      holding.push(...(users.get(next) ?? []));
    }
    return listHolders.get(binding)!;
  };
  /** Whether a write of a variable is a list by its form (see shapeOf), or it is an array callback's array; `deps` gets the variables its writes stand on. */
  const listWritten = (binding: Binding, deps: Binding[], ctx: Readers): boolean =>
    binding.definitions.some((d) => {
      if ((d.kind === "init" || d.kind === "assign") && d.value) return shapeOf(d.value, deps, ctx);
      if (d.kind === "param" && isFunction(d.node)) {
        const index = d.node.params.findIndex((param) => param.type === "Identifier" && param.name === binding.name);
        const holder = index < 0 ? undefined : callbackHolder(d.node, ctx);
        return (
          holder !== undefined &&
          holder.position === 0 &&
          ((ELEMENT_CALLBACKS.has(holder.name) && index === 2) || ((holder.name === "reduce" || holder.name === "reduceRight") && index === 3))
        );
      }
      return false;
    });
  /**
   * Whether a value is a list by its form (see listOf): an array literal, a list function's or `split`'s result, a list
   * method's of such a value, in a candidate of it; `deps` gets the variables that make it one where they hold lists.
   * By a stack: a chain of list methods is no deeper than one.
   */
  const shapeOf = (node: AnyNode, deps: Binding[], ctx: Readers): boolean => {
    const left: AnyNode[] = [node];
    while (left.length > 0) {
      const at = unwrap(left.pop()!);
      const leaves = wrapped(at);
      if (leaves) {
        left.push(...leaves);
        continue;
      }
      if (at.type === "ArrayExpression") return true;
      if (at.type === "NewExpression" && everyPath(unwrap(at.callee), ctx, (path) => path === "Set")) return true;
      if (at.type === "Identifier") {
        const binding = ctx.scopes.resolve(at);
        if (binding) deps.push(binding);
        continue;
      }
      if (at.type !== "CallExpression") continue;
      const callee = unwrap(at.callee);
      if (everyPath(callee, ctx, (path) => LIST_FUNCTIONS.has(path))) return true;
      if (callee.type !== "MemberExpression") continue;
      const name = nameOf(callee, ctx);
      if (name === "split") return true;
      if (name !== undefined && LIST_METHODS.has(name)) left.push(callee.object);
    }
    return false;
  };
  /**
   * A variable's list: what each write gives it and what code puts into it (`push`, `unshift`, `splice`, `fill`, an
   * element written, the third parameter of a callback over it), in an order the reader knows only where one write
   * gives it all and nothing changes it; a use that may put another value into it (handed to a call that is no reader
   * of it, stored, aliased, returned but from a callback, given to a callback the script does not write there) adds one
   * the reader cannot tell.
   */
  const bindingLists = new Map<Binding, TextList>();
  const bindingList = (binding: Binding, ctx: Readers): TextList => {
    const known = bindingLists.get(binding);
    if (known) return known;
    const of: SpelledName[] = [];
    const list: { items?: readonly SpelledName[]; any: SpelledName; pairs?: TextList["pairs"] } = { any: { kind: "choice", of } };
    bindingLists.set(binding, list);
    const candidates: SpelledName[] = [];
    const written: TextList[] = [];
    const fills = about({ contents: binding }, ctx, () =>
      unreadPast(
        () => of.push(UNREAD_NAME),
        () => {
          for (const d of binding.definitions) {
            if ((d.kind === "init" || d.kind === "assign") && d.value) {
              const value = listOf(d.value, ctx);
              if (value) {
                written.push(value);
                candidates.push(value.any);
              } else candidates.push(derived([d.value], ctx));
            } else if (d.kind === "param" && isFunction(d.node)) {
              const holder = callbackHolder(d.node, ctx);
              const value = holder ? listOf(holder.receiver, ctx) : undefined;
              if (value) written.push(value);
              candidates.push(value?.any ?? tell());
            } else candidates.push(tell());
          }
          return fillsOf(binding, list.any, ctx);
        },
      ),
    );
    candidates.push(...fills.added);
    if (written.length === 1 && binding.definitions.length === 1 && fills.added.length === 0 && !fills.reordered && written[0]!.items)
      list.items = written[0]!.items;
    if (written.length === 1 && binding.definitions.length === 1 && written[0]!.pairs) list.pairs = written[0]!.pairs;
    of.push(...(candidates.length === 0 ? [textName("")] : candidates));
    return list;
  };

  /**
   * The objects a value may be, by their nodes (review round 8: each route to the script's own code below is read as a
   * direct call is): an object literal; an object the script's own constructor makes; through a variable's writes, a
   * loop's elements; a member's value; a list's element; what the script's own function returns; what each call gives
   * a parameter, and a callback's element of the list it is called over; `this` in an own constructor, a class's
   * method, an own object's method. `other` where code the reader does not see may give it (a global, a parameter of a
   * function such code may call, a name inside `with`, a caught value, such code's value); `unfollowed` where the
   * script's own code gives it in a way the reader does not follow. `holders`: the variables the objects are reached
   * through, whose member writes are theirs.
   */
  type Sources = { nodes: AnyNode[]; holders: Binding[]; other: boolean; unfollowed: boolean };
  const noSources = (): Sources => ({ nodes: [], holders: [], other: false, unfollowed: false });
  const addEach = <T>(into: T[], from: readonly T[]): void => {
    for (const one of from) {
      // Full: nothing more is added (FIX-321: a full list is not searched for each of the n parts of a value).
      if (into.length >= MAX_ITEMS) return;
      if (!into.includes(one)) into.push(one);
    }
  };
  const addSources = (into: Sources, from: Sources): void => {
    addEach(into.nodes, from.nodes);
    addEach(into.holders, from.holders);
    into.other ||= from.other;
    into.unfollowed ||= from.unfollowed || from.nodes.length + into.nodes.length > MAX_ITEMS;
  };
  const sourcesMemo = new Map<AnyNode, Sources>();
  /** The objects the script's own generators make, by their calls, and the steps of such objects, by theirs (review round 9). */
  const generatorObjects = new Map<AnyNode, AnyNode[]>();
  const generatorSteps = new Map<AnyNode, Functions>();
  const objectSourcesOf = (node: AnyNode, ctx: Readers, depth = 0): Sources => {
    const at = unwrap(node);
    const known = sourcesMemo.get(at);
    if (known) return takenNow(known, ({ nodes, holders, other, unfollowed }) => `${nodes.length},${holders.length},${other},${unfollowed}`);
    const out = noSources();
    // Read again while it is read: what it holds so far (its other routes give the rest).
    sourcesMemo.set(at, out);
    return whileOpen(out, () => sourcesFresh(at, out, ctx, depth));
  };
  const sourcesFresh = (at: AnyNode, out: Sources, ctx: Readers, depth: number): Sources => {
    const leaves = candidatesOf(at);
    if (leaves === undefined || depth > MAX_FUNCTION_STEPS) {
      out.unfollowed = true;
      return out;
    }
    for (const leaf of leaves) {
      if (leaf.type === "ObjectExpression") out.nodes.push(leaf);
      else if (leaf.type === "NewExpression") {
        if (constructorsOf(leaf.callee, ctx).other) out.other = true;
        else out.nodes.push(leaf);
      } else if (leaf.type === "Identifier") {
        const binding = ctx.scopes.resolve(leaf);
        if (insideWith(leaf) || !binding || binding.kind === "implicit" || binding.kind === "catch") {
          out.other = true;
          continue;
        }
        if (binding.kind === "param") {
          addSources(out, paramSources(binding, ctx, depth));
          continue;
        }
        if (!out.holders.includes(binding)) out.holders.push(binding);
        for (const d of binding.definitions) {
          if ((d.kind === "init" || d.kind === "assign") && d.value && (d.operator ?? "=") === "=") addSources(out, objectSourcesOf(d.value, ctx, depth + 1));
          else if ((d.kind === "init" || d.kind === "assign") && d.value) addSources(out, objectSourcesOf(d.node, ctx, depth + 1));
          else if (d.kind === "iterate" && d.node.type === "ForOfStatement") {
            const head = loopHead(d.node);
            const path = head ? patternPath(head, d.target) : undefined;
            const elements = elementNodesOf(d.node.right, ctx, depth + 1);
            for (const element of elements.nodes) addSources(out, pathSources(element, path, ctx, depth + 1));
            out.other ||= elements.other;
            out.unfollowed ||= elements.unfollowed;
          } else if (d.kind === "pattern") {
            const write = d.node;
            const [pattern, value] =
              write.type === "VariableDeclarator"
                ? [write.id, write.init]
                : write.type === "AssignmentExpression"
                  ? [write.left, write.right]
                  : [undefined, undefined];
            if (pattern && value) addSources(out, pathSources(value, patternPath(pattern, d.target), ctx, depth + 1));
            else out.unfollowed = true;
          }
          // A compound write or an update gives a text or a number; a loop over keys, a text; a function's or a class's
          // name, a function: values of the language's.
        }
      } else if (leaf.type === "MemberExpression") {
        const members = memberNodesOf(leaf, ctx, depth + 1);
        for (const member of members.nodes) addSources(out, objectSourcesOf(member, ctx, depth + 1));
        out.other ||= members.other;
        out.unfollowed ||= members.unfollowed;
      } else if (leaf.type === "CallExpression") {
        const callee = unwrap(leaf.callee);
        const method = callee.type === "MemberExpression" ? nameOf(callee, ctx) : undefined;
        // The object the script's own generator makes (review round 9): its steps are read by the generator.
        const made = method === "call" || method === "apply" ? undefined : functionsOf(callee, ctx, depth + 1);
        if (made && made.fns.length > 0 && made.fns.every((fn) => isFunction(fn) && fn.generator)) {
          generatorObjects.set(leaf, made.fns);
          out.nodes.push(leaf);
          out.other ||= made.other;
          out.unfollowed ||= made.unfollowed;
          continue;
        }
        // A list a call makes is the language's value (its elements are read where they stand).
        if (listOf(leaf, ctx)) continue;
        // An element a list's method gives (`find`, `pop`, `at`, …).
        if (method !== undefined && LIST_ELEMENT_METHODS.has(method) && listOf((callee as MemberExpression).object, ctx)) {
          const elements = elementNodesOf((callee as MemberExpression).object, ctx, depth + 1);
          for (const element of elements.nodes) addSources(out, objectSourcesOf(element, ctx, depth + 1));
          out.other ||= elements.other;
          out.unfollowed ||= elements.unfollowed;
          continue;
        }
        // A step of the script's own generator (`it.next(v)`, review round 9): read where its members are.
        if (method !== undefined && GENERATOR_STEPS.has(method)) {
          const generators = generatorsOf((callee as MemberExpression).object, ctx, depth + 1);
          if (generators) {
            generatorSteps.set(leaf, generators);
            out.nodes.push(leaf);
            out.other ||= generators.other;
            out.unfollowed ||= generators.unfollowed;
            continue;
          }
        }
        // The language's functions: a parse's object is made of its text (the script's own where the text is), a copy's of
        // what it copies; another's object is one the reader cannot tell.
        const paths = pathsOf(callee, ctx);
        if (paths.length > 0 && paths.every((path) => path !== undefined && path !== ANY && serverGlobal(path.split(".")[0]!)?.id === "ecmascript")) {
          const [first] = leaf.arguments;
          const given = first === undefined || first.type === "SpreadElement" ? undefined : unwrap(first);
          if (paths.every((path) => path === "Object.assign"))
            for (const arg of leaf.arguments)
              addSources(out, arg.type === "SpreadElement" ? { ...noSources(), unfollowed: true } : objectSourcesOf(arg, ctx, depth + 1));
          else if (paths.every((path) => path === "JSON.parse") && given !== undefined) {
            // A copy through JSON (`JSON.parse(JSON.stringify(x))`) holds x's members; a parse of the script's own text,
            // the script's own; of another, one the reader cannot tell.
            const copy =
              given.type === "CallExpression" && everyPath(unwrap(given.callee), ctx, (path) => path === "JSON.stringify") ? given.arguments[0] : undefined;
            if (copy !== undefined && copy.type !== "SpreadElement") addSources(out, objectSourcesOf(copy, ctx, depth + 1));
            else if (ownText(readOf(given, ctx))) out.unfollowed = true;
            else out.other = true;
          } else if (paths.every((path) => path === "Object.create") && given !== undefined && leaf.arguments.length === 1) {
            // An object made on a prototype answers with that one's members (FIX-292); on none, with none.
            if (!nullish(given)) addSources(out, objectSourcesOf(given, ctx, depth + 1));
          } else if (paths.some((path) => path === "Object.create" || path === "Object.fromEntries" || path === "JSON.parse")) out.other = true;
          continue;
        }
        const own = functionsOf(method === "call" || method === "apply" ? (callee as MemberExpression).object : callee, ctx, depth + 1);
        out.other ||= own.other;
        out.unfollowed ||= own.unfollowed;
        for (const fn of own.fns) for (const value of returnNodesOf(fn)) addSources(out, objectSourcesOf(value, ctx, depth + 1));
        if (own.fns.length === 0 && !own.unfollowed) out.other = true;
      } else if (leaf.type === "ThisExpression") addSources(out, thisSources(leaf, ctx));
      // A value of the language's (a list, a text, a number, a function): its members are the language's; a module's
      // namespace, `super`, `new.target`: another's.
      else if (!LANGUAGE_VALUES.has(leaf.type)) out.other = true;
    }
    return out;
  };
  /** A loop's head where it is one name (`for (var r of rows)`). */
  const loopHead = (loop: Extract<AnyNode, { type: "ForOfStatement" | "ForInStatement" }>): AnyNode | undefined =>
    loop.left.type === "VariableDeclaration" ? loop.left.declarations[0]?.id : loop.left;
  /** The nodes the script's own function returns (an arrow's body); none of an async function or a generator's. */
  const returnNodesOf = (fn: AnyNode): AnyNode[] => {
    if (!isFunction(fn) || fn.async || fn.generator) return [];
    if (fn.type === "ArrowFunctionExpression" && fn.expression) return [fn.body];
    const out: AnyNode[] = [];
    const left: AnyNode[] = [fn.body];
    for (let count = 0; left.length > 0 && count <= MAX_RETURN_NODES; count++) {
      const next = left.pop()!;
      if (next.type === "ReturnStatement") {
        if (next.argument) out.push(next.argument);
        continue;
      }
      for (const child of childrenOf(next)) if (!isFunction(child.node)) left.push(child.node);
    }
    return out;
  };
  /** The nodes the script's own generator yields or returns (review round 9); a `yield*`'s are not followed. Read once. */
  const yieldNodesMemo = new Map<AnyNode, { nodes: AnyNode[]; unfollowed: boolean }>();
  const yieldNodesOf = (fn: AnyNode): { nodes: AnyNode[]; unfollowed: boolean } => {
    const known = yieldNodesMemo.get(fn);
    if (known) return known;
    const out = { nodes: [] as AnyNode[], unfollowed: false };
    yieldNodesMemo.set(fn, out);
    if (!isFunction(fn)) {
      out.unfollowed = true;
      return out;
    }
    const left: AnyNode[] = [fn.body];
    for (let count = 0; left.length > 0; count++) {
      if (count > MAX_RETURN_NODES) {
        out.unfollowed = true;
        return out;
      }
      const next = left.pop()!;
      if ((next.type === "YieldExpression" || next.type === "ReturnStatement") && next.argument) {
        if (next.type === "YieldExpression" && next.delegate) out.unfollowed = true;
        else out.nodes.push(next.argument);
      }
      for (const child of childrenOf(next)) if (!isFunction(child.node)) left.push(child.node);
    }
    return out;
  };
  /** What `this` may be: in an own constructor or a class's method, the objects it makes; in an own object's method, that object. */
  const thisSources = (at: AnyNode, ctx: Readers): Sources => {
    const out = noSources();
    const parents = parentsOf(ctx.program);
    let fn = enclosingFunction(at, parents);
    while (fn?.type === "ArrowFunctionExpression") fn = enclosingFunction(fn, parents);
    const holder = fn ? parents.get(fn) : undefined;
    // A method written on a constructor's prototype (`F.prototype.m = function`, `F.prototype = { m: function }`): its objects.
    const prototypeOf = (member: AnyNode | undefined): AnyNode | undefined =>
      member?.type === "MemberExpression" && nameOf(member, ctx) === "prototype" ? member.object : undefined;
    const written =
      holder?.type === "AssignmentExpression" && holder.right === fn && holder.left.type === "MemberExpression" ? prototypeOf(holder.left.object) : undefined;
    const literal = holder?.type === "Property" && holder.value === fn ? parents.get(holder) : undefined;
    const assigned = literal ? parents.get(literal) : undefined;
    const given = assigned?.type === "AssignmentExpression" && assigned.right === literal ? prototypeOf(assigned.left) : undefined;
    if (written ?? given) {
      const ctors = constructorsOf((written ?? given)!, ctx);
      out.nodes.push(...ctors.nodes);
      out.other = ctors.other;
    } else if (holder?.type === "MethodDefinition" && !holder.static) {
      const cls = parents.get(parents.get(holder)!);
      if (cls) out.nodes.push(cls);
      else out.other = true;
    } else if (holder?.type === "Property" && holder.value === fn) {
      const object = parents.get(holder);
      if (object?.type === "ObjectExpression") {
        out.nodes.push(object);
        const around = parents.get(object);
        if (around?.type === "VariableDeclarator" && around.init === object && around.id.type === "Identifier") {
          const binding = ctx.scopes.resolve(around.id);
          if (binding) out.holders.push(binding);
        }
      } else out.other = true;
    } else if (fn && isFunction(fn) && !instancesCalled(fn, ctx)) out.nodes.push(fn);
    else {
      // A function run only as an element of the script's own `arguments` or list (`arguments[0]()`, `fs[0]()`; FIX-292,
      // review round 1's finding 2): `this` is that object, not the global object.
      const sites = fn && isFunction(fn) ? callSitesOf(fn, ctx) : undefined;
      const receivers =
        sites && !sites.escaped && sites.calls.length > 0
          ? sites.calls.map(({ call, offset }) => {
              const callee = unwrap(call.callee);
              if (call.type !== "CallExpression" || offset !== 0 || callee.type !== "MemberExpression" || !callee.computed) return undefined;
              const object = unwrap(callee.object);
              const own = object.type === "Identifier" && object.name === "arguments" && !ctx.scopes.resolve(object);
              return own || listOf(object, ctx) !== undefined ? object : undefined;
            })
          : undefined;
      if (receivers?.every((receiver) => receiver !== undefined)) out.nodes.push(...(receivers as AnyNode[]));
      else out.other = true;
    }
    return out;
  };
  /** Whether the script's own function is called but by `new` (its `this` is then another's), or by code the reader does not follow. */
  const instancesCalled = (fn: AnyNode, ctx: Readers): boolean => {
    const sites = callSitesOf(fn, ctx);
    return sites.escaped || sites.calls.length === 0 || sites.calls.some(({ call }) => call.type !== "NewExpression");
  };
  /** The objects at a pattern's path off a value (a destructuring's, a loop head's): its members' and elements' nodes, step by step. */
  const pathSources = (value: AnyNode, path: ReadonlyArray<number | string> | undefined, ctx: Readers, depth: number): Sources => {
    // A path the reader does not follow (a computed key, a default, a rest): another's where the value may be, else the
    // script's own it does not follow.
    if (path === undefined) {
      const whole = objectSourcesOf(value, ctx, depth + 1);
      return { ...noSources(), other: whole.other, unfollowed: whole.unfollowed || whole.nodes.length > 0 || whole.holders.length > 0 };
    }
    let nodes: AnyNode[] = [value];
    const out = noSources();
    for (const step of path) {
      const next: AnyNode[] = [];
      for (const node of nodes) {
        const inner = typeof step === "number" ? elementNodesOf(node, ctx, depth + 1) : membersOf(node, [step], ctx, depth + 1);
        next.push(...inner.nodes);
        out.other ||= inner.other;
        out.unfollowed ||= inner.unfollowed;
      }
      nodes = next.slice(0, MAX_ITEMS);
    }
    for (const node of nodes) addSources(out, objectSourcesOf(node, ctx, depth + 1));
    return out;
  };
  /**
   * A member's value nodes (memberNodesOf): of the objects its object may be, the members of its name (every member
   * where the reader does not know the name), what the variables they are reached through write there; a list's
   * element. A getter gives what it returns.
   */
  const memberNodesOf = (member: MemberExpression, ctx: Readers, depth: number): Sources => {
    if (listOf(member.object, ctx) && member.computed) return elementNodesOf(member.object, ctx, depth + 1);
    const key = member.computed ? textsOf(keyRead(member.property, ctx)) : nameOf(member, ctx) === undefined ? undefined : [nameOf(member, ctx)!];
    return membersOf(member.object, key, ctx, depth);
  };
  /** A member's name by its value: one still being read, or past the reader's bound where it is asked, may read otherwise later (loses). */
  const keyRead = (property: AnyNode, ctx: Readers): SpelledName => {
    const name = readOf(property, ctx);
    if (name === UNREAD_NAME || inProgress(name)) loses();
    return name;
  };
  const membersOf = (object: AnyNode, key: readonly string[] | undefined, ctx: Readers, depth: number): Sources => {
    const out = noSources();
    const sources = objectSourcesOf(object, ctx, depth + 1);
    out.other = sources.other;
    out.unfollowed = sources.unfollowed;
    const take = (name: string | undefined, value: AnyNode | null | undefined, getter = false): void => {
      if (!value || (key !== undefined && name !== undefined && !key.includes(name))) return;
      if (getter) out.nodes.push(...returnNodesOf(value));
      else out.nodes.push(value);
    };
    for (const source of sources.nodes) {
      // A generator's object holds the language's methods; a step, what the generator yields or returns as its value.
      if (generatorObjects.has(source)) continue;
      const generators = generatorSteps.get(source);
      if (generators) {
        if (key === undefined || key.includes("value"))
          for (const fn of generators.fns) {
            const values = yieldNodesOf(fn);
            out.nodes.push(...values.nodes);
            out.unfollowed ||= values.unfollowed;
          }
        continue;
      }
      if (source.type === "ObjectExpression") {
        for (const property of source.properties) {
          if (property.type === "SpreadElement") {
            const inner = objectSourcesOf(property.argument, ctx, depth + 1);
            out.other ||= inner.other;
            out.unfollowed ||= inner.unfollowed || inner.nodes.length > 0;
            continue;
          }
          const name = property.computed
            ? undefined
            : property.key.type === "Identifier"
              ? property.key.name
              : property.key.type === "Literal"
                ? String(property.key.value)
                : undefined;
          take(name, property.value as AnyNode, property.kind === "get");
        }
        // What a method of the literal writes on `this` (`add: function (t) { this.q += t; }`, round 3): members of it.
        const own = thisWritesOf(source, ctx);
        for (const { name, assign } of own.writes) take(name, assign.operator === "=" || LOGICAL_ASSIGNMENTS.has(assign.operator) ? assign.right : assign);
        if (own.unfollowed) out.unfollowed = true;
        continue;
      }
      const members = source.type === "NewExpression" ? instanceOf(source, ctx) : constructorMembers(source, ctx);
      out.other ||= members.unknown;
      for (const [name, values] of members.byName) for (const value of values) take(name, value);
    }
    for (const holder of sources.holders) {
      const written = memberValues(holder, ctx);
      for (const [name, values] of written.byName) for (const value of values) take(name, value);
      if (holderHanded(holder, ctx)) out.other = true;
    }
    return out;
  };
  /** Whether the reader knows every object a value may be (FIX-292): one at least, each the script's own literal or `new`. */
  const knownWhole = (object: AnyNode, ctx: Readers): boolean => {
    const sources = objectSourcesOf(object, ctx);
    return (
      !sources.other &&
      !sources.unfollowed &&
      sources.nodes.length > 0 &&
      sources.nodes.every((node) => node.type === "ObjectExpression" || node.type === "NewExpression")
    );
  };
  /** Whether a value's objects may have a prototype the script writes (`o.__proto__ = p`, a literal's `__proto__`): its members are that one's too. */
  const protoWritten = (object: AnyNode, ctx: Readers): boolean => membersOf(object, ["__proto__"], ctx, 0).nodes.length > 0;
  /**
   * Whether a member `name` of a value may be no function but a prototype's (FIX-292): no object the value may be holds
   * one (each the script's own and known whole), or each one it holds is a value no function of the script's is, known
   * whole (another such member, a literal). Only a prototype then gives a function there, the language's (which the
   * reader reads by its name first) or one code the analyzer does not see writes, a value it cannot tell.
   */
  const missingMember = (object: AnyNode, name: string, ctx: Readers): boolean => {
    if (/^\d+$/.test(name) || !knownWhole(object, ctx) || protoWritten(object, ctx)) return false;
    const members = membersOf(object, [name], ctx, 0);
    if (members.other || members.unfollowed) return false;
    return members.nodes.every((node) => {
      const own = functionsOf(node, ctx, 1);
      return own.fns.length === 0 && !own.other && !own.unfollowed;
    });
  };
  /** Whether a variable that holds an object is used but for its members (handed on): code the reader does not follow may write them. Read once for each. */
  const handedHolders = new Map<Binding, boolean>();
  /**
   * Whether each of the script's own functions a call may run takes the argument at `index` by a parameter whose every
   * use reads or calls a member of it (FIX-292): none writes one, or hands it on.
   */
  const readingParameters = (call: CallExpression, index: number, ctx: Readers): boolean => {
    if (index < 0 || call.arguments.slice(0, index).some((a) => a.type === "SpreadElement")) return false;
    const own = functionsOf(call.callee, ctx);
    if (untold(own) || own.unfollowed || own.fns.length === 0) return false;
    const parents = parentsOf(ctx.program);
    return own.fns.every((fn) => {
      if (!isFunction(fn) || readsArguments(fn)) return false;
      const param = fn.params[index];
      if (param === undefined) return true;
      const binding = param.type === "Identifier" ? ctx.scopes.resolve(param) : undefined;
      if (!binding || binding.kind !== "param") return false;
      return binding.references.every((reference) => {
        if (reference === param) return true;
        const member = parents.get(reference);
        if (member?.type !== "MemberExpression" || member.object !== reference) return false;
        const use = parents.get(member);
        return !(
          (use?.type === "AssignmentExpression" && use.left === member) ||
          use?.type === "UpdateExpression" ||
          (use?.type === "UnaryExpression" && use.operator === "delete")
        );
      });
    });
  };
  const holderHanded = (holder: Binding, ctx: Readers): boolean => {
    let answer = handedHolders.get(holder);
    if (answer === undefined) {
      const parents = parentsOf(ctx.program);
      const writes = new Set<AnyNode>([...holder.declarations, ...holder.definitions.map((d) => d.target)]);
      answer = holder.references.some((reference) => {
        const member = parents.get(reference);
        if (!writes.has(reference) && member?.type === "CallExpression" && member.arguments.includes(reference as never)) {
          // Read by the language's function, which writes none of its members (FIX-292): no hand-off.
          const paths = pathsOf(unwrap(member.callee), ctx);
          const one = paths.length === 1 ? paths[0] : undefined;
          if (
            one !== undefined &&
            (READ_ONLY_FUNCTIONS.has(one) ||
              READING_FUNCTIONS.has(one) ||
              LIST_FUNCTIONS.has(one) ||
              (one === "Object.assign" && member.arguments[0] !== reference))
          )
            return false;
          // Handed to the script's own function whose parameter there only reads its members (FIX-292): no hand-off.
          if (readingParameters(member, member.arguments.indexOf(reference as never), ctx)) return false;
        }
        return !writes.has(reference) && !(member?.type === "MemberExpression" && member.object === reference);
      });
      handedHolders.set(holder, answer);
    }
    return answer;
  };
  /**
   * An object of the objects a value may be (objectSourcesOf), for the readers that take an object's keys and values
   * whole: each member's name and value; one the reader cannot tell, or the script's own text it cannot spell, where
   * the sources say. Undefined where the value may be no such object.
   */
  const sourcesObject = (node: AnyNode, ctx: Readers): TextObject | undefined => {
    const sources = objectSourcesOf(node, ctx);
    if (sources.nodes.length === 0 && !sources.unfollowed) return undefined;
    const keys: SpelledName[] = [];
    const values: SpelledName[] = [];
    // The values, as one choice an append on `this` reads after (thisWriteValue).
    const held: SpelledName = { kind: "choice", of: values };
    const keep = (name: SpelledName, value: AnyNode | null | undefined, getter = false): void => {
      keys.push(name);
      if (!value) return;
      values.push(getter ? returnsOf(value, ctx) : readOf(value, ctx));
    };
    for (const source of sources.nodes) {
      if (generatorObjects.has(source)) {
        for (const name of GENERATOR_STEPS) keep(textName(name), undefined);
        values.push(FUNCTION_TEXT);
        continue;
      }
      const generators = generatorSteps.get(source);
      if (generators) {
        keys.push(textName("value"), textName("done"));
        values.push(stepValue(generators, ctx), BOOLEAN_TEXT);
        continue;
      }
      if (source.type === "ObjectExpression") {
        for (const property of source.properties) {
          if (property.type === "SpreadElement") {
            const inner = objectOf(property.argument, ctx);
            keys.push(inner?.keys ?? derived([property.argument], ctx));
            values.push(inner?.values ?? derived([property.argument], ctx));
            continue;
          }
          const name = property.computed
            ? readOf(property.key, ctx)
            : textName(property.key.type === "Identifier" ? property.key.name : property.key.type === "Literal" ? String(property.key.value) : "");
          keep(name, property.value as AnyNode, property.kind === "get");
        }
        const own = thisWritesOf(source, ctx);
        for (const { name, assign } of own.writes) {
          keys.push(name === undefined ? tell() : textName(name));
          values.push(thisWriteValue(assign, held, ctx));
        }
        if (own.unfollowed) values.push(OWN_PART);
        continue;
      }
      const members = source.type === "NewExpression" ? instanceOf(source, ctx) : constructorMembers(source, ctx);
      for (const [name, nodes] of members.byName) for (const value of nodes) keep(textName(name), value);
      if (members.unknown) {
        keys.push(tell());
        values.push(tell());
      }
    }
    for (const holder of sources.holders) for (const [name, nodes] of memberValues(holder, ctx).byName) for (const value of nodes) keep(textName(name), value);
    if (sources.other) {
      keys.push(tell());
      values.push(tell());
    }
    if (sources.unfollowed) {
      keys.push(OWN_PART);
      values.push(OWN_PART);
    }
    return { keys: keys.length === 0 ? EMPTY_TEXT : choiceOf(keys), values: values.length === 0 ? EMPTY_TEXT : values.length === 1 ? values[0]! : held };
  };
  /**
   * What the methods of an object literal write on `this` (`add: function (t) { this.q += t; }`, FIX-292 round 3): each
   * member's name (undefined where the reader cannot read it) and the assignment, a function's own `this` only (no
   * arrow's). Read once a literal; past MAX_RETURN_NODES nodes in a method, the rest is unfollowed.
   */
  const thisWritesMemo = new Map<AnyNode, { writes: Array<{ name: string | undefined; assign: AssignmentExpression }>; unfollowed: boolean }>();
  const thisWritesOf = (literal: AnyNode, ctx: Readers): { writes: Array<{ name: string | undefined; assign: AssignmentExpression }>; unfollowed: boolean } => {
    const known = thisWritesMemo.get(literal);
    if (known) return known;
    const out = { writes: [] as Array<{ name: string | undefined; assign: AssignmentExpression }>, unfollowed: false };
    thisWritesMemo.set(literal, out);
    if (literal.type !== "ObjectExpression") return out;
    const parents = parentsOf(ctx.program);
    for (const property of literal.properties) {
      if (property.type === "SpreadElement" || !isFunction(property.value) || property.value.type === "ArrowFunctionExpression") continue;
      const left: AnyNode[] = [(property.value as Extract<AnyNode, { body: unknown }>).body as AnyNode];
      for (let steps = 0; left.length > 0; steps++) {
        if (steps > MAX_RETURN_NODES) {
          out.unfollowed = true;
          break;
        }
        const next = left.pop()!;
        if (next.type === "ThisExpression") {
          const member = parents.get(next);
          const assign = member ? parents.get(member) : undefined;
          if (member?.type === "MemberExpression" && member.object === next && assign?.type === "AssignmentExpression" && assign.left === member)
            out.writes.push({ name: nameOf(member, ctx), assign });
          continue;
        }
        for (const child of childrenOf(next)) if (!isFunction(child.node) || child.node.type === "ArrowFunctionExpression") left.push(child.node);
      }
    }
    return out;
  };
  /** What a write on `this` thisWritesOf found gives the member: `=`'s value, an append after what the object holds (`held`), a number. */
  const thisWriteValue = (assign: AssignmentExpression, held: SpelledName, ctx: Readers): SpelledName =>
    assign.operator === "=" || LOGICAL_ASSIGNMENTS.has(assign.operator)
      ? readOf(assign.right, ctx)
      : assign.operator === "+="
        ? { kind: "join", parts: [held, readOf(assign.right, ctx)] }
        : NUMBER_TEXT;
  /** A list's element nodes: an array literal's, what is put into a variable's list, a copy's, a mapping's returns, an own function's returned list's. */
  const elementNodesOf = (node: AnyNode, ctx: Readers, depth: number): Sources => {
    const out = noSources();
    const leaves = candidatesOf(unwrap(node));
    if (depth > MAX_FUNCTION_STEPS || leaves === undefined) return { ...out, unfollowed: true };
    for (const leaf of leaves) {
      // A variable's elements are the same at each of its uses: n writes from itself (`rows = rows.concat(x)`) ask them once, not n times.
      const binding = leaf.type === "Identifier" && !insideWith(leaf) ? ctx.scopes.resolve(leaf) : undefined;
      addSources(
        out,
        askedOnce(elementsMemo, binding ?? leaf, depth, () => elementsOfLeaf(leaf, ctx, depth)),
      );
    }
    return out;
  };
  const elementsMemo = new Map<AnyNode | Binding, Array<Asked<Sources> | undefined>>();
  /** The elements of every one of the nodes (elementNodesOf), read once for the same nodes. */
  const elementsOfAllMemo = new Map<string, Array<Asked<Sources> | undefined>>();
  const elementsOfAll = (nodes: readonly AnyNode[], ctx: Readers, depth: number): Sources =>
    askedOnce(elementsOfAllMemo, nodesKey(nodes), depth, () => {
      const out = noSources();
      for (const node of nodes) addSources(out, elementNodesOf(node, ctx, depth));
      return out;
    });
  const elementsOfLeaf = (at: AnyNode, ctx: Readers, depth: number): Sources => {
    const out = noSources();
    if (at.type === "MemberExpression") {
      const members = memberNodesOf(at, ctx, depth + 1);
      addSources(out, elementsOfAll(members.nodes, ctx, depth + 1));
      out.other ||= members.other;
      out.unfollowed ||= members.unfollowed;
      return out;
    }
    if (at.type === "NewExpression" && everyPath(unwrap(at.callee), ctx, (path) => path === "Array")) {
      for (const arg of at.arguments) if (arg.type !== "SpreadElement") out.nodes.push(arg);
      return out;
    }
    if (at.type === "ArrayExpression") {
      for (const element of at.elements) {
        if (!element) continue;
        if (element.type === "SpreadElement") addSources(out, elementNodesOf(element.argument, ctx, depth + 1));
        else out.nodes.push(element);
      }
      return out;
    }
    if (at.type === "Identifier") {
      const binding = insideWith(at) ? undefined : ctx.scopes.resolve(at);
      // A function's own `arguments` (FIX-292, review round 1's finding 2): what each call of it gives.
      if (!binding && at.name === "arguments") {
        const owner = ownerOfArguments(at, ctx);
        if (!owner) return { ...out, other: true };
        const sites = callSitesOf(owner, ctx);
        out.other = sites.escaped;
        for (const { call, offset, apply, bound } of sites.calls) {
          out.nodes.push(...bound);
          const args = apply ? call.arguments.slice(1, 2) : call.arguments.slice(offset);
          for (const arg of args) {
            if (apply || arg.type === "SpreadElement") addSources(out, elementNodesOf(arg.type === "SpreadElement" ? arg.argument : arg, ctx, depth + 1));
            else out.nodes.push(arg);
          }
        }
        return out;
      }
      if (!binding || binding.kind === "implicit" || binding.kind === "catch") return { ...out, other: true };
      if (binding.kind === "param") {
        const sources = paramSources(binding, ctx, depth, true);
        for (const list of sources.nodes) addSources(out, elementNodesOf(list, ctx, depth + 1));
        out.other ||= sources.other;
        out.unfollowed ||= sources.unfollowed;
        return out;
      }
      for (const d of binding.definitions) {
        if ((d.kind === "init" || d.kind === "assign") && d.value && (d.operator ?? "=") === "=") addSources(out, elementNodesOf(d.value, ctx, depth + 1));
        else if (d.kind === "iterate" || d.kind === "pattern" || d.kind === "catch") out.unfollowed = true;
      }
      // What each use puts into it.
      const parents = parentsOf(ctx.program);
      for (const reference of binding.references) {
        const member = parents.get(reference);
        const call = member ? parents.get(member) : undefined;
        if (member?.type === "MemberExpression" && member.object === reference && call?.type === "CallExpression" && call.callee === member) {
          const name = nameOf(member, ctx);
          if (name !== undefined && FILLING_METHODS.has(name)) {
            const from = name === "splice" ? 2 : 0;
            for (const arg of call.arguments.slice(from)) {
              if (arg.type === "SpreadElement") addSources(out, elementNodesOf(arg.argument, ctx, depth + 1));
              else out.nodes.push(arg);
            }
          }
        } else if (member?.type === "MemberExpression" && member.object === reference && call?.type === "AssignmentExpression" && call.left === member)
          out.nodes.push(call.right);
      }
      return out;
    }
    if (at.type === "CallExpression") {
      const callee = unwrap(at.callee);
      const method = callee.type === "MemberExpression" ? nameOf(callee, ctx) : undefined;
      if (method !== undefined && LIST_COPIES.has(method)) {
        addSources(out, elementNodesOf((callee as MemberExpression).object, ctx, depth + 1));
        if (method === "concat")
          for (const arg of at.arguments) {
            const inner = arg.type === "SpreadElement" ? arg.argument : arg;
            if (listOf(inner, ctx)) addSources(out, elementNodesOf(inner, ctx, depth + 1));
            else out.nodes.push(inner);
          }
        return out;
      }
      if (method === "map" || method === "flatMap") {
        const own = at.arguments[0] && at.arguments[0].type !== "SpreadElement" ? functionsOf(at.arguments[0], ctx, depth + 1) : undefined;
        if (!own) return { ...out, other: true };
        out.other = untold(own);
        out.unfollowed = own.unfollowed;
        for (const fn of own.fns) out.nodes.push(...returnNodesOf(fn));
        return out;
      }
      const own = functionsOf(method === "call" || method === "apply" ? (callee as MemberExpression).object : callee, ctx, depth + 1);
      out.other = untold(own) || (own.fns.length === 0 && !own.unfollowed);
      out.unfollowed = own.unfollowed;
      for (const fn of own.fns) for (const value of returnNodesOf(fn)) addSources(out, elementNodesOf(value, ctx, depth + 1));
      return out;
    }
    return LANGUAGE_VALUES.has(at.type) || at.type === "ObjectExpression" || at.type === "NewExpression" ? out : { ...out, other: true };
  };
  /**
   * What a parameter's object may be (objectSourcesOf): of an array callback, an element of the list it is called over;
   * of the script's own function, what each call gives it there (a `bind`'s argument too) and its default; `other`
   * where code the reader does not see may call the function. `lists`: the lists themselves (elementNodesOf reads them).
   */
  const paramSources = (binding: Binding, ctx: Readers, depth: number, lists = false): Sources => {
    const out = noSources();
    const definition = binding.definitions.find((d) => d.kind === "param");
    const fn = definition?.node;
    if (!fn || !isFunction(fn)) return { ...out, other: true };
    const index = fn.params.findIndex((param) => param === definition.target || (param.type === "AssignmentPattern" && param.left === definition.target));
    if (index < 0) return { ...out, other: true };
    const take = (value: AnyNode): void => (lists ? void out.nodes.push(value) : addSources(out, objectSourcesOf(value, ctx, depth + 1)));
    const param = fn.params[index]!;
    if (param.type === "AssignmentPattern") take(param.right);
    const holder = callbackHolder(fn, ctx);
    if (holder && languageCallback(holder)) {
      if (holder.position === 0 && index === 0 && (ELEMENT_CALLBACKS.has(holder.name) || holder.name === "sort")) {
        const elements = elementNodesOf(holder.receiver, ctx, depth + 1);
        for (const element of elements.nodes) take(element);
        out.other ||= elements.other;
        out.unfollowed ||= elements.unfollowed;
      } else out.other = true;
      return out;
    }
    const sites = callSitesOf(fn, ctx);
    if (sites.escaped) out.other = true;
    for (const { call, offset, apply, bound } of sites.calls) {
      if (index < bound.length) {
        take(bound[index]!);
        continue;
      }
      const at = index - bound.length + offset;
      const args = call.arguments;
      if (apply || args.slice(0, at + 1).some((a) => a.type === "SpreadElement")) out.unfollowed = true;
      else if (at < args.length) take(args[at]!);
    }
    return out;
  };
  /** Whether a callback's holder is the language's method that gives it its arguments (an array callback, `sort`, `replace`, `Array.from`, `then`). */
  const languageCallback = (holder: NonNullable<ReturnType<typeof callbackHolder>>): boolean =>
    holder.name === "Array.from" ||
    ELEMENT_CALLBACKS.has(holder.name) ||
    ["reduce", "reduceRight", "sort", "replace", "replaceAll", "then", "forEach"].includes(holder.name);
  /** What an object a variable or a literal holds gives: its keys and its values (an own literal's, what code writes into it). */
  const objects = new Map<AnyNode, TextObject | null>();
  const objectOf = (node: AnyNode, ctx: Readers): TextObject | undefined => {
    const at = unwrap(node);
    const known = objects.get(at);
    if (known !== undefined) {
      // A variable's object read again while it is read (its member written with its own keys): its object, being filled.
      const binding = known === null && at.type === "Identifier" ? ctx.scopes.resolve(at) : undefined;
      const filling = binding ? bindingObjects.get(binding) : undefined;
      return filling ?? known ?? undefined;
    }
    return deeper(() => {
      objects.set(at, null);
      const out = unreadPast(
        () => objects.delete(at),
        () => about({ contents: at }, ctx, () => objectFresh(at, ctx)),
      );
      objects.set(at, out ?? null);
      return out;
    });
  };
  const objectFresh = (at: AnyNode, ctx: Readers): TextObject | undefined => {
    let out: TextObject | undefined;
    if (at.type === "ObjectExpression") {
      const keys: SpelledName[] = [];
      const values: SpelledName[] = [];
      for (const property of at.properties) {
        if (property.type === "SpreadElement") {
          const inner = objectOf(property.argument, ctx);
          keys.push(inner?.keys ?? tell());
          values.push(inner?.values ?? tell());
          continue;
        }
        keys.push(
          property.computed
            ? readOf(property.key, ctx)
            : property.key.type === "Identifier"
              ? textName(property.key.name)
              : property.key.type === "Literal"
                ? textName(String(property.key.value))
                : tell(),
        );
        values.push(property.kind === "init" && !property.method ? readOf(property.value, ctx) : tell());
      }
      // What a method of the literal writes on `this` (round 3): its members too, an append after what the object holds.
      const held: SpelledName = { kind: "choice", of: values };
      const own = thisWritesOf(at, ctx);
      for (const { name, assign } of own.writes) {
        keys.push(name === undefined ? tell() : textName(name));
        values.push(thisWriteValue(assign, held, ctx));
      }
      if (own.unfollowed) values.push(OWN_PART);
      out = { keys: keys.length === 0 ? textName("") : choiceOf(keys), values: values.length === 0 ? textName("") : values.length === 1 ? values[0]! : held };
    } else if (at.type === "NewExpression" && everyPath(unwrap(at.callee), ctx, (path) => path === "Map")) {
      out = mapOf(at.arguments[0], ctx);
    } else if (at.type === "NewExpression" && !constructorsOf(at.callee, ctx).other) {
      // An object the script's own constructor makes (review round 8): its members' names and values.
      const made = instanceOf(at, ctx);
      const keys = [...made.byName.keys()].map(textName);
      const values = [...made.byName.values()].flat().map((value) => readOf(value, ctx));
      if (made.unknown) {
        keys.push(tell());
        values.push(tell());
      }
      out = { keys: keys.length === 0 ? EMPTY_TEXT : choiceOf(keys), values: values.length === 0 ? EMPTY_TEXT : choiceOf(values) };
    } else if (at.type === "CallExpression") {
      // A copy of objects (`Object.assign`), an object of entries (`Object.fromEntries`), an object frozen (ruling (A)).
      const paths = pathsOf(unwrap(at.callee), ctx);
      const path = paths.length === 1 ? paths[0] : undefined;
      const args = at.arguments;
      const [first] = args;
      if (path === "Object.assign") {
        const parts = args.map((a) => (a.type === "SpreadElement" ? undefined : objectOf(a, ctx)));
        out =
          parts.length === 0
            ? undefined
            : { keys: choiceOf(parts.map((part) => part?.keys ?? tell())), values: choiceOf(parts.map((part) => part?.values ?? tell())) };
      } else if (path === "Object.fromEntries") {
        const list = first === undefined || first.type === "SpreadElement" ? undefined : listOf(first, ctx);
        out = list?.pairs ? { keys: list.pairs.key, values: list.pairs.value } : { keys: tell(), values: tell() };
      } else if (path !== undefined && IDENTITY_FUNCTIONS.has(path) && first !== undefined && first.type !== "SpreadElement") out = objectOf(first, ctx);
      // What the script's own function returns (review round 8).
      else if (path === undefined || serverGlobal(path.split(".")[0]!)?.id !== "ecmascript") out = sourcesObject(at, ctx);
    } else if (at.type === "Identifier" && !insideWith(at)) {
      const binding = ctx.scopes.resolve(at);
      if (binding && binding.definitions.some((d) => (d.kind === "init" || d.kind === "assign") && d.value && objectOf(d.value, ctx) !== undefined))
        out = bindingObject(binding, ctx);
      // A parameter's: what each call gives it, a callback's element (review round 8).
      else if (binding?.kind === "param") out = sourcesObject(at, ctx);
    } else if (at.type === "MemberExpression" || at.type === "ThisExpression") out = sourcesObject(at, ctx);
    return out;
  };
  /** A `Map`'s keys and values: of a list of `[key, value]` lists, of entries, of another `Map`; ones the reader cannot tell of any other value. */
  const newMap = (node: AnyNode, ctx: Readers): boolean => {
    const at = unwrap(node);
    return at.type === "NewExpression" && everyPath(unwrap(at.callee), ctx, (path) => path === "Map");
  };
  const mapOf = (source: CallExpression["arguments"][number] | undefined, ctx: Readers): TextObject => {
    if (source === undefined) return { keys: EMPTY_TEXT, values: EMPTY_TEXT, map: true };
    if (source.type === "SpreadElement") return { keys: tell(), values: tell(), map: true };
    const at = unwrap(source);
    if (at.type === "ArrayExpression") {
      const keys: SpelledName[] = [];
      const values: SpelledName[] = [];
      for (const element of at.elements) {
        const entry = element && element.type !== "SpreadElement" ? unwrap(element) : undefined;
        if (entry?.type === "ArrayExpression") {
          const [key, value] = entry.elements;
          keys.push(key ? argumentRead(key, ctx) : UNDEFINED_TEXT);
          values.push(value ? argumentRead(value, ctx) : UNDEFINED_TEXT);
        } else {
          keys.push(tell());
          values.push(tell());
        }
      }
      return { keys: keys.length === 0 ? EMPTY_TEXT : choiceOf(keys), values: values.length === 0 ? EMPTY_TEXT : choiceOf(values), map: true };
    }
    const other = objectOf(at, ctx);
    if (other?.map) return other;
    const list = listOf(at, ctx);
    if (list?.pairs) return { keys: list.pairs.key, values: list.pairs.value, map: true };
    if (list) {
      const parts = splitFragments(list.any, [","]) ?? derivedOf([list.any]);
      return { keys: parts, values: parts, map: true };
    }
    return { keys: tell(), values: tell(), map: true };
  };
  const bindingObjects = new Map<Binding, TextObject>();
  const bindingObject = (binding: Binding, ctx: Readers): TextObject => {
    const known = bindingObjects.get(binding);
    if (known) return known;
    const keyOf: SpelledName[] = [];
    const valueOf: SpelledName[] = [];
    const map = binding.definitions.every((d) => (d.kind === "init" || d.kind === "assign") && d.value !== undefined && newMap(d.value, ctx));
    const object: TextObject = { keys: { kind: "choice", of: keyOf }, values: { kind: "choice", of: valueOf }, ...(map ? { map: true as const } : {}) };
    bindingObjects.set(binding, object);
    const keys: SpelledName[] = [];
    const values: SpelledName[] = [];
    const fills = about({ contents: binding }, ctx, () =>
      unreadPast(
        () => {
          keyOf.push(UNREAD_NAME);
          valueOf.push(UNREAD_NAME);
        },
        () => {
          for (const d of binding.definitions) {
            const value = (d.kind === "init" || d.kind === "assign") && d.value ? objectOf(d.value, ctx) : undefined;
            keys.push(value?.keys ?? tell());
            values.push(value?.values ?? tell());
          }
          return fillsOf(binding, object.values, ctx);
        },
      ),
    );
    keys.push(...fills.keys);
    values.push(...fills.added);
    keyOf.push(...(keys.length === 0 ? [textName("")] : keys));
    valueOf.push(...(values.length === 0 ? [textName("")] : values));
    return object;
  };

  /**
   * What code puts into a container a variable holds, by each use of the variable that is not a write of it: a filling
   * method's values (`push`, `unshift`, `splice`'s items, `fill`, `set`, `add`, also run by `.call` or `.apply`), a
   * member written (its key and its value; by a compound assignment, the member grown), the language's writing function's
   * (`Object.defineProperty`'s value, `Reflect.set`'s, `Object.assign`'s sources), and a use that may put any value into
   * it: handed to a call that is no reader of it, called, or stored where the reader does not follow it. A write through
   * another name for it is one into it (FIX-292, the review's round 9 finding 1(c)): an alias (a variable it is written
   * to), the parameter of the script's own function it is handed to, the array parameter of an element callback run over
   * it, the call of the script's own function that returns it, and a member or an element of the script's own object or
   * list that holds it, read back through the variables that hold that one (to MAX_HOLD_DEPTH levels); each is read the
   * same way, once. Reads (a member, a reading method's call, a loop over it, an operand, a spread, a reading function's
   * or a decoder's argument, put into a container a variable of the script holds, the script's top-level `return`) add
   * nothing; `reverse`, `sort`, `shift`, `pop` and `delete` change its order, and so does a write through another name.
   * A use the reader still does not follow adds a part it cannot spell: one it cannot tell where a run-time read or unseen
   * code may reach the container, else the script's own text (tell).
   */
  const fillsOf = (
    binding: Binding,
    element: SpelledName,
    ctx: Readers,
    at: readonly string[] = [],
  ): { added: SpelledName[]; keys: SpelledName[]; reordered: boolean } => {
    const parents = parentsOf(ctx.program);
    const added: SpelledName[] = [];
    const keys: SpelledName[] = [];
    let reordered = false;
    let escaped = false;
    // What holds the container: a node whose value is it (path []), or the script's own object or list that holds it at a
    // path of members (a member's name, ANY_MEMBER for an element or a member by a name the reader cannot tell).
    const items: Array<{ node: AnyNode; path: readonly string[] }> = [];
    const seenNodes = new Map<AnyNode, Set<string>>();
    let count = 0;
    const hold = (node: AnyNode, path: readonly string[]): void => {
      if (path.length > MAX_HOLD_DEPTH || ++count > MAX_USES) {
        escaped = true;
        return;
      }
      const key = path.join("\u0000");
      let paths = seenNodes.get(node);
      if (!paths) seenNodes.set(node, (paths = new Set()));
      if (paths.has(key)) return;
      paths.add(key);
      items.push({ node, path });
    };
    /** Another variable that holds the container (path []) or an object or a list that holds it: its uses read it too. */
    const holdBinding = (id: AnyNode | null | undefined, path: readonly string[]): boolean => {
      const other = id?.type === "Identifier" && !insideWith(id) ? ctx.scopes.resolve(id) : undefined;
      if (!other || other.kind === "implicit" || other.kind === "catch") return false;
      if (path.length === 0 && other !== binding) reordered = true;
      const writes = new Set<AnyNode>([...other.declarations, ...other.definitions.map((d) => d.target)]);
      for (const reference of other.references) if (!writes.has(reference)) hold(reference, path);
      return true;
    };
    /** The parameter at `index` of each of the script's own functions a callee may be: another holder. */
    const ownParameters = (callee: AnyNode, index: number, path: readonly string[]): boolean => {
      const own = functionsOf(callee, ctx);
      if (untold(own) || own.unfollowed || own.fns.length === 0 || index < 0) return false;
      return own.fns.every((fn) => {
        if (!isFunction(fn) || readsArguments(fn) || fn.params.slice(0, index + 1).some((param) => param.type === "RestElement")) return false;
        const param = fn.params[index];
        // A parameter it has not: the value goes nowhere.
        return param === undefined || (param.type === "Identifier" && holdBinding(param, path));
      });
    };
    /** What the script's own function a `return` stands in gives its calls: they hold it too; the top level's goes to the wrapper. */
    const returned = (at: AnyNode, path: readonly string[]): boolean => {
      const fn = enclosingFunction(at, parents);
      if (!fn) return true;
      if (callbackFunction(fn, parents, ctx)) return path.length === 0;
      const sites = callSitesOf(fn, ctx);
      if (sites.escaped || (isFunction(fn) && (fn.async || fn.generator))) return false;
      for (const { call } of sites.calls) hold(call, path);
      return true;
    };
    const value = (a: CallExpression["arguments"][number]): SpelledName =>
      a.type === "SpreadElement" ? (listOf(a.argument, ctx)?.any ?? tell()) : readOf(a, ctx);
    const keyOf = (property: { computed: boolean; key: AnyNode }): string =>
      property.computed
        ? textsOf(readOf(property.key, ctx))?.length === 1
          ? textsOf(readOf(property.key, ctx))![0]!
          : ANY_MEMBER
        : property.key.type === "Identifier"
          ? property.key.name
          : property.key.type === "Literal"
            ? String(property.key.value)
            : ANY_MEMBER;
    const writes = new Set<AnyNode>([...binding.declarations, ...binding.definitions.map((d) => d.target)]);
    // The container the variable holds, or one it holds at the members `at` (a list in an object's member, FIX-292).
    for (const reference of binding.references) if (!writes.has(reference)) hold(reference, at);
    while (items.length > 0) {
      const { node: reference, path } = items.pop()!;
      let child: AnyNode = reference;
      let parent = parents.get(child);
      // The value goes where a choice's branch, a logical operand, a comma's last expression or parentheses go.
      for (;;) {
        if (
          parent &&
          (parent.type === "ParenthesizedExpression" ||
            parent.type === "ChainExpression" ||
            parent.type === "LogicalExpression" ||
            (parent.type === "ConditionalExpression" && parent.test !== child) ||
            (parent.type === "SequenceExpression" && parent.expressions[parent.expressions.length - 1] === child))
        ) {
          [child, parent] = [parent, parents.get(parent)];
          continue;
        }
        break;
      }
      if (!parent) continue;
      // Where the container is kept in another object or list: only what reads it back there, or hands that on, matters.
      if (path.length > 0) {
        if (!heldUse(child, parent, path)) escaped = true;
        continue;
      }
      switch (parent.type) {
        case "MemberExpression": {
          if (parent.object !== child) continue;
          // The chain of members off the container, to what reads, calls or writes its last.
          let top: AnyNode = parent;
          let holder = parents.get(top);
          while (
            holder &&
            (holder.type === "ParenthesizedExpression" || holder.type === "ChainExpression" || (holder.type === "MemberExpression" && holder.object === top))
          )
            [top, holder] = [holder, parents.get(holder)];
          const last = unwrap(top);
          if (holder?.type === "CallExpression" && holder.callee === top) {
            const method = last.type === "MemberExpression" ? nameOf(last, ctx) : undefined;
            if (method === undefined) {
              escaped = true;
              continue;
            }
            const args = holder.arguments;
            if (FILLING_METHODS.has(method)) {
              reordered = true;
              const from = method === "splice" ? 2 : method === "set" ? 1 : 0;
              const to = method === "fill" || method === "add" ? 1 : args.length;
              if (method !== "copyWithin") for (const a of args.slice(from, to)) added.push(value(a));
              if (method === "set" && args[0] !== undefined) keys.push(value(args[0]));
            } else if (REORDERING_METHODS.has(method)) reordered = true;
            else if (ELEMENT_CALLBACKS.has(method) || method === "reduce" || method === "reduceRight" || method === "sort") {
              const fn = args[0];
              if (fn === undefined || fn.type === "SpreadElement" || foldReference(fn, ctx) || everyPath(fn, ctx, (path) => READING_FUNCTIONS.has(path))) {
                if (method === "sort") reordered = true;
                continue;
              }
              // The callback's array parameter is another name for the container (FIX-292).
              const at = method === "reduce" || method === "reduceRight" ? 3 : method === "sort" ? -1 : 2;
              const own = functionsOf(fn, ctx);
              if (untold(own) || own.unfollowed) escaped = true;
              else
                for (const callback of own.fns) {
                  if (!isFunction(callback) || readsArguments(callback)) escaped = true;
                  else if (at >= 0 && callback.params.slice(0, at + 1).some((param) => param.type === "RestElement")) escaped = true;
                  else if (at >= 0 && callback.params[at] !== undefined && !holdBinding(callback.params[at], [])) escaped = true;
                }
              if (method === "sort") reordered = true;
            } else if (last === parent && (parent.computed || typeof (Array.prototype as unknown as Record<string, unknown>)[method] !== "function")) {
              // A function the container holds, run as its element or its method (`fs[0]()`, round 3): its `this` is the
              // container, another name for it; a function the reader does not follow may fill it as its code does.
              const own = functionsOf(last, ctx);
              if (untold(own) || own.unfollowed) escaped = true;
              for (const fn of own.fns) {
                if (!isFunction(fn) || fn.type === "ArrowFunctionExpression") continue;
                const left: AnyNode[] = [fn.body];
                for (let steps = 0; left.length > 0; steps++) {
                  if (steps > MAX_RETURN_NODES) {
                    escaped = true;
                    break;
                  }
                  const next = left.pop()!;
                  if (next.type === "ThisExpression") hold(next, path);
                  else
                    for (const inner of childrenOf(next)) if (!isFunction(inner.node) || inner.node.type === "ArrowFunctionExpression") left.push(inner.node);
                }
              }
            }
          } else if (holder?.type === "AssignmentExpression" && holder.left === top) {
            reordered = true;
            if (last === parent && parent.computed) keys.push(readOf(parent.property, ctx));
            else if (last === parent && parent.property.type === "Identifier") keys.push(textName(parent.property.name));
            else keys.push(tell());
            added.push(
              holder.operator === "+="
                ? { kind: "join", parts: [element, readOf(holder.right, ctx)] }
                : holder.operator === "="
                  ? readOf(holder.right, ctx)
                  : derivedOf([element, readOf(holder.right, ctx)]),
            );
          } else if (holder?.type === "UpdateExpression" && holder.argument === top) {
            reordered = true;
            added.push(NUMBER_TEXT);
          } else if (holder?.type === "UnaryExpression" && holder.operator === "delete") reordered = true;
          continue;
        }
        case "CallExpression":
        case "NewExpression": {
          if (parent.callee === child) {
            escaped = true;
            continue;
          }
          const callee = unwrap(parent.callee);
          if (
            parent.type === "CallExpression" &&
            (everyPath(callee, ctx, (path) => READING_FUNCTIONS.has(path) || LIST_FUNCTIONS.has(path)) || decoderOf(parent, ctx) !== undefined)
          )
            continue;
          const position = parent.arguments.indexOf(child as (typeof parent.arguments)[number]);
          const args = parent.arguments;
          if (parent.type === "CallExpression" && callee.type === "MemberExpression") {
            const method = nameOf(callee, ctx) ?? "";
            // An argument of a text's or a list's method (`a.concat(parts)`, `s.split(p)`), or put into a container a
            // variable of the script holds (`all.push(parts)`), whose own reading checks its fills: only where the
            // receiver's methods are the language's (review round 1's finding 3); the script's own function a method may
            // be is followed below, whatever its name, and another's method may fill it.
            if (
              (TEXT_METHODS.has(method) || LIST_METHODS.has(method) || FILLING_METHODS.has(method)) &&
              !ownMethod(callee, ctx) &&
              languageReceiver(callee.object, ctx)
            )
              continue;
            // A filling method of the language's run on it (`Array.prototype.push.call(list, v)`, FIX-292).
            const filling = unwrap(callee.object).type === "MemberExpression" ? nameOf(unwrap(callee.object) as MemberExpression, ctx) : undefined;
            if (
              (method === "call" || method === "apply") &&
              position === 0 &&
              filling !== undefined &&
              FILLING_METHODS.has(filling) &&
              builtinOwner((unwrap(callee.object) as MemberExpression).object, ctx)
            ) {
              reordered = true;
              const rest = args.slice(1);
              if (method === "call") for (const a of rest.slice(filling === "splice" ? 2 : 0)) added.push(value(a));
              else {
                const given = rest[0];
                const list = given === undefined || given.type === "SpreadElement" ? undefined : listOf(given, ctx);
                added.push(list ? list.any : tell());
              }
              continue;
            }
            // Another method of the language's run on it (`[].concat.call(list)`): a read, or a reordering; one that hands
            // it to a callback (`forEach`'s array parameter) goes on below.
            if (
              (method === "call" || method === "apply") &&
              position === 0 &&
              filling !== undefined &&
              !ELEMENT_CALLBACKS.has(filling) &&
              filling !== "reduce" &&
              filling !== "reduceRight" &&
              builtinOwner((unwrap(callee.object) as MemberExpression).object, ctx)
            ) {
              if (REORDERING_METHODS.has(filling) || filling === "sort") reordered = true;
              continue;
            }
            // A function of the language's run by `.call` or `.apply` that writes none of its arguments
            // (`String.fromCharCode.apply(null, codes)`, FIX-292): a read.
            if ((method === "call" || method === "apply") && position > 0) {
              const fnPaths = pathsOf(unwrap(callee.object), ctx);
              const fnPath = fnPaths.length === 1 ? fnPaths[0] : undefined;
              if (
                fnPath !== undefined &&
                fnPath !== ANY &&
                !fnPath.includes(".prototype") &&
                serverGlobal(fnPath.split(".")[0]!)?.id === "ecmascript" &&
                !WRITING_LANGUAGE_FUNCTIONS.has(fnPath)
              )
                continue;
            }
          }
          // The language's writing function (`Object.defineProperty(list, i, { value: v })`, `Reflect.set`, FIX-292).
          if (parent.type === "CallExpression" && position >= 0) {
            const paths = pathsOf(callee, ctx);
            const one = paths.length === 1 ? paths[0] : undefined;
            // Read by the language's function, which changes none of it (`Object.assign(copy, list)`'s source); or given
            // back by it (`Object.freeze(list)`), whose value holds it too.
            if (one !== undefined && ((one === "Object.assign" && position > 0) || READ_ONLY_FUNCTIONS.has(one) || /^(?:Math|Number)\.[A-Za-z]+$/.test(one)))
              continue;
            if (one !== undefined && position === 0 && SAME_OBJECT_FUNCTIONS.has(one)) {
              hold(parent, []);
              continue;
            }
          }
          if (parent.type === "CallExpression" && position === 0) {
            const paths = pathsOf(callee, ctx);
            const one = paths.length === 1 ? paths[0] : undefined;
            if (one === "Object.defineProperty" || one === "Reflect.defineProperty" || one === "Reflect.set") {
              reordered = true;
              const [, key, given] = args;
              keys.push(key === undefined || key.type === "SpreadElement" ? tell() : readOf(key, ctx));
              if (one === "Reflect.set") added.push(given === undefined || given.type === "SpreadElement" ? UNDEFINED_TEXT : readOf(given, ctx));
              else {
                const descriptor = given === undefined || given.type === "SpreadElement" ? undefined : objectOf(given, ctx);
                added.push(descriptor ? descriptor.values : tell());
              }
              continue;
            }
            if (one === "Object.assign") {
              reordered = true;
              for (const source of args.slice(1)) {
                const from = source.type === "SpreadElement" ? undefined : objectOf(source, ctx);
                added.push(from ? from.values : tell());
                keys.push(from ? from.keys : tell());
              }
              continue;
            }
          }
          // Handed to the script's own function: its parameter is another name for the container (FIX-292).
          if (position >= 0 && !args.slice(0, position).some((a) => a.type === "SpreadElement")) {
            const run = callee.type === "MemberExpression" && nameOf(callee, ctx) === "call";
            if (ownParameters(run ? (callee as MemberExpression).object : callee, position - (run ? 1 : 0), [])) continue;
          }
          escaped = true;
          continue;
        }
        case "VariableDeclarator":
          // Written to another variable: an alias (FIX-292).
          if (parent.init === child && holdBinding(parent.id, [])) continue;
          escaped = true;
          continue;
        case "AssignmentExpression": {
          // A member that held it given another value (`o.list = []`): no fill of it.
          if (parent.left === child) continue;
          // A compound assignment's operand is read into a new value (`e += p`); `=` and a logical one store it.
          if (parent.right === child && parent.operator !== "=" && !LOGICAL_ASSIGNMENTS.has(parent.operator)) continue;
          const target = unwrap(parent.left);
          const statement = parents.get(parent)?.type === "ExpressionStatement";
          // Written to another variable, or as a member of the script's own object a variable holds (FIX-292).
          if (parent.right === child && statement && target.type === "Identifier" && holdBinding(target, [])) continue;
          if (parent.right === child && statement && target.type === "MemberExpression" && unwrap(target.object).type === "Identifier") {
            const member = target.computed ? (nameOf(target, ctx) ?? ANY_MEMBER) : (nameOf(target, ctx) ?? ANY_MEMBER);
            if (!platformValue(target.object, ctx) && holdBinding(unwrap(target.object), [member])) continue;
          }
          escaped = true;
          continue;
        }
        case "Property":
          // A member of the script's own object literal: read back through it (FIX-292).
          if (parent.value === child && parents.get(parent)?.type === "ObjectExpression" && parent.kind === "init") {
            hold(parents.get(parent)!, [keyOf(parent)]);
            continue;
          }
          escaped = true;
          continue;
        case "ArrayExpression":
          // An element of the script's own list literal: read back through it (FIX-292).
          hold(parent, [ANY_MEMBER]);
          continue;
        case "ReturnStatement":
          // A callback's return goes to its method's result, which the reader reads as the callback's returns; the script's
          // own function's to its calls (FIX-292); the top level's to the wrapper, which reads it.
          if (!returned(parent, [])) escaped = true;
          continue;
        case "ArrowFunctionExpression":
          if (!(parent.body === child && returned(child, []))) escaped = true;
          continue;
        case "SpreadElement":
        case "ForOfStatement":
        case "ForInStatement":
        case "BinaryExpression":
        case "UnaryExpression":
        case "TemplateLiteral":
        case "IfStatement":
        case "WhileStatement":
        case "DoWhileStatement":
        case "ForStatement":
        case "SwitchStatement":
        case "SwitchCase":
        case "ExpressionStatement":
          continue;
        case "ConditionalExpression":
          if (parent.test !== child) escaped = true;
          continue;
        default:
          escaped = true;
      }
    }
    if (escaped) {
      added.push(tell());
      keys.push(tell());
    }
    return { added, keys, reordered: reordered || escaped };

    /**
     * A use of an object or a list that holds the container at `path` (FIX-292): a member or an element of it read where
     * the path goes (that member holds the rest of the path), a copy of it, an element callback's element or a loop's
     * variable over it, stored, handed to the script's own function, returned; its other members, a reading function's
     * argument and an operand change nothing. False where the use may hand it on to code the reader does not follow.
     */
    function heldUse(child: AnyNode, parent: AnyNode, path: readonly string[]): boolean {
      const [first, ...rest] = path;
      switch (parent.type) {
        case "MemberExpression": {
          if (parent.object !== child) return true;
          const name = parent.computed ? nameOf(parent, ctx) : nameOf(parent, ctx);
          const around = parents.get(parent);
          const called = around?.type === "CallExpression" && around.callee === parent;
          // A member given another value (`o.list = []`): no fill of the container.
          if (around?.type === "AssignmentExpression" && around.left === parent) return true;
          if (!called) {
            // A member of it: where the path goes, it holds the rest; another one (its own), nothing.
            if (first === ANY_MEMBER || name === undefined || name === first || (parent.computed && first === ANY_MEMBER)) hold(parent, rest);
            return true;
          }
          const method = name ?? "";
          const args = around.arguments;
          // A copy, or the list itself (`slice`, `concat`, `filter`, …): it holds the container where this one does.
          if (LIST_COPIES.has(method) || method === "reverse" || method === "sort") {
            hold(around, path);
            return true;
          }
          // An element: an element method's value, an element callback's element parameter.
          if (first === ANY_MEMBER && LIST_ELEMENT_METHODS.has(method)) {
            hold(around, rest);
            return true;
          }
          if (first === ANY_MEMBER && (ELEMENT_CALLBACKS.has(method) || method === "reduce" || method === "reduceRight")) {
            const fn = args[0];
            if (fn === undefined || fn.type === "SpreadElement") return true;
            const own = functionsOf(fn, ctx);
            if (untold(own) || own.unfollowed) return false;
            const at = method === "reduce" || method === "reduceRight" ? 1 : 0;
            return own.fns.every(
              (callback) =>
                isFunction(callback) &&
                !readsArguments(callback) &&
                (callback.params[at] === undefined || (callback.params[at]!.type === "Identifier" && holdBinding(callback.params[at], rest))),
            );
          }
          // Its own methods that read it, or fill it with another value (`list.push(x)`): nothing of the container's. The
          // script's own function of that name may hand it on (review round 1's finding 3).
          if (ownMethod(around.callee, ctx)) return false;
          return TEXT_METHODS.has(method) || LIST_READS.has(method) || FILLING_METHODS.has(method) || REORDERING_METHODS.has(method) || method === "forEach";
        }
        case "VariableDeclarator":
          return parent.init !== child || holdBinding(parent.id, path);
        case "AssignmentExpression": {
          if (parent.right !== child) return true;
          if (parent.operator !== "=" && !LOGICAL_ASSIGNMENTS.has(parent.operator)) return true;
          const target = unwrap(parent.left);
          if (parents.get(parent)?.type !== "ExpressionStatement") return false;
          if (target.type === "Identifier") return holdBinding(target, path);
          if (target.type === "MemberExpression" && unwrap(target.object).type === "Identifier" && !platformValue(target.object, ctx))
            return holdBinding(unwrap(target.object), [nameOf(target, ctx) ?? ANY_MEMBER, ...path]);
          return false;
        }
        case "Property":
          if (parent.value !== child || parents.get(parent)?.type !== "ObjectExpression" || parent.kind !== "init") return parent.value !== child;
          hold(parents.get(parent)!, [keyOf(parent), ...path]);
          return true;
        case "ArrayExpression":
          hold(parent, [ANY_MEMBER, ...path]);
          return true;
        case "ForOfStatement": {
          if (parent.right !== child) return true;
          const head = loopHead(parent);
          return first !== ANY_MEMBER || head?.type !== "Identifier" || holdBinding(head, rest);
        }
        case "CallExpression":
        case "NewExpression": {
          if (parent.callee === child) return false;
          const callee = unwrap(parent.callee);
          if (parent.type === "CallExpression" && (everyPath(callee, ctx, (one) => READING_FUNCTIONS.has(one)) || decoderOf(parent, ctx) !== undefined))
            return true;
          if (
            parent.type === "CallExpression" &&
            callee.type === "MemberExpression" &&
            TEXT_METHODS.has(nameOf(callee, ctx) ?? "") &&
            !ownMethod(callee, ctx) &&
            languageReceiver(callee.object, ctx)
          )
            return true;
          const position = parent.arguments.indexOf(child as (typeof parent.arguments)[number]);
          if (position < 0 || parent.arguments.slice(0, position).some((a) => a.type === "SpreadElement")) return false;
          const run = callee.type === "MemberExpression" && nameOf(callee, ctx) === "call";
          return ownParameters(run ? (callee as MemberExpression).object : callee, position - (run ? 1 : 0), path);
        }
        case "ReturnStatement":
          return returned(parent, path);
        case "ArrowFunctionExpression":
          return parent.body !== child || returned(child, path);
        case "SpreadElement":
        case "ForInStatement":
        case "BinaryExpression":
        case "UnaryExpression":
        case "TemplateLiteral":
        case "IfStatement":
        case "WhileStatement":
        case "DoWhileStatement":
        case "ForStatement":
        case "SwitchStatement":
        case "SwitchCase":
        case "ExpressionStatement":
          return true;
        case "ConditionalExpression":
          return parent.test === child;
        default:
          return false;
      }
    }
  };
  /** Whether a function of the script's reads its `arguments` (an arrow's inside it too): a parameter is then not its only name for a value. */
  const argumentsReads = new Map<AnyNode, boolean>();
  const readsArguments = (fn: AnyNode): boolean => {
    let answer = argumentsReads.get(fn);
    if (answer !== undefined) return answer;
    answer = false;
    const left: AnyNode[] = isFunction(fn) ? [fn.body] : [];
    while (left.length > 0 && !answer) {
      const next = left.pop()!;
      if (next.type === "Identifier" && next.name === "arguments") answer = true;
      for (const child of childrenOf(next)) if (!isFunction(child.node) || child.node.type === "ArrowFunctionExpression") left.push(child.node);
    }
    argumentsReads.set(fn, answer);
    return answer;
  };
  /**
   * Each read of a function's `arguments` at a place (`arguments[0]`, FIX-292, review round 1's finding 2), given to `add`;
   * a read at another place or of its `length` is none of it. False where `arguments` is used another way (a place the
   * reader cannot tell, handed on, spread): any of its values may go anywhere there.
   */
  const argumentsUses = (fn: AnyNode, index: number, add: (member: AnyNode) => void): boolean => {
    if (!isFunction(fn)) return false;
    const left: AnyNode[] = [fn.body];
    const found: AnyNode[] = [];
    while (left.length > 0) {
      const next = left.pop()!;
      if (next.type === "MemberExpression" && next.object.type === "Identifier" && next.object.name === "arguments") {
        const at = next.computed && next.property.type === "Literal" && typeof next.property.value === "number" ? next.property.value : undefined;
        if (at === index) found.push(next);
        else if (at === undefined && (next.computed || next.property.type !== "Identifier" || next.property.name !== "length")) return false;
        if (next.computed) left.push(next.property);
        continue;
      }
      if (next.type === "Identifier" && next.name === "arguments") return false;
      for (const child of childrenOf(next)) if (!isFunction(child.node) || child.node.type === "ArrowFunctionExpression") left.push(child.node);
    }
    for (const member of found) add(member);
    return true;
  };
  /** The function a node stands in, the nearest. */
  const enclosingFunction = (node: AnyNode, parents: ReadonlyMap<AnyNode, AnyNode>): AnyNode | undefined => {
    let at = parents.get(node);
    while (at && !isFunction(at)) at = parents.get(at);
    return at;
  };
  /** Whether a function is a callback of a method that reads its returns or calls it on each element (`map`, `reduce`, …). */
  const callbackFunction = (fn: AnyNode | undefined, parents: ReadonlyMap<AnyNode, AnyNode>, ctx: Readers): boolean => {
    if (!fn) return false;
    let child: AnyNode = fn;
    let holder = parents.get(fn);
    while (holder?.type === "ParenthesizedExpression") [child, holder] = [holder, parents.get(holder)];
    if (holder?.type !== "CallExpression" || !holder.arguments.includes(child as (typeof holder.arguments)[number])) return false;
    const callee = unwrap(holder.callee);
    if (everyPath(callee, ctx, (path) => path === "Array.from")) return true;
    const name = callee.type === "MemberExpression" ? nameOf(callee, ctx) : undefined;
    return name !== undefined && (ELEMENT_CALLBACKS.has(name) || ["reduce", "reduceRight", "sort", "replace", "replaceAll"].includes(name));
  };
  /** Whether a value is a variable the script declares (`var`, `let`, `const`), or a member of one. */
  const scriptVariable = (node: AnyNode, ctx: Readers): boolean => {
    let at = unwrap(node);
    for (let steps = 0; at.type === "MemberExpression" && steps < MAX_DATA_STEPS; steps++) at = unwrap(at.object);
    if (at.type !== "Identifier") return false;
    const kind = ctx.scopes.resolve(at)?.kind;
    return kind === "var" || kind === "let" || kind === "const";
  };
  /** Whether a method's callee may be the script's own function (review round 1's finding 3): then it is followed, whatever its name. */
  const ownMethod = (callee: AnyNode, ctx: Readers): boolean => {
    const own = functionsOf(callee, ctx);
    return own.fns.length > 0 || own.unfollowed;
  };
  /**
   * Whether a value's methods are the language's (review round 1's finding 3): the script's own text, list, `Map` or
   * `Set` (a literal, a `new` of one, a variable every write of which is one, what the language makes of one), a number,
   * or a prototype of the language's. Another value's method of a list's or a text's name may be any code's.
   */
  const languageReceivers = new Map<AnyNode, Array<Asked<boolean> | undefined>>();
  const languageReceiver = (node: AnyNode, ctx: Readers, depth = 0): boolean => {
    const at = unwrap(node);
    return depth <= MAX_DATA_STEPS && askedOnce(languageReceivers, at, depth, () => languageReceiverFresh(at, ctx, depth));
  };
  const languageReceiverFresh = (at: AnyNode, ctx: Readers, depth: number): boolean => {
    if (builtinOwner(at, ctx) || lengthOwner(at, ctx, depth)) return true;
    if (at.type === "BinaryExpression" || (at.type === "Literal" && typeof at.value === "number")) return true;
    if (at.type === "NewExpression") return everyPath(unwrap(at.callee), ctx, (path) => /^(?:Map|Set|Array|String)$/.test(path));
    if (at.type === "Identifier") {
      const binding = insideWith(at) ? undefined : ctx.scopes.resolve(at);
      return (
        binding !== undefined &&
        binding.definitions.length > 0 &&
        binding.definitions.every(
          (d) => (d.kind === "init" || d.kind === "assign") && d.value !== undefined && d.value !== at && languageReceiver(d.value, ctx, depth + 1),
        )
      );
    }
    if (at.type === "CallExpression")
      return everyPath(unwrap(at.callee), ctx, (path) => /^(?:Array\.(?:from|of)|Object\.(?:keys|values|entries)|String|JSON\.stringify)$/.test(path));
    return false;
  };
  /** A decoder or a character-code function taken as a value (`parts.map(gs.base64Decode)`). */
  const foldReference = (node: AnyNode, ctx: Readers): boolean => {
    const paths = pathsOf(node, ctx);
    return paths.length > 0 && paths.every((path) => path !== undefined && path !== ANY && foldPath(path));
  };
  /** A platform object a run-time read is made of: a platform global (`gs`), a record, a field, a catalogued class's object, the user, the session. */
  /**
   * Whether the script's own container a variable holds may reach code (round 8): what the script writes into it counts
   * as a literal's content does only then. It is kept where every use of the variable is its declaration or an
   * assignment of a fresh object, list, `Map` or `Set`, a write of a member of it (a chain of its members too: `=`, a
   * compound assignment, `++`, `delete`), a `push` or an `unshift` on it, another filling method as a statement of its
   * own (`m.set(k, v);`), a read of a `length`, or the script's
   * top-level `return` of it, whose value the wrapper serializes. Any other use hands it on (a call's argument, a
   * member's read, an alias, a return from a function, a container's element), and so do a `--raw` run, where a
   * top-level variable is the global object's, and a variable the reader does not resolve (fail closed).
   */
  const handedMemo = new Map<Binding | AnyNode, boolean>();
  const handedContainer = (root: AnyNode, ctx: Readers): boolean => {
    if (options.raw) return true;
    if (root.type !== "Identifier")
      return isFunction(root) || root.type === "ClassDeclaration" || root.type === "ClassExpression" ? instancesHanded(root, ctx) : true;
    const binding = ctx.scopes.resolve(root);
    if (binding === undefined) return true;
    let answer = handedMemo.get(binding);
    if (answer === undefined) {
      // Read again while it is read (a parameter handed back in): what its other uses say.
      handedMemo.set(binding, false);
      const parents = parentsOf(ctx.program);
      answer =
        binding.kind === "param"
          ? handedParam(binding, ctx)
          : !binding.definitions.every((d) => (d.kind === "init" || d.kind === "assign") && d.operator !== "+=" && freshContainer(d.value, ctx)) ||
            binding.references.some((id) => !keptUse(id, binding, parents));
      handedMemo.set(binding, answer);
    }
    return answer;
  };
  /**
   * Whether an own function's parameter's container may reach code (review round 8): where code the reader does not
   * follow may call the function, the function hands it on (handedContainer's uses), or a call gives it a container
   * that is handed on, or a value that is no fresh container of the script's.
   */
  const handedParam = (binding: Binding, ctx: Readers): boolean => {
    const definition = binding.definitions.find((d) => d.kind === "param");
    const fn = definition?.node;
    if (!fn || !isFunction(fn)) return true;
    const index = fn.params.indexOf(definition.target as (typeof fn.params)[number]);
    if (index < 0) return true;
    const parents = parentsOf(ctx.program);
    if (
      !binding.definitions.every((d) => d === definition || ((d.kind === "init" || d.kind === "assign") && d.operator !== "+=" && freshContainer(d.value, ctx)))
    )
      return true;
    if (binding.references.some((id) => id !== definition.target && !keptUse(id, binding, parents))) return true;
    const sites = callSitesOf(fn, ctx);
    if (sites.escaped) return true;
    return sites.calls.some(({ call, offset, apply, bound }) => {
      if (apply) return true;
      const given = index < bound.length ? bound[index] : call.arguments[index - bound.length + offset];
      if (given === undefined) return false;
      if (given.type === "SpreadElement") return true;
      const value = unwrap(given);
      if (freshContainer(value, ctx)) return false;
      return value.type !== "Identifier" || handedContainer(value, ctx);
    });
  };
  /**
   * Whether the objects of the script's own constructor may reach code (review round 8): where it is called but by
   * `new`, or code the reader does not follow may make one, or one is handed on (an instance a variable holds, by its
   * uses), or `this` is used but for its members.
   */
  const instancesHanded = (ctor: AnyNode, ctx: Readers): boolean => {
    let answer = handedMemo.get(ctor);
    if (answer !== undefined) return answer;
    handedMemo.set(ctor, true);
    const parents = parentsOf(ctx.program);
    const news: AnyNode[] = [];
    let handed = false;
    if (ctor.type === "ClassDeclaration" || ctor.type === "ClassExpression") {
      const holder = parents.get(ctor);
      const id = ctor.type === "ClassDeclaration" ? ctor.id : holder?.type === "VariableDeclarator" && holder.id.type === "Identifier" ? holder.id : undefined;
      const binding = id ? ctx.scopes.resolve(id) : undefined;
      if (!binding) handed = true;
      for (const reference of binding?.references ?? []) {
        if (binding!.declarations.includes(reference)) continue;
        const parent = parents.get(reference);
        if (parent?.type === "NewExpression" && parent.callee === reference) news.push(parent);
        else handed = true;
      }
    } else {
      const sites = callSitesOf(ctor, ctx);
      handed = sites.escaped || sites.calls.some(({ call }) => call.type !== "NewExpression");
      for (const { call } of sites.calls) news.push(call);
      // `this` used but for its members.
      const left: AnyNode[] = isFunction(ctor) ? [ctor.body] : [];
      while (left.length > 0 && !handed) {
        const next = left.pop()!;
        if (next.type === "ThisExpression") {
          const member = parents.get(next);
          if (member?.type !== "MemberExpression" || member.object !== next) handed = true;
          continue;
        }
        for (const child of childrenOf(next)) if (!isFunction(child.node) || child.node.type === "ArrowFunctionExpression") left.push(child.node);
      }
    }
    for (const made of news) {
      if (handed) break;
      let [child, parent] = [made, parents.get(made)];
      while (parent?.type === "ParenthesizedExpression") [child, parent] = [parent, parents.get(parent)];
      if (parent?.type === "ExpressionStatement") continue;
      if (parent?.type === "VariableDeclarator" && parent.init === child && parent.id.type === "Identifier") handed = handedContainer(parent.id, ctx);
      else handed = true;
    }
    answer = handed;
    handedMemo.set(ctor, answer);
    return answer;
  };

  const FRESH_CONTAINERS: ReadonlySet<string> = new Set(["Map", "Set", "Array", "Object"]);
  /** A fresh object, list, `Map` or `Set`, or an object of the script's own constructor (review round 8). */
  const freshContainer = (value: AnyNode | null | undefined, ctx?: Readers): boolean => {
    const at = value ? unwrap(value) : undefined;
    return (
      at !== undefined &&
      (at.type === "ObjectExpression" ||
        at.type === "ArrayExpression" ||
        (at.type === "NewExpression" &&
          ((at.callee.type === "Identifier" && FRESH_CONTAINERS.has(at.callee.name)) || (ctx !== undefined && !constructorsOf(at.callee, ctx).other))))
    );
  };
  const keptUse = (id: AnyNode, binding: Binding, parents: ReadonlyMap<AnyNode, AnyNode>): boolean => {
    let child: AnyNode = id;
    let parent = parents.get(child);
    let members = 0;
    let last: MemberExpression | undefined;
    for (let steps = 0; parent !== undefined && steps < MAX_DATA_STEPS; steps++) {
      if (parent.type === "ParenthesizedExpression" || parent.type === "ChainExpression") child = parent;
      else if (parent.type === "MemberExpression" && parent.object === child) {
        child = last = parent;
        members++;
      } else break;
      parent = parents.get(child);
    }
    if (parent === undefined) return false;
    if (members === 0) {
      // A declaration or a write of the variable: each of its writes is a fresh container (above).
      if (binding.declarations.includes(id as Identifier) || (parent.type === "AssignmentExpression" && parent.left === child)) return true;
      if (parent.type !== "ReturnStatement") return false;
      for (let up = parents.get(parent); up !== undefined; up = parents.get(up)) if (isFunction(up)) return false;
      return true;
    }
    if (parent.type === "AssignmentExpression" && parent.left === child) return true;
    if (parent.type === "UpdateExpression" || (parent.type === "UnaryExpression" && parent.operator === "delete")) return true;
    const name = !last || last.computed ? undefined : last.property.type === "Identifier" ? last.property.name : undefined;
    // A filling method gives a count (`push`, `unshift`) or, where a statement drops it, nothing that leaves.
    if (parent.type === "CallExpression" && parent.callee === child && name !== undefined && FILLING_METHODS.has(name))
      return name === "push" || name === "unshift" || parents.get(parent)?.type === "ExpressionStatement";
    return name === "length";
  };

  /**
   * The container a write goes into, for the gate (handedContainer): the script's own variable's; an object the script's
   * own constructor makes, by its `this` (review round 8: the constructor stands for its objects); an own function's
   * parameter's, which holds what each call hands it. Undefined for any other value (a platform object's, a record's).
   */
  const writtenRoot = (object: AnyNode, ctx: WalkContext): AnyNode | undefined => {
    if (ownContainer(object, ctx)) return rootOf(object);
    const root = rootOf(object);
    if (root.type === "ThisExpression") {
      const parents = parentsOf(ctx.program);
      let fn = enclosingFunction(root, parents);
      while (fn?.type === "ArrowFunctionExpression") fn = enclosingFunction(fn, parents);
      if (!fn) return undefined;
      // A class's method stands for the class's objects; an own object's method for the variable that holds the object.
      const method = parents.get(fn);
      if (method?.type === "MethodDefinition") return parents.get(parents.get(method)!) ?? undefined;
      const literal = method?.type === "Property" && method.value === fn ? parents.get(method) : undefined;
      const holder = literal ? parents.get(literal) : undefined;
      if (holder?.type === "VariableDeclarator" && holder.init === literal && holder.id.type === "Identifier") return holder.id;
      return fn;
    }
    if (root.type !== "Identifier" || insideWith(root) || platformValue(object, ctx) || platformValue(root, ctx)) return undefined;
    const binding = ctx.scopes.resolve(root);
    return binding?.kind === "param" ? root : undefined;
  };
  /** The script's own container: a variable it declares, or a member of one, that holds no platform object (no record). */
  const ownContainer = (node: AnyNode, ctx: WalkContext): boolean =>
    scriptVariable(node, ctx) && !platformValue(node, ctx) && !platformValue(rootOf(node), ctx) && (!platformObject(node, ctx) || languageContainer(node, ctx));
  /** A `Map`, a `Set` or a list the script makes with `new` (round 8): the language's container, not the platform's. */
  const languageContainer = (node: AnyNode, ctx: Readers): boolean => {
    const values = ctx.values.valueOf(unwrap(node));
    return values.length > 0 && values.every((v) => v.kind === "Class" && FRESH_CONTAINERS.has(stripGlobal(v.name)));
  };
  const rootOf = (node: AnyNode): AnyNode => {
    let at = unwrap(node);
    for (let steps = 0; at.type === "MemberExpression" && steps < MAX_DATA_STEPS; steps++) at = unwrap(at.object);
    return at;
  };
  /** A platform object, not one of the language's values: a platform global, a record, a field, a catalogued class's object, the user, the session. */
  const platformValue = (node: AnyNode, ctx: Readers): boolean => {
    if (everyPath(node, ctx, (path) => serverGlobal(path.split(".")[0]!)?.id !== "ecmascript" && seenGlobal(path.split(".")[0]!))) return true;
    const values = ctx.values.valueOf(unwrap(node));
    return (
      values.length > 0 &&
      values.every(
        (v) => v.kind === "GR" || v.kind === "Element" || v.kind === "User" || v.kind === "Session" || (v.kind === "Class" && knownClass(v.name) !== undefined),
      )
    );
  };
  const platformReceiver = (node: AnyNode, ctx: Readers): boolean => {
    if (everyPath(node, ctx, (path) => seenGlobal(path.split(".")[0]!))) return true;
    const values = ctx.values.valueOf(unwrap(node));
    return (
      values.length > 0 &&
      values.every(
        (v) => v.kind === "GR" || v.kind === "Element" || v.kind === "User" || v.kind === "Session" || (v.kind === "Class" && knownClass(v.name) !== undefined),
      )
    );
  };
  /**
   * The decodings an XML document a variable holds was given (`doc.parseXML(text)`, FIX-152 round 4), as their folds,
   * for a value read off it (a node's text, the document itself): what the script parses into one is what it gives.
   * Undefined for a value that is no such document.
   */
  const xmlMarks = new Map<Binding, SpelledName | undefined>();
  const xmlParsed = (node: AnyNode, ctx: Readers): SpelledName | undefined => {
    let at = unwrap(node);
    for (let steps = 0; steps < MAX_DATA_STEPS && (at.type === "MemberExpression" || at.type === "CallExpression"); steps++)
      at = unwrap(at.type === "MemberExpression" ? at.object : at.callee);
    if (at.type !== "Identifier") return undefined;
    const binding = ctx.scopes.resolve(at);
    if (!binding) return undefined;
    if (xmlMarks.has(binding)) return xmlMarks.get(binding);
    xmlMarks.set(binding, undefined);
    const parents = parentsOf(ctx.program);
    const parses: SpelledName[] = [];
    for (const reference of binding.references) {
      const member = parents.get(reference);
      if (member?.type !== "MemberExpression" || member.object !== reference || nameOf(member, ctx) !== "parseXML") continue;
      const call = parents.get(member);
      if (call?.type !== "CallExpression" || call.callee !== member) continue;
      const fold = foldOf(call, ctx);
      if (fold !== undefined) parses.push(fold);
    }
    const out = parses.length === 0 ? undefined : choiceOf(parses);
    xmlMarks.set(binding, out);
    return out;
  };

  /** A pattern inside another, whose source is the outer one's. */
  const innerPattern = (ctx: WalkContext): boolean => {
    for (let i = ctx.ancestors.length - 1; i >= 0; i--) {
      const ancestor = ctx.ancestors[i]!;
      if (ancestor.type === "Property" || ancestor.type === "AssignmentPattern" || ancestor.type === "RestElement") continue;
      return ancestor.type === "ObjectPattern" || ancestor.type === "ArrayPattern";
    }
    return false;
  };
  const holdsObjectPattern = (node: AnyNode): boolean => {
    const left: AnyNode[] = [node];
    for (let next = left.pop(); next; next = left.pop()) {
      if (next.type === "ObjectPattern") return true;
      if (next.type === "ArrayPattern") {
        for (const e of next.elements) if (e) left.push(e);
      } else if (next.type === "AssignmentPattern") left.push(next.left);
      else if (next.type === "RestElement") left.push(next.argument);
    }
    return false;
  };

  /** `+` joins inside another `+`, and a template inside one, are read with it. */
  const insideJoin = (ctx: WalkContext): boolean => {
    for (let i = ctx.ancestors.length - 1; i >= 0; i--) {
      const ancestor = ctx.ancestors[i]!;
      if (ancestor.type === "ParenthesizedExpression") continue;
      return ancestor.type === "BinaryExpression" && ancestor.operator === "+";
    }
    return false;
  };

  return {
    name: "unmodeled",
    enter: {
      WithStatement(node) {
        note("with", node, "with");
        const last = withBodies[withBodies.length - 1];
        if (!last || node.body.start >= last[1]) withBodies.push([node.body.start, node.body.end]);
      },
      Identifier(node, ctx) {
        escapes ??= ctx.source !== undefined && ctx.source.text.includes("\\");
        if (escapes && ctx.source!.text.slice(node.start, node.end) !== node.name) decoded.push(node.name);
        if (!isVariableName(ctx.parent, ctx.key)) return;
        if (ctx.scopes.resolve(node)) {
          // A variable that holds the global object (FIX-049), handed on where the alias model does not follow it.
          if (handedOn(node, ctx) && aliasesOf(ctx).holds(node)) note("shared", node, `the global object (${node.name}) handed on`);
          return;
        }
        if (node.name === "Reflect" || node.name === "Proxy") note("reflection", node, node.name);
        else if (node.name === "Object") objectUse(node, ctx, ctx.parent, ctx.key);
        else if (foldPath(node.name)) foldReferences.push(node);
        // On a `--raw` run the global object handed on lets other code rewrite a top-level variable.
        if (options.raw && GLOBAL_OBJECTS.has(node.name) && !(ctx.parent?.type === "MemberExpression" && ctx.key === "object")) globalHanded = true;
        if (GLOBAL_OBJECTS.has(node.name) && handedOn(node, ctx)) note("shared", node, `the global object (${node.name}) handed on`);
      },
      MemberExpression(node, ctx) {
        const name = nameOf(node, ctx);
        // A decoder or a character-code function, or String's member by a name the analyzer cannot tell, which may be one.
        if (
          name === undefined
            ? node.computed && pathsOf(node.object, ctx).includes("String")
            : pathsOf(node, ctx).some((p) => p !== undefined && p !== ANY && foldPath(p)) ||
              (OBJECT_DECODER_METHODS.has(name) &&
                ctx.values.valueOf(node.object).some((v) => v.kind === "Class" && OBJECT_DECODERS[stripGlobal(v.name)]?.has(name) === true))
        )
          foldReferences.push(node);
        if (name === "prototype" && globalPrototype(node, ctx) && handedOn(node, ctx)) note("shared", node, "a global's prototype handed on");
        if (name !== undefined && REFLECTIVE_MEMBERS.has(name) && !(name === "constructor" && ownObject(node.object, ctx)))
          note("reflection", node, `.${name}`);
        else if (name === "Object" && isGlobalObject(node.object, ctx)) objectUse(node, ctx, ctx.parent, ctx.key);
        if (name !== undefined && /^[A-Z]/.test(name) && neverClassWordMember(name) && untypedValue(node.object, ctx))
          note("unseen", node, `.${name} of a value the analyzer cannot type`);
        if (name === undefined && node.computed && !numeric(node.property, ctx) && !knownNames(node.property, ctx) && platformObject(node.object, ctx))
          note("computed", node, "a member by a name the analyzer cannot tell");
        if (!options.raw) return;
        if (isGlobalObject(node.object, ctx) && (name === undefined || topLevel(ctx, name)))
          note("raw", node, name === undefined ? "a member of the global object" : `${name} through the global object`);
        // A key the values fold from a top-level variable's declaration, which other code may rewrite.
        if (node.computed && holdsTopLevel(node.property, ctx)) rawKeys.push(node);
      },
      ThisExpression(node, ctx) {
        if (options.raw && !(ctx.parent?.type === "MemberExpression" && ctx.key === "object") && thisNodeMayBeGlobal(node, ctx)) globalHanded = true;
        if (thisNodeMayBeGlobal(node, ctx) && handedOn(node, ctx)) note("shared", node, "the global object (this) handed on");
      },
      ObjectExpression(node, ctx) {
        for (const property of node.properties) {
          if (property.type === "SpreadElement") {
            if (!isData(property.argument, ctx)) note("copy", property, "an object spread");
            continue;
          }
          if (property.kind === "get" || property.kind === "set") note("accessor", property, `a ${property.kind}ter`);
          if (setsPrototype(property, ctx)) note("reflection", property, "a __proto__ key");
          // A key names a method as well as a value does (`{ setCurrentApplicationId: 1 }`, a method of that name too).
          holdKey(property, ctx);
          if (property.kind === "init" && !property.method) held.push({ value: property.value, at: property.value });
        }
      },
      ArrayExpression(node) {
        for (const element of node.elements) if (element && element.type !== "SpreadElement") held.push({ value: element, at: element });
      },
      MethodDefinition(node, ctx) {
        if (node.kind === "get" || node.kind === "set") note("accessor", node, `a ${node.kind}ter`);
        holdKey(node, ctx);
      },
      PropertyDefinition(node, ctx) {
        holdKey(node, ctx);
      },
      CallExpression(node, ctx) {
        visitCall(node, node.callee, node.arguments, ctx);
        const callee = unwrap(node.callee);
        if (callee.type === "MemberExpression" && JOIN_CALLS.has(nameOf(callee, ctx) ?? "")) joins.push(node);
        // What a filling method puts into a container, and a JSON text's container, are kept there (round 8).
        const method = callee.type === "MemberExpression" ? nameOf(callee, ctx) : undefined;
        // A filling method of the language's run on a target (`Array.prototype.push.call(list, v)`, FIX-292): as on it.
        const run = callee.type === "MemberExpression" && (method === "call" || method === "apply") && unwrap(callee.object).type === "MemberExpression";
        const ran = run ? nameOf(unwrap((callee as MemberExpression).object) as MemberExpression, ctx) : undefined;
        const fills = method !== undefined && FILLING_METHODS.has(method) && method !== "copyWithin";
        const ranFills =
          ran !== undefined &&
          FILLING_METHODS.has(ran) &&
          ran !== "copyWithin" &&
          builtinOwner((unwrap((callee as MemberExpression).object) as MemberExpression).object, ctx);
        const [given] = node.arguments;
        const target = fills ? (callee as MemberExpression).object : ranFills && given !== undefined && given.type !== "SpreadElement" ? given : undefined;
        if (target !== undefined) {
          const filling = fills ? method! : ran!;
          const args = fills ? node.arguments : method === "call" ? node.arguments.slice(1) : node.arguments.slice(1, 2);
          const from = filling === "splice" ? 2 : 0;
          const to = filling === "fill" || filling === "add" ? 1 : filling === "set" ? 2 : args.length;
          const entries: Array<{ value: AnyNode; at: AnyNode }> = [];
          for (const arg of args.slice(from, to)) if (arg.type !== "SpreadElement") entries.push({ value: arg, at: arg });
          const filled = writtenRoot(target, ctx);
          if (filled) for (const entry of entries) written.push({ ...entry, root: filled });
          targetWrites.push({ object: target, root: filled, entries });
        }
        if (decoderOf(node, ctx)?.paths.includes("JSON.parse")) held.push({ value: node, at: node });
      },
      TaggedTemplateExpression(node, ctx) {
        visitCall(node, node.tag, [node.quasi, ...node.quasi.expressions], ctx);
      },
      NewExpression(node, ctx) {
        if (unseenCallee(node.callee, ctx)) callsUnseen = true;
        news.push(node);
      },
      ThrowStatement(node, ctx) {
        if (!plainThrown(node.argument, ctx)) note("thrown", node, "throw");
      },
      ObjectPattern(node, ctx) {
        // A pattern inside another is judged with the outer one, whose source it takes its value from.
        if (innerPattern(ctx)) return;
        const source = patternSource(ctx);
        if (source === undefined ? !parameterPatternData(node, ctx) : !isData(source, ctx) && !isWrapperApi(source, ctx))
          note("destructure", node, "a destructuring pattern");
      },
      ArrayPattern(node, ctx) {
        // An array pattern takes elements: one that holds an object pattern takes members too.
        if (innerPattern(ctx) || !holdsObjectPattern(node)) return;
        const source = patternSource(ctx);
        if (source === undefined ? !parameterPatternData(node, ctx) : !isData(source, ctx)) note("destructure", node, "a destructuring pattern");
      },
      AssignmentPattern(node, ctx) {
        // A pattern a default fills where no value comes (a parameter's, `function f({ [k]: d } = gr)`, or one inside
        // another): the default is a source it takes its members from, judged as a declaration's is (review round 7).
        const left = node.left;
        if (
          (left.type === "ObjectPattern" || (left.type === "ArrayPattern" && holdsObjectPattern(left))) &&
          !isData(node.right, ctx) &&
          !isWrapperApi(node.right, ctx)
        )
          note("destructure", node, "a destructuring pattern's default");
      },
      AssignmentExpression(node, ctx) {
        writeTarget(node.left, ctx);
        if (node.operator === "+=") joins.push(node);
        // A member of the script's own container written keeps its value there, as a literal's does, under its name (round 8).
        const member = unwrap(node.left);
        // A method written on a prototype: what a call of that name may run (round 8).
        if (
          member.type === "MemberExpression" &&
          unwrap(member.object).type === "MemberExpression" &&
          nameOf(unwrap(member.object) as MemberExpression, ctx) === "prototype"
        ) {
          const name = nameOf(member, ctx);
          if (name !== undefined) prototypeWrites.set(name, [...(prototypeWrites.get(name) ?? []), node.right]);
        }
        if (member.type === "MemberExpression" && member.property.type !== "PrivateIdentifier") {
          const root = writtenRoot(member.object, ctx);
          const from = held.length;
          holdKey({ key: member.property, computed: member.computed }, ctx);
          const entries = [
            ...held.splice(from),
            { value: node.operator === "=" || LOGICAL_ASSIGNMENTS.has(node.operator) ? node.right : node, at: node.right },
          ];
          if (root) for (const entry of entries) written.push({ ...entry, root });
          targetWrites.push({ object: member.object, root, entries });
        }
        // A prototype given what is not the script's own: its objects answer with that value's members (a record's, a
        // platform object's), which the analyzer does not read as theirs (FIX-152).
        const left = unwrap(node.left);
        if (left.type === "MemberExpression" && (node.operator === "=" || LOGICAL_ASSIGNMENTS.has(node.operator))) {
          const object = unwrap(left.object);
          const prototype = nameOf(left, ctx) === "prototype" || (object.type === "MemberExpression" && nameOf(object, ctx) === "prototype");
          if (prototype && !ownPrototypeValue(node.right, ctx)) note("shared", node, "a prototype given a value that is not the script's own");
        }
      },
      UpdateExpression(node, ctx) {
        writeTarget(node.argument, ctx);
      },
      UnaryExpression(node, ctx) {
        if (node.operator === "delete") writeTarget(node.argument, ctx);
      },
      ForInStatement(node, ctx) {
        if (node.left.type !== "VariableDeclaration") writeTarget(node.left, ctx);
      },
      ForOfStatement(node, ctx) {
        if (node.left.type !== "VariableDeclaration") writeTarget(node.left, ctx);
      },
      VariableDeclarator(node, ctx) {
        if (options.raw && node.id.type === "Identifier") replacesGlobal(node.id, ctx);
      },
      FunctionDeclaration(node, ctx) {
        if (options.raw && node.id) replacesGlobal(node.id, ctx);
      },
      ClassDeclaration(node, ctx) {
        if (options.raw && node.id) replacesGlobal(node.id, ctx);
      },
      Literal(node) {
        if (typeof node.value === "string") decoded.push(node.value);
      },
      TemplateLiteral(node, ctx) {
        for (const quasi of node.quasis) if (quasi.value.cooked) decoded.push(quasi.value.cooked);
        if (node.expressions.length > 0 && !insideJoin(ctx)) joins.push(node);
      },
      BinaryExpression(node, ctx) {
        if (node.operator === "+" && !insideJoin(ctx)) joins.push(node);
      },
    },
    finish(ctx) {
      if (options.reader) {
        options.reader.read = (node) => readOf(node, ctx);
        options.reader.values = () => [...joins, ...foldCalls, ...calls, ...news];
      }
      if (options.readerOnly) return;
      heldNames(ctx);
      if (options.raw && (callsUnseen || globalHanded))
        for (const key of rawKeys)
          forms.push({
            kind: "raw",
            position: positionOf(key),
            detail: "a computed member by a top-level variable, in a script that calls code the analyzer does not see",
          });
      if (forms.length === 0) return;
      const reported = new Set<string>();
      for (const form of forms) {
        const key = `${form.position.line}|${form.kind}`;
        if (reported.has(key)) continue;
        reported.add(key);
        report(ctx, form);
      }
      neverText(
        ctx,
        forms[0]!,
        forms.every((form) => form.mixed === true),
      );
    },
  };

  /** On a `--raw` run: a top-level declaration under the name of a platform global replaces it. */
  function replacesGlobal(id: Identifier, ctx: WalkContext): void {
    const binding = ctx.scopes.resolve(id);
    if (!binding || binding.scope !== ctx.scopes.program) return;
    const group = serverGlobal(id.name)?.id;
    if ((group !== undefined && REPLACEABLE_GROUPS.has(group)) || (knownClass(id.name) && id.name !== "A4S"))
      note("shared", id, `${id.name}, a platform global the top-level declaration replaces`);
  }

  function report(ctx: FinishContext, form: Form): void {
    const { line, column } = form.position;
    const { what, fix } = FORMS[form.kind];
    ctx.report({
      rule: UNMODELED_RULE,
      action: "block",
      resolve: "approve",
      line,
      column,
      snippet: ctx.source?.snippet(line, column) ?? "",
      message: `${form.detail}: ${what}. The analyzer does not model it, so a write or a never-list change behind it may pass as a read: it runs only once the user approves it, on a profile that is not protected.`,
      fix,
    } as PolicyFinding);
  }

  /**
   * A call matcher's method name kept in a container (FIX-112's container, FIX-152): an array's element, an object's
   * value, an object's or a class's key, each read with the text test's reader, so a name built in parts, folded or
   * held in a variable is read as the text test reads it. One may spell such a name where its spelling may (an unread
   * part may be any).
   */
  function heldNames(ctx: FinishContext): void {
    const spelledOnly: Array<{ name: SpelledName; at: AnyNode }> = [];
    for (const { root, ...entry } of written) if (handedContainer(root, ctx)) held.push(entry);
    // A write's target by the objects it may be (FIX-292): one into each variable's container that is handed on; one
    // whose target the reader cannot resolve to such holders (a wrapper's, a list's element's, an own function's value
    // it does not follow, unseen code's object) is handed on. A platform object's member (a record's field) is none.
    for (const { object, root, entries } of targetWrites) {
      if (platformValue(object, ctx) || platformValue(rootOf(object), ctx)) continue;
      const sources = objectSourcesOf(object, ctx);
      // A target the variable it is written through holds (writtenRoot) keeps that one's gate; else it must resolve.
      if (root === undefined && (sources.other || sources.unfollowed || (sources.holders.length === 0 && sources.nodes.length === 0))) {
        held.push(...entries);
        continue;
      }
      const rootBinding = root?.type === "Identifier" ? ctx.scopes.resolve(root) : undefined;
      const handed = sources.holders.some((holder) => {
        if (holder === rootBinding) return false;
        const reference = holder.references[0] ?? holder.declarations[0];
        return reference === undefined || handedContainer(reference, ctx);
      });
      if (handed) held.push(...entries);
    }
    for (const { value, text, at } of held) {
      const name = text !== undefined ? textName(text) : readOf(value!, ctx);
      if (name.kind === "text") {
        if (switchText(name.text)) note("container", at, name.text);
      } else spelledOnly.push({ name, at });
    }
    if (spelledOnly.length === 0) return;
    // The script's own text the reader cannot spell may be any name (the lead's ruling (A), round 8), and so may a
    // decoding of it it cannot fold (round 4): either makes the script one of the class, whose text test reads it as
    // naming every target. A run-time read, one the reader cannot tell from such a read, and a decoding of either, are
    // ordinary unknowns: they make the form only beside a known part that may complete a switch method's name.
    const names = containerNames(spelledOnly.map((one) => one.name));
    if (!maySpellSwitchMethod(names)) return;
    const first = names.slice(0, MAX_CHOICES).findIndex((name) => maySpellSwitchMethod([name]));
    note("container", spelledOnly[Math.max(first, 0)]!.at, "a name that may spell a never-list method");
    if (mixedOnly(spelledOnly.map((one) => one.name))) forms[forms.length - 1]!.mixed = true;
  }

  /** The never list's rows the script's text can name, each a never finding at the first form (never-text.ts). */
  function neverText(ctx: FinishContext, first: Form, mixedSilent: boolean): void {
    const texts: string[] = [
      ...(ctx.source ? [ctx.source.text] : []),
      ...decoded,
      ...(options.aroundHits ? [] : [...Object.values(options.files ?? {}), ...(options.around !== undefined ? [options.around] : [])]),
    ];
    const spellings: SpelledName[] = [];
    // Only a script of the class gets here. Every value the script builds (a join, a call's, a `new`'s) is read: the
    // script's own text names a target where it may spell one, a part the reader cannot spell as any text (the lead's
    // ruling (A), round 8), a decoding it cannot fold as any text (rounds 3 and 4: of the script's own text, which a
    // container's form of its own makes one; of one the reader cannot tell from a read, through another form). A value
    // read at run time, or one the reader cannot tell from such a read, is no text of the script's (the lead's ruling on
    // the straddle): it spells nothing, and the script's own parts around it are read as they join.
    // Where the script's only forms are those of decodings the script's own text and a value read at run time both reach,
    // such a decoding spells nothing (the lead's call on decodings: the straddle's X, never-blocked only where a whole
    // name its own part spells decoded alone is beside it).
    const names = rewriteLeaves(
      [...joins, ...foldCalls, ...calls, ...news].map((node) => readOf(node, ctx)),
      mixedSilent ? mixedSilentView : textView,
    );
    const runs = runsOf(names);
    if (runs === undefined) spellings.push(UNREAD_NAME);
    else for (const run of runs) texts.push(run);
    for (const name of names) if (name.kind !== "text") spellings.push(name);
    // A decoder or a character-code function the script takes as a value (an alias, `.apply`, a tag): unread.
    if (foldReferences.some((reference) => !calledFolds.has(reference))) spellings.push(UNREAD_NAME);
    for (const call of calls) for (const value of ctx.values.valueOf(call)) if (value.kind === "Str") texts.push(value.value);
    const { line, column } = first.position;
    const hits = neverTextHits(texts, spellings);
    if (options.aroundHits) {
      const rules = new Set(hits.map((hit) => hit.rule));
      for (const hit of options.aroundHits()) if (!rules.has(hit.rule)) hits.push(hit);
    }
    for (const hit of hits) {
      const finding = {
        rule: hit.rule,
        action: "block",
        resolve: "none",
        line,
        column,
        snippet: ctx.source?.snippet(line, column) ?? "",
        message: `${first.detail}: ${FORMS[first.kind].what}, which the analyzer does not model, in a script whose text ${hit.what}: ${neverRowWhat(hit.rule)}; it is on ai-4-snow's never list (version ${NEVER_LIST.version}), and no flag unlocks it.`,
        fix: `${FORMS[first.kind].fix} ${neverFixOf(hit.rule)}`,
        never: true,
      } as PolicyFinding;
      TEXT_NEVER.add(finding);
      ctx.report(finding);
    }
  }
}

/** The strings a part may be, read as a choice of them; more is unknown (B-019's bound on a choice). */
const MAX_CHOICES = 16;
/** The operands of wrappers followed at most; past it a reader takes the expression for any value (fail closed). */
const MAX_CANDIDATES = 64;
/** A path or a root past MAX_CANDIDATES: any one. */
const ANY = "*";

/**
 * The operands an expression may give its value through (FIX-152, review round 2): a choice's branches, a logical
 * operator's sides, a comma's last expression, an assignment's value (a logical assignment's target too), through
 * parentheses; the expression itself when it is none of them. Undefined past MAX_CANDIDATES. Every reader of the
 * rule takes each candidate: a form where one may be one, an exemption where all are.
 */
function candidatesOf(node: AnyNode): AnyNode[] | undefined {
  const out: AnyNode[] = [];
  const left: AnyNode[] = [node];
  for (let steps = 0; left.length > 0; steps++) {
    if (steps >= MAX_CANDIDATES) return undefined;
    const at = unwrap(left.pop()!);
    if (at.type === "ConditionalExpression") left.push(at.alternate, at.consequent);
    else if (at.type === "LogicalExpression") left.push(at.right, at.left);
    else if (at.type === "SequenceExpression") left.push(at.expressions[at.expressions.length - 1]!);
    else if (at.type === "AssignmentExpression" && at.operator === "=") left.push(at.right);
    else if (at.type === "AssignmentExpression" && LOGICAL_ASSIGNMENTS.has(at.operator)) left.push(at.right, at.left);
    else out.push(at);
  }
  return out;
}
/** Every candidate takes the test (an exemption); past the bound none does. */
function everyCandidate(node: AnyNode, test: (leaf: AnyNode) => boolean): boolean {
  const leaves = candidatesOf(node);
  return leaves !== undefined && leaves.every(test);
}
/** The candidates of a wrapper; undefined for an expression that is none (it stands for itself). */
function wrapped(node: AnyNode): AnyNode[] | undefined {
  const at = unwrap(node);
  const leaves = candidatesOf(at);
  if (leaves === undefined) return [];
  return leaves.length === 1 && leaves[0] === at ? undefined : leaves;
}
/** The characters a character-code call is folded to, at most. */
const MAX_FOLDED = 4096;
/** The texts the text test reads off the names the script builds, at most (runsOf). */
const MAX_RUNS = 65_536;
/** The nodes of a function's body read for its returns, at most: past it the reader cannot tell them (FIX-152 round 4). */
const MAX_RETURN_NODES = 4096;
/** The uses of a function the reader follows to its calls, at most: past them code it does not follow may call it (review round 8). */
const MAX_USES = 4096;
/** The routes from a callee to the script's own functions the reader follows, one after another, at most (review round 8). */
const MAX_FUNCTION_STEPS = 16;
/** Values inside one another the text test's reader reads, at most: past it a part is unread (fail closed). */
const MAX_SPELL_DEPTH = 64;
/** The kinds of value a number may be computed from (radixRead): the script's own, read at run time, one the reader cannot tell. */
const OWN_KIND = 1;
const RUNTIME_KIND = 2;
const TELL_KIND = 4;
/** The steps the kinds of the numbers a script writes in a base past 10 are read in, in all (numberKinds). */
const MAX_NUMBER_WORK = 1 << 20;
/** Thrown by a reader of a list or an object past MAX_SPELL_DEPTH, for the nearest value read to be unread. */
const PAST_BOUND = new Error("past the reader's depth");

const choiceOf = (of: SpelledName[]): SpelledName => (of.length === 1 ? of[0]! : { kind: "choice", of });

/** A text that names a call matcher's method of every receiver (`setCurrentApplicationId`). */
const switchText = (text: string): boolean => text.length <= 200 && neverCallHit(undefined, text)?.pattern.startsWith("*.") === true;

/**
 * The known texts of names that stand together, each name of their graphs read once for all of them (a join many
 * names hold, or one that holds itself, too): a text, a join's adjacent texts, a choice's. Undefined past MAX_RUNS of
 * them: the caller reads the names as unread (fail closed).
 */
function runsOf(roots: readonly SpelledName[]): string[] | undefined {
  const out: string[] = [];
  const seen = new Set<SpelledName>();
  const stack: SpelledName[] = [...roots];
  while (stack.length > 0) {
    if (out.length > MAX_RUNS) return undefined;
    const name = stack.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    if (name.kind === "text") out.push(name.text);
    else if (name.kind === "choice") stack.push(...name.of);
    else if (name.kind === "join") {
      let run = "";
      for (const part of name.parts) {
        if (part.kind === "text") run += part.text;
        else {
          if (run !== "") out.push(run);
          run = "";
          stack.push(part);
        }
      }
      if (run !== "") out.push(run);
    }
  }
  return out;
}

/** Arithmetic of two numbers the script writes, as the engine computes it; undefined for an operator that makes none. */
function arithmetic(operator: string, left: number, right: number): number | undefined {
  switch (operator) {
    case "+":
      return left + right;
    case "-":
      return left - right;
    case "*":
      return left * right;
    case "/":
      return left / right;
    case "%":
      return left % right;
    case "**":
      return left ** right;
    case "|":
      return left | right;
    case "&":
      return left & right;
    case "^":
      return left ^ right;
    case "<<":
      return left << right;
    case ">>":
      return left >> right;
    case ">>>":
      return left >>> right;
    default:
      return undefined;
  }
}
