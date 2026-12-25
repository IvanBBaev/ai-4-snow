// Pre-run policy: turns rule findings plus the command-line flags into one decision
// (reviews/07 §7.1, §7.3, §5.3 "Protected-instance policy interaction"; R-23, R-26).
// Pure: no I/O. The CLI (B-210) maps the decision onto the exit contract:
// `usage` → 64; `block` → 3 `failure:"blocked"`; `protected` → 3 `failure:"protected"`;
// `warn`/`pass` → the script is sent.
//
// A protected instance is read-only (OD-11, B-227): `--write`, and every W or X finding, is
// refused whatever the flags, no finding names a flag there, and `--allow-heavy` lifts nothing.
// A finding of the never list (B-019, src/never/) blocks on every profile: no flag, comment or
// downgrade lowers it, `--allow` of its rule is a usage error, and it is not counted as a write
// the profile refused (the list refuses it), so its decision is `block`, never `protected`.
// Inside a story frame the list has rows of its own (WRITE-UNRESOLVED-TABLE, B-036; elsewhere a
// tier-X rule `--allow` unlocks), and FRAME-READ-STRICT (B-967, rules/frame.ts) is held the same way.
// A W or X finding its rule reports with `resolve: "none"` (WRITE-UNRESOLVED-TABLE on a table the
// run's parameters do not name, FIX-159) is refused whatever the flags, on every profile; a
// protected profile counts it as a write it refused, as before.
// A script the analyzer could not parse is never forced onto a protected instance, and elsewhere
// only together with `--write` (FIX-009): only a text scan judged it, so neither the load guard nor
// the exact write rules ran, and a write the scan missed runs as a write or not at all.
// A PERF finding a protected instance escalates (OD-30, B-273) is the one block a flag lowers there:
// `--allow <RULE>:<table>`, which the person decides in the turn that confirms the run, makes it a
// warning for that rule and that table alone. No `--force` and no comment does, and a read whose one
// table is not known has no such flag. A scan with no proven row count (`unproven`, B-272) is not escalated.
// `--allow` approves a tier-X rule on one table (B-260): a finding that names its table takes only
// `--allow <RULE>:<table>`; a bare `--allow <RULE>` takes only the findings that name none, and
// warns where the rule's findings have a table the analyzer could not resolve. In a story frame
// only the first form exists. Every entry goes through parseAllow (allow.ts).
// An analysis that did not complete (ANALYZER-INTERNAL: the walk or the text scan failed) is never
// forced, on any profile: the never list cannot be excluded (FIX-112).
//
// The policy runs on ungrouped findings, one per occurrence; grouping into `lines` is
// done later by the output layer.

import { NEVER_FIX, neverRules } from "../../never/index.js";
import { hasReasonText } from "../../reason.js";
import type { Finding, Resolve } from "../types.js";
import { allowTableOf, parseAllow, type AllowEntry, type QualifierKind } from "./allow.js";

/** Safety tier: R is allowed by default, W needs `--write`, X needs `--allow <RULE>[:<table>]`. */
export type Tier = "R" | "W" | "X";

/** What the policy knows about a rule. Rule modules register one per rule ID. */
export interface RuleDef {
  id: string;
  tier: Tier;
  /** May be lowered by an inline suppression comment (§7.2). Tier W/X and DATA-SECRET-* never are. */
  suppressible: boolean;
  /**
   * What the rule's findings name for `--allow <RULE>:<name>` where the analyzer knows it (B-260).
   * With it a bare `--allow` stands for a name the analyzer could not resolve, so what it unlocks
   * is a warning. Without it a bare `--allow` is the usual form.
   */
  qualifier?: QualifierKind;
  /**
   * The rule's place in a story frame (B-947; OD-53 I4-U20), where no approval, flag or comment
   * unlocks a finding of it: `never`, refused like a row of the never list, with the list's version
   * the frame was opened with; `refuse`, refused with the rule's own text ({@link frameText}).
   * Without it, and outside a frame, the tier alone decides.
   */
  frame?: "never" | "refuse";
  /** What a finding of a `refuse` rule says in a frame, after the rule's own message, and what to do instead. */
  frameText?: { message: string; fix: string };
}

export type RuleCatalog = ReadonlyMap<string, RuleDef>;

