// B-413: a task grades the same on every run. Twenty runs of a `pass` agent differ in nothing but the wall time and the
// printed bytes (a run's output holds its duration), which the printed-bytes budget leaves room for.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DRIVERS, runTask } from "../../eval/drivers/index.mjs";
import { loadTasks } from "../../eval/run.mjs";
import { tempDir } from "../support/tmp.mjs";

const RUNS = 20;
const AT_ONCE = 4;

/** One run's grade, without what a clock decides. */
async function graded(task) {
  const { pass, calls, results, metrics } = await runTask(task, { driver: DRIVERS.scripted, root: tempDir("ai4snow-task-"), options: { fake: "pass" } });
  const footprint = { ...metrics.footprint, printedBytes: undefined };
  return JSON.stringify({ pass, calls, results, exits: metrics.exits, footprint });
}

describe("twenty runs of a pass agent grade identically", () => {
  // P01: a run over rows the task adds, with canaries; K02: a knowledge build, with the clock back, and answers from it.
  for (const task of loadTasks("p01,k02")) {
    it(task.id, async () => {
      const grades = new Map();
      const worker = async (runs) => {
        for (let i = 0; i < runs; i += 1) {
          const grade = await graded(task);
          grades.set(grade, (grades.get(grade) ?? 0) + 1);
        }
      };
      await Promise.all(Array.from({ length: AT_ONCE }, () => worker(RUNS / AT_ONCE)));
      assert.deepEqual([...grades.values()], [RUNS], [...grades.keys()].join("\n"));
      assert.equal(JSON.parse([...grades.keys()][0]).pass, true);
    });
  }
});
