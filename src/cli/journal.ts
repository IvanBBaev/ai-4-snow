// The journal around a request: the line before it, what is recorded after it, and the outcome it answers.
import { mkdirSync } from "node:fs";
import { pathsFor, type InstanceProfile } from "../config.js";
import { classFields, confirmDeclared, observeRun } from "../flags/add.js";
import { authIdField } from "../mandate.js";
import { historyWrite, journalAhead, type WriteAheadFailure } from "../flags/write-ahead.js";
import { ProtectedError } from "../errors.js";
import { bindIdentity, deriveKey, keyedFingerprint, SecretStaysError, storeKey, type DerivedKey } from "../keys.js";
import { type appendHistory, HISTORY_VERSION, newRunId, sha256, type HistoryCommand, type JournalFile } from "../history.js";
import { sweepExpired } from "../store/cas.js";
import { recordProduction } from "../knowledge/identity.js";
import { knowledgeDir } from "../knowledge/store.js";
import type { ProbeResult } from "../runner.js";
import { sanitiseReason, type LiveIdentity } from "../protocol.js";
import { productionView, type ProductionView } from "../production-view.js";
import { packageVersion } from "../version.js";
import type { InputRecord } from "../input-hash.js";
import { signedText } from "../canon.js";
import { classStateOf, write, type CliDeps, type Context } from "./context.js";
import { runExit, type RunLike } from "./exit.js";
import { classSteps, guardProtected, outProfileOf, ticketOf } from "./target.js";

/** Exit code of a run/probe/discover result, plus its stderr line when it failed. */
export function outcome(ctx: Context, result: RunLike & { message?: string }): number {
  if (!result.ok) write(ctx.io.stderr, `ai-4-snow: ${result.failure ?? "failed"}: ${result.message ?? ""}\n`);
  return runExit(result);
}

/**
 * Runs a local step after the POST (history, later knowledge and spill files). A failure
 * becomes a warning on the output and one stderr line; it never changes the outcome.
 */
/** A refusal of production is kept for `--raw` (FIX-162); a failed write only warns. */
/**
 * A production refusal (B-268): the instance says it is production, which live.json keeps for `--raw` (FIX-139) and the
 * class record keeps for OD-46's floor (FIX-263); the refusal proves the flag though nothing ran, so it is all it gives,
 * with the identity its answer reported, which tells the instance's own later `false` from another's. `at`: when that
 * answer arrived, where the command knows it (a discover, FIX-319).
 */
export function keepProduction(
  ctx: Context,
  profile: InstanceProfile,
  output: { warnings?: string[] },
  live: LiveIdentity | undefined,
  at: number = ctx.deps.now(),
): void {
  const host = new URL(profile.baseUrl).host;
  afterRun(ctx, output, "production not recorded", () => {
    const root = knowledgeDir(profile.name, ctx.home);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    recordProduction(root, host, at);
  });
  afterRun(ctx, output, "class record not written", () => {
    const reported = { instanceName: live?.instanceName, instanceId: live?.instanceId, production: "true" as const };
    const raised = observeRun(profile.name, host, reported, ctx.deps.env, { dataDir: ctx.home, now: ctx.deps.now });
    if (raised.length) output.warnings = [...(output.warnings ?? []), ...raised];
  });
}

export function afterRun(ctx: Context, output: { warnings?: string[] }, what: string, step: () => void): void {
  try {
    step();
  } catch (error) {
    // A key that could not be destroyed names the file or folder to free; any other failure is its errno code.
    const code = error instanceof SecretStaysError ? undefined : (error as { code?: unknown }).code;
    const warning = `${what}: ${typeof code === "string" ? code : error instanceof Error ? error.message : String(error)}`;
    output.warnings = [...(output.warnings ?? []), warning];
    write(ctx.io.stderr, `ai-4-snow: warning: ${warning}\n`);
  }
}

/** B-242: the objects of the instance's spill store that its class keeps for a limited time are deleted once older than it. Never fails the command. */
export function sweepSpillObjects(ctx: Context, name: string): void {
  try {
    sweepExpired(ctx.home, name, "spill", outProfileOf(ctx, name).policy.sinks.spill.maxAgeMs, ctx.deps.now());
  } catch {
    // an object that cannot be removed stays; the next command tries again
  }
}