/** A finding as a rule emits it. `binding` identifies the record binding it is about. */
export interface PolicyFinding extends Finding {
  binding?: number | string;
  /**
   * KB-UNKNOWN-*: the table (and field) the knowledge does not know, for the runtime schema
   * assertion (B-613, B-253), with what the knowledge has instead as `table` or `table.field`.
   */
  schemaRef?: { table: string; field?: string; suggestions?: string[] };
  /**
   * The finding holds whatever the knowledge's state: no stale knowledge, comment or --force
   * lowers it. A table name no instance can have blocks (B-253); a field written as its label
   * warns on a read and, like any unknown field, refuses a run in write mode (FIX-008, FIX-155); so
   * does a negated condition whose value its field cannot hold or is not known to, or that the
   * analyzer cannot read, on a query the script writes in bulk (FIX-095, FIX-120), and a condition
   * there whose field the KB rules cannot read (FIX-155), on a write of one row too (FIX-198).
   */
  certain?: boolean;
  /**
   * KB-CHOICE-VALUE or KB-REFERENCE-LITERAL on a literal written as a field's stored value that the
   * knowledge proves wrong: a choice's label, or text that is no sys_id in a reference (B-029). In
   * write mode, while the knowledge is neither stale nor unconfirmed, it blocks before any request,
   * and nothing lowers it (it becomes `certain`); otherwise it stays a warning, also on stale knowledge.
   */
  writtenValue?: boolean;
  /**
   * A PERF finding on a scan whose row count nothing proves (B-272; OD-30 C2 as OD-61 amends it):
   * it stays a warning on a protected instance. Without the mark a listed rule escalates.
   */
  unproven?: boolean;
  /**
   * A PERF finding: the one table its read can take (B-273), lower case. Absent when that is not
   * certain; then no `--allow <RULE>:<table>` lowers it on a protected instance.
   */
  sole?: string;
  /** A bulk write of tier W, whose finding has no `table`: the tables it reaches, `null` for one not resolved (B-260). */
  tables?: ReadonlyArray<string | null>;
}

/** The flags that unlock capabilities; the same shape is recorded in history (§7.4). */
export interface PolicyFlags {
  write: boolean;
  /** The `--allow` values as given, one entry each: `<RULE>` or `<RULE>:<table>` (B-260). */
  allow: readonly string[];
  force: boolean;
  allowProtected: boolean;
  /** `--allow-heavy`: the user accepts a full scan of a huge table ({@link HEAVY_RULE}). */
  allowHeavy?: boolean;
  /** `--reason`; required with `--write` and with a confirmed protected run (R-26). */
  reason?: string;
}

export interface PolicyContext {
  /** The target profile is marked protected. */
  protected: boolean;
  /** The target profile's data class is `confidential` (OD-47 Q5: a read's query with a part built at run time warns there). */
  confidential?: boolean;
  /** The knowledge is stale (KB-STALE fired). */
  knowledgeStale?: boolean;
  /** `--kb-unverified` was passed. */
  kbUnverified?: boolean;
  /** `--raw`: no wrapper, so nothing checks the names the knowledge lacks before the script runs (B-253). */
  raw?: boolean;
  /**
   * The script did not parse (Rhino-only syntax, or an analyzer failure): its safety findings
   * come from a text scan (fallback.ts), and no rule that needs the parsed code ran.
   */
  unparsed?: boolean;
  /**
   * `check` (OD-30, U16): the protected confirmation is not part of the verdict, so a read is
   * never blocked for it; the output names the consent instead. A refused write still is.
   */
  confirmationLater?: boolean;
  /**
   * The script runs inside a story frame: its id and the never list's version it was opened
   * with (B-967; shared with B-947 and B-925). FRAME-READ-STRICT judges the script, and its
   * findings hold like the never list's; so do those of a rule with a `frame` (B-947), a second
   * line that also judges the scripts the CLI builds. Any value but `undefined` is a frame, also
   * one with no id or version: a malformed frame is never read as "no frame". No caller sets it
   * before frames exist (B-948).
   */
  frame?: { id: string; neverVersion: number };
  /**
   * The run is in write mode (B-255): `--write`, or a W or X finding, as `inWriteMode` in
   * verdict.ts decides it for the CLI, which judgeScript passes. The KB refusals apply there as
   * with `--write`, since a write `--allow` runs without `--write` reaches the same rows (FIX-155).
   */
  writeMode?: boolean;
}

/** An inline suppression, already parsed and validated (reason present) by the caller. */
export interface Suppression {
  rule: string;
  /** The line it applies to; absent for a file-wide suppression. */
  line?: number;
  reason: string;
}

export interface PolicyInput {
  findings: readonly PolicyFinding[];
  rules: RuleCatalog;
  flags: PolicyFlags;
  context: PolicyContext;
  suppressions?: readonly Suppression[];
}

export type Decision = "pass" | "warn" | "block" | "protected" | "usage";

export interface AppliedSuppression {
  rule: string;
  line: number;
  reason: string;
}

/** A finding a suppression comment is about, by its rule and line. */
export type HeldFinding = Pick<AppliedSuppression, "rule" | "line">;

