import * as real from "../../../build/approval/approve.js";
import { fake } from "../fakes/approve.js";
import { contract } from "../fakes/contract.js";
import { approval, card } from "../fakes/examples.js";

contract({
  module: "approve",
  item: "B-914",
  todo: true,
  real,
  fake,
  cases: {
    "an approval is good for 30 minutes": (api) => {
      const at = Date.parse(approval.line.approvedAt);
      return api.valid(approval, card, at + 29 * 60_000) && !api.valid(approval, card, at + 31 * 60_000);
    },
  },
});
