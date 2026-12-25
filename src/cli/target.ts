// Which instance a command works on, and the gates before its first request: protection, tickets, reasons, transport,
// the authorisation record and the data class.
import { loadInstance, pathsFor, resolveInstanceName, type InstanceProfile } from "../config.js";
import { classFields, type ClassSteps } from "../flags/add.js";
import { mandateRefusal } from "../flags/mandate.js";
import { outProfile, type OutProfile } from "../flags/out.js";
import { historyOptions, historyWrite } from "../flags/write-ahead.js";
import { type CliError, ConfigError, ProtectedError, UsageError } from "../errors.js";
import { appendHistory, HISTORY_VERSION, newRunId, type HistoryCommand } from "../history.js";
import type { WaivedTarget } from "../output.js";
import { protectedTransportProblem } from "../http.js";
import { hasReasonText, sanitiseReason, type Attribution, type PolicyTrail } from "../protocol.js";
import { productionView } from "../production-view.js";
import { packageVersion } from "../version.js";
import { classStateOf, type Context } from "./context.js";

function truthyEnv(value: string | undefined): boolean {
  return Boolean(value) && !/^(0|false|no)$/i.test(value ?? "");
}

/**
 * Protected instances (the default for new profiles) refuse with exit 3 before any request.
 * The message steers to the user and never names the bypass flag; in CI it is refused
 * outright (R-24). An accident guard, not a security boundary (B-226 hardens it). With `ticket`
 * (a command that needs one there, OD-11) and no waiver in the profile, the message asks for the
 * ticket in the same turn as the confirmation.
 */
export function guardProtected(ctx: Context, profile: InstanceProfile, action: string, ticket = false): void {
  if (!profile.protected) return;
  const { env } = ctx.deps;
  if (!ctx.values["allow-protected"]) {
    const askTicket = ticket && !profile.ticketWaiver ? ", and for the ticket (change or incident) it belongs to" : "";
    throw new ProtectedError(
      profile.name,
      `Instance "${profile.name}" is protected. Ask the user to confirm in chat that ${action} ${profile.name}${askTicket}. Do not add flags because of this message.`,
    );
  }
  if (truthyEnv(env.CI) || truthyEnv(env.GITHUB_ACTIONS)) {
    throw new ProtectedError(
      profile.name,
      `Instance "${profile.name}" is protected, and nothing is sent to a protected instance from CI or another automated environment.`,
    );
  }
}

/** The auth backoff's state folder, clock and bypass (B-108). */
export function authBackoff(ctx: Context): { home: string; now: () => number; retryAuth: boolean } {
  return { home: ctx.home, now: ctx.deps.now, retryAuth: Boolean(ctx.values["retry-auth"]) };
}

export function selectInstance(ctx: Context): InstanceProfile {
  return loadInstance(resolveInstanceName(ctx.values.instance, ctx.deps.env), ctx.deps.env);
}

/**
 * B-230: every command that reaches the instance calls it before its first request and its `started` line. An expired
 * authorisation record refuses each, and `discover` needs a valid one on `confidential` (exit 3, journaled as `blocked`).
 */
export function refuseMandate(ctx: Context, profile: InstanceProfile, command: HistoryCommand): void {
  const error = mandateRefusal(classStateOf(ctx, profile).policy, profile.name, command);
  if (!error) return;
  if (!ctx.values["no-history"] && !ctx.values["dry-run"]) journalPolicyRefusal(ctx, profile, command, error, {});
  throw error;
}

/** The `blocked` line of a command the data policy refused, as a protected refusal has one. */
export function journalPolicyRefusal(ctx: Context, profile: InstanceProfile, command: HistoryCommand, error: CliError, flags: Record<string, unknown>): void {
  historyWrite(ctx, profile, () => ({
    v: HISTORY_VERSION,
    kind: "blocked",
    id: newRunId(),
    at: new Date(ctx.deps.now()).toISOString(),
    command,
    instance: profile.name,
    decision: "blocked",
    failure: error.failure,
    message: error.message,
    flags: { allowProtected: Boolean(ctx.values["allow-protected"]), ...flags },
  }));
}

/**
 * OD-11 (B-227): on a protected instance every run is journaled before it is sent, goes through
 * the wrapper and keeps the load guard. These flags would skip one of them: exit 64 before
 * anything is read or sent. The message names only the flags given.
 */