export interface PolicyResult {
  decision: Decision;
  /** Findings after the policy, in input order, followed by the policy's own findings. */
  findings: PolicyFinding[];
  /** Rule IDs whose block was turned into a warning by `--force` (§7.3). */
  forced: string[];
  /**
   * `--force` was refused only for want of `--write` (FIX-009): the script has Rhino-only syntax,
   * and with `--write` too the flag would lower every block of it that asks for a fix; none that no
   * flag lowers stands (FIX-112).
   */
  forceNeedsWrite: boolean;
  /** Tier W and X rule IDs refused on a protected instance; no flag unlocks them (OD-11). */
  refused: string[];
  /**
   * The protected instance is read-only (OD-11, B-227): `--write`, or a W or X finding, refused
   * the script, and no flag unlocks it. `decision` is then `protected`. False when a never
   * finding blocks: the never list refuses the script on every profile.
   */
  writeRefused: boolean;
  /** A finding of the never list (B-019) blocks: nothing unlocks the script on any profile; `decision` is `block`. */
  neverBlocked: boolean;
  /** FRAME-READ-STRICT (B-967), or a rule a frame refuses (`frame: "refuse"`, B-947), blocks: in a frame nothing unlocks the script on any profile; `decision` is `block`. */
  frameBlocked: boolean;
  suppressed: AppliedSuppression[];
  /** What `--allow` unlocked, as its entries: `<RULE>:<table>`, or `<RULE>` for findings with no known table (B-260). */
  allowed: string[];
  /** Rule IDs of the warnings the script is sent with that neither `--force` nor `--allow` made (B-273). */
  warned: string[];
  /** Findings a suppression comment met and did not lower, as a protected instance holds them (B-273). */
  held: HeldFinding[];
  /** Command-line errors; non-empty exactly when `decision` is `usage`. */
  usage: string[];
}

/** PERF rules that escalate warn → block on a protected instance (§5.3), unless the finding is `unproven` (B-272). */
export const PROTECTED_PERF_ESCALATION: ReadonlySet<string> = new Set(["PERF-UNBOUNDED-QUERY", "PERF-HOT-TABLE-SCAN", "PERF-NESTED-QUERY", "PERF-GETROWCOUNT"]);

/** The `--allow` entries that parse; the others are usage errors, so the script is not sent. */
function allowEntries(flags: PolicyFlags, rules: ReadonlyMap<string, RuleDef>, inFrame: boolean): AllowEntry[] {
  const out: AllowEntry[] = [];
  for (const value of flags.allow) {
    const parsed = parseAllow(value, { qualifiedOnly: inFrame, kindOf: (rule) => rules.get(rule)?.qualifier });
    if (parsed.ok) out.push(parsed.entry);
  }
  return out;
}

/**
 * CORR rules that predict a runtime exception, or a write to the wrong record (CORR-UPDATE-UNLOADED,
 * B-037); they block when the script also writes (§4.4).
 */
export const RUNTIME_FAILURE_CORR: ReadonlySet<string> = new Set([
  "CORR-UNDEFINED-VAR",
  "CORR-BR-CONTEXT",
  "CORR-CLIENT-API",
  "CORR-NEXT-BEFORE-QUERY",
  "CORR-AGG-NO-AGGREGATE",
  "CORR-UPDATE-UNLOADED",
]);

/**
 * KB rules that refuse a run in write mode (--write, or a W or X finding, B-255; FIX-155): the
 * script would write with fields the instance may not have (B-315).
 */
export const KB_WRITE_REFUSAL: ReadonlySet<string> = new Set(["KB-UNKNOWN-TABLE", "KB-UNKNOWN-FIELD", "KB-FIELD-ON-CHILD"]);

/**
 * KB rules whose certain warning refuses a run in write mode too: a negated condition whose value
 * its field cannot hold, or is not known to, or that the analyzer cannot read, on a query the
 * script writes in bulk, which then may reach every row the other conditions select (FIX-095,
 * FIX-120), or a condition there whose field the KB rules cannot read (FIX-155); a field term of an
 * encoded query written as a label, which no field has as a name (FIX-034). By name: a certain
 * warning of another KB rule is refused only once a decision adds it here
 * (`test/analyzer/policy.test.js` pins the list).
 */
export const KB_CERTAIN_WRITE_REFUSAL: ReadonlySet<string> = new Set(["KB-REFERENCE-LITERAL", "KB-CHOICE-VALUE", "KB-UNREAD-CONDITION", "KB-ENCODED-QUERY"]);

/** Rules the policy itself emits. Catalogue entries with the same ID take precedence. */
export const POLICY_RULES: readonly RuleDef[] = [
  { id: "WRITE-UNVERIFIED-FILTER", tier: "X", suppressible: false, qualifier: "table" },
  { id: "META-UNUSED-ALLOW", tier: "R", suppressible: false },
  { id: "META-UNUSED-WRITE", tier: "R", suppressible: false },
  { id: "META-WRITE-REFUSED", tier: "R", suppressible: false },
];

const BULK_WRITE_RULES: ReadonlySet<string> = new Set(["WRITE-BULK", "WRITE-UNFILTERED-BULK"]);

/**
 * A query on a rotated or huge table without a time window (ARCH-19). It blocks with
 * `resolve: fix`; only `--allow-heavy` lowers it (to a warning), never `--force` or a comment.
 */
export const HEAVY_RULE = "PERF-HUGE-TABLE";

/**
 * The property `ai4snow.policy` is reserved for the instance owner (OD-31): a script that writes
 * it is refused on every profile, and no `--allow`, `--force`, `--write` or comment lifts that.
 * It is the never list's first row (B-019).
 */
export const POLICY_PROPERTY_RULE = "WRITE-POLICY-PROPERTY";

