// FIX-248's line reading at the full sizes (the perf tier: one file at a time, after the main suite), also on a text past 256 KB.
import { linesStayLinear } from "./support/mask-lines-linear.mjs";

linesStayLinear("a script line that names a secret has every literal on it masked in time linear in the line, at the full sizes (FIX-248)", {
  script: [1 << 12, 1 << 15],
  condition: [1 << 10, 1 << 13],
  log: [1 << 12, 1 << 15],
  past256KB: true,
});