/** The key that names the spill objects of an instance: derived for its profile name, so `forget` ends it with the instance's salt. */
export function spillKeyOf(ctx: { home: string; deps: Pick<CliDeps, "env" | "platform"> }, name: string): Buffer | undefined {
  try {
    return deriveKey("spill", name.toLowerCase(), { configDir: pathsFor(ctx.deps.env, ctx.deps.platform).configDir, dataDir: ctx.home })?.key;
  } catch {
    return undefined;
  }
}

/**
 * Runs the protected guard; a refusal is recorded as a blocked history line, then rethrown. A run's
 * line keeps an HMAC of its script and of each `--file` (`sent`), never a plain hash (B-239).
 */
export function guardAndRecord(
  ctx: Context,
  profile: InstanceProfile,
  command: HistoryCommand,
  action: string,
  flags: Record<string, unknown>,
  ticket = false,
  sent?: Sent,
): void {
  try {
    guardProtected(ctx, profile, action, ticket);
  } catch (error) {
    if (error instanceof ProtectedError && !ctx.values["no-history"]) {
      const key = sent ? journalKeyOf(ctx, profile) : undefined;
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
        flags: journalFlags(flags, key, sent?.contents),
        ...(key && sent ? { scriptHmac: keyedFingerprint(key, sent.script) } : {}),
      }));
    }
    throw error;
  }
}

/** FIX-158: the target was built before the request; its `production` is what the answer said, or what the command recorded of it. */
export function refreshProduction(
  ctx: Context,
  profile: InstanceProfile,
  output: { target?: { production: ProductionView } },
  observed?: ProductionView,
): void {
  if (output.target) output.target = { ...output.target, production: productionView(ctx.home, profile.name, new URL(profile.baseUrl).host, observed) };
}

/** Records the class a profile declares before its first request (confirmDeclared); a record that cannot be written is a warning, and the next command tries again. */
export function rememberClass(ctx: Context, profile: InstanceProfile): void {
  afterRun(ctx, {}, "class record not written", () => confirmDeclared(profile.name, ctx.deps.env, classSteps(ctx)));
}

/** What a run or a probe sends, for the fingerprints its journal lines keep (B-239). */
export interface Sent {
  /** The script as sent. */
  script: string;
  /** B-017's input record of a run: the journal keeps an HMAC of the text its `inputHash` is the SHA-256 of. */
  input?: InputRecord;
  /** Each `--file`'s bytes, by its name. */
  contents?: Readonly<Record<string, Uint8Array>>;
  /** FIX-170: a write's whole posted text; its `started` line keeps the SHA-256. */
  posted?: string;
}

/**
 * B-239: the history key of a line written before the run has a result (a `started` or `blocked`
 * line). The instance key is bound to the profile's host first (bindIdentity, without an
 * instance_id, which only the run reports and the run's own check adds), so the key is created
 * under a binding and the check after the run keeps it; a binding to another host gives no key (the
 * run's check reports it). The binding's notes are warnings (stderr and `warnings`). Undefined
 * when the key cannot be read or made: the line then has no fingerprint.
 */
export function journalKeyOf(ctx: Context, profile: InstanceProfile, warnings?: string[]): DerivedKey | undefined {
  try {
    const key = storeKey(profile);
    const seen = bindIdentity(ctx.home, key, { host: new URL(profile.baseUrl).host, profile: profile.name, now: ctx.deps.now });
    for (const note of seen.notes ?? []) {
      warnings?.push(note);
      write(ctx.io.stderr, `ai-4-snow: warning: ${note}\n`);
    }
    if (seen.stale) return undefined;
    return deriveKey("history", key, { configDir: pathsFor(ctx.deps.env, ctx.deps.platform).configDir, dataDir: ctx.home });
  } catch {
    return undefined;
  }
}

/**
 * B-239: a line's flags as the journal keeps them: each `--file` by its name, its length and an
 * HMAC of its bytes under `key` (none without a key), never its text or a plain hash.
 */