/** `--allow` of this rule also turns off the CLI's secret redaction for the run (reviews/07 §4.5). */
export const SECRET_REDACTION_RULE = "DATA-SECRET-FIELD";

/**
 * FRAME-READ-STRICT (B-967): inside a story frame an agent's script uses only the positive list of
 * read APIs (rules/frame.ts). Its findings hold like the never list's, on every profile: a block
 * nothing resolves, never forced, suppressed or lowered, and `--allow` of it is a usage error.
 */
export const FRAME_RULE = "FRAME-READ-STRICT";

/** What a finding a frame puts on the never list tells the agent to do (B-947). */
const FRAME_NEVER_FIX = "Leave it out: no approval, flag or comment allows it in a story frame. If the change is needed, a person makes it in the instance.";

/** The never list's version the frame was opened with, for messages; a malformed frame has none (B-947). */
export function frameVersion(frame: { neverVersion?: unknown } | null | undefined): string {
  const version = frame?.neverVersion;
  return typeof version === "number" && Number.isInteger(version) && version > 0 ? `version ${version}, the frame's` : "the frame names no version of it";
}

export function decidePrerun(input: PolicyInput): PolicyResult {
  const { flags, context } = input;
  const rules = new Map<string, RuleDef>(POLICY_RULES.map((r) => [r.id, r]));
  for (const [id, def] of input.rules) rules.set(id, def);
  const tierOf = (rule: string): Tier => {
    const def = rules.get(rule);
    if (!def) throw new Error(`policy: finding for unregistered rule ${rule}`);
    return def.tier;
  };

  const usage = usageErrors(flags, rules, context);

  // 1. Default actions come from the rules, for the context they ran in. No write runs on a
  // protected instance, so whether it could be rolled back does not matter there. A never
  // finding blocks, whatever the rule that reported it said.
  const inFrame = context.frame !== undefined;
  const entries = allowEntries(flags, rules, inFrame);
  const approved = new Set(entries.map((e) => e.key));
  const never = neverRules({ frame: inFrame });
  // What a frame refuses with the rule's own text (B-947): held here, so no later step reads its tier.
  const frameRefused = new Set<PolicyFinding>();
  let findings: PolicyFinding[] = input.findings.filter((f) => !(context.protected && f.rule === "WRITE-NO-ROLLBACK")).map((f) => ({ ...f }));
  for (const f of findings) {
    const def = inFrame ? rules.get(f.rule) : undefined;
    if (def?.frame === "never" || (inFrame && never.has(f.rule) && !neverRules().has(f.rule))) holdFrameNever(f, context.frame);
    else if (never.has(f.rule)) holdNever(f);
    else if (f.rule === FRAME_RULE) holdFrame(f);
    else if (def?.frame === "refuse") {
      holdFrameRefused(f, def);
      frameRefused.add(f);
    }
  }
  const hasWriteTier = findings.some((f) => tierOf(f.rule) !== "R");

  // 2. Escalations. The KB refusals hold in write mode, not only with --write (FIX-155).
  findings.push(...unverifiedFilterFindings(findings));
  // OD-47 (Q5, B-259): a read's query with a part built at run time, which may be a javascript:
  // value, warns on a protected or confidential profile; elsewhere it is info (FIX-156, ruling A).
  if (context.protected || context.confidential) for (const f of findings) if (f.rule === RUNTIME_PART_RULE && f.action === "info") f.action = "warn";
  const writeMode = flags.write || context.writeMode === true;
  const perfHeld = new Set<PolicyFinding>();
  for (const f of findings) {
    if (f.action !== "warn") continue;
    if (context.protected && PROTECTED_PERF_ESCALATION.has(f.rule) && !f.unproven) {
      // B-273: certain, so neither --force nor a comment lowers it; without the one table it reads, only a fix does.
      const table = f.sole === undefined ? undefined : allowTableOf(f.sole);
      escalate(f, table === undefined ? "fix" : "approve");
      f.certain = true;
      if (table !== undefined) f.unlock = `--allow ${f.rule}:${table}`;
      perfHeld.add(f);
    } else if (writeMode && (KB_WRITE_REFUSAL.has(f.rule) || (f.certain === true && KB_CERTAIN_WRITE_REFUSAL.has(f.rule)))) escalate(f, "fix");
    else if (writeMode && f.writtenValue === true && !context.knowledgeStale && !context.kbUnverified) {
      // B-029: a label or a display value written as the stored value, on current knowledge.
      escalate(f, "fix");
      f.certain = true;
    } else if (hasWriteTier && RUNTIME_FAILURE_CORR.has(f.rule)) escalate(f, "fix");
  }

  // 3. Downgrades: knowledge findings that cannot be trusted become information (B-315),
  // never on a protected instance, never a certain one, nor a --raw write refusal (B-253). A
  // label or a display value written as the stored value stays a warning (B-029).
  if ((context.knowledgeStale || context.kbUnverified) && !context.protected) {
    for (const f of findings) if (f.rule.startsWith("KB-") && !f.certain && !f.never && !f.writtenValue && !rawRefusal(f, context)) f.action = "info";
  }

  // 4. Inline suppressions, only for suppressible tier-R rules: never a certain finding or a
  // --raw write refusal, which nothing would check instead (B-253).
  const suppressed: AppliedSuppression[] = [];
  const held: HeldFinding[] = [];
  // In a story frame no comment lowers anything: suppress.ts refuses the comment itself (B-947).
  findings = findings.filter((f) => {
    if (inFrame) return true;
    const s = input.suppressions?.find((s) => s.rule === f.rule && (s.line === undefined || s.line === f.line));
    if (s && perfHeld.has(f)) held.push({ rule: f.rule, line: f.line });
    if (!s || !isSuppressible(rules.get(f.rule), context) || f.certain || f.never || rawRefusal(f, context)) return true;
    suppressed.push({ rule: f.rule, line: f.line, reason: s.reason });
    return false;
  });

  // 5. Tier unlocks. A flag on the command line is the only consent; --force never unlocks.
  // A protected instance is read-only (OD-11): every W and X finding is refused, whatever the
  // flags, so nothing resolves it there (`resolve: "none"`, like META-WRITE-REFUSED). A never
  // finding is refused by the list on every profile, not by the profile: it stays out of `refused`.
  const refused = new Set<string>();
  const allowed = new Set<string>();
  const lowered = new Set<PolicyFinding>();
  for (const f of findings) {
    const tier = tierOf(f.rule);
    if (f.never) {
      holdNever(f);
      continue;
    }
    if (tier === "R" || frameRefused.has(f)) continue;
    if (context.protected) {
      f.action = "block";
      f.resolve = "none";
      refused.add(f.rule);
      continue;
    }
    // A W or X finding its rule reports with `resolve: "none"` holds: no flag unlocks it, and a
    // protected profile refuses it as every write (above). WRITE-UNRESOLVED-TABLE on a table the
    // run's parameters do not name is one (FIX-159; OD-75 E15-Q6).
    if (f.resolve === "none") {
      f.action = "block";
      delete f.unlock;
      continue;
    }
    f.resolve = "approve";
    if (tier === "W") {
      f.unlock = "--write";
      f.action = flags.write ? "info" : "block";
      continue;
    }
    // Tier X (B-260): the finding's own table, or no table at all. No entry can name a table that
    // is no table name, nor a finding without one in a story frame, so nothing unlocks those.
    const table = f.table === undefined ? undefined : allowTableOf(f.table);
    if (table === undefined && (f.table !== undefined || inFrame)) {
      f.action = "block";
      f.resolve = "none";
      delete f.unlock;
      continue;
    }
    const key = table === undefined ? f.rule : `${f.rule}:${table}`;
    f.unlock = `--allow ${key}`;
    if (!approved.has(key)) {
      f.action = "block";
      continue;
    }
    allowed.add(key);
    const unresolved = table === undefined && rules.get(f.rule)?.qualifier !== undefined;
    f.action = unresolved ? "warn" : "info";
    if (unresolved) lowered.add(f);
  }
  // Nothing a flag unlocks elsewhere (a write, a call-out, the full scan, an unchecked script)
  // runs on a protected instance, so no finding there names a flag or waits for an approval, but a
  // PERF finding on one known table (B-273): the person's --allow <RULE>:<table> makes it a warning.
  if (context.protected) {
    for (const f of findings) {
      if (perfHeld.has(f)) {
        const entry = f.unlock?.slice("--allow ".length);
        if (entry === undefined || !approved.has(entry)) continue;
        f.action = "warn";
        allowed.add(entry);
        lowered.add(f);
        continue;
      }
      delete f.unlock;
      if (f.resolve === "approve") f.resolve = "none";
    }
  }

  // The full scan the user accepted with --allow-heavy runs, with a warning; never on a
  // protected instance (OD-11), where the CLI refuses the flag.
  if (flags.allowHeavy && !context.protected) for (const f of findings) if (f.rule === HEAVY_RULE && f.action === "block" && !f.never) f.action = "warn";

  // 6. --force: blocks the agent could fix become warnings, within the limits of §7.3.
  const forced = new Set<string>();
  if (flags.force) {
    for (const f of findings) {
      if (f.action === "block" && isForceable(f, flags, context)) {
        f.action = "warn";
        forced.add(f.rule);
        lowered.add(f);
      }
    }
  }
  const toFix = findings.filter((f) => f.action === "block" && f.resolve === "fix");
  // Not where a block no flag lowers stands (a never row, an ANALYZER-INTERNAL): no flag sends the script (FIX-112).
  const forceNeedsWrite =
    flags.force &&
    !flags.write &&
    toFix.some((f) => f.rule === RHINO_RULE) &&
    toFix.every((f) => isForceable(f, { ...flags, write: true }, context)) &&
    !findings.some((f) => f.action === "block" && (f.never || f.resolve === "none"));

  // On a protected instance only --allow of a PERF rule can unlock anything, so only it is reported as unused.
  if (context.protected) findings.push(...unusedPerfAllow(entries, allowed));
  else findings.push(...unusedFlagFindings(findings, flags, entries, allowed, tierOf, rules, Boolean(context.unparsed)));

  // 7. Decide. A never finding comes first: the script never runs, on any profile; so does a
  // FRAME-READ-STRICT one, or one a frame refuses, in a frame. Then a refused write: no flag and no fix of another finding
  // sends it. A block comes before the protected confirmation, so the user confirms the script that runs.
  const neverBlocked = findings.some((f) => f.never && f.action === "block");
  const frameBlocked = findings.some((f) => (f.rule === FRAME_RULE || frameRefused.has(f)) && f.action === "block");
  const writeRefused = !neverBlocked && !frameBlocked && context.protected && (flags.write || refused.size > 0);
  // OD-30 (U16): no block without a finding. --write alone, refused, gets one of its own.
  if (writeRefused && refused.size === 0) findings.push(writeRefusedFinding());
  let decision: Decision = "pass";
  if (usage.length > 0) decision = "usage";
  else if (neverBlocked || frameBlocked) decision = "block";
  else if (writeRefused) decision = "protected";
  else if (findings.some((f) => f.action === "block")) decision = "block";
  else if (context.protected && !flags.allowProtected && !context.confirmationLater) decision = "protected";
  else if (findings.some((f) => f.action === "warn")) decision = "warn";

  const warned = [...new Set(findings.filter((f) => f.action === "warn" && !lowered.has(f)).map((f) => f.rule))];
  return {
    decision,
    findings,
    forced: [...forced],
    forceNeedsWrite,
    refused: [...refused],
    writeRefused,
    neverBlocked,
    frameBlocked,
    suppressed,
    allowed: [...allowed],
    warned,
    held,
    usage,
  };
}

