import { test } from "node:test";
import assert from "node:assert/strict";
import { testEnv } from "../../support/cli.mjs";
import { contextOf } from "../../support/story-context.mjs";
import * as real from "../../../build/approval/key.js";
import { tempDir } from "../../support/tmp.mjs";
import { fake } from "../fakes/approval-key.js";
import { contract } from "../fakes/contract.js";

const PASSPHRASE = "the person's own passphrase";
const NOW = Date.parse("2030-01-01T00:00:00.000Z");

contract({
  module: "approval-key",
  item: "B-913",
  todo: false,
  real,
  fake,
  cases: {
    "load gives back the record create made, and the fingerprint of its public key is its keyFp": async (api) => {
      const dir = tempDir("ai4snow-key-contract-");
      const made = await api.create(dir, PASSPHRASE, NOW);
      const record = await api.load(dir);
      return record.keyFp === made.keyFp && record.publicKey === made.publicKey && api.fingerprint(record.publicKey) === record.keyFp;
    },
    "create and load give the public record only, never the sealed private half": async (api) => {
      const dir = tempDir("ai4snow-key-contract-");
      const fields = (record) => Object.keys(record).sort().join(",");
      const PUBLIC = "createdAt,keyFp,publicKey,reserved,v";
      return fields(await api.create(dir, PASSPHRASE, NOW)) === PUBLIC && fields(await api.load(dir)) === PUBLIC;
    },
    "a wrong passphrase opens nothing": async (api) => {
      const dir = tempDir("ai4snow-key-contract-");
      await api.create(dir, PASSPHRASE, NOW);
      return (await api.unlock(dir, `${PASSPHRASE}.`)) === null;
    },
  },
});

test("a verb run through main loads the key from the folder its context carries; absent, the context names none (FIX-235)", async () => {
  const dir = tempDir("ai4snow-key-context-");
  const made = await real.create(dir, PASSPHRASE, NOW);
  const ctx = await contextOf(["story", "status"], { env: testEnv(), seams: { approvalKeyDir: dir } });
  assert.equal(ctx.approvalKeyDir, dir);
  assert.equal((await real.load(ctx.approvalKeyDir)).keyFp, made.keyFp);
  assert.equal(
    "approvalKeyDir" in (await contextOf(["story", "status"], { env: testEnv(), seams: { approvalKeyDir: undefined } })),
    false,
    "B-913's pinned default is the verb's to take",
  );
});
