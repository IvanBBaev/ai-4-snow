// FIX-002's scans stay linear (FIX-132) in an encoded query and in a log line, and FIX-144's script and condition are
// read in time linear in their length; test/mask-linear-scans-1.test.js has the other two readings (FIX-246).
import { test } from "node:test";
import assert from "node:assert/strict";
import { maskScript, maskText } from "../build/mask/index.js";
import { redactLogs } from "../build/redact.js";
import { scansStayLinear } from "./support/mask-scans.mjs";
import { assertLinear } from "./support/timing.mjs";

for (const [what, mask] of [
  ["an encoded query", (text) => maskText(text, "query")],
  ["a log line", (text) => redactLogs([text])],
])
  scansStayLinear(what, mask);

test("a script or a condition that parses and names a secret is read as code and as a log line in time linear in its length, and no value glued to code shows (FIX-144)", () => {
  // Statements with a value glued to the call after it and a term in a call's argument; each value its own.
  const unit = (i) =>
    `u_api_key=Zq7m${i.toString(36)}qgr.addEncodedQuery("u_secret=Zq7n${i.toString(36)}q^active=true");\nu_token=Zq7o${i.toString(36)}qgr.query();\n`;
  const input = (size) => {
    let text = "";
    for (let i = 0; text.length + unit(i).length <= size; i++) text += unit(i);
    return text;
  };
  // Both sizes are parsed (MAX_PARSED in src/mask/broken.ts: a script up to 256 KB, a condition up to 16 KB). The masking
  // keeps the last text it parsed, so another one comes between two runs of the same.
  for (const [what, mask, sizes] of [
    ["the journal's script", (text) => maskScript(text).value, [1 << 12, 1 << 17]],
    ["a condition", (text) => maskText(text), [1 << 10, 1 << 14]],
  ]) {
    const masked = assertLinear((text) => (mask("x"), mask(text)), input, sizes, 10, what);
    assert.doesNotMatch(masked, /Zq7[mno][0-9a-z]+q/, `${what}: a value shows`);
  }
});
