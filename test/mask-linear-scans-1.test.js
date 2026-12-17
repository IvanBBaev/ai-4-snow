// FIX-002's scans stay linear (FIX-132) in a text and in a URL; test/mask-linear-scans-2.test.js has the other two
// readings, split by their time (FIX-246: a file should take under 80 s under coverage).
import { maskText, maskUrl } from "../build/mask/index.js";
import { scansStayLinear } from "./support/mask-scans.mjs";

for (const [what, mask] of [
  ["a text", (text) => maskText(text)],
  ["a URL", (text) => maskUrl(text)],
])
  scansStayLinear(what, mask);
