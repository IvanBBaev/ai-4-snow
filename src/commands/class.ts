import { classCommand } from "../flags/add.js";
import { EXIT } from "../errors.js";
import { print, type Handler } from "../cli/context.js";
import { classSteps } from "../cli/target.js";

export const handler: Handler = async (ctx) => {
  print(ctx, await classCommand(ctx, classSteps(ctx)));
  return EXIT.ok;
};
