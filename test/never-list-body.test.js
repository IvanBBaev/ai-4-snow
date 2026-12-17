// The never list over the script of a literal `javascript:` value in a query (FIX-113): every
// registered place reads each matcher's refused cases and neighbours as such a script, in each
// form a query takes it, with the places and cases test/never-list.test.js judges as scripts
// (never-list-places.mjs). Apart from test/never-list.test.js so that each file stays
// well under the per-file timeout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSource, parseSource } from "../build/analyzer/index.js";
import { neverRule } from "../build/analyzer/rules/never.js";
import { walk } from "../build/analyzer/walk.js";
import { NEVER_LIST } from "../build/never/index.js";
import { BEFORE_CASES, CASES, PLACES, RHINO, applies, assertRefused, contextOf, judge } from "./never-list-places.mjs";

// ---------------------------------------------------------------------------------------
// The script of a javascript: value in a query (FIX-113)

/**
 * The forms a literal `javascript:` value takes in a query (B-018): an encoded query (its `^`
 * escaped as `^^`), the value of `addQuery`, GlideQuery's `where`. The instance runs the value's
 * script when the query runs, so the never list judges it as code of the script, at every place.
 */
const BODY_FORMS = {
  "an encoded query": (body) =>
    `var x_kg = new GlideRecord('x_kg_table');\nx_kg.addEncodedQuery(${JSON.stringify(`x_kg_a=javascript:${body.replaceAll("^", "^^")}`)});\nx_kg.setLimit(1);\nx_kg.query();\nreturn x_kg.hasNext();`,
  "addQuery's value": (body) =>
    `var x_kg = new GlideRecord('x_kg_table');\nx_kg.addQuery('x_kg_a', ${JSON.stringify(`javascript:${body}`)});\nx_kg.setLimit(1);\nx_kg.query();\nreturn x_kg.hasNext();`,
  "GlideQuery's where": (body) => `return new GlideQuery('x_kg_table').where('x_kg_a', ${JSON.stringify(`javascript:${body}`)}).select('x_kg_b').toArray(1);`,
};

/** The flags that unlock EXEC-QUERY-SCRIPT and force the rest: none lifts a never finding. */
const QUERY_FLAGS = [
  {},
  { write: true, reason: "approved", allow: ["EXEC-QUERY-SCRIPT"] },
  { write: true, reason: "approved", allow: ["EXEC-QUERY-SCRIPT"], force: true },
];

/** A value's script that writes `targets` with literal names: the targets the analyzer hands `before()`. */
function writing({ tables, properties }) {
  const lines = [];
  tables.forEach(({ table: name, ops, fields = [], fieldsUnknown }, i) => {
    lines.push(`var kgfix${i} = new GlideRecord(${JSON.stringify(name)});`);
    for (const field of fields) lines.push(`kgfix${i}.setValue(${JSON.stringify(field)}, 'x');`);
    if (fieldsUnknown) lines.push(`kgfix${i}.setValue(kgfixField, 'x');`);
    for (const op of ops) lines.push(`kgfix${i}.${op === "delete" ? "deleteRecord" : op}();`);
  });
  for (const name of properties) lines.push(`gs.setProperty(${JSON.stringify(name)}, 'x');`);
  return lines.join("\n");
}

/** The targets of a script whose `javascript:` value writes `targets` (the run's analysis bypassed by the never finding). */
const bodyTargets = (row, targets, form) =>
  judge(BODY_FORMS[form](writing(targets)), QUERY_FLAGS[2], contextOf(row)).writeTargets ?? { tables: [], properties: [] };

/**
 * A value's script runs with no wrapper around it, and the never list walks it so: as a `--raw`
 * run's script (a member by a name the analyzer cannot read, of a value that may hold a switch
 * method, which a wrapped run refuses as META-WRAPPER-INTERNAL, counts as each switch: FIX-112),
 * where `A4S` is no wrapper's, so no run's parameters (FIX-110). A neighbour that its walk refuses
 * only so is refused there too; the script around these forms replaces nothing it trusts.
 */
