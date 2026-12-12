// State model pages (reviews/08 §4.1–§4.3, analysis/04 §4.4 and §6.2, KNW-15): the states of a
// choice field (the choice list of the nearest table of the chain, so a list on a child table
// replaces its parent's), the initial value a dictionary override sets, and a stateDiagram-v2.
//
// Transitions come from code: UI actions, business rules and flows that set the field. The
// knowledge holds metadata only (no script bodies; `code/` is not exported, OD-10), so
// detectTransitions() finds none today and the diagram shows the states without arrows. The
// renderer already takes transitions with their source and confidence, for when code
// metadata exists (A1.4).

import type { Row } from "../store.js";
import { ancestry, byCodePoint, overridesOf, type Knowledge } from "../view.js";
import { CARD_TEXT_MAX, renderPage, sanitize, type PageContext, type PageInput, type RenderedPage } from "./core.js";
import { CAPS, mermaidFence, mermaidLabel, nameText, withinCaps, type Caps } from "./mermaid.js";
import { fileBase } from "./table.js";

export const PROCESS_TEMPLATE = "process@1";

export type Confidence = "high" | "medium" | "low";

/** One transition between two states (choice values), with what causes it. */
export interface Transition {
  from: string;
  to: string;
  /** What moves the record, e.g. `UI action Resolve`; instance text, escaped when rendered. */
  by: string;
  confidence: Confidence;
}

export interface State {
  value: string;
  label: string;
}

export interface StateModel {
  table: string;
  field: string;
  /** The table that defines the field. */
  owner: string;
  type: string;
  /** The table whose choice list applies; undefined when the field has none. */
  choicesOn?: string;
  states: State[];
  /** The value a dictionary override sets as default, when it is one of the states. */
  initial?: { value: string; on: string };
  transitions: Transition[];
  /** Transitions naming a value that is not a state; not drawn. */
  unknown: Transition[];
}

/** Field names that hold a lifecycle (analysis/04 §6.2). */
const STATE_NAMES = ["state", "status", "stage", "substate", "approval"];
/** States listed on a page; more are counted. */
const STATE_ROWS = 60;
/** Transitions listed on a page; more are counted. */
const TRANSITION_ROWS = 60;

function fieldOwner(kb: Knowledge, chain: string[], field: string): Row | undefined {
  for (const t of chain) {
    const row = (kb.fieldsByTable.get(t) ?? []).find((f) => f.field === field);
    if (row) return row;
  }
  return undefined;
}

function choicesOf(kb: Knowledge, chain: string[], field: string): { on: string; values: Row[] } | undefined {
  for (const t of chain) {
    const values = kb.choices.get(`${t}.${field}`);
    if (values?.length) return { on: t, values };
  }
  return undefined;
}

/**
 * The lifecycle fields of a table: choice fields named state, status, stage, substate or
 * approval, then choice fields with at least three values that a business-rule condition on
 * the chain tests. Sorted by that order, then by name.
 */
export function stateFields(kb: Knowledge, table: string): string[] {
  const chain = ancestry(kb, table);
  const names = new Set<string>();
  for (const t of chain) for (const f of kb.fieldsByTable.get(t) ?? []) if (f.field && choicesOf(kb, chain, f.field)) names.add(f.field);
  const named = STATE_NAMES.filter((n) => names.has(n));
  const targets = new Set(chain);
  const conditions = (kb.code.business_rules ?? []).filter((r) => targets.has(r.table ?? "") && r.filter_condition).map((r) => r.filter_condition ?? "");
  const tested = [...names]
    .filter((n) => !STATE_NAMES.includes(n) && (choicesOf(kb, chain, n)?.values.length ?? 0) >= 3)
    .filter((n) =>
      conditions.some((c) =>
        new RegExp(`(^|\\^|\\^OR|\\^NQ)${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(=|!=|IN|NOT|CHANGES|VALCHANGES|<|>|ISEMPTY|ISNOTEMPTY)`).test(c),
      ),
    )
    .sort(byCodePoint);
  return [...named, ...tested];
}

/**
 * Transitions of `table.field` found in the knowledge. Detection needs the code that sets the
 * field (UI action and business rule scripts, flow actions), which the knowledge does not
 * hold, so this returns none: states are shown without arrows.
 */
export function detectTransitions(_kb: Knowledge, _table: string, _field: string): Transition[] {
  return [];
}

/** The state model of `table.field`, or undefined when the table or the field is unknown. */
export function stateModel(
  kb: Knowledge,
  table: string,
  field: string,
  transitions: Transition[] = detectTransitions(kb, table, field),
): StateModel | undefined {
  if (!kb.tables.has(table)) return undefined;
  const chain = ancestry(kb, table);
  const row = fieldOwner(kb, chain, field);
  if (!row) return undefined;
  const owner = row.table ?? table;
  const choices = choicesOf(kb, chain, field);
  const seen = new Set<string>();
  const states: State[] = [];
  const order = (c: Row): number =>
    c.sequence !== undefined && c.sequence !== "" && Number.isFinite(Number(c.sequence)) ? Number(c.sequence) : Number.MAX_SAFE_INTEGER;
  for (const c of [...(choices?.values ?? [])].sort((a, b) => order(a) - order(b) || byCodePoint(a.value ?? "", b.value ?? ""))) {
    const value = c.value ?? "";
    if (seen.has(value)) continue;
    seen.add(value);
    states.push({ value, label: c.label ?? "" });
  }
  const fallback = overridesOf(kb, chain, owner, field).default;
  const initial = fallback && seen.has(fallback.value) ? { value: fallback.value, on: fallback.on } : undefined;
  const known = (t: Transition): boolean => seen.has(t.from) && seen.has(t.to);
  const sorted = [...transitions].sort((a, b) => byCodePoint(a.from, b.from) || byCodePoint(a.to, b.to) || byCodePoint(a.by, b.by));
  return {
    table,
    field,
    owner,
    type: row.type ?? "",
    ...(choices ? { choicesOn: choices.on } : {}),
    states,
    ...(initial ? { initial } : {}),
    transitions: sorted.filter(known),
    unknown: sorted.filter((t) => !known(t)),
  };
}

