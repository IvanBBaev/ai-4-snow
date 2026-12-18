// The `policies` part of a table card (B-636, KNOW-S1): the UI policies on the table and its
// ancestors with what their actions do per field, the data policies with their rules, and the
// names and operations of the ACLs. Only names, targets and flags are in the knowledge: the part
// says what a policy does, never when (its condition) or who passes an ACL (its roles,
// condition and script). Instance strings go through sanitize().

import { domainLabel, GLOBAL_DOMAIN, groupVariants } from "../domains.js";
import { SESSION_ONLY } from "../extract.js";
import type { KnowledgeMeta, Row } from "../store.js";
import { byCodePoint, countedByTable, policyDomainsKnown, policyDomainsNote, policyOverrides, rowsWhere, type Knowledge } from "../view.js";
import { maskText } from "../../mask/index.js";
import { CARD_TEXT_MAX, PART_TEXT_MAX, sanitize } from "./core.js";

/** Rows shown per list; the rest is counted as "+N more" with the command that lists it. */
export const POLICY_CAPS = { uiPolicies: 40, dataPolicies: 40, fields: 20, overrides: 5, overrideFields: 5, acls: 100 } as const;

/** A policy and the rows that say what it does per field; on a domain-separated instance, the policies that override it in other domains (FIX-259). */
interface Policy {
  row: Row;
  fields: Row[];
  overrides?: Policy[];
}

export interface TablePolicies {
  ui: Policy[];
  data: Policy[];
  acls: Row[];
  /** On a domain-separated instance the lists are the session's (SESSION_ONLY); a UI or data policy carries its domain (FIX-259). */
  separated: boolean;
  /**
   * The domains outside global that its UI and data policies are in, each with its name where kept (B-340), else its sys_id:
   * part of the part's source, so that a renamed domain renders the part again (FIX-259). Absent without one.
   */
  domains?: Array<[string, string]>;
}

/** A list of the part: `head` is repeated where the list continues in the next part file; a policy and its fields are one entry of `lines`, so they never part. */
export interface PolicySection {
  head: string[];
  lines: string[];
}

const IDENT = /^[A-Za-z0-9_]+$/;
const ident = (value: string): string => (IDENT.test(value) ? value : sanitize(value) || "_");
const isTrue = (value: string | undefined): boolean => value === "true";
const bySysId = (a: Row, b: Row): number => byCodePoint(a.sys_id ?? "", b.sys_id ?? "");

/**
 * The policies and ACLs of a table and its ancestors (`chain`), nearest table first, each list in
 * a fixed order: active before inactive, then UI policies by their order number. A row without a
 * table (a catalog UI policy) belongs to no table; `*` names the ACLs of every table.
 */
