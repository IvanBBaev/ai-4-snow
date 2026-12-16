// Script include page (reviews/08 §3.6, KNW-16): `script-includes/<scope>/<slug>--<sysid12>.md`.
// Metadata only: the knowledge holds no script bodies (OD-10), so the page says how to call the
// script include and where to read it, never what it does.

import type { Row } from "../store.js";
import { sanitize, type PageContext, type PageInput } from "./core.js";
import { dateOf, ident, yesNo } from "./objects.js";

export const SI_TEMPLATE = "script-include@1";

export interface ScriptIncludeModel {
  id: string;
  /** A script_includes.tsv row. */
  row: Row;
}

const JS_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const SCOPE_NAME = /^[a-z0-9_]+$/;

const ACCESS: Readonly<Record<string, string>> = {
  public: "public (all application scopes)",
  package_private: "package_private (its own scope only)",
};

/** How scripts call the script include, when its name and scope are plain identifiers. */
function callLines(scope: string, name: string, api: string, access: string, clientCallable: boolean): string[] {
  const lines: string[] = [];
  if (JS_NAME.test(name) && SCOPE_NAME.test(scope)) {
    const others = access !== "package_private";
    if (scope === "global") lines.push(`Call: \`new ${name}()\` from global${others ? ` · \`new global.${name}()\` from a scoped application` : ""}`);
    else lines.push(`Call: \`new ${name}()\` from its own scope${others ? ` · \`new ${scope}.${name}()\` from global and other scopes` : ""}`);
  }
  if (clientCallable && /^[A-Za-z0-9_$.]+$/.test(api)) lines.push(`Client: \`new GlideAjax("${api}")\` (client callable)`);
  return lines;
}

/** The script include page's input, which serveObjectPage renders. */
export function scriptIncludePageInput(_context: PageContext, model: ScriptIncludeModel): PageInput {
  const r = model.row;
  const scope = r.scope || "global";
  const name = r.name || (r.api_name ?? "").split(".").pop() || "";
  const api = r.api_name || `${scope}.${name}`;
  const access = r.access ?? "";
  const lines = [
    `# ${sanitize(api)}`,
    `Script include · scope ${ident(scope)} · active ${yesNo(r.active)} · client callable ${yesNo(r.client_callable)} · access ${ACCESS[access] ?? sanitize(access || "unknown")} · updated ${dateOf(r.sys_updated_on)}`,
    `Record: sys_script_include ${sanitize(r.sys_id ?? "")}`,
    ...callLines(scope, name, api, access, r.client_callable === "true"),
    "",
    "## Methods and callers",
    "Not in the knowledge: it holds no script bodies, so the methods and the code that calls this",
    "script include are unknown. Read the record above on the instance when you need them.",
  ];
  return { type: "script-include", template: SI_TEMPLATE, id: model.id, source: { row: r }, body: lines.join("\n"), scope };
}