export function refuseOnProtected(ctx: Context, isProtected: boolean): void {
  if (!isProtected) return;
  const given = (["no-history", "raw", "allow-heavy"] as const).filter((flag) => ctx.values[flag]).map((flag) => `--${flag}`);
  if (!given.length) return;
  throw new UsageError(
    `${given.join(" and ")} ${given.length > 1 ? "are" : "is"} refused on a protected instance: every run there is journaled, wrapped and load-guarded. Drop ${given.length > 1 ? "them" : "it"}.`,
  );
}

/**
 * The ticket of a command that posts to the instance (OD-11, B-227): `--ticket`, else, on a
 * protected instance, the profile's SN_TICKET_WAIVER, which a person wrote (`waiver`).
 */
export function ticketOf(ctx: Context, profile: InstanceProfile): { ticket?: string; waiver?: string } {
  const ticket = sanitiseReason(ctx.values.ticket ?? "");
  if (ticket) return { ticket };
  return profile.protected && profile.ticketWaiver ? { waiver: profile.ticketWaiver } : {};
}

/**
 * OD-11 (B-227): a confirmed command on a protected instance needs a ticket (or the profile's
 * waiver), checked before anything is read or sent; the message names only --ticket. A given
 * `--ticket` must be ticket IDs on every profile (`checkTicket`).
 */
export function requireTicket(ctx: Context, profile: InstanceProfile): void {
  if (ctx.values.ticket !== undefined) checkTicket(ctx.values.ticket);
  const { ticket, waiver } = ticketOf(ctx, profile);
  if (profile.protected && ctx.values["allow-protected"] && !ticket && !waiver) {
    throw new UsageError(
      'a confirmed run on a protected instance needs --ticket "<the change or incident the user named>"',
      "ask the user for it in the same message as the confirmation; never invent one",
    );
  }
}

