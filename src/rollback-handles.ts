// B-028 (OD-42, OD-61): the handles of a write run, read from the instance in the run's own
// session: the history row's `rollback_context` and the two retention properties. The script that
// reads them is generated here and read-only; what comes back is instance text, checked before
// it is used. A date comes from its property, else from the family default that
// horizon-defaults.json records (each entry cites its register row), else it is "unknown".

import defaultsData from "./horizon-defaults.json" with { type: "json" };
import type { ExecResult } from "./runner.js";
import { UNKNOWN_DATE, type Reversible } from "./rollback-text.js";

/** The rollback context's expiry, in days. */
export const ROLLBACK_PROPERTY = "glide.rollback.expiration_days_scripts_bg";
/** The execution history's retention, in days; B-145 names the platform's own property (provisional). */
export const HISTORY_PROPERTY = "glide.script_execution_history.retention_days";

const DAY_MS = 86_400_000;
const SYS_ID = /^[0-9a-f]{32}$/i;
/** A retention is a whole number of days; anything else is not a date. */
const DAYS = /^[1-9][0-9]{0,3}$/;

export interface HorizonDefault {
  property: string;
  family: string;
  days: number;
  /** False until B-145 observes the value on a PDI. */
  verified: boolean;
  /** The platform-facts register row the entry cites. */
  register: string;
  source: string;
}

export const HORIZON_DEFAULTS: readonly HorizonDefault[] = defaultsData.entries;

export type DateSource = "property" | "family-default";

export interface Handles {
  historyId: string;
  rollbackContext?: string;
  reversible: Reversible;
  rollbackUntil: string;
  rollbackUntilSource?: DateSource;
  historyExpires: string;
  historyExpiresSource?: DateSource;
  warnings: string[];
}

export const isSysId = (value: unknown): value is string => typeof value === "string" && SYS_ID.test(value);

/** The read-only script that reads the run's history row and the two properties. `historyId` is a sys_id, never free text. */
export function followUpScript(historyId: string): string {
  if (!SYS_ID.test(historyId)) throw new Error("the history id is not a sys_id");
  return [
    "var out = { row: 'missing', build: null, props: {} };",
    "try {",
    "  var h = new GlideRecord('sys_script_execution_history');",
    `  if (h.get('${historyId}')) { out.row = { context: String(h.getValue('rollback_context') || '') }; }`,
    "} catch (e) { out.row = 'unreadable'; }",
    "try { out.build = gs.getProperty('glide.buildtag'); } catch (e) { out.build = null; }",
    `var names = ['${ROLLBACK_PROPERTY}', '${HISTORY_PROPERTY}'];`,
    "for (var i = 0; i < names.length; i++) {",
    "  try { var v = gs.getProperty(names[i]); out.props[names[i]] = v === null || v === undefined ? { state: 'absent' } : { state: 'set', value: String(v) }; }",
    "  catch (e) { out.props[names[i]] = { state: 'unreadable' }; }",
    "}",
    "return out;",
  ].join("\n");
}

/** The release family of a build tag (`glide-<family>-<date>__patch<n>-…`), lower case. */
export function familyOf(build: unknown): string | undefined {
  return typeof build === "string" ? /^glide-([a-z]+)-/i.exec(build)?.[1]?.toLowerCase() : undefined;
}

interface Read {
  row: "missing" | "unreadable" | { context: string };
  build?: unknown;
  props: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The follow-up's answer, or undefined when it is not the shape the script returns. */
function readAnswer(follow: ExecResult | undefined): Read | undefined {
  if (!follow?.ok || follow.result === undefined || !isRecord(follow.result) || !isRecord(follow.result.props)) return undefined;
  const { row, build, props } = follow.result;
  if (row === "missing" || row === "unreadable") return { row, build, props };
  if (isRecord(row) && typeof row.context === "string") return { row: { context: row.context }, build, props };
  return undefined;
}

function horizon(read: Read | undefined, property: string, at: number, defaults: readonly HorizonDefault[]): { date: string; source?: DateSource } {
  if (!read) return { date: UNKNOWN_DATE };
  const state = read.props[property];
  if (!isRecord(state)) return { date: UNKNOWN_DATE };
  if (state.state === "set") {
    const days = typeof state.value === "string" && DAYS.test(state.value.trim()) ? Number(state.value) : undefined;
    return days === undefined ? { date: UNKNOWN_DATE } : { date: new Date(at + days * DAY_MS).toISOString(), source: "property" };
  }
  if (state.state !== "absent") return { date: UNKNOWN_DATE };
  const family = familyOf(read.build);
  const entry = family ? defaults.find((candidate) => candidate.property === property && candidate.family === family) : undefined;
  return entry ? { date: new Date(at + entry.days * DAY_MS).toISOString(), source: "family-default" } : { date: UNKNOWN_DATE };
}

/**
 * The handles of one write run. `headerContext` is the rollback link of the page's status header:
 * only a cross-check of the history row's context (a mismatch warns, the row wins); it stands in
 * for the row only when the row could not be read and the run asked for rollback recording
 * (`requested`). `at` is the run's time in milliseconds, from the CLI's clock.
 */
export function resolveHandles(input: {
  historyId: string;
  headerContext?: string;
  requested: boolean;
  followUp?: ExecResult;
  at: number;
  defaults?: readonly HorizonDefault[];
}): Handles {
  const { historyId, headerContext, requested, at, defaults = HORIZON_DEFAULTS } = input;
  const read = readAnswer(input.followUp);
  const warnings: string[] = [];
  const rollbackUntil = horizon(read, ROLLBACK_PROPERTY, at, defaults);
  const historyExpires = horizon(read, HISTORY_PROPERTY, at, defaults);
  const dates = {
    rollbackUntil: rollbackUntil.date,
    ...(rollbackUntil.source ? { rollbackUntilSource: rollbackUntil.source } : {}),
    historyExpires: historyExpires.date,
    ...(historyExpires.source ? { historyExpiresSource: historyExpires.source } : {}),
  };
  if (!read || read.row === "unreadable" || read.row === "missing") {
    const why = !read ? "the follow-up read did not answer" : read.row === "missing" ? "the history row was not found" : "the history row could not be read";
    warnings.push(`rollback handles: ${why}, so whether the run can be rolled back is unknown`);
    return {
      historyId,
      ...(headerContext && requested ? { rollbackContext: headerContext.toLowerCase() } : {}),
      reversible: "unknown",
      ...dates,
      warnings,
    };
  }
  const context = SYS_ID.test(read.row.context) ? read.row.context.toLowerCase() : "";
  if (read.row.context !== "" && context === "") warnings.push("rollback handles: the history row's rollback_context is not a sys_id and was ignored");
  if (headerContext && headerContext.toLowerCase() !== context) {
    warnings.push(
      context
        ? `the page's status header links rollback context ${headerContext}, but the execution history row names ${context}; the row is used`
        : `the page's status header links rollback context ${headerContext}, but the execution history row names none; the row is used`,
    );
  }
  return { historyId, ...(context ? { rollbackContext: context } : {}), reversible: context ? "run" : "none", ...dates, warnings };
}
