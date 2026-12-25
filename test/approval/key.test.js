// The approval key (B-913; OD-41 D1, OD-52 I4-Q6, OD-53 I4-U9, OD-77 E17-Q8), through an injected terminal: typed
// signatures and their known-answer vectors, the sealed file and what it refuses, NEW KEY, the files' privacy, the unlock
// of a sitting (the terminal rule, the harness marker, three wrong passphrases) and the reader's line editing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign as ed25519Sign } from "node:crypto";
import { chmodSync, readdirSync, readFileSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as key from "../../build/approval/key.js";
import * as keyFile from "../../build/approval/key-file.js";
import { unlockAtTerminal } from "../../build/approval/terminal.js";
import { LineEditor, MAX_BYTES } from "../../build/approval/passphrase.js";
import { sign, verify } from "../../build/approval/sign.js";
import { NEW_KEY_MS as CARD_NEW_KEY_MS } from "../../build/story/card.js";
import { SIGNED_TYPES } from "../../build/story/types.js";
import { heldTemp, withFaults } from "../support/file-faults.mjs";
import { SCHEMAS } from "../support/schema.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PASSPHRASE = "the person's own passphrase";
const NOW = Date.parse("2030-01-01T00:00:00.000Z");
const HOUR = 3_600_000;
const posix = process.platform !== "win32";

/** A fixed Ed25519 key, the seed 00 01 … 1f, as PKCS#8 DER in base64; its public half and fingerprint. */
const PKCS8 = "MC4CAQAwBQYDK2VwBCIEIAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f";
const SPKI = "MCowBQYDK2VwAyEAA6EHv/POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg=";
const FP = "SHA256:oFCDfYUHBYLM9zlLCYiEfMMSy4glm4lImfbyOc8XkaU";

/** One object per signed type; the approval holds fractional values as strings, as B-909's decimals travel. */
const OBJECTS = {
  frame: { frameId: "f-1", revision: 1, expiresAt: "2030-01-01T08:00:00.000Z", kinds: ["data"] },
  "frame-event": { type: "resume", frameId: "f-1", keyFp: FP },
  approval: {
    cardHash: "a".repeat(64),
    frameId: "f-1",
    nonce: "n-1",
    approvedAt: "2030-01-01T01:00:00.000Z",
    channel: "terminal",
    keyFp: FP,
    amount: "12.50",
    rate: "0.075",
  },
  decision: { step: "one", as: "accepted", reasonLength: 4, reasonHash: "b".repeat(64) },
};
const VECTORS = {
  frame: "4nujElMLKnuCy7ExPtxcH3QqAqPqMZbRs6gmtz07sM0aR36oY7G27l01e7CCkmiczO/zc2aDs1Kk8fZKIj3CCQ==",
  "frame-event": "s1EkbSl0VaJgL2kCtYt736iotW9ITbja7QItE18NLzpFsvLsEMYbSTpSnB9DfHJg60pRviLGP0ZN1rrfwFCYCQ==",
  approval: "crOPSwcvj4t+Q3WpXpccHELuVk67UFaB54JDTfzrveQrJ/73hPR7my51z2EBYI9CIGinwe7YzmpBNvK6ILBCAw==",
  decision: "gGeH0hdA/KTjrJkhb2C0PhgEMHUVWaAxhkxsxk4LnzXzwcMl66Vf7u+/+3e2mUxY67ErBo9B9koCM14NMpeTCg==",
};

const flip = (b64) => {
  const bytes = Buffer.from(b64, "base64");
  bytes[0] ^= 1;
  return bytes.toString("base64");
};

/** A key made in a fresh folder; its file's path and its stored JSON. */
async function made() {
  const dir = tempDir("ai4snow-key-");
  const record = await key.create(dir, PASSPHRASE, NOW);
  const file = path.join(dir, key.KEY_FILE);
  return { dir, file, record, stored: JSON.parse(readFileSync(file, "utf8")) };
}

/** The person's terminal as tests inject it: the answers it types, and the prompts it showed. */
function terminal(answers, more = {}) {
  const prompts = [];
  const facts = {
    env: {},
    platform: "linux",
    stdinIsTTY: true,
    async readSecret(prompt) {
      prompts.push(prompt);
      return answers.shift() ?? "";
    },
    ...more,
  };
  return { prompts, facts };
}

test("known-answer vectors: RFC 8032's first, and a fixed key's signature of each signed type (OD-53 I4-U9)", () => {
  const seed = Buffer.from("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", "hex");
  const rfc = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
  assert.equal(
    createPublicKey(rfc).export({ type: "spki", format: "der" }).subarray(12).toString("hex"),
    "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
  );
  assert.equal(
    ed25519Sign(null, Buffer.alloc(0), rfc).toString("hex"),
    "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
  );
  const fixed = createPrivateKey({ key: Buffer.from(PKCS8, "base64"), format: "der", type: "pkcs8" });
  assert.equal(createPublicKey(fixed).export({ type: "spki", format: "der" }).toString("base64"), SPKI);
  assert.equal(key.fingerprint(SPKI), FP);
  assert.deepEqual(Object.keys(VECTORS), [...SIGNED_TYPES]);
  for (const type of SIGNED_TYPES) {
    assert.equal(sign(type, OBJECTS[type], PKCS8), VECTORS[type], type);
    assert.equal(sign(type, OBJECTS[type], fixed), VECTORS[type], `${type}, from a KeyObject`);
    assert.ok(verify(type, OBJECTS[type], VECTORS[type], SPKI), type);
  }
});

test("sign and verify round-trip for each type; a changed object, another key, another type or another signature fails; a type outside the four, a fraction and a public key are not signed", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const other = generateKeyPairSync("ed25519").publicKey;
  for (const type of SIGNED_TYPES) {
    const signature = sign(type, OBJECTS[type], privateKey);
    assert.ok(verify(type, OBJECTS[type], signature, publicKey), type);
    assert.equal(verify(type, { ...OBJECTS[type], extra: 1 }, signature, publicKey), false, `${type}: a changed object`);
    assert.equal(verify(type, OBJECTS[type], signature, other), false, `${type}: another key`);
    for (const another of SIGNED_TYPES.filter((name) => name !== type))
      assert.equal(verify(another, OBJECTS[type], signature, publicKey), false, `${type} verified as ${another}`);
    assert.equal(verify("card", OBJECTS[type], signature, publicKey), false, `${type} verified as a card`);
    assert.equal(verify(type, OBJECTS[type], flip(signature), publicKey), false, `${type}: another signature`);
    assert.equal(verify(type, OBJECTS[type], signature, privateKey), false, `${type}: a private key is no public key`);
  }
  assert.throws(() => sign("card", OBJECTS.frame, privateKey), /not a signed type/);
  assert.throws(() => sign("approval", { amount: 12.5 }, privateKey), /not an integer/);
  assert.throws(() => sign("approval", OBJECTS.approval, publicKey), /not an Ed25519 private key/);
});

