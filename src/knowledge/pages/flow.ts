// Flow page (reviews/08 §3.7, KNW-16): `flows/<scope>/<slug>--<sysid12>.md`. A flow's triggers
// come from flow_triggers.tsv, whose table and condition discover parsed from trigger_inputs
// (analysis/07 §1). Conditions are shown whole within the page budget (OD-17); a cut one ends in
// … with the `kb grep` that prints it whole. The snapshot holds no step data, so steps and
// actions are not listed.

import type { Row } from "../store.js";
import { byCodePoint } from "../view.js";
import { renderPage, sanitize, type PageContext, type RenderedPage } from "./core.js";
import { maskText } from "../../mask/index.js";
import { dateOf, ident, yesNo } from "./objects.js";

export const FLOW_TEMPLATE = "flow@2";

export interface FlowModel {
  id: string;
  /** A flows.tsv row. */
  row: Row;
  /** Its flow_triggers.tsv rows. */
  triggers: Row[];
}

/** Triggers listed on one page; a flow has one, rarely a few. */
const MAX_TRIGGERS = 10;
/** Code points of condition text on one page, shared by the triggers listed (10 × 300 at most, as before OD-17). */
const CONDITIONS_TEXT = 3_000;

const TRIGGER_TEXT: Readonly<Record<string, string>> = {
  record_create: "record created",
  record_update: "record updated",
  record_create_or_update: "record created or updated",
};

const KIND: Readonly<Record<string, string>> = { flow: "Flow", subflow: "Subflow", action: "Action" };

function triggerLine(t: Row, max: number, host: string): string {
  const type = t.trigger_type ?? "";
  let line = `- ${TRIGGER_TEXT[type] ?? (type ? `trigger ${sanitize(type, 60)}` : "trigger of unknown type")}`;
  if (t.table) line += ` on ${ident(t.table)}`;
  // Masked again whatever the stored value holds: a build from before OD-17 stored it unmasked, one from before B-250 less masked.
  const condition = maskText(t.condition ?? "", "query", { host });
  if (condition) line += `, condition: ${sanitize(condition, max)}`;
  if ([...condition].length > max) line += ` (whole: \`ai-4-snow kb grep "${sanitize(t.sys_id ?? "", 32)}" --in flow_triggers\`)`;
  return line;
}

export function renderFlowPage(context: PageContext, model: FlowModel): RenderedPage {
  const r = model.row;
  const scope = r.scope || "global";
  const triggers = [...model.triggers].sort((a, b) => byCodePoint(a.sys_id ?? "", b.sys_id ?? ""));
  const lines = [
    `# ${KIND[r.type ?? ""] ?? "Flow"}: ${sanitize(r.name || "unnamed")} (${ident(scope)})`,
    `type ${sanitize(r.type || "unknown", 30)} · status ${sanitize(r.status || "unknown", 30)} · active ${yesNo(r.active)} · run as ${sanitize(r.run_as || "unknown", 30)} · updated ${dateOf(r.sys_updated_on)}`,
    `Record: sys_hub_flow ${sanitize(r.sys_id ?? "")}`,
    "",
    "## Triggers",
  ];
  if (!triggers.length) lines.push("None in the knowledge: subflows and actions run when something calls them.");
  const listed = triggers.slice(0, MAX_TRIGGERS);
  lines.push(...listed.map((t) => triggerLine(t, Math.floor(CONDITIONS_TEXT / listed.length), context.host)));
  if (triggers.length > MAX_TRIGGERS) lines.push(`+${triggers.length - MAX_TRIGGERS} more triggers`);
  const tables = [...new Set(triggers.map((t) => t.table ?? "").filter((t) => /^[a-z0-9_]+$/.test(t)))].sort(byCodePoint);
  if (tables.length) lines.push(`Table cards: ${tables.map((t) => `\`kb table ${t}\``).join(" · ")}`);
  lines.push("", "Steps and actions: not in the knowledge (the snapshot holds no step data).");
  return renderPage(context, { type: "flow", template: FLOW_TEMPLATE, id: model.id, source: { row: r, triggers }, body: lines.join("\n"), scope });
}
