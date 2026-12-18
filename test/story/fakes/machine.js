import { state } from "./examples.js";

/** @type {import("../../../src/story/machine.js").MachineApi} */
export const fake = {
  // FIX-236: a step exists from its first card line and is keyed by the name that line carries; its place is that of its
  // latest card line, and a preview whose card was refused names no step.
  fold: (events) => {
    /** @type {string[]} */
    const names = [];
    for (const event of events) {
      if (event.type !== "card") continue;
      const at = names.indexOf(event.step);
      if (at !== -1) names.splice(at, 1);
      names.push(event.step);
    }
    return { ...state, steps: names.map((step) => ({ step, state: /** @type {const} */ ("previewed") })) };
  },
  guard: (_state, verb) => (verb === "apply" ? { kind: "precondition", reason: "approval" } : null),
};