test("create writes approval-key.v1, 0600 in a 0700 folder, which never holds the private key in clear; load returns its public record; the passphrase opens the same key and a wrong one nothing", async () => {
  const dir = path.join(tempDir("ai4snow-key-"), "approval");
  const record = await key.create(dir, PASSPHRASE, NOW);
  assert.deepEqual(Object.keys(record), ["v", "keyFp", "publicKey", "createdAt", "reserved"]);
  assert.deepEqual([record.createdAt, record.keyFp], ["2030-01-01T00:00:00.000Z", key.fingerprint(record.publicKey)]);
  const file = path.join(dir, key.KEY_FILE);
  assert.deepEqual(readdirSync(dir), [key.KEY_FILE], "no temporary file is left");
  if (posix) assert.deepEqual([statSync(file).mode & 0o777, statSync(dir).mode & 0o777], [0o600, 0o700]);
  const text = readFileSync(file, "utf8");
  const stored = JSON.parse(text);
  assert.ok(SCHEMAS["approval-key"](stored), JSON.stringify(SCHEMAS["approval-key"].errors));
  assert.deepEqual(await key.load(dir), record);
  const opened = await key.unlock(dir, PASSPHRASE);
  assert.equal(createPublicKey(opened).export({ type: "spki", format: "der" }).toString("base64"), record.publicKey);
  const pkcs8 = opened.export({ type: "pkcs8", format: "der" });
  for (const clear of [pkcs8, pkcs8.subarray(16)])
    for (const encoding of ["base64", "base64url", "hex"]) assert.ok(!text.includes(clear.toString(encoding)), `the private key in clear (${encoding})`);
  assert.equal(await key.unlock(dir, `${PASSPHRASE}.`), null);
  assert.equal(await key.unlock(dir, PASSPHRASE.toUpperCase()), null);
  assert.ok(verify("approval", OBJECTS.approval, sign("approval", OBJECTS.approval, opened), record.publicKey));
});

