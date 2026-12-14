import { state } from "./examples.js";

/** @type {import("../../../src/story/machine.js").MachineApi} */
export const fake = {
  fold: () => state,
  guard: (_state, verb) => (verb === "apply" ? { kind: "precondition", reason: "approval" } : null),
};
