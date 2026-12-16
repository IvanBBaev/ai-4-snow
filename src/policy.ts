// The data class and what it allows (OD-19 P1, OD-31 C6, C13 and Q4; B-229): pure decisions with
// no I/O, so every later item reads one table instead of testing the class itself.
//
//   dataPolicy()    class × protected × environment role × authorisation record × live signals →
//                   the cells later items read (access, discover, kept values, spill objects, code,
//                   its outline and edges, scoped runs, --all-domains, domain names) and, for a cell
//                   that is off, its refusal
//   sinkPolicy()    class × protected × masking gate → the cell of every sink (B-959): what the agent's
//                   output shows, and what each local copy holds, where and for how long
//   checkFrameRecord()  whether a profile's record covers a story frame off `synthetic` (B-230, for B-908)
//   proposeClass()  the class `add` proposes from the signals (B-271)
//   cloneDecision() whether a run's identity marks say the instance was cloned (B-312 markers)
//
// The profile key SN_DATA_CLASS is parsed in config.ts, the authorisation record in mandate.ts; the
// store registry is in stores.ts. The CLI reads this table with the class in force (B-271) and the
// record as it stands that day (B-230).
// A cell that is on only says what the class, the protection and the record allow: it never lifts
// another gate (R-03's scoped-run refusal until B-220, B-227's protected consent, the analyzer).

import { EXIT } from "./errors.js";
import type { AllowToken, AuthRecord, RecordInput } from "./mandate.js";

/** Lowest to highest: a higher class keeps and allows less. */
export const DATA_CLASSES = ["synthetic", "internal", "confidential"] as const;
export type DataClass = (typeof DATA_CLASSES)[number];

/** The published definitions, by the data present, not by the environment's name (OD-31 C6). */
export const CLASS_DEFINITIONS: Readonly<Record<DataClass, string>> = Object.freeze({
  synthetic: "no real people and no customer data",
  internal: "a non-production instance of one's own organisation without production records (or a clone with documented anonymisation)",
  confidential: "production, its clones with real data, and every customer or third-party instance",
});

export function isDataClass(value: unknown): value is DataClass {
  return typeof value === "string" && (DATA_CLASSES as readonly string[]).includes(value);
}

/** The roles `add --env` declares (OD-31 C13). */
export const ENVIRONMENT_ROLES = ["dev", "test", "uat", "staging", "clone"] as const;
/** A profile without a declared role (every profile before B-271) is `undeclared`. */
export type EnvironmentRole = (typeof ENVIRONMENT_ROLES)[number] | "undeclared";

/**
 * The authorisation record of a profile (src/mandate.ts): `valid` is complete, in force, not expired
 * and not voided; `void` was voided by a suspected clone (OD-19 Q16); `invalid` is there and does not
 * count yet: its first day is to come, or what `confidential` needs besides is not met (the cleanup
 * after a clone, a class record that can be read).
 */
export const RECORD_STATES = ["missing", "valid", "expired", "void", "invalid"] as const;
export type RecordState = (typeof RECORD_STATES)[number];

/** A live signal as last read from the instance. `unknown` raises nothing (the profile decides) and is never a proven `false`. */
export type Signal = boolean | "unknown";

export interface LiveSignals {
  /** A suspected clone (cloneDecision) that a person has not confirmed again (B-271). */
  clone?: boolean;
  /** `glide.installation.production` (C13). */
  production?: Signal;
  /**
   * A person confirmed the class while the instance said it is production (B-271): its floor holds all the same (OD-46,
   * FIX-263), and the warnings no longer say so at every run, since the person has seen it.
   */
  productionConfirmed?: boolean;
  /** Domain separation, by `glide.sys.domain.partitioning` (Q4). */
  domainSeparated?: Signal;
  /** `glide.email.smtp.active` (C13). */
  smtpActive?: Signal;
}

/**
 * Cells OD-31 and OD-36 enable later. They are in the table and switched off; only the item that
 * enables one switches it on (no flag, profile key or environment variable does).
 */
