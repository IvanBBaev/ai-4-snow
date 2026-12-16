// Integration pages (reviews/08 §3.8, KNW-16): `integrations/index.md` (the inbound and outbound
// inventory), `integrations/inbound--<slug>--<sysid12>.md` per scripted REST API with its
// resources, and `integrations/outbound--<slug>--<sysid12>.md` per REST message with its
// functions. Outbound endpoints are shown whole (OD-17), their credentials masked again at render
// time; one over PART_TEXT_MAX ends in … and `kb grep` prints it whole. Lists that do not fit the
// page's token budget (§3.2) end with `+N more` and the `kb grep` that finds the rest.

import type { Row } from "../store.js";
import { byCodePoint } from "../view.js";
import { sanitize, TOKEN_BUDGETS, type PageContext, type PageInput } from "./core.js";
import { dateOf, endpointCut, endpointText, fill, FRAME_TOKENS, ident, INTEGRATIONS_INDEX, sysIdOf, yesNo } from "./objects.js";

export const INTEGRATION_TEMPLATE = "integration@2";

const BODY_BUDGET = TOKEN_BUDGETS.integration.soft - FRAME_TOKENS;
const CELL = 80;
const NO_BODIES = "not in the knowledge (it holds no script bodies).";

export interface InboundModel {
  id: string;
  /** A rest_apis.tsv row. */
  api: Row;
  /** Its rest_resources.tsv rows. */
  resources: Row[];
}

export interface OutboundModel {
  id: string;
  /** A rest_messages.tsv row. */
  message: Row;
  /** Its rest_functions.tsv rows. */
  functions: Row[];
}

export interface IntegrationIndexModel {
  /** Every REST API, with its page id ("" without a page) and its resource count. */
  inbound: Array<{ row: Row; id: string; resources: number }>;
  outbound: Array<{ row: Row; id: string; functions: number }>;
}

const cell = (value: string | undefined): string => sanitize(value ?? "", CELL);
const by =
  (...keys: string[]) =>
  (a: Row, b: Row): number => {
    for (const key of keys) {
      const c = byCodePoint(a[key] ?? "", b[key] ?? "");
      if (c) return c;
    }
    return 0;
  };

/** The stored endpoint of a rest_messages or rest_functions row (`endpoint_host` in builds from before OD-17). */
const endpointOf = (row: Row): string | undefined => row.endpoint ?? row.endpoint_host;

/** The table lines that fit, then `+N more` with the command that lists the rest. */
function table(header: string[], rows: string[], budget: number, more: (n: number) => string): string[] {
  const { shown, more: rest } = fill(rows, budget);
  const out = [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`, ...shown];
  if (rest) out.push(more(rest));
  return out;
}

/** An inbound REST API's page input, which serveObjectPage renders. */
export function inboundPageInput(context: PageContext, model: InboundModel): PageInput {
  const r = model.api;
  const scope = r.scope || "global";
  const resources = [...model.resources].sort(by("relative_path", "http_method", "name", "sys_id"));
  const rows = resources.map(
    (op) =>
      `| ${cell(op.http_method)} | ${cell(op.relative_path || op.operation_uri)} | ${yesNo(op.requires_authentication)} | ${yesNo(op.requires_acl_authorization)} | ${yesNo(op.active)} | ${cell(op.name)} |`,
  );
  const lines = [
    `# Inbound: ${sanitize(r.name || "unnamed")} (${ident(scope)})`,
    `Scripted REST API · base ${cell(r.base_uri) || "(none)"} · active ${yesNo(r.active)} · record sys_ws_definition ${sanitize(r.sys_id ?? "")}`,
    "",
    `## Resources (${resources.length})`,
  ];
  if (rows.length) {
    lines.push(
      ...table(
        ["method", "path", "auth", "ACL auth", "active", "resource"],
        rows,
        BODY_BUDGET - 150,
        (n) => `+${n} more: \`ai-4-snow kb grep "${sysIdOf(r.sys_id) ?? "<name>"}" --in rest_resources\``,
      ),
    );
  } else {
    lines.push("None in the knowledge.");
  }
  lines.push("", `Handlers (the scripts behind each resource): ${NO_BODIES}`);
  return {
    type: "integration",
    template: INTEGRATION_TEMPLATE,
    id: model.id,
    source: { api: r, resources },
    body: lines.join("\n"),
    scope,
  };
}

