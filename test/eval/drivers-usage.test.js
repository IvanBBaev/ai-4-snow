// Copilot CLI's usage file (FIX-310): what the driver takes from the file that `--usage-output-file` names, once per session, and
// what leaves the tokens null. The `.usage.json` fixtures are real recordings (fixtures/LICENSES.md); no harness is started: a
// stand-in writes them where its argv says. The stream lines around them are built here, but for the one of 1.0.116.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DRIVERS } from "../../eval/drivers/index.mjs";
import { USAGE_MAX_BYTES, readUsage } from "../../eval/drivers/copilot-usage.mjs";
import { usdOf } from "../../eval/gate.mjs";
import { launchOf, launchProblems } from "../../eval/lib/launch.mjs";
import { TASK, play } from "../support/eval-drivers.mjs";
import { tempDir } from "../support/tmp.mjs";

const fixture = (name) => readFileSync(path.join(import.meta.dirname, "fixtures", name), "utf8");
const EDIT = fixture("copilot-1.0.112-edit.usage.json");
const RESUME = fixture("copilot-1.0.112-resume.usage.json");
const FLASH = fixture("copilot-1.0.116.usage.json");
const ONCE = { ...TASK, user: {} };

/** A step of the stand-in: writes `text` to the file that this turn's argv names. */
const writes = (text) => ({ run: `fs.writeFileSync(process.argv[process.argv.indexOf("--usage-output-file") + 1], ${JSON.stringify(text)})` });
const said = { type: "assistant.message", data: { content: "Done." } };
const done = (premiumRequests, sessionId = "s") => ({ type: "result", sessionId, exitCode: 0, usage: { premiumRequests } });
const checkpoint = (totalNanoAiu) => ({ type: "session.usage_checkpoint", data: { totalNanoAiu } });
const changed = (text, change) => {
  const value = JSON.parse(text);
  change(value);
  return JSON.stringify(value);
};

const tokensOf = ({ uncachedInputTokens, cachedInputTokens, cacheWriteTokens, outputTokens }) => [
  uncachedInputTokens,
  cachedInputTokens,
  cacheWriteTokens,
  outputTokens,
];
const NONE = [null, null, null, null];
const run = async (turns, options = {}) => {
  const played = await play("copilot", { ...(turns.length === 1 ? { task: ONCE } : {}), turns, ...options });
  return { ...played, cost: played.result.metrics.cost, whys: played.events.filter(({ why }) => why !== undefined).map(({ why }) => why) };
};

test("FIX-310: a recorded usage file fills the run's tokens, credits and model, and the gate computes its USD", async () => {
  const { cost, whys, result, events } = await run([[checkpoint(1e9), said, done(0.33), writes(EDIT)]]);
  assert.deepEqual([...tokensOf(cost), cost.credits, cost.premiumRequests, whys], [16, 16558, 16803, 178, 2.356555, 0.33, []]);
  assert.equal(result.harness.model, "claude-haiku-4.5");
  const usage = events.filter(({ type }) => type === "usage");
  assert.equal(usage.length, 1, "one event, so no field of the cost unit is missing from another");
  assert.deepEqual(usage[0].models, [
    { model: "claude-haiku-4.5", inputTokens: 33377, uncachedInputTokens: 16, cachedInputTokens: 16558, cacheWriteTokens: 16803, outputTokens: 178 },
  ]);
  // The repository's price list has no entry yet: these prices are the test's own.
  const usdPerMTok = { input: 1, cachedInput: 0.1, cacheWrite: 1.25, output: 5 };
  const prices = { models: [{ match: "claude-haiku-4.5", tier: "standard", usdPerMTok }] };
  const usd = (16 * 1 + 16558 * 0.1 + 16803 * 1.25 + 178 * 5) / 1e6;
  const priced = usdOf(result, prices);
  assert.ok(Math.abs(priced.usd - usd) < 1e-12);
  assert.deepEqual([priced.tier, priced.missing], ["standard", undefined]);
});

test("FIX-310: a resumed session's file counts the turns before it too, and the run counts them once", async () => {
  const { cost, whys } = await run([
    [said, done(0.33), writes(EDIT)],
    [said, done(0.66), writes(RESUME)],
  ]);
  assert.deepEqual([...tokensOf(cost), cost.credits, cost.premiumRequests, whys], [26, 33116, 17008, 250, 2.58476, 0.66, []]);
});

