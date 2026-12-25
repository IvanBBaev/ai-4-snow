import { setDefaultInstance } from "../config.js";
import { EXIT, UsageError } from "../errors.js";
import { print, type Handler } from "../cli/context.js";

export const handler: Handler = (ctx) => {
  const name = ctx.args[0]?.toLowerCase();
  if (!name) throw new UsageError("usage: use <name>");
  setDefaultInstance(name, ctx.deps.env);
  print(ctx, { v: 1, command: "use", ok: true, instance: name });
  return EXIT.ok;
};