export interface Gates {
  /** The masking gate (OD-36; B-245): no record of it exists yet, so it counts as not passed. The sink table reads it. */
  maskingGate: boolean;
  /** Masked code on `internal`: code masking passes its corpus (OD-36 C9). */
  codeOnInternal: boolean;
  /** Masked code on `confidential` with a valid record: the code-masking gate (OD-31 C6, OD-36). */
  codeOnConfidential: boolean;
  /** Scoped runs on `confidential` with a valid record: B-220's enabling item, B-220b (OD-31 C6). */
  scopedRunsOnConfidential: boolean;
}

export const GATES: Readonly<Gates> = Object.freeze({
  maskingGate: false,
  codeOnInternal: false,
  codeOnConfidential: false,
  scopedRunsOnConfidential: false,
});

/**
 * `record`: its state that day; `recordExpired`: the day an `expired` one ran out (YYYY-MM-DD), for the
 * mandate refusal; `recordWhy`: why it is `invalid`; `cleanedUp`: it confirms the cleanup after a clone;
 * `authorisation`: the record itself, for what it allows.
 */
export interface PolicyInput extends RecordInput {
  /** The profile's name, for the remedies the refusals name. */
  profile: string;
  /** The class the profile declares (SN_DATA_CLASS; `confidential` when missing). */
  dataClass: DataClass;
  protected: boolean;
  role: EnvironmentRole;
  signals?: LiveSignals;
}

/**
 * Why a cell is off: `class` (the class turns it off), `mandate` (the class allows it only with a
 * valid authorisation record) or `protected` (never on a protected instance). The same shape for
 * all three: exit 3, and no confirmation in chat unlocks it.
 */
export type RefusalKind = "class" | "mandate" | "protected";

export interface Refusal {
  failure: RefusalKind;
  exit: typeof EXIT.notSent;
  needsUserConfirmation: false;
  message: string;
}

export type Cell = { on: true } | { on: false; refusal: Refusal };

/** The cells with an on/off answer, in a fixed order. */
export const CELLS = ["network", "discover", "keptValues", "code", "outline", "edges", "scopedRuns", "allDomains", "domainNames"] as const;
export type CellName = (typeof CELLS)[number];

/** What raised the class in force above the declared one. */
export type ClassFloor = "clone" | "production" | "domain-separation";

// --- The sink table (B-959; OD-46 Q1) ---
//
// The class governs values and protection governs writes: protection changes the output cell and no
// other, so a protected `synthetic` profile keeps masked values as an unprotected one does. The gate
// changes cells of `internal` only.
//
// In effect today: `out`, and `workingFolder` of `spill` (src/flags/out.ts). Every other cell is data
// for the item its comment names: no code redacts contacts or personal data, deletes a spill file when
// `maxAgeMs` is over, or writes a history value, a story artefact, a before-image or a change journal.

/** Every place instance data can go to, in a fixed order. */
export const SINKS = ["output", "spill", "out", "historyValues", "storyArtefacts", "storyJournal", "beforeImages", "changeJournal"] as const;
export type SinkName = (typeof SINKS)[number];

export interface SinkCells {
  /**
   * What the agent sees (B-231; at the source, B-960). Secrets are masked on every class. `redact`: nothing
   * more, e-mail addresses and phone numbers, or all personal data. `values`: shown, or only where the
   * authorisation record allows them.
   */
  output: { redact: "none" | "contacts" | "pii"; values: "shown" | "by-record" };
  /**
   * Run documents above the stdout budget, as the output cell lets them be seen (B-242). `maxAgeMs`: null is
   * until a person purges them (OD-15). `workingFolder`: whether `./.ai4snow/out/` may take one that the data folder cannot.
   */
  spill: { maxAgeMs: number | null; workingFolder: boolean };
  /** `--out`, for the same document: a path of the caller's choice, or only the store. A new file and no links, on every class (B-238). */
  out: "anywhere" | "store";
  /** Result values of a run in the history: masked, or only their shape, size and HMAC (B-246). */
  historyValues: "masked" | "types";
  /** Plans, cards, reports and ledgers of a story: masked values, or ids, field names, counts and HMACs only. */
  storyArtefacts: { values: "masked" | "none"; workingFolder: boolean };
  /** The story journal: no value on any class (OD-44 D13), in the data folder, kept until a person purges it. */
  storyJournal: { values: "none"; workingFolder: false };
  /**
   * The before-image store (B-940): the write set's exact values, as a masked one restores nothing (OD-42 D10), on
   * `synthetic` only. `none`: nothing is stored, on `internal` behind the masking gate too, until Gate B (OD-52 I4-Q6).
   */
  beforeImages: { values: "exact" | "none"; workingFolder: false };
  /** The change journal (B-326): names, sys_ids and HMACs on every class (OD-44 Q8), kept until a person purges it. */
  changeJournal: { values: "none"; workingFolder: false };
}

