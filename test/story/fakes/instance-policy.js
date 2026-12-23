const NONE = { present: false, sha256: null, keys: [], writes: null, mode: null, fault: null };

/** Knows one key, one writes and one mode, each as `key=value` and nothing else; the rest is malformed. */
/** @type {import("../../../src/instance-policy.js").InstancePolicyApi} */
export const fake = {
  parsePolicy(text) {
    if (text === null || text === "") return NONE;
    if (typeof text !== "string") return { ...NONE, present: true, mode: "off", fault: "malformed" };
    const pairs = Object.fromEntries(text.split("; ").map((part) => part.split("=")));
    const known = Object.keys(pairs).every((key) => ["keys", "writes", "mode"].includes(key));
    /** @type {import("../../../src/instance-policy.js").InstancePolicy} */
    const policy = { ...NONE, present: true, sha256: "0".repeat(64) };
    if (!known) return { ...policy, mode: /no-copy|\boff\b/i.test(text) ? "off" : "read-only", fault: "malformed" };
    if (pairs.mode === "off" || pairs.mode === "no-copy") return { ...policy, mode: "off" };
    if (pairs.mode) return { ...policy, mode: "read-only", fault: "unsupported" };
    return { ...policy, keys: pairs.keys ? pairs.keys.split(",") : [], writes: pairs.writes === "story-only" ? "story-only" : null };
  },
  check(text, ask) {
    const policy = fake.parsePolicy(text);
    if (policy.mode === "off") return policy.fault ?? "mode";
    if (ask.ask === "read") return null;
    if (policy.fault) return policy.fault;
    if (ask.ask === "write") return policy.writes ? "writes" : null;
    if (!policy.keys.includes(ask.keyFp)) return "key";
    if (ask.ask === "open") return policy.writes && ask.profileWrites === "story-only" ? null : "story-only";
    return ask.signed === text ? null : "changed";
  },
};
