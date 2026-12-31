// The analyzer as the CLI uses it (B-210, SAN-10): analyse, apply the policy, and shape the
// answer for an agent — grouped findings, blocks first, at most 10, and one deterministic
// `next` sentence that says whether to edit the script or to ask the user (reviews/07 §2.2, §8).
// Pure: no I/O.

import { ANALYZER_INTERNAL, FALLBACK_RULES } from "./fallback.js";
import { groupFindings } from "./group.js";
import { analyzeWithComments } from "./index.js";
import {
  decidePrerun,
  FRAME_RULE,
  frameVersion,
  POLICY_PROPERTY_RULE,
  type AppliedSuppression,
  type Decision,
  type PolicyContext,
  type PolicyFinding,
  type PolicyFlags,
  type RuleCatalog,
  type RuleDef,
} from "./policy/prerun.js";
import { NEVER_LIST } from "../never/index.js";
import { CORRECTNESS_RULES, isTypoBound } from "./rules/correctness.js";
import { DANGEROUS_RULES } from "./rules/dangerous.js";
import { DATA_RULES, REDACTION_NOTE } from "./rules/data.js";
import { ES_RULE_DEFS } from "./rules/es.js";
import { FRAME_RULE_DEFS, frameNext } from "./rules/frame.js";
import { HIDDEN_CHAR_RULES } from "./rules/hidden.js";
import type { UnreadKnowledge } from "./api.js";
import { KB_RULES, SCHEMA_NAME, type AnalyzerKnowledge } from "./rules/kb.js";
import { NEVER_RULE_DEFS, PROPERTY_NAME_FIX, PROPERTY_ROW_FIX } from "./rules/never.js";
import { FULL_SCAN_CONSENT, PERF_RULES } from "./rules/perf.js";
import { QUERY_SCRIPT_RULES } from "./rules/query-script.js";
import { TRAILER_RULES } from "./rules/trailer.js";
import { UNRESOLVED_TABLE_RULE, UNRESOLVED_TABLE_RULES } from "./rules/unresolved-table.js";
import { UNMODELED_RULES } from "./rules/unmodeled.js";
import { WRITE_TIER_RULES } from "./rules/write.js";
import { QUERY_BODY_FIX, QUERY_RUNTIME_FIX, QUERY_SCAN_FIX, QUERY_TEXT_FIX, QUERY_UNFOLLOWED_FIX, isValueGlobalsFix } from "./query-body.js";
import { heldSuppressions, parseSuppressions, SUPPRESS_RULES, unusedSuppressions } from "./suppress.js";
import type { Analysis, EsLevel, Finding, WriteTargets } from "./types.js";
import { quoteInstance } from "../untrusted.js";

// node:crypto as its CommonJS object: an `import` of it builds its whole namespace, which loads WebCrypto as well, and a
// verdict needs one hash (FIX-138).
const { createHash } = process.getBuiltinModule("node:crypto");

/** Every rule the run-time analyzer can report, with its tier. */
export const RULE_CATALOG: RuleCatalog = new Map<string, RuleDef>(
  [
    ...ES_RULE_DEFS,
    ...WRITE_TIER_RULES,
    ...DANGEROUS_RULES,
    ...NEVER_RULE_DEFS,
    ...UNRESOLVED_TABLE_RULES,
    ...UNMODELED_RULES,
    ...QUERY_SCRIPT_RULES,
    ...DATA_RULES,
    ...KB_RULES,
    ...CORRECTNESS_RULES,
    ...PERF_RULES,
    ...FALLBACK_RULES,
    ...SUPPRESS_RULES,
    ...HIDDEN_CHAR_RULES,
    ...FRAME_RULE_DEFS,
    ...TRAILER_RULES,
  ].map((rule) => [rule.id, rule]),
);

export const MAX_SHOWN_FINDINGS = 10;

/** The first sentence of `next` when the analyzer failed (ANALYZER-INTERNAL): nothing was sent, and no flag sends it (FIX-112). */
const ANALYZER_FAILED =
  "The analyzer failed on this script (a bug in ai-4-snow), so it was not checked and not sent, and no flag sends it. Report the failure to the user.";

/**
 * The `next` of a script that holds a `javascript:` value whose script the never list cannot read
 * (FIX-113, query-body.ts): its ANALYZER-INTERNAL names that fix, and no flag sends the script.
 */
const QUERY_BODY_NEXT =
  "A javascript: value in a query holds a script the never list cannot read, and no flag sends this script: " +
  "write the value as one call of an allow-listed read-only helper with literal arguments, or compute the value in the script.";

/**
 * The `next` of such a script where the query parser reads no value (review round 2): text that is
 * no query (a message, markup) is reworded, not computed.
 */
