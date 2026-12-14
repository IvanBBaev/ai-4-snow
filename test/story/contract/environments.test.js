import * as real from "../../../build/environments.js";
import { fake } from "../fakes/environments.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "environments",
  item: "B-965",
  todo: true,
  real,
  fake,
  cases: {
    "an instance with no declared role has none": (api) => api.roleOf("no-such-instance") === null,
  },
});
