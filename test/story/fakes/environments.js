/** @type {Map<unknown, import("../../../src/story/frame.js").RoleKinds>} */
const ANSWERS = new Map([
  ["pdi", { kinds: "frame", requires: [] }],
  ["dev", { kinds: "frame", requires: [] }],
  ["test", { kinds: ["data"], requires: ["notifications-off", "authorisation-record"] }],
]);

/** @type {import("../../../src/environments.js").EnvironmentsApi} */
export const fake = {
  roleOf: (instance) => (instance === "demo-instance" ? "pdi" : null),
  kindsFor: (role, signals) => structuredClone((signals?.production === true ? undefined : ANSWERS.get(role)) ?? { kinds: [], requires: [] }),
};
