// Inline suppression comments (reviews/07 §7.2, SAN-12). Pure: no I/O.
//
//   // ai4snow-disable-next-line RULE[, RULE] -- reason
//   // ai4snow-disable-line RULE -- reason
//   // ai4snow-disable-file RULE -- reason        (first 10 lines only)
//
// The reason is mandatory. Tier W/X rules, DATA-SECRET-* and ES-SYNTAX are never lowered by a
// comment: the agent writes the file and the user sees only the command line, so consent is a
// flag, never a comment. On a protected instance no message here names a flag: none unlocks a write
// there (OD-11, B-227); nor for a rule of the never list, on any profile (B-019). A PERF finding that
// blocks there is not lowered by a comment either (B-273, {@link heldSuppressions}).
// In a story frame no comment of this form is read at all: each one refuses the script (B-947).

import type { Comment } from "../../vendor/acorn/acorn.mjs";
import { neverRules } from "../never/index.js";
import { HEAVY_RULE, isSuppressible, type HeldFinding, type RuleCatalog, type RuleDef, type Suppression } from "./policy/prerun.js";
import type { Source } from "./source.js";
import type { Finding } from "./types.js";

export const SUPPRESS_RULES: readonly RuleDef[] = [
  { id: "META-SUPPRESS-NO-REASON", tier: "R", suppressible: false },
  { id: "META-SUPPRESS-UNKNOWN", tier: "R", suppressible: false },
  // In a story frame the comment itself is refused, whatever it names (B-947; OD-53 I4-U20).
  { id: "META-SUPPRESS-IGNORED", tier: "R", suppressible: false, frame: "never" },
  { id: "META-SUPPRESS-UNUSED", tier: "R", suppressible: false },
];

/** A file-wide suppression must sit in the first 10 lines. */
export const FILE_DIRECTIVE_LINES = 10;

const DIRECTIVE = /^\s*ai4snow-disable-(next-line|line|file)\b(.*)$/s;

/** A suppression as written, with the comment's own line (for UNUSED). */
export interface Directive extends Suppression {
  at: number;
}

export interface ParsedSuppressions {
  /** Valid suppressions of suppressible rules, handed to the policy. */
  suppressions: Directive[];
  /** META findings about the comments themselves. */
  findings: Finding[];
}

export function parseSuppressions(
  comments: readonly Comment[],
  source: Source,
  rules: RuleCatalog,
  context: { protected?: boolean; frame?: boolean } = {},
): ParsedSuppressions {
  const isProtected = Boolean(context.protected);
  const neverHere = neverRules();
  const suppressions: Directive[] = [];
  const findings: Finding[] = [];
  for (const comment of comments) {
    const match = DIRECTIVE.exec(comment.value);
    if (!match) continue;
    const kind = match[1] as "next-line" | "line" | "file";
    const start = source.positionAt(comment.start);
    const end = source.positionAt(comment.end);
    const meta = (rule: string, action: Finding["action"], message: string, fix?: string): void => {
      findings.push({
        rule,
        action,
        resolve: "fix",
        line: start.line,
        column: start.column,
        snippet: source.snippet(start.line, start.column),
        message,
        ...(fix ? { fix } : {}),
      });
    };
    if (context.frame) {
      meta("META-SUPPRESS-IGNORED", "block", `An ai4snow-disable-${kind} comment: no comment lowers a finding in a story frame, and none was applied.`);
      continue;
    }
    const body = (match[2] ?? "").replace(/\*\/\s*$/, "");
    const separator = body.indexOf(" -- ");
    const ids = (separator === -1 ? body : body.slice(0, separator)).split(/[\s,]+/).filter(Boolean);
    const reason =
      separator === -1
        ? ""
        : body
            .slice(separator + 4)
            .replace(/\s+/g, " ")
            .trim();
    if (!reason) {
      meta(
        "META-SUPPRESS-NO-REASON",
        "warn",
        "A suppression comment needs a reason after ' -- '; it was not applied.",
        `// ai4snow-disable-${kind} ${ids.join(", ") || "RULE"} -- <why this is safe>`,
      );
      continue;
    }
    if (kind === "file" && start.line > FILE_DIRECTIVE_LINES) {
      meta(
        "META-SUPPRESS-IGNORED",
        "warn",
        `ai4snow-disable-file works only in the first ${FILE_DIRECTIVE_LINES} lines; it was not applied.`,
        "Move it to the top of the script.",
      );
      continue;
    }
    for (const rule of ids) {
      const def = rules.get(rule);
      if (!def) {
        meta("META-SUPPRESS-UNKNOWN", "warn", `${rule} is not a rule ID; the suppression does nothing.`);
        continue;
      }
      if (!isSuppressible(def, { protected: isProtected })) {
        const never = neverHere.has(rule);
        const flag =
          isProtected || never
            ? ""
            : def.tier === "W"
              ? "--write"
              : def.tier === "X"
                ? `--allow ${rule}, or ${rule}:<table> when the finding names one`
                : rule === HEAVY_RULE
                  ? "--allow-heavy"
                  : "";
        meta(
          "META-SUPPRESS-IGNORED",
          "warn",
          `${rule} cannot be suppressed by a comment; it was not applied.`,
          never
            ? "It is on ai-4-snow's never list, which no flag unlocks: change the script instead."
            : flag
              ? `Only the user unlocks it, on the command line (${flag}).`
              : "Change the script instead.",
        );
        continue;
      }
      const line = kind === "file" ? undefined : kind === "line" ? start.line : end.line + 1;
      suppressions.push({ rule, reason, at: start.line, ...(line !== undefined ? { line } : {}) });
    }
  }
  return { suppressions, findings };
}

