import * as real from "../../../build/story/preview.js";
import { fake } from "../fakes/preview.js";
import { contract } from "../fakes/contract.js";
import { changeset } from "../fakes/examples.js";

contract({
  module: "preview",
  item: "B-911",
  todo: true,
  real,
  fake,
  cases: {
    "a preview counts operations and names fields, never values": async (api) => {
      const result = await api.preview({}, changeset);
      return result.operations === 3 && !JSON.stringify(result.summary).includes("demo");
    },
  },
});
