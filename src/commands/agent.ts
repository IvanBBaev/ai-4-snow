import { agentCommand } from "../agent-install.js";
import { recipeCommand } from "../agent-recipe.js";
import { EXIT, UsageError } from "../errors.js";
import { print, type Handler } from "../cli/context.js";

export const handler: Handler = (ctx) => {
  const [action, ...targets] = ctx.args;
  const own = ctx.values as Record<string, unknown>;
  if (action === "recipe") {
    print(ctx, recipeCommand(targets, own));
    return EXIT.ok;
  }
  if (action !== "install" && action !== "uninstall")
    throw new UsageError("usage: agent install|uninstall [target …] [--user | --project <dir>] [--dry-run], or agent recipe <agent>", "ai-4-snow agent --help");
  const project = typeof own.project === "string" ? own.project : undefined;
  const { env, platform } = ctx.deps;
  print(
    ctx,
    agentCommand({
      action,
      targets,
      user: own.user === true,
      ...(project !== undefined ? { project } : {}),
      dryRun: own["dry-run"] === true,
      env,
      platform,
      cwd: ctx.deps.cwd?.() ?? process.cwd(),
    }),
  );
  return EXIT.ok;
};
