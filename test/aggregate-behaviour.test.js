// B-031 (OD-49 Q9: kills by behaviour, not by golden bytes): the aggregate scripts a discover posts,
// run unchanged on the fake Glide runtime over seed data where grouping changes the answer. Without
// setGroup(false) one next() reads one group, so removing it from any of them fails here, whatever
// the golden files say.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DATASETS, DOMAINS_DATASET } from "../build/knowledge/extract.js";
import { parseOutput, wrapScript } from "../build/protocol.js";
import { createRuntime, loadSeed } from "../eval/fake-glide/index.mjs";
import { GOLDEN_NONCE, discoveryScripts, postedScripts } from "./support/server-scripts.mjs";

// The newest row is neither the first nor the last one, and no date is on two rows: a group of
// sys_updated_on is one row, and the first group is the oldest.
const DATES = ["2026-01-02 08:00:00", "2026-01-01 08:00:00", "2026-01-04 08:00:00", "2026-01-03 08:00:00"];
const NEWEST = "2026-01-04 08:00:00";

/** The default seed with four rows in every dataset's table, each matching the dataset's own query. */
function seededRuntime() {
  const seed = loadSeed();
  for (const { table } of [...DATASETS, DOMAINS_DATASET]) {
    const rows = DATES.map((sys_updated_on, i) => ({
      sys_id: `${table}-${i}`,
      name: `x_acme_${i}`,
      element: `u_${i}`,
      internal_type: "string",
      inactive: "false",
      language: "en",
      active: table === "v_plugin" ? "active" : "true",
      sys_updated_on,
    }));
    seed.tables[table] = { ...seed.tables[table], rows };
  }
  return createRuntime({ seed });
}

const runtime = seededRuntime();

/** The count and the newest date a posted script returns: `count`/`updated` of a page, `dictCount`/`dictUpdated` of the instance info. */
function answer(posted) {
  const { output, compileError } = runtime.run(posted);
  const { result, error } = parseOutput(output, GOLDEN_NONCE);
  assert.equal(error ?? compileError, undefined, JSON.stringify(error ?? compileError));
  return "dictCount" in result ? [result.dictCount, result.dictUpdated] : [result.count, result.updated];
}

const bodies = Object.entries(discoveryScripts()).filter(([, body]) => body.includes("new GlideAggregate("));
const posted = postedScripts();

test("the aggregate scripts are the instance info and the first page of every dataset", () => {
  const names = new Set(bodies.map(([name]) => name));
  for (const name of ["instance", "page-fields-since", ...DATASETS.map((spec) => `page-${spec.file}`)]) assert.ok(names.has(name), name);
});

for (const [name, body] of bodies) {
  test(`${name}: the count and the newest date are the whole result's, as posted (B-031)`, () => {
    assert.deepEqual(answer(posted[name]), [DATES.length, NEWEST]);
    assert.deepEqual(answer(posted[`${name} (read-only)`]), [DATES.length, NEWEST]);
  });

  test(`${name}: on this data, no setGroup(false) or an ordered count gives another answer (B-031)`, () => {
    const mutant = (from, to) => {
      const text = body.replace(from, to);
      assert.notEqual(text, body);
      return answer(wrapScript(text, GOLDEN_NONCE));
    };
    assert.equal(mutant(/\n *g[am]\.setGroup\(false\);/, "")[1], "2026-01-01 08:00:00", "the oldest group");
    // Under setGroup(false) (the instance info) an ordering adds no group; without it, one row a group.
    const ordered = mutant(/( *)ga\.query\(\);/, "$1ga.orderBy('sys_updated_on');\n$&");
    assert.deepEqual(ordered, [name === "instance" ? DATES.length : 1, NEWEST]);
  });
}

test("A4S.count counts every matching row in one group (B-031)", () => {
  const count = (body) => parseOutput(runtime.run(wrapScript(body, GOLDEN_NONCE)).output, GOLDEN_NONCE).result;
  assert.equal(count("return A4S.count('sys_script', 'active=true');"), DATES.length);
  assert.equal(count("return A4S.count('sys_script');"), DATES.length);
});
