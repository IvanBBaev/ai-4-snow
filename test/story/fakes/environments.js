/** @type {import("../../../src/environments.js").EnvironmentsApi} */
export const fake = { roleOf: (instance) => (instance === "demo-instance" ? "pdi" : null) };
