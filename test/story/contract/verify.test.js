import * as real from "../../../build/story/verify.js";
import { fake } from "../fakes/verify.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "verify",
  item: "B-918",
  todo: true,
  real,
  fake,
  cases: {
    "a verify counts evidenced criteria within the total": async (api) => {
      const report = await api.verify({}, "one");
      return report.criteria.evidenced <= report.criteria.total && report.capture.captured >= 0;
    },
  },
});
