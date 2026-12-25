import { UsageError } from "../errors.js";
import type { Output } from "../output.js";
import { print, type Handler } from "../cli/context.js";

export const handler: Handler = async (ctx) => {
  const [action] = ctx.args;
  if (action !== "init" && action !== "show") {
    throw new UsageError("usage: approval-key init|show, run by the person in their own terminal", "ai-4-snow approval-key --help");
  }
  const { runApproval } = await import("../approval/cli.js");
  const { readSecret, approvalKeyDir, now, env, platform } = ctx.deps;
  return await runApproval(ctx.args, {
    stdout: ctx.io.stdout,
    stderr: ctx.io.stderr,
    stdinIsTTY: ctx.io.stdinIsTTY,
    print: (document) => print(ctx, document as unknown as Output),
    env,
    platform,
    ...(readSecret ? { readSecret } : {}),
    ...(approvalKeyDir !== undefined ? { approvalKeyDir } : {}),
    now,
  });
};