const QUERY_TEXT_NEXT =
  "A string holds javascript: where the query parser reads no value, and the never list cannot read the script that may follow it there, so no flag sends this script: " +
  "if the string is not a query (a message, markup), reword it so that it does not hold javascript:.";

/** The `next` of a `javascript:` the text scan cannot read (review rounds 2 and 3): a comment, a regular expression, a template, not a value to compute. */
const QUERY_SCAN_NEXT =
  "The script does not parse, and a javascript: stands where the text scan cannot read the script it may hold (a comment, a regular expression, a template, an E4X literal), " +
  "so no flag sends this script: remove it from there, or write the script so that it parses.";

/** The `next` of a query's value the analyzer stopped following, in a script that holds `javascript:` (review round 3): no value script to rewrite. */
const QUERY_UNFOLLOWED_NEXT =
  "The analyzer stopped following a query's value (past 32 nested calls, variables, parameters or lists, or 128 alternatives or 32 parts) in a script that holds javascript:, " +
  "so the never list cannot read the scripts it may hold, and no flag sends this script: build the value with fewer nested calls, variables, parts or alternatives.";

/** The fixes of a `javascript:` value's script the never list cannot read (query-body.ts), and the `next` of each. */
const QUERY_BODY_NEXTS: ReadonlyMap<string, string> = new Map([
  [QUERY_BODY_FIX, QUERY_BODY_NEXT],
  [QUERY_TEXT_FIX, QUERY_TEXT_NEXT],
  [QUERY_SCAN_FIX, QUERY_SCAN_NEXT],
  [QUERY_UNFOLLOWED_FIX, QUERY_UNFOLLOWED_NEXT],
]);

/**
 * What `next` says for a write in a `javascript:` value's script after the script may have changed the
 * global object (FIX-265): no flag sends it, so it names none, only the fixes, each with the change it names.
 */
const VALUE_GLOBALS_NEXT =
  "A javascript: value's script of this script writes after the script may have changed the global object or a platform global, so the analyzer cannot tell which table it writes, and no flag sends the script.";

/** An ANALYZER-INTERNAL of the analyzer's own failure, not of a `javascript:` value's script it cannot read (FIX-113). */
export const analyzerFailed = (f: Pick<Finding, "rule" | "fix">): boolean => f.rule === ANALYZER_INTERNAL && !QUERY_BODY_NEXTS.has(f.fix ?? "");
/** An ANALYZER-INTERNAL of a `javascript:` value's script the never list cannot read (FIX-113): no failure of the analyzer, and no flag sends it. */
export const queryBodyUnread = (f: Pick<Finding, "rule" | "fix">): boolean => f.rule === ANALYZER_INTERNAL && QUERY_BODY_NEXTS.has(f.fix ?? "");

/** What `next` asks for before the consent to a write on a table the analyzer cannot resolve (B-036): the person sees which tables, and how many records. */
const COUNT_FIRST =
  "The analyzer cannot tell which table this script writes. First run a read-only script that prints, for each table its parameters name, " +
  "A4S.count(table, query) with the write's own query, and show the user the tables and the counts. " +
  "Naming the table as a literal where the record is created removes WRITE-UNRESOLVED-TABLE instead.";

/**
 * What `next` says for a write on a table the run's parameters do not name (FIX-159; OD-75 E15-Q6): no
 * flag sends it, so it names no flag, only the two fixes; the text scan's, for a script that does
 * not parse, first asks for the syntax.
 */
const computedTableNext = (unparsed: boolean, raw: boolean): string => {
  // `--raw` posts no wrapper, so no A4S.params: a --file needs a run without it.
  const file = `pass the table's name as a --file${raw ? " in a run without --raw" : ""} and create the record on A4S.params.<name>`;
  return unparsed
    ? `The script does not parse, so the text scan cannot tell which table it writes, and no flag sends it. Fix the syntax, so the analyzer can check each write; create each record on a table named as a literal, or ${file}.`
    : "The analyzer cannot tell which table this script writes, and the run's parameters do not name it, so no flag sends the script. " +
        `Create each record on a table named as a literal, such as new GlideRecord('x_acme_request'), and write it where it is created or hand it to the script's own function by a plain call of its own name, which the analyzer follows where the script enters the function no other way, or ${file}.`;
};