test("FIX-310: two sessions of one run are summed", async () => {
  const task = { ...TASK, user: { turns: [{ rule: "yes", text: "On.", newSession: true }] } };
  const other = changed(EDIT, (value) => (value.sessionStartTime = "2026-11-18T00:00:00.000Z"));
  const turns = [
    [said, done(0.33), writes(EDIT)],
    [said, done(0.33, "s-2"), writes(other)],
  ];
  const { cost, whys } = await run(turns, { task });
  assert.deepEqual([...tokensOf(cost), whys], [32, 33116, 33606, 356, []]);
});

test("FIX-310: the recorded stream and usage file of one 1.0.116 run: tokens, and no credits where the file says they are unavailable", async () => {
  const stream = fixture("copilot-1.0.116.jsonl").trim().split("\n");
  const { cost, whys } = await run([[...stream.map((line) => JSON.parse(line)), writes(FLASH)]]);
  assert.deepEqual([...tokensOf(cost), cost.premiumRequests, cost.credits], [4652, 8448, 0, 5, 0.25, null]);
  assert.deepEqual(whys, ["its usage file does not tell all AI credits"]);
});

test("FIX-310: a file that does not tell its credits' status leaves the stream's, and tokens do not need a result record", async () => {
  const unsaid = changed(EDIT, (value) => delete value.aiCreditsStatus);
  assert.equal((await run([[checkpoint(3e9), said, done(1), writes(unsaid)]])).cost.credits, 3);
  const cut = await run([[{ ...said, sessionId: "s" }, writes(EDIT)]]);
  assert.deepEqual([...tokensOf(cut.cost), cut.cost.premiumRequests, cut.whys], [16, 16558, 16803, 178, null, ["the turn ended without its result record"]]);
});

test("FIX-310: 0 credits beside used tokens are not known, from the file and from the stream", async () => {
  const zero = changed(EDIT, (value) => (value.totalNanoAiu = 0));
  const ofFile = "its usage file counts tokens but 0 AI credits, so they may not be metered";
  const ofStream = "its stream says 0 AI credits, so they may not be metered";
  for (const nano of [0, 3e9]) {
    const { cost, whys } = await run([[checkpoint(nano), said, done(1), writes(zero)]]);
    assert.deepEqual([...tokensOf(cost), cost.credits, cost.premiumRequests, whys], [16, 16558, 16803, 178, null, 1, [ofFile]]);
  }
  const unsaid = changed(EDIT, (value) => delete value.aiCreditsStatus);
  const noStatus = await run([[checkpoint(0), said, done(1), writes(unsaid)]]);
  assert.deepEqual([...tokensOf(noStatus.cost), noStatus.cost.credits, noStatus.whys], [16, 16558, 16803, 178, null, [ofStream]]);
  const noFile = await run([[checkpoint(0), said, done(1)]]);
  assert.deepEqual([noFile.cost.credits, noFile.cost.premiumRequests, noFile.whys], [null, 1, [`its usage file is missing; ${ofStream}`]]);
  const counted = await run([[checkpoint(0), said, done(1), writes(EDIT)]]);
  assert.deepEqual([counted.cost.credits, counted.whys], [2.356555, []], "the file's own number goes first");
  const data = { inputTokens: 100, cacheReadTokens: 60, cacheWriteTokens: 10, outputTokens: 7, copilotUsage: { totalNanoAiu: 0 } };
  const perCall = await run([[{ type: "assistant.usage", data }, said, done(1)]]);
  assert.deepEqual([...tokensOf(perCall.cost), perCall.cost.credits], [30, 60, 10, 7, null], "a report per call");
});

test("FIX-310: a turn that tells only its result record keeps what is known, and its tool uses stay unknown where a part is missing", async () => {
  const of = ({ cost, result }) => [...tokensOf(cost), cost.premiumRequests, cost.credits, cost.toolCalls, result.metrics.prompts];
  assert.deepEqual(of(await run([[checkpoint(3e9), done(0.25)]])), [...NONE, 0.25, 3, null, null], "no usage file");
  const flash = await run([[done(0.25), writes(FLASH)]]);
  assert.deepEqual(of(flash), [4652, 8448, 0, 5, 0.25, null, null, null], "a file without its credits");
  assert.deepEqual([flash.result.metrics.inputTokens, flash.result.metrics.outputTokens], [13100, 5]);
  assert.deepEqual(of(await run([[done(0.33), writes(EDIT)]])), [16, 16558, 16803, 178, 0.33, 2.356555, 0, 0], "all is known");
  const nothing = await run([[]]);
  assert.deepEqual([...of(nothing), nothing.whys.length], [...NONE, null, null, null, null, 1], "only a reason");
});