export function journalFlags(flags: Record<string, unknown>, key: DerivedKey | undefined, contents?: Sent["contents"]): Record<string, unknown> {
  const files: unknown = flags.files;
  if (!Array.isArray(files)) return flags;
  return {
    ...flags,
    files: (files as { name: string; bytes: number }[]).map((file): JournalFile => {
      const bytes = contents?.[file.name];
      return { name: file.name, bytes: file.bytes, ...(key && bytes ? { hmac: keyedFingerprint(key, bytes) } : {}) };
    }),
  };
}

/**
 * A command's `started` line; a run's keeps an HMAC of the input its dry run prints the hash of
 * (B-017, B-239), and a run's or a probe's an HMAC of its script and the `nonceTag` of the nonce
 * its POST is wrapped with, never the nonce (B-020). Every fingerprint is
 * `<keyId>:<hex>` under the instance key's history key, and a line without that key has none. The one
 * plain hash of a posted text is a write's `posted.sha256` (FIX-170): that text holds the run's random
 * nonce, which no line keeps, so the hash confirms no guess of the script.
 */
export function startedLine(
  ctx: Context,
  profile: InstanceProfile,
  command: HistoryCommand,
  id: string,
  flags: Record<string, unknown>,
  sent?: Sent,
  tag?: string,
  warnings?: string[],
): Parameters<typeof appendHistory>[1] {
  const { ticket, waiver } = ticketOf(ctx, profile);
  const key = sent ? journalKeyOf(ctx, profile, warnings) : undefined;
  const inForce = classStateOf(ctx, profile);
  return {
    v: HISTORY_VERSION,
    kind: "started",
    id,
    at: new Date(ctx.deps.now()).toISOString(),
    command,
    instance: profile.name,
    host: new URL(profile.baseUrl).host,
    user: profile.user,
    cliVersion: packageVersion(),
    ...classFields(inForce),
    ...authIdField(inForce.policy),
    flags: journalFlags(flags, key, sent?.contents),
    reason: ctx.values.reason === undefined ? null : sanitiseReason(ctx.values.reason) || null,
    ticket: ticket ?? null,
    ...(waiver ? { ticketWaiver: waiver } : {}),
    ...(key && sent?.input ? { inputHmac: keyedFingerprint(key, signedText("input", sent.input)) } : {}),
    ...(tag !== undefined ? { nonceTag: tag } : {}),
    ...(sent?.posted !== undefined ? { posted: { sha256: sha256(sent.posted) } } : {}),
    ...(sent ? { ...(key ? { scriptHmac: keyedFingerprint(key, sent.script) } : {}), script: sent.script } : {}),
  };
}

/**
 * OD-30, B-277: the `started` line of a sign-in that posts no script (`probe`, `doctor --online`),
 * written before the request on every profile. On a protected instance B-227's write-ahead rule
 * applies: a line that cannot be written returns `failure`, and nothing signs in; elsewhere it is
 * a warning, and `file` stays unset. With --no-history (`probe`'s, which a protected instance
 * refuses earlier) no line is written.
 */
export function signInStarted(ctx: Context, profile: InstanceProfile, command: HistoryCommand, id: string): { file?: string; failure?: WriteAheadFailure } {
  const flags = { allowProtected: Boolean(ctx.values["allow-protected"]) };
  return journalAhead(ctx, profile, () => startedLine(ctx, profile, command, id, flags), false);
}

/**
 * The `finished` line of such a sign-in: its outcome (nothing ran), under its `started` line's id.
 * Written only when that line was (`file`), so none stands without it (B-277).
 */
export function signInFinished(ctx: Context, id: string, result: ProbeResult): Parameters<typeof appendHistory>[1] {
  return {
    v: HISTORY_VERSION,
    kind: "finished",
    id,
    at: new Date(ctx.deps.now()).toISOString(),
    outcome: { ok: result.ok, ...(result.failure ? { failure: result.failure } : {}), ran: result.ran },
    durationMs: result.durationMs,
  };
}