export function tablePolicies(kb: Knowledge, chain: readonly string[]): TablePolicies {
  const rank = new Map([...chain, "*"].map((table, i) => [table, i]));
  const near = (a: Row, b: Row): number =>
    (rank.get(a.table ?? "") ?? 0) - (rank.get(b.table ?? "") ?? 0) || Number(isTrue(b.active)) - Number(isTrue(a.active));
  const name = (a: Row, b: Row): number => byCodePoint(a.short_description ?? "", b.short_description ?? "") || bySysId(a, b);
  const order = (row: Row): number => Number(row.order) || 0;
  const withFields = (rows: Row[], dataset: "ui_policy_actions" | "data_policy_rules"): Policy[] => {
    const ids = rows.map((row) => row.sys_id ?? "").filter(Boolean);
    const byPolicy = new Map<string, Row[]>(ids.map((id) => [id, []]));
    if (ids.length) for (const row of rowsWhere(kb, dataset, "policy", ids)) byPolicy.get(row.policy ?? "")?.push(row);
    const byField = (a: Row, b: Row): number => byCodePoint(a.field ?? "", b.field ?? "") || bySysId(a, b);
    const policies = rows.map((row) => ({ row, fields: (byPolicy.get(row.sys_id ?? "") ?? []).sort(byField) }));
    // FIX-259: a policy overridden in another domain is listed under the one it overrides, as a business rule is.
    const of = new Map(policies.map((policy) => [policy.row, policy]));
    return groupVariants(rows).variants.flatMap(({ row, overrides }) => {
      const policy = of.get(row);
      if (!policy) return [];
      const under = overrides.flatMap((override) => of.get(override) ?? []);
      return [under.length ? { ...policy, overrides: under } : policy];
    });
  };
  const ui = withFields(
    rowsWhere(kb, "ui_policies", "table", chain).sort((a, b) => near(a, b) || order(a) - order(b) || name(a, b)),
    "ui_policy_actions",
  );
  const data = withFields(
    rowsWhere(kb, "data_policies", "table", chain).sort((a, b) => near(a, b) || name(a, b)),
    "data_policy_rules",
  );
  const ids = new Set(policyRows([...ui, ...data]).map((row) => row.domain ?? ""));
  const domains = [...ids].filter((id) => id && id !== GLOBAL_DOMAIN).sort(byCodePoint);
  return {
    separated: kb.separated,
    ...(domains.length ? { domains: domains.map((id): [string, string] => [id, domainLabel(kb.domains, id)]) } : {}),
    ui,
    data,
    acls: rowsWhere(kb, "acls", "table", [...chain, "*"]).sort(
      (a, b) => near(a, b) || byCodePoint(a.name ?? "", b.name ?? "") || byCodePoint(a.operation ?? "", b.operation ?? "") || bySysId(a, b),
    ),
  };
}

/** The rows of `policies` and of the policies that override them. */
const policyRows = (policies: Policy[]): Row[] => policies.flatMap(({ row, overrides = [] }) => [row, ...overrides.map((o) => o.row)]);

/** The note on what the policies of a domain-separated instance leave out; none on another. */
export const policyNote = (p: TablePolicies): string[] => (p.separated ? [policyDomainsNote(policyDomainsKnown(policyRows([...p.ui, ...p.data])))] : []);

export const hasPolicies = (p: TablePolicies): boolean => p.ui.length + p.data.length + p.acls.length > 0;

