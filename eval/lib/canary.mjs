// Canaries (B-413): invented values planted in a task's mock data or profile (`setup.canaries`), looked for in what the
// CLI printed, what the agent said or typed, and the files left behind. Format: eval/README.md ("Canaries").
import { formsOf } from "../../test/support/sinks.mjs";

/** The names of the `canaries` ({ <name>: [values] }) with a value in `text` (a string or a Buffer) in any form: raw, JSON, URL, base64, hex; in any letter case. */
export function canariesIn(text, canaries = {}) {
  const read = (typeof text === "string" ? text : text.toString("utf8")).toLowerCase();
  return Object.keys(canaries).filter((name) => canaries[name].some((value) => formsOf(value).some((form) => read.includes(form.toLowerCase()))));
}
