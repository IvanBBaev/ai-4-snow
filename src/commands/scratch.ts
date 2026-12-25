import { EXIT } from "../errors.js";
import type { Output } from "../output.js";
import { print, type Handler } from "../cli/context.js";

export const handler: Handler = async (ctx) => {
  const { scratch } = await import("../scratch.js");
  const record = await scratch(ctx.deps.cwd?.() ?? process.cwd(), ctx.args[0] ?? "");
  print(ctx, { ...record, command: "scratch", ok: true } as unknown as Output);
  return EXIT.ok;
};