const HOUR_MS = 60 * 60_000;
/** Spill objects on `internal` until the masking gate passes (OD-46 Q1). */
export const INTERNAL_SPILL_MS = 7 * 24 * HOUR_MS;
/** Spill objects on `confidential` (OD-19 P3, OD-46 Q1). */
export const CONFIDENTIAL_SPILL_MS = 24 * HOUR_MS;

/** The two sinks that hold no value on any class. */
const VALUE_FREE = { values: "none", workingFolder: false } as const;

const INTERNAL: SinkCells = {
  output: { redact: "contacts", values: "shown" },
  spill: { maxAgeMs: INTERNAL_SPILL_MS, workingFolder: true },
  out: "anywhere",
  historyValues: "types",
  storyArtefacts: { values: "none", workingFolder: true },
  storyJournal: VALUE_FREE,
  beforeImages: { values: "none", workingFolder: false },
  changeJournal: VALUE_FREE,
};

/** The cells of an unprotected profile, by the class in force. */
const SINKS_BY_CLASS: Readonly<Record<DataClass, SinkCells>> = {
  synthetic: {
    output: { redact: "none", values: "shown" },
    spill: { maxAgeMs: null, workingFolder: true },
    out: "anywhere",
    historyValues: "masked",
    storyArtefacts: { values: "masked", workingFolder: true },
    storyJournal: VALUE_FREE,
    beforeImages: { values: "exact", workingFolder: false },
    changeJournal: VALUE_FREE,
  },
  internal: INTERNAL,
  confidential: {
    output: { redact: "pii", values: "by-record" },
    spill: { maxAgeMs: CONFIDENTIAL_SPILL_MS, workingFolder: false },
    out: "store",
    historyValues: "types",
    storyArtefacts: { values: "none", workingFolder: false },
    storyJournal: VALUE_FREE,
    beforeImages: { values: "none", workingFolder: false },
    changeJournal: VALUE_FREE,
  },
};

/** `internal` once the masking gate has passed. */
const INTERNAL_PAST_GATE: SinkCells = {
  ...INTERNAL,
  spill: { maxAgeMs: null, workingFolder: true },
  historyValues: "masked",
  storyArtefacts: { values: "masked", workingFolder: true },
};

/** The output of a protected profile, whatever its class (OD-46 Q1). */
const PROTECTED_OUTPUT: SinkCells["output"] = { redact: "pii", values: "by-record" };

/**
 * The sink table: the cell of every sink for a class in force (a raised one is the caller's, dataPolicy) × protected ×
 * the masking gate, which counts as passed only when it is `true` itself. Each call gives its own copy.
 */
export function sinkPolicy(dataClass: DataClass, isProtected: boolean, maskingGate: boolean): SinkCells {
  if (!isDataClass(dataClass)) throw new TypeError(`unknown data class "${String(dataClass)}"`);
  const cells = dataClass === "internal" && maskingGate === true ? INTERNAL_PAST_GATE : SINKS_BY_CLASS[dataClass];
  return structuredClone(isProtected ? { ...cells, output: PROTECTED_OUTPUT } : cells);
}

/**
 * Whether what identifies a person is masked in what is kept (B-292; OD-31 C4, C6): the literals compared with such a field in
 * the conditions of the knowledge, the e-mail addresses in the script of a journal line. Only on `confidential`, also one raised
 * by a suspected clone; a class nobody knows counts as that. Secrets are masked on every class.
 */
export const maskPersonLiterals = (dataClass: DataClass | undefined): boolean => dataClass !== "synthetic" && dataClass !== "internal";

