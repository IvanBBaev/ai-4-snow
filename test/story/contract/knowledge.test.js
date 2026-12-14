import * as real from "../../../build/story/knowledge.js";
import { fake } from "../fakes/knowledge.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "knowledge",
  item: "B-981",
  todo: true,
  real,
  fake,
  cases: {
    "freshness is answered per table asked": async (api) => (await api.fresh({}, ["incident", "task"])).length === 2,
  },
});
