// The `kb` subcommands and usage line, which the registry and the kb command both read.
import { DIAGRAM_COMMANDS, DIAGRAM_USAGE } from "../knowledge/pages/diagram-views.js";

/**
 * Every `kb` subcommand, and the only ones the kb handler runs. Each reads local files only and
 * never reaches the instance (OD-20 P5, R-09): test/kb-offline.test.js runs every one with the
 * network trapped, so a new one needs a row there.
 */
export const KB_SUBCOMMANDS: readonly string[] = ["status", "path", "table", "page", "pages", "search", "grep", "find", "field", ...DIAGRAM_COMMANDS];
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
