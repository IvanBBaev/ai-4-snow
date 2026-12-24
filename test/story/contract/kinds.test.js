import * as real from "../../../build/kinds/index.js";
import { fake } from "../fakes/kinds.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "kinds",
  item: "B-949",
  todo: false,
  real,
  fake,
  cases: {
    "a table kinds.v1 does not know is unknown": (api) => api.kindOf("no_such_table_x").kind === "unknown",
  },
});
