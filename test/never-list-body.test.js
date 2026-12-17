// The never list over the script of a literal `javascript:` value in a query (FIX-113): every
// registered place reads each matcher's refused cases and neighbours as such a script, in each
// form a query takes it, with the places and cases test/never-list.test.js judges as scripts
// (never-list-places.mjs). Apart from test/never-list.test.js so that each file stays
// well under the per-file timeout.
// FIX-222 split it in two: this file runs every other row, matcher and place from the first, never-list-body-2.test.js
// the others and FIX-265's case, and test/support/never-body.mjs holds what both read; test/split-parts.test.js checks
// that each runs once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NEVER_LIST } from "../build/never/index.js";
import { PLACES, applies } from "./never-list-places.mjs";
import { BODY_FORMS, BODY_PLACES, bodyPart } from "./support/never-body.mjs";

// ---------------------------------------------------------------------------------------
// The script of a javascript: value in a query (FIX-113)

test("every registered place reads a javascript: value's script, with a refused case and a neighbour per row (FIX-113)", () => {
  assert.deepEqual(Object.keys(BODY_PLACES).sort(), Object.keys(PLACES).sort());
  for (const row of NEVER_LIST.rows) {
    for (const matcher of row.match) {
      for (const [place, check] of Object.entries(PLACES)) {
        if (!applies(row, matcher, check) || (check.applies && !check.applies(matcher))) continue;
        const cases = BODY_PLACES[place].cases(matcher);
        assert.ok(cases.refused.length > 0 && cases.neighbour.length > 0, `${row.id} ${matcher.id} × ${place}`);
      }
    }
  }
});

for (const [row, matcher, place] of bodyPart(1, 2)) {
  test(`${row.id} (${matcher.id}) at the ${place}, in a javascript: value's script: refused whatever the flags, and its neighbour passes (FIX-113)`, () => {
    const { cases, refuses, passes } = BODY_PLACES[place];
    const { refused, neighbour } = cases(matcher);
    for (const form of Object.keys(BODY_FORMS)) {
      for (const body of refused) refuses(row, body, form);
      for (const body of neighbour) passes(row, body, form);
    }
  });
}
