// The refusal of a flag file's hook until its item fills it (B-919, Variant B). The flag files
// (src/flags/*) never import a story module, so this is the duck-typed twin of the story stubs'
// NotBuiltError: the same envelope fields, which main() prints like any CliError.

import { CliError, EXIT } from "../errors.js";

/**
 * Refuses, fail closed: `not built yet: <item> fills <subject>` (else `this module`), exit 3, `failure:
 * "precondition"`, `reason: "not-built"`, `notBuilt: <item>` and `ran: "no"`; nothing was sent. `subject`
 * (what is not built, e.g. `the frame guard of run`) words the envelope's `next` and `await`; main() drops the field.
 */
export function notBuiltFlag(item: string, subject?: string): never {
  throw new CliError(`not built yet: ${item} fills ${subject ?? "this module"}`, EXIT.notSent, "precondition", undefined, {
    reason: "not-built",
    notBuilt: item,
    ran: "no",
    ...(subject ? { subject } : {}),
  });
}
