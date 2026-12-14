// Valid example documents for the fakes and the schema tests. Synthetic values only.

const sha = (/** @type {string} */ c) => c.repeat(64);

/** @type {import("../../../src/story/frame.js").Frame} */
export const frame = {
  v: 1,
  story: "demo-story",
  instance: "demo-instance",
  revision: 1,
  prevFrameId: null,
  issuedAt: "2030-01-01T00:00:00.000Z",
  expiresAt: "2030-01-01T08:00:00.000Z",
  storyExpiresAt: "2030-01-08T00:00:00.000Z",
  classes: ["synthetic"],
  env: "pdi",
  account: "agent",
  kinds: ["data"],
  tables: ["incident"],
  cadence: "step",
  channel: "signature",
  signing: "observe-then-sign",
  budget: { writeRuns: 15, records: 50, scriptPosts: 80 },
  keyFp: "SHA256:abcdefghijklmnop",
  reserved: { delivery: null, extension: null },
  signature: "c2lnbmF0dXJl",
};

/** @type {import("../../../src/story/changeset.js").ChangeSet} */
export const changeset = {
  changeset: 1,
  story: "demo-story",
  phase: "one",
  kind: "data",
  ops: [
    { op: "insert", table: "incident", ref: "r1", values: { short_description: "demo", priority: 3, active: true } },
    { op: "update", table: "incident", target: { ref: "r1" }, values: { urgency: 2 } },
    { op: "remove", table: "incident", target: { sysId: "0123456789abcdef0123456789abcdef" } },
  ],
  reserved: { file: null },
};

/** @type {import("../../../src/approval/approve.js").Approval} */
export const approval = {
  v: 1,
  line: {
    cardHash: sha("a"),
    frameId: sha("b"),
    nonce: "nonce-0123456789ab",
    approvedAt: "2030-01-01T01:00:00.000Z",
    channel: "signature",
    keyFp: "SHA256:abcdefghijklmnop",
  },
  signature: "c2lnbmF0dXJl",
};

export const status = {
  v: 1,
  command: "story status",
  ok: true,
  story: "demo-story",
  frame: { state: "active", frameId: sha("b"), expiresAt: "2030-01-01T08:00:00.000Z" },
  steps: [{ step: "one", state: "drafted" }],
  budget: { writeRuns: { used: 0, limit: 15 }, records: { used: 0, limit: 50 }, scriptPosts: { used: 0, limit: 80 } },
  signins: { used: 0 },
  repair: [],
  next: "ai-4-snow story preview demo-story one",
  await: { who: "agent", command: "ai-4-snow story preview demo-story one", why: "the step is drafted", until: null },
};

/** @type {import("../../../src/story/card.js").Card} */
export const card = {
  v: 1,
  story: "demo-story",
  step: "one",
  frameId: sha("b"),
  kind: "data",
  operations: 3,
  dependsOn: [],
  changeSetHash: sha("c"),
  lines: ["insert incident: 1 record"],
  reserved: { file: null },
};

export const journalEvent = {
  v: 1,
  seq: 1,
  at: "2030-01-01T00:00:00.000Z",
  epoch: 1893456000000,
  type: "frame",
  prev: sha("0"),
  h: sha("d"),
  frameId: sha("b"),
  revision: 1,
  prevFrameId: null,
  expiresAt: "2030-01-01T08:00:00.000Z",
  widened: false,
  keyFp: "SHA256:abcdefghijklmnop",
};

/** @type {import("../../../src/approval/key.js").ApprovalKeyRecord} */
export const approvalKey = {
  v: 1,
  keyFp: "SHA256:abcdefghijklmnop",
  publicKey: "cHVibGljLWtleQ==",
  createdAt: "2030-01-01T00:00:00.000Z",
  reserved: { hardware: null },
};

/** @type {import("../../../src/history-resolve.js").HistoryResolveResult} */
export const historyResolve = { v: 1, step: "one", ran: "yes", applied: 3, historyId: "h-1", reserved: { file: null } };

/** @type {import("../../../src/scratch.js").ScratchRecord} */
export const scratchRecord = { v: 1, story: "demo-story", files: ["notes.txt"], reserved: { file: null } };

/** @type {import("../../../src/story/preview.js").PreviewResult} */
export const previewResult = {
  runId: "run-1",
  operations: 3,
  records: 3,
  tables: ["incident"],
  summary: [{ table: "incident", op: "insert", fields: ["short_description"] }],
};

/** @type {import("../../../src/story/types.js").Await} */
export const awaiting = { who: "agent", command: null, why: "nothing to do", until: null };

/** @type {import("../../../src/story/machine.js").StoryState} */
export const state = {
  story: "demo-story",
  frame: { state: "active", frameId: sha("b"), expiresAt: "2030-01-01T08:00:00.000Z" },
  steps: [{ step: "one", state: "drafted" }],
  next: "ai-4-snow story preview demo-story one",
  await: awaiting,
};

/** @type {import("../../../src/story/types.js").StoryOutput} */
export const output = { v: 1, command: "story status", ok: true, story: "demo-story", next: state.next, await: awaiting };

/** @type {import("../../../src/story/verify.js").VerifyReport} */
export const verifyReport = {
  step: "one",
  result: "verified",
  criteria: { total: 1, evidenced: 1 },
  capture: { captured: 3, elsewhere: 0, missing: 0, unexpected: 0, notCapturable: 0 },
  historyRows: 3,
};

/** @type {import("../../../src/story/types.js").BudgetCounters} */
export const counters = { writeRuns: 0, records: 0, scriptPosts: 0, signIns: 0 };
