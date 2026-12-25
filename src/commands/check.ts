import { defaultInstanceName, loadProfileFlags, profileHost } from "../config.js";
import { approveFields, approveGate, checkFiles, checkInput, type ApproveInput } from "../flags/approve.js";
import { resolveOnce, unreadKnowledge } from "../flags/build.js";
import { timeoutSeconds } from "../flags/timeout.js";
import { refuseWriteModeFlags } from "../flags/write-ahead.js";
import { EXIT, UsageError } from "../errors.js";
import { judgeScript } from "../analyzer.js";
import { readScript } from "../script-input.js";
import { print, type Context, type Handler } from "../cli/context.js";
import { kbClass } from "../cli/knowledge.js";
import { analysisOutput, analyzerKnowledge, fileGuard, judgeTarget, judgeWith, maxResult, policyFlagsOf, type KnowledgeAccess } from "../cli/judge.js";
import { checkTicket, refuseOnProtected } from "../cli/target.js";

const READ_ONLY: KnowledgeAccess = { persist: false };

/** `check` analyses for the named (or default) instance when there is one; it never needs a profile. */
function checkTargetFlags(ctx: Context): { protected: boolean; ticketWaiver?: string; perfAllow?: string[] } {
  const name = ctx.values.instance ?? defaultInstanceName(ctx.deps.env);
  if (!name) return { protected: false };
  return loadProfileFlags(name, ctx.deps.env);
}

interface CheckConsent {
  /** The user confirms the run in chat. */
  confirmation: true;
  /** The user names the ticket (change or incident); false when the profile waives it. */
  ticket: boolean;
  ticketWaiver?: string;
}

/**
 * What `run` needs on a protected instance besides the script (OD-30, U16): the user's
 * confirmation in chat and the ticket, unless the profile waives it. `check` names it.
 */
function consentOf(waiver: string | undefined): CheckConsent {
  return { confirmation: true, ticket: !waiver, ...(waiver ? { ticketWaiver: waiver } : {}) };
}

export const handler: Handler = async (ctx) => {
  // B-931: run's flags, checked as run checks them, before anything is read.
  const timeoutMs = timeoutSeconds(ctx.values) * 1000;
  const resultLimit = maxResult(ctx);
  if (ctx.values.ticket !== undefined) checkTicket(ctx.values.ticket);
  const targetFlags = checkTargetFlags(ctx);
  const isProtected = targetFlags.protected;
  refuseOnProtected(ctx, isProtected);
  refuseWriteModeFlags(ctx.values);
  const input = await readScript(ctx.args[0], ctx.io, fileGuard(ctx));
  const script = input.text;
  const files = checkFiles(ctx.values, fileGuard(ctx));
  const name = ctx.values.instance ?? defaultInstanceName(ctx.deps.env);
  const host = name ? profileHost(name, ctx.deps.env) : undefined;
  // `check -i <name>` (or the default instance): that instance's current knowledge, if any.
  // R-09 (OD-37): check may be auto-approved, so it writes nothing outside `.ai4snow/`: an old
  // layout is read where it is, not moved into a build, and no row index is written.
  const resolved = resolveOnce(ctx, name, undefined, { migrate: false });
  const notices = [...resolved.warnings];
  const target = judgeTarget(ctx, name, host, resolved, READ_ONLY);
  const usable = name && host ? analyzerKnowledge(ctx, name, host, resolved.known, notices, READ_ONLY) : undefined;
  const unread = name && host ? unreadKnowledge(ctx, name, host, resolved, usable !== undefined) : undefined;
  const verdict = judgeWith(usable, { ...resolved, write: Boolean(ctx.values.write) }, (knowledge) =>
    judgeScript(script, {
      target,
      raw: Boolean(ctx.values.raw),
      rollback: ctx.values.write ? !ctx.values["no-rollback"] : Boolean(ctx.values.rollback),
      flags: policyFlagsOf(ctx),
      // OD-30 (U16): check judges the script; the protected confirmation is named, not a block.
      // OD-47 (Q5): a query part built at run time warns on a confidential profile too (FIX-156).
      context: {
        protected: isProtected,
        ...(isProtected ? { confirmationLater: true } : {}),
        ...(name && kbClass(ctx, name).dataClass === "confidential" ? { confidential: true } : {}),
      },
      ...(knowledge ? { knowledge } : {}),
      ...(targetFlags.perfAllow ? { perfAllow: targetFlags.perfAllow } : {}),
      ...(unread ? { unread } : {}),
      ...(files ? { files: files.params } : {}),
      includeInfo: true,
      all: Boolean(ctx.values.all),
    }),
  );
  if (verdict.decision === "usage") throw new UsageError(verdict.usage.join("; "));
  refuseWriteModeFlags(ctx.values, verdict);
  // B-931: check --write binds the run it judges, its input built offline as run builds it.
  const runInput =
    name && ctx.values.write
      ? checkInput({
          instance: { name, env: ctx.deps.env, home: ctx.home },
          script,
          files,
          values: ctx.values,
          flags: policyFlagsOf(ctx),
          timeoutMs,
          maxResult: resultLimit,
          verdict,
          scope: target.scope,
        })
      : undefined;
  const warnings = [...(files?.warnings ?? []), ...notices];
  const checkWarnings = warnings.length ? { warnings } : {};
  const approval: ApproveInput = { command: "check", values: ctx.values, script, verdict, ...(runInput ? { input: runInput } : {}), ...checkWarnings };
  ctx.deps.observeApproval?.(structuredClone(approval));
  approveGate(approval);
  const sendable = verdict.decision === "pass" || verdict.decision === "warn";
  print(ctx, {
    v: 1,
    command: "check",
    ok: sendable,
    decision: verdict.decision === "protected" ? "block" : verdict.decision,
    mode: verdict.mode,
    scriptHash: verdict.scriptHash,
    // A refused write, or a script on the never list (B-019), needs no consent: nothing unlocks it.
    ...(isProtected
      ? { protected: true as const, ...(verdict.writeRefused || verdict.neverBlocked ? {} : { consent: consentOf(targetFlags.ticketWaiver) }) }
      : {}),
    ...(verdict.next ? { next: verdict.next } : {}),
    analysis: analysisOutput(verdict, target, input),
    ...approveFields(approval),
  });
  return sendable ? EXIT.ok : EXIT.notSent;
};
