import { mkdirSync } from "node:fs";
import { pathsFor, permissionWarnings, type InstanceProfile } from "../config.js";
import { classFields, observeRun, policyRefusal } from "../flags/add.js";
import { recordWarnings } from "../flags/mandate.js";
import { approveFields, approveGate, runHooks, type ApproveInput } from "../flags/approve.js";
import { notBuiltFlag } from "../flags/not-built.js";
import { kbCurrent, liveKnowledge, resolveOnce, unreadKnowledge, type ResolvedBuild } from "../flags/build.js";
import { reportedFloors, unheldFloors } from "../class-record.js";
import { maxStdout, outTarget, ranProfile, writeRunFile, type OutProfile } from "../flags/out.js";
import { sendRun, type SentRun, timeoutSeconds } from "../flags/timeout.js";
import { historyOptions, historyWrite, journalAhead, refuseWriteModeFlags } from "../flags/write-ahead.js";
import { BlockedError, EXIT, KnowledgeError, ProtectedError, UsageError } from "../errors.js";
import { deriveKey, instanceIdOf, keyedFingerprint, storeKey } from "../keys.js";
import { appendHistory, HISTORY_VERSION, historyResultsWarning, newRunId, recordResult } from "../history.js";
import { putObject } from "../store/cas.js";
import { maskedRun, partsOf } from "../store/spill.js";
import { dryRunSpillHint, preview, render, resultShape, SPILL_HINT, type KbCheck, type RunKb, type RunOutput, type RunSummaryOutput } from "../output.js";
import { instanceKey, liveRecord, readLive, recordLive, saveLive, staleAdvice, staleMarkdown } from "../knowledge/identity.js";
import { lineageEntry, type ChangedSince } from "../knowledge/lineage.js";
import { replacedBuild, replacedWarning } from "../knowledge/replaced.js";
import { BUILD_ID, deletedForMasking, knowledgeDir, readIdentity, type CurrentKnowledge, type KnowledgeMeta, type Snapshot } from "../knowledge/store.js";
import { domainRef, type DomainRef } from "../knowledge/domains.js";
import { postedScript } from "../runner.js";
import { analyzerFailed, ANALYZER_INTERNAL, inWriteMode, judgeScript, queryBodyUnread, readOnlyNext, type Target, type Verdict } from "../analyzer.js";
import type { Finding } from "../analyzer/types.js";
import { redactRun, secretsAllowed } from "../redact.js";
import { MASK_VERSION } from "../mask/index.js";
import { attemptKey, recordBlockedAttempt, resetAttempts, type Attempt } from "../analyzer/attempts.js";
import { followUpScript, isSysId, resolveHandles, type Handles } from "../rollback-handles.js";
import { writeFailureNext, writeUnknownNext, type RollbackHandles } from "../rollback-text.js";
import { attributionTrailer, newNonce, nonceTag, policyTrail, sanitiseReason, type LiveIdentity, type Precondition, type SchemaMiss } from "../protocol.js";
import { productionView, smtpWriteWarning } from "../production-view.js";
import { rawProductionRefusal } from "../raw-gate.js";
import { markUntrusted } from "../untrusted.js";
import type { Frame } from "../story/frame.js";
import { packageVersion } from "../version.js";
import { readParamFiles, readScript, type Script } from "../script-input.js";
import { inputHash as hashOfInput, inputRecord, POSTED_NONCE, POSTED_RUN_ID } from "../input-hash.js";
import { classStateOf, print, write, type Context, type Handler } from "../cli/context.js";
import {
  afterRun,
  guardAndRecord,
  journalFlags,
  journalKeyOf,
  outcome,
  refreshProduction,
  rememberClass,
  spillKeyOf,
  startedLine,
  sweepSpillObjects,
  type Sent,
} from "../cli/journal.js";
import {
  addClassWarnings,
  attributionOf,
  authBackoff,
  journalPolicyRefusal,
  outProfileOf,
  refuseInsecureTransport,
  refuseMandate,
  refuseOnProtected,
  requireReason,
  requireTicket,
  selectInstance,
  ticketOf,
} from "../cli/target.js";
import { checkStoreIdentity, domainNamesOf, kbClass, knowledgeReport, otherHost, staleness, voidStaleCapability, warnNoDiscover } from "../cli/knowledge.js";
import { analysisOutput, analyzerKnowledge, fileGuard, judgeTarget, judgeWith, maxResult, policyFlagsOf } from "../cli/judge.js";

/**
 * The run guard's call (B-919's seam; B-948 fills it from src/story/guard.ts, loaded on use): the
 * frame a run reads in. Without the story seam it is undefined: no frame registry exists before
 * B-908 and B-948, so no frame can be open, and every run is unchanged. With the seam the guard
 * is not built yet, so the run is refused, fail-closed, before its script is read or anything is sent.
 */
async function runFrame(ctx: Context): Promise<Frame | undefined> {
  if (!ctx.deps.story) return undefined;
  return notBuiltFlag("B-948", "the frame guard of run");
}

/** `run --scope <app>`: the policy's refusal where the class or the protection turns scoped runs off (B-271), else not built yet (B-220). */
function refuseScoped(ctx: Context, profile: InstanceProfile): never {
  const cell = classStateOf(ctx, profile).policy.scopedRuns;
  if (cell.on) throw new UsageError("scoped runs are not supported yet (gs.print is not allowed in scoped apps); run in global");
  const error = policyRefusal(
    cell.refusal,
    profile.name,
    "run the script in the global scope, or tell the user why it needs the application's: no flag unlocks it here",
  );
  if (!ctx.values["no-history"] && !ctx.values["dry-run"]) {
    // Any text can stand there: the line keeps an application's scope name or sys_id, nothing else.
    const scope = ctx.values.scope ?? "";
    journalPolicyRefusal(ctx, profile, "run", error, { scope: /^[a-z0-9_]{1,40}$/i.test(scope) ? scope : null });
  }
  throw error;
}

/**
 * B-611: on a domain-separated instance (by its knowledge), the session domain the run's results
 * are scoped to, from the run's meta marker; undefined otherwise or when the marker named none.
 */
function runDomain(ctx: Context, name: string, known: ResolvedBuild["known"], result: { ran: string; live?: LiveIdentity }): DomainRef | undefined {
  const id = result.live?.sessionDomain;
  if (known?.meta?.domainSeparated !== true || !id || result.ran === "no") return undefined;
  return domainRef(domainNamesOf(ctx, name, known.build), id);
}

/** What `run --kb` settled: the check, and the current build, which the run reads whether `--kb` names it or not. */
interface KbChecked {
  check: KbCheck;
  build: Snapshot;
  meta: KnowledgeMeta | undefined;
  /** Only with `current: false` (B-330). */
  changed?: ChangedSince;
}

/**
 * `run --kb <build_id>` (KNW-18, B-330): the knowledge build the script was written from must be a
 * build of the instance that the current knowledge describes, and the run goes against the current
 * build, also when the one named is no longer current. Checked locally, before anything is sent.
 */
