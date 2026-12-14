import { frame } from "./examples.js";

/** @type {import("../../../src/story/engine/frame-open.js").FrameOpenApi} */
export const fake = { open: async () => withoutSignature(frame) };

/** @param {import("../../../src/story/frame.js").Frame} signed */
function withoutSignature(signed) {
  const { signature: _signature, ...rest } = signed;
  return rest;
}