/** A finding of the never list: a block nothing resolves, with no flag to name (B-019). */
function holdNever(f: PolicyFinding): void {
  f.never = true;
  f.action = "block";
  f.resolve = "none";
  delete f.unlock;
}

/** A FRAME-READ-STRICT finding (B-967): held like the never list's, as a certain block nothing resolves. */
function holdFrame(f: PolicyFinding): void {
  f.action = "block";
  f.resolve = "none";
  f.certain = true;
  delete f.unlock;
}

/**
 * A finding on the never list in a story frame only (B-947): a rule with `frame: "never"`, or a row of
 * scope `frame`. Its rule wrote it for a run a flag may unlock, so the list and the frame's version are added where its message lacks them.
 */
function holdFrameNever(f: PolicyFinding, frame: PolicyContext["frame"]): void {
  holdNever(f);
  const named = `never list (version ${String(frame?.neverVersion)})`;
  if (!f.message.includes(named))
    f.message = `${f.message} In a story frame this is on ai-4-snow's never list (${frameVersion(frame)}), and no flag unlocks it.`;
  // The list's own fix names no flag either, so a rule that gave it keeps it (WRITE-UNRESOLVED-TABLE).
  if (f.fix !== NEVER_FIX) f.fix = FRAME_NEVER_FIX;
}