function checkKb(ctx: Context, profile: InstanceProfile, id: string): KbChecked {
  const name = profile.name;
  const hint = `pass the buildId that "ai-4-snow kb status -i ${name}" prints`;
  if (!BUILD_ID.test(id)) throw new UsageError(`--kb takes a knowledge build id such as 20260102T030405Z-3f9a1c, not "${id}"`, hint);
  const host = new URL(profile.baseUrl).host.toLowerCase();
  const current = kbCurrent(ctx, name);
  const changed = current?.build.id === id ? undefined : changedSinceKb(ctx, name, host, id, current);
  if (!current) throw unknownKb(id, name, hint);
  const { build, meta } = current;
  // The host is in instance.json and in meta.json: either is enough to refuse, so a lost instance.json opens nothing. A build
  // with neither is never the current one of a replaced id: changedSinceKb refused it, as nothing shows whose it is.
  for (const of of [readIdentity(name, ctx.home, build), meta && lineageEntry(meta, build.id)]) {
    if (of?.key && of.key !== instanceKey(host)) throw otherHost(id, of.host, name, host);
  }
  const stale = meta ? staleness(ctx, name, build, meta) : false;
  if (stale && stale.reason === "identity") {
    // What differs is instance text, and no refusal lists its message in `untrusted` (FIX-098).
    throw new KnowledgeError(
      `knowledge build ${build.id} no longer matches instance "${name}" (ai-4-snow kb status -i ${name} shows what differs). Nothing was sent`,
      staleAdvice("identity", name),
    );
  }
  return { check: { checked: id, current: changed === undefined }, build, meta, ...(changed === undefined ? {} : { changed }) };
}

const unknownKb = (id: string, name: string, hint: string): KnowledgeError =>
  new KnowledgeError(`no knowledge build ${id} is known for instance "${name}". Nothing was sent: look the schema up in its current knowledge`, hint);

/**
 * B-330: what changed since build `id`, which is not the current one. Exit 64 for an id that no
 * knowledge here held, for a build of another instance or one that nothing shows to be of this
 * one, and for a build that an older version of the masking masked (FIX-040).
 */
function changedSinceKb(ctx: Context, name: string, host: string, id: string, current: CurrentKnowledge | undefined): ChangedSince {
  const hint = `pass the buildId that "ai-4-snow kb status -i ${name}" prints`;
  const masked = (masking: number): KnowledgeError =>
    new KnowledgeError(
      `knowledge build ${id} of instance "${name}" was deleted because an older version of the masking masked it (masking ${masking}, now ${MASK_VERSION}). Nothing was sent: ` +
        (current ? `look the schema up in the current build and pass --kb ${current.build.id}` : `rebuild the knowledge: ai-4-snow discover -i ${name}`),
      current ? `the current build is ${current.build.id}` : hint,
    );
  const masking = deletedForMasking(name, id, ctx.home);
  if (masking !== undefined) throw masked(masking);
  const known = replacedBuild(name, id, current, ctx.home);
  if (!known) throw unknownKb(id, name, hint);
  if (known.same) {
    if (known.masking !== undefined && known.masking < MASK_VERSION) throw masked(known.masking);
    return known.changed;
  }
  if (known.owner !== name) {
    throw new KnowledgeError(
      `knowledge build ${id} is not a build of instance "${name}"; it is a build of "${known.owner}". Nothing was sent: look the schema up in the knowledge of the instance the script runs on`,
      hint,
    );
  }
  if (known.host !== undefined && instanceKey(known.host) !== instanceKey(host)) throw otherHost(id, known.host, name, host);
  throw new KnowledgeError(
    `knowledge build ${id} is not shown to be of the instance that the current knowledge of "${name}" describes: its instance_name or instance_id differs, or one of the two builds does not record it or cannot be read. Nothing was sent: look the schema up in the current knowledge`,
    hint,
  );
}

/** The `kb` field of a run with `--kb`: the check and, for a build that is not current, the build the run went against and what changed. */
const kbField = ({ check, build, changed }: KbChecked): RunKb => (changed === undefined ? check : { ...check, build_id: build.id, changed });

/**
 * After a run (B-312): judges the build the run resolved (FIX-033) by the run's live marker, sets
 * `kb` on the output, warns on a suspected clone (ARCH-16), then writes live.json and STALE.md.
 * Local only.
 */
function markLive(
  ctx: Context,
  profile: InstanceProfile,
  kb: KbChecked | undefined,
  known: ResolvedBuild["known"],
  result: { build?: string; live?: LiveIdentity; production?: "true" | "false"; policy?: SentRun["policy"] },
  output: RunOutput,
  sentAt: number | undefined,
): void {
  const name = profile.name;
  const host = new URL(profile.baseUrl).host;
  const root = knowledgeDir(name, ctx.home);
  const observed = liveRecord(host, ctx.deps.now(), result.build, result.live, result.production, sentAt, result.policy);
  const live = readLive(root, observed);
  const stale = known?.meta && staleness(ctx, name, known.build, known.meta, live);
  if (kb) output.kb = { ...kbField(kb), ...(stale === undefined ? {} : { stale }) };
  else if (known && stale !== undefined) output.kb = { build_id: known.build.id, stale };
  if (known && stale && stale.reason === "identity") {
    // What differs is instance text: it stays in kb.stale.detail, which `untrusted` lists (FIX-098).
    output.warnings = [
      ...(output.warnings ?? []),
      `the instance is not the one knowledge build ${known.build.id} was taken from (see kb.stale.detail); ${staleAdvice("identity", name)}`,
    ];
  }
  // STALE.md is about the current build, which --kb may not have named, or a discover published during the run.
  const now = liveKnowledge(ctx, name);
  if (!now?.meta) {
    // No build to judge, but what the run read of production is kept for `--raw` (FIX-139).
    if (observed) {
      mkdirSync(root, { recursive: true, mode: 0o700 });
      saveLive(root, observed);
    }
    return;
  }
  const { build: current, meta } = now;
  const currentStale = known?.build.id === current.id && stale !== undefined ? stale : staleness(ctx, name, current, meta, live);
  const key = readIdentity(name, ctx.home, current)?.key ?? name;
  recordLive(root, observed, currentStale ? staleMarkdown(name, key, meta.host, meta.buildId || current.id, currentStale) : undefined, meta.host);
}

/** Run warnings from the stored knowledge and the run's meta marker; no extra request. */
function knowledgeWarnings(
  profile: InstanceProfile,
  kb: KbChecked | undefined,
  meta: KnowledgeMeta | undefined,
  result: { ran: string; build?: string },
): string[] {
  const warnings: string[] = [];
  if (kb && meta && result.build && meta.platformBuild && result.build !== meta.platformBuild) {
    // Names no build tag: a warning is not listed in `untrusted`, `build` is (FIX-098).
    warnings.push(`the instance runs another platform build (see build) than knowledge build ${kb.build.id} was taken on; verify critical fields live`);
  }
  if (meta?.domainSeparated === true && result.ran !== "no") {
    warnings.push(`instance "${profile.name}" is domain separated: results and counts depend on the session's domain; say so when reporting them`);
  }
  return warnings;
}

/** Run fields whose text comes from the instance (B-214, FIX-098). */
const RUN_UNTRUSTED = [
  ...["result", "error", "precondition", "platformError", "platformLog", "platformMessages", "logs", "domain", "resultCapped"],
  ...["build", "live", "capture", "excerpt", "scope"],
] as const;

/** Whether `kb` holds instance text: its `stale.detail` quotes what the instance reported, or its `changed` names tables. */
const kbQuotes = (kb: RunKb | undefined): boolean => Boolean(kb?.stale) || typeof kb?.changed === "object";

/** A run document with its instance text marked. */
function markRun(output: RunOutput): RunOutput {
  return markUntrusted(output, kbQuotes(output.kb) ? [...RUN_UNTRUSTED, "kb"] : RUN_UNTRUSTED);
}

