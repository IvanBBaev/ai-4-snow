import type { InstanceProfile } from "../config.js";
import { currentMeta } from "../flags/build.js";
import { sendProbe } from "../flags/timeout.js";
import { historyWrite, journalAhead } from "../flags/write-ahead.js";
import { HISTORY_VERSION, newRunId } from "../history.js";
import type { ProbeOutput } from "../output.js";
import { liveFor, readLive } from "../knowledge/identity.js";
import { knowledgeDir } from "../knowledge/store.js";
import { failureDetail } from "../runner.js";
import { ES_PROBE_SCRIPT } from "../analyzer.js";
import { attributionTrailer, newNonce, nonceTag } from "../protocol.js";
import { judgeProbe, recordCapabilities } from "../knowledge/capabilities.js";
import { markUntrusted } from "../untrusted.js";
import { print, type Context, type Handler } from "../cli/context.js";
import {
  afterRun,
  guardAndRecord,
  keepProduction,
  outcome,
  refreshProduction,
  rememberClass,
  signInFinished,
  signInStarted,
  startedLine,
} from "../cli/journal.js";
import {
  addClassWarnings,
  attributionOf,
  authBackoff,
  guardProtected,
  refuseInsecureTransport,
  refuseMandate,
  refuseOnProtected,
  requireReason,
  requireTicket,
  selectInstance,
  ticketOf,
  waivedTarget,
} from "../cli/target.js";
import { knowledgeReport, voidStaleCapability, warnNoDiscover } from "../cli/knowledge.js";

/**
 * `probe --capabilities` (SAN-18, §3.3): signs in and posts ES_PROBE_SCRIPT, a compile test with
 * no table and no write, in the global scope. Compiled and returned → es2021, a compilation
 * error → es5; either is kept in capabilities.json with the run's build tag. Run only when the
 * user asks (whether it may run automatically is open: SAN Q8). That the level it records is the
 * page's own is unobserved: FIX-051.
 */
async function probeCapabilities(ctx: Context, profile: InstanceProfile): Promise<number> {
  const flags = { capabilities: true, allowProtected: Boolean(ctx.values["allow-protected"]) };
  guardAndRecord(ctx, profile, "probe", "the read-only capability probe may run on", flags, true);
  const id = newRunId();
  const host = new URL(profile.baseUrl).host;
  const shown = waivedTarget(ctx, profile, ticketOf(ctx, profile).waiver);
  // B-020: the POST's nonce, made before the started line, which keeps its tag.
  const nonce = newNonce();
  const tag = nonceTag(nonce);
  // Write-ahead; on a protected instance (where --no-history is refused) it must succeed (B-227).
  const ahead = journalAhead(ctx, profile, () => startedLine(ctx, profile, "probe", id, flags, { script: ES_PROBE_SCRIPT }, tag), false);
  if (ahead.failure) {
    const refused: ProbeOutput = {
      v: 1,
      command: "probe",
      ok: false,
      failure: "io",
      message: ahead.failure.message,
      io: ahead.failure.io,
      instance: profile.name,
      ran: "no",
      ...shown,
      durationMs: 0,
      host,
    };
    print(ctx, refused);
    return outcome(ctx, refused);
  }
  rememberClass(ctx, profile);
  const { exec, ...result } = await sendProbe(
    profile,
    {
      script: ES_PROBE_SCRIPT,
      trailer: attributionTrailer(attributionOf(ctx, profile, "probe", id), "capabilities"),
      nonce,
      fetchImpl: ctx.deps.fetchImpl,
      ...(ctx.deps.signal ? { signal: ctx.deps.signal } : {}),
      ...authBackoff(ctx),
    },
    { command: "probe", id, writeMode: false, stderr: ctx.io.stderr },
  );
  const probed: ProbeOutput = { v: 1, command: "probe", ...result, ...shown, host };
  addClassWarnings(ctx, probed);
  if (exec?.failure === "precondition" && exec.precondition) {
    if (exec.precondition.kind === "production") {
      keepProduction(ctx, profile, probed, exec.live);
      refreshProduction(ctx, profile, probed, "true");
    }
    // FIX-139: the wrapper refused the compile test before its first line (production): nothing ran, and no flag changes that.
    Object.assign(probed, {
      ok: false,
      failure: "precondition",
      ran: "no",
      message: exec.message ?? exec.precondition.message,
      precondition: exec.precondition,
      needsUserConfirmation: false,
      stopRetrying: exec.precondition.kind !== "schema",
    });
  } else if (exec && exec.failure && exec.failure !== "script") {
    // The POST itself failed (CSRF, signed out, no answer): the probe proved nothing.
    Object.assign(probed, {
      ok: false,
      failure: exec.failure,
      ran: exec.ran,
      message: exec.message ?? "the capability probe got no answer",
      ...failureDetail(exec),
      ...(exec.cause ? { cause: exec.cause } : {}),
    });
  } else if (exec) {
    const judged = judgeProbe(exec);
    const root = knowledgeDir(profile.name, ctx.home);
    const build = exec.build ?? liveFor(readLive(root), host)?.build ?? "";
    // A compilation error means none of the test ran.
    probed.ran = exec.error?.kind === "compile" ? "no" : exec.ran;
    probed.capabilities = { globalEs: judged.globalEs, ...(build ? { build } : {}), recorded: false, detail: judged.detail };
    if (judged.globalEs !== "unknown") {
      afterRun(ctx, probed, "capabilities not recorded", () => {
        recordCapabilities(root, {
          at: new Date(ctx.deps.now()).toISOString(),
          host: host.toLowerCase(),
          build,
          globalEs: judged.globalEs as "es5" | "es2021",
          live: exec.live,
        });
        probed.capabilities!.recorded = true;
      });
    } else afterRun(ctx, probed, "capability record not voided", () => voidStaleCapability(ctx, profile, exec));
  }
  if (!ctx.values["no-history"]) {
    historyWrite(ctx, profile, () => ({
      v: HISTORY_VERSION,
      kind: "finished",
      id,
      at: new Date(ctx.deps.now()).toISOString(),
      outcome: { ok: probed.ok, ...(probed.failure ? { failure: probed.failure } : {}), ran: probed.ran },
      durationMs: probed.durationMs,
    }));
  }
  print(ctx, markUntrusted(probed, ["excerpt", "capabilities", "precondition"]));
  return outcome(ctx, probed);
}

