// The literal tables a table argument can take (FIX-006, FIX-124), for the table rules of perf.ts.
// Pure: no I/O.
//
// `values.ts` knows a table only when the argument is one known string. A script that loops over
// tables, hands them to a helper, keeps them in an object or builds their names holds them
// elsewhere: `tables()` gives the huge and the large tables among the texts of the script that can
// reach the argument, as points-to.ts follows it. Any other part adds nothing: a table the script
// does not name is unknown to the rules.

import type { AnyNode } from "../../../vendor/acorn/acorn.mjs";
import type { FinishContext } from "../walk.js";
import { pointsTo, type PointsTo, type Wanted } from "./points-to.js";

export { ELEMENT_CALLBACKS } from "./points-to.js";

/** Huge tables, and as many large ones, given for one argument, at most: one is enough to report. */
export const MAX_TABLE_ARGS = 16;

export interface TableArgs {
  /** The huge tables the argument can name, then the large ones (its known value included). */
  tables(arg: AnyNode | undefined, ctx: FinishContext): string[];
}

export function tableArgs(wanted: Omit<Wanted, "stringsOf">): TableArgs {
  let script: PointsTo | undefined;
  return {
    tables(arg, ctx) {
      if (!arg || arg.type === "SpreadElement") return [];
      const values = ctx.valueOf(arg);
      const known = values.flatMap((value) => (value.kind === "Str" ? [value.value] : []));
      const found = { huge: known.filter((name) => wanted.rank(name) === "huge"), large: known.filter((name) => wanted.rank(name) === "large") };
      if (known.length < values.length) {
        const stringsOf = (expr: AnyNode): string[] | undefined => {
          const strings = ctx.valueOf(expr).map((value) => (value.kind === "Str" ? value.value : undefined));
          return strings.every((value) => value !== undefined) ? strings : undefined;
        };
        script ??= pointsTo(ctx.program, ctx.scopes, { ...wanted, stringsOf });
        const texts = script.textsOf(arg);
        found.huge.push(...texts.huge);
        found.large.push(...texts.large);
      }
      return [...new Set(found.huge)].slice(0, MAX_TABLE_ARGS).concat([...new Set(found.large)].slice(0, MAX_TABLE_ARGS));
    },
  };
}
