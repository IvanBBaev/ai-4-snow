// Query cases, part two, and the global object checks (FIX-265).
import { test } from "node:test";
import assert from "node:assert/strict";
import { RHINO, judge } from "./never-list-places.mjs";
import { BODY_FORMS, QUERY_FLAGS, registerBodies } from "./support/never-body.mjs";

// ---------------------------------------------------------------------------------------
// The script of a javascript: value in a query (FIX-113)

registerBodies(test, 2);

// ---------------------------------------------------------------------------------------
// A value's script after the script around it changes the global object (FIX-265)

/** The script around the query replaces the record class on the global object first (inert, OD-64: the same table goes on). */
const REPLACED_CLASS = "var kgfixReal = GlideRecord;\nglobal.GlideRecord = function (t) { return new kgfixReal(t); };\n";

test("FIX-265: in each form a query takes a javascript: value, the value's write after the script replaces the record class is refused whatever the flags, on both paths; without the replacement, and a read, keep their verdicts", () => {
  const write = "var kgfixG = new GlideRecord('x_kg_t'); kgfixG.deleteMultiple();";
  const read = "var kgfixR = new GlideRecord('x_kg_t'); kgfixR.query(); kgfixR.next();";
  const held = (verdict) => verdict.findings.filter((f) => f.rule === "WRITE-UNRESOLVED-TABLE" && f.resolve === "none");
  for (const [form, make] of Object.entries(BODY_FORMS)) {
    for (const path of ["", RHINO]) {
      for (const flags of QUERY_FLAGS) {
        const at = `${form}${path ? ", text scan" : ""}: ${JSON.stringify(flags)}`;
        const verdict = judge(path + REPLACED_CLASS + make(write), { ...flags, ...(path ? { allow: [...(flags.allow ?? []), "ES-RHINO-EXT"] } : {}) });
        assert.equal(verdict.decision, "block", at);
        assert.ok(held(verdict).length > 0, at);
        assert.deepEqual(held(judge(path + make(write), flags)), [], at);
        // FIX-285 review round 3: the replacement hands each record it makes to callers the analyzer does not see, held there.
        const ofValue = (verdict) => held(verdict).filter((f) => !f.snippet.includes("global.GlideRecord = function"));
        assert.deepEqual(ofValue(judge(path + REPLACED_CLASS + make(read), flags)), [], at);
      }
    }
  }
});
