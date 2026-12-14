// Signing and verifying typed objects (B-902 stub; B-913 fills it).
import { notBuilt } from "../story/types.js";
import type { SignedType } from "../story/types.js";

export interface SignApi {
  /** Signs `"ai4snow/<type>/v1\n" + canon(x)`; returns base64. */
  sign(type: SignedType, x: unknown, privateKey: string): string;
  verify(type: SignedType, x: unknown, signature: string, publicKey: string): boolean;
}

export const sign: SignApi["sign"] = () => notBuilt("B-913");
export const verify: SignApi["verify"] = () => notBuilt("B-913");
