import { approval } from "./examples.js";

/** @type {import("../../../src/approval/approve.js").ApproveApi} */
export const fake = {
  approve: async () => approval,
  valid: (candidate, _card, nowMs) => nowMs - Date.parse(candidate.line.approvedAt) < 30 * 60_000,
};
