import * as real from "../../../build/approval/key.js";
import { fake } from "../fakes/approval-key.js";
import { contract } from "../fakes/contract.js";

contract({
  module: "approval-key",
  item: "B-913",
  todo: true,
  real,
  fake,
  cases: {
    "the fingerprint of a record is its keyFp": async (api) => {
      const record = await api.load("keys");
      return api.fingerprint(record.publicKey) === record.keyFp;
    },
  },
});
