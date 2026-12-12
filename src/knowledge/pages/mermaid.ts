// Mermaid helpers shared by the diagram renderers (reviews/08 §4, KNW-14, KNW-15): node ids
// that instance data cannot turn into syntax, escaped labels, the §4.2 size caps, and the
// fence a diagram is printed in.
//
// Instance strings are untrusted (§8.4). A table or field name is used as a node id only when
// it is a plain lower-case identifier and no Mermaid keyword; anything else gets a hashed id
// (`H_<hex>`), and its real name appears only in the text around the diagram. Labels (choice
// labels, rule names) keep letters, digits, spaces and `_.,()/+'-` and turn every other
// character into a Mermaid entity (`#34;`), so no quote, bracket, pipe, semicolon, newline,
// backtick or `%%` can close a label, start a statement or leave the fence.

import { createHash } from "node:crypto";
import { visibleText } from "../../untrusted.js";
import { sanitize } from "./core.js";

/** One diagram's limits (§4.2): nodes, edges, and source size in UTF-8 bytes. */
export interface Caps {
  nodes: number;
  edges: number;
  bytes: number;
}

/** §4.2, with "KB" read as 1 000 bytes so a source within the cap is within it in either unit. */
export const CAPS = {
  /** erDiagram of a scope or a cluster of it. */
  erd: { nodes: 20, edges: 30, bytes: 6_000 },
  /** Inheritance flowchart. */
  tree: { nodes: 30, edges: 40, bytes: 4_000 },
  /** stateDiagram-v2. */
  state: { nodes: 12, edges: 25, bytes: 3_000 },
  /** Business-rule order flowchart, per operation. */
  brOrder: { nodes: 25, edges: 40, bytes: 4_000 },
} as const satisfies Record<string, Caps>;

/** Words that are syntax in flowchart, erDiagram or stateDiagram-v2 (compared lower-cased). */
const RESERVED = new Set([
  "end",
  "graph",
  "flowchart",
  "subgraph",
  "direction",
  "style",
  "class",
  "classdef",
  "click",
  "call",
  "href",
  "linkstyle",
  "default",
  "interpolate",
  "state",
  "note",
  "as",
  "fork",
  "join",
  "choice",
  "concurrent",
  "erdiagram",
  "statediagram",
  "one",
  "only",
  "zero",
  "many",
  "more",
  "or",
  "to",
  "optionally",
  "u",
  "pk",
  "fk",
  "uk",
  "left",
  "right",
  "of",
  "acctitle",
  "accdescr",
  "title",
  "true",
  "false",
  "null",
  "undefined",
]);
const PLAIN_ID = /^[a-z][a-z0-9_]{0,79}$/;

/** True when `name` can be a node id as it is. */
export function isPlainId(name: string): boolean {
  return PLAIN_ID.test(name) && !RESERVED.has(name);
}

/**
 * The node id of a table (P5: the table name itself). A name that is not a plain identifier, or
 * is a Mermaid keyword, gets `H_<12 hex of its sha256>`: upper case, so it never equals a table
 * name, which the platform keeps lower case.
 */
export function nodeId(name: string): string {
  return isPlainId(name) ? name : `H_${createHash("sha256").update(name, "utf8").digest("hex").slice(0, 12)}`;
}

const LABEL_SAFE = /[\p{L}\p{N} _.,()/+'-]/u;

/**
 * Instance text made safe inside a quoted Mermaid label: line breaks and tabs become spaces,
 * hidden characters become visible (B-214), the text is capped at `max` code points with `…`,
 * and every character outside letters, digits, space and `_.,()/+'-` becomes `#<code>;`.
 */
export function mermaidLabel(value: string, max = 60): string {
  const points = [...visibleText(value.replace(/[\r\n\t\u2028\u2029]+/g, " ")).trim()];
  const capped = points.length > max ? [...points.slice(0, max), "…"] : points;
  return capped.map((ch) => (LABEL_SAFE.test(ch) ? ch : `#${ch.codePointAt(0)};`)).join("") || "_";
}

/** The size of a diagram source as the caps count it. */
export function sourceBytes(source: string): number {
  return Buffer.byteLength(source, "utf8");
}

/** True when a diagram is within its caps. */
export function withinCaps(source: string, nodes: number, edges: number, caps: Caps): boolean {
  return nodes <= caps.nodes && edges <= caps.edges && sourceBytes(source) <= caps.bytes;
}

/** A diagram source in a Markdown fence. */
export function mermaidFence(source: string): string {
  return `\`\`\`mermaid\n${source.replace(/\n+$/, "")}\n\`\`\``;
}

/** A table, field or scope name in the text around a diagram: identifiers as they are, anything else quoted and sanitised. */
export function nameText(name: string): string {
  return /^[A-Za-z0-9_]+$/.test(name) ? name : `"${sanitize(name, 80)}"`;
}