export interface Verdict {
  decision: Decision;
  engine: string;
  target: { es: EsLevel };
  /** "write" when the script has any W or X finding (what --write or --allow would unlock), or did not parse and has --write. */
  mode: "read" | "write";
  findings: Finding[];
  /** Findings not shown (beyond the first 10). */
  omitted: number;
  forced: string[];
  /** What `--allow` unlocked, as given: `<RULE>:<table>`, or a tier-X rule ID for a finding that names no table (B-260). */
  allowed: string[];
  /** Rule IDs of the warnings neither `--force` nor `--allow` made (B-273); hidden findings count too. */
  warned: string[];
  refused: string[];
  /** The protected instance is read-only and the script (or `--write`) would write: no flag unlocks it (OD-11, B-227). */
  writeRefused?: true;
  /** A finding of the never list blocks (B-019): no flag unlocks the script, on any profile, so nothing asks for consent. */
  neverBlocked?: true;
  /** In a story frame, FRAME-READ-STRICT blocks (B-967): no flag unlocks the script, on any profile, so nothing asks for consent. */
  frameBlocked?: true;
  /** Findings lowered by an inline suppression comment (§7.2). */
  suppressed: AppliedSuppression[];
  usage: string[];
  next?: string;
  /** SHA-256 of the script as decoded: the script the analyzer judged and the user is shown. */
  scriptHash: string;
  /**
   * The knowledge build the KB rules checked the script against; absent when they did not run. The
   * CLI copies this object into `analysis.knowledge`; FIX-011's quoteInstance records for it what
   * of the instance the shown findings print (each string the knowledge answered, such as a table or
   * field name, a label, a choice value or the build tag, or its staleness detail, that a finding's
   * message, fix or suggestions contain), which the output's tripwire scans (markAnalysis).
   */
  knowledge?: { build: string; stale: boolean };
  /**
   * The runtime schema assertion (§5.3, SAN-20): table → fields the knowledge could not confirm
   * (the KB-UNKNOWN-TABLE, KB-UNKNOWN-FIELD and KB-FIELD-ON-CHILD names), checked by the wrapper
   * before the script's first line. Whenever the knowledge flags such a name (B-253), stale or
   * not, and whatever the policy did with the finding; never with --raw (no wrapper).
   */
  schemaAssertions?: Record<string, string[]>;
  /** What the knowledge has instead of an asserted name (`table` or `table.field` → full names), for the A4S_SCHEMA error. */
  schemaSuggestions?: Record<string, string[]>;
  /**
   * The script's literal write targets (B-034), which a write run's `before()` checks against the
   * never list before the script's first line; never with --raw (no wrapper).
   */
  writeTargets?: WriteTargets;
}

export interface JudgeOptions {
  raw?: boolean;
  rollback?: boolean;
  flags: PolicyFlags;
  context: PolicyContext;
  /** Show `info` findings too (check, --verbose). */
  includeInfo?: boolean;
  /** Show every finding (check --all). */
  all?: boolean;
  /** The knowledge build of the target instance, for the KB rules (B-315). Stale knowledge sets `context.knowledgeStale`. */
  knowledge?: AnalyzerKnowledge;
  /** The instance's knowledge was built and cannot be used: a write of any table is WRITE-CODE (FIX-318). */
  unread?: UnreadKnowledge;
  /** The resolved target (target.ts); es5 in the global scope when absent. */
  target?: { es: EsLevel; scope: string };
  /** The text of each `--file` by its parameter's name, for the never list (FIX-064). */
  files?: Readonly<Record<string, string>>;
  /** B-273: the `table:field` pairs of the profile's SN_PERF_ALLOW, custom fields a person says are indexed. */
  perfAllow?: readonly string[];
}

export function scriptHash(script: string): string {
  return createHash("sha256").update(script, "utf8").digest("hex");
}

const ACTION_ORDER: Record<string, number> = { block: 0, warn: 1, info: 2 };

/**
 * The `next` of a write refused on a protected instance (OD-11, B-227): `refused` are its W and X
 * rules, none when `--write` alone was refused. It names no flag: none unlocks a write there, so
 * the agent must not look for one.
 */
export function readOnlyNext(refused: readonly string[]): string {
  const what = refused.length ? `${refused.join(", ")} never run` : "A write never runs";
  return `${what} on a protected instance: it is read-only, and no flag unlocks that. Tell the user; use an unprotected development instance instead.`;
}

/** Why a never finding may be coarse: the analyzer could not see the table, or only a text scan judged the script. */
export interface NeverNextHints {
  /** A finding has confidence medium: the analyzer could not see the table or field a write goes to. */
  coarse?: boolean;
  /** A finding of the update set's rows has confidence medium: the analyzer could not see the object or the preference a call or write goes to (B-259). */
  coarseUpdateSet?: boolean;
  /**
   * Property writes the analyzer cannot tell from one of `ai4snow.policy` (FIX-048): `only` when no
   * finding of that rule is a write that names it.
   */
  unnamed?: "only" | "some";
  /** The script runs in a story frame, where it only reads: no hint says how to restructure a write (B-259 review round 2). */
  framed?: boolean;
  /** The version of the never list the frame names, in words (B-947); the list's own without it. */
  frameVersion?: string;
  /** The script did not parse: only the text scan judged it. */
  unparsed?: boolean;
  /** The analyzer failed on the script (ANALYZER-INTERNAL): only the text scan judged it. */
  failed?: boolean;
  /** A `javascript:` value's script with text built at run time names a target of the list (FIX-156). */
  runtime?: boolean;
}