/** B-028: a write run's handles, as the run document and the `finished` line carry them; `historyId` is already there. */
function handleFields(
  handles: Handles,
): Pick<RunOutput, "rollbackContext" | "reversible" | "rollbackUntil" | "rollbackUntilSource" | "historyExpires" | "historyExpiresSource"> {
  return {
    ...(handles.rollbackContext ? { rollbackContext: handles.rollbackContext } : {}),
    reversible: handles.reversible,
    rollbackUntil: handles.rollbackUntil,
    ...(handles.rollbackUntilSource ? { rollbackUntilSource: handles.rollbackUntilSource } : {}),
    historyExpires: handles.historyExpires,
    ...(handles.historyExpiresSource ? { historyExpiresSource: handles.historyExpiresSource } : {}),
  };
}

/** FIX-035 (OD-32): `next` of a read-mode run whose outcome marker came back without the closing marker. */
const READ_UNCONFIRMED_NEXT =
  "The script is read-only, so it may be run again as it is: the page may have been cut short before the wrapper's closing marker, " +
  "so its output is unconfirmed. If the same cut repeats, return less (aggregate, setLimit, fewer fields).";

/**
 * B-279: what to do after a failure the wrapper proved before the script's first line (`ran: "no"`):
 * nothing was written, so nothing needs checking. A syntax error or a missing name is fixed and the
 * run repeated; any other precondition is a decision that editing the script does not change.
 */
function notStartedNext(result: { precondition?: Precondition }): string {
  const { precondition } = result;
  if (!precondition) return "Fix the syntax error named in error, then run the script again: nothing ran, so nothing was written.";
  if (precondition.kind === "schema") {
    return "Fix the names in precondition.missing (suggestions say what the instance has), then run the script again: nothing ran, so nothing was written.";
  }
  return `Nothing ran: the check ${precondition.kind} refused the run before the script's first line. Do not retry it unchanged.`;
}

/**
 * B-242: the masked document of a spill as an object of the instance's store, and what the summary says of it: its name,
 * the number of parts at `limit`, and how to read one (after the run's own `next`). The object is a copy for reading
 * back in parts: a store that cannot be written is a warning, and the file stays as it is.
 */
function keepSpillObject(
  ctx: Context,
  profile: OutProfile,
  maskedText: string,
  limit: number,
  runNext: string | undefined,
): { object?: string; parts?: number; next?: string; warnings: string[] } {
  try {
    const key = spillKeyOf(ctx, profile.name);
    if (!key) return { warnings: [`the spill object of "${profile.name}" was not written: its key cannot be read or made`] };
    // Only what is read back in parts, so the same result and logs are the same object whatever the run's timing.
    const document = JSON.parse(maskedText) as { result?: unknown; returned?: boolean; logs?: unknown };
    const content = { returned: document.returned === true, result: document.result, ...(document.logs ? { logs: document.logs } : {}) };
    const object = putObject({ home: ctx.home, instance: profile.name, kind: "spill", key, maskVersion: MASK_VERSION, now: ctx.deps.now() }, content);
    const read = `ai-4-snow history show ${object} --part 1 -i ${profile.name}`;
    return {
      object,
      parts: partsOf(content, limit).length,
      next: `${runNext ? `${runNext} ` : ""}Read the document in parts: ${read} (then --part 2 and on).`,
      warnings: [],
    };
  } catch (error) {
    return { warnings: [`the spill object was not written (${(error as { code?: string }).code ?? (error as Error).message})`] };
  }
}

/**
 * Prints a run document, or spills it: above the stdout budget, or with --out, the full
 * document goes to a file and stdout gets a summary (shape, first items, path) that keeps what
 * decides the next step (B-275). A dry run's document goes the same way. The script already ran,
 * or a dry run's exit is its verdict's, so a failing spill is a warning, never the exit code.
 * `profile` says where the document may go: for a run that was sent, by what it reported too (B-959).
 */
function printRun(ctx: Context, output: RunOutput, limit: number, profile = outProfileOf(ctx, output.instance)): void {
  const verbose = Boolean(ctx.values.verbose);
  const bytes = Buffer.byteLength(render(output, { verbose }));
  if (!ctx.values.out && bytes <= limit) return print(ctx, output);
  const full = render(output, { verbose: true });
  const masked = maskedRun(output, output.host ?? "");
  const maskedText = render(masked, { verbose: true });
  const { file, warnings } = writeRunFile(ctx, profile, full, maskedText);
  if (!file) {
    output.warnings = [...(output.warnings ?? []), ...warnings];
    return print(ctx, output);
  }
  sweepSpillObjects(ctx, profile.name);
  const kept = output.ok && output.returned ? keepSpillObject(ctx, profile, maskedText, limit, output.next) : { warnings: [] };
  warnings.push(...kept.warnings);
  for (const warning of warnings) write(ctx.io.stderr, `ai-4-snow: warning: ${warning}\n`);
  const summary: RunSummaryOutput = {
    v: 1,
    command: "run",
    ok: output.ok,
    ...(output.failure ? { failure: output.failure } : {}),
    ...(output.reason ? { reason: output.reason } : {}),
    ...(output.message ? { message: output.message } : {}),
    // A failed write's instruction never stays behind in the file (B-255), nor a dry run's (B-275).
    ...((kept.next ?? output.next) ? { next: kept.next ?? output.next } : {}),
    ...(output.writesMayHaveCommitted ? { writesMayHaveCommitted: true as const } : {}),
    ...(output.stopRetrying ? { stopRetrying: true as const } : {}),
    ...(output.needsUserConfirmation === false ? { needsUserConfirmation: false as const } : {}),
    // B-275: the run's own hint stays `hint`; the spill's advice is `spillHint`.
    ...(output.cause ? { cause: output.cause } : {}),
    ...(output.hint ? { hint: output.hint } : {}),
    ...(output.excerpt !== undefined ? { excerpt: output.excerpt } : {}),
    instance: output.instance,
    ran: output.ran,
    ...(output.cancel ? { cancel: output.cancel } : {}),
    returned: output.returned,
    truncated: true,
    out: file,
    ...(kept.object ? { object: kept.object, parts: kept.parts } : {}),
    bytes: Buffer.byteLength(full),
    ...(output.returned ? { resultShape: resultShape(output.result) } : {}),
    // A dry run's file is no result to narrow: it holds the whole dry run, with the posted text when it was shown; --out
    // writes it at any budget, so no larger one prints it then.
    spillHint: output.dryRun ? dryRunSpillHint({ wrapped: output.wrapped !== undefined, out: Boolean(ctx.values.out) }) : SPILL_HINT,
    ...(output.redactions ? { redactions: output.redactions } : {}),
    ...(output.error ? { error: output.error } : {}),
    ...(output.precondition ? { precondition: output.precondition } : {}),
    ...(output.analysis ? { analysis: output.analysis } : {}),
    // The platform's line, the failure when no marker came back; its other lines (platformLog) never are, and stay in the file.
    ...(output.platformError !== undefined ? { platformError: output.platformError } : {}),
    ...(output.platformMessages ? { platformMessages: output.platformMessages } : {}),
    ...(output.warnings || warnings.length ? { warnings: [...(output.warnings ?? []), ...warnings] } : {}),
    ...(output.build ? { build: output.build } : {}),
    ...(output.live ? { live: output.live } : {}),
    ...(output.domain ? { domain: output.domain } : {}),
    ...(output.capture ? { capture: output.capture } : {}),
    ...(output.instanceTime ? { instanceTime: output.instanceTime } : {}),
    ...(output.kb ? { kb: output.kb } : {}),
    ...(output.historyId && output.reversible ? { historyId: output.historyId } : {}),
    ...(output.rollbackContext ? { rollbackContext: output.rollbackContext } : {}),
    ...(output.reversible ? { reversible: output.reversible } : {}),
    ...(output.rollbackUntil ? { rollbackUntil: output.rollbackUntil } : {}),
    ...(output.rollbackUntilSource ? { rollbackUntilSource: output.rollbackUntilSource } : {}),
    ...(output.historyExpires ? { historyExpires: output.historyExpires } : {}),
    ...(output.historyExpiresSource ? { historyExpiresSource: output.historyExpiresSource } : {}),
    // B-275: what a dry run shows the user to approve, but its `wrapped`, which only the file holds.
    ...(output.dryRun ? { dryRun: true as const } : {}),
    ...(output.mode ? { mode: output.mode } : {}),
    ...(output.target ? { target: output.target } : {}),
    ...(output.scriptHash ? { scriptHash: output.scriptHash } : {}),
    ...(output.inputHash ? { inputHash: output.inputHash } : {}),
    ...(output.approveHash ? { approveHash: output.approveHash } : {}),
    durationMs: output.durationMs,
    ...(output.host ? { host: output.host } : {}),
  };
  if (output.returned) {
    const shown = preview(output.result);
    // The preview must not undo the budget: drop it when it alone takes half.
    if (Buffer.byteLength(JSON.stringify(shown)) <= limit / 2) summary.preview = shown;
  }
  // Every kept field the full document lists in `untrusted` stays listed (render lists `analysis` as it does there), and the preview.
  const marked = markUntrusted(summary, ["preview"]);
  const listed = (output.untrusted ?? []).filter((field) => field in marked && !marked.untrusted?.includes(field));
  if (listed.length) marked.untrusted = [...(marked.untrusted ?? []), ...listed];
  // B-275 cuts only the findings: a summary still above the budget after that is printed as it is, the file holding it all.
  if (marked.analysis && Buffer.byteLength(render(marked, { verbose })) > limit) marked.analysis = namedFindings(marked.analysis);
  print(ctx, marked);
}

