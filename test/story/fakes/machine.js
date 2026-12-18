import { state } from "./examples.js";

/** @type {import("../../../src/story/machine.js").MachineApi} */
export const fake = {
  // FIX-236: a step exists from its first card line and is keyed by the name that line carries, in the order of those
  // lines; a preview whose card was refused names no step.
  fold: (events) => ({
    ...state,
    steps: [...new Set(events.flatMap((event) => (event.type === "card" ? [event.step] : [])))].map((step) => ({
      step,
      state: /** @type {const} */ ("previewed"),
    })),
  }),
  guard: (_state, verb) => (verb === "apply" ? { kind: "precondition", reason: "approval" } : null),
};
