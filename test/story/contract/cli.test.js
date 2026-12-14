import * as real from "../../../build/story/cli/index.js";
import { fake } from "../fakes/cli.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "cli",
  item: "B-919",
  todo: true,
  real,
  fake,
  cases: {
    "every output carries next and await": async (api) => {
      const out = await api.runStory(["status"], ".", {});
      return typeof out.next === "string" && out.await.who !== undefined;
    },
  },
});