/**
 * B-275: an analysis whose findings keep only what names them, their rule, action and line, for a spill summary
 * that is above the budget by itself; the rest of the analysis (its knowledge object included) stays as it is.
 */
function namedFindings(analysis: Record<string, unknown>): Record<string, unknown> {
  const { findings } = analysis;
  if (!Array.isArray(findings)) return analysis;
  return { ...analysis, findings: findings.map(({ rule, action, line }: Pick<Finding, "rule" | "action" | "line">) => ({ rule, action, line })) };
}

const schemaName = (miss: SchemaMiss): string => (miss.field === undefined ? miss.table : `${miss.table}.${miss.field}`);

/**
 * B-253, B-279: the schema precondition of the wrapper's check before the first line, with the
 * knowledge's did-you-mean per missing name (`missing[].suggestions`, and in the message). Only
 * names this run asserted are kept; the check reports nothing else.
 */
function explainSchema(precondition: Precondition, verdict: Verdict): Precondition {
  if (precondition.kind !== "schema") return precondition;
  const asserted = new Set(Object.entries(verdict.schemaAssertions ?? {}).flatMap(([table, fields]) => [table, ...fields.map((field) => `${table}.${field}`)]));
  const missing = (precondition.missing ?? [])
    .filter((miss) => asserted.has(schemaName(miss)))
    .map((miss) => {
      const suggestions = verdict.schemaSuggestions?.[schemaName(miss)];
      return suggestions?.length ? { ...miss, suggestions } : miss;
    });
  const { missing: _missing, message, ...rest } = precondition;
  const hints = missing.flatMap((miss) =>
    miss.suggestions ? [`${miss.suggestions.join(" or ")}${missing.length > 1 ? ` for ${schemaName(miss)}` : ""}`] : [],
  );
  return { ...rest, message: `${message}${hints.length ? `. Did you mean ${hints.join("; ")}?` : ""}`, missing };
}

function blockedMessage(verdict: Verdict): string {
  const blocks = verdict.findings.filter((f) => f.action === "block");
  // B-019: a never finding, or one a protected instance refuses, waits for no approval.
  const never = blocks.filter((f) => f.never).length;
  const fix = blocks.filter((f) => !f.never && f.resolve === "fix").length;
  // ANALYZER-INTERNAL is a bug to report, not an approval to ask for (FIX-009); no flag sends it (FIX-112).
  // One of a javascript: value's script the never list cannot read is no failure of the analyzer (FIX-113).
  const failed = blocks.filter((f) => !f.never && analyzerFailed(f)).length;
  const unread = blocks.filter((f) => !f.never && queryBodyUnread(f)).length;
  const approve = blocks.filter((f) => !f.never && f.rule !== ANALYZER_INTERNAL && f.resolve === "approve" && f.unlock).length;
  const refused = blocks.length - never - fix - approve - failed - unread;
  const parts = [
    never ? `${never} on the never list, which no flag unlocks` : "",
    fix ? `${fix} finding(s) need a script change` : "",
    approve ? `${approve} need the user's approval` : "",
    failed ? "the analyzer failed on the script" : "",
    unread ? "the never list cannot read a javascript: value's script, which no flag sends" : "",
    refused ? `${refused} refused here whatever the flags` : "",
  ].filter(Boolean);
  return `Not sent: ${parts.join(", ") || "the analyzer refused the script"}.`;
}

/** A blocked run's history line; `refusal` is a write refused on a protected instance (B-227). */
function recordBlocked(
  ctx: Context,
  profile: InstanceProfile,
  verdict: Verdict,
  flags: Record<string, unknown>,
  sent: Sent,
  attempt?: Attempt,
  refusal?: { failure: string; message: string },
): void {
  if (ctx.values["no-history"]) return;
  const key = journalKeyOf(ctx, profile);
  historyWrite(ctx, profile, () => ({
    v: HISTORY_VERSION,
    kind: "blocked",
    id: newRunId(),
    at: new Date(ctx.deps.now()).toISOString(),
    command: "run",
    instance: profile.name,
    decision: "blocked",
    failure: refusal?.failure ?? "blocked",
    message: refusal?.message ?? blockedMessage(verdict),
    flags: journalFlags(flags, key, sent.contents),
    ...(key ? { scriptHmac: keyedFingerprint(key, sent.script) } : {}),
    analysis: {
      engine: verdict.engine,
      decision: verdict.decision,
      findings: verdict.findings.map((f) => ({ rule: f.rule, action: f.action, line: f.line })),
      ...(verdict.suppressed.length ? { suppressions: verdict.suppressed } : {}),
      ...(attempt ? { attempt: attempt.attempt } : {}),
    },
  }));
}

/** Counts a blocked attempt; the guard is advice, so a state-file failure only drops it. */
function blockedAttempt(ctx: Context, profile: InstanceProfile, verdict: Verdict): Attempt | undefined {
  try {
    return recordBlockedAttempt(ctx.home, attemptKey(profile.name, ctx.args[0]), verdict.scriptHash, ctx.deps.now());
  } catch {
    return undefined;
  }
}

