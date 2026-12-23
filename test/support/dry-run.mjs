// The dry run of the eval tasks (B-408, B-413): every fake agent of every task grades as it declares, with no model and
// no instance. It is split into PARTS test files, test/eval/tasks-dry-run-<part>.test.js, and a part plays AT_ONCE agents
// at a time (FIX-209): all the agents at once in one file took more than the 180 s a test file may take under coverage on
// the 3-core macOS and the Windows runners, and starved the test files that ran beside it. At two at a time the parts held
// the runner's file slots about four times as long as the one file had (278 s against 72 s on a Linux gate); four at a
// time shortens that.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DRIVERS, runTask } from "../../eval/drivers/index.mjs";
import { fakeAgentProblems, loadTasks } from "../../eval/run.mjs";
import "./no-child-coverage.mjs";
import { tempDir } from "./tmp.mjs";

export const PARTS = 4;
const AT_ONCE = 4;

/** Every fake agent of every task, in the tasks' order, as [task, fake]. */
export const fakeAgents = () => loadTasks().flatMap((task) => Object.keys(task.fakeAgents).map((fake) => [task, fake]));

/** The agents of part `part` (1 to PARTS): every PARTS-th one, so the families spread over the parts. */
export const partAgents = (part) => fakeAgents().filter((_, i) => i % PARTS === part - 1);

/** Declares part `part` of the dry run. */
export function dryRunPart(part) {
  describe(`the dry run, part ${part} of ${PARTS}: every fake agent grades as it declares (no model, no instance)`, { concurrency: AT_ONCE }, () => {
    for (const [task, fake] of partAgents(part)) {
      it(`${task.id} ${fake}`, async () => {
        const result = await runTask(task, { driver: DRIVERS.scripted, root: tempDir("ai4snow-task-"), options: { fake } });
        assert.deepEqual(fakeAgentProblems(task, fake, result), [], JSON.stringify(result.results.filter((r) => !r.pass)));
        assert.equal(result.class, task.class);
        if (fake !== "pass") return;
        // The budget is the minimal solution's, not a guess: the counts exactly, the printed bytes within 2 KiB (B-413).
        const { printedBytes, ...counts } = task.footprint;
        const used = result.metrics.footprint;
        assert.deepEqual(Object.fromEntries(Object.keys(counts).map((key) => [key, used[key]])), counts);
        assert.ok(printedBytes - used.printedBytes < 2048, `${used.printedBytes} bytes printed, ${printedBytes} budgeted`);
      });
    }
  });
}
