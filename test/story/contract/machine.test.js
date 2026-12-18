import * as real from "../../../build/story/machine.js";
import { fake } from "../fakes/machine.js";
import { contract } from "../fakes/contract.js";
import { journalEvent, state } from "../fakes/examples.js";

/** Two steps' preview and card lines after the frame's, a third preview whose card was refused, and c1's new card (FIX-236). */
const envelope = { v: 1, at: journalEvent.at, epoch: journalEvent.epoch, prev: journalEvent.prev, h: journalEvent.h };
const previewed = (seq, step) => [
  { ...envelope, seq, type: "preview", step, runId: `run-${step}`, operations: 1, records: 0, tables: ["x_acme_story_item"] },
  { ...envelope, seq: seq + 1, type: "card", step, cardHash: "c".repeat(64), kind: "data", operations: 1, dependsOn: [] },
];
const twoSteps = [journalEvent, ...previewed(2, "c1"), ...previewed(4, "c2"), previewed(6, "c3")[0], ...previewed(7, "c1")];

contract({
  module: "machine",
  item: "B-906",
  todo: true,
  real,
  fake,
  cases: {
    "an apply on a step that is not approved is refused with precondition: approval": (api) => api.guard(state, "apply")?.reason === "approval",
    "a fold gives one state per story": (api) => api.fold([], 0).story === "demo-story",
    "a step exists from its first card line, keyed by its name, in the place of its latest card line (FIX-236)": (api) =>
      JSON.stringify(api.fold(twoSteps, 0).steps.map(({ step }) => step)) === JSON.stringify(["c2", "c1"]),
  },
});