/** The never list's rows about the update set and the application (B-259). */
const UPDATE_SET_RULES: ReadonlySet<string> = new Set(["WRITE-UPDATESET-SWITCH", "WRITE-UPDATESET-LIFECYCLE"]);

/** The never list's rows about rights and credentials (B-946). */
const RIGHTS_RULES: ReadonlySet<string> = new Set(["NEVER-GRANT", "NEVER-IMPERSONATE", "NEVER-DECRYPT", "NEVER-CREDENTIAL"]);

/** The rows that take a call that may write nothing (B-946). */
const CALL_RULES: ReadonlySet<string> = new Set(["NEVER-IMPERSONATE", "NEVER-DECRYPT", "WRITE-AUTOSYSFIELDS", "NEVER-TABLEUTILS-DROP"]);

/** A suppression comment, which a story frame refuses (B-947): `next` names the comment, not a write. */
const COMMENT_RULE = "META-SUPPRESS-IGNORED";

/**
 * The `next` of a script the never list refuses (B-019), on every profile: it names the rules and
 * the list's version, and no flag, since none unlocks them. The reserved `ai4snow.policy` (OD-31)
 * keeps its own words, and the update set's rows (B-259) say who selects the set. A coarse refusal
 * says how to let the analyzer see the write.
 */
export function neverNext(rules: readonly string[], hints: NeverNextHints = {}): string {
  const sorted = [...new Set(rules)].sort();
  const others = sorted.filter((rule) => rule !== POLICY_PROPERTY_RULE && rule !== COMMENT_RULE);
  const parts: string[] = [];
  if (sorted.includes(POLICY_PROPERTY_RULE) && hints.unnamed !== "only") {
    parts.push("Remove the write to ai4snow.policy: that property is reserved, and only the instance owner sets it, in the instance.");
  }
  if (hints.unnamed && hints.framed) {
    parts.push("Remove each property write whose name the analyzer cannot tell from ai4snow.policy, which only the instance owner sets.");
  } else if (hints.unnamed) {
    parts.push(
      "Name each property the script writes as a literal, as in gs.setProperty('x_acme.flag', value): the analyzer cannot tell the write from one of ai4snow.policy, which only the instance owner sets.",
    );
  }
  if (others.length > 0) {
    parts.push(
      `Remove the writes${others.some((rule) => CALL_RULES.has(rule)) ? " and calls" : ""} ${others.join(", ")} found${others.length < sorted.length ? " too" : ""}; if such a change is needed, a person makes it in the instance.`,
    );
  }
  if (sorted.includes(COMMENT_RULE)) parts.push("Remove every ai4snow-disable comment: no comment lowers a finding in a story frame.");
  if (sorted.some((rule) => UPDATE_SET_RULES.has(rule))) {
    parts.push(
      "A person selects the update set and the application in the instance's UI, and completes the set there; for a separate AI account, only a person's signed selection when a story frame opens may select it (B-945, which ai-4-snow does not offer yet). No script switches them or changes a set.",
    );
  }
  if (sorted.some((rule) => RIGHTS_RULES.has(rule))) {
    parts.push(
      "A person grants roles and groups, impersonates a user and sets passwords and credentials in the instance's UI; no script does, and none decrypts a value.",
    );
  }
  if (hints.runtime) {
    parts.push(
      "Where a javascript: value's script holds text built at run time and names a target of the list, build the value from literals alone, or compute it in the script.",
    );
  }
  if (hints.failed) {
    parts.push("The analyzer failed on this script, so only a text scan judged it: simplify the script, and report the failure as a bug in ai-4-snow.");
  } else if (hints.unparsed) {
    parts.push("The script does not parse, so only a text scan judged it: fix the syntax, so the analyzer can check each write.");
  } else {
    if (hints.coarse) {
      parts.push(
        "Where the analyzer could not see the table or field a write goes to (confidence medium), name the table where the record is created, or inline the helper, so it can check the write.",
      );
    }
    if (hints.coarseUpdateSet) {
      parts.push(
        "Where the analyzer could not see the object or the preference a call or write goes to (confidence medium), create the object where it is used, name a preference by its literal name, and write the record where it is created, or inline the helper, so it can check it.",
      );
    }
  }
  parts.push(
    `${sorted.join(", ")} ${sorted.length > 1 ? "are" : "is"} on ai-4-snow's never list (${hints.frameVersion ?? `version ${NEVER_LIST.version}`}). No flag unlocks this. Tell the user.`,
  );
  return parts.join(" ");
}

