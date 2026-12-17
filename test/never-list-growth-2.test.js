// FIX-065's growth forms, part 2 of 2: a listed table's name split in two that reaches a table argument through a
// variable that grows, judged for every listed table of every row (FIX-154 split them out of test/never-list.test.js
// byte-identically, as its rows multiply them; test/never-list-growth-parts.test.js checks that each form runs once).
import { test } from "node:test";
import { neverRows } from "../build/never/index.js";
import { BODY, RHINO, assertRefused, fieldOf, judge, nameOf } from "./never-list-places.mjs";
import { growthPart } from "./support/never-growth.mjs";

for (const [form, spell] of growthPart(2, 2)) {
  test(`a listed table name split over ${form} is refused as its row on both paths, on every profile, under every flag (FIX-065)`, () => {
    for (const row of neverRows()) {
      for (const matcher of row.match.filter((m) => m.tables)) {
        for (const pattern of matcher.tables) {
          const name = nameOf(pattern);
          const op = matcher.ops[0];
          const set = fieldOf(matcher) ? `gr.${fieldOf(matcher)} = 'x';\n` : "";
          const script = `${spell(name.slice(0, 5), name.slice(5))}var gr = new GlideRecord(t);\n${set}${BODY[op]}`;
          for (const path of ["", RHINO]) {
            const plain = judge(path + script);
            assertRefused(row, plain, path + script);
            const allow = [...new Set(plain.findings.filter((f) => f.action === "block" && !f.never).map((f) => f.rule))];
            for (const flags of [{ allow: [] }, { allow }, { allow, force: true, allowHeavy: true }]) {
              for (const context of [{ protected: false }, { protected: true }]) {
                const all = { write: true, reason: "approved", allowProtected: context.protected, ...flags };
                assertRefused(row, judge(path + script, all, context), path + script);
              }
            }
          }
        }
      }
    }
  });
}