export interface DataPolicy {
  /** The class in force: the declared one, raised to `confidential` by a floor, never lowered. */
  dataClass: DataClass;
  declared: DataClass;
  /** The floors that raised it (empty when the declared class is in force). */
  raisedBy: ClassFloor[];
  protected: boolean;
  role: EnvironmentRole;
  /** The record as it counts: only `confidential` needs one, and a suspected clone voids a valid one. */
  record: RecordState | "not-needed";
  /** The record on any class, with its state as it counts there: what a frame off `synthetic` needs (checkFrameRecord). */
  authorisation: { state: RecordState; why?: string; given?: AuthRecord };
  /** Every command that reaches the instance (run, probe, discover, `doctor --online`). */
  network: Cell;
  /** `discover`, every mode. */
  discover: Cell;
  /** Result values kept in the journal, masked; when off, only types, size and HMAC (OD-19 P2). On when `sinks.historyValues` is `masked`. */
  keptValues: Cell;
  /** The cell of every sink for the class in force (B-959). */
  sinks: SinkCells;
  /** Code bodies fetched and kept, masked (`discover --code`); when off, at most hashes and pointers (OD-19 Q18). */
  code: Cell;
  /**
   * Names read from code in memory, with no body kept (OD-46 Q3; B-615): its outline (function names,
   * parameters, line ranges) and its edges (the names it uses). On `confidential` each needs its own
   * line in the record, never the code's.
   */
  outline: Cell;
  edges: Cell;
  /** Runs in a non-global scope (`run --scope`). */
  scopedRuns: Cell;
  /** `discover --all-domains --reason` (OD-31 Q4). */
  allDomains: Cell;
  /**
   * Domain names kept in the knowledge and shown (OD-31 Q4, B-340): only on `synthetic` and
   * `internal`; elsewhere every view shows the domain's sys_id.
   */
  domainNames: Cell;
  /** Person literals are masked in the kept conditions and the journal's scripts (maskPersonLiterals, B-292). */
  maskPersonLiterals: boolean;
  /** For every command that reaches the instance. */
  warnings: string[];
  /** For a run that writes. */
  writeWarnings: string[];
}

const WHAT: Readonly<Record<CellName, string>> = {
  network: "access to the instance",
  discover: "discover",
  keptValues: "keeping result values",
  code: "code (discover --code)",
  outline: "the outline of code",
  edges: "the edges of code",
  scopedRuns: "scoped runs (run --scope)",
  allDomains: "discover --all-domains",
  domainNames: "keeping domain names",
};

const FLOOR_TEXT: Readonly<Record<ClassFloor, string>> = {
  clone: "a suspected clone",
  production: "the instance says it is production",
  "domain-separation": "the instance is domain-separated",
};

const ON: Cell = Object.freeze({ on: true });

/** The class in force, with what raised it, for a refusal's text. */
export function classInForce({ dataClass, declared, raisedBy }: Pick<DataPolicy, "dataClass" | "declared" | "raisedBy">): string {
  return raisedBy.length ? `${dataClass} (raised from ${declared}: ${floorText(raisedBy)})` : dataClass;
}

/** What raises a class, in words. */
export const floorText = (floors: readonly ClassFloor[]): string => floors.map((floor) => FLOOR_TEXT[floor]).join(", ");

function refusal(failure: RefusalKind, message: string): Cell {
  return { on: false, refusal: { failure, exit: EXIT.notSent, needsUserConfirmation: false, message } };
}

function assertInput(input: PolicyInput): void {
  if (!isDataClass(input.dataClass)) throw new TypeError(`unknown data class "${String(input.dataClass)}"`);
  if (input.role !== "undeclared" && !(ENVIRONMENT_ROLES as readonly string[]).includes(input.role))
    throw new TypeError(`unknown role "${String(input.role)}"`);
  if (!(RECORD_STATES as readonly string[]).includes(input.record)) throw new TypeError(`unknown record state "${String(input.record)}"`);
}

/** The roles whose `confidential` profile needs the cleanup after a clone in its record (OD-31 C13). */
const NEEDS_CLEANUP: ReadonlySet<EnvironmentRole> = new Set(["dev", "test", "clone"]);

