import type { PreludeSlot } from "./types.js";

/** `A4S.mustUpdate` (B-614): the wrapper's own update path; a protected instance has none (OD-11, B-227). */
export const slot: PreludeSlot = ({ readOnly }) =>
  readOnly
    ? {}
    : {
        helpers: ["function mustUpdate(gr) { var id = gr.update(); if (!id) { throw failed(gr, 'update of'); } return str(id); }"],
        api: ["mustUpdate: mustUpdate"],
      };
