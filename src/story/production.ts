// The production property in a story frame (B-969, PROD-IN-FRAME; OD-54 I4-Q14): only an explicit
// `false` passes. Pure: every value is an input. The wrapper applies the same rule before the
// script's first line (src/prelude/production.ts, `inFrame`), and a refusal's text is the wrapper's.
//
// A value here is B-268's parse, as the meta marker carries it: "true", "false", or undefined for
// anything else (missing, empty, unreadable, `0`). Text nobody parsed (" False ") is not `false`.
import { PRODUCTION_MESSAGE, PRODUCTION_PROPERTY, PRODUCTION_UNKNOWN_MESSAGE } from "../prelude/production.js";
import type { FrameFact } from "./frame.js";

/** B-268's parse of the property; undefined or null when it is unknown or was never read. */
export type ProductionValue = string | null | undefined;

/** The refusal of `precondition: production | production-unknown` (exit 3, `ran: "no"`). */
export interface ProductionRefusal {
  kind: "production" | "production-unknown";
  message: string;
  property: typeof PRODUCTION_PROPERTY;
}

const refusal = (kind: ProductionRefusal["kind"]): ProductionRefusal => ({
  kind,
  message: kind === "production" ? PRODUCTION_MESSAGE : PRODUCTION_UNKNOWN_MESSAGE,
  property: PRODUCTION_PROPERTY,
});

/** Whether a frame may open or post on this value: null when it may, else the refusal. */
export function productionInFrame(value: ProductionValue): ProductionRefusal | null {
  if (value === "false") return null;
  return refusal(value === "true" ? "production" : "production-unknown");
}

/** The production facts of a frame's `platform` block (B-908). */
export interface ProductionFacts {
  /** The value read at opening. */
  production: FrameFact;
  /** The last value live.json held before the opening read; null when it held none. */
  productionBefore: FrameFact;
}

const fact = (value: ProductionValue): FrameFact => ({ value: value === "true" || value === "false" ? value : null, source: "property" });

/** The record of both values, so the report shows a `true` the person changed to `false` before opening. */
export function productionFacts(opening: ProductionValue, before: ProductionValue): ProductionFacts {
  return { production: fact(opening), productionBefore: fact(before) };
}

/**
 * What a POST's reading does to the frame. `revoke`: a `revoked` line with the reason; a revoked
 * frame never resumes. `pause`: refuse what comes next and pause (B-920). `refuse`: outside a frame
 * only, B-268's refusal. The message tells of the frame and never of what the POST did: the answer
 * may have been cut short after a write, and the POST's own `ran` says that.
 */
export type ProductionChange =
  | { action: "go-on" }
  | { action: "revoke"; reason: "production"; message: string }
  | { action: "pause"; reason: "production-unknown" | "frame-production"; message: string }
  | { action: "refuse"; refusal: ProductionRefusal };

const CHANGE = {
  revoke: `The instance now says it is production (${PRODUCTION_PROPERTY} is true), so this frame is revoked and never resumes; going on needs a new revision. The CLI never sets this property: the person sets it to false in the instance UI.`,
  unknown: `The last answer did not report ${PRODUCTION_PROPERTY} as true or false, and a story frame needs an explicit false, so this frame pauses. The CLI never sets this property: the person checks it in the instance UI and sets it to false there.`,
  frame: `This frame does not record ${PRODUCTION_PROPERTY} as false at its opening, so it does not go on; a new revision reads it again.`,
} as const;

/** `productionChange`'s first argument for a run with no frame. A value of its own: a frame with no production fact is not "outside". */
export const OUTSIDE_FRAME: unique symbol = Symbol("outside a frame");

/**
 * Judges the value a POST reported against the frame's own (`platform.production.value`), or
 * `OUTSIDE_FRAME`. A frame that holds anything but `false` could not have opened, so it does not
 * go on either, whatever the instance says now. `observed` is the run result's `production`.
 * Only for a POST that was answered or may have run: one that never left reports nothing of the instance.
 */
export function productionChange(frameValue: ProductionValue | typeof OUTSIDE_FRAME, observed: ProductionValue): ProductionChange {
  if (frameValue === OUTSIDE_FRAME) return observed === "true" ? { action: "refuse", refusal: refusal("production") } : { action: "go-on" };
  if (observed === "true") return { action: "revoke", reason: "production", message: CHANGE.revoke };
  if (observed !== "false") return { action: "pause", reason: "production-unknown", message: CHANGE.unknown };
  return frameValue === "false" ? { action: "go-on" } : { action: "pause", reason: "frame-production", message: CHANGE.frame };
}