export const handler: Handler = async (ctx) => {
  warnNoDiscover(ctx);
  requireReason(ctx);
  const profile = selectInstance(ctx);
  refuseMandate(ctx, profile, "probe");
  refuseOnProtected(ctx, profile.protected);
  refuseInsecureTransport(ctx, profile);
  requireTicket(ctx, profile);
  if (ctx.values.capabilities) return probeCapabilities(ctx, profile);
  guardProtected(ctx, profile, "ai-4-snow may sign in to", true);
  const host = new URL(profile.baseUrl).host;
  rememberClass(ctx, profile);
  const shown = waivedTarget(ctx, profile, ticketOf(ctx, profile).waiver);
  // OD-30, B-277: every sign-in is journaled; on a protected instance first, or it does not happen.
  const id = newRunId();
  const journal = signInStarted(ctx, profile, "probe", id);
  if (journal.failure) {
    const refused: ProbeOutput = {
      v: 1,
      command: "probe",
      ok: false,
      failure: "io",
      message: journal.failure.message,
      io: journal.failure.io,
      instance: profile.name,
      ran: "no",
      ...shown,
      durationMs: 0,
      host,
    };
    print(ctx, refused);
    return outcome(ctx, refused);
  }
  const result = await sendProbe(
    profile,
    { fetchImpl: ctx.deps.fetchImpl, ...(ctx.deps.signal ? { signal: ctx.deps.signal } : {}), ...authBackoff(ctx) },
    { command: "probe", id, writeMode: false, stderr: ctx.io.stderr },
  );
  if (journal.file) historyWrite(ctx, profile, () => signInFinished(ctx, id, result));
  const knowledge = result.ok ? knowledgeReport(profile, currentMeta(ctx, profile.name)) : undefined;
  const probed: ProbeOutput = {
    v: 1,
    command: "probe",
    ...result,
    ...(knowledge ? { knowledge } : {}),
    ...shown,
    host,
  };
  addClassWarnings(ctx, probed);
  print(ctx, markUntrusted(probed, ["excerpt"]));
  return outcome(ctx, result);
};
