import type { PreludeSlot } from "./types.js";

/** The assert-query slot: empty until its item fills it (B-279). */
export const slot: PreludeSlot = () => ({});
