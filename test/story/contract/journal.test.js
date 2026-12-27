import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { instanceKey } from "../../../build/identity.js";
import { storyFolder, storyInstance, storyPlace } from "../../../build/story/instance.js";
import { dataDir, testEnv, writeInstance } from "../../support/cli.mjs";
import { contextOf } from "../../support/story-context.mjs";
import * as real from "../../../build/story/journal.js";
import { fake } from "../fakes/journal.js";
import { contract } from "../fakes/contract.js";

const PLACE = { dataDir: path.resolve(path.sep, "data"), instanceKey: "dev1" };

contract({
  module: "journal",
  item: "B-907",
  todo: true,
  real,
  fake,
  cases: {
    "the head is the last line's seq and hash": async (api) => {
      const lines = await api.read(PLACE, "demo-story");
      const head = await api.head(PLACE, "demo-story");
      return head.seq === lines.at(-1).seq && head.h === lines.at(-1).h;
    },
  },
});

test("a verb run through main gets the data folder and the instance key, and the journal's and the store's folder is formed from them (FIX-235)", async () => {
  const env = testEnv({ AI4SNOW_INSTANCE: "dev" });
  writeInstance(env, "dev");
  // The key comes from the profile's host, never from its name.
  writeInstance(env, "mine", { host: "snow.example.com", customDomain: true });
  for (const [argv, host] of [
    [["story", "status", "demo-story"], "dev1.service-now.com"],
    [["story", "status", "demo-story", "-i", "mine"], "snow.example.com"],
  ]) {
    const ctx = await contextOf(argv, { env });
    const place = storyPlace(ctx, storyInstance(ctx));
    assert.deepEqual(place, { dataDir: dataDir(env), instanceKey: instanceKey(host) }, argv.join(" "));
    assert.equal(storyFolder(place, ctx.storyId), path.join(dataDir(env), "stories", instanceKey(host), "demo-story"));
  }
  assert.equal(existsSync(path.join(dataDir(env), "stories")), false, "naming the folder makes none");
});

test("the instance the verb's own parse chose gives the key: the dispatcher's early read never does, and an unknown profile is refused (FIX-235)", async () => {
  const env = testEnv({ AI4SNOW_INSTANCE: "dev" });
  writeInstance(env, "dev");
  writeInstance(env, "prod");
  // The dispatcher's early read takes the value of a verb's short option (`-cimg`) for instance `mg`; the verb's own parse does not.
  const ctx = await contextOf(["story", "status", "demo-story", "-cimg", "-c", "x"], { env });
  assert.equal(ctx.instance, "mg");
  assert.equal(storyPlace(ctx, "prod").instanceKey, "prod1");
  assert.throws(() => storyPlace(ctx, "nope"), /Unknown instance "nope"/);
  // With no profile at all the context is still made: a verb that needs no instance runs, and a stub refuses not-built.
  const bare = await contextOf(["story", "status"], { env: testEnv() });
  assert.throws(() => storyPlace(bare, "dev"), /Unknown instance "dev"/);
});

test("a relative data folder is made absolute, so a story's folder is formed from it too (FIX-235)", async () => {
  const env = testEnv();
  writeInstance(env, "dev");
  const relative = path.relative(process.cwd(), env.AI4SNOW_HOME);
  for (const vars of [{ AI4SNOW_HOME: relative }, { AI4SNOW_DATA: path.join(relative, "data") }]) {
    const ctx = await contextOf(["story", "status", "demo-story", "-i", "dev"], { env: { ...env, ...vars } });
    assert.equal(ctx.platform, process.platform);
    assert.equal(storyFolder(storyPlace(ctx, "dev"), "demo-story"), path.join(dataDir(env), "stories", "dev1", "demo-story"), JSON.stringify(vars));
  }
});

test("a story's folder never leaves the data folder: a key or an id that is not one is refused (FIX-235)", () => {
  for (const key of ["", "..", "a/b", "a\\b", "A", ".x"]) assert.throws(() => storyFolder({ ...PLACE, instanceKey: key }, "demo"), /not an instance key/, key);
  for (const id of ["", "..", "../x", "a/b", "A"]) assert.throws(() => storyFolder(PLACE, id), /not a story id/, id);
  assert.throws(() => storyFolder({ ...PLACE, dataDir: "data" }, "demo"), /absolute/);
});
