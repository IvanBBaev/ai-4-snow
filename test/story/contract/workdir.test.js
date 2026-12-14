import * as real from "../../../build/workdir.js";
import { fake } from "../fakes/workdir.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "workdir",
  item: "B-238",
  todo: true,
  real,
  fake,
  cases: {
    "the working directory lies under the one given": (api) => api.workdir("/base").startsWith("/base"),
  },
});
