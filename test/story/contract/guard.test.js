import * as real from "../../../build/story/guard.js";
import { fake } from "../fakes/guard.js";
import { contract } from "../fakes/contract.js";
import { frame } from "../fakes/examples.js";

contract({
  module: "guard",
  item: "B-948",
  todo: true,
  real,
  fake,
  cases: {
    "a table the frame names is admitted": (api) => api.admit(frame, { kind: "data", table: "incident" }, 0) === null,
    "a table the frame does not name is refused": (api) => api.admit(frame, { kind: "data", table: "sys_user" }, 0) !== null,
  },
});
