// The hash of the inputs a step ran on (B-902 stub; B-017 fills it).
import { notBuilt } from "./story/types.js";
import type { Sha256Hex } from "./story/types.js";

export interface InputHashApi {
  /** `H("input", x)` over the canonical form of a step's inputs. */
  inputHash(inputs: unknown): Sha256Hex;
}

export const inputHash: InputHashApi["inputHash"] = () => notBuilt("B-017");
