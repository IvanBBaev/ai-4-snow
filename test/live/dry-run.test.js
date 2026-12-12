// Every live scenario body against its replay fixture (test/live/fixtures, B-109
// format), offline. Runs in `npm test`, so a body cannot rot while the live tier is off.
import { test } from "node:test";
import { replayTier } from "./harness.mjs";
import { SCENARIOS } from "./scenarios.mjs";

const target = replayTier();

for (const scenario of SCENARIOS) {
  test(`dry run: ${scenario.title}`, async (t) => {
    let onHang;
    if (scenario.replay?.hang) {
      // The held request would wait out --timeout in real time; advance the clock instead.
      t.mock.timers.enable({ apis: ["setTimeout"] });
      onHang = () => t.mock.timers.tick(290_000);
    }
    const session = target.open(scenario, { onHang });
    await scenario.body(session);
    session.finish();
  });
}
