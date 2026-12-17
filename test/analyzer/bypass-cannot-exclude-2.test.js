// The bypass suite's FIX-112 cases, part 2 of 2: every other row of each of its tables, from the second, and the check
// of the tables (FIX-222; bypass-cannot-exclude-1.test.js has the section's other tests and the other rows,
// test/support/cannot-exclude.mjs the tables; test/split-parts.test.js checks that each row runs once).
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze } from "../support/bypass.mjs";
import { assertCannotExclude, WALK_CASES, SCAN_CASES, WALK_FAILURE_CASES, RAW_CASES, CANNOT_EXCLUDE_TABLES, half } from "../support/cannot-exclude.mjs";

// ---------------------------------------------------------------------------------------
// FIX-112: what the analysis cannot complete or resolve is refused on every profile. When the walk
// or the text scan cannot complete (a stack it overflows, a bound it reaches) or cannot resolve a
// name a never-list row may match (a method name built at run time, a member read by reflection, a
// table argument past a limit, an operand the scan stops reading), the never list cannot be
// excluded: the run is refused on every profile, and no flag sends it, not --force, --write,
// --allow or --allow-protected. One table of cases per path, each judged as a run is under every
// flag set on both profiles; a later finding of this kind is a new case of a table. Inert rows
// (OD-64): fictional names, and an undefined call first.

for (const [path, cases, raw] of CANNOT_EXCLUDE_TABLES) {
  for (const [how, script, expected] of half(cases, 2)) {
    test(`what the analysis cannot complete or resolve is refused on every profile: ${path}, ${how}`, () => assertCannotExclude(script, expected, raw));
  }
}

test("what the analysis cannot complete or resolve is refused on every profile: each path's table holds the forms", () => {
  assert.ok(WALK_CASES.length >= 70 && SCAN_CASES.length >= 70 && WALK_FAILURE_CASES.length >= 20 && RAW_CASES.length >= 9);
  // A row of the walk-failure table is judged by the scan: the walk fails on each.
  for (const [how, script] of WALK_FAILURE_CASES)
    assert.ok(
      analyze(script).some((f) => f.rule === "ANALYZER-INTERNAL"),
      how,
    );
});
