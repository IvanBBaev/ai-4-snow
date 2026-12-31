// Effect catalogue and the analyzer's built-in data (reviews/07 §4.2–§4.5). Pure: no I/O.
//
// The data lives in ./data/*.json, so a correction is a data change, not a code change. The
// files are imported as JSON modules; tsc copies them to build/analyzer/data/, and the build
// bundles them into build/analyzer.js, which ships with the package.
//
// Receivers (§5.2): a method call on a catalogued class is looked up by class and method,
// and a method the catalogue does not list on that class has no effect. Any other receiver
// (an unknown value, an uncatalogued class, a script include) is looked up by the bare
// method name, so a known write method on it is still found (fail closed). An entry whose
// name is too common for that (`bare: false`, `GlideProperties.set`) is found on such a
// receiver only in a script that names its class (FIX-063). Plain values (strings, array
// and object literals) have no effects.

import type { AnyNode, CallExpression, MemberExpression, NewExpression } from "../../vendor/acorn/acorn.mjs";
import { normalizeNeverName } from "../never/index.js";
import { isVariableName, staticPropertyName, treeNodes, type CallNode } from "./ast.js";
import { argumentsFrom, memberNameOf, methodRuns, type Argument, type MethodRun } from "./invocations.js";
import type { ScopeAnalysis } from "./scope.js";
import type { EsLevel } from "./types.js";
import { aliasedGlobalName, globalName, mayBeOther, type AbstractValue, type Values } from "./values.js";
import codeTablesData from "./data/code-tables.json" with { type: "json" };
import esFeaturesData from "./data/es-features.json" with { type: "json" };
import glideApiData from "./data/glide-api.json" with { type: "json" };
import hotTablesData from "./data/hot-tables.json" with { type: "json" };
import secretPatternsData from "./data/secret-patterns.json" with { type: "json" };
import serverGlobalsData from "./data/server-globals.json" with { type: "json" };

/** The rules of reviews/07 §4.2 that a catalogue entry can name. */
export const EFFECT_RULES: readonly string[] = [
  "WRITE-DML",
  "WRITE-BULK",
  "WRITE-NO-WORKFLOW",
  "WRITE-AUTOSYSFIELDS",
  "WRITE-SECURITY-TABLE",
  "WRITE-PROPERTY",
  "WRITE-SCHEMA",
  "WRITE-UPDATESET",
  "WRITE-UPDATESET-ADD",
  "WRITE-PREFERENCE",
  "SIDE-EVENT",
  "SIDE-FLOW",
  "SIDE-ATTACHMENT",
  "SIDE-OUTBOUND",
  "SIDE-EMAIL",
  "EXEC-DYNAMIC",
  "EXEC-JAVA",
  "EXEC-ASYNC-JOB",
  "EXEC-REMOTE-MID",
  "EXEC-ATF",
  "SEC-DECRYPT",
  "SEC-IMPERSONATE",
  "SEC-SESSION-MUTATION",
  "SEC-CACHE-FLUSH",
];

// ---------------------------------------------------------------------------------------
// Effect catalogue (glide-api.json)

/** Limits a method entry to an argument value. A non-literal or missing argument matches. */
export interface ArgCondition {
  /** 0-based argument index. */
  arg: number;
  /** Matches only when the argument is not a different boolean literal. */
  equals?: boolean;
  /** `false`: matches only when the argument is not a known string. */
  constant?: boolean;
}

interface EntryBase {
  /** Stable key: `Class.method`, the global name (with `.*` for a prefix) or `table:<pattern>`. */
  readonly id: string;
  /** What the call does, as a phrase for messages. */
  readonly effect: string;
  /** False for behaviour not taken from the product documentation (B-139 confirms it per family on a PDI). */
  readonly verified: boolean;
}

export interface ClassEntry {
  readonly name: string;
  readonly extends?: string;
  /**
   * True when a method no row of the class matches is looked up by its bare name, as on an untyped
   * receiver: a script can replace the class or its prototype (`TableUtils`, B-035).
   */
  readonly open?: boolean;
  /** The constructor's argument that holds the table an instance acts on (`new TableUtils('x')`, B-035). */
  readonly tableArg?: number;
  /** The constructor's argument that holds a condition the instance evaluates as an encoded query (`new GlideFilter(query)`, FIX-156). */
  readonly queryArg?: number;
  /** The API page the class's rows come from. */
  readonly source?: string;
  readonly verified: boolean;
}

export interface MethodEntry extends EntryBase {
  readonly kind: "method";
  /** The receiver: a value class (`GlideRecord`) or a global object (`gs`, `sn_fd.FlowAPI`). */
  readonly class: string;
  /** The method name; a trailing `*` matches by prefix. */
  readonly method: string;
  /** The §4.2 rule; null for a documented call without an effect of its own. */
  readonly rule: string | null;
  /** True when the call persists records, so the table rules apply too. */
  readonly dml: boolean;
  readonly when?: ArgCondition;
  /**
   * False for a name too common to match on any receiver (`set`): the entry matches a receiver
   * typed as its class, and an untyped one only in a script that names the class (FIX-063).
   */
  readonly bare: boolean;
  /**
   * The argument that holds the table the method acts on (`TableUtils.drop*`: the table it drops,
   * B-035); a call without it acts on the table its receiver's constructor names.
   */
  readonly tableArg?: number;
  /** The argument that holds a condition the instance evaluates as an encoded query (`GlideFilter.checkRecord(gr, query)`, FIX-156). */
  readonly queryArg?: number;
}

export interface GlobalEntry extends EntryBase {
  readonly kind: "global";
  /** A global name; a reference to it is the effect. */
  readonly name: string;
  /** True when every member under the name is covered too (`Packages.java.io`). */
  readonly prefix: boolean;
  /** The argument of `new X(…)`/`X(…)` that holds a table. */
  readonly tableArg?: number;
  readonly rule: string | null;
}

export interface TableEntry extends EntryBase {
  readonly kind: "table";
  /** A table name; a trailing `*` matches by prefix. */
  readonly table: string;
  readonly except: readonly string[];
  /** Fields whose change makes the write sensitive, for messages. */
  readonly fields: readonly string[];
  /** The §4.2 rules a record write on the table triggers. */
  readonly rules: readonly string[];
  /** The `sys_*` catch-all: it applies only to a table no named group names (B-259). */
  readonly fallback: boolean;
}

export type ApiEntry = MethodEntry | GlobalEntry;
export type CatalogueEntry = MethodEntry | GlobalEntry | TableEntry;

