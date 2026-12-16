import * as real from "../../../build/story/card.js";
import { fake } from "../fakes/card.js";
import { contract } from "../fakes/contract.js";
import { cardInput } from "../fakes/examples.js";

contract({
  module: "card",
  item: "B-912",
  real,
  fake,
  cases: {
    "a card is for one kind and at most ten operations": (api) => {
      const card = api.build(cardInput);
      return card.kind === "data" && card.operations <= 10 && /^[0-9a-f]{64}$/.test(api.cardHash(card)) && /^[A-Z2-7]{6}$/.test(api.code(api.cardHash(card)));
    },
    "the text the person reads holds the card's lines, and the agent's view names the instance's text untrusted": (api) => {
      const card = api.build(cardInput);
      const text = api.text(card);
      return card.lines.every((line) => text.includes(`${line}\n`)) && api.view(card).untrusted.includes("records");
    },
  },
});
