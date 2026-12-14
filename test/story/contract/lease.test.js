import * as real from "../../../build/story/lease.js";
import { fake } from "../fakes/lease.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "lease",
  item: "B-922",
  todo: true,
  real,
  fake,
  cases: {
    "a lease is for one story and can be released": async (api) => {
      const lease = await api.acquire(".", "demo-story", 0);
      await lease.release();
      return lease.story === "demo-story";
    },
  },
});
