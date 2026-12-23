import * as real from "../../../build/instance-policy.js";
import { fake } from "../fakes/instance-policy.js";
import { contract } from "../fakes/contract.js";

const FP = `SHA256:${"a".repeat(43)}`;
const GOOD = `keys=${FP}; writes=story-only`;
const story = (/** @type {string | null} */ signed) => ({ ask: "story", keyFp: FP, signed });
const open = { ask: "open", keyFp: FP, profileWrites: "story-only" };

contract({
  module: "instance-policy",
  item: "B-966",
  todo: false,
  real,
  fake,
  cases: {
    "an instance whose policy uses what is not supported is named by a reason": (api) =>
      api.check("mode=read-only", story("mode=read-only")) === "unsupported" && api.check("mode=read-only", { ask: "read" }) === null,
    "the policy the person signed, with the key, admits the story": (api) => api.check(GOOD, story(GOOD)) === null && api.check(GOOD, open) === null,
    "a missing policy lists no key, and restricts nothing outside a frame": (api) =>
      api.check(null, story("")) === "key" && api.check(null, { ask: "write" }) === null && api.parsePolicy(null).present === false,
    "a policy without the key, and a changed one, are named": (api) =>
      api.check("writes=story-only", story("writes=story-only")) === "key" && api.check(`${GOOD}`, story("mode=off")) === "changed",
    "a frame opens only with writes=story-only in the policy and the profile": (api) =>
      api.check(`keys=${FP}`, open) === "story-only" && api.check(GOOD, { ...open, profileWrites: null }) === "story-only",
    "writes=story-only refuses another write": (api) => api.check(GOOD, { ask: "write" }) === "writes",
    "off and no-copy stop a read too, and so does a malformed policy that names either": (api) =>
      api.check("mode=off", { ask: "read" }) === "mode" &&
      api.check("mode=no-copy", { ask: "read" }) === "mode" &&
      api.check("mode=NO-COPY; maxSessions=1", { ask: "read" }) === "malformed" &&
      api.check("mode=OFF; maxSessions=1", { ask: "read" }) === "malformed",
    "an unknown key refuses a write and lets a read run": (api) =>
      api.check("maxSessions=1", { ask: "write" }) === "malformed" && api.check("maxSessions=1", { ask: "read" }) === null,
    "a text that could not be read stops everything": (api) => api.check(undefined, { ask: "read" }) === "malformed",
  },
});
