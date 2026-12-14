// The prelude registry (B-279, the implementation plan's §3.1): the wrapper builds its prelude
// from this one fixed list of slots, one file each. A later item fills its slot and never edits
// src/protocol.ts. The order is the order of the checks in `before()`, of the helpers and of the
// `A4S` members.

import { slot as assertQuery } from "./assert-query.js";
import { slot as atf } from "./atf.js";
import { slot as attribution } from "./attribution.js";
import { slot as clock } from "./clock.js";
import { slot as count } from "./count.js";
import { slot as domain } from "./domain.js";
import { slot as fields } from "./fields.js";
import { slot as frame } from "./frame.js";
import { slot as governance } from "./governance.js";
import { slot as modCount } from "./mod-count.js";
import { slot as mustUpdate } from "./must-update.js";
import { slot as never } from "./never.js";
import { slot as policy } from "./policy.js";
import { slot as production } from "./production.js";
import { slot as scope } from "./scope.js";
import { slot as tableAccess } from "./table-access.js";
import { slot as tableGuard } from "./table-guard.js";
import type { PreludePart, PreludeParams, PreludeSlot } from "./types.js";
import { slot as updateSet } from "./update-set.js";

export type { PreludeParams, PreludePart, PreludeSlot } from "./types.js";

export const SLOT_NAMES = [
  "clock",
  "production",
  "policy",
  "update-set",
  "scope",
  "table-access",
  "frame",
  "never",
  "attribution",
  "atf",
  "table-guard",
  "must-update",
  "fields",
  "count",
  "assert-query",
  "domain",
  "governance",
  "mod-count",
] as const;

export type SlotName = (typeof SLOT_NAMES)[number];

export const SLOTS: Readonly<Record<SlotName, PreludeSlot>> = {
  clock,
  production,
  policy,
  "update-set": updateSet,
  scope,
  "table-access": tableAccess,
  frame,
  never,
  attribution,
  atf,
  "table-guard": tableGuard,
  "must-update": mustUpdate,
  fields,
  count,
  "assert-query": assertQuery,
  domain,
  governance,
  "mod-count": modCount,
};

/** The parts of every slot for one run, in the registry's order; `fills` replaces slots (tests). */
export function preludeParts(params: PreludeParams, fills: Partial<Record<SlotName, PreludeSlot>> = {}): Required<PreludePart> {
  const parts = SLOT_NAMES.map((name) => (fills[name] ?? SLOTS[name])(params));
  const gather = (key: keyof PreludePart): string[] => parts.flatMap((part) => part[key] ?? []);
  return { helpers: gather("helpers"), first: gather("first"), before: gather("before"), line1: gather("line1"), meta: gather("meta"), api: gather("api") };
}