/**
 * §8.2: a repeat says so; the third blocked attempt in 15 minutes replaces `next` with STOP. A
 * never-list block keeps its `next` after the STOP: it says that no flag unlocks it (B-019).
 */
function attemptNext(verdict: Verdict, attempt: Attempt | undefined): string {
  const next = verdict.next ?? "";
  if (attempt?.stopRetrying) {
    const rules = [...new Set(verdict.findings.filter((f) => f.action === "block").map((f) => f.rule))].join(", ");
    const stop = `STOP: the analyzer blocked ${attempt.attempt} attempts in a row (rules: ${rules}). Do not retry; report the findings to the user and ask how to proceed.`;
    return verdict.neverBlocked && next ? `${stop} ${next}` : stop;
  }
  return attempt?.repeat ? `The script is unchanged since the last blocked attempt. ${next}` : next;
}

/** The run's `target`; on a protected instance whose ticket the profile waived, with the waiver (B-227). */
function runTarget(
  ctx: Context,
  profile: InstanceProfile,
  target: Target,
  verdict: Verdict,
  rollback: boolean,
  waiver?: string,
): NonNullable<RunOutput["target"]> {
  return {
    host: new URL(profile.baseUrl).host,
    scope: target.scope,
    es: verdict.target.es,
    protected: profile.protected,
    ...classFields(classStateOf(ctx, profile)),
    production: productionView(ctx.home, profile.name, new URL(profile.baseUrl).host),
    rollback,
    ...(waiver ? { ticketWaiver: waiver } : {}),
  };
}

/**
 * What `run --dry-run` prints: the target, the mode, the verdict, the script's hash, the run's input hash and
 * `wrapped`, the posted form that hash binds: the POST's text with a fixed nonce and run id (B-017). B-931's
 * approveFields, spread after it, adds approveHash and drops `wrapped` unless --show-wrapped or --verbose asks for it;
 * for a script the never list or a story frame blocks it drops the input hash and adds no approveHash (B-019, B-967: no
 * approval unlocks it).
 * B-275: printRun prints it, so the whole document (B-249's file fingerprints too, once they join it) counts toward the
 * stdout budget and spills with it; `refusal` is the run's refusal of this verdict, whose code is the dry run's exit.
 */
function dryRunOutput(
  ctx: Context,
  profile: InstanceProfile,
  script: Script,
  verdict: Verdict,
  target: Target,
  options: { rollback: boolean; waiver?: string; warnings?: readonly string[]; inputHash: string; wrapped: string },
): { output: RunOutput; refusal?: ProtectedError | BlockedError } {
  const analysis = analysisOutput(verdict, target, script);
  const refusal = dryRunRefusal(profile, verdict, analysis);
  const next = refusal ? (refusal.details.next as string) : verdict.next;
  const output: RunOutput = {
    v: 1,
    command: "run",
    // B-275: ok follows the verdict as the run's exit does: a script the run would refuse makes the dry run fail with the
    // run's failure, message and next (exit 3), though it posts nothing and writes no journal line either way.
    ok: !refusal,
    ...(refusal ? { failure: refusal.failure, message: refusal.message } : {}),
    ...(refusal?.details.needsUserConfirmation === false ? { needsUserConfirmation: false as const } : {}),
    instance: profile.name,
    ran: "no",
    returned: false,
    dryRun: true,
    mode: verdict.mode,
    target: runTarget(ctx, profile, target, verdict, options.rollback, options.waiver),
    scriptHash: verdict.scriptHash,
    inputHash: options.inputHash,
    wrapped: options.wrapped,
    analysis,
    ...(next ? { next } : {}),
    logs: [],
    ...(options.warnings?.length ? { warnings: [...options.warnings] } : {}),
    durationMs: 0,
  };
  return { output, ...(refusal ? { refusal } : {}) };
}

/**
 * B-275: the run's refusal, after its dry-run branch, of what the verdict and the profile decide alone, built as the run
 * builds it but without its side effects (no blocked journal line, no attempt counted): a write the protected instance
 * refuses (B-227), then the analyzer's block. The protected confirmation the run asks for next is not one: the dry run
 * judges like check, with the confirmation later, and is what the user confirms (OD-30 U16, OD-47 Q4).
 */
function dryRunRefusal(profile: InstanceProfile, verdict: Verdict, analysis: Record<string, unknown>): ProtectedError | BlockedError | undefined {
  if (verdict.writeRefused) {
    const what = verdict.refused.length ? `the script has ${verdict.refused.join(", ")}` : "a write was asked for";
    return new ProtectedError(profile.name, `Not sent: the protected instance "${profile.name}" is read-only (${what}).`, {
      next: verdict.next ?? readOnlyNext(verdict.refused),
      analysis,
    });
  }
  if (verdict.decision !== "block") return undefined;
  return new BlockedError(blockedMessage(verdict), { instance: profile.name, next: attemptNext(verdict, undefined), analysis });
}

