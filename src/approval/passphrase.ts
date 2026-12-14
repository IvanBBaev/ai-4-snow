// The passphrase prompt (B-902 stub; B-913 fills it).
import { notBuilt } from "../story/types.js";

export interface PassphraseApi {
  /** Reads a passphrase from the person's terminal without echo; refuses when there is no terminal. */
  readPassphrase(prompt: string): Promise<string>;
}

export const readPassphrase: PassphraseApi["readPassphrase"] = () => notBuilt("B-913");
