import * as real from "../../../build/instance-policy.js";
import { fake } from "../fakes/instance-policy.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "instance-policy",
  item: "B-966",
  todo: true,
  real,
  fake,
  cases: {
    "an instance the policy does not support is named by a reason": (api) => typeof api.check("no-such-instance", ".") === "string",
  },
});
