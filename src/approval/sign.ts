// Signing and verifying typed objects (B-913; OD-41 D1, OD-53 I4-U9): Ed25519 over the UTF-8 bytes of
// signedText(type, x), that is "ai4snow/<type>/v1\n" + canon(x), for the four signed types only. The domain differs
// per type, so a signature never verifies as another type, and an object canon.v1 refuses (a fraction, an exponent,
// -0, a non-plain object) is never signed: a decimal travels as B-909's canonical string.
//
// Keys: a private key as a KeyObject (what unlock returns) or base64 PKCS#8 DER; a public key as a KeyObject or
// base64 DER SPKI, as approval-key.v1 stores it. A signature is canonical base64 of 64 bytes.
import { createPrivateKey, createPublicKey, sign as ed25519Sign, verify as ed25519Verify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { signedText } from "../canon.js";
import { InputError } from "../errors.js";
import { SIGNED_TYPES } from "../story/types.js";
import type { SignedType } from "../story/types.js";

export interface SignApi {
  /** Signs `"ai4snow/<type>/v1\n" + canon(x)`; returns base64. Throws for another type, another key or what canon refuses. */
  sign(type: SignedType, x: unknown, privateKey: KeyObject | string): string;
  /** Whether `signature` is the key's signature of `x` as `type`; false, never a throw, for anything else. */
  verify(type: SignedType, x: unknown, signature: string, publicKey: KeyObject | string): boolean;
}

const SIGNATURE = /^[A-Za-z0-9+/]{86}==$/;

const isSignedType = (type: unknown): type is SignedType => typeof type === "string" && (SIGNED_TYPES as readonly string[]).includes(type);

/** A private key from base64 PKCS#8 DER; the decoded bytes hold the key and are zeroed once OpenSSL has its own copy. */
function fromPkcs8(b64: string): KeyObject {
  const der = Buffer.from(b64, "base64");
  try {
    return createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  } finally {
    der.fill(0);
  }
}

function privateKeyOf(key: KeyObject | string): KeyObject {
  const object = typeof key === "string" ? fromPkcs8(key) : key;
  if (object.type !== "private" || object.asymmetricKeyType !== "ed25519") throw new InputError("sign: the key is not an Ed25519 private key");
  return object;
}

export const sign: SignApi["sign"] = (type, x, privateKey) => {
  if (!isSignedType(type)) throw new InputError(`sign: "${String(type)}" is not a signed type (${SIGNED_TYPES.join(", ")})`);
  return ed25519Sign(null, Buffer.from(signedText(type, x), "utf8"), privateKeyOf(privateKey)).toString("base64");
};

export const verify: SignApi["verify"] = (type, x, signature, publicKey) => {
  try {
    if (!isSignedType(type) || typeof signature !== "string" || !SIGNATURE.test(signature)) return false;
    const key = typeof publicKey === "string" ? createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" }) : publicKey;
    if (key.type !== "public" || key.asymmetricKeyType !== "ed25519") return false;
    const bytes = Buffer.from(signature, "base64");
    if (bytes.length !== 64 || bytes.toString("base64") !== signature) return false;
    return ed25519Verify(null, Buffer.from(signedText(type, x), "utf8"), key, bytes);
  } catch {
    return false;
  }
};
