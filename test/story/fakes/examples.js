// Valid example documents for the fakes and the schema tests. Synthetic values only.
import { H } from "../../../build/canon.js";
import { NEVER_LIST } from "../../../build/never/index.js";

const sha = (/** @type {string} */ c) => c.repeat(64);

/** @type {import("../../../src/story/frame.js").Frame} */
export const frame = {
  v: 1,
  story: "demo-story",
  storyUid: "uid-0123456789abcdef",
  revision: 1,
  prevFrameId: null,
  instance: { key: "demo-instance", host: "demo-instance.example.test", instanceId: "0123456789abcdef0123456789abcdef", build: "demo-build 1" },
  profile: "demo-profile",
  account: "agent",
  user: "demo.agent",
  class: "synthetic",
  envRole: "pdi",
  application: "fedcba9876543210fedcba9876543210",
  updateSet: "00112233445566778899aabbccddeeff",
  kinds: { data: ["incident"], config: ["sys_choice"] },
  channels: { data: "signature", config: "signature" },
  budget: { writeRuns: 15, records: 50, scriptPosts: 80 },
  cadence: "step",
  signing: "observe-then-sign",
  openedAt: "2030-01-01T00:00:00.000Z",
  expiresAt: "2030-01-01T08:00:00.000Z",
  storyExpiresAt: "2030-01-08T00:00:00.000Z",
  neverVersion: 1,
  keyFp: "SHA256:abcdefghijklmnop",
  policyHash: sha("e"),
  planHash: sha("f"),
  platform: {
    historyExpires: { value: "30", source: "property" },
    rollbackUntil: { value: "10", source: "default" },
  },
  info: { harness: "demo", rowCap: 50 },
  authId: null,
  provider: null,
  ticketDigest: null,
  reserved: { delivery: null, extension: null },
  "x-demo": "note",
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
  frameRevision: 1,
  phase: "one",
  kind: "data",
  operations: 3,
  dependsOn: [],
  changeSetHash: sha("c"),
  instance: { host: "demo-instance.example.test", instanceId: "0123456789abcdef0123456789abcdef", build: "demo-build 1" },
  class: "synthetic",
  neverVersion: 1,
  keyFp: "SHA256:abcdefghijklmnop",
  newKey: false,
  attestation: null,
  records: [
    { op: "insert", table: "incident", sysId: "1".repeat(32), modCount: null },
    { op: "update", table: "incident", sysId: "1".repeat(32), modCount: 0 },
    { op: "remove", table: "incident", sysId: "0123456789abcdef0123456789abcdef", modCount: 4 },
  ],
  verdict: "pass",
  parameters: {},
  versions: { cli: "0.1.0", kinds: 1 },
  lines: ['1 insert incident "demo"'],
  reserved: { file: null },
};

const r1 = H("insert-id", [frame.storyUid, "incident", "r1"]).slice(0, 32);

/** What the preview verb passes `build` for `changeset` under `frame` (B-911's manifest, B-913's key). @type {import("../../../src/story/card.js").CardInput} */
export const cardInput = {
  story: "demo-story",
  step: "one",
  frame: { ...frame, neverVersion: NEVER_LIST.version },
  changeSet: changeset,
  records: [
    {
      op: "insert",
      table: "incident",
      ref: "r1",
      name: "demo",
      sysId: r1,
      application: "Demo",
      fields: [
        { field: "short_description", before: null, after: "demo" },
        { field: "priority", before: null, after: 3 },
        { field: "active", before: null, after: true },
      ],
      modCount: null,
      reversibility: "R1",
      capture: "incident",
    },
    {
      op: "update",
      table: "incident",
      ref: "r1",
      name: "demo",
      sysId: r1,
      application: "Demo",
      fields: [{ field: "urgency", before: 3, after: 2 }],
      modCount: 0,
      reversibility: "R1",
      capture: "incident",
    },
    {
      op: "remove",
      table: "incident",
      ref: null,
      name: "old demo",
      sysId: "0123456789abcdef0123456789abcdef",
      application: "Demo",
      fields: [],
      modCount: 4,
      reversibility: "R1",
      capture: "incident",
    },
  ],
  effects: { businessRules: [], flows: [], notifications: [], dataPolicies: [] },
  verdict: "pass",
  key: { fp: "SHA256:abcdefghijklmnop", createdAt: Date.parse("2030-01-01T00:00:00.000Z") },
  now: Date.parse("2030-01-03T00:00:00.000Z"),
  dependsOn: [],
  parameters: {},
  versions: { cli: "0.1.0", kinds: 1 },
  knowledgeCoverage: null,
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

/** @type {import("../../../src/approval/key.js").ApprovalKeyFile} */
export const approvalKey = {
  v: 1,
  keyFp: "SHA256:abcdefghijklmnop",
  publicKey: "cHVibGljLWtleQ==",
  createdAt: "2030-01-01T00:00:00.000Z",
  reserved: { hardware: null },
  sealed: {
    kdf: { name: "scrypt", N: 131072, r: 8, p: 1, maxmem: 268435456, keylen: 32, salt: "AAECAwQFBgcICQoLDA0ODw==" },
    cipher: "aes-256-gcm",
    iv: "AAECAwQFBgcICQoL",
    tag: "AAECAwQFBgcICQoLDA0ODw==",
    ciphertext: "c2VhbGVkLXByaXZhdGUta2V5LXNlYWxlZC1wcml2YXRlLWtleS1zZWFsZWQtcHJp",
  },
};

/** @type {import("../../../src/history-resolve.js").HistoryResolveResult} */
export const historyResolve = { v: 1, step: "one", ran: "yes", applied: 3, historyId: "h-1", reserved: { file: null } };

/** @type {import("../../../src/scratch.js").ScratchRecord} */
export const scratchRecord = {
  v: 1,
  command: "scratch",
  ok: true,
  path: "/work/.ai4snow",
  story: "demo-story",
  files: ["notes.txt"],
  reserved: { file: null },
};

/** @type {import("../../../src/story/preview.js").PreviewResult} */
export const previewResult = {
  runId: "run-1",
  operations: 3,
  records: 3,
  tables: ["incident"],
  summary: [{ table: "incident", op: "insert", fields: ["short_description"] }],
  manifest: cardInput.records,
  effects: cardInput.effects,
  verdict: "pass",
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
