import * as real from "../../../build/story/cli/index.js";
import { fake } from "../fakes/cli.js";
import { contract } from "../fakes/contract.js";
import { output } from "../fakes/examples.js";

contract({
  module: "cli",
  item: "B-919",
  todo: false,
  real,
  fake,
  cases: {
    "every output carries next and await": async (api) => {
      const out = await api.runStory(["status"], ".", {}, {});
      return typeof out.next === "string" && out.await.who !== undefined;
    },
    "a not-built refusal names its item, sends nothing and says who acts next": (api) => {
      const refusal = api.notBuiltEnvelope("story status", "B-906", null);
      return (
        refusal.ok === false &&
        refusal.failure === "precondition" &&
        refusal.reason === "not-built" &&
        refusal.notBuilt === "B-906" &&
        refusal.ran === "no" &&
        refusal.story === null &&
        refusal.next.includes("B-906") &&
        refusal.await.who === "person" &&
        !("story" in api.notBuiltEnvelope("approval-key", "B-913"))
      );
    },
    "the report's Markdown ends with ## Next: one key: value line each for next and await": (api) => {
      const lines = api.nextSection(output).trimEnd().split("\n");
      return (
        lines[0] === "## Next" &&
        JSON.stringify(lines.slice(-5)) ===
          JSON.stringify([`next: ${output.next}`, `who: ${output.await.who}`, "command: null", `why: ${output.await.why}`, "until: null"])
      );
    },
  },
});
