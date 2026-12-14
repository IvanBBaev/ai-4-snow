import * as real from "../../../build/workdir.js";
import { fake } from "../fakes/workdir.js";
import { tempDir } from "../../support/tmp.mjs";
import { contract } from "../fakes/contract.js";

contract({
  module: "workdir",
  item: "B-238",
  todo: false,
  real,
  fake,
  cases: {
    "the working directory lies under the one given": (api) => {
      const base = tempDir("ai4snow-workdir-");
      return api.workdir(base).startsWith(base);
    },
  },
});