/** An outbound REST message's page input, which serveObjectPage renders. */
export function outboundPageInput(context: PageContext, model: OutboundModel): PageInput {
  const r = model.message;
  const scope = r.scope || "global";
  const functions = [...model.functions].sort(by("name", "http_method", "sys_id"));
  const rows = functions.map(
    (fn) => `| ${cell(fn.name)} | ${cell(fn.http_method)} | ${endpointOf(fn) ? endpointText(endpointOf(fn), context.host) : "(the message's)"} |`,
  );
  const lines = [
    `# Outbound: ${sanitize(r.name || "unnamed")} (${ident(scope)})`,
    `REST message · endpoint ${endpointText(endpointOf(r), context.host)} · authentication ${cell(r.authentication_type) || "none"} · updated ${dateOf(r.sys_updated_on)} · record sys_rest_message ${sanitize(r.sys_id ?? "")}`,
  ];
  if ([r, ...functions].some((row) => endpointCut(endpointOf(row), context.host))) {
    lines.push(
      `An endpoint ending in … is longer: \`ai-4-snow kb grep "${sysIdOf(r.sys_id) ?? "<name>"}" --in rest_messages,rest_functions\` prints it whole.`,
    );
  }
  lines.push("", `## Functions (${functions.length})`);
  if (rows.length) {
    lines.push(
      ...table(
        ["function", "method", "endpoint"],
        rows,
        BODY_BUDGET - 150,
        (n) => `+${n} more: \`ai-4-snow kb grep "${sysIdOf(r.sys_id) ?? "<name>"}" --in rest_functions\``,
      ),
    );
  } else {
    lines.push("None in the knowledge.");
  }
  lines.push("", `Callers (the scripts that send it): ${NO_BODIES}`);
  return {
    type: "integration",
    template: INTEGRATION_TEMPLATE,
    id: model.id,
    source: { message: r, functions },
    body: lines.join("\n"),
    scope,
  };
}

/** Custom applications (`x_…` scopes) first, then by scope, name and sys_id. */
const inventoryOrder = (a: Row, b: Row): number =>
  Number(!(a.scope ?? "").startsWith("x_")) - Number(!(b.scope ?? "").startsWith("x_")) || by("scope", "name", "sys_id")(a, b);

/** The integrations index's input, which serveObjectPage renders. */
export function integrationIndexInput(context: PageContext, model: IntegrationIndexModel): PageInput {
  const inbound = [...model.inbound].sort((a, b) => inventoryOrder(a.row, b.row));
  const outbound = [...model.outbound].sort((a, b) => inventoryOrder(a.row, b.row));
  const sum = (values: number[]): number => values.reduce((a, b) => a + b, 0);
  const page = (id: string): string => (id ? `\`${id}\`` : "—");
  const half = Math.floor((BODY_BUDGET - 200) / 2);
  const lines = [
    "# Integrations",
    `Inbound: ${inbound.length} scripted REST APIs, ${sum(inbound.map((i) => i.resources))} resources · Outbound: ${outbound.length} REST messages, ${sum(outbound.map((o) => o.functions))} functions`,
    "Read one with `ai-4-snow kb page <page>`. Custom applications (x_ scopes) come first.",
    "",
    "## Inbound (scripted REST APIs)",
  ];
  if (inbound.length) {
    const rows = inbound.map(
      ({ row, id, resources }) => `| ${page(id)} | ${cell(row.name)} | ${ident(row.scope || "global")} | ${cell(row.base_uri)} | ${resources} |`,
    );
    lines.push(
      ...table(
        ["page", "API", "scope", "base", "resources"],
        rows,
        half,
        (n) => `+${n} more: find one with \`ai-4-snow kb grep "<name>" --in rest_apis\`, then \`kb page integrations/inbound--<sys_id>\``,
      ),
    );
  } else {
    lines.push("None in the knowledge.");
  }
  lines.push("", "## Outbound (REST messages)");
  if (outbound.length) {
    const rows = outbound.map(
      ({ row, id, functions }) =>
        `| ${page(id)} | ${cell(row.name)} | ${ident(row.scope || "global")} | ${endpointText(endpointOf(row), context.host)} | ${cell(row.authentication_type)} | ${functions} |`,
    );
    lines.push(
      ...table(
        ["page", "message", "scope", "endpoint", "auth", "functions"],
        rows,
        half,
        (n) => `+${n} more: find one with \`ai-4-snow kb grep "<name>" --in rest_messages\`, then \`kb page integrations/outbound--<sys_id>\``,
      ),
    );
  } else {
    lines.push("None in the knowledge.");
  }
  const source = { inbound: inbound.map((i) => [i.id, i.row, i.resources]), outbound: outbound.map((o) => [o.id, o.row, o.functions]) };
  return { type: "integration", template: INTEGRATION_TEMPLATE, id: INTEGRATIONS_INDEX, source, body: lines.join("\n") };
}
