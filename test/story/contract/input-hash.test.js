import * as real from "../../../build/input-hash.js";
import { fake } from "../fakes/input-hash.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "input-hash",
  item: "B-017",
  todo: true,
  real,
  fake,
  cases: {
    "equal inputs hash equal, different inputs differ": (api) =>
      api.inputHash({ a: 1 }) === api.inputHash({ a: 1 }) && api.inputHash({ a: 1 }) !== api.inputHash({ a: 2 }),
  },
});
