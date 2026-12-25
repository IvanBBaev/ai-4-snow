import { addCommand } from "../flags/add.js";
import { EXIT } from "../errors.js";
import { print, type Handler } from "../cli/context.js";

export const handler: Handler = async (ctx) => {
  print(ctx, await addCommand(ctx));
  return EXIT.ok;
};