interface RawCatalogue {
  classes: Array<{ name: string; extends?: string; open?: boolean; tableArg?: number; queryArg?: number; source?: string; verified: boolean }>;
  methods: Array<{
    class: string;
    method: string;
    rule: string | null;
    dml?: boolean;
    when?: ArgCondition;
    bare?: boolean;
    tableArg?: number;
    queryArg?: number;
    effect: string;
    verified: boolean;
  }>;
  globals: Array<{ name: string; prefix?: boolean; tableArg?: number; rule: string | null; effect: string; verified: boolean }>;
  tables: Array<{ table: string; except?: string[]; fields?: string[]; fallback?: boolean; rules: string[]; effect: string; verified: boolean }>;
}

const rawCatalogue = glideApiData as RawCatalogue;

export interface Catalogue {
  readonly classes: readonly ClassEntry[];
  readonly methods: readonly MethodEntry[];
  readonly globals: readonly GlobalEntry[];
  readonly tables: readonly TableEntry[];
}

export const CATALOGUE: Catalogue = Object.freeze({
  classes: rawCatalogue.classes.map((c) => Object.freeze({ ...c })),
  methods: rawCatalogue.methods.map((m): MethodEntry =>
    Object.freeze({
      kind: "method",
      id: `${m.class}.${m.method}`,
      class: m.class,
      method: m.method,
      rule: m.rule,
      dml: m.dml ?? false,
      ...(m.when ? { when: Object.freeze({ ...m.when }) } : {}),
      bare: m.bare ?? true,
      ...(m.tableArg !== undefined ? { tableArg: m.tableArg } : {}),
      ...(m.queryArg !== undefined ? { queryArg: m.queryArg } : {}),
      effect: m.effect,
      verified: m.verified,
    }),
  ),
  globals: rawCatalogue.globals.map((g): GlobalEntry =>
    Object.freeze({
      kind: "global",
      id: g.prefix ? `${g.name}.*` : g.name,
      name: g.name,
      prefix: g.prefix ?? false,
      ...(g.tableArg !== undefined ? { tableArg: g.tableArg } : {}),
      rule: g.rule,
      effect: g.effect,
      verified: g.verified,
    }),
  ),
  tables: rawCatalogue.tables.map((t): TableEntry =>
    Object.freeze({
      kind: "table",
      id: `table:${t.table}`,
      table: t.table,
      except: Object.freeze(t.except ?? []),
      fields: Object.freeze(t.fields ?? []),
      rules: Object.freeze(t.rules),
      effect: t.effect,
      verified: t.verified,
      fallback: t.fallback ?? false,
    }),
  ),
});

/** Every method, global and table entry, in file order. */
export function catalogueEntries(): CatalogueEntry[] {
  return [...CATALOGUE.methods, ...CATALOGUE.globals, ...CATALOGUE.tables];
}

/** `GlideRecord` for `global.GlideRecord`: the global scope prefix names the same class. */
export function stripGlobal(name: string): string {
  return name.startsWith("global.") ? name.slice("global.".length) : name;
}

/** An exact name, or a prefix when the pattern ends in `*`. */
export function matchesPattern(pattern: string, name: string): boolean {
  return pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
}

/**
 * {@link matchesPattern} for a table name in any letter case, as the never list compares it
 * (FIX-096; that the platform resolves it so is assumed, PF-c-38). The data spells its tables in
 * lower case. Use it only where a match adds a finding or makes one stricter: an exception or a
 * list of harmless tables holds for the name as it is spelled. The caller trims the name once for
 * all patterns, and only as much of it is lower-cased as the pattern has, so that a very long name
 * is not read again for each pattern.
 */
export function matchesTable(pattern: string, trimmed: string): boolean {
  if (!pattern.endsWith("*")) return trimmed.length === pattern.length && trimmed.toLowerCase() === pattern;
  const stem = pattern.slice(0, -1);
  return trimmed.slice(0, stem.length).toLowerCase().startsWith(stem);
}

const classesByName = new Map(CATALOGUE.classes.map((c) => [c.name, c]));

/** The entries of each key, in file order. */
function indexed<T>(entries: readonly T[], keyOf: (entry: T) => string): ReadonlyMap<string, readonly T[]> {
  const index = new Map<string, T[]>();
  for (const entry of entries) {
    const list = index.get(keyOf(entry));
    if (list) list.push(entry);
    else index.set(keyOf(entry), [entry]);
  }
  return index;
}

const methodPatterns = CATALOGUE.methods.filter((e) => e.method.endsWith("*"));
const methodsByName = indexed(CATALOGUE.methods, (e) => e.method);
const globalsByName = indexed(CATALOGUE.globals, (e) => e.name);

/** The method entries whose name, or pattern, covers `method`, in file order. */
export function methodsNamed(method: string): readonly MethodEntry[] {
  const exact = method.endsWith("*") ? [] : (methodsByName.get(method) ?? []);
  const matched = methodPatterns.filter((e) => matchesPattern(e.method, method));
  if (matched.length === 0) return exact;
  return exact.length === 0 ? matched : CATALOGUE.methods.filter((e) => matchesPattern(e.method, method));
}

const methodClasses = new Set(CATALOGUE.methods.map((e) => e.class));

/** True when the catalogue has a method of exactly this class or global object. */
export function hasMethods(className: string): boolean {
  return methodClasses.has(className);
}

const globalPrefixes = CATALOGUE.globals.filter((e) => e.prefix);

/** The global entries of exactly this dotted name, in file order. */
export function globalsNamed(name: string): readonly GlobalEntry[] {
  return globalsByName.get(name) ?? [];
}

/** A catalogued receiver class. */
export function knownClass(name: string): ClassEntry | undefined {
  return classesByName.get(stripGlobal(name));
}

/** A catalogued class that is not open: its methods without an entry have no effect. */
export function closedClass(name: string): ClassEntry | undefined {
  const entry = knownClass(name);
  return entry?.open ? undefined : entry;
}

/**
 * A prefix entry yields to an entry of its class that names the method itself (B-035:
 * `TableUtils.drop` with its table argument, `TableUtils.drop*` for a drop method the API page
 * does not list). A name spelled as the pattern (`'drop*'`) has no such entry.
 */
function exactFirst(entries: readonly MethodEntry[], method: string): MethodEntry[] {
  const named = (e: MethodEntry): boolean => !e.method.endsWith("*") && e.method === method;
  return entries.filter((e) => !e.method.endsWith("*") || !entries.some((other) => other.class === e.class && named(other)));
}

