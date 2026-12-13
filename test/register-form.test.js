// The register form of the decisions log (FIX-036; OD-58 I4-Q29): the passages of D2's reason,
// OD-27's Q21, OD-28 and OD-50 that narrated the validation window's use, the pause or data that
// reached a model provider are register lines: "read-only checks on one instance of family
// <family> under a charter; agent runs need the instance owner's written authorisation; paused
// until it exists". The phrases FIX-036 removed are listed only hashed, in the identifier gate's
// list format (`node scripts/identifier-gate.mjs hash`), so this file does not restate them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createMatcher } from "../scripts/identifier-gate.mjs";

const log = readFileSync(new URL("../docs/DECISIONS.md", import.meta.url), "utf8");

const REMOVED = `
ai4snow-denylist-v1 d1ab20107013c712af6eec1387d942b7936d1bb29c4bb401fbf616da76cde305
46 c698 851d0ab1172c9335a5d5fe95bcc3d445bc6bbf8713bb84408b51d198135e0f62
44 d56d a784eb289cba6993a2ae222a100338267bcc634d99b30ac6a3a4d5fad5756cec
35 0880 0b7380f89383dd598528ce78098c3927fc074080877daabc9a16fc9ca334c2a8
61 1034 07c5ecb92e6f2d282eacb1aee9d606cc086ed316610178dd202b25904da2871a
45 9a38 7797abe05620a7d217f9ce843f4716cfbb8aa8e481d057ddecb3a18b2d6ee221
80 31dd be1cc4059dfadd2065977b3c49ef17985c508593db9c16ab87d932970d333e93
38 a1cf 4119e80c721a4b3c0f5915793c17b1cf307d63d220922b851152f2510dfdebcc
44 5804 28d9f6de6678da36d9691f2ecf954526b79176f77202058ab545dc8a416b97da
40 93b7 61957d7736ea49883f1b9fbeada2f9990214d0e996bd29a2e392576689fe398d
`;

const REGISTER = "read-only checks on one instance of family `<family>` under a charter";
const AUTHORISATION = "agent runs need the instance owner's written authorisation";

/** An entry's text, from its heading to the next one, with white space collapsed. */
function entry(id) {
  const start = log.indexOf(`\n### ${id} — `);
  assert.ok(start >= 0, `${id} is in the log`);
  const end = log.indexOf("\n### ", start + 1);
  return log.slice(start, end === -1 ? undefined : end).replace(/\s+/g, " ");
}

test("D2, OD-27, OD-28 and OD-50 carry the register line, a Status pointer and a marker (OD-58 I4-Q29)", () => {
  for (const id of ["D2", "OD-27", "OD-28", "OD-50"]) {
    const text = entry(id);
    assert.ok(text.includes(REGISTER), `${id}: the register line`);
    const status = text.slice(text.indexOf("**Status:**"), text.indexOf("**Decision:**") === -1 ? undefined : text.indexOf("**Decision:**"));
    assert.match(status, /OD-58 \(I4-Q29/, `${id}: its Status line names OD-58 (I4-Q29)`);
    assert.match(text, /\[amended by (?:[^\]]*, )?OD-58 \(I4-Q29\)\]/, `${id}: an inline marker`);
  }
  for (const id of ["D2", "OD-28", "OD-50"]) assert.ok(entry(id).includes(AUTHORISATION), `${id}: the authorisation`);
});

test("the log holds none of the narrative phrases FIX-036 removed", () => {
  const hits = createMatcher(REMOVED).scan(log);
  assert.deepEqual(
    hits.map((hit) => `line ${hit.line}: removed phrase ${hit.entry}`),
    [],
  );
});
