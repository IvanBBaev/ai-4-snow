import * as real from "../../../build/story/engine/frame-open.js";
import { fake } from "../fakes/frame-open.js";
import { contract } from "../fakes/contract.js";
import { frame } from "../fakes/examples.js";

contract({
  module: "frame-open",
  item: "B-915",
  todo: true,
  real,
  fake,
  cases: {
    "an opened frame is unsigned until the person signs it": async (api) => {
      const { story, class: dataClass, envRole, application, updateSet, kinds, signing, planHash, profile, account } = frame;
      const request = { story, class: dataClass, envRole, application, updateSet, kinds, signing, planHash, profile, account };
      return !("signature" in (await api.open({}, request)));
    },
  },
});