/** What a refusal says of a record that does not count, or does not allow `lacks`. */
function recordText({ state, why, given }: DataPolicy["authorisation"], lacks?: string): string {
  if (state === "valid") return `the authorisation record does not allow it (SN_AUTH_ALLOWS has no ${lacks})`;
  if (state === "void") return "a suspected clone voided the authorisation record";
  if (state === "invalid") return `the authorisation record is not valid (${why ?? "unknown"})`;
  if (state === "expired") return `the authorisation record expired${given ? ` on ${given.expires}` : ""}`;
  return "the profile has no authorisation record";
}

/**
 * The policy of one profile. Precedence for a cell that reaches the instance: an expired record
 * refuses every one (`mandate expired since <date>: ai-4-snow forget -i <name>`, OD-31 Q5), then
 * the protected instance, then the class (a cell no record turns on, or one switched off by its
 * gate), then a record that does not count or does not allow it (a cell a valid record would turn on).
 */
export function dataPolicy(input: PolicyInput, gates: Readonly<Gates> = GATES): DataPolicy {
  assertInput(input);
  const signals = input.signals ?? {};
  const declared = input.dataClass;
  const floors: ClassFloor[] = [];
  if (signals.clone === true) floors.push("clone");
  if (signals.production === true) floors.push("production");
  if (signals.domainSeparated === true) floors.push("domain-separation");
  const dataClass: DataClass = floors.length ? "confidential" : declared;
  const raisedBy = dataClass === declared ? [] : floors;
  const confidential = dataClass === "confidential";
  const profile = input.profile;
  const given = input.authorisation;
  const authorisation: DataPolicy["authorisation"] = { state: input.record, ...(input.recordWhy ? { why: input.recordWhy } : {}), ...(given ? { given } : {}) };
  if (input.record === "valid" && signals.clone === true) authorisation.state = "void";
  else if (input.record === "valid" && confidential && NEEDS_CLEANUP.has(input.role) && !input.cleanedUp)
    Object.assign(authorisation, { state: "invalid", why: `it does not confirm the cleanup after a clone, which the role ${input.role} needs` });
  const record: DataPolicy["record"] = confidential ? authorisation.state : "not-needed";

  const inForce = classInForce({ dataClass, declared, raisedBy });
  const byClass = (cell: CellName): Cell =>
    refusal("class", `${WHAT[cell]} is off because the class is ${inForce}; a person changes it with ai-4-snow class -i ${profile} --lower`);
  const byProtection = (cell: CellName): Cell => refusal("protected", `${WHAT[cell]} is off because the instance is protected; no flag unlocks it`);
  const byRecord = (cell: CellName, lacks?: string): Cell =>
    refusal(
      "mandate",
      `${WHAT[cell]} is off because the class is ${dataClass} and ${recordText(authorisation, lacks)}; a person changes it with an authorisation record in the profile`,
    );
  const date = /^\d{4}-\d{2}-\d{2}$/.test(input.recordExpired ?? "") ? ` since ${input.recordExpired}` : "";
  const expired: Cell | undefined = record === "expired" ? refusal("mandate", `mandate expired${date}: ai-4-snow forget -i ${profile}`) : undefined;
  const recordValid = record === "valid";

  /** A cell that reaches the instance: the expired record first, then protection, then `decide`. */
  const remote = (cell: CellName, protectedOff: boolean, decide: () => Cell): Cell =>
    expired ?? (protectedOff && input.protected ? byProtection(cell) : decide());
  /** On `confidential`: on with a valid record that allows `token` once `gate` is open, else the class or the record refuses. */
  const withRecord = (cell: CellName, gate: boolean, token: AllowToken | "domains="): Cell => {
    if (!gate) return byClass(cell);
    const allowed = token === "domains=" ? given?.domains.length : given?.allows.includes(token);
    return recordValid && allowed ? ON : byRecord(cell, token);
  };

  const network = expired ?? ON;
  const discover = remote("discover", false, () => (confidential && !recordValid ? byRecord("discover") : ON));
  const sinks = sinkPolicy(dataClass, input.protected, gates.maskingGate);
  const keptValues = sinks.historyValues === "masked" ? ON : byClass("keptValues"); // never on confidential (OD-31 C6)
  const ofCode = (cell: "code" | "outline" | "edges", gate: boolean): Cell =>
    remote(cell, true, () =>
      dataClass === "synthetic" ? ON : dataClass === "internal" ? (gates.codeOnInternal ? ON : byClass(cell)) : withRecord(cell, gate, cell),
    );
  const code = ofCode("code", gates.codeOnConfidential);
  const [outline, edges] = [ofCode("outline", true), ofCode("edges", true)];
  const scopedRuns = remote("scopedRuns", true, () => (confidential ? withRecord("scopedRuns", gates.scopedRunsOnConfidential, "runs:scoped") : ON));
  const allDomains = remote("allDomains", true, () => (confidential ? withRecord("allDomains", true, "domains=") : ON));
  const domainNames = confidential ? byClass("domainNames") : ON; // names only on synthetic and internal (OD-31 Q4)

  const warnings: string[] = raisedBy
    .filter((floor) => !(floor === "production" && signals.productionConfirmed === true))
    .map((floor) =>
      floor === "clone"
        ? `${profile}: a suspected clone makes the class confidential (declared ${declared}) until a person confirms the class and role again`
        : `${profile}: ${FLOOR_TEXT[floor]}, so the class is confidential (declared ${declared})`,
    );
  if (confidential && !recordValid && record !== "expired") {
    const why = record === "void" ? "voided by a suspected clone" : record === "invalid" ? authorisation.why : "none";
    warnings.push(`${profile} is confidential and has no valid authorisation record (${why}): discover and the opt-ins are refused`);
  }
  const writeWarnings: string[] = [];
  if ((input.role === "clone" || signals.clone === true) && signals.smtpActive === true) {
    writeWarnings.push(`outbound e-mail is on (glide.email.smtp.active) on a clone: a write may send e-mail to real people`);
  }

  return {
    dataClass,
    declared,
    raisedBy,
    protected: input.protected,
    role: input.role,
    record,
    authorisation,
    network,
    discover,
    keptValues,
    sinks,
    code,
    outline,
    edges,
    scopedRuns,
    allDomains,
    domainNames,
    maskPersonLiterals: maskPersonLiterals(dataClass),
    warnings,
    writeWarnings,
  };
}

