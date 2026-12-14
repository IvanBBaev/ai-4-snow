import * as real from "../../../build/story/stop.js";
import { fake } from "../fakes/stop.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "stop",
  item: "B-920",
  todo: true,
  real,
  fake,
  cases: {
    "a stop settles with nothing returned": async (api) => (await api.stop(".", "demo-story", "person", 0)) === undefined,
  },
});