/** One ticket ID (the lead's decision on OD-30): an ASCII letter or digit, then letters, digits and `. _ : # / -`. */
const TICKET_ID = /^[A-Za-z0-9][A-Za-z0-9._:#/-]*$/;
const TICKET_MAX = 120;
const TICKET_HINT = "a ticket ID such as CHG0012345; ask the user for it";

/**
 * Ticket IDs that only stand in for one (OD-30), compared case-insensitively on their letters
 * and digits (`N/A.` is `na`, `to-do` is `todo`); only x's or only zeros are placeholders too.
 */
const PLACEHOLDER_IDS: ReadonlySet<string> = new Set(
  (
    "na none nil null nothing no not tbd tba tbc todo test testing tmp temp pending unknown dummy placeholder " +
    "sample example missing empty blank undefined ticket tickets change incident chg inc id ref number waiver " +
    "noticket notickets notapplicable notavailable notprovided notrequired notneeded noneprovided noneneeded " +
    "readonly read user userconfirmed confirmed ask askuser asked later"
  ).split(" "),
);

/** A `--ticket` as checkTicket reads it: after NFKC, without invisible characters, trimmed. */
const ticketValue = (raw: string): string =>
  raw
    .normalize("NFKC")
    .replace(/\p{Cf}+/gu, "")
    .trim();

/**
 * The ticket IDs of a `--ticket` as checkTicket reads them: its value split on commas, each ID
 * trimmed; none when only whitespace is left. The guard shim (tools/guard/, B-142) reads them so
 * too, so a character that NFKC folds into a comma separates two IDs there as it does here.
 */
export function ticketIds(raw: string): string[] {
  const value = ticketValue(raw);
  return value ? value.split(",").map((id) => id.trim()) : [];
}

/**
 * A `--ticket` is one or more ticket IDs separated by commas (OD-30; the lead's decision after
 * the security review): after NFKC and without invisible characters, at most 120 characters
 * before any truncation, and each ID matches {@link TICKET_ID}, so no sentence, no space inside
 * an ID and no look-alike letter passes. An ID that is a placeholder exits 64 too, and one that
 * starts with `waived` is reserved: in the trailer `ticket: waived` marks the profile's waiver.
 * Whitespace only counts as no ticket. Exit 64 on every profile, before anything is sent. The guard
 * shim (tools/guard/, B-142) checks the ticket of a run it lets through with it too.
 */
export function checkTicket(raw: string): void {
  const value = ticketValue(raw);
  if (!value) return;
  if (value.length > TICKET_MAX) throw new UsageError(`--ticket is longer than ${TICKET_MAX} characters: give the ticket ID`, TICKET_HINT);
  const ids = ticketIds(raw);
  if (!ids.every((id) => TICKET_ID.test(id))) {
    throw new UsageError("--ticket takes ticket IDs: letters and digits, then . _ : # / - (no spaces), several separated by commas", TICKET_HINT);
  }
  for (const id of ids) {
    if (id.toLowerCase().startsWith("waived")) {
      throw new UsageError('--ticket "waived" is reserved: only the profile waives a ticket. Give the change or incident the user named.', TICKET_HINT);
    }
    const letters = id.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (PLACEHOLDER_IDS.has(letters) || /^x+$/.test(letters) || /^0+$/.test(letters)) {
      throw new UsageError(`--ticket "${id}" is a placeholder, not a change or incident`, TICKET_HINT);
    }
  }
}

/**
 * OD-30: a protected instance refuses a process with certificate checks off (or allowed off),
 * with a risky node flag in NODE_OPTIONS or on node's command line, or with a command argument
 * that names a node config file (http.ts); exit 64 before anything is sent.
 */
export function refuseInsecureTransport(ctx: Context, profile: InstanceProfile): void {
  if (!profile.protected) return;
  const problem = protectedTransportProblem(ctx.deps.env, ctx.deps.execArgv ?? [], ctx.args);
  if (problem) throw new ConfigError(problem.message, problem.hint);
}

/** Discover and probe on a protected instance whose ticket the profile waived: the waiver, shown in `target` (B-227). */
export function waivedTarget(ctx: Context, profile: InstanceProfile, waiver: string | undefined): { target?: WaivedTarget } {
  if (!waiver) return {};
  const host = new URL(profile.baseUrl).host;
  const production = productionView(ctx.home, profile.name, host);
  return { target: { host, protected: true, ...classFields(classStateOf(ctx, profile)), production, ticketWaiver: waiver } };
}

/** Where a run document of this profile may go now (B-959). */
export function outProfileOf(ctx: Context, name: string): OutProfile {
  return outProfile(name, () => classStateOf(ctx, { name }));
}

/** What bringing the data classes up to date removed, in the output too: stderr alone is easily missed. */
export function addClassWarnings(ctx: Context, output: { warnings?: string[] }): void {
  if (ctx.classWarnings.length) output.warnings = [...(output.warnings ?? []), ...ctx.classWarnings];
}

/** What a class change needs of the CLI: its folders, its clock and the journal (B-271). */
export function classSteps(ctx: Pick<Context, "deps" | "io" | "home">): ClassSteps {
  const { env, platform, now } = ctx.deps;
  return {
    dataDir: ctx.home,
    configDir: pathsFor(env, platform).configDir,
    cwd: () => ctx.deps.cwd?.() ?? process.cwd(),
    now,
    journal: (name, line) => void appendHistory(name, line, ctx.home, historyOptions(ctx)),
  };
}

/**
 * What the trailer of every script a command posts carries (B-215, B-257): its history id,
 * --reason and --ticket; `ticket: waived` when the profile waived the ticket (B-227). `policy` is
 * what the analyzer let through of a run (B-273).
 */
export function attributionOf(ctx: Context, profile: InstanceProfile, command: Attribution["command"], id: string, policy?: PolicyTrail): Attribution {
  const { ticket, waiver } = ticketOf(ctx, profile);
  return {
    version: packageVersion(),
    command,
    id,
    reason: ctx.values.reason,
    ticket: ticket ?? (waiver ? "waived" : undefined),
    ...(policy ? { policy } : {}),
  };
}

/**
 * R-26: a confirmed run on a protected instance needs a reason, checked before anything is
 * read or sent. The message names only --reason (B-011: no text names the protected flag).
 */
export function requireReason(ctx: Context): void {
  if (ctx.values["allow-protected"] && !hasReasonText(ctx.values.reason)) {
    throw new UsageError('a confirmed run on a protected instance needs --reason "<why the run is needed>"');
  }
}
