// The never list over the script of a literal `javascript:` value in a query (FIX-113): every
// registered place reads each matcher's refused cases and neighbours as such a script, in each
// form a query takes it, with the places and cases test/never-list.test.js judges as scripts
// (never-list-places.mjs). Apart from test/never-list.test.js so that each file stays
// well under the per-file timeout.
// Four files share the query cases. The split-parts suite checks their combined coverage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NEVER_LIST } from "../build/never/index.js";
import { PLACES, applies } from "./never-list-places.mjs";
import { BODY_PLACES, registerBodies } from "./support/never-body.mjs";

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

registerBodies(test, 1);