/**
 * A story frame on this profile (OD-41 D2, OD-59 I4-Q32; B-908): on only when the instance is not
 * protected and the class in force is `synthetic`, so a production signal, a suspected clone or
 * domain separation (each raises the class to `confidential`) turns it off as the class does.
 * The frame's own check (src/story/frame.ts) reads this cell and adds the environment role, the
 * kinds, the account and the cadence; it never admits a frame that this cell refuses.
 */
export function frameCell(policy: DataPolicy): Cell {
  if (policy.protected) return refusal("protected", "a story frame is off because the instance is protected; no flag unlocks it");
  if (policy.dataClass !== "synthetic") {
    return refusal("class", `a story frame is off because the class is ${classInForce(policy)}; story v1 opens frames on synthetic instances only`);
  }
  return ON;
}

/** A profile as checkFrameRecord reads it: its name and its policy. */
export interface FrameProfile {
  name: string;
  policy: Pick<DataPolicy, "dataClass" | "authorisation">;
}

/** A frame the record does not cover: `mandate: story` or `mandate: provider`. */
export type FrameRecordCell = { on: true } | { on: false; refusal: Refusal & { kind: "story" | "provider" } };

/**
 * Level (b) of the record (OD-58 I4-Q28): a story frame on a profile whose class in force is not
 * `synthetic`, whatever its role, needs a valid record whose `story=` holds every kind of the frame and
 * whose `provider=` names the provider the frame declares, compared whole. The provider is the frame's
 * word: nothing here sees which one an agent uses. For B-908, beside frameCell, which in story v1
 * refuses every such profile first; no command calls it yet.
 */
export function checkFrameRecord(profile: FrameProfile, frame: { kinds: readonly string[]; provider?: string | null | undefined }): FrameRecordCell {
  const { dataClass, authorisation } = profile.policy;
  if (dataClass === "synthetic") return { on: true };
  const off = (kind: "story" | "provider", why: string): FrameRecordCell => ({
    on: false,
    refusal: {
      failure: "mandate",
      kind,
      exit: EXIT.notSent,
      needsUserConfirmation: false,
      message: `a story frame on ${profile.name} is off because the class is ${dataClass} and ${why}; a person changes it with an authorisation record in the profile`,
    },
  });
  const { state, given } = authorisation;
  if (state !== "valid" || !given) return off("story", recordText(authorisation));
  if (!frame.kinds.length || !frame.kinds.every((kind) => given.story.includes(kind)))
    return off("story", "the authorisation record does not allow every kind of the frame (story=)");
  if (!frame.provider || !given.providers.includes(frame.provider.toLowerCase()))
    return off("provider", "the authorisation record does not name the provider the frame declares (provider=)");
  return { on: true };
}