const matches = (d: Directive, f: HeldFinding): boolean => d.rule === f.rule && (d.line === undefined || d.line === f.line);

/** META-SUPPRESS-IGNORED (warn) for every valid suppression that met a PERF finding a protected instance holds (B-273). */
export function heldSuppressions(directives: readonly Directive[], held: readonly HeldFinding[], source: Source): Finding[] {
  return directives
    .filter((d) => held.some((h) => matches(d, h)))
    .map((d) => ({
      rule: "META-SUPPRESS-IGNORED",
      action: "warn" as const,
      resolve: "fix" as const,
      line: d.at,
      column: 1,
      snippet: source.snippet(d.at),
      message: `${d.rule} cannot be suppressed by a comment on a protected instance; it was not applied.`,
      fix: "Make the read cheaper instead, or let the user decide on the command line.",
    }));
}

/** Unused suppressions that get a notice each; one more notice covers the ones past them. */
export const MAX_UNUSED_NOTICES = 100;

/**
 * META-SUPPRESS-UNUSED (info) for the valid suppressions that matched no finding: one each, and past
 * {@link MAX_UNUSED_NOTICES} one for the rest (FIX-075).
 */
export function unusedSuppressions(directives: readonly Directive[], applied: readonly HeldFinding[], source: Source): Finding[] {
  const unused = directives.filter((d) => !applied.some((a) => matches(d, a)));
  const notice = (at: number, message: string): Finding => ({
    rule: "META-SUPPRESS-UNUSED",
    action: "info",
    resolve: "fix",
    line: at,
    column: 1,
    snippet: source.snippet(at),
    message,
  });
  const findings = unused.slice(0, MAX_UNUSED_NOTICES).map((d) => notice(d.at, `The suppression of ${d.rule} matched no finding; remove it.`));
  const rest = unused.slice(MAX_UNUSED_NOTICES);
  if (rest.length) {
    const first = rest[0]!.at;
    const last = rest.at(-1)!.at;
    const lines = first === last ? `line ${first}` : `between lines ${first} and ${last}`;
    const matched = rest.length === 1 ? "1 more suppression" : `${rest.length} more suppressions`;
    findings.push(
      notice(
        first,
        `Past the ${MAX_UNUSED_NOTICES} reported one by one, ${matched} (${lines}) matched no finding; remove ${rest.length === 1 ? "it" : "them"}.`,
      ),
    );
  }
  return findings;
}
