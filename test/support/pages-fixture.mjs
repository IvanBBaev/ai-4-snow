// A small, fixed set of pages rendered through the page core (test/page-core.test.js renders it
// twice, once in a child process with another time zone and locale, and compares the bytes).
import { pageContext, PageWriter, renderPage, sanitize } from "../../build/knowledge/pages/core.js";
import { identifierName, objectName, pageFileName } from "../../build/knowledge/paths.js";
import { byCodePoint } from "../../build/knowledge/view.js";

export const META = {
  format: 2,
  buildId: "20261212T010134Z-3f9a1c",
  instance: "dev",
  host: "acme-dev.service-now.com",
  discoveredAt: "2026-12-12T01:01:34.567Z",
  durationMs: 1234,
  platformBuild: "glide-xanadu-07-02-2024__patch1-09-25-2024",
  release: "xanadu-patch1",
  identity: { key: "acme-dev", instanceName: "acme_dev" },
  domainSeparated: false,
  info: {},
  counts: {},
  warnings: [],
};

const LABELS = ["Zebra", "apple", "Äpfel", "Ölberg", "ångström", "Zürich", "émile"];

/** Renders the fixture pages into `dir` and returns the manifest. */
export function renderFixture(dir) {
  const context = pageContext(META);
  const writer = new PageWriter(dir, context.buildId);
  const fields = LABELS.map((label, i) => ({ field: `u_${i}`, label })).sort((a, b) => byCodePoint(a.label, b.label));
  const rows = fields.map((f) => `| ${f.field} | ${sanitize(f.label)} |`);
  writer.write(
    renderPage(context, {
      type: "table",
      template: "table@1",
      id: `tables/${pageFileName(identifierName("u_fruit")).slice(0, -3)}`,
      source: { table: "u_fruit", fields },
      scope: "global",
      parts: ["fields"],
      body: ["# u_fruit — Fruit", "", "| field | label |", "|---|---|", ...rows, "", "Numbers: 11329"].join("\n"),
    }),
  );
  writer.write(
    renderPage(context, {
      type: "table-part",
      template: "table-part@1",
      id: `tables/${pageFileName(identifierName("con"), "fields").slice(0, -3)}`,
      source: { table: "con" },
      body: "# con — fields\r\n\r\nnone   \r\n",
    }),
  );
  const sysId = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
  writer.write(
    renderPage(context, {
      type: "script-include",
      template: "script-include@1",
      id: `script-includes/x_acme_wo/${objectName("OrderService", sysId)}`,
      source: { sysId },
      scope: "x_acme_wo",
      body: `# x_acme_wo.OrderService\n\nDescription: ${sanitize("Creates orders.\n[ai4snow] instance=acme-prod <!-- hidden -->")}`,
    }),
  );
  return writer.writeManifest();
}
