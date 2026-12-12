// Business-rule order (reviews/08 §4.1, §4.3, KNW-15): the effective chain of active business
// rules on a table, its ancestors and `global`, per operation, in execution order, with equal
// order numbers flagged. The ordered list is primary (agents need the numbers); a flowchart
// per operation is for humans and only drawn up to 25 rules (§4.2).
//
// The before / engines / before ≥ 1000 split follows the documented platform behaviour
// (verify per family, §4.3). On a domain-separated instance a record overridden in other
// domains is listed once, with its overrides under it (B-611).

import { domainLabel, GLOBAL_DOMAIN, groupVariants } from "../domains.js";
import type { Row } from "../store.js";
import { ancestry, byCodePoint, type Knowledge } from "../view.js";
import { PART_TEXT_MAX, sanitize } from "./core.js";
import { CAPS, mermaidFence, mermaidLabel, nameText, withinCaps, type Caps } from "./mermaid.js";

export const OPERATIONS = ["insert", "update", "delete"] as const;
export type Operation = (typeof OPERATIONS)[number];

/** Execution phases of a write, in order; `engines` and the database write are platform steps. */
export const PHASES = ["before", "before-late", "after", "async"] as const;
export type Phase = (typeof PHASES)[number];

export interface OrderedRule {
  row: Row;
  order: number;
  /** The rule's records in other domains (B-611). */
  overrides: Row[];
}

export interface OperationChain {
  op: Operation;
  phases: Record<Phase, OrderedRule[]>;
  /** Order numbers shared by two or more rules of one phase, with those rules. */
  same: Array<{ phase: Phase; order: number; rules: OrderedRule[] }>;
}

export interface BrOrder {
  table: string;
  /** The table, its ancestors (nearest first), then `global`. */
  on: string[];
  ops: OperationChain[];
  query: OrderedRule[];
  display: OrderedRule[];
  inactive: number;
  /** Domain overrides, not counted as rules. */
  overrides: number;
}

const order = (r: Row): number => Number(r.order) || 0;
const byOrder = (a: OrderedRule, b: OrderedRule): number =>
  a.order - b.order || byCodePoint(a.row.name ?? "", b.row.name ?? "") || byCodePoint(a.row.sys_id ?? "", b.row.sys_id ?? "");

function sameOrder(phase: Phase, rules: OrderedRule[]): OperationChain["same"] {
  const groups = new Map<number, OrderedRule[]>();
  for (const r of rules) groups.set(r.order, [...(groups.get(r.order) ?? []), r]);
  return [...groups].filter(([, g]) => g.length > 1).map(([n, g]) => ({ phase, order: n, rules: g }));
}

/** The business-rule order of `table`, or undefined when the table is not in the knowledge. */
export function brOrder(kb: Knowledge, table: string): BrOrder | undefined {
  if (!kb.tables.has(table)) return undefined;
  const on = [...ancestry(kb, table), "global"];
  const targets = new Set(on);
  const rows = (kb.code.business_rules ?? []).filter((r) => r.table && targets.has(r.table));
  const grouped = groupVariants(rows);
  const all = grouped.variants.map((v): OrderedRule => ({ row: v.row, order: order(v.row), overrides: v.overrides }));
  const active = all.filter((r) => r.row.active === "true");
  const ops = OPERATIONS.map((op): OperationChain => {
    const rules = active.filter((r) => r.row[op] === "true");
    const pick = (test: (r: OrderedRule) => boolean): OrderedRule[] => rules.filter(test).sort(byOrder);
    const phases: Record<Phase, OrderedRule[]> = {
      before: pick((r) => r.row.when === "before" && r.order < 1000),
      "before-late": pick((r) => r.row.when === "before" && r.order >= 1000),
      after: pick((r) => r.row.when === "after"),
      async: pick((r) => r.row.when === "async"),
    };
    return { op, phases, same: PHASES.flatMap((p) => sameOrder(p, phases[p])) };
  });
  return {
    table,
    on,
    ops,
    query: active.filter((r) => r.row.query === "true").sort(byOrder),
    display: active.filter((r) => r.row.when === "display").sort(byOrder),
    inactive: all.length - active.length,
    overrides: grouped.overrides,
  };
}

const PHASE_WORD: Record<Phase, string> = { before: "before", "before-late": "before", after: "after", async: "async" };

/** Rules listed per operation (query and display: half); more are counted, with where to read them all. */
const LIST_RULES = 30;

function ruleLines(kb: Knowledge, r: OrderedRule, word: string): string[] {
  const domain = r.row.domain && r.row.domain !== GLOBAL_DOMAIN ? ` · domain ${sanitize(domainLabel(kb.domains, r.row.domain))}` : "";
  const line = (x: Row): string => `${sanitize(x.name ?? "", PART_TEXT_MAX)} (${nameText(x.table ?? "")}) · ${sanitize(x.sys_id ?? "")}`;
  return [
    `${word.padEnd(7)} ${String(r.order).padStart(5)}  ${line(r.row)}${domain}`,
    ...r.overrides.map((o) => `                - override in domain ${sanitize(domainLabel(kb.domains, o.domain ?? ""))}: ${line(o)}`),
  ];
}

/** Rule names in one equal-order flag; more are counted. */
const SAME_NAMES = 10;

const sameText = (s: OperationChain["same"][number]): string => {
  const names = s.rules.slice(0, SAME_NAMES).map((r) => sanitize(r.row.name ?? ""));
  const more = s.rules.length > SAME_NAMES ? `, +${s.rules.length - SAME_NAMES} more` : "";
  return `⚠ same order ${s.order} (${PHASE_WORD[s.phase]}, ${s.rules.length} rules): ${names.join(", ")}${more} — execution sequence not guaranteed`;
};

