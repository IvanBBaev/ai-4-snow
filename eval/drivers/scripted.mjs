// The scripted fake agent: plays a task's `fakeAgents.<name>.turns[i]` for the i-th user turn
// (playStep: ai-4-snow calls through the shim, messages, other tool uses, files). The dry run of
// every task uses it (`npm run eval -- tasks`); nothing calls a model.
import { playStep } from "../harness.mjs";

export default {
  name: "scripted",
  headless: true,
  async turn({ task, workspace, index, options }) {
    const name = options.fake ?? "pass";
    const fake = task.fakeAgents?.[name];
    if (!fake) throw new Error(`${task.id}: no fake agent "${name}"`);
    for (const step of fake.turns?.[index] ?? []) await playStep(workspace, step, `${task.id}/${name}`);
  },
  manual: "The scripted fake agent has no manual mode.",
};
