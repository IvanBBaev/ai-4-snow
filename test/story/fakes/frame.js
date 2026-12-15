// The frame's fake (B-902; B-908 keeps it to the contract): a stand-in for tests of the modules that read a frame.
// It knows the life, the reconciliation read, the record's cadence and reserved fields, the signature and the story's 7 days;
// none of the role, class, account or never-list checks the real module makes.
import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";

const DAY = 86_400_000;

/** @param {import("../../../src/story/frame.js").UnsignedFrame | import("../../../src/story/frame.js").Frame} frame */
function unsigned(frame) {
  const { signature: _signature, ...rest } = /** @type {import("../../../src/story/frame.js").Frame} */ (frame);
  return rest;
}

/** @param {unknown} value @returns {string} */
function canon(value) {
  if (Array.isArray(value)) return `[${value.map(canon).join(",")}]`;
  if (value && typeof value === "object") {
    const record = /** @type {Record<string, unknown>} */ (value);
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canon(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** @type {import("../../../src/story/frame.js").FrameApi} */
export const fake = {
  frameId: (frame) =>
    createHash("sha256")
      .update(`ai4snow/frame/v1\n${canon(unsigned(frame))}`, "utf8")
      .digest("hex"),
  verify: (frame, publicKey) => {
    try {
      const key = typeof publicKey === "string" ? createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" }) : publicKey;
      return verifySignature(null, Buffer.from(`ai4snow/frame/v1\n${canon(unsigned(frame))}`, "utf8"), key, Buffer.from(frame.signature, "base64"));
    } catch {
      return false;
    }
  },
  validateFrame: (value) => {
    const frame = /** @type {any} */ (value);
    const ok = frame && frame.cadence === "step" && frame.reserved?.delivery === null && frame.reserved?.extension === null && Boolean(frame.signature);
    return ok ? { ok: true, frame } : { ok: false, problems: [{ reason: "invalid", message: "the fake refuses it" }] };
  },
  checkFrame: (frame, ctx, nowMs) => {
    if (ctx.closed === true) return { kind: "frame", reason: "expired" };
    if (nowMs >= Date.parse(frame.expiresAt) && ctx.purpose !== "reconcile") return { kind: "frame", reason: "expired" };
    return null;
  },
  horizon: (journal, retention) => {
    if (retention.historyExpires.value === null || retention.rollbackUntil.value === null) return "unknown";
    return journal.handles.length === 0 ? Date.parse(journal.firstOpenedAt) + 7 * DAY : "unknown";
  },
  compareRevision: (prev, next) => {
    /** @type {Record<string, string[] | undefined>} */
    const before = prev.kinds;
    const reasons = Object.entries(next.kinds).flatMap(([kind, tables]) =>
      (tables ?? []).filter((table) => !(before[kind] ?? []).includes(table)).map((table) => `a new table: ${kind} ${table}`),
    );
    for (const key of /** @type {const} */ (["writeRuns", "records", "scriptPosts"]))
      if (next.budget[key] > prev.budget[key]) reasons.push(`a higher budget: ${key}`);
    return { wider: reasons.length > 0, reasons };
  },
};
