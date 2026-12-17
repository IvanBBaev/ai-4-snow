// FIX-248's line reading, in time linear in the text, at the sizes of a tier: test/mask-linear-scans-3.test.js runs the small
// ones, test/mask-linear-lines.perf.js (`npm run test:perf`) the full ones.
import { test } from "node:test";
import { maskLogLine, maskScript, maskText } from "../../build/mask/index.js";
import { assertLinear } from "./timing.mjs";

/** The sizes of each reading, `[small, large]`, and whether the shape that needs a text over 256 KB is run (the full tier only). */
export function linesStayLinear(title, { script, condition, log, past256KB }) {
  test(title, () => {
    const fill = (unit) => (size) => unit.repeat(Math.ceil(size / unit.length));
    const shapes = {
      "literals on one line": (size) => `token = ${fill("f('a1b2', \"c3d4\") + ")(size)}0`,
      "names, each with literals": (size) => fill("token = 'a' + \"b\" + 'c1d2'; x = [1, 'e3'];\n")(size),
      "unclosed quotes on a line that names a secret": (size) => `token = ${fill("'a ")(size)}`,
      "comments and quotes": (size) => `token = x ? ${fill('/* \' */ "a" : ')(size)}z`,
      "operators glued to names": (size) => fill("u_tokenCONTAINS a1b2^u_passwordSAMEAS c3d4^")(size),
      "digits after names": (size) => fill("pwd12345: a1b2 token   : c3d4 ")(size),
      "closers before a colon": (size) => `token${fill("]")(size)}: a1b2`,
      "word operators with no end": (size) => fill("u_tokenCONTAINS a1b2 u_tokenLIKE \\u0041 ")(size),
      ...(past256KB ? { "stray signs past 256 KB": (size) => `${"x = 1;\n".repeat(40000)}${fill("token = a b @ c1 \n")(size)}` } : {}),
    };
    for (const [name, input] of Object.entries(shapes))
      for (const [what, mask, sizes] of [
        ["the journal's script", (text) => maskScript(text).value, script],
        ["a condition", (text) => maskText(text), condition],
        ["a log line", (text) => maskLogLine(text).value, log],
      ])
        assertLinear((text) => (mask("x"), mask(text)), input, sizes, 10, `${name} as ${what}`);
  });
}