/** `className` and the classes it extends, nearest first. */
function classChain(className: string): string[] {
  const chain: string[] = [];
  for (let name: string | undefined = stripGlobal(className); name && !chain.includes(name); name = classesByName.get(name)?.extends) {
    chain.push(name);
  }
  return chain;
}

/** Entries for `method` on `className` or a class it extends. */
export function lookupMethod(className: string, method: string): MethodEntry[] {
  const named = methodsNamed(method);
  if (named.length === 0) return [];
  const chain = classChain(className);
  return exactFirst(
    named.filter((e) => chain.includes(e.class)),
    method,
  );
}

/**
 * Entries for `method` on any class: the lookup for a receiver the analyzer cannot type. An entry
 * with `bare: false` counts only when `named` says the script names its class (FIX-063).
 */
export function lookupBareMethod(method: string, named?: (cls: string) => boolean): MethodEntry[] {
  return exactFirst(
    methodsNamed(method).filter((e) => e.bare || named?.(e.class) === true),
    method,
  );
}

/** The global entries covering a dotted global name (`Packages.java.io.File` → `Packages.*`). */
export function lookupGlobal(name: string): GlobalEntry[] {
  const bare = stripGlobal(name);
  const exact = globalsNamed(bare);
  const under = globalPrefixes.filter((e) => bare.startsWith(`${e.name}.`));
  if (under.length === 0) return [...exact];
  return exact.length === 0 ? under : CATALOGUE.globals.filter((e) => e.name === bare || under.includes(e));
}

// ---------------------------------------------------------------------------------------
// The table map (B-259; OD-35 C11, OD-22 Q2-Q3): named groups and code tables (code-tables.json)

/**
 * The rules of the named groups: a table one of them names gets their rule IDs, and the `sys_*`
 * catch-all (`fallback`) does not apply to it. Each is tier X: never a lower tier.
 */
export const NAMED_GROUP_RULES: ReadonlySet<string> = new Set(["WRITE-SECURITY-TABLE", "WRITE-SCHEMA", "EXEC-ASYNC-JOB", "EXEC-REMOTE-MID", "WRITE-CODE"]);

/** The rule of a write on a code table: tier X until B-266's four checks exist (OD-35). */
export const CODE_RULE = "WRITE-CODE";

interface CodeTables {
  scriptTypes: Array<{ type: string; verified: boolean }>;
  tables: Array<{ table: string; effect: string; verified: boolean }>;
}

export const CODE_TABLES: Readonly<CodeTables> = codeTablesData as CodeTables;

const scriptTypes: ReadonlySet<string> = new Set(CODE_TABLES.scriptTypes.map((t) => t.type));

/** True when a dictionary type (`internal_type`) is a script type (code-tables.json `scriptTypes`). */
export function isScriptType(type: string): boolean {
  return scriptTypes.has(type);
}

const codeEntry = (table: string, effect: string, verified: boolean, id: string): TableEntry =>
  Object.freeze({
    kind: "table",
    id,
    table,
    except: Object.freeze([]),
    fields: Object.freeze([]),
    rules: Object.freeze([CODE_RULE]),
    effect,
    verified,
    fallback: false,
  });

const CODE_ENTRIES: readonly TableEntry[] = CODE_TABLES.tables.map((t) => codeEntry(t.table, t.effect, t.verified, `code:${t.table}`));

/**
 * Whether the knowledge gives a table a field of a script type, its own or inherited (B-259);
 * "unread" where its fields could not be read, so it cannot say (FIX-255), and why where no build could be (FIX-318).
 */
export type ScriptFieldAnswer = boolean | "unread" | UnreadKnowledge;

/** Why the instance's knowledge, which was built, cannot say which tables hold code (FIX-318). */
export interface UnreadKnowledge {
  /** The file or the build that cannot be used, for the finding's message: no text of the instance. */
  why: string;
  /** A newer version of ai-4-snow wrote the build: an upgrade comes before a rebuild. */
  newer?: true;
}

/** What the table map asks of the knowledge of the instance (B-259). */
export interface TableMapOptions {
  hasScriptField?: (table: string) => ScriptFieldAnswer;
}

/** The code-table entry of a table whose fields the knowledge could not read: any table may hold code (FIX-255). */
const UNREAD_FIELDS_ID = "code:unread";
const REBUILD = "Ask the user whether to rebuild it with ai-4-snow discover";
const UNREAD_FIELDS_EFFECT = `may have a script field: the fields of the instance's knowledge build could not be read. ${REBUILD}`;
/** The same where no build of the instance could be used as its pointer names it (FIX-318). */
const unreadEffect = ({ why, newer }: UnreadKnowledge): string =>
  `may have a script field: the instance's knowledge could not be read (${why}). ` +
  (newer ? "Ask the user to upgrade ai-4-snow first, or else whether to rebuild the knowledge with ai-4-snow discover" : REBUILD);

/**
 * The code-table entry of `table`: from code-tables.json, in any letter case as the catalogue's
 * tables match (FIX-096), else from the knowledge's script fields, asked for the name as it is
 * spelled and in lower case; none otherwise. A table whose fields could not be read counts as one
 * with a script field (FIX-255).
 */
export function codeTableEntry(table: string, options: TableMapOptions = {}): TableEntry | undefined {
  return codeEntryOf(table, table.trim(), options);
}

/** {@link codeTableEntry} of `table`, trimmed once by the caller as `name`. */
function codeEntryOf(table: string, name: string, options: TableMapOptions): TableEntry | undefined {
  const listed = CODE_ENTRIES.find((e) => matchesTable(e.table, name));
  if (listed) return listed;
  const known = options.hasScriptField;
  if (!known) return undefined;
  const lower = name.toLowerCase();
  const answers = lower !== table ? [known(table), known(lower)] : [known(table)];
  if (answers.includes(true)) return codeEntry(table, "changes a table with a script field (the knowledge's dictionary)", true, "code:knowledge");
  const unread = answers.find((answer) => typeof answer === "object");
  if (unread) return codeEntry(table, unreadEffect(unread), false, UNREAD_FIELDS_ID);
  return answers.includes("unread") ? codeEntry(table, UNREAD_FIELDS_EFFECT, false, UNREAD_FIELDS_ID) : undefined;
}

/**
 * The table entries a record write on `table` triggers (the table map, B-259): the catalogue's
 * entries and the code-table entry, and the `sys_*` catch-all only when no named group names the
 * table. Named groups give their rule IDs; every rule they give is tier X. A table matches in any
 * letter case (FIX-096); an `except` name counts only as it is spelled: it lifts an entry. An entry
 * for fields that could not be read only adds its rule: the catch-all stays beside it (FIX-255).
 */
