import * as real from "../../../build/story/frame.js";
import { fake } from "../fakes/frame.js";
import { contract } from "../fakes/contract.js";
import { context, DAY, EXPIRES, FRAME, OPENED, PUBLIC_KEY } from "../../support/frame.mjs";

const unknownRetention = { historyExpires: { value: null, source: "property" }, rollbackUntil: FRAME.platform.rollbackUntil };

contract({
  module: "frame",
  item: "B-908",
  todo: false,
  real,
  fake,
  cases: {
    "a frame past its life is refused as expired": (api) => api.checkFrame(FRAME, context(), EXPIRES + 1)?.reason === "expired",
    "a frame inside its life holds": (api) => api.checkFrame(FRAME, context(), OPENED) === null,
    "after expiry only the reconciliation read passes": (api) =>
      api.checkFrame(FRAME, context({ purpose: "reconcile" }), EXPIRES + 1) === null &&
      api.checkFrame(FRAME, context({ purpose: "read" }), EXPIRES + 1)?.reason === "expired",
    "a closed frame admits nothing, the reconciliation read neither": (api) =>
      api.checkFrame(FRAME, context({ purpose: "reconcile", closed: true }), OPENED)?.reason === "expired",
    "the signed frame verifies; a changed one does not": (api) =>
      api.verify(FRAME, PUBLIC_KEY) && !api.verify({ ...FRAME, budget: { ...FRAME.budget, records: 49 } }, PUBLIC_KEY),
    "the id is 64 hex, ignores the signature and changes with any field": (api) =>
      /^[0-9a-f]{64}$/.test(api.frameId(FRAME)) &&
      api.frameId(FRAME) === api.frameId({ ...FRAME, signature: "AAAA" }) &&
      api.frameId(FRAME) !== api.frameId({ ...FRAME, user: "other.agent" }),
    "the validator accepts the signed frame and refuses another cadence": (api) =>
      api.validateFrame(FRAME, { kindStage: () => "v1", allows: () => true }).ok &&
      !api.validateFrame({ ...FRAME, cadence: "phase" }, { kindStage: () => "v1", allows: () => true }).ok,
    "the horizon without runs is the opening plus 7 days, and unknown without a retention": (api) =>
      api.horizon({ firstOpenedAt: FRAME.openedAt, handles: [] }, FRAME.platform) === OPENED + 7 * DAY &&
      api.horizon({ firstOpenedAt: FRAME.openedAt, handles: [] }, unknownRetention) === "unknown",
    "a new table is wider, an equal revision is not": (api) =>
      api.compareRevision(FRAME, { ...FRAME, kinds: { ...FRAME.kinds, data: ["incident", "problem"] } }).wider && !api.compareRevision(FRAME, FRAME).wider,
  },
});