/** A finding a story frame refuses with the rule's own text (`frame: "refuse"`, B-947). */
function holdFrameRefused(f: PolicyFinding, def: RuleDef): void {
  holdFrame(f);
  f.message = `${f.message} ${def.frameText?.message ?? "A story frame does not run it."} No flag or comment unlocks it in a frame.`;
  f.fix = def.frameText?.fix ?? "Leave it out of a script for a story frame.";
}

function usageErrors(flags: PolicyFlags, rules: ReadonlyMap<string, RuleDef>, context: PolicyContext): string[] {
  const errors: string[] = [];
  // A reason of invisible characters or blank glyphs only is no reason (FIX-066, FIX-104): the requirement tests the cleaned text.
  // A run without --reason has no text to clean, so the masking it would go through is not run (FIX-138).
  const hasReason = flags.reason !== undefined && hasReasonText(flags.reason);
  // A protected instance refuses the write itself (OD-11), so it never asks for its reason.
  if (flags.write && !hasReason && !context.protected) errors.push('--write needs --reason "<why the change is made>"');
  if (flags.allowProtected && !hasReason) errors.push('a confirmed run on a protected instance needs --reason "<why the run is needed>"');
  const inFrame = context.frame !== undefined;
  const seen = new Set<string>();
  for (const value of flags.allow) {
    // The rule's own refusal comes first, whatever its qualifier: no form of --allow unlocks it.
    const id = value.split(":", 1)[0]!;
    const refuse = (why: string): void => void errors.push(`--allow ${value}: ${why}`);
    const def = rules.get(id);
    if (neverRules().has(id)) refuse(`${id} is on the never list; no flag unlocks it`);
    else if (neverRules({ frame: inFrame }).has(id) || (inFrame && def?.frame === "never"))
      refuse(`${id} is on the never list in a story frame; no flag unlocks it`);
    else if (id === FRAME_RULE) refuse(`${id} refuses a script in a story frame whatever the flags; no flag unlocks it`);
    else if (inFrame && def?.frame === "refuse") refuse(`a story frame refuses ${id} whatever the flags; no flag unlocks it`);
    else {
      const parsed = parseAllow(value, { qualifiedOnly: inFrame, kindOf: (rule) => rules.get(rule)?.qualifier });
      if (!parsed.ok) refuse(parsed.error);
      else if (!def) refuse("unknown rule ID");
      else if (seen.has(parsed.entry.key)) refuse("given twice; one --allow for each approval");
      else if (parsed.entry.qualifier !== undefined && def.tier !== "X" && !(context.protected && PROTECTED_PERF_ESCALATION.has(id))) {
        // B-273: elsewhere the PERF finding only warns, and the entry stays the usage error it was.
        refuse(
          PROTECTED_PERF_ESCALATION.has(id)
            ? "this rule with a table unlocks only a PERF finding on a protected instance; drop it"
            : "no --allow with a table unlocks a finding of this rule; drop it",
        );
      }
      if (parsed.ok) seen.add(parsed.entry.key);
    }
  }
  return errors;
}

