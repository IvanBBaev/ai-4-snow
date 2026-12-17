// FIX-248's line reading is masked in time linear in the text, in every reading, at the small sizes; the full sizes, and the
// shape past 256 KB, are in test/mask-linear-lines.perf.js (`npm run test:perf`). FIX-002's scans are in
// test/mask-linear-scans-1.test.js and test/mask-linear-scans-2.test.js, the merge's shapes in test/mask-linear.test.js; a file
// of its own keeps each under the runner's timeout on the gate, where it takes about four times as long as it does locally.
import { linesStayLinear } from "./support/mask-lines-linear.mjs";

linesStayLinear("a script line that names a secret has every literal on it masked in time linear in the line, in every reading (FIX-248)", {
  script: [1 << 11, 1 << 14],
  condition: [1 << 9, 1 << 12],
  log: [1 << 11, 1 << 14],
  past256KB: false,
});