function refusedAsValueScript(row, body) {
  const source = createSource(body);
  const parsed = parseSource(source, { es: "es2021" });
  if (!parsed.ok) return false;
  const refuses = (options) => walk(parsed.program, [neverRule(options)], { source }).findings.some((f) => f.rule === row.rule);
  return refuses({ raw: true, trust: () => ({ calls: true, json: true, params: true, records: true }) }) && !refuses({});
}

/**
 * Each registered place, as a `javascript:` value's script reaches it: the analyzer and the text
 * scan get the place's own refused cases and neighbours as the value's script, in each form, and
 * `before()` gets the targets of a value's script that writes its cases' targets. A place that
 * registers without a way here fails the check below (FIX-113).
 */
const BODY_PLACES = {
  analyzer: {
    cases: (matcher) => CASES[matcher.id].analyzer,
    refuses(row, body, form) {
      const script = BODY_FORMS[form](body);
      for (const flags of QUERY_FLAGS) {
        assertRefused(row, judge(script, flags, contextOf(row)), `${JSON.stringify(flags)}\n${script}`);
        assertRefused(row, judge(script, { ...flags, allowProtected: true, reason: "x" }, contextOf(row, { protected: true })), `protected\n${script}`);
      }
    },
    passes: (row, body, form) =>
      refusedAsValueScript(row, body) ? BODY_PLACES.analyzer.refuses(row, body, form) : PLACES.analyzer.passes(row, BODY_FORMS[form](body)),
  },
  // The scan reads the string literal; the never list parses and judges the value's script.
  fallback: {
    cases: (matcher) => CASES[matcher.id].analyzer,
    refuses(row, body, form) {
      const script = RHINO + BODY_FORMS[form](body);
      for (const flags of QUERY_FLAGS) {
        const verdict = judge(script, { ...flags, force: true }, contextOf(row));
        assert.ok(
          verdict.findings.some((f) => f.rule === "ES-RHINO-EXT"),
          `only the scan judges it: ${script}`,
        );
        assertRefused(row, verdict, `${JSON.stringify(flags)}\n${script}`);
      }
    },
    // The scan cannot tell a string's role, so it also reads an encoded query's `^^` as a value's,
    // where it stays `^^`: a neighbour that holds a `^` is then another script, which the never
    // list judges as such (FIX-111 refuses a preference row of `name=a^^ORname=b`). The other forms
    // hold that neighbour at the scan.
    passes(row, body, form) {
      if (form === "an encoded query" && body.includes("^")) return;
      if (refusedAsValueScript(row, body)) BODY_PLACES.fallback.refuses(row, body, form);
      else PLACES.fallback.passes(row, BODY_FORMS[form](body));
    },
  },
  before: {
    cases: (matcher) => ({
      refused: BEFORE_CASES[matcher.id].refused.filter((t) => t.properties.length > 0 || t.tables.some((entry) => entry.ops.length > 0)),
      neighbour: BEFORE_CASES[matcher.id].neighbour,
    }),
    refuses: (row, targets, form) => PLACES.before.refuses(row, bodyTargets(row, targets, form)),
    passes: (row, targets, form) => PLACES.before.passes(row, bodyTargets(row, targets, form)),
  },
};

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

for (const row of NEVER_LIST.rows) {
  for (const matcher of row.match) {
    for (const [place, check] of Object.entries(PLACES)) {
      if (!applies(row, matcher, check) || (check.applies && !check.applies(matcher))) continue;
      test(`${row.id} (${matcher.id}) at the ${place}, in a javascript: value's script: refused whatever the flags, and its neighbour passes (FIX-113)`, () => {
        const { cases, refuses, passes } = BODY_PLACES[place];
        const { refused, neighbour } = cases(matcher);
        for (const form of Object.keys(BODY_FORMS)) {
          for (const body of refused) refuses(row, body, form);
          for (const body of neighbour) passes(row, body, form);
        }
      });
    }
  }
}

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
        assert.deepEqual(held(judge(path + REPLACED_CLASS + make(read), flags)), [], at);
      }
    }
  }
});
