import * as real from "../../../build/history-resolve.js";
import { fake } from "../fakes/history-resolve.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "history-resolve",
  item: "B-921",
  todo: true,
  real,
  fake,
  cases: {
    "a resolved step names whether it ran": async (api) => ["yes", "no", "unknown"].includes((await api.resolve({}, "one")).ran),
  },
});
