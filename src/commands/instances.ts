import { describeInstances, permissionWarnings } from "../config.js";
import { classFields } from "../flags/add.js";
import { authorisationView } from "../mandate.js";
import { EXIT } from "../errors.js";
import { productionView } from "../production-view.js";
import { classStateOf, print, type Handler } from "../cli/context.js";

export const handler: Handler = (ctx) => {
  const classWarnings: string[] = [];
  const instances = describeInstances(ctx.deps.env).map((instance) => {
    const production = productionView(ctx.home, instance.name, instance.host);
    if (instance.problem) return { ...instance, production }; // counts as confidential, as it counts as protected
    const state = classStateOf(ctx, instance);
    classWarnings.push(...state.warnings);
    const authorisation = authorisationView(state.policy);
    return { ...instance, ...classFields(state), production, ...(authorisation ? { authorisation } : {}) };
  });
  const warnings = [
    ...permissionWarnings(
      instances.map((i) => i.name),
      ctx.deps.env,
      ctx.deps.platform,
    ),
    ...classWarnings,
  ];
  print(ctx, { v: 1, command: "instances", ok: true, instances, ...(warnings.length ? { warnings } : {}) });
  return EXIT.ok;
};