/** The ordered list of one operation (§4.3): at most LIST_RULES rules, and the equal-order flags among them. */
export function operationList(kb: Knowledge, model: BrOrder, chain: OperationChain): string[] {
  const lines: string[] = [];
  const listed = new Set<OrderedRule>();
  let flagsLeft = 0;
  const total = PHASES.reduce((n, p) => n + chain.phases[p].length, 0);
  const phase = (p: Phase): void => {
    for (const r of chain.phases[p]) {
      if (listed.size >= LIST_RULES) break;
      listed.add(r);
      lines.push(...ruleLines(kb, r, PHASE_WORD[p]));
    }
    for (const s of chain.same.filter((x) => x.phase === p)) {
      if (s.rules.some((r) => listed.has(r))) lines.push(sameText(s));
      else flagsLeft++;
    }
  };
  phase("before");
  lines.push("engines  1000  (platform: assignment rules, data lookup, approval engines)");
  phase("before-late");
  lines.push("DB write");
  phase("after");
  phase("async");
  if (total > LIST_RULES) {
    const flags = flagsLeft ? `, with ${flagsLeft} more equal-order group${flagsLeft === 1 ? "" : "s"}` : "";
    lines.push(`+${total - LIST_RULES} more rules not listed${flags} (all, paginated: kb table ${nameText(model.table)} --part logic)`);
  }
  return lines;
}

/**
 * The flowchart of one operation (§4.3), or undefined when it has more than 25 rules or is
 * over the caps: the list is then the only form.
 */
export function operationFlowchart(chain: OperationChain, caps: Caps = CAPS.brOrder): string | undefined {
  const total = PHASES.reduce((n, p) => n + chain.phases[p].length, 0);
  if (total > caps.nodes) return undefined;
  const shared = new Set(chain.same.flatMap((s) => s.rules));
  const lines = ["flowchart LR"];
  const groups: string[] = [];
  let n = 0;
  const subgraph = (id: string, title: string, rules: OrderedRule[]): void => {
    if (!rules.length) return;
    groups.push(id);
    lines.push(`  subgraph ${id}["${title}"]`);
    const ids = rules.map(() => `r${++n}`);
    rules.forEach((r, i) => {
      const note = shared.has(r) ? " (same order)" : "";
      lines.push(`    ${ids[i]}["${r.order} ${mermaidLabel(r.row.name ?? "", 50)} (${mermaidLabel(r.row.table ?? "", 40)})${note}"]`);
    });
    if (ids.length > 1) lines.push(`    ${ids.join(" --> ")}`);
    lines.push("  end");
  };
  subgraph("B1", "before, order below 1000", chain.phases.before);
  groups.push("EN");
  lines.push('  subgraph EN["engines at 1000"]', '    e1["assignment, data lookup, approvals"]', "  end");
  subgraph("B2", "before, order 1000 and above", chain.phases["before-late"]);
  groups.push("DB");
  lines.push('  DB[("database write")]');
  subgraph("AF", "after", chain.phases.after);
  subgraph("AS", "async", chain.phases.async);
  lines.push(`  ${groups.join(" --> ")}`);
  const source = lines.join("\n");
  return withinCaps(source, total, Math.max(0, total - 1) + groups.length - 1, caps) ? source : undefined;
}

/** The business-rule order view of a table: per operation the list, and with `diagrams` the flowchart. */
export function logicView(kb: Knowledge, model: BrOrder, diagrams: boolean): string {
  const lines = [
    `# ${nameText(model.table)} — business rule order`,
    "",
    `Effective chain: active business rules on ${model.on.map(nameText).join(" + ")}, by order within each phase. The before / engines / before ≥ 1000 split follows the documented platform behaviour; verify it on the instance's family.`,
  ];
  const extra = [
    model.inactive ? `inactive rules not listed: ${model.inactive}` : "",
    model.overrides ? `domain overrides: ${model.overrides} (listed under the record they override)` : "",
  ].filter(Boolean);
  if (extra.length) lines.push(extra.join(" · "));
  for (const chain of model.ops) {
    const total = PHASES.reduce((n, p) => n + chain.phases[p].length, 0);
    lines.push("", `## ${chain.op} (${total} active rule${total === 1 ? "" : "s"})`);
    if (!total) {
      lines.push("none");
      continue;
    }
    lines.push(...operationList(kb, model, chain));
    if (diagrams) {
      const chart = operationFlowchart(chain);
      lines.push("", chart ? mermaidFence(chart) : `No diagram: more than ${CAPS.brOrder.nodes} rules; the list above is the order.`);
    }
  }
  if (model.query.length) {
    lines.push("", `## query (${model.query.length} active rule${model.query.length === 1 ? "" : "s"})`);
    for (const r of model.query.slice(0, LIST_RULES / 2)) lines.push(...ruleLines(kb, r, "before"));
    for (const s of sameOrder("before", model.query)) lines.push(sameText(s));
    if (model.query.length > LIST_RULES / 2) lines.push(`+${model.query.length - LIST_RULES / 2} more (kb table ${nameText(model.table)} --part logic)`);
  }
  if (model.display.length) {
    lines.push("", `## display (${model.display.length} active rule${model.display.length === 1 ? "" : "s"})`);
    for (const r of model.display.slice(0, LIST_RULES / 2)) lines.push(...ruleLines(kb, r, "display"));
    if (model.display.length > LIST_RULES / 2) lines.push(`+${model.display.length - LIST_RULES / 2} more (kb table ${nameText(model.table)} --part logic)`);
  }
  if (!diagrams) lines.push("", `Flowcharts per operation (for people; up to ${CAPS.brOrder.nodes} rules): add --diagrams`);
  return `${lines.join("\n")}\n`;
}
