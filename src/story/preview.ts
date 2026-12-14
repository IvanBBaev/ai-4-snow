// The preview: a read-only dry run of a change set (B-902 stub; B-911 fills it).
import { notBuilt } from "./types.js";
import type { ChangeSet } from "./changeset.js";
import type { Identifier, StoryContext } from "./types.js";

export interface PreviewResult {
  runId: string;
  operations: number;
  records: number;
  tables: Identifier[];
  /** Field names and counts only; never a value. */
  summary: { table: Identifier; op: "insert" | "update" | "remove"; fields: string[] }[];
}

export interface PreviewApi {
  preview(ctx: StoryContext, changeSet: ChangeSet): Promise<PreviewResult>;
}

export const preview: PreviewApi["preview"] = () => notBuilt("B-911");
