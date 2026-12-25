// FIX-329: what the writes of a variable come to is read once, not again at each of its reads. A file of its own, as the
// other growth tests: test/analyzer/kb-conditions.test.js holds those of FIX-198, which first showed the cost.
import { test } from "node:test";
import { judgeScript } from "../../build/analyzer/verdict.js";
import { assertLinear } from "../support/timing.mjs";

const judge = (text) =>
  judgeScript(text, {
    flags: { write: true, reason: "r", allow: ["WRITE-UNFILTERED-BULK"], force: false, allowProtected: false },
    context: { protected: false },
    includeInfo: true,
    all: true,
  });
const lines = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join("\n");
const RECORD = "new GlideRecord('incident')";

/** Scripts that write one variable n times and read it n times: each read asked every write before. */
const FORMS = {
  "a counter that is a key": (n) => `var o = {};\nvar v = 0;\n${lines(n, () => "v = v + 1;\no[v] = 1;\no[v + 1] = 1;")}`,
  "two counters that make a key": (n) => `var o = {};\nvar v = 0;\nvar w = 0;\n${lines(n, () => "v = 0;\nw = 1;\no[v + w] = 1;")}`,
  "a key taken from other variables": (n) => `var o = {};\nvar v;\n${lines(n, (i) => `var w${i} = 1;\nv = w${i};\no[v] = 1;`)}`,
  "a variable that is called": (n) => `var gr = ${RECORD};\nvar v;\n${lines(n, () => "v = gr.getValue('number');\nv();")}`,
  "a variable that others hold": (n) => `var v;\n${lines(n, (i) => `v = 0;\nvar z${i} = v;\ngs.info(z${i});`)}`,
  "a record made again and written": (n) => `var v;\n${lines(n, () => `v = ${RECORD};\nv.update();`)}`,
  "a constructor set again": (n) => `var v;\n${lines(n, () => "v = function () {};\nnew v('incident');")}`,
};
for (const [what, script] of Object.entries(FORMS)) {
  test(`the cost stays linear in the writes and the reads of ${what}`, () => assertLinear(judge, script, [300, 4_800], 3, what));
}
