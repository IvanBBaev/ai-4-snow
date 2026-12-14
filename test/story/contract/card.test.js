import * as real from "../../../build/story/card.js";
import { fake } from "../fakes/card.js";
import { contract } from "../fakes/contract.js";
import { changeset, previewResult } from "../fakes/examples.js";

contract({
  module: "card",
  item: "B-912",
  todo: true,
  real,
  fake,
  cases: {
    "a card is for one kind and at most ten operations": (api) => {
      const card = api.build("demo-story", "one", "b".repeat(64), changeset, previewResult);
      return card.kind === "data" && card.operations <= 10 && /^[0-9a-f]{64}$/.test(api.cardHash(card));
    },
  },
});
