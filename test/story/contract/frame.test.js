import * as real from "../../../build/story/frame.js";
import { fake } from "../fakes/frame.js";
import { contract } from "../fakes/contract.js";
import { frame } from "../fakes/examples.js";

contract({
  module: "frame",
  item: "B-908",
  todo: true,
  real,
  fake,
  cases: {
    "a frame past its life is refused as expired": (api) => api.check(frame, Date.parse(frame.expiresAt) + 1) === "expired",
    "a frame inside its life holds": (api) => api.check(frame, Date.parse(frame.issuedAt)) === null,
  },
});
