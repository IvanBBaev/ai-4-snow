// The `--allow` entries that approve what a verdict reports (B-260), built from the findings' own
// tables and not from their `unlock`, so a test that uses them also checks the policy's grouping.

import { RULE_CATALOG } from "../../build/analyzer/verdict.js";
import { neverRules } from "../../build/never/index.js";

const TABLE = /^[a-z0-9_]{1,80}$/;

/** Whether an approval of the finding names a table: a tier-X rule's, where the finding has one. The one rule the policy adds itself (WRITE-UNVERIFIED-FILTER) is tier X and not in the catalogue. */
const named = (f) => f.table !== undefined && (RULE_CATALOG.get(f.rule)?.tier ?? "X") === "X";

/** `<RULE>:<table>` for a tier-X finding with a table, the bare rule for any other. */
export const allowOf = (f) => (named(f) ? `${f.rule}:${f.table.trim().toLowerCase()}` : f.rule);

/**
 * One entry for each approval the findings may ask for, by `keep`. In a story frame only the
 * qualified form exists (`inFrame`), and no entry can name a table that is no table name.
 */
export const approvalsOf = (findings, keep = () => true, { inFrame = false } = {}) => [
  ...new Set(findings.filter((f) => keep(f) && (named(f) ? TABLE.test(f.table.trim().toLowerCase()) : !inFrame)).map(allowOf)),
];

/**
 * Every entry the command line takes for what blocks the script, whether or not it can unlock it:
 * not of a rule of the never list, nor of one a story frame refuses, whose `--allow` is a usage error.
 */
export const everyAllow = (findings, { inFrame = false } = {}) => {
  const never = neverRules({ frame: inFrame });
  const refused = (rule) => never.has(rule) || rule === "FRAME-READ-STRICT" || (inFrame && RULE_CATALOG.get(rule)?.frame !== undefined);
  return approvalsOf(findings, (f) => f.action === "block" && !f.never && !refused(f.rule), { inFrame });
};

/** The entries that approve what the named rules report. */
export const approvalsFor = (findings, ...rules) => approvalsOf(findings, (f) => rules.includes(f.rule));

/**
 * Flags whose `allow` names rules, with every rule turned into the entries for what it reports. A
 * rule that reports nothing stays as named.
 */
export const approvedFlags = (findings, over) =>
  over.allow === undefined
    ? over
    : {
        ...over,
        allow: [
          ...new Set(
            over.allow.flatMap((rule) => {
              const entries = approvalsFor(findings, rule);
              return entries.length === 0 ? [rule] : entries;
            }),
          ),
        ],
      };

/** What `judge` (flags to verdict) says once every rule `over` allows is approved for all it reports. */
export const judgeApproved = (judge, over) => {
  if ((over.allow ?? []).length === 0) return judge(over);
  return judge(approvedFlags(judge({ ...over, allow: [] }).findings, over));
};
