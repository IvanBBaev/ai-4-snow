import * as real from "../../../build/story/journal.js";
import { fake } from "../fakes/journal.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "journal",
  item: "B-907",
  todo: true,
  real,
  fake,
  cases: {
    "the head is the last line's seq and hash": async (api) => {
      const lines = await api.read("demo-story");
      const head = await api.head("demo-story");
      return head.seq === lines.at(-1).seq && head.h === lines.at(-1).h;
    },
  },
});
