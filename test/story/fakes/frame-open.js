import { frame } from "./examples.js";

// `open` returns the frame unsigned and journals nothing: the `frame` line follows the person's signature (B-915 item 3).
/** @type {import("../../../src/story/engine/frame-open.js").FrameOpenApi} */
export const fake = { open: async () => withoutSignature(frame) };

/** @param {import("../../../src/story/frame.js").Frame} signed */
function withoutSignature(signed) {
  const { signature: _signature, ...rest } = signed;
  return rest;
}
