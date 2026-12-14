// The change set: the agent's typed proposal (B-902 stub; B-909 fills it).
import { notBuilt } from "./types.js";
import type { Identifier, KindName, Ref, StoryId, SysId } from "./types.js";

export type ChangeValue = boolean | number | string | { ref: Ref } | null;
export type ChangeTarget = { sysId: SysId } | { ref: Ref };

export type ChangeOp =
  | { op: "insert"; table: Identifier; ref: Ref; values: Record<Identifier, ChangeValue> }
  | { op: "update"; table: Identifier; target: ChangeTarget; values: Record<Identifier, ChangeValue> }
  | { op: "remove"; table: Identifier; target: ChangeTarget };

/** changeset.v1 */
export interface ChangeSet {
  changeset: 1;
  story: StoryId;
  phase: string;
  kind: KindName;
  ops: ChangeOp[];
  reserved?: { file: null };
}

export interface ChangeSetApi {
  /** Parses and validates a change set document; refuses `ensure`, floats and unknown fields. */
  parse(text: string): ChangeSet;
  /** `H("insert-id", [storyUid, table, ref])`: the id an insert is created under. */
  insertId(storyUid: string, table: Identifier, ref: Ref): string;
}

export const parse: ChangeSetApi["parse"] = () => notBuilt("B-909");
export const insertId: ChangeSetApi["insertId"] = () => notBuilt("B-909");
