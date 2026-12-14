import * as real from "../../../build/scratch.js";
import { fake } from "../fakes/scratch.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "scratch",
  item: "B-415",
  todo: true,
  real,
  fake,
  cases: {
    "a scratch record is for the story asked": async (api) => (await api.scratch(".", "demo-story")).story === "demo-story",
  },
});
