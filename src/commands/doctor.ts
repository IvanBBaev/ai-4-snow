import type { InstanceProfile } from "../config.js";
import { fileErrorCode, runDoctor, type DoctorProbeStop } from "../doctor.js";
import { sendProbe } from "../flags/timeout.js";
import { historyWrite, type WriteAheadFailure } from "../flags/write-ahead.js";
import { ConfigError, EXIT, UsageError } from "../errors.js";
import { newRunId } from "../history.js";
import type { ProbeResult } from "../runner.js";
import { print, write, type Context, type Handler } from "../cli/context.js";
import { outcome, signInFinished, signInStarted } from "../cli/journal.js";
import { authBackoff, guardProtected, refuseInsecureTransport, refuseMandate, requireReason, requireTicket, selectInstance } from "../cli/target.js";

/** The profile `doctor --online` signs in to, or undefined when it does not load (the profile check reports why). */
function onlineProfile(ctx: Context): InstanceProfile | undefined {
  try {
    return selectInstance(ctx);
  } catch (error) {
    // FIX-018: a profile the file system does not let us read, too.
    if (error instanceof ConfigError || fileErrorCode(error) !== undefined) return undefined;
    throw error;
  }
}

export const handler: Handler = async (ctx) => {
  const own = ctx.values as Record<string, unknown>;
  const online = own.online === true;
  if (online && own.offline === true) throw new UsageError("--online and --offline exclude each other");
  if (online && ctx.values.instance === undefined) throw new UsageError("--online needs -i <name>: doctor signs in only to an instance named explicitly");
  if (online) requireReason(ctx);
  // OD-30: like probe, a sign-in to a protected instance needs a ticket and its history line first.
  const target = online ? onlineProfile(ctx) : undefined;
  if (target) {
    refuseMandate(ctx, target, "doctor");
    refuseInsecureTransport(ctx, target);
    requireTicket(ctx, target);
  }
  let stopped: WriteAheadFailure | undefined;
  const { env, platform, fetchImpl, signal } = ctx.deps;
  const report = await runDoctor({
    env,
    platform,
    execArgv: ctx.deps.execArgv ?? [],
    cwd: ctx.deps.cwd?.() ?? process.cwd(),
    nodeVersion: process.versions.node,
    now: ctx.deps.now,
    home: ctx.home,
    ...(ctx.deps.approvalKeyDir !== undefined ? { approvalKeyDir: ctx.deps.approvalKeyDir } : {}),
    ...(ctx.values.instance !== undefined ? { instance: ctx.values.instance } : {}),
    ...(online
      ? {
          probe: async (profile: InstanceProfile): Promise<ProbeResult | DoctorProbeStop> => {
            guardProtected(ctx, profile, "ai-4-snow may sign in to", true);
            const id = newRunId();
            const journal = signInStarted(ctx, profile, "doctor", id);
            if (journal.failure) {
              stopped = journal.failure;
              const { code, path: file } = journal.failure.io;
              return {
                stopped: `the history line could not be written (${code ?? "error"}: ${file} in the data folder), and nothing signs in to a protected instance without it`,
                hint: "tell the user; the data folder must be writable",
              };
            }
            const result = await sendProbe(
              profile,
              { fetchImpl, ...(signal ? { signal } : {}), ...authBackoff(ctx) },
              { command: "doctor", id, writeMode: false, stderr: ctx.io.stderr },
            );
            if (journal.file) historyWrite(ctx, profile, () => signInFinished(ctx, id, result));
            return result;
          },
        }
      : {}),
  });
  if (stopped) {
    // B-227's write-ahead rule: nothing was sent, exit 2 with failure "io".
    print(ctx, { ...report, failure: "io", io: stopped.io });
    return outcome(ctx, { ok: false, failure: "io", message: stopped.message, ran: "no" });
  }
  print(ctx, report);
  const failed = report.checks.filter((check) => check.status === "fail").map((check) => check.check);
  if (failed.length) write(ctx.io.stderr, `ai-4-snow: doctor: ${failed.length} check(s) failed: ${[...new Set(failed)].join(", ")}\n`);
  return report.ok ? EXIT.ok : EXIT.usage;
};
