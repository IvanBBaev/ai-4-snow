import { approvalKey } from "./examples.js";

// The public record that create and load return: the file without its sealed private half.
const { sealed: _sealed, ...record } = approvalKey;

/** @type {import("../../../src/approval/key.js").KeyApi} */
export const fake = {
  create: async () => record,
  load: async () => record,
  fingerprint: () => record.keyFp,
  // The fake holds no private key: no passphrase opens it.
  unlock: async () => null,
};
