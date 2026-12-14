/** @type {import("../../../src/instance-policy.js").InstancePolicyApi} */
export const fake = { check: (instance) => (instance === "demo-instance" ? null : "unsupported") };