export const handler: Handler = async (ctx) => {
  const { values } = ctx;
  requireReason(ctx);
  const profile = selectInstance(ctx);
  refuseMandate(ctx, profile, "run");
  if (values.scope && values.scope !== "global") refuseScoped(ctx, profile);
  ctx.frame = await runFrame(ctx);
  refuseOnProtected(ctx, profile.protected);
  refuseWriteModeFlags(values);
  refuseInsecureTransport(ctx, profile);
  requireTicket(ctx, profile);
  const { waiver } = ticketOf(ctx, profile);
  const policyFlags = policyFlagsOf(ctx);
  // --write always records data changes for rollback (ARCH-13, SEC-R-24; --no-rollback with it is refused above,
  // B-024); without --write only --rollback does.
  const rollback = values.write ? !values["no-rollback"] : Boolean(values.rollback);
  const flags = {
    rollback,
    raw: Boolean(values.raw),
    scope: values.scope ?? "global",
    allowProtected: Boolean(values["allow-protected"]),
    write: policyFlags.write,
    allow: policyFlags.allow,
    force: policyFlags.force,
    ...(policyFlags.allowHeavy ? { allowHeavy: true } : {}),
    ...(values.timeout ? { timeout: values.timeout } : {}),
  };
  const timeoutSec = timeoutSeconds(values);
  const kb = values.kb === undefined ? undefined : checkKb(ctx, profile, values.kb);
  const stdoutLimit = maxStdout(ctx);
  outTarget(ctx, outProfileOf(ctx, profile.name));
  const resultLimit = maxResult(ctx);
  const input = await readScript(ctx.args[0], ctx.io, fileGuard(ctx));
  const script = input.text;
  if (values.file?.length && values.raw) throw new UsageError("--file needs the wrapper (A4S.params); drop --raw");
  const fileParams = values.file?.length ? readParamFiles(values.file, fileGuard(ctx)) : undefined;
  if (fileParams) Object.assign(flags, { files: fileParams.files });
  // B-021: a --file with hidden characters runs, with one warning per parameter.
  const fileWarnings = fileParams?.warnings ?? [];
  const options = {
    ...(values.scope ? { scope: values.scope } : {}),
    rollback,
    raw: Boolean(values.raw),
    timeoutMs: timeoutSec * 1000,
    ...(fileParams ? { params: fileParams.params } : {}),
  };
  // FIX-033: resolved once; every step below that reads or names the knowledge takes this build.
  const resolved = resolveOnce(ctx, profile.name, kb);
  const { known } = resolved;
  const notices = [...resolved.warnings];
  // B-330: in every document of the run, the dry run's and the approval's refusal too.
  if (kb?.changed !== undefined) notices.push(replacedWarning(profile.name, kb.check.checked, kb.build.id, kb.changed));
  const host = new URL(profile.baseUrl).host;
  const target = judgeTarget(ctx, profile.name, host, resolved);
  const usable = analyzerKnowledge(ctx, profile.name, host, known, notices);
  // FIX-318: knowledge that was built and cannot be used is unread, not absent.
  const unread = unreadKnowledge(ctx, profile.name, host, resolved, usable !== undefined);
  const verdict = judgeWith(usable, { ...resolved, write: policyFlags.write }, (schemaKnowledge) =>
    judgeScript(script, {
      target,
      raw: Boolean(values.raw),
      rollback,
      flags: policyFlags,
      // A dry run judges like check (OD-30, U16): the missing confirmation is no block there.
      // OD-47 (Q5): a query part built at run time warns on a confidential profile too (FIX-156).
      context: {
        protected: profile.protected,
        ...(profile.protected && values["dry-run"] ? { confirmationLater: true } : {}),
        ...(kbClass(ctx, profile.name).dataClass === "confidential" ? { confidential: true } : {}),
        // Tests only, until B-948's guard reads the open frame (FIX-179); any value but undefined is a frame, as the policy has it.
        ...(ctx.deps.frameContext !== undefined ? { frame: ctx.deps.frameContext } : {}),
      },
      ...(schemaKnowledge ? { knowledge: schemaKnowledge } : {}),
      ...(profile.perfAllow ? { perfAllow: profile.perfAllow } : {}),
      ...(unread ? { unread } : {}),
      ...(fileParams ? { files: fileParams.params } : {}),
      includeInfo: Boolean(values.verbose),
    }),
  );
  if (verdict.decision === "usage") throw new UsageError(verdict.usage.join("; "));
  // B-255: write mode is --write, or a W/X write the analyzer found; a failed or unknown run in it is never re-run as it is.
  // judgeScript judges a table check by the same predicate (FIX-123).
  const writeMode = inWriteMode(policyFlags.write, verdict.mode);
  refuseWriteModeFlags(values, verdict);
  // B-273: the rules the policy let through: in the trailer of every POST and in the journal line's flags.
  const trail = policyTrail(verdict);
  if (trail) Object.assign(flags, { policy: trail });
  // A protected instance gets the read-only wrapper, without A4S's write helpers (B-227); the dry run shows it too.
  // B-034: in write mode, before() checks the literal write targets against the never list.
  const hooks = runHooks(verdict, { maxResult: resultLimit, protected: profile.protected, write: writeMode });
  // B-017: the run's canonical input (input.v0) from the one read of the script and of every
  // --file above, with the text the POST carries (a fixed nonce and run id); the dry run prints
  // that text and the hash, and the started line keeps the hash.
  const live = readLive(knowledgeDir(profile.name, ctx.home));
  const posted = postedScript(
    script,
    POSTED_NONCE,
    { ...options, hooks, trailer: attributionTrailer(attributionOf(ctx, profile, "run", POSTED_RUN_ID, trail)) },
    profile.protected,
  );
  const record = inputRecord({
    script,
    posted,
    files: fileParams?.files ?? [],
    flags: {
      ...policyFlags,
      rollback,
      raw: Boolean(values.raw),
      timeoutMs: options.timeoutMs,
      maxResult: resultLimit,
      scope: target.scope,
      reason: sanitiseReason(values.reason ?? ""),
      ticket: ticketOf(ctx, profile).ticket ?? (waiver ? "waived" : undefined),
    },
    instance: {
      host,
      user: profile.user,
      protected: profile.protected,
      ...(live?.host === host.toLowerCase() ? { instanceId: live.instanceId } : {}),
    },
    sysScope: options.scope ?? "global",
    versions: { cli: packageVersion(), analyzer: verdict.engine },
  });
  const inputHash = hashOfInput(record);
  // What the journal fingerprints of this run (B-239): the script as sent, B-017's input and each --file's bytes.
  const sent: Sent = { script, input: record, ...(fileParams ? { contents: fileParams.contents } : {}) };
  // B-931's gate and fields get the bytes about to be sent (B-017's input), before anything is printed or sent,
  // and of the profile its name and protection only, never its credentials; with --kb, whether it is the current build, and
  // B-021's --file warnings and FIX-033's of the knowledge, which its refusal carries.
  const approvalProfile = { name: profile.name, protected: profile.protected };
  const approvalWith = { ...(kb ? { kb: kb.check } : {}), ...(fileWarnings.length || notices.length ? { warnings: [...fileWarnings, ...notices] } : {}) };
  const approval: ApproveInput = { command: "run", values, script, verdict, profile: approvalProfile, input: { hash: inputHash, record }, ...approvalWith };
  ctx.deps.observeApproval?.(structuredClone(approval));
  // FIX-139: a raw script has no wrapper to read the production property, so it goes only where the last wrapped run read `false`.
  const rawRefusal = values.raw && !values["dry-run"] ? rawProductionRefusal(live, host, profile.name) : undefined;
  if (rawRefusal) throw rawRefusal;
  approveGate(approval);
  if (values["dry-run"]) {
    // B-275: through the run's stdout budget and --out; it exits as the run would for this verdict, posting nothing.
    const { output: dry, refusal } = dryRunOutput(ctx, profile, input, verdict, target, {
      rollback,
      ...(waiver ? { waiver } : {}),
      warnings: [...fileWarnings, ...notices, ...ctx.classWarnings],
      inputHash,
      wrapped: posted,
    });
    const shown: RunOutput = { ...dry, ...approveFields(approval), ...(kb ? { kb: kbField(kb) } : {}) };
    printRun(ctx, kbQuotes(shown.kb) ? markUntrusted(shown, ["kb"]) : shown, stdoutLimit);
    if (!refusal) return EXIT.ok;
    write(ctx.io.stderr, `ai-4-snow: ${refusal.failure}: ${refusal.message}\n`);
    return refusal.exit;
  }
  // OD-11 (B-227): a protected instance is read-only. No flag unlocks a write, so the user is
  // never asked to confirm one: refused before the confirmation, and not an attempt to retry.
  if (verdict.writeRefused) {
    const what = verdict.refused.length ? `the script has ${verdict.refused.join(", ")}` : "a write was asked for";
    const message = `Not sent: the protected instance "${profile.name}" is read-only (${what}).`;
    recordBlocked(ctx, profile, verdict, flags, sent, undefined, { failure: "protected", message });
    throw new ProtectedError(profile.name, message, {
      next: verdict.next ?? readOnlyNext(verdict.refused),
      analysis: analysisOutput(verdict, target, input),
    });
  }
  if (verdict.decision === "block") {
    const attempt = blockedAttempt(ctx, profile, verdict);
    recordBlocked(ctx, profile, verdict, flags, sent, attempt);
    throw new BlockedError(blockedMessage(verdict), {
      instance: profile.name,
      next: attemptNext(verdict, attempt),
      analysis: analysisOutput(verdict, target, input),
      ...(attempt ? { attempt } : {}),
    });
  }
  // The user confirms the script that will run: after the analyzer, before anything is sent.
  // A dry run sends nothing, so it needs no confirmation.
  guardAndRecord(ctx, profile, "run", "this read-only script may run on", flags, true, sent);
  try {
    resetAttempts(ctx.home, attemptKey(profile.name, ctx.args[0]), ctx.deps.now());
  } catch {
    // The guard is advice; the run goes on.
  }
  warnNoDiscover(ctx);
  // With --kb, checkKb found a build: the knowledge is not missing.
  const knowledge = kb ? undefined : knowledgeReport(profile, known?.meta);
  // Write-ahead: the started line exists before anything is sent (SEC-R-05); on a protected
  // instance (OD-11, B-227), and in write mode on any profile (B-024: written and flushed under
  // the journal's lock), the run stops when it cannot be written. sendRun writes it once the
  // run's flight is held (B-023: the lock, the markers read, a write's marker on disk) and before
  // the sign-in, so a refused flight writes no started line, and a line that cannot be written
  // lands the flight as not sent, its marker removed. B-020: the run's nonce is made before it,
  // and the line keeps the nonce's tag, which the trailer of the POST carries; --raw posts no
  // wrapper, so it has neither.
  rememberClass(ctx, profile);
  const runId = newRunId();
  const nonce = values.raw ? undefined : newNonce();
  const tag = nonce === undefined ? undefined : nonceTag(nonce);
  const historyWarnings: string[] = [];
  let ahead: ReturnType<typeof journalAhead> | undefined;
  const shownTarget = waiver ? { target: runTarget(ctx, profile, target, verdict, rollback, waiver) } : {};
  const trailer = attributionTrailer(attributionOf(ctx, profile, "run", runId, trail));
  // B-959: what a record that goes during the run held; the run's document never follows a lower class than this one.
  const atStart = classStateOf(ctx, profile);
  // FIX-195: the run reads the production flag after this time; live.json keeps the newest read. A clock that
  // fails here fails where the run's own records need it, not before the request.
  let sentAt: number | undefined;
  try {
    sentAt = ctx.deps.now();
  } catch {
    sentAt = undefined;
  }
  // One set of options for the POST and for the hash of its text. A write always has a nonce: --raw is refused in write mode.
  const wrapped = { ...options, hooks, trailer };
  const journaled = writeMode && nonce ? { ...sent, posted: postedScript(script, nonce, wrapped, profile.protected) } : sent;
  const result = await sendRun(
    profile,
    script,
    {
      ...wrapped,
      ...(nonce ? { nonce } : {}),
      fetchImpl: ctx.deps.fetchImpl,
      ...(ctx.deps.signal ? { signal: ctx.deps.signal } : {}),
      ...authBackoff(ctx),
      // B-028: after a write run that came back with a history id, one generated read-only script in the same session.
      ...(writeMode
        ? {
            followUp: (first: { historyId?: string }) =>
              isSysId(first.historyId)
                ? { script: followUpScript(first.historyId), trailer: attributionTrailer(attributionOf(ctx, profile, "run", runId, trail), "rollback") }
                : undefined,
          }
        : {}),
    },
    {
      command: "run",
      id: runId,
      writeMode,
      stderr: ctx.io.stderr,
      ahead: () => {
        ahead = journalAhead(ctx, profile, () => startedLine(ctx, profile, "run", runId, flags, journaled, tag, historyWarnings), writeMode, historyWarnings);
        return ahead.failure;
      },
    },
  );
  if (ahead?.failure) {
    const refused: RunOutput = {
      v: 1,
      command: "run",
      ok: false,
      failure: "io",
      message: ahead.failure.message,
      io: ahead.failure.io,
      instance: profile.name,
      ran: "no",
      returned: false,
      logs: [],
      ...shownTarget,
      durationMs: 0,
      host: new URL(profile.baseUrl).host,
      // What landing the flight reported: a taken-over lock, or a marker that could not be removed.
      ...(result.warnings?.length ? { warnings: result.warnings } : {}),
    };
    print(ctx, refused);
    return outcome(ctx, refused);
  }
  const historyFile = ahead?.file;
  if (result.precondition) result.precondition = explainSchema(result.precondition, verdict);
  // Secret redaction (B-216): stdout and spill files unless the user allowed secrets for
  // this run; history always. It never changes the outcome.
  const returned = result.result !== undefined;
  const redacted = redactRun(
    {
      returned,
      result: result.result,
      logs: result.logs,
      platformLog: result.platformLog,
      platformError: result.platformError,
      error: result.error,
      platformMessages: result.platformMessages,
      capture: result.capture,
      capped: result.capped,
    },
    { host: new URL(profile.baseUrl).host },
  );
  const showSecrets = secretsAllowed(policyFlags.allow, profile.protected);
  // B-959: the script ran (or may have), so from here on what fails on this machine is a warning, never the outcome.
  const local: { warnings?: string[] } = {};
  let domain: DomainRef | undefined;
  afterRun(ctx, local, "session domain not named", () => {
    domain = runDomain(ctx, profile.name, known, result);
  });
  const { capped, rollbackLink, followUp, unconfirmed, production: observedProduction, smtp, policy: _policy, ...answer } = result;
  const handles =
    writeMode && result.historyId && result.ran !== "no"
      ? resolveHandles({
          historyId: result.historyId,
          ...(rollbackLink ? { headerContext: rollbackLink } : {}),
          requested: rollback,
          ...(followUp ? { followUp } : {}),
          at: ctx.deps.now(),
        })
      : undefined;
  // The row's context, not the page's link, is the run's (B-028).
  if (handles) delete answer.rollbackContext;
  const undo: RollbackHandles = handles ?? {
    ...(result.historyId ? { historyId: result.historyId } : {}),
    reversible: "unknown",
    rollbackUntil: "unknown",
  };
  // B-255: a failed run in write mode (--write, or the analyzer found a W/X write) may have
  // committed writes before it failed; it must never be re-run as it is (writeMode, above).
  // B-279: only after the script started; a failure proven before its first line wrote nothing.
  const writeFailed = result.failure === "script" && writeMode && result.ran === "yes";
  // B-232: nor may a run in write mode whose outcome is unknown (exit 4).
  const writeUnknown = result.ran === "unknown" && writeMode;
  const output: RunOutput = {
    v: 1,
    command: "run",
    ...answer,
    ...(capped ? { resultCapped: { ...(showSecrets ? capped : (redacted.capped ?? capped)), limit: resultLimit } } : {}),
    ...(showSecrets
      ? {}
      : {
          ...(returned ? { result: redacted.result } : {}),
          logs: redacted.logs,
          ...(redacted.platformLog ? { platformLog: redacted.platformLog } : {}),
          ...(redacted.platformError !== undefined ? { platformError: redacted.platformError } : {}),
          ...(redacted.error ? { error: redacted.error } : {}),
          ...(redacted.platformMessages ? { platformMessages: redacted.platformMessages } : {}),
          ...(redacted.capture ? { capture: redacted.capture } : {}),
          ...(redacted.redactions ? { redactions: redacted.redactions } : {}),
        }),
    ...(writeFailed ? { writesMayHaveCommitted: true as const, next: writeFailureNext(undo) } : {}),
    ...(writeUnknown ? { next: writeUnknownNext(undo) } : {}),
    // FIX-035: in read mode the page that was cut short after its outcome marker may be run again.
    ...(unconfirmed && !writeMode ? { next: READ_UNCONFIRMED_NEXT } : {}),
    ...(result.ran === "no" && (result.failure === "precondition" || result.error?.kind === "compile")
      ? {
          next: notStartedNext(result),
          ...(result.precondition ? { needsUserConfirmation: false as const } : {}),
          ...(result.precondition && result.precondition.kind !== "schema" ? { stopRetrying: true as const } : {}),
        }
      : {}),
    ...(handles ? handleFields(handles) : {}),
    ...(domain ? { domain } : {}),
    returned,
    ...(knowledge ? { knowledge } : {}),
    ...(kb ? { kb: kbField(kb) } : {}),
    ...(verdict.findings.length || verdict.schemaAssertions ? { analysis: analysisOutput(verdict, target, input) } : {}),
    ...shownTarget,
    host: new URL(profile.baseUrl).host,
  };
  if (fileWarnings.length || notices.length) output.warnings = [...fileWarnings, ...notices, ...(output.warnings ?? [])];
  if (handles?.warnings.length) output.warnings = [...(output.warnings ?? []), ...handles.warnings];
  if (capped) {
    output.warnings = [
      ...(output.warnings ?? []),
      `the result's JSON (${capped.chars} characters) is above the --max-result cap of ${resultLimit / 1024} KB and stayed on the instance; resultCapped.shape shows what it held. ` +
        "Return less (aggregate, setLimit, fewer fields), or rerun with a larger --max-result only if the script is read-only: a rerun repeats its writes",
    ];
  }
  addClassWarnings(ctx, output);
  if (local.warnings) output.warnings = [...(output.warnings ?? []), ...local.warnings];
  afterRun(ctx, output, `the profile "${profile.name}" could not be read after the run, so its class counts as confidential`, () => {
    const inForce = classStateOf(ctx, profile);
    const fromClass = [...inForce.warnings, ...recordWarnings(inForce.policy)];
    if (fromClass.length) output.warnings = [...(output.warnings ?? []), ...fromClass];
  });
  const fromKnowledge = knowledgeWarnings(profile, kb, known?.meta, result);
  if (fromKnowledge.length) output.warnings = [...(output.warnings ?? []), ...fromKnowledge];
  afterRun(ctx, output, "the access to the profiles was not checked", () => {
    const exposed = permissionWarnings([profile.name], ctx.deps.env, ctx.deps.platform);
    if (exposed.length) output.warnings = [...exposed, ...(output.warnings ?? [])];
  });
  const ignoredResults = historyResultsWarning(ctx.deps.env);
  if (ignoredResults) output.warnings = [...(output.warnings ?? []), ignoredResults];
  if (historyWarnings.length) output.warnings = [...(output.warnings ?? []), ...historyWarnings];
  afterRun(ctx, output, "knowledge marker not written", () => markLive(ctx, profile, kb, known, result, output, sentAt));
  afterRun(ctx, output, "capability record not voided", () => voidStaleCapability(ctx, profile, result));
  // B-025: a result is fingerprinted only under a key whose stores are this instance's own; a run that
  // never reached the instance (ran no) has no result, and binds nothing.
  let ownStores = false;
  let staleIdentity = false;
  if (result.ran !== "no")
    afterRun(ctx, output, "identity record not written", () => {
      ownStores = checkStoreIdentity(ctx, profile, result.live?.instanceId, output, false, () => {
        staleIdentity = true;
      });
    });
  // B-271: an identity or a production flag other than the confirmed one raises the class, until a person confirms it again.
  const reported = { ...result.live, production: observedProduction };
  // FIX-263: a production refusal proves the flag though nothing ran (B-268), so the class record takes it with the
  // identity the refusal reported, as from a run: without those marks another instance's later `false` could end the floor.
  const refusedAsProduction = result.ran === "no" && observedProduction === "true";
  let observed = result.ran === "no" && !refusedAsProduction;
  if (!observed)
    afterRun(ctx, output, "class record not written", () => {
      const raised = observeRun(profile.name, host, reported, ctx.deps.env, { dataDir: ctx.home, now: ctx.deps.now });
      if (raised.length) output.warnings = [...(output.warnings ?? []), ...raised];
      observed = true;
    });
  // B-959: the document follows what the run reported too, also when no record took it.
  const { profile: documentProfile, warning: unrecorded } = ranProfile(outProfileOf(ctx, profile.name), {
    before: atStart.policy,
    unheld: unheldFloors(ctx.home, profile.name, host, reported, atStart.record?.marks),
    observed,
    raised: atStart.policy.dataClass !== "confidential" && reportedFloors(atStart.record, atStart.record?.marks, host, reported).length > 0,
  });
  if (unrecorded) output.warnings = [...(output.warnings ?? []), unrecorded];
  // FIX-158: what the run read, over what the target said before it; a run that read nothing (--raw, a lost marker) leaves the record's.
  if (result.ran !== "no") refreshProduction(ctx, profile, output, observedProduction ?? (result.ran === "yes" && !values.raw ? "unknown" : undefined));
  else if (refusedAsProduction) refreshProduction(ctx, profile, output, "true");
  if (writeMode && result.ran !== "no") {
    // The document's class: confidential at the start, after the run, or by what the run reported and no record holds.
    const mail = smtpWriteWarning({ dataClass: documentProfile.policy.dataClass, role: atStart.role }, smtp);
    if (mail) output.warnings = [...(output.warnings ?? []), mail];
  }
  if (!values["no-history"] && historyFile) {
    afterRun(ctx, output, "history not written", () => {
      const sweepWarnings: string[] = [];
      output.historyFile = appendHistory(
        profile.name,
        {
          v: HISTORY_VERSION,
          kind: "finished",
          id: runId,
          at: new Date(ctx.deps.now()).toISOString(),
          outcome: {
            ok: result.ok,
            ...(result.failure ? { failure: result.failure } : {}),
            ran: result.ran,
            ...(result.cancel ? { cancel: result.cancel } : {}),
            ...(result.message ? { message: result.message } : {}),
          },
          result: recordResult(
            returned,
            redacted.result,
            returned && ownStores
              ? deriveKey("history", storeKey(profile), { configDir: pathsFor(ctx.deps.env, ctx.deps.platform).configDir, dataDir: ctx.home })
              : undefined,
          ),
          durationMs: result.durationMs,
          ...(result.historyId ? { historyId: result.historyId } : {}),
          ...(handles ? handleFields(handles) : {}),
          // FIX-161: a run whose identity check failed says so, with the instance_id it reported: its fingerprints read unknown.
          ...(staleIdentity
            ? { staleIdentity: { ...(instanceIdOf(result.live?.instanceId) ? { instanceId: instanceIdOf(result.live?.instanceId) } : {}) } }
            : {}),
          // B-350: the line keeps the instance's times, never the skew (the local clock's, of this one answer).
          ...(result.instanceTime && (result.instanceTime.t0 || result.instanceTime.t1)
            ? {
                instanceTime: {
                  ...(result.instanceTime.t0 ? { t0: result.instanceTime.t0 } : {}),
                  ...(result.instanceTime.t1 ? { t1: result.instanceTime.t1 } : {}),
                },
              }
            : {}),
        },
        ctx.home,
        historyOptions(ctx, sweepWarnings),
      );
      if (sweepWarnings.length) output.warnings = [...(output.warnings ?? []), ...sweepWarnings];
    });
  }
  // B-023: a run its flight refused (busy, unresolved, or io: nothing of its script went out) has no
  // result to spill, so it is printed whole, as B-227's io refusal is, and --out drops none of its fields.
  if (result.failure === "busy" || result.failure === "unresolved" || result.failure === "io") print(ctx, markRun(output));
  else printRun(ctx, markRun(output), stdoutLimit, documentProfile);
  return outcome(ctx, result);
};
