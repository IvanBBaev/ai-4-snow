import { frame } from "./examples.js";

/** @type {import("../../../src/story/frame.js").FrameApi} */
export const fake = {
  frameId: () => "b".repeat(64),
  check: (candidate, nowMs) => (nowMs > Date.parse(candidate.expiresAt) ? "expired" : null),
  verify: (candidate) => candidate.signature === frame.signature,
};
