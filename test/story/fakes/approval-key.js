import { approvalKey } from "./examples.js";

/** @type {import("../../../src/approval/key.js").KeyApi} */
export const fake = {
  create: async () => approvalKey,
  load: async () => approvalKey,
  fingerprint: () => approvalKey.keyFp,
  // The fake holds no private key: no passphrase opens it.
  unlock: async () => null,
};
