// The scrypt known-answer test (B-913; OD-53 I4-U9): approval-key.v1's one parameter set, with its maxmem, derives a
// pinned vector, and without maxmem Node refuses the call (its default of 32 MiB is below the 128 MiB that N = 2^17 and
// r = 8 need). CI runs it on every leg (Node 22, 24 and 26), so a Node that changes either fails here first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { scryptSync } from "node:crypto";
import { KDF } from "../../build/approval/key.js";

const SALT = Buffer.from(Array.from({ length: 16 }, (_, i) => i));
const PASSPHRASE = "correct horse battery staple";

test("this Node's scrypt gives RFC 7914's vector (N = 2^14, r = 8, p = 1, 64 bytes)", () => {
  assert.equal(
    scryptSync("pleaseletmein", "SodiumChloride", 64, { N: 16384, r: 8, p: 1 }).toString("hex"),
    "7023bdcb3afd7348461c06cd81fd38ebfda8fbba904f8e3ea9b543f6545da1f2d5432955613f0fcf62d49705242a9af9e61e85dc0d651e40dfcf017b45575887",
  );
});

test("approval-key.v1's stored parameters, with maxmem, derive the pinned vector", () => {
  assert.deepEqual({ ...KDF }, { name: "scrypt", N: 131072, r: 8, p: 1, maxmem: 268435456, keylen: 32 });
  const key = scryptSync(PASSPHRASE, SALT, KDF.keylen, { N: KDF.N, r: KDF.r, p: KDF.p, maxmem: KDF.maxmem });
  assert.equal(key.toString("hex"), "1b2946da71f41179e83b99dc33842d15741b87c4121c8c7f3781c1df864fb58b");
});

test("without maxmem the same call throws: Node's default refuses N = 2^17", () => {
  assert.throws(() => scryptSync(PASSPHRASE, SALT, KDF.keylen, { N: KDF.N, r: KDF.r, p: KDF.p }), { code: "ERR_CRYPTO_INVALID_SCRYPT_PARAMS" });
});