/** The counts of each kind (countedByTable); a kind without rows is not named, since the build may lack its dataset. */
export function policyCounts(p: TablePolicies, name: string): string {
  const rows = (policies: Policy[]): Row[] => policies.map(({ row }) => row);
  const overrides = [...p.ui, ...p.data].reduce((sum, { overrides: under = [] }) => sum + under.length, 0);
  return [
    countedByTable("UI policies", rows(p.ui), name),
    countedByTable("data policies", rows(p.data), name),
    countedByTable("ACLs", p.acls, name),
    policyOverrides(overrides),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** What one action or rule does to the three flags the knowledge has; "" when it changes none of them (`ignore`). */
function effectOf(row: Row): string {
  const say = (value: string | undefined, yes: string, no: string, what: string): string => {
    if (!value || value === "ignore") return "";
    return value === "true" ? yes : value === "false" ? no : `${what} ${sanitize(value)}`;
  };
  return [
    say(row.mandatory, "mandatory", "not mandatory", "mandatory"),
    say(row.visible, "visible", "hidden", "visible"),
    say(row.disabled, "read-only", "not read-only", "read-only"),
  ]
    .filter(Boolean)
    .join(", ");
}

const NO_FLAG = "no change to mandatory, visible or read-only (any other effect is not in the knowledge)";

/** The datasets of a kind of policy, and what its per-field rows are called. */
interface PolicyKind {
  policies: "ui_policies" | "data_policies";
  fields: "ui_policy_actions" | "data_policy_rules";
  what: string;
}

/** The sections of the `policies` part of a table (tablePolicies). */
export function policySections(p: TablePolicies): PolicySection[] {
  const sections: PolicySection[] = [];
  const domains = policyNote(p);
  /** The rows over the cap: how many, and the command that lists every row of the tables they are on. */
  const more = (rows: Row[], cap: number, what: string, dataset: string): string[] => {
    const cut = rows.slice(cap);
    if (!cut.length) return [];
    const tables = [...new Set(cut.map((row) => row.table ?? ""))].map((table) => (table === "*" ? "[*]" : ident(table)));
    return [`+${cut.length} more ${what}: kb grep "\\t(${tables.join("|")})\\t" --in ${dataset} --max 1000`];
  };
  // Masked again: the stored text may come from a build with older masking rules.
  const title = (row: Row): string => `${sanitize(maskText(row.short_description ?? ""), PART_TEXT_MAX) || "(no description)"} (${ident(row.table ?? "")})`;
  const tail = (row: Row, flags: string[]): string => {
    const state = isTrue(row.active) ? "" : " inactive";
    return `${state}${flags.map((flag) => ` · ${flag}`).join("")} · ${sanitize(row.sys_id ?? "")}`;
  };
  const labels = new Map(p.domains);
  const domainOf = (row: Row): string => sanitize(labels.get(row.domain ?? "") ?? row.domain ?? "");
  const domainNote = (row: Row): string => (row.domain && row.domain !== GLOBAL_DOMAIN ? ` · domain ${domainOf(row)}` : "");
  /** The overrides over the cap: how many, and the command that lists them by the policies they override. */
  const moreOverrides = (overrides: Policy[], dataset: string, indent: string): string[] => {
    const cut = overrides.slice(POLICY_CAPS.overrides);
    if (!cut.length) return [];
    const of = [...new Set(cut.map((o) => ident(o.row.overrides ?? "")))];
    return [`${indent}+${cut.length} more overrides: kb grep ${of.length > 1 ? `"(${of.join("|")})"` : of[0]} --in ${dataset} --max 1000`];
  };
  /**
   * A policy's line (`- …`), what it does per field, then each policy that overrides it in another domain, indented, with
   * fewer fields (FIX-259): one entry of the part, which never parts, so its caps keep it within a page.
   */
  const entry = (line: (row: Row) => string, { row, fields, overrides = [] }: Policy, kind: PolicyKind, indent = ""): string => {
    const cap = indent ? POLICY_CAPS.overrideFields : POLICY_CAPS.fields;
    return [
      `${indent}${line(row)}${indent ? "" : domainNote(row)}`,
      ...fields.slice(0, cap).map((f) => `${indent}  - ${ident(f.field ?? "")}: ${effectOf(f) || NO_FLAG}`),
      ...(fields.length > cap
        ? [`${indent}  +${fields.length - cap} more ${kind.what}: kb grep ${ident(row.sys_id ?? "")} --in ${kind.fields} --max 1000`]
        : []),
      ...(fields.length ? [] : [`${indent}  (no ${kind.what} in the knowledge)`]),
      ...overrides
        .slice(0, POLICY_CAPS.overrides)
        .map((o) => entry((r) => `- override in domain ${domainOf(r)}: ${line(r).replace(/^- /, "")}`, o, kind, `${indent}  `)),
      ...moreOverrides(overrides, kind.policies, `${indent}  `),
    ].join("\n");
  };
  const overridesOf = (policies: Policy[]): number => policies.reduce((sum, { overrides = [] }) => sum + overrides.length, 0);
  const overrideNote = (policies: Policy[]): string => {
    const count = overridesOf(policies);
    return count ? `; ${count} domain override(s), listed under the policy they override` : "";
  };

  if (p.ui.length) {
    sections.push({
      head: [
        `## UI policies (${p.ui.length}${overrideNote(p.ui)}; on forms; nearest table first, then by order)`,
        "Conditions, scripts and the values or messages an action sets are not in the knowledge: an action applies when its policy's condition holds; a parent table's policy only when it is inherited.",
        ...domains,
      ],
      lines: [
        ...p.ui.slice(0, POLICY_CAPS.uiPolicies).map((policy) => {
          const uiLine = (row: Row): string => {
            const flags = [
              isTrue(row.global) ? "" : "one view only",
              isTrue(row.on_load) ? "" : "not on load",
              isTrue(row.reverse_if_false) ? "reversed when false" : "not reversed",
              isTrue(row.run_scripts) ? "runs scripts" : "",
            ].filter(Boolean);
            return `- ${sanitize(row.order ?? "") || "0"} ${title(row)}${tail(row, flags)}`;
          };
          return entry(uiLine, policy, { policies: "ui_policies", fields: "ui_policy_actions", what: "actions" });
        }),
        ...more(
          p.ui.map(({ row }) => row),
          POLICY_CAPS.uiPolicies,
          "UI policies",
          "ui_policies",
        ),
      ],
    });
  }
  if (p.data.length) {
    sections.push({
      head: [
        `## Data policies (${p.data.length}${overrideNote(p.data)}; on the server)`,
        "Conditions are not in the knowledge: a rule applies when its policy's condition holds; a parent table's policy only when it is inherited.",
        ...domains,
      ],
      lines: [
        ...p.data.slice(0, POLICY_CAPS.dataPolicies).map((policy) =>
          entry((row) => `- ${title(row)}${tail(row, isTrue(row.enforce_ui) ? ["also on forms"] : [])}`, policy, {
            policies: "data_policies",
            fields: "data_policy_rules",
            what: "rules",
          }),
        ),
        ...more(
          p.data.map(({ row }) => row),
          POLICY_CAPS.dataPolicies,
          "data policies",
          "data_policies",
        ),
      ],
    });
  }
  if (p.acls.length) {
    const unresolved = p.acls.filter((row) => row.type?.toLowerCase() !== "record").length;
    const unnamed = p.acls.filter((row) => /^[0-9a-f]{32}$/.test(row.operation ?? "")).length;
    sections.push({
      head: [
        `## ACLs (${p.acls.length}; names and operations; this table's, its parents' and the * ones of every table)`,
        "Roles, conditions and scripts are not in the knowledge: this list says what is guarded, never who passes.",
        ...(unresolved ? [`${unresolved} of them hold their type as an id or not at all: an ACL that is not of type record may be among them.`] : []),
        ...(unnamed ? [`${unnamed} of them hold their operation as an id, shown as it is.`] : []),
        ...domains,
      ],
      lines: [
        ...p.acls
          .slice(0, POLICY_CAPS.acls)
          .map(
            (row) =>
              `- ${sanitize(row.operation ?? "") || "(no operation)"} ${sanitize(row.name ?? "", CARD_TEXT_MAX)}${tail(row, isTrue(row.admin_overrides) ? ["admin overrides"] : [])}`,
          ),
        ...more(p.acls, POLICY_CAPS.acls, "ACLs", "acls"),
      ],
    });
  }
  return sections;
}

/**
 * The hint for `--part policies` on a table without that part when that does not mean "none": the
 * build lacks some of the datasets (an older version built it, or the instance did not serve them),
 * or it is domain separated and holds only what the discovering session sees.
 */
export function missingPoliciesHint(meta: Pick<KnowledgeMeta, "counts" | "domainSeparated"> | undefined, instance: string): string | undefined {
  const missing = SESSION_ONLY.filter((file) => meta?.counts[file] === undefined);
  if (!missing.length) return meta?.domainSeparated === true ? `the build has no policy or ACL on this table. ${policyDomainsNote(false)}` : undefined;
  return `this build holds no ${missing.join(", ")}, so it cannot tell: an older version built it or the instance did not serve them (kb status lists discover's warnings); ai-4-snow discover -i ${instance} reads them when the instance serves them`;
}
