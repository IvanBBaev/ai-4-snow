import * as real from "../../../build/story/report.js";
import { fake } from "../fakes/report.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "report",
  item: "B-955",
  todo: true,
  real,
  fake,
  cases: {
    "a report is the story report envelope": async (api) => (await api.report(".", "demo-story")).command === "story report",
  },
});
