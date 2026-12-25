import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import * as real from "../../../build/story/engine/frame-open.js";
import { fake } from "../fakes/frame-open.js";
import { contract } from "../fakes/contract.js";
import { frame } from "../fakes/examples.js";
import { instanceKey } from "../../../build/identity.js";
import { frameId } from "../../../build/story/frame.js";
import { s0 } from "../../../build/story/flow.js";
import { createHarness, PROFILE, runStory } from "../../support/story-deps.mjs";

contract({
  module: "frame-open",
  item: "B-915",
  todo: true,
  real,
  fake,
  cases: {
    "an opened frame is unsigned until the person signs it": async (api) => {
      const { story, class: dataClass, envRole, application, updateSet, kinds, signing, planHash, profile, account } = frame;
      const request = { story, class: dataClass, envRole, application, updateSet, kinds, signing, planHash, profile, account };
      return !("signature" in (await api.open({}, request)));
    },
  },
});

// Through `story frame open` on the walking skeleton: the summary the person reads needs the frame `open` returned, so the
// journal's length at that prompt is its length after `open`.
const frameLines = (run, length) => run.journal.filter((line) => line.type === "frame" && line.seq <= length);
/** The first revision's file in the story's folder of the store (B-907 item 6). */
const frameFile = (harness, story) => path.join(harness.dataDir, "stories", instanceKey(PROFILE.host), story, "frame.r1.json");

test("frame-open: the journal holds no `frame` line after `open` and one after the person's signature", async () => {
  const { harness, run } = await runStory(s0());
  const shown = run.record.find((entry) => entry.what === "shown" && entry.verb === "story frame open");
  const signed = run.record.find((entry) => entry.what === "signed" && entry.type === "frame");
  const answer = run.record.find((entry) => entry.what === "answer" && entry.verb === "story frame open");
  assert.ok(run.record.indexOf(shown) < run.record.indexOf(signed) && run.record.indexOf(signed) < run.record.indexOf(answer));
  assert.equal("signature" in signed.x, false);
  assert.deepEqual(frameLines(run, shown.journalLength), []);
  assert.deepEqual(frameLines(run, signed.journalLength), []);
  assert.deepEqual(
    frameLines(run, answer.head.seq).map((line) => line.frameId),
    [frameId({ ...signed.x, signature: signed.signature })],
  );
  assert.deepEqual(JSON.parse(readFileSync(frameFile(harness, s0().story), "utf8")), { ...signed.x, signature: signed.signature });
});

test("frame-open: the `frame` line is appended only once the frame's file is written: a file that cannot be written leaves no line", async () => {
  const harness = await createHarness();
  const file = frameFile(harness, s0().story);
  // A folder in the file's place, made after the signature: the write fails, and only the write.
  harness.afterSignature = (type) => type === "frame" && mkdirSync(file, { recursive: true });
  const run = await harness.run(s0());
  const answer = run.record.find((entry) => entry.what === "answer" && entry.verb === "story frame open");
  assert.equal(run.record.filter((entry) => entry.what === "signed" && entry.type === "frame").length, 1);
  assert.deepEqual(readdirSync(file), []);
  assert.notEqual(answer.exit, 0);
  assert.deepEqual(frameLines(run, Infinity), []);
});

test("frame-open: a frame the person does not sign leaves no `frame` line and no frame file", async () => {
  const harness = await createHarness();
  harness.passphrase = "not the one the person types";
  const run = await harness.run(s0());
  const answer = run.record.find((entry) => entry.what === "answer" && entry.verb === "story frame open");
  assert.equal(answer.exit, 3);
  assert.ok(run.record.some((entry) => entry.what === "shown" && entry.verb === "story frame open"));
  assert.equal(
    run.record.some((entry) => entry.what === "signed"),
    false,
  );
  assert.deepEqual(frameLines(run, Infinity), []);
  const stories = path.join(harness.dataDir, "stories");
  const files = existsSync(stories) ? readdirSync(stories, { recursive: true }) : [];
  assert.deepEqual(
    files.filter((file) => path.basename(String(file)).startsWith("frame.")),
    [],
  );
});
