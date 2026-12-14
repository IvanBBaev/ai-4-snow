// B-239: the keyed fingerprints a journal line keeps, recomputed from the key files the CLI wrote, so a
// test checks the exact HMAC of what it expects (the script as sent, B-017's input record, a --file's
// bytes) rather than its mere presence. Never creates a key.
import assert from "node:assert/strict";
import { signedText } from "../../build/canon.js";
import { configHome } from "../../build/config.js";
import { instanceKey } from "../../build/identity.js";
import { deriveKey, keyedFingerprint } from "../../build/keys.js";
import { dataDir } from "./cli.mjs";

/** `<keyId>:<hex>`: the HMAC of `data` under the history key of `host`'s instance key, as the journal keeps it. */
export function journalHmac(env, host, data) {
  const key = deriveKey("history", instanceKey(host), { configDir: configHome(env), dataDir: dataDir(env) }, false);
  assert.ok(key, `the history key of ${host} exists`);
  return keyedFingerprint(key, data);
}

/** The `inputHmac` of B-017's input record: an HMAC of the text whose SHA-256 is its `inputHash`. */
export function inputHmacOf(env, host, record) {
  return journalHmac(env, host, signedText("input", record));
}
