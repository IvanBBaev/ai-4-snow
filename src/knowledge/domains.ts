// Domain separation in the knowledge (ARCH-09, B-611). On a domain-separated instance the
// process datasets list the records of the domains the discovering session sees (every domain
// with `discover --all-domains`, B-340), each with its domain and the record it overrides in a
// parent domain (store.ts DOMAIN_COLUMNS), and domains.tsv lists the domains, with their names
// only where the build kept them (synthetic and internal profiles).
// Knowledge of an instance that is not domain separated has neither: every helper here then
// leaves its rows as they are.

import type { Row } from "./store.js";

/** sys_domain value of records in the global domain. */
export const GLOBAL_DOMAIN = "global";

/** A domain by sys_id, with its name when the knowledge has it. */
export interface DomainRef {
  sysId: string;
  name?: string;
}

/**
 * Domain names by sys_id, from domains.tsv rows; the global domain is always known. With `kept`
 * false (a build that did not keep names, or one made before B-340 on any class) no other name
 * is read, so every view shows the sys_id.
 */
export function domainNames(rows: Row[], kept = true): Map<string, string> {
  const names = new Map<string, string>([[GLOBAL_DOMAIN, GLOBAL_DOMAIN]]);
  if (!kept) return names;
  for (const row of rows) if (row.sys_id && row.name) names.set(row.sys_id, row.name);
  return names;
}

export function domainRef(names: Map<string, string>, sysId: string): DomainRef {
  const name = names.get(sysId);
  return name ? { sysId, name } : { sysId };
}

/** A domain's name, else its sys_id. */
export const domainLabel = (names: Map<string, string>, sysId: string): string => names.get(sysId) ?? sysId;

/** A record and the records that override it in other domains (directly or through another override). */
export interface Variant {
  row: Row;
  overrides: Row[];
}

/**
 * Groups records by sys_overrides, keeping the input order: each base record once, with the
 * records that override it under it. An override whose base is not among `rows` stays a
 * record of its own. Rows without an `overrides` column (no domain separation) are all bases.
 */
export function groupVariants(rows: Row[]): { variants: Variant[]; overrides: number } {
  const byId = new Map<string, Row>();
  for (const row of rows) if (row.sys_id) byId.set(row.sys_id, row);
  const baseOf = (row: Row): Row => {
    let current = row;
    const seen = new Set<Row>([row]);
    for (;;) {
      const parent = current.overrides ? byId.get(current.overrides) : undefined;
      if (!parent) return current;
      // A cycle (inconsistent data) groups nothing: the record stays on its own.
      if (seen.has(parent)) return row;
      seen.add(parent);
      current = parent;
    }
  };
  const bases = rows.map((row) => [row, baseOf(row)] as const);
  const groups = new Map<Row, Variant>();
  for (const [row, base] of bases) if (base === row) groups.set(row, { row, overrides: [] });
  let overrides = 0;
  for (const [row, base] of bases) {
    if (base === row) continue;
    overrides++;
    groups.get(base)?.overrides.push(row);
  }
  return { variants: [...groups.values()], overrides };
}
