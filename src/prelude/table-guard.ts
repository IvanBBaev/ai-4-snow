import type { PreludeSlot } from "./types.js";

/** The table-guard slot: empty until its item fills it (B-279). */
export const slot: PreludeSlot = () => ({});