/** A property write refused because its name or its row is not known (FIX-048), not because it names a listed property. */
const isUnnamedProperty = (f: Finding): boolean => f.fix === PROPERTY_NAME_FIX || f.fix === PROPERTY_ROW_FIX;

const isPerf = (f: Finding): boolean => f.rule.startsWith("PERF-");

/** The one-sentence instruction for the agent (§8.2), or undefined when nothing blocks. */
export function nextStep(
  findings: readonly Finding[],
  refused: readonly string[],
  decision: Decision,
  writeRefused = false,
  unparsed = false,
  /** `--force` lacks only `--write` (PolicyResult.forceNeedsWrite); `raw`: the run has `--raw`, which a write refuses. */
  force: { needsWrite?: boolean; raw?: boolean } = {},
  /** In a story frame: the never list's version it was opened with, as {@link frameVersion} words it (B-947). */
  frame?: string,
): string | undefined {
  if (decision !== "block" && decision !== "protected") return undefined;
  // The never list comes first, on every profile: nothing else the agent could do sends the script.
  const never = findings.filter((f) => f.never && f.action === "block");
  const policy = never.filter((f) => f.rule === POLICY_PROPERTY_RULE);
  const unnamed = policy.filter(isUnnamedProperty);
  // FIX-156: a value's script that names a target beside text built at run time has its own words.
  const runtime = never.some((f) => f.fix === QUERY_RUNTIME_FIX);
  const medium = never.filter((f) => f.confidence === "medium" && !isUnnamedProperty(f) && f.fix !== QUERY_RUNTIME_FIX);
  const neverWords = (framed = false): string =>
    neverNext(
      never.map((f) => f.rule),
      {
        ...(unnamed.length > 0 ? { unnamed: unnamed.length === policy.length ? "only" : "some" } : {}),
        failed: findings.some(analyzerFailed),
        ...(runtime ? { runtime } : {}),
        ...(frame === undefined ? {} : { frameVersion: frame }),
        ...(framed
          ? { framed }
          : {
              coarse: medium.some((f) => !UPDATE_SET_RULES.has(f.rule)),
              coarseUpdateSet: medium.some((f) => UPDATE_SET_RULES.has(f.rule)),
              unparsed,
            }),
      },
    );
  // What a frame refuses with the rule's own text (B-947): how to write the script without it.
  const refusedHere =
    frame === undefined
      ? []
      : [...new Set(findings.filter((f) => f.action === "block").map((f) => f.rule))].sort().flatMap((rule) => {
          const def = RULE_CATALOG.get(rule);
          return def?.frame === "refuse" && def.frameText ? [`${rule}: ${def.frameText.fix}`] : [];
        });
  // In a frame, FRAME-READ-STRICT's words list what the script may use (B-967), and the never list's follow.
  if (findings.some((f) => f.rule === FRAME_RULE && f.action === "block")) {
    return frameNext({
      unparsed,
      ...(refusedHere.length > 0 ? { refused: refusedHere.join(" ") } : {}),
      ...(never.length > 0 ? { never: neverWords(true) } : {}),
    });
  }
  if (never.length > 0) return [...refusedHere, neverWords()].join(" ");
  if (refusedHere.length > 0) return [...refusedHere, "No flag or comment lifts this in a story frame."].join(" ");
  if (writeRefused) return readOnlyNext(refused);
  // Counted as the agent sees them: one entry per rule, resolve and message.
  const blocks = groupFindings(findings.filter((f) => f.action === "block"));
  const fix = blocks.filter((f) => f.resolve === "fix");
  // A script the analyzer failed on is never sent (FIX-112): `next` names no flag, only the bug to
  // report, as no approval of another finding sends it. A javascript: value's script the never list
  // cannot read is no failure of the analyzer (FIX-113): its own `next` follows.
  const failed = blocks.some(analyzerFailed);
  // A write on a table the run's parameters do not name (FIX-159): no flag sends it, so `next` names
  // the two fixes and no flag, as no approval of another finding sends the script. Judged on the
  // findings themselves, before any grouping.
  const computed = !failed && findings.some((f) => f.action === "block" && f.rule === UNRESOLVED_TABLE_RULE && f.resolve === "none");
  const approve = failed || computed ? [] : blocks.filter((f) => f.resolve === "approve" && f.unlock);
  const parts: string[] = failed ? [ANALYZER_FAILED] : [];
  // B-272 (OD-30 C2): a query is made to ask the right thing before it is made cheap.
  const order = fix.some(isPerf) && fix.some((f) => /^(?:KB|CORR)-/.test(f.rule)) ? ", the KB and CORR ones before the PERF ones," : "";
  if (fix.length) parts.push(`Fix the ${fix.length} finding(s) with resolve=fix${order} and run again.`);
  if (computed) {
    // FIX-265: where each such write is a value's script's after the global object may have changed, its own fixes.
    const held = findings.filter((f) => f.action === "block" && f.rule === UNRESOLVED_TABLE_RULE && f.resolve === "none");
    parts.push(
      held.every((f) => isValueGlobalsFix(f.fix))
        ? [VALUE_GLOBALS_NEXT, ...new Set(held.map((f) => f.fix!))].join(" ")
        : computedTableNext(unparsed, force.raw === true),
    );
  }
  // FIX-113: no flag sends a script with a javascript: value's script the never list cannot read, so `next` names none.
  const unread = blocks.filter(queryBodyUnread);
  if (unread.length > 0) return [...parts, ...[...QUERY_BODY_NEXTS].filter(([fix]) => unread.some((f) => f.fix === fix)).map(([, next]) => next)].join(" ");
  // FIX-009: the text scan can miss a write, so an unparsed script is forced only as an approved write.
  const needsWrite = force.needsWrite === true && !failed;
  if (needsWrite) parts.push("The analyzer could not parse this script, so it may write unseen: --force is accepted only together with --write.");
  if (approve.some((f) => f.rule === UNRESOLVED_TABLE_RULE)) parts.push(COUNT_FIRST);
  if (approve.length || needsWrite) {
    const unlocks = [...approve.map((f) => f.unlock ?? ""), ...(needsWrite ? ["--force --write"] : [])];
    const flags = [...new Set(unlocks.flatMap((unlock) => unlock.split(" --").map((part, i) => (i ? `--${part}` : part))))].filter(Boolean);
    // One --allow for each approval, by rule and table (B-260).
    const allowed = flags
      .filter((flag) => flag.startsWith("--allow "))
      .map((flag) => flag.slice("--allow ".length))
      .sort();
    const others = flags.filter((flag) => !flag.startsWith("--allow ")).sort();
    const unlock = [...others, ...allowed.map((entry) => `--allow ${entry}`)];
    const reason = others.includes("--write") || allowed.length ? ' --reason "<why>"' : "";
    // B-273: only a protected instance has a PERF finding a flag unlocks, and nothing else is unlocked there.
    if (approve.length > 0 && approve.every(isPerf)) {
      parts.push(
        `${fix.length ? "The other PERF finding(s) are" : "This is"} a heavy read on a protected instance: make it cheaper as each fix says and run again. ` +
          `If it cannot be, show the user the script and what it reads; only if they accept the load, the run they confirm also needs ${unlock.join(" ")}${reason}.`,
      );
      return parts.join(" ");
    }
    const what = approve.length ? "This script writes data or calls out. Show it to the user" : "Show the script to the user";
    const noRaw = force.raw && needsWrite && others.includes("--write") ? ", without --raw" : "";
    parts.push(`${what}; only if they approve, rerun with ${unlock.join(" ")}${reason}${noRaw}.`);
  }
  return parts.join(" ") || "Do not send this script; report the findings to the user.";
}

