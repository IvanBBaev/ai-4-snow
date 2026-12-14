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
      const { v: _v, signature: _s, reserved: _r, keyFp: _k, prevFrameId: _p, revision: _n, ...request } = frame;
      return (await api.open({}, request)).signature === undefined;
    },
  },
});
