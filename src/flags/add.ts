// `add`'s flags (B-919's flag file for B-271, Variant B): the name, host and user, protected or
// not, the custom domain and the profile they write, moved here from src/cli.ts unchanged.
// B-271 fills dataClass; until then it refuses.

import { addInstance, type Env } from "../config.js";
import { UsageError } from "../errors.js";
import type { AddOutput } from "../output.js";
import type { DataClass, EnvironmentRole } from "../policy.js";
import { notBuiltFlag } from "./not-built.js";

/** What `add` reads of the CLI's Context: a structural subset, so this file never imports cli.ts. */
export interface AddContext {
  /** The positional arguments: the instance name. */
  args: string[];
  values: { host?: string; user?: string; protected?: boolean; unprotected?: boolean; "custom-domain"?: boolean };
  deps: { env: Env };
}

/**
 * `add <name> --host <host> --user <user> [--unprotected] [--custom-domain]`: checks the flags,
 * writes the instance file (protected unless --unprotected) and returns the document to print.
 */
export function addCommand(ctx: AddContext): AddOutput {
  const name = ctx.args[0]?.toLowerCase();
  const { host, user } = ctx.values;
  if (!name || !host || !user) throw new UsageError("usage: add <name> --host <host> --user <user> [--unprotected] [--custom-domain]");
  if (ctx.values.protected && ctx.values.unprotected) throw new UsageError("--protected and --unprotected exclude each other");
  // Protected unless the user explicitly opts out (R-08).
  const file = addInstance(name, host, user, !ctx.values.unprotected, ctx.deps.env, { customDomain: Boolean(ctx.values["custom-domain"]) });
  return {
    v: 1,
    command: "add",
    ok: true,
    instance: name,
    file,
    next: `The user sets the password in their own terminal; never ask for it in chat. Then: ai-4-snow probe -i ${name}`,
  };
}

/**
 * B-271 fills this: the data class and environment role `add` records. At a terminal it asks,
 * proposing B-229's suggestion (policy.ts's proposeClass); without one it takes `--data-class`,
 * else `confidential` with a warning, never lower; `--env dev|test|uat|staging|clone` declares
 * the role; `--writes story-only` refuses `not-built` until B-948. Not called before B-271:
 * until then it refuses `not-built`.
 */
export function dataClass(_ctx: AddContext, _name: string): { dataClass: DataClass; role: EnvironmentRole; warnings: string[] } {
  return notBuiltFlag("B-271");
}
