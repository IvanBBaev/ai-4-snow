import type { PreludeSlot } from "./types.js";

/**
 * `A4S.mustUpdate` (B-614): the wrapper's own update path; a protected instance has none (OD-11,
 * B-227). B-037 (OD-54, I4-U5): it refuses, naming the table, unless `isValidRecord()` is true
 * and `isNewRecord()` is false, before `update()`, which on a record nothing loaded inserts a new
 * one. Both are read as text, so a Java boolean reads the same; a value without them, or one
 * whose call throws, is refused too (fail closed). B-916's engine reuses it.
 */
export const slot: PreludeSlot = ({ readOnly }) =>
  readOnly
    ? {}
    : {
        helpers: [
          "function mustUpdate(gr) { var loaded = false; try { loaded = str(gr.isValidRecord()) === 'true' && str(gr.isNewRecord()) === 'false'; } catch (e) {} if (!loaded) { throw new Error('update of ' + tableOf(gr) + ' refused: the record was not loaded (call get() and test its result first; A4S.mustInsert inserts a new record)'); } var id = gr.update(); if (!id) { throw failed(gr, 'update of'); } return str(id); }",
        ],
        api: ["mustUpdate: mustUpdate"],
      };