/** State ids: `s_<value>` for a plain value, else `x<n>` by position; never instance syntax. */
function stateIds(states: State[]): Map<string, string> {
  return new Map(states.map((s, i) => [s.value, /^[A-Za-z0-9_]{1,40}$/.test(s.value) ? `s_${s.value}` : `x${i + 1}`]));
}

/**
 * The stateDiagram-v2 of a model, or undefined when it is over the caps (more than 12 states,
 * more than 25 transitions, or over 3 KB): the page then keeps the tables only (§4.2).
 */
export function stateDiagram(model: StateModel, caps: Caps = CAPS.state): string | undefined {
  if (!model.states.length) return undefined;
  const ids = stateIds(model.states);
  const lines = ["stateDiagram-v2", "  direction LR"];
  for (const s of model.states) lines.push(`  state "${mermaidLabel(s.label || s.value, 40)} (${mermaidLabel(s.value, 20)})" as ${ids.get(s.value)}`);
  // Without transitions there are no arrows at all, not even the initial one (documented).
  if (model.transitions.length && model.initial) lines.push(`  [*] --> ${ids.get(model.initial.value)} : default (high)`);
  for (const t of model.transitions) lines.push(`  ${ids.get(t.from)} --> ${ids.get(t.to)} : ${mermaidLabel(t.by, 50)} (${t.confidence})`);
  const source = lines.join("\n");
  const edges = model.transitions.length + (model.transitions.length && model.initial ? 1 : 0);
  return withinCaps(source, model.states.length, edges, caps) ? source : undefined;
}

/** The process page body of a model. */
export function processBody(model: StateModel): string {
  const lines = [`# ${nameText(model.table)}.${nameText(model.field)} — state model`, ""];
  const typeText = model.type ? ` (${nameText(model.type)})` : "";
  const listText =
    model.choicesOn === undefined
      ? "no choice list"
      : model.choicesOn === model.owner
        ? `choice list on ${nameText(model.choicesOn)}`
        : `choice list on ${nameText(model.choicesOn)} (replaces the list of ${nameText(model.owner)})`;
  lines.push(`field ${nameText(model.field)}${typeText} defined on ${nameText(model.owner)} · ${listText} · ${model.states.length} states`);
  if (model.initial) {
    const label = model.states.find((s) => s.value === model.initial?.value)?.label ?? "";
    lines.push(`initial value: ${sanitize(model.initial.value)} ${sanitize(label)} (default set by a dictionary override on ${nameText(model.initial.on)})`);
  }
  if (model.states.length) {
    lines.push("", "## States", "| value | label |", "|---|---|");
    for (const s of model.states.slice(0, STATE_ROWS)) lines.push(`| ${sanitize(s.value)} | ${sanitize(s.label, CARD_TEXT_MAX)} |`);
    if (model.states.length > STATE_ROWS) lines.push(`+${model.states.length - STATE_ROWS} more: kb table ${nameText(model.table)} --part choices`);
  }
  lines.push("", "## Transitions");
  if (model.transitions.length) {
    const label = (value: string): string => `${sanitize(value)} ${sanitize(model.states.find((s) => s.value === value)?.label ?? "")}`;
    lines.push("| from | to | by | confidence |", "|---|---|---|---|");
    for (const t of model.transitions.slice(0, TRANSITION_ROWS)) lines.push(`| ${label(t.from)} | ${label(t.to)} | ${sanitize(t.by)} | ${t.confidence} |`);
    if (model.transitions.length > TRANSITION_ROWS) lines.push(`+${model.transitions.length - TRANSITION_ROWS} more transitions`);
  } else {
    lines.push(
      `None detected. Transitions come from code: the UI actions, business rules and flows that set the field. This knowledge holds no script bodies (code/ is not exported), so the diagram shows the states without arrows. Do not assume an order of the states; the logic on the table: kb logic ${nameText(model.table)}`,
    );
  }
  if (model.unknown.length)
    lines.push(`Transitions naming a value that is not a state (not drawn): ${model.unknown.map((t) => `${sanitize(t.from)}→${sanitize(t.to)}`).join(", ")}`);
  const diagram = stateDiagram(model);
  if (diagram) {
    lines.push("", "## Diagram", "", mermaidFence(diagram));
  } else if (model.states.length) {
    lines.push(
      "",
      `No diagram: over the caps of a state diagram (${CAPS.state.nodes} states, ${CAPS.state.edges} transitions); the tables above are complete.`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/** The page id of a state model, `processes/<table>--<field>` (§2.3). */
export function processPageId(table: string, field: string): string {
  return `processes/${fileBase(table)}--${fileBase(field)}`;
}

/** The page-core input of the process page of `table.field`; undefined when unknown. */
export function processInput(kb: Knowledge, table: string, field: string): PageInput | undefined {
  const model = stateModel(kb, table, field);
  if (!model) return undefined;
  return {
    type: "process",
    template: PROCESS_TEMPLATE,
    id: processPageId(table, field),
    source: model,
    body: processBody(model),
    scope: kb.tables.get(table)?.scope || "global",
  };
}

/** The process page of `table.field`, rendered through the page core; undefined when unknown. */
export function renderProcessPage(context: PageContext, kb: Knowledge, table: string, field: string): RenderedPage | undefined {
  const input = processInput(kb, table, field);
  return input && renderPage(context, input);
}