export function tableEffects(table: string, options: TableMapOptions = {}): TableEntry[] {
  const name = table.trim();
  const matching = CATALOGUE.tables.filter((e) => matchesTable(e.table, name) && !e.except.includes(table));
  const out = matching.filter((e) => !e.fallback);
  const code = codeEntryOf(table, name, options);
  if (code) out.push(code);
  if (!out.some((e) => e.id !== UNREAD_FIELDS_ID && e.rules.some((rule) => NAMED_GROUP_RULES.has(rule)))) out.push(...matching.filter((e) => e.fallback));
  return out;
}

/**
 * A scoped namespace whose members are judged by their names (B-026): a member whose name holds
 * one of `words`, in any letter case, or whose name the analyzer cannot read, has `rule`'s effect;
 * on an object of a class of the namespace, a member a method row of the class names is that row's
 * (`setScheduleSysId` is a read). rules/namespaces.ts judges a parsed script, the text scan any
 * name of the namespace.
 */
export interface NamespaceEntry {
  readonly kind: "namespace";
  /** `namespace:<prefix>`. */
  readonly id: string;
  /** The namespace's name (`sn_atf`). */
  readonly prefix: string;
  readonly rule: string;
  /** Lower case. */
  readonly words: readonly string[];
  readonly effect: string;
  readonly verified: boolean;
}

/** The catalogue's namespaces (glide-api.json `namespaces`). */
export const NAMESPACES: readonly NamespaceEntry[] = Object.freeze(
  (glideApiData as { namespaces: Array<{ prefix: string; rule: string; words: string[]; effect: string; verified: boolean }> }).namespaces.map(
    (n): NamespaceEntry =>
      Object.freeze({
        kind: "namespace",
        id: `namespace:${n.prefix}`,
        prefix: n.prefix,
        rule: n.rule,
        words: Object.freeze(n.words.map((word) => word.toLowerCase())),
        effect: n.effect,
        verified: n.verified,
      }),
  ),
);

/** The namespace entry named `name` (`sn_atf`, `global.sn_atf`). */
export function namespaceEntry(name: string): NamespaceEntry | undefined {
  const bare = stripGlobal(name);
  return NAMESPACES.find((entry) => entry.prefix === bare);
}

/** True when a member's name holds one of the entry's words, in any letter case. */
export function namespaceWordIn(entry: NamespaceEntry, name: string): boolean {
  const lower = name.toLowerCase();
  return entry.words.some((word) => lower.includes(word));
}

/** What may follow a word at the end of a name's token: `rerun`, `requeued`, `rescheduling`, `autoexecute`. */
const WORD_ENDINGS: ReadonlySet<string> = new Set([
  ...["", "s", "e", "es", "d", "ed", "er", "ers", "or", "ors", "ing", "ings", "ning", "ner", "ners"],
  ...["ute", "utes", "uted", "uting", "ution", "utor", "utors"],
]);