function escalate(f: PolicyFinding, resolve: Resolve): void {
  f.action = "block";
  f.resolve = resolve;
}

/** Rhino-only syntax: the instance may run the script, but the analyzer cannot parse it. */
const RHINO_RULE = "ES-RHINO-EXT";

/** rules/query-script.ts `QUERY_RUNTIME_RULE`: a read's query with a part built at run time (FIX-156). */
const RUNTIME_PART_RULE = "QUERY-RUNTIME-PART";

/** Findings that mean the script did not parse, so only the text scan judged it. */
const UNPARSED_RULES: ReadonlySet<string> = new Set(["ES-SYNTAX", RHINO_RULE, "ANALYZER-INTERNAL"]);

/**
 * Whether an inline comment may lower this rule (§7.2): suppressible tier-R rules only, never
 * ES-SYNTAX or DATA-SECRET-*, and on a protected instance never a finding that the script did
 * not parse (B-227).
 */
export function isSuppressible(def: RuleDef | undefined, context: Pick<PolicyContext, "protected">): boolean {
  if (!def || !def.suppressible || def.tier !== "R" || neverRules().has(def.id)) return false;
  if (context.protected && UNPARSED_RULES.has(def.id)) return false;
  return def.id !== "ES-SYNTAX" && !def.id.startsWith("DATA-SECRET-");
}

/**
 * A --write refused for a name the knowledge lacks, under --raw (B-253): with no wrapper nothing
 * checks the name before the script runs, so no stale knowledge, comment or --force lifts it.
 */
function rawRefusal(f: PolicyFinding, context: PolicyContext): boolean {
  return Boolean(context.raw) && f.action === "block" && KB_WRITE_REFUSAL.has(f.rule);
}

function isForceable(f: PolicyFinding, flags: PolicyFlags, context: PolicyContext): boolean {
  if (f.never) return false;
  // A script that was not fully parsed is sent only as an approved write (FIX-009), and never to a
  // protected instance (B-227).
  if ((context.unparsed || UNPARSED_RULES.has(f.rule)) && (context.protected || !flags.write)) return false;
  // An analysis that did not complete (ANALYZER-INTERNAL: the walk or the text scan failed) cannot
  // exclude the never list, so nothing sends it, on any profile (FIX-112; B-259 review round 7).
  if (f.rule === "ANALYZER-INTERNAL") return false;
  if (f.certain || rawRefusal(f, context) || f.resolve !== "fix" || f.rule === "ES-SYNTAX" || f.rule === HEAVY_RULE) return false;
  return !(context.protected && f.rule.startsWith("KB-UNKNOWN-"));
}

/** KB-UNKNOWN-FIELD (or KB-FIELD-ON-CHILD) on the binding of a bulk write gives WRITE-UNVERIFIED-FILTER (§4.2, §7.1). */
function unverifiedFilterFindings(findings: readonly PolicyFinding[]): PolicyFinding[] {
  const out: PolicyFinding[] = [];
  const done = new Set<number | string>();
  /** The first finding of an unknown field on each binding. */
  const unknown = new Map<number | string, PolicyFinding>();
  for (const k of findings) {
    if ((k.rule === "KB-UNKNOWN-FIELD" || k.rule === "KB-FIELD-ON-CHILD") && k.binding !== undefined && !unknown.has(k.binding)) unknown.set(k.binding, k);
  }
  for (const w of findings) {
    if (!BULK_WRITE_RULES.has(w.rule) || w.binding === undefined || done.has(w.binding)) continue;
    const kb = unknown.get(w.binding);
    if (!kb) continue;
    done.add(w.binding);
    // One finding for each table the write reaches, so each needs its own approval (B-260).
    const reached = new Set<string | null>();
    for (const b of findings) {
      if (!BULK_WRITE_RULES.has(b.rule) || b.binding !== w.binding) continue;
      for (const table of b.tables?.length ? b.tables : [b.table ?? null]) reached.add(table === null ? null : table.trim().toLowerCase());
    }
    for (const table of reached) {
      out.push({
        rule: "WRITE-UNVERIFIED-FILTER",
        action: "block",
        resolve: "approve",
        line: w.line,
        column: w.column,
        snippet: w.snippet,
        binding: w.binding,
        ...(table === null ? {} : { table }),
        message:
          `This bulk write${table === null ? "" : ` on ${table}`} filters on a field the knowledge cannot verify (line ${kb.line}). ` +
          "If the field does not exist, the filter may match every row.",
      });
    }
  }
  return out;
}

