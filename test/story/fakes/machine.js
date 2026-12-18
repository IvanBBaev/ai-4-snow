import { state } from "./examples.js";

/** @type {import("../../../src/story/machine.js").MachineApi} */
export const fake = {
  // FIX-236: each step keyed by the name its journal lines carry, in the order the journal first names it; a decision's
  // line may name a row (OD-54 I4-Q17), so it names no step.
  fold: (events) => {
    const names = [...new Set(events.flatMap((event) => ("step" in event && event.type !== "decide" ? [event.step] : [])))];
    return names.length === 0 ? state : { ...state, steps: names.map((step) => ({ step, state: /** @type {const} */ ("previewed") })) };
  },
  guard: (_state, verb) => (verb === "apply" ? { kind: "precondition", reason: "approval" } : null),
};