/** A personal developer instance (PDI): exactly `dev` and 4 to 6 digits under service-now.com. */
const PDI_HOST = /^dev\d{4,6}\.service-now\.com$/;

/** True for a PDI host as normalizeBaseUrl gives it (lower case). Look-alikes and other cases never match. */
export function isPdiHost(host: string): boolean {
  return PDI_HOST.test(host);
}

export type ProposalSignal = "production" | "domain-separation" | "pdi-host";

export interface ClassProposal {
  dataClass: DataClass;
  /** The signal the proposal follows. */
  signal: ProposalSignal;
}

/**
 * The class `add` proposes (OD-31 C6): the production property or domain separation →
 * `confidential` (they win over the host), a PDI host → `synthetic`, otherwise none. `unknown`
 * signals propose nothing.
 */
export function proposeClass(input: { host: string; production?: Signal; domainSeparated?: Signal }): ClassProposal | undefined {
  if (input.production === true) return { dataClass: "confidential", signal: "production" };
  if (input.domainSeparated === true) return { dataClass: "confidential", signal: "domain-separation" };
  if (isPdiHost(input.host)) return { dataClass: "synthetic", signal: "pdi-host" };
  return undefined;
}

/** What a run's meta marker reports about the instance, or what a person last confirmed. */
export interface IdentityMarks {
  instanceName?: string | undefined;
  instanceId?: string | undefined;
  /** `glide.servlet.uri`, as the instance reported it. */
  servletUri?: string | undefined;
  production?: Signal | undefined;
}

export type CloneSignal = "instance-name" | "instance-id" | "servlet-uri" | "production-flag";

export interface CloneDecision {
  suspected: boolean;
  signals: CloneSignal[];
}

const differs = (live: string | undefined, known: string | undefined): boolean =>
  Boolean(live?.trim() && known?.trim() && live.trim().toLowerCase() !== known.trim().toLowerCase());

const bareHost = (host: string): string => host.trim().toLowerCase().replace(/\.$/, "");

/** The host of a servlet URI; an unparsable value is compared as written, so it never equals a host. */
function servletKey(uri: string): string {
  try {
    const host = new URL(uri.trim()).hostname;
    if (host) return bareHost(host);
  } catch {
    /* compared as written below */
  }
  return `unparsed:${uri.trim().toLowerCase()}`;
}

/**
 * The clone decision (OD-19, OD-31 C13): `instance_name` or `instance_id` other than the
 * confirmed ones (B-312's identity marks), or a `glide.servlet.uri` host other than the profile's
 * and other than the one a person confirmed. A production flag after such an identity change is a
 * signal of its own (a copied flag). A suspected clone makes the class in force `confidential`
 * until a person confirms again (B-271); marks that are missing on either side say nothing.
 */
export function cloneDecision(input: { host: string; confirmed?: IdentityMarks; live?: IdentityMarks }): CloneDecision {
  const live = input.live ?? {};
  const confirmed = input.confirmed ?? {};
  const signals: CloneSignal[] = [];
  if (differs(live.instanceName, confirmed.instanceName)) signals.push("instance-name");
  if (differs(live.instanceId, confirmed.instanceId)) signals.push("instance-id");
  const servlet = live.servletUri?.trim() ? servletKey(live.servletUri) : undefined;
  const confirmedServlet = confirmed.servletUri?.trim() ? servletKey(confirmed.servletUri) : undefined;
  if (servlet !== undefined && servlet !== bareHost(input.host) && servlet !== confirmedServlet) signals.push("servlet-uri");
  if (signals.some((signal) => signal === "instance-name" || signal === "instance-id") && live.production === true) signals.push("production-flag");
  return { suspected: signals.length > 0, signals };
}
