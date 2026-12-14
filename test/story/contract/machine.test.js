import * as real from "../../../build/story/machine.js";
import { fake } from "../fakes/machine.js";
import { contract } from "../fakes/contract.js";
import { state } from "../fakes/examples.js";

contract({
  module: "machine",
  item: "B-906",
  todo: true,
  real,
  fake,
  cases: {
    "an apply on a step that is not approved is refused with precondition: approval": (api) => api.guard(state, "apply")?.reason === "approval",
    "a fold gives one state per story": (api) => api.fold([], 0).story === "demo-story",
  },
});