/** A name's tokens, in lower case: `_`, `$` and digits part them, and so does a capital letter after a small one (`runAll`, `ATFRunner`). */
export function nameTokens(name: string): string[] {
  return name
    .split(/[^A-Za-z]+/)
    .flatMap((part) => part.split(/(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/))
    .filter((token) => token !== "")
    .map((token) => token.toLowerCase());
}

/**
 * True when one of the entry's words begins a token of the name, or ends one, an ending such as
 * `-s`, `-ed`, `-er` or `-ing` allowed (`start_time`, `runAll`, `rerun`, `requeued`), not inside one
 * (`truncated`). For a value the analyzer cannot type, whose members may be anything (B-026).
 */
export function namespaceTokenWordIn(entry: NamespaceEntry, name: string): boolean {
  return nameTokens(name).some((token) =>
    entry.words.some((word) => {
      if (token.startsWith(word)) return true;
      for (let at = token.indexOf(word, 1); at > 0; at = token.indexOf(word, at + 1)) if (WORD_ENDINGS.has(token.slice(at + word.length))) return true;
      return false;
    }),
  );
}

// ---------------------------------------------------------------------------------------
// Resolving a node to its catalogue entries

/** What {@link effectsAt} needs; a rule's walk context satisfies it. */
export interface EffectContext {
  readonly scopes: ScopeAnalysis;
  readonly values: Values;
  /** The whole script: the words it spells decide a `bare: false` entry on an untyped receiver (FIX-063). */
  readonly program: AnyNode;
  /** The node's parent and the key that holds it; needed for identifiers and `tableArg`. */
  readonly parent?: AnyNode;
  readonly key?: string;
}

export interface EffectMatch {
  readonly entry: ApiEntry;
  /** `class`: typed receiver. `bare`: receiver not typed, matched by method name. `global`: a global reference. */
  readonly via: "class" | "bare" | "global";
  /** The receiver class or global, when known. */
  readonly receiver?: string;
  /** The receiver's type is not relied on ({@link mayBeOther}), so its method may be another one of that name ({@link untypedEffects}, FIX-108). */
  readonly other?: true;
  /**
   * For a `dml` method or a global with `tableArg`: the tables written. For a method with
   * `tableArg`: the tables it acts on (B-035). Null for one the analyzer cannot resolve.
   */
  readonly tables: readonly (string | null)[];
  /**
   * The method's run, for a call that runs it without calling it by its name (`gr.update.call(gr)`,
   * a bound method, one kept in a variable) (FIX-106); absent for a call or a tag of the member.
   */
  readonly run?: MethodRun;
}

interface Receiver {
  name?: string;
  /** A record's table, or the table a catalogued class's constructor names (`new TableUtils('x')`); null when not known. */
  table: string | null;
  other?: true;
}

/**
 * The catalogue entries a node triggers. Method entries match on a call
 * (`gr.deleteRecord()`, `gr['update']()`) and on a template with the method as its tag, which
 * calls it (`gr.update`x``, FIX-070), in parentheses and an optional chain too, and on a call that
 * runs the method another way (`gr.update.call(gr)`, `Reflect.apply`, a bound or stored method:
 * invocations.ts, FIX-106), with its `run`. Global entries match on the exact reference
 * (`eval`, `sn_ws.RESTMessageV2`, the `Packages` of `Packages.java.io.File`). Calls with a
 * non-literal member name are not resolved here (EXEC-DYNAMIC-MEMBER).
 */
export function effectsAt(node: AnyNode, ctx: EffectContext): readonly EffectMatch[] {
  const { values, parent, key } = ctx;
  if (last?.node === node && last.values === values && last.parent === parent && last.key === key) return last.matches;
  const matches = findEffects(node, ctx);
  last = { node, values, parent, key, matches };
  return matches;
}

/**
 * The last answer of {@link effectsAt}: the rules of one walk ask for the same node one after the
 * other. The walk's values stand for its script and scopes. A failure is not kept.
 */
let last: { node: AnyNode; values: Values; parent: AnyNode | undefined; key: string | undefined; matches: readonly EffectMatch[] } | undefined;

function findEffects(node: AnyNode, ctx: EffectContext): EffectMatch[] {
  if (node.type === "CallExpression" || node.type === "TaggedTemplateExpression") return methodEffects(node, ctx);
  if (node.type === "Identifier" && !isVariableName(ctx.parent, ctx.key ?? "")) return [];
  // `global['GlideMultipleUpdate']` is the class its key names, so its table argument is read too (FIX-069).
  if (node.type === "Identifier" || node.type === "MemberExpression") {
    // A local alias of a global is matched where it is called (`var G = GlideMultipleUpdate;
    // new G('sys_user')`), so the call's table argument is known.
    const name = globalName(node, ctx.scopes) ?? (ctx.key === "callee" || ctx.key === "tag" ? aliasedGlobalName(node, ctx.scopes) : undefined);
    if (name === undefined) return [];
    const bare = stripGlobal(name);
    return globalsNamed(bare).map((entry) => ({ entry, via: "global" as const, receiver: bare, tables: globalTables(entry, node, ctx) }));
  }
  return [];
}

function globalTables(entry: GlobalEntry, node: AnyNode, ctx: EffectContext): Array<string | null> {
  if (entry.tableArg === undefined) return [];
  const parent = ctx.parent;
  // `GlideMultipleDelete`t``: the first argument is the list of the template's strings, its text when it has no `${…}` (FIX-108).
  if (parent?.type === "TaggedTemplateExpression" && parent.tag === node) {
    return [entry.tableArg === 0 && parent.quasi.expressions.length === 0 ? (parent.quasi.quasis[0]!.value.cooked ?? null) : null];
  }
  if (!parent || ctx.key !== "callee" || (parent.type !== "NewExpression" && parent.type !== "CallExpression")) return [null];
  if (parent.callee !== node) return [null];
  const arg = parent.arguments[entry.tableArg];
  if (!arg || arg.type === "SpreadElement") return [null];
  return ctx.values.valueOf(arg).map((v) => (v.kind === "Str" ? v.value : null));
}

const PROTOTYPE = ".prototype";

/** The receivers `object` may be, for a member of it named `method`; "" for any member (a rest element, `Object.values`). */
function receiversOf(object: AnyNode, method: string, ctx: EffectContext): Receiver[] {
  const name = globalName(object, ctx.scopes) ?? aliasedGlobalName(object, ctx.scopes);
  if (name !== undefined) {
    // `GlideRecord.prototype.update` is GlideRecord's method, and `TableUtils.prototype.drop`
    // TableUtils's (B-035): a prototype holds an instance's methods. A script can replace or re-chain
    // any prototype, so a method the class does not list is looked up by its name, and a member that
    // is not named may be any of the class's methods or anything else.
    const bare = stripGlobal(name);
    const owner = bare.endsWith(PROTOTYPE) ? bare.slice(0, -PROTOTYPE.length) : undefined;
    if (owner !== undefined && method === "" && knownClass(owner) !== undefined)
      return [
        { name: owner, table: null },
        { name: bare, table: null },
      ];
    return [{ name: owner !== undefined && lookupMethod(owner, method).length > 0 ? owner : bare, table: null }];
  }
  const receivers: Receiver[] = [];
  const typed = (value: AbstractValue, name: string, table: string | null): void => {
    const other = mayBeOther(value);
    receivers.push({ name, table, ...(other ? { other } : {}) });
    // A method its class does not have is judged by its name alone (fail closed, FIX-108).
    if (other && lookupMethod(name, method).length === 0) receivers.push({ table: null });
  };
  for (const value of ctx.values.valueOf(object)) {
    switch (value.kind) {
      case "GR":
        typed(value, value.class, value.table);
        break;
      case "GQ":
        typed(value, "GlideQuery", value.table);
        break;
      case "Element":
        typed(value, "GlideElement", null);
        break;
      case "User":
        typed(value, "GlideUser", null);
        break;
      case "Session":
        typed(value, "GlideSession", null);
        break;
      case "Class":
        receivers.push({ name: stripGlobal(value.name), table: value.table ?? null });
        break;
      case "Unknown":
        receivers.push({ table: null });
        break;
      case "Str":
      case "Plain":
        break;
    }
  }
  return receivers;
}

/**
 * The wrapper's write helpers: `A4S.mustInsert(gr)` writes like `gr.insert()` (B-614), also
 * through a local alias of `A4S`. Through any other receiver the catalogue's `A4S` entries
 * match them by name, so an untyped receiver still writes (fail closed, B-227).
 */
const A4S_WRITE_HELPERS: Readonly<Record<string, string>> = { mustInsert: "insert", mustUpdate: "update" };

function methodEffects(node: CallNode, ctx: EffectContext): EffectMatch[] {
  return methodRuns(node, ctx).flatMap((run) => (run.detached ? detachedEffects(run, ctx) : calledEffects(node, run.member, ctx)));
}

/**
 * The effects of a method that runs on `run.on` without a call of the member itself. The method is
 * the one of the member's object, so that object gives the class; the records written are the ones
 * of `run.on`. When the analyzer does not know their table, they may be any, the object's own too.
 * The wrapper's write helpers stay with the write rule, which counts them where they are taken (B-227).
 */
function detachedEffects(run: MethodRun, ctx: EffectContext): EffectMatch[] {
  const method = memberNameOf(run.member, ctx.values);
  if (method === undefined) return [];
  const own = receiversOf(run.member.object, method, ctx);
  const on = run.on ? ctx.values.valueOf(run.on) : [];
  const tables = new Set<string | null>();
  for (const value of on) if ((value.kind === "GR" || value.kind === "GQ") && value.table !== null) tables.add(value.table);
  if (on.length === 0 || !on.every((value) => (value.kind === "GR" || value.kind === "GQ") && value.table !== null)) {
    tables.add(null);
    for (const receiver of own) tables.add(receiver.table);
  } else if (on.some(mayBeOther)) {
    // A record that may be another value may be one on the object's own table (FIX-089).
    for (const receiver of own) tables.add(receiver.table);
  }
  const names = new Set(own.map((receiver) => receiver.name));
  const other = own.some((receiver) => receiver.other) || on.some(mayBeOther) ? { other: true as const } : {};
  const receivers = [...names].flatMap((name) => [...tables].map((table): Receiver => ({ ...(name === undefined ? {} : { name }), table, ...other })));
  return effectsOn(receivers, method, run.args, ctx)
    .filter((match) => !(match.entry.kind === "method" && match.entry.class === "A4S"))
    .map((match) => ({ ...match, run }));
}

function calledEffects(node: CallNode, callee: MemberExpression, ctx: EffectContext): EffectMatch[] {
  // A tag's first argument is the list of the template's strings: no record and no boolean, so a
  // helper writes in an unknown table and every argument condition holds (fail closed).
  if (node.type === "TaggedTemplateExpression") return memberEffects(callee, undefined, ctx);
  const helper = staticPropertyName(callee);
  if (
    helper !== undefined &&
    Object.hasOwn(A4S_WRITE_HELPERS, helper) &&
    (globalName(callee.object, ctx.scopes) ?? aliasedGlobalName(callee.object, ctx.scopes)) === "A4S"
  ) {
    const record = node.arguments[0];
    const receivers: Receiver[] = !record || record.type === "SpreadElement" ? [{ table: null }] : receiversOf(record, A4S_WRITE_HELPERS[helper]!, ctx);
    const written = effectsOn(receivers.length ? receivers : [{ table: null }], A4S_WRITE_HELPERS[helper]!, undefined, ctx);
    // A helper that may not be the wrapper's may write anything, as one of that name on a value of no known type does (FIX-141).
    return ctx.values.helperInDoubt() ? [...written, ...memberEffects(callee, node, ctx)] : written;
  }
  return memberEffects(callee, node, ctx);
}

/**
 * The method entries a member would trigger when called: `gr.deleteRecord` in
 * `gr.deleteRecord()`, or the same member as a template's tag or read without a call
 * (`var f = gr.deleteRecord`), where `call` is undefined and every argument condition holds (fail closed).
 */
export function memberEffects(
  callee: Extract<AnyNode, { type: "MemberExpression" }>,
  call: CallExpression | NewExpression | undefined,
  ctx: EffectContext,
): EffectMatch[] {
  const method = memberNameOf(callee, ctx.values);
  if (method === undefined) return [];
  return effectsOn(receiversOf(callee.object, method, ctx), method, call && argumentsFrom(call.arguments, 0), ctx);
}

/** The entries `method` triggers on a receiver the analyzer cannot type, with arguments that may be anything. */
export const untypedEffects = (method: string, ctx: EffectContext): EffectMatch[] => effectsOn([{ table: null }], method, undefined, ctx);

/**
 * The method entries a member taken by destructuring would trigger when called, as for the same
 * member read without a call (`tu.drop`, B-035): `method` on each value of the pattern's `sources`
 * (an initializer, an assignment's right side, a default), and by its bare name when the pattern
 * may take apart a value the analyzer does not see (`unseen`: a parameter, a loop head, a catch
 * clause, a member or element of another pattern's value), as on an untyped receiver (fail closed).
 */
export function patternEffects(sources: readonly AnyNode[], unseen: boolean, method: string, ctx: EffectContext): EffectMatch[] {
  return effectsOn(patternReceivers(sources, unseen, method, ctx), method, undefined, ctx);
}

/**
 * What a member of a pattern's values may be when the analyzer cannot name it (a key computed at
 * run time, a rest element): every method with a rule of each catalogued receiver among them and
 * of the classes it extends; `untyped` when one of them is a value it cannot type or does not see,
 * or a class whose unlisted methods are matched by their bare names.
 */
export function unnamedMemberEffects(sources: readonly AnyNode[], unseen: boolean, ctx: EffectContext): { matches: EffectMatch[]; untyped: boolean } {
  const matches = new Map<string, EffectMatch>();
  let untyped = false;
  for (const receiver of patternReceivers(sources, unseen, "", ctx)) {
    if (!receiver.name || !closedClass(receiver.name)) untyped = true;
    if (!receiver.name) continue;
    const chain = classChain(receiver.name);
    for (const entry of CATALOGUE.methods) {
      if (entry.rule === null || !chain.includes(entry.class) || matches.has(entry.id)) continue;
      matches.set(entry.id, { entry, via: "class", receiver: receiver.name, tables: [] });
    }
  }
  return { matches: [...matches.values()], untyped };
}

function patternReceivers(sources: readonly AnyNode[], unseen: boolean, method: string, ctx: EffectContext): Receiver[] {
  const receivers = sources.flatMap((source) => receiversOf(source, method, ctx));
  if (unseen) receivers.push({ table: null });
  return receivers;
}

/** The entries `method` triggers on each receiver. An argument that `args` does not hold may be anything: its condition holds (fail closed). */
function effectsOn(receivers: readonly Receiver[], method: string, args: readonly Argument[] | undefined, ctx: EffectContext): EffectMatch[] {
  const matches = new Map<string, { entry: MethodEntry; via: "class" | "bare"; receiver?: string; other?: true; tables: Array<string | null> }>();
  for (const receiver of receivers) {
    let entries = receiver.name ? lookupMethod(receiver.name, method) : [];
    let via: "class" | "bare" = "class";
    if (entries.length === 0 && !(receiver.name && closedClass(receiver.name))) {
      entries = lookupBareMethod(method, (cls) => namesClass(ctx, cls));
      via = "bare";
    }
    // A method found by its bare name on an instance whose constructor names a table (`new
    // TableUtils('x')`, B-035) writes a table that constructor does not vouch for. The record a
    // detached method runs on (FIX-106) does.
    const constructed = via === "bare" && receiver.name !== undefined && knownClass(receiver.name)?.tableArg !== undefined;
    const table = constructed ? null : receiver.table;
    for (const entry of entries) {
      if (entry.when && args && !conditionHolds(entry.when, args, ctx)) continue;
      const key = `${entry.id}|${via}|${receiver.name ?? ""}`;
      const match = matches.get(key) ?? { entry, via, ...(receiver.name ? { receiver: receiver.name } : {}), tables: [] };
      if (entry.dml && !match.tables.includes(table)) match.tables.push(table);
      if (receiver.other) match.other = true;
      if (entry.tableArg !== undefined) {
        for (const table of actedTables(entry.tableArg, args, receiver, ctx)) if (!match.tables.includes(table)) match.tables.push(table);
      }
      matches.set(key, match);
    }
  }
  return [...matches.values()];
}

/** A table name a finding can carry: letters, digits and `_`; any other text names no table. */
const TABLE_NAME = /^[A-Za-z0-9_]+$/;
const tableName = (text: string | null): string | null => (text !== null && TABLE_NAME.test(text) ? text : null);

/**
 * The tables a method with `tableArg` acts on (B-035): the values of that argument where the run
 * passes it, else the table the receiver's constructor names; null for one that is not a literal
 * table name or that the analyzer does not see (a spread, an argument list it cannot read), and for
 * a method taken without a call or used as a template's tag, whose arguments it does not read
 * (fail closed).
 */
function actedTables(tableArg: number, args: readonly Argument[] | undefined, receiver: Receiver, ctx: EffectContext): Array<string | null> {
  if (!args) return [null];
  if (tableArg >= args.length) return [tableName(receiver.table)];
  const arg = args[tableArg];
  if (arg === undefined) return [null];
  return ctx.values.valueOf(arg).map((value) => (value.kind === "Str" ? tableName(value.value) : null));
}

/** The words each script spells, computed once, on first need. */
const scriptWords = new WeakMap<AnyNode, ReadonlySet<string>>();
const WORDS = /[\w$]+/g;
/** The words of the script around a `javascript:` value's script, which count as that script's own (FIX-113). */
const aroundWords = new WeakMap<AnyNode, ReadonlySet<string>>();

/** The words the script spells, as {@link namesClass} reads them. */
export function programWords(ctx: EffectContext): ReadonlySet<string> {
  let words = scriptWords.get(ctx.program);
  if (!words) scriptWords.set(ctx.program, (words = scriptWordsOf(ctx.program, ctx.values)));
  return words;
}

/** The words of a text (FIX-113): of the script around a `javascript:` value's script, comments too. */
export const textWords = (text: string): ReadonlySet<string> => new Set(text.match(WORDS) ?? []);

/**
 * Counts `words` as spelled by `program`, the script of a `javascript:` value: it is code of the
 * script that holds the value, whose names it names too (FIX-113).
 */
export function countAround(program: AnyNode, words: ReadonlySet<string>): void {
  aroundWords.set(program, words);
}

/**
 * True when the script names `cls` (its last dotted part) as an identifier (a variable, a member
 * or a key), as a word of a string or a template's text, or as a word of what a `+` or a template
 * spells where the analyzer reads its parts (`'Glide' + 'Properties'`) (FIX-063); for the script of
 * a `javascript:` value, also as a word of the script around it (FIX-113).
 */
export function namesClass(ctx: EffectContext, cls: string): boolean {
  const word = cls.slice(cls.lastIndexOf(".") + 1);
  return programWords(ctx).has(word) || aroundWords.get(ctx.program)?.has(word) === true;
}

/**
 * True when only `TableUtils`'s `drop*` prefix row matches, on a value the analyzer cannot type, in
 * a script that never names TableUtils: a word such as `dropdown`, which no row matched before
 * B-035. Handed straight to a function, it is judged as before the row (B-035 review round 4).
 */
export function dropWord(matches: readonly EffectMatch[], ctx: EffectContext): boolean {
  return (
    matches.length > 0 &&
    matches.every((m) => m.via !== "class" && m.entry.kind === "method" && m.entry.class === "TableUtils" && m.entry.method.endsWith("*")) &&
    !namesClass(ctx, "TableUtils")
  );
}

const isConcat = (node: AnyNode): node is Extract<AnyNode, { type: "BinaryExpression" }> => node.type === "BinaryExpression" && node.operator === "+";

function scriptWordsOf(program: AnyNode, values: Values): ReadonlySet<string> {
  const found = new Set<string>();
  const add = (text: string): void => {
    for (const word of text.match(WORDS) ?? []) found.add(word);
  };
  const { nodes, parents } = treeNodes(program);
  // For each node, whether its children are operands of a `+` (then its chain is read from the outermost one).
  const chains: boolean[] = [];
  for (let at = 0; at < nodes.length; at++) {
    const node = nodes[at]!;
    const operand = at > 0 && chains[parents[at]!]!;
    if (node.type === "Identifier") found.add(node.name);
    else if (node.type === "Literal" && typeof node.value === "string") add(node.value);
    else if (node.type === "TemplateElement") add(node.value.cooked ?? node.value.raw);
    if (!operand && (isConcat(node) || node.type === "TemplateLiteral")) for (const run of knownRuns(node, values)) add(run);
    chains.push(isConcat(node) || (operand && node.type === "ParenthesizedExpression"));
  }
  return found;
}

/** The names each script spells as code, computed once, on first need (B-026). */
const scriptNames = new WeakMap<AnyNode, ReadonlySet<string>>();

/**
 * True when the script names `name` as code: as an identifier (a variable, a member or a key), as
 * a whole string (`global['sn_atf']`, `Reflect.get(global, 'sn_atf')`), or as a whole run of what a
 * `+` or a template spells where the analyzer reads its parts (`'sn_' + 'atf'`). A word inside a
 * longer string (`'sn_atf.runner.enabled'`) does not count, unlike {@link namesClass}'s (B-026).
 */
export function namesAsCode(ctx: EffectContext, name: string): boolean {
  let names = scriptNames.get(ctx.program);
  if (!names) scriptNames.set(ctx.program, (names = scriptNamesOf(ctx.program, ctx.values)));
  return names.has(name);
}

function scriptNamesOf(program: AnyNode, values: Values): ReadonlySet<string> {
  const found = new Set<string>();
  const { nodes, parents } = treeNodes(program);
  // For each node, whether its children are operands of a `+` (then its chain is read from the outermost one).
  const chains: boolean[] = [];
  for (let at = 0; at < nodes.length; at++) {
    const node = nodes[at]!;
    const operand = at > 0 && chains[parents[at]!]!;
    if (node.type === "Identifier") found.add(node.name);
    else if (node.type === "Literal" && typeof node.value === "string" && !operand) found.add(node.value);
    if (!operand && (isConcat(node) || node.type === "TemplateLiteral")) for (const run of knownRuns(node, values)) found.add(run);
    chains.push(isConcat(node) || (operand && node.type === "ParenthesizedExpression"));
  }
  return found;
}

/**
 * What an outermost `+` chain or a template spells: each run of the parts the analyzer reads,
 * joined. Each operand is read once, without recursion over the chain.
 */
function knownRuns(root: AnyNode, values: Values): string[] {
  const parts: Array<string | undefined> = [];
  if (root.type === "TemplateLiteral") {
    root.quasis.forEach((quasi, i) => {
      parts.push(quasi.value.cooked ?? undefined);
      const expression = root.expressions[i];
      if (expression) parts.push(values.stringOf(expression));
    });
  } else {
    const stack: AnyNode[] = [root];
    while (stack.length > 0) {
      let next = stack.pop()!;
      while (next.type === "ParenthesizedExpression") next = next.expression;
      if (isConcat(next)) stack.push(next.right, next.left);
      else parts.push(values.stringOf(next));
    }
  }
  const runs: string[] = [];
  let run = "";
  for (const part of [...parts, undefined]) {
    if (part !== undefined) run += part;
    else if (run !== "") {
      runs.push(run);
      run = "";
    }
  }
  return runs;
}

function conditionHolds(condition: ArgCondition, args: readonly Argument[], ctx: EffectContext): boolean {
  const arg = args[condition.arg];
  if (!arg) return true;
  if (condition.equals !== undefined) {
    return !(arg.type === "Literal" && typeof arg.value === "boolean" && arg.value !== condition.equals);
  }
  if (condition.constant === false) return ctx.values.stringOf(arg) === undefined;
  return true;
}

// ---------------------------------------------------------------------------------------
// Server globals (server-globals.json)

export interface GlobalGroup {
  readonly id: string;
  /** True when the names are defined in Scripts - Background. */
  readonly available: boolean;
  /** The rule that reports a use of a name that is not available. */
  readonly rule?: string;
  readonly names: readonly string[];
  readonly verified: boolean;
}

export interface ScopeNamespace {
  readonly prefix: string;
  readonly effect: string;
  readonly verified: boolean;
}

export const SERVER_GLOBALS: { readonly groups: readonly GlobalGroup[]; readonly namespaces: readonly ScopeNamespace[] } = serverGlobalsData as {
  groups: GlobalGroup[];
  namespaces: ScopeNamespace[];
};

const globalGroups = new Map<string, GlobalGroup>();
for (const group of SERVER_GLOBALS.groups) for (const name of group.names) if (!globalGroups.has(name)) globalGroups.set(name, group);

/** The group a global identifier belongs to, if it is a known server-side or context global. */
export function serverGlobal(name: string): GlobalGroup | undefined {
  return globalGroups.get(name);
}

/** The application-scope namespace an identifier lives in (`sn_ws`, `x_acme_app`). */
export function scopeNamespace(name: string): ScopeNamespace | undefined {
  return SERVER_GLOBALS.namespaces.find((ns) => name.startsWith(ns.prefix));
}

// ---------------------------------------------------------------------------------------
// Hot tables (hot-tables.json)

export interface HotTable {
  readonly table: string;
  readonly descendants?: boolean;
  readonly selectiveKeys: readonly string[];
  readonly verified: boolean;
}

export const HOT_TABLES: { readonly rangeKeys: readonly string[]; readonly tables: readonly HotTable[] } = hotTablesData as {
  rangeKeys: string[];
  tables: HotTable[];
};

/**
 * The hot-table entry for `table`: a direct match, or an ancestor entry with
 * `descendants` reached through `parentOf` (tables.tsv `parent`).
 */
export function hotTable(table: string, parentOf?: (table: string) => string | undefined): HotTable | undefined {
  const name = table.trim();
  const direct = HOT_TABLES.tables.find((e) => matchesTable(e.table, name));
  if (direct || !parentOf) return direct;
  const seen = new Set<string>([table]);
  for (let parent = parentOf(table) ?? parentOf(normalizeNeverName(table)); parent && !seen.has(parent); parent = parentOf(parent)) {
    seen.add(parent);
    const ancestor = parent.trim();
    const entry = HOT_TABLES.tables.find((e) => e.descendants && matchesTable(e.table, ancestor));
    if (entry) return entry;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------
// ES features (es-features.json)

export interface SyntaxFeature {
  readonly id: string;
  readonly label: string;
  readonly since: string;
  readonly verified: boolean;
}

export interface EsApi {
  readonly name: string;
  readonly kind: "static" | "method" | "global" | "syntax";
  readonly verified: boolean;
}

interface EsFeatures {
  syntax: SyntaxFeature[];
  reservedWords: Array<{ words: string[]; verified: boolean }>;
  targets: Record<EsLevel, { missing: EsApi[]; unsupported: EsApi[] }>;
}

export const ES_FEATURES: Readonly<EsFeatures> = esFeaturesData as EsFeatures;

const reservedWords = new Set(ES_FEATURES.reservedWords.flatMap((group) => group.words));

/** True when `word` cannot be an unquoted property key or dotted member at `level`. */
export function isReservedPropertyWord(word: string, level: EsLevel): boolean {
  return level === "es5" && reservedWords.has(word);
}

/** Library APIs undefined at run time at `level` (ES-BUILTIN-API). */
export function missingBuiltins(level: EsLevel): readonly EsApi[] {
  return ES_FEATURES.targets[level].missing;
}

/** Features the platform disallows at `level` (ES-UNSUPPORTED). */
export function unsupportedFeatures(level: EsLevel): readonly EsApi[] {
  return ES_FEATURES.targets[level].unsupported;
}

// ---------------------------------------------------------------------------------------
// Secret patterns (secret-patterns.json; the names and forms of a secret are the masking's, B-240)

export { isSecretFieldName, normalizeName, secretTextPatterns, secretValueKind } from "../mask/names.js";

export interface PatternEntry {
  readonly id: string;
  readonly pattern: string;
  readonly flags: string;
  readonly verified: boolean;
}

interface SecretPatterns {
  fieldTypes: Array<{ type: string; verified: boolean }>;
  credentialTables: Array<{ table: string; verified: boolean }>;
  piiFields: PatternEntry[];
}

export const SECRET_PATTERNS: Readonly<SecretPatterns> = secretPatternsData as SecretPatterns;

const compile = (entries: readonly PatternEntry[]): Array<{ id: string; regex: RegExp }> =>
  entries.map((e) => ({ id: e.id, regex: new RegExp(e.pattern, e.flags) }));
const piiNames = compile(SECRET_PATTERNS.piiFields);

/** True for dictionary types that hold secrets (`password`, `password2`). */
export function isSecretFieldType(type: string): boolean {
  return SECRET_PATTERNS.fieldTypes.some((t) => t.type === type);
}

/** True when a read of `table` exposes credentials. */
export function isCredentialTable(table: string): boolean {
  const name = table.trim();
  return SECRET_PATTERNS.credentialTables.some((t) => matchesTable(t.table, name));
}

/** True when a field name holds personal data. */
export function isPiiField(name: string): boolean {
  return piiNames.some((p) => p.regex.test(name));
}
