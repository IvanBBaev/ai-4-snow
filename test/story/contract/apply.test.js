import * as real from "../../../build/story/engine/apply.js";
import { fake } from "../fakes/apply.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "apply",
  item: "B-916",
  todo: true,
  real,
  fake,
  cases: {
    "an apply reports the step and no more applied than operations": async (api) => {
      const result = await api.run({}, "one");
      return result.step === "one" && result.applied <= result.operations;
    },
  },
});
