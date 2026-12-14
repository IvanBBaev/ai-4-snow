import * as real from "../../../build/story/changeset.js";
import { fake } from "../fakes/changeset.js";
import { contract } from "../fakes/contract.js";
import { changeset } from "../fakes/examples.js";

contract({
  module: "changeset",
  item: "B-909",
  todo: true,
  real,
  fake,
  cases: {
    "a valid change set parses": (api) => api.parse(JSON.stringify(changeset)).ops.length === 3,
    "an ensure operation is refused": (api) => {
      try {
        api.parse(JSON.stringify({ ...changeset, ops: [{ op: "ensure", table: "incident", values: { a: 1 } }] }));
        return false;
      } catch {
        return true;
      }
    },
  },
});
