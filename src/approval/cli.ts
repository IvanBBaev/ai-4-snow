// The approval's own command line, run in the person's terminal (B-902 stub; B-913 fills it).
import { notBuilt } from "../story/types.js";

export interface ApprovalCliApi {
  /** Runs `ai-4-snow approve …`; returns the exit code. */
  runApproval(argv: readonly string[]): Promise<number>;
}

export const runApproval: ApprovalCliApi["runApproval"] = () => notBuilt("B-913");