const sortedEntries = <T>(map: Map<string, T>): Array<[string, T]> => [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/**
 * The schemaRef of a finding when the wrapper can assert it: plain table and field names only. A
 * field name with capitals, which no field has, is asserted in write mode only ({@link inWriteMode}):
 * its check stops the run, and a read with one warns and runs (FIX-034).
 */
const assertable = (f: PolicyFinding, write: boolean): PolicyFinding["schemaRef"] => {
  const ref = f.schemaRef;
  return ref && SCHEMA_NAME.test(ref.table) && (ref.field === undefined || (SCHEMA_NAME.test(ref.field) && (write || !/[A-Z]/.test(ref.field))))
    ? ref
    : undefined;
};

/** A protected instance refuses every flag these sentences offer (B-227), so its findings drop them. */
const FLAG_ADVICE = [` ${REDACTION_NOTE}`, ` ${FULL_SCAN_CONSENT}`];

function withoutFlagAdvice(f: PolicyFinding): void {
  for (const advice of FLAG_ADVICE) {
    f.message = f.message.replace(advice, "");
    if (f.fix !== undefined) f.fix = f.fix.replace(advice, "");
  }
}

/** table → fields of the KB-UNKNOWN-* findings (suppressed ones too: the platform decides); `write`: the run is in write mode. */
export function schemaAssertions(findings: readonly PolicyFinding[], write = false): Record<string, string[]> | undefined {
  const out = new Map<string, Set<string>>();
  for (const f of findings) {
    const ref = assertable(f, write);
    if (!ref) continue;
    const fields = out.get(ref.table) ?? new Set<string>();
    if (ref.field !== undefined) fields.add(ref.field);
    out.set(ref.table, fields);
  }
  if (!out.size) return undefined;
  return Object.fromEntries(sortedEntries(out).map(([table, fields]) => [table, [...fields].sort()]));
}

/** `table` or `table.field` → the did-you-mean of the asserted KB-UNKNOWN-* names, at most 3 per name. */
export function schemaSuggestions(findings: readonly PolicyFinding[], write = false): Record<string, string[]> | undefined {
  const out = new Map<string, string[]>();
  for (const f of findings) {
    const ref = assertable(f, write);
    if (!ref?.suggestions?.length) continue;
    const name = ref.field === undefined ? ref.table : `${ref.table}.${ref.field}`;
    const names = out.get(name) ?? [];
    for (const suggestion of ref.suggestions) if (names.length < 3 && !names.includes(suggestion)) names.push(suggestion);
    out.set(name, names);
  }
  return out.size ? Object.fromEntries(sortedEntries(out)) : undefined;
}

/** FIX-011: the knowledge as the rules read it; every string one of its methods answers is kept in `answered`. */
function recording<T extends object>(schema: T, answered: Set<string>): T {
  const walked = new WeakSet<object>();
  const keep = (value: unknown, depth = 0): void => {
    if (typeof value === "string") answered.add(value);
    else if (depth < 3 && value !== null && typeof value === "object" && !walked.has(value)) {
      walked.add(value);
      for (const item of Array.isArray(value) || value instanceof Set ? value : Object.values(value)) keep(item, depth + 1);
    }
  };
  const wrapped = new Map<PropertyKey, unknown>();
  return new Proxy(schema, {
    get(target, key) {
      const member: unknown = Reflect.get(target, key, target);
      if (typeof member !== "function") return member;
      if (!wrapped.has(key)) {
        wrapped.set(key, (...args: unknown[]): unknown => {
          const answer: unknown = member.apply(target, args);
          keep(answer);
          return answer;
        });
      }
      return wrapped.get(key);
    },
  });
}

/** The verdict's mode: "write" for a W or X finding, or for an unparsed script sent with --write, which may write unseen (FIX-009). */
function modeOf(analysis: Analysis, write: boolean): Verdict["mode"] {
  const unseen = !analysis.parsed && write;
  return unseen || analysis.findings.some((f) => (RULE_CATALOG.get(f.rule)?.tier ?? "R") !== "R") ? "write" : "read";
}

/**
 * B-255: a run is in write mode with --write, or when its verdict's mode is "write" (a W or X
 * finding: a write --allow unlocks runs without --write). The CLI journals and never re-runs such a
 * run as a write, judgeScript judges a table check by it (FIX-123), and the policy refuses the KB
 * findings in it as with --write (FIX-155).
 */
export function inWriteMode(write: boolean, mode: Verdict["mode"]): boolean {
  return write || mode === "write";
}

export function judgeScript(script: string, options: JudgeOptions): Verdict {
  const { target } = options;
  const answered = new Set<string>();
  const knowledge = options.knowledge && { ...options.knowledge, schema: recording(options.knowledge.schema, answered) };
  if (knowledge?.stale) answered.add(knowledge.stale);
  const analyse = (write: boolean): ReturnType<typeof analyzeWithComments> =>
    analyzeWithComments(script, {
      ...(options.raw ? { raw: true } : {}),
      ...(options.rollback ? { rollback: true } : {}),
      ...(write ? { write: true } : {}),
      ...(knowledge ? { knowledge } : {}),
      ...(options.unread ? { unread: options.unread } : {}),
      ...(target ? { es: target.es, scope: target.scope } : {}),
      ...(options.context.frame !== undefined ? { frame: true } : {}),
      ...(options.files ? { files: options.files } : {}),
      ...(options.perfAllow?.length ? { perfAllow: options.perfAllow } : {}),
    });
  const first = analyse(options.flags.write);
  // FIX-123: a check that a table exists exempts a table the knowledge lacks on a run in read mode
  // only. When one did, a run in write mode (without --write: a W or X finding the KB rule does not
  // count as a write) is judged again with `write`.
  const writeMode = inWriteMode(options.flags.write, modeOf(first.analysis, options.flags.write));
  const { analysis, comments, source } = writeMode && first.analysis.checkExempted ? analyse(true) : first;
  const inline = parseSuppressions(comments, source, RULE_CATALOG, {
    protected: options.context.protected,
    frame: options.context.frame !== undefined,
  });
  const mode = modeOf(analysis, options.flags.write);
  // FIX-155: the KB refusals hold in write mode, by the predicate the CLI uses for it.
  const policy = decidePrerun({
    findings: [...analysis.findings, ...inline.findings],
    rules: RULE_CATALOG,
    flags: options.flags,
    context: {
      ...options.context,
      ...(knowledge?.stale ? { knowledgeStale: true } : {}),
      ...(options.raw ? { raw: true } : {}),
      ...(analysis.parsed ? {} : { unparsed: true }),
      writeMode: inWriteMode(options.flags.write, mode),
    },
    suppressions: inline.suppressions,
  });
  const ignored = heldSuppressions(inline.suppressions, policy.held, source);
  // One by one: a spread of them as arguments overflows the stack on a script with enough comments (FIX-075).
  for (const finding of ignored) policy.findings.push(finding);
  for (const finding of unusedSuppressions(inline.suppressions, [...policy.suppressed, ...policy.held], source)) policy.findings.push(finding);
  const warned = [...new Set([...policy.warned, ...ignored.map((f) => f.rule)])];
  if (options.context.protected) policy.findings.forEach(withoutFlagAdvice);
  const visible = policy.findings.filter((f) => options.includeInfo || f.action !== "info");
  // Blocks first, the never list's first among them (B-019), so the cap of 10 never hides one;
  // FRAME-READ-STRICT's next (B-967), what the frame refuses with its own text (B-947), then the refusal of a did-you-mean that stopped at its bound,
  // which reads the name it stopped at (FIX-308; `certain` marks it until it is stripped here). A PERF
  // block comes after the others: the query it judges may change with their fixes (B-272).
  const stopped = new Set(visible.filter(isTypoBound).map((f) => f.message));
  const refusedInFrame = (f: Finding): boolean => options.context.frame !== undefined && RULE_CATALOG.get(f.rule)?.frame === "refuse";
  const atBound = (f: Finding): boolean => f.rule === "CORR-UNDEFINED-VAR" && stopped.has(f.message);
  const grouped = groupFindings(
    visible.map(
      ({
        binding: _binding,
        schemaRef: _schemaRef,
        certain: _certain,
        writtenValue: _writtenValue,
        unproven: _unproven,
        sole: _sole,
        tables: _tables,
        ...finding
      }) => finding,
    ),
  ).sort(
    (a, b) =>
      (ACTION_ORDER[a.action] ?? 3) - (ACTION_ORDER[b.action] ?? 3) ||
      Number(b.never === true) - Number(a.never === true) ||
      Number(b.rule === FRAME_RULE) - Number(a.rule === FRAME_RULE) ||
      Number(refusedInFrame(b)) - Number(refusedInFrame(a)) ||
      Number(atBound(b)) - Number(atBound(a)) ||
      Number(a.action === "block" && isPerf(a)) - Number(b.action === "block" && isPerf(b)) ||
      a.line - b.line ||
      a.column - b.column,
  );
  const shown = options.all ? grouped : grouped.slice(0, MAX_SHOWN_FINDINGS);
  const next = nextStep(
    policy.findings,
    policy.refused,
    policy.decision,
    policy.writeRefused,
    !analysis.parsed,
    { needsWrite: policy.forceNeedsWrite, raw: Boolean(options.raw) },
    options.context.frame === undefined ? undefined : frameVersion(options.context.frame),
  );
  // B-253: every name the knowledge flags is asserted, stale or not, forced, suppressed or not (a
  // name with capitals in write mode only, FIX-034); --raw posts no wrapper, so nothing can assert.
  const assertions = !options.raw && knowledge ? schemaAssertions(analysis.findings, inWriteMode(options.flags.write, mode)) : undefined;
  const suggestions = assertions ? schemaSuggestions(analysis.findings, inWriteMode(options.flags.write, mode)) : undefined;
  const judged = knowledge && { build: knowledge.build, stale: Boolean(knowledge.stale) };
  if (judged) {
    // FIX-011: of the strings the knowledge answered, those the shown findings print.
    const printed = shown.map((f) => [f.message, f.fix ?? "", ...(f.suggestions ?? [])].join("\n")).join("\n");
    quoteInstance(judged, printed ? [...answered].filter((text) => text !== "" && printed.includes(text)) : []);
  }
  return {
    decision: policy.decision,
    engine: analysis.engine,
    target: analysis.target,
    mode,
    findings: shown,
    omitted: grouped.length - shown.length,
    forced: policy.forced,
    allowed: policy.allowed,
    warned,
    refused: policy.refused,
    ...(policy.writeRefused ? { writeRefused: true as const } : {}),
    ...(policy.neverBlocked ? { neverBlocked: true as const } : {}),
    ...(policy.frameBlocked ? { frameBlocked: true as const } : {}),
    suppressed: policy.suppressed,
    usage: policy.usage,
    ...(next ? { next } : {}),
    scriptHash: scriptHash(script),
    ...(judged ? { knowledge: judged } : {}),
    ...(assertions ? { schemaAssertions: assertions } : {}),
    ...(suggestions ? { schemaSuggestions: suggestions } : {}),
    ...(!options.raw && analysis.targets ? { writeTargets: analysis.targets } : {}),
  };
}
