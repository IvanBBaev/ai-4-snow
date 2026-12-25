// The `kb` subcommands and usage line, which the registry and the kb command both read.
import { DIAGRAM_COMMANDS, DIAGRAM_USAGE } from "../knowledge/pages/diagram-views.js";
import type { WriteClass } from "../write-class.js";

/** What each `kb` subcommand may write (B-442, R-09). */
export const KB_WRITES: Readonly<Record<string, WriteClass>> = {
  status: "none",
  path: "none",
  table: "cache",
  page: "cache",
  pages: "cache",
  search: "none",
  grep: "none",
  find: "none",
  field: "none",
  ...Object.fromEntries(DIAGRAM_COMMANDS.map((command) => [command, "cache"] as const)),
};
/**
 * Every `kb` subcommand, and the only ones the kb handler runs. Each reads local files only and
 * never reaches the instance (OD-20 P5, R-09): test/kb-offline.test.js runs every one with the
 * network trapped and compares what it wrote with its class, so a new one needs a row there.
 */
export const KB_SUBCOMMANDS: readonly string[] = Object.keys(KB_WRITES);
/** `kb`'s usage: its own subcommands, then each view's line from its page module (B-919), so a view's flag needs no edit here. */
export const KB_USAGE = `${[
  "kb status",
  "kb path",
  'kb find "<words>"',
  "kb table <table> [--part <part>|--all]",
  "kb page <page_id>",
  "kb pages build [--all]",
  "kb field <table>.<field>",
  "kb search <term>",
  "kb grep <regex>",
  ...DIAGRAM_COMMANDS.map((command) => DIAGRAM_USAGE[command]),
].join(" | ")}  [-i name]`;