/**
 * `--write` refused on a protected instance for a script with no W or X finding (OD-30, U16): the
 * block's own finding. Line 0: not tied to a source line; nothing resolves it, and it names no flag.
 */
function writeRefusedFinding(): PolicyFinding {
  return {
    rule: "META-WRITE-REFUSED",
    action: "block",
    resolve: "none",
    line: 0,
    column: 0,
    snippet: "",
    message: "A write was asked for, and a protected instance is read-only: no write runs there, whatever the flags.",
  };
}

/** A notice about a flag. Line 0: not tied to a source line. */
const notice = (rule: string, message: string): PolicyFinding => ({ rule, action: "info", resolve: "fix", line: 0, column: 0, snippet: "", message });

/** Notices for `--allow` entries that unlocked nothing on a protected instance (B-273). A bare tier-X rule is silent: the finding says it is refused. */
function unusedPerfAllow(entries: readonly AllowEntry[], allowed: ReadonlySet<string>): PolicyFinding[] {
  const out: PolicyFinding[] = [];
  for (const { rule, qualifier, key } of entries) {
    if (allowed.has(key)) continue;
    const perf = PROTECTED_PERF_ESCALATION.has(rule);
    if (qualifier !== undefined) {
      const why = perf ? "no blocking finding of that rule is on that table alone" : "a protected instance is read-only";
      out.push(notice("META-UNUSED-ALLOW", `--allow ${key} unlocked nothing: ${why}. Drop it.`));
    } else if (perf) {
      out.push(
        notice("META-UNUSED-ALLOW", `--allow ${key} unlocked nothing: on a protected instance a PERF finding is unlocked for one table, as <RULE>:<table>.`),
      );
    }
  }
  return out;
}

/** The forms a notice names, at most. */
const MAX_NAMED_FORMS = 5;

/**
 * An `--allow` of a tier-X rule that unlocked nothing (B-260). A bare one that met only findings with
 * a known table is a warning naming their forms: the approval was meant, and is not in force.
 */
function unusedAllow(entry: AllowEntry, findings: readonly PolicyFinding[]): PolicyFinding | undefined {
  const { rule, qualifier, key } = entry;
  const own = findings.filter((f) => f.rule === rule);
  if (qualifier !== undefined)
    return notice("META-UNUSED-ALLOW", `--allow ${key} unlocked nothing: the script has no ${rule} finding on ${qualifier}. Drop it.`);
  // B-216: this one also turns off the secret redaction of the run's output.
  if (own.length === 0 && rule === SECRET_REDACTION_RULE)
    return notice("META-UNUSED-ALLOW", `--allow ${key} unlocked no finding; it only turns off the secret redaction of this run's output.`);
  if (own.length === 0) return notice("META-UNUSED-ALLOW", `--allow ${key} unlocked nothing: the script has no ${rule} finding. Drop it.`);
  const forms = [...new Set(own.filter((f) => f.table !== undefined && f.unlock !== undefined).map((f) => f.unlock!))].sort();
  if (forms.length === 0) return undefined;
  const more = forms.length > MAX_NAMED_FORMS ? ` and ${forms.length - MAX_NAMED_FORMS} more` : "";
  const message = `--allow ${key} unlocked nothing: a rule without a table unlocks only findings whose table is not known. Here each table needs its own approval: ${forms.slice(0, MAX_NAMED_FORMS).join(", ")}${more}.`;
  return { ...notice("META-UNUSED-ALLOW", message), action: "warn" };
}

/** Notices for flags that unlocked nothing (§5.3). */
function unusedFlagFindings(
  findings: readonly PolicyFinding[],
  flags: PolicyFlags,
  entries: readonly AllowEntry[],
  allowed: ReadonlySet<string>,
  tierOf: (rule: string) => Tier,
  rules: ReadonlyMap<string, RuleDef>,
  unparsed: boolean,
): PolicyFinding[] {
  const out: PolicyFinding[] = [];
  // The text scan that judged an unparsed script can miss a write, so it never says to drop --write (FIX-009).
  if (flags.write && !unparsed && !findings.some((f) => tierOf(f.rule) !== "R")) {
    out.push(notice("META-UNUSED-WRITE", "--write unlocked nothing: the script has no W or X finding. Drop --write."));
  }
  if (flags.allowHeavy && !findings.some((f) => f.rule === HEAVY_RULE)) {
    out.push(notice("META-UNUSED-ALLOW", "--allow-heavy unlocked nothing: the script reads no huge table without a time window. Drop it."));
  }
  for (const entry of entries) {
    if (!rules.has(entry.rule) || allowed.has(entry.key)) continue;
    const unused = unusedAllow(entry, findings);
    if (unused) out.push(unused);
  }
  return out;
}