test("a tampered key file fails: its public key with a matching fingerprint, the creation time, the salt, the iv, the ciphertext or the tag opens nothing; an unknown parameter, another key's fingerprint or another field is refused at load", async () => {
  const { dir, file, stored } = await made();
  const otherKey = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const write = (change) => {
    const copy = structuredClone(stored);
    change(copy);
    writeFileSync(file, JSON.stringify(copy));
  };
  for (const [what, change] of [
    [
      "the public key and its fingerprint",
      (f) => {
        f.publicKey = otherKey;
        f.keyFp = key.fingerprint(otherKey);
      },
    ],
    ["the creation time", (f) => (f.createdAt = "2030-01-01T00:00:01.000Z")],
    ["the salt", (f) => (f.sealed.kdf.salt = flip(f.sealed.kdf.salt))],
    ["the iv", (f) => (f.sealed.iv = flip(f.sealed.iv))],
    ["the ciphertext", (f) => (f.sealed.ciphertext = flip(f.sealed.ciphertext))],
    ["the tag", (f) => (f.sealed.tag = flip(f.sealed.tag))],
  ]) {
    write(change);
    assert.equal(await key.unlock(dir, PASSPHRASE), null, what);
  }
  for (const [what, change, why] of [
    ["N", (f) => (f.sealed.kdf.N = 2 ** 14), /a parameter set this version does not know/],
    ["maxmem", (f) => delete f.sealed.kdf.maxmem, /sealed\.kdf is not a scrypt record/],
    ["the fingerprint", (f) => (f.keyFp = key.fingerprint(otherKey)), /keyFp is not the public key's fingerprint/],
    ["the cipher", (f) => (f.sealed.cipher = "aes-128-gcm"), /sealed\.cipher is not aes-256-gcm/],
    ["another field", (f) => (f.privateKey = PKCS8), /its fields are not approval-key\.v1's/],
    ["the sealed key", (f) => delete f.sealed, /its fields are not approval-key\.v1's/],
  ]) {
    write(change);
    await assert.rejects(key.load(dir), why, what);
    await assert.rejects(key.unlock(dir, PASSPHRASE), why, what);
  }
  writeFileSync(file, "{ not json");
  await assert.rejects(key.load(dir), /is not JSON/);
  write(() => {});
  assert.ok(await key.unlock(dir, PASSPHRASE), "the file as it was opens again");
});

test("the loader refuses a createdAt that names no real instant (month 13, 25:61:61, 30 February), as it refuses a file outside the schema (B-912's key-created-at-pattern)", async () => {
  const { dir, file, stored } = await made();
  for (const createdAt of ["2030-13-01T00:00:00.000Z", "2030-01-01T25:61:61.000Z", "2030-02-30T00:00:00Z", "2030-01-01T00:00:00+01:00", "2030-01-01"]) {
    writeFileSync(file, JSON.stringify({ ...stored, createdAt }));
    await assert.rejects(key.load(dir), /createdAt names no real instant/, createdAt);
    assert.equal(keyFile.instantOf(createdAt), null, createdAt);
  }
  for (const createdAt of ["2030-13-01T00:00:00.000Z", "2030-01-01T25:61:61.000Z"])
    assert.equal(SCHEMAS["approval-key"]({ ...stored, createdAt }), false, createdAt);
  assert.deepEqual([keyFile.instantOf("2030-01-01T00:00:00Z"), keyFile.instantOf("2030-01-01T00:00:00.000Z")], [NOW, NOW]);
});

test("create refuses while a key exists and keeps it; a passphrase under 16 characters makes no key; 16 characters count as characters", async () => {
  const { dir, record } = await made();
  await assert.rejects(key.create(dir, PASSPHRASE, NOW + 1), /an approval key exists already/);
  assert.deepEqual(await key.load(dir), record);
  const other = tempDir("ai4snow-key-");
  await assert.rejects(key.create(other, "fifteen chars!!", NOW), /fewer than 16 characters/);
  assert.deepEqual(readdirSync(other), []);
  assert.ok(await key.create(tempDir("ai4snow-key-"), "twelve chars🔑🔑🔑🔑", NOW), "twelve characters and four outside the BMP");
});

test("FIX-322: create succeeds while its temporary file cannot be removed, tries again on Windows, and names the one that stays; a key that was first is still said to exist", async () => {
  const platform = process.platform; // whose rules the folder is judged by; the retries follow the faked one
  for (const code of ["EPERM", "EBUSY"]) {
    const make = (dir, warnings, faults) =>
      withFaults({ platform: "win32", ...faults }, () => key.create(dir, PASSPHRASE, NOW, { platform, warn: (line) => warnings.push(line) }));
    const warnings = [];
    const once = tempDir("ai4snow-key-");
    const record = await make(once, warnings, { remove: heldTemp(code, 1) });
    assert.deepEqual([readdirSync(once), warnings], [[key.KEY_FILE], []]);
    assert.deepEqual(await key.load(once), record);

    const always = tempDir("ai4snow-key-");
    const kept = await make(always, warnings, { remove: heldTemp(code) });
    assert.deepEqual(await key.load(always), kept);
    assert.ok(await key.unlock(always, PASSPHRASE), "the key works beside its second name");
    const [temp, ...others] = readdirSync(always).filter((name) => name !== key.KEY_FILE);
    assert.deepEqual(others, []);
    assert.deepEqual(warnings, [
      `the temporary file ${path.join(always, temp)} could not be removed: it holds a sealed approval key, as the key file does, and the person removes it by hand`,
    ]);
    if (posix) assert.equal(statSync(path.join(always, temp)).mode & 0o777, 0o600);

    // Another init is first: that is what this one says, not that a file could not be removed.
    const lost = tempDir("ai4snow-key-");
    const first = path.join(lost, key.KEY_FILE);
    await assert.rejects(make(lost, [], { remove: heldTemp(code), link: () => (writeFileSync(first, "theirs"), "EEXIST") }), /an approval key exists already/);
    assert.equal(readFileSync(first, "utf8"), "theirs");
  }
});

test("NEW KEY shows at 23 h and not at 25 h, by the card's own constant", () => {
  assert.equal(key.NEW_KEY_MS, CARD_NEW_KEY_MS);
  assert.equal(keyFile.isNewKey(NOW, NOW + 23 * HOUR), true);
  assert.equal(keyFile.isNewKey(NOW, NOW + 25 * HOUR), false);
  assert.equal(keyFile.isNewKey(NOW, NOW - HOUR), true, "a creation time ahead of the clock counts as new");
});

test(
  "POSIX: a key file or folder open to others, or a link to a key, is refused; create refuses an open folder before it makes a key",
  { skip: !posix && "POSIX modes" },
  async () => {
    const { dir, file } = await made();
    chmodSync(file, 0o644);
    await assert.rejects(key.load(dir), /the file .* is open to other users \(mode 644\); chmod 600 it/);
    chmodSync(file, 0o600);
    chmodSync(dir, 0o750);
    await assert.rejects(key.load(dir), /the folder .* is open to other users \(mode 750\); chmod 700 it/);
    await assert.rejects(key.unlock(dir, PASSPHRASE), /is open to other users/);
    chmodSync(dir, 0o700);
    assert.ok(await key.load(dir));
    const linked = tempDir("ai4snow-key-");
    symlinkSync(file, path.join(linked, key.KEY_FILE));
    await assert.rejects(key.load(linked), /the file .* is a link/);
    const open = tempDir("ai4snow-key-");
    chmodSync(open, 0o755);
    await assert.rejects(key.create(open, PASSPHRASE, NOW), /the approval key's folder is refused: the folder .* is open to other users/);
    assert.deepEqual(readdirSync(open), []);
  },
);

test("Windows: the ACL check, through B-104's reader, refuses a folder or a file whose ACL grants a broad group", async () => {
  const saved = (list) => `x\r\nD:${list}\r\n`;
  const PRIVATE = "(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FA;;;S-1-5-21-1-2-3-1001)";
  const dir = tempDir("ai4snow-key-");
  const privately = { platform: "win32", readAcl: () => saved(PRIVATE) };
  const record = await key.create(dir, PASSPHRASE, NOW, privately);
  assert.deepEqual(await key.load(dir, privately), record);
  const file = path.join(dir, key.KEY_FILE);
  for (const broad of [dir, file]) {
    const options = { platform: "win32", readAcl: (at) => saved(at === broad ? `(A;;FR;;;WD)${PRIVATE}` : PRIVATE) };
    await assert.rejects(key.load(dir, options), /can be read by other users of this machine/, broad);
    await assert.rejects(key.unlock(dir, PASSPHRASE, options), /can be read by other users of this machine/, broad);
  }
  const unread = {
    platform: "win32",
    readAcl: () => {
      throw new Error("icacls failed");
    },
  };
  await assert.rejects(key.load(dir, unread), /the ACL of the folder .* could not be checked/);
});

test("an unlock refuses with stdin piped, without a reader, under CI or GITHUB_ACTIONS (any value), and on Windows with a reason that names WSL and B-992: nothing is asked, paused or written", async () => {
  const { dir, file } = await made();
  const before = readFileSync(file, "utf8");
  for (const [what, more, why] of [
    ["stdin piped", { stdinIsTTY: false }, /stdin is not a terminal/],
    ["no reader", { readSecret: undefined }, /no terminal reader/],
    ["CI", { env: { CI: "true" } }, /CI or GITHUB_ACTIONS is set/],
    ["CI set to false", { env: { CI: "false" } }, /CI or GITHUB_ACTIONS is set/],
    ["GITHUB_ACTIONS", { env: { GITHUB_ACTIONS: "true" } }, /CI or GITHUB_ACTIONS is set/],
    ["Windows", { platform: "win32" }, /on Windows, run ai-4-snow under WSL; B-992 adds the Windows console/],
  ]) {
    const { prompts, facts } = terminal([PASSPHRASE], more);
    const pauses = [];
    await assert.rejects(
      unlockAtTerminal({ ...facts, dir, warn: () => {}, pause: async (reason) => void pauses.push(reason) }),
      (error) => error.exit === 64 && why.test(error.message),
      what,
    );
    assert.deepEqual([prompts, pauses], [[], []], what);
  }
  assert.equal(readFileSync(file, "utf8"), before);
  assert.deepEqual(readdirSync(dir), [key.KEY_FILE]);
});

test("a harness marker warns and the unlock goes on", async () => {
  const { dir } = await made();
  const warnings = [];
  const { facts } = terminal([PASSPHRASE], { env: { CLAUDECODE: "1" } });
  assert.ok(await unlockAtTerminal({ ...facts, dir, warn: (line) => warnings.push(line), pause: async () => assert.fail("no pause") }));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^CLAUDECODE is set: an agent's harness may be running this terminal/);
});

test("three wrong passphrases journal a pause in every open frame and refuse; a right one within three pauses nothing", async () => {
  const { dir } = await made();
  // B-920's path pauses every open frame and journals it: its fake here, over three frames, two of them open.
  const frames = [
    { id: "f-1", state: "active" },
    { id: "f-2", state: "active" },
    { id: "f-3", state: "closed" },
  ];
  const journal = [];
  const pause = async (reason) => {
    for (const frame of frames.filter((f) => f.state === "active")) {
      frame.state = "paused";
      journal.push({ frameId: frame.id, type: "pause", reason });
    }
  };
  const warnings = [];
  const wrong = terminal(["wrong one, at length", "wrong two, at length", "wrong three, at length"]);
  await assert.rejects(
    unlockAtTerminal({ ...wrong.facts, dir, warn: (line) => warnings.push(line), pause }),
    (error) => error.failure === "input" && /^3 wrong passphrases: every open frame is paused/.test(error.message),
  );
  assert.equal(wrong.prompts.length, 3);
  assert.deepEqual(journal, [
    { frameId: "f-1", type: "pause", reason: "passphrase" },
    { frameId: "f-2", type: "pause", reason: "passphrase" },
  ]);
  assert.deepEqual(warnings, ["wrong passphrase (1 of 3)", "wrong passphrase (2 of 3)"]);
  const pauses = [];
  const right = terminal(["wrong one, at length", "wrong two, at length", PASSPHRASE]);
  assert.ok(await unlockAtTerminal({ ...right.facts, dir, warn: () => {}, pause: async (reason) => void pauses.push(reason) }));
  assert.deepEqual(pauses, []);
});

test("the reader's line editing: Enter ends, Backspace erases a whole character, Ctrl-U the line, arrows and other control keys are skipped, Ctrl-C and Ctrl-D on an empty line cancel, and past 1024 bytes the line is refused", () => {
  const feed = (...parts) => {
    const editor = new LineEditor();
    for (const part of parts) {
      const state = editor.feed(Buffer.from(part, "utf8"));
      if (state) return [state, state === "done" ? editor.take() : null];
    }
    return [null, null];
  };
  assert.deepEqual(feed("secret\r"), ["done", "secret"]);
  assert.deepEqual(feed("sec", "ret\n"), ["done", "secret"]);
  assert.deepEqual(feed("abé\x7f\x7fc\r"), ["done", "ac"]);
  assert.deepEqual(feed("ab🔑\bc\r"), ["done", "abc"]);
  assert.deepEqual(feed("wrong\x15right\r"), ["done", "right"]);
  assert.deepEqual(feed("a\x1b[Ab\x1bOBc\x1b[1;5Dd\r"), ["done", "abcd"]);
  assert.deepEqual(feed("a\tb\x04c\r"), ["done", "abc"]);
  assert.deepEqual(feed("abc\x03"), ["cancel", null]);
  assert.deepEqual(feed("\x04"), ["cancel", null]);
  assert.deepEqual(feed(`${"x".repeat(MAX_BYTES)}\r`), ["done", "x".repeat(MAX_BYTES)]);
  assert.deepEqual(feed("x".repeat(MAX_BYTES + 1)), ["too-long", null]);
  // A terminal's reply to a query (an OSC colour or clipboard string, a DCS string) is skipped up to BEL or ESC \.
  assert.deepEqual(feed("a\x1b]11;rgb:0000/0000/0000\x07b\x1bP1$r0m\x1b\\c\r"), ["done", "abc"]);
  assert.deepEqual(feed("a\x1b]52;c;c2VjcmV0\x1b\\b\r"), ["done", "ab"]);
  // Ctrl-C cancels inside a sequence or a string; a control key ends an unfinished sequence and counts as typed.
  assert.deepEqual(feed("a\x1b[1;\x03"), ["cancel", null]);
  assert.deepEqual(feed("a\x1b]11;\x03"), ["cancel", null]);
  assert.deepEqual(feed("ab\x1b[\r"), ["done", "ab"]);
});

test("the reader refuses bytes that are not UTF-8 (a Latin-1 terminal's é, a stray byte, a cut sequence), never reading them as U+FFFD", () => {
  for (const bytes of [
    [0xe9, 0x0d],
    [0x61, 0xff, 0x0d],
    [0x61, 0xc3, 0x0d],
  ]) {
    const editor = new LineEditor();
    assert.equal(editor.feed(Uint8Array.from(bytes)), "done", bytes.join(" "));
    assert.throws(() => editor.take(), /not valid UTF-8/, bytes.join(" "));
  }
  const editor = new LineEditor();
  assert.equal(editor.feed(Buffer.from("\ufeffé\r", "utf8")), "done");
  assert.equal(editor.take(), "\ufeffé", "a leading U+FEFF is a character, not a mark to drop");
});

test("the reader refuses without a controlling terminal (a new session has none), and on Windows names WSL and B-992", async () => {
  const module = pathToFileURL(path.join(root, "build", "approval", "passphrase.js")).href;
  const script = `import(${JSON.stringify(module)}).then((m) => m.readPassphrase("Passphrase: ")).then(() => console.log("read"), (e) => console.log("refused: " + e.message));`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  await new Promise((resolve) => child.on("close", resolve));
  if (posix) assert.match(out, /^refused: no controlling terminal: the passphrase is read only from the person's own terminal/);
  else assert.match(out, /^refused: story-v1 reads the approval passphrase on macOS and Linux terminals only: on Windows, run ai-4-snow under WSL; B-992/);
});

test("the key's folder is pinned under the account's home as the system records it: HOME, USERPROFILE, the XDG and AI4SNOW_* variables and LOCALAPPDATA never move it (AC 2)", () => {
  assert.equal(keyFile.defaultKeyDir("linux", "/home/person"), "/home/person/.config/ai-4-snow/approval");
  assert.equal(keyFile.defaultKeyDir("darwin", "/Users/person"), "/Users/person/.config/ai-4-snow/approval");
  assert.equal(keyFile.defaultKeyDir("win32", "C:\\Users\\person"), "C:\\Users\\person\\AppData\\Local\\ai-4-snow\\approval");
  const names = ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "AI4SNOW_HOME", "AI4SNOW_CONFIG", "AI4SNOW_DATA", "LOCALAPPDATA"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const elsewhere = tempDir("ai4snow-elsewhere-");
  try {
    for (const name of names) process.env[name] = elsewhere;
    assert.equal(homedir(), elsewhere, "os.homedir() follows the variable, which the pinned folder never reads");
    const home = userInfo().homedir;
    const pinned = posix ? path.posix.join(home, ".config", "ai-4-snow", "approval") : path.win32.join(home, "AppData", "Local", "ai-4-snow", "approval");
    // Computed, never read: the account's own folder is not touched.
    assert.equal(keyFile.defaultKeyDir(process.platform), pinned);
    assert.ok(!pinned.startsWith(elsewhere));
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("NEW KEY counts from the later of createdAt and the file's change time: a key whose maker wrote a createdAt a week back shows it for 24 hours from its making", async () => {
  const dir = tempDir("ai4snow-key-");
  const before = Date.now();
  const record = await key.create(dir, PASSPHRASE, before - 7 * 24 * HOUR);
  const state = keyFile.readKeyState(dir);
  assert.deepEqual(state.record, record);
  assert.equal(record.createdAt, new Date(before - 7 * 24 * HOUR).toISOString());
  assert.ok(state.newSince >= before - 2000, "the file's change time, not the backdated createdAt");
  assert.equal(keyFile.isNewKey(state.newSince, Date.now()), true);
  assert.equal(keyFile.isNewKey(state.newSince, state.newSince + 25 * HOUR), false);
});

test("a sitting cancelled after a wrong passphrase pauses as the third wrong one does; one cancelled before any, or a reader that finds no controlling terminal, asks once and pauses nothing", async () => {
  const { dir } = await made();
  const cancel = () => new Error("the passphrase prompt was cancelled: nothing was done");
  for (const [what, steps, paused] of [
    ["cancelled after one wrong", ["wrong one, at length", cancel()], ["passphrase"]],
    ["cancelled after two wrong", ["wrong one, at length", "wrong two, at length", cancel()], ["passphrase"]],
    ["cancelled at once", [cancel()], []],
    ["no controlling terminal", [new Error("no controlling terminal: the passphrase is read only from the person's own terminal")], []],
  ]) {
    const prompts = [];
    const pauses = [];
    const readSecret = async (prompt) => {
      prompts.push(prompt);
      const step = steps.shift();
      if (step instanceof Error) throw step;
      return step;
    };
    await assert.rejects(
      unlockAtTerminal({ env: {}, platform: "linux", stdinIsTTY: true, readSecret, dir, warn: () => {}, pause: async (reason) => void pauses.push(reason) }),
      /cancelled|no controlling terminal/,
      what,
    );
    assert.deepEqual(pauses, paused, what);
    assert.deepEqual(steps, [], what);
  }
  assert.deepEqual(readdirSync(dir), [key.KEY_FILE], "nothing written");
});

test(
  "POSIX: a FIFO in the key file's place is refused without waiting on it, and a file over 64 KiB is refused",
  { skip: !posix && "POSIX FIFOs" },
  async () => {
    const { dir, file } = await made();
    unlinkSync(file);
    execFileSync("mkfifo", ["-m", "600", file]);
    await assert.rejects(key.load(dir), /the file .* is not a file/);
    unlinkSync(file);
    writeFileSync(file, " ".repeat(keyFile.MAX_FILE_BYTES + 1), { mode: 0o600 });
    await assert.rejects(key.load(dir), /larger than 65536 bytes/);
  },
);