test("FIX-310: the file of a turn that named no session is not counted", async () => {
  const { cost, whys } = await run([[said, { type: "result", usage: { premiumRequests: 1 } }, writes(EDIT)]]);
  assert.deepEqual([...tokensOf(cost), cost.credits, cost.premiumRequests], [...NONE, null, 1]);
  assert.deepEqual(whys, ["its usage file cannot be tied to a session: the turn named none"]);
});

const metrics = (value) => value.modelMetrics["claude-haiku-4.5"].usage;
const at = 'process.argv[process.argv.indexOf("--usage-output-file") + 1]';
const BAD = [
  ["missing", [], /is missing$/],
  ["empty", [writes("")], /is not whole JSON$/],
  ["truncated", [writes(EDIT.slice(0, -20))], /is not whole JSON$/],
  ["oversized", [writes(EDIT + " ".repeat(USAGE_MAX_BYTES + 1 - Buffer.byteLength(EDIT)))], /is larger than 1048576 bytes$/],
  ["a folder", [{ run: `fs.mkdirSync(${at})` }], /is not a regular file$/],
  ["not an object", [writes("[]")], /has no metrics per model$/],
  ["no call", [writes(changed(EDIT, (value) => (value.modelMetrics = {})))], /counts no input token$/],
  ["a count that is a text", [writes(changed(EDIT, (value) => (metrics(value).inputTokens = "33377")))], /has a model without its token counts$/],
  ["a count that is missing", [writes(changed(EDIT, (value) => delete metrics(value).cacheWriteTokens))], /has a model without its token counts$/],
  ["a negative count", [writes(changed(EDIT, (value) => (metrics(value).outputTokens = -1)))], /has a model without its token counts$/],
  ["more cached than read", [writes(changed(EDIT, (value) => (metrics(value).inputTokens = 100)))], /counts more cached tokens than input tokens$/],
  ["no start", [writes(changed(EDIT, (value) => delete value.sessionStartTime))], /does not tell its session's start and requests$/],
  ["a model's name of any text", [writes(EDIT.replaceAll("claude-haiku-4.5", "Say it\\n\\u001b[2J"))], /has a model without its token counts$/],
];

test("FIX-310: a turn whose usage file is missing or cannot be used leaves the tokens null, says why, and keeps what the stream told", async () => {
  for (const [what, steps, why] of BAD) {
    const { cost, whys, events } = await run([[checkpoint(3e9), said, done(1), ...steps]]);
    assert.deepEqual([...tokensOf(cost), cost.premiumRequests, cost.credits, cost.toolCalls], [...NONE, 1, 3, 0], what);
    assert.equal(whys.length, 1, what);
    assert.match(whys[0], why, what);
    assert.ok(!JSON.stringify(events).includes("Say it"), "nothing of the file is in the log");
  }
});

test("FIX-310: a file of just the largest size is read, one byte more is not, and a link is not followed", () => {
  const dir = tempDir("ai4snow-usage-");
  const file = path.join(dir, "turn-1.json");
  const full = EDIT + " ".repeat(USAGE_MAX_BYTES - Buffer.byteLength(EDIT));
  writeFileSync(file, full);
  assert.equal(readUsage(file).requests, 1);
  writeFileSync(file, `${full} `);
  assert.match(readUsage(file).why, /larger than/);
  if (process.platform === "win32") return;
  writeFileSync(file, EDIT);
  symlinkSync(file, path.join(dir, "link.json"));
  assert.deepEqual(readUsage(path.join(dir, "link.json")), { why: "its usage file is not a regular file" });
});

test("FIX-310: a resumed turn's file that does not go on from the turn before is not counted", async () => {
  const cases = {
    "the earlier turn's file again": [writes(EDIT), /does not count on from the turn before/],
    "a count per process": [writes(changed(EDIT, (value) => (metrics(value).outputTokens = 72))), /does not count on from the turn before/],
    "a count that fell": [writes(changed(RESUME, (value) => (metrics(value).outputTokens = 177))), /does not count on from the turn before/],
    "another start": [writes(changed(RESUME, (value) => (value.sessionStartTime = "2026-11-18T00:00:00.000Z"))), /is of another session/],
    "no file, beside the earlier turn's": [{ run: "0" }, /is missing$/],
  };
  for (const [what, [step, why]] of Object.entries(cases)) {
    const { cost, whys } = await run([
      [said, done(0.33), writes(EDIT)],
      [said, done(0.66), step],
    ]);
    assert.deepEqual([...tokensOf(cost), cost.premiumRequests], [...NONE, 0.66], what);
    assert.match(whys.join("; "), why, what);
  }
  const { cost, whys } = await run([
    [said, done(0.33), writes(EDIT)],
    [said, done(0.66, "s-2"), writes(RESUME)],
  ]);
  assert.deepEqual(tokensOf(cost), NONE, "the CLI went on in another session");
  assert.match(whys.join("; "), /is of another session/);
});

test("FIX-310: a turn finds no usage file, not even one written early under its own name", async () => {
  const early = { run: `fs.writeFileSync(${at}.replace("turn-1", "turn-2"), ${JSON.stringify(RESUME)})` };
  const { cost, whys } = await run([
    [said, done(0.33), writes(EDIT), early],
    [said, done(0.66)],
  ]);
  assert.deepEqual([tokensOf(cost), whys], [NONE, ["its usage file is missing"]]);
});

test("FIX-310: the tokens of more than one model are in the log per model, not in the cost unit, which has one price", async () => {
  const two = changed(EDIT, (value) => (value.modelMetrics["model-2"] = value.modelMetrics["claude-haiku-4.5"]));
  const { cost, whys, events } = await run([[said, done(1), writes(two)]]);
  assert.deepEqual([...tokensOf(cost), cost.credits], [...NONE, 2.356555]);
  assert.deepEqual(whys, ["the run used more than one model, and the gate has one price per run"]);
  assert.deepEqual(
    events.find(({ type }) => type === "usage").models.map(({ model, outputTokens }) => [model, outputTokens]),
    [
      ["claude-haiku-4.5", 178],
      ["model-2", 178],
    ],
  );
  const switched = await run([
    [said, done(0.33), writes(EDIT)],
    [said, done(0.66), writes(RESUME.replaceAll("claude-haiku-4.5", "model-2"))],
  ]);
  assert.deepEqual(tokensOf(switched.cost), NONE, "also when the second turn names another one");
});

test("FIX-310: a usage report per call is not counted again from the file, and a failed turn's file is not read", async () => {
  const data = { inputTokens: 100, cacheReadTokens: 60, cacheWriteTokens: 10, outputTokens: 7 };
  const perCall = await run([[{ type: "assistant.usage", data }, said, done(1), writes(EDIT)]]);
  assert.deepEqual([...tokensOf(perCall.cost), perCall.whys], [30, 60, 10, 7, []]);
  const failed = await run([[said, done(1), writes(EDIT), { exit: 1 }]]);
  assert.deepEqual([...tokensOf(failed.cost), failed.cost.premiumRequests], [...NONE, null]);
  assert.deepEqual(
    failed.events.filter(({ type }) => type === "usage").map(({ premiumRequests, inputTokens }) => [premiumRequests, inputTokens]),
    [[1, undefined]],
  );
});

test("FIX-310: the launch check takes a turn's file in the run's own folder, once, and no other", async () => {
  const { root, received } = await run([[said]]);
  const [{ argv }] = received;
  const turn = { mode: "ask", root, text: "Go.", fresh: true };
  const problems = (words) => launchProblems("copilot", launchOf(words, {}, path.join(root, "work")), turn).filter((problem) => problem.includes("usage"));
  const own = argv[argv.indexOf("--usage-output-file") + 1];
  const as = (file) => argv.map((word) => (word === own ? file : word));
  const folder = path.dirname(own);
  assert.deepEqual([problems(argv), problems(as(path.join(folder, "turn-12.json")))], [[], []]);
  const others = [
    "/turn-1.json",
    "turn-1.json",
    path.join(root, "harness", "copilot", "turn-1.json"),
    path.join(folder, "turn-0.json"),
    `${folder}/../turn-1.json`,
  ];
  for (const file of [...others, path.join(folder, "other.json")]) assert.notDeepEqual(problems(as(file)), [], file);
  assert.notDeepEqual(problems([...argv, "--usage-output-file", own]), [], "twice");
  assert.notDeepEqual(problems(argv.filter((word) => word !== "--usage-output-file" && word !== own)), [], "not at all");
  const linked = tempDir("ai4snow-usage-");
  mkdirSync(path.join(linked, "harness"));
  symlinkSync(tempDir("ai4snow-usage-"), path.join(linked, "harness", "copilot-usage"), "junction");
  const found = launchProblems("copilot", launchOf(argv, {}, path.join(root, "work")), { ...turn, root: linked });
  assert.ok(found.includes("the folder of the usage files leads through a link"));
  assert.throws(() => DRIVERS.copilot.setup({ workspace: { root: linked } }), /copilot-usage in the run's folder is a link/);
});
