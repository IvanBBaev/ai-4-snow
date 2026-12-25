// The tokens and the AI credits of a Copilot CLI turn, from the file that `--usage-output-file` names (FIX-310): each run of the
// CLI writes one when it ends. Its counts are the session's so far, not the process's: a resumed run's file holds the turns before
// it too, with the same `sessionStartTime`. The two recorded pairs that show this are in docs/backlog/FIX-310.md, and
// `countsOf` takes a file that does not go on from the last one as not known. Nothing here guesses: every doubt is a reason, in
// words of this file's own, never the file's content.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import path from "node:path";

/** The folder in the run's `harness/` that holds the files, apart from COPILOT_HOME, which holds the sessions only. */
export const USAGE_FOLDER = "copilot-usage";
/** A recorded file has some 3 KiB. */
export const USAGE_MAX_BYTES = 1024 * 1024;

export const usageFileOf = (root, turn) => path.join(root, "harness", USAGE_FOLDER, `turn-${turn}.json`);

/** What cannot be used of a turn's file, as the log says it. */
class Unusable extends Error {}

/** The text of a file that a program under test could have put there: a regular file, no link, no more than the limit. */
function readBounded(file) {
  let fd;
  try {
    if (!lstatSync(file).isFile()) throw new Unusable("is not a regular file");
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    if (!fstatSync(fd).isFile()) throw new Unusable("is not a regular file");
    const bytes = Buffer.alloc(USAGE_MAX_BYTES + 1);
    let length = 0;
    for (let read; length < bytes.length && (read = readSync(fd, bytes, length, bytes.length - length, null)) > 0;) length += read;
    if (length > USAGE_MAX_BYTES) throw new Unusable(`is larger than ${USAGE_MAX_BYTES} bytes`);
    return bytes.toString("utf8", 0, length);
  } catch (error) {
    if (error instanceof Unusable) throw error;
    throw new Unusable(error.code === "ENOENT" ? "is missing" : `cannot be read (${error.code ?? "unknown error"})`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const COUNTS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"];
const MODEL = /^[\w.:/-]{1,100}$/;

/** The parts of a usage file that the driver uses, checked: `{ start, requests, models, credits, creditsWhy }`. */
function parsed(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Unusable("is not whole JSON");
  }
  if (!isObject(value) || !isObject(value.modelMetrics)) throw new Unusable("has no metrics per model");
  if (typeof value.sessionStartTime !== "string" || !isCount(value.totalUserRequests)) throw new Unusable("does not tell its session's start and requests");
  const models = Object.entries(value.modelMetrics).map(([model, metrics]) => {
    const usage = metrics?.usage;
    if (!MODEL.test(model) || !isObject(usage) || !COUNTS.every((name) => isCount(usage[name]))) throw new Unusable("has a model without its token counts");
    // The input tokens include both cache counts.
    const uncachedInputTokens = usage.inputTokens - usage.cacheReadTokens - usage.cacheWriteTokens;
    if (uncachedInputTokens < 0) throw new Unusable("counts more cached tokens than input tokens");
    return {
      model,
      inputTokens: usage.inputTokens,
      uncachedInputTokens,
      cachedInputTokens: usage.cacheReadTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      outputTokens: usage.outputTokens,
    };
  });
  const used = models.filter(({ inputTokens, outputTokens }) => inputTokens + outputTokens > 0);
  if (!used.some(({ inputTokens }) => inputTokens > 0)) throw new Unusable("counts no input token");
  return { start: value.sessionStartTime, requests: value.totalUserRequests, models: used, ...creditsIn(value) };
}

/** The AI credits of a count of nano units, or undefined: a 0 beside used tokens is no measurement, as an account may not be metered. */
export const creditsOf = (nano) => (typeof nano === "number" && nano > 0 ? nano / 1e9 : undefined);

/**
 * The session's AI credits, of a file with used tokens. They are known only under the status `complete` and above 0: public
 * recordings have a 0 under `unavailable` and under `complete`, where the account's credits may not be metered. A file without a
 * status tells nothing of them, and the stream's stay.
 */
function creditsIn({ aiCreditsStatus: status, totalNanoAiu: nano }) {
  if (status === undefined || status === null) return {};
  if (status === "complete" && nano === 0) return { creditsWhy: "its usage file counts tokens but 0 AI credits, so they may not be metered" };
  if (status === "complete" && isCount(nano)) return { credits: creditsOf(nano) };
  return { creditsWhy: "its usage file does not tell all AI credits" };
}

/** What `file`, written by a turn of `session`, tells: its parts, or `{ why }`. */
export function readUsage(file) {
  try {
    return parsed(readBounded(file));
  } catch (error) {
    if (error instanceof Unusable) return { why: `its usage file ${error.message}` };
    throw error;
  }
}

const TOKENS = ["inputTokens", "uncachedInputTokens", "cachedInputTokens", "cacheWriteTokens", "outputTokens"];

/** Why `now` is not the same session as `last` some turns later; undefined when it is. */
function notAfter(last, now) {
  if (last.id !== now.id || last.start !== now.start) return "is of another session than the turn before";
  if (now.requests <= last.requests || TOKENS.some((name) => now.tokens[name] < last.tokens[name]))
    return "does not count on from the turn before, so it may be an old file or one process's count";
  return undefined;
}

/**
 * The fields that a turn's file adds to its `usage` event: `{ tokens?, models?, credits?, creditsWhy?, why? }`. `session` keeps the last
 * file of the session and the models of the run. The cost unit has one count of each kind and the gate one price per run, so
 * the tokens of a run with a second model stay out of it; the log has them per model.
 */
export function countsOf(file, session, fresh) {
  if (fresh) session.usageBefore = undefined;
  const { why, start, requests, models, ...credits } = readUsage(file);
  if (why) return { why };
  if (session.id === undefined) return { why: "its usage file cannot be tied to a session: the turn named none" };
  const tokens = Object.fromEntries(TOKENS.map((name) => [name, models.reduce((sum, counts) => sum + counts[name], 0)]));
  if (!Object.values(tokens).every(isCount)) return { why: "its usage file counts more tokens than a number can hold" };
  const now = { id: session.id, start, requests, tokens };
  const stale = session.usageBefore && notAfter(session.usageBefore, now);
  if (stale) return { why: `its usage file ${stale}` };
  session.usageBefore = now;
  session.usageModels ??= new Set();
  for (const { model } of models) session.usageModels.add(model);
  if (session.usageModels.size > 1) return { models, ...credits, why: "the run used more than one model, and the gate has one price per run" };
  return { tokens, models, ...credits };
}
