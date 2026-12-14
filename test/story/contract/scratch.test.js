import * as real from "../../../build/scratch.js";
import { fake } from "../fakes/scratch.js";
import { tempDir } from "../../support/tmp.mjs";
import { contract } from "../fakes/contract.js";

contract({
  module: "scratch",
  item: "B-415",
  todo: false,
  real,
  fake,
  cases: {
    "a scratch record is for the story asked": async (api) => (await api.scratch(tempDir("ai4snow-scratch-"), "demo-story")).story === "demo-story",
    "a scratch record names no story when none is asked": async (api) => !("story" in (await api.scratch(tempDir("ai4snow-scratch-"), ""))),
    "a scratch record names the scratch folder under the folder given": async (api) => {
      const base = tempDir("ai4snow-scratch-");
      const record = await api.scratch(base, "");
      return record.command === "scratch" && record.ok === true && record.path.startsWith(base) && record.path.endsWith(".ai4snow");
    },
  },
});
