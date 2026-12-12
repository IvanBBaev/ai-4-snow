// The live tier: every scenario against the PDI named by AI4SNOW_LIVE_INSTANCE.
// Skipped (with the reason) unless `npm run test:live` runs it with that variable set;
// refuses to start on a protected, non-PDI or non-allow-listed profile. See README.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { liveTier, resolveLiveTier } from "./harness.mjs";
import { SCENARIOS } from "./scenarios.mjs";

const tier = resolveLiveTier();
const skip = tier.state === "ready" ? false : tier.state === "skip" ? tier.reason : `the live tier refused to start: ${tier.reason}`;
const target = tier.state === "ready" ? liveTier(tier) : undefined;

test("live tier preflight", { skip: tier.state === "skip" ? tier.reason : false }, () => {
  if (tier.state === "refuse") assert.fail(`the live tier refuses to start: ${tier.reason}`);
});

for (const scenario of SCENARIOS) {
  test(`live: ${scenario.title}`, { skip }, async (t) => {
    const session = target.open(scenario);
    try {
      await scenario.body(session);
    } finally {
      const recorded = session.finish();
      if (recorded) t.diagnostic(recorded.summary.trimEnd());
    }
  });
}
