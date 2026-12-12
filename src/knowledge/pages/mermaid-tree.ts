// Inheritance diagram (reviews/08 §4.1–§4.2, P3, KNW-14): the path from a table to its root
// and the direct children of every table on that path, as a bottom-to-top flowchart. Children
// beyond what the §4.2 caps allow collapse into one dashed `+N more children` node per parent,
// and the text below the diagram says what was collapsed, so no fact is lost. A linear chain
// (no other children anywhere on the path) is a one-line list: no diagram (§4.1).

import { ancestry, byCodePoint, type Knowledge } from "../view.js";
import { CAPS, mermaidFence, mermaidLabel, nameText, nodeId, withinCaps, type Caps } from "./mermaid.js";

export interface InheritanceTree {
  /** The focus table, then each parent up to the root. */
  path: string[];
  /** The children drawn below each table of the path, in rank order (the path member excluded). */
  shown: Map<string, string[]>;
  /** Children not drawn, per table of the path. */
  hidden: Map<string, number>;
  /** Mermaid source; undefined when the chain is linear or too deep to draw within the caps. */
  source?: string;
  nodes: number;
  edges: number;
}

/** Custom: a scoped table or a `u_` table in global. */
export function isCustomTable(kb: Knowledge, name: string): boolean {
  const scope = kb.tables.get(name)?.scope || "global";
  return scope !== "global" || /^(u|x)_/.test(name);
}

/** The number of tables below `name`, cycle-safe and memoised in `memo`. */
export function descendantCount(kb: Knowledge, name: string, memo = new Map<string, number>(), path = new Set<string>([name])): number {
  const known = memo.get(name);
  if (known !== undefined) return known;
  let n = 0;
  for (const child of kb.children.get(name) ?? []) if (!path.has(child)) n += 1 + descendantCount(kb, child, memo, new Set([...path, child]));
  memo.set(name, n);
  return n;
}

function treeSource(path: string[], shown: Map<string, string[]>, hidden: Map<string, number>): string {
  const labelled = new Map<string, string>();
  const edges: string[] = [];
  const id = (t: string): string => {
    const value = nodeId(t);
    if (value !== t) labelled.set(value, `${value}["${mermaidLabel(t, 80)}"]`);
    return value;
  };
  for (let i = 0; i + 1 < path.length; i++) edges.push(`${id(path[i] ?? "")} --> ${id(path[i + 1] ?? "")}`);
  for (const parent of path) {
    for (const child of shown.get(parent) ?? []) edges.push(`${id(child)} --> ${id(parent)}`);
    const more = hidden.get(parent) ?? 0;
    if (more) {
      const parentId = id(parent);
      labelled.set(`MORE_${parentId}`, `MORE_${parentId}["+${more} more children of ${mermaidLabel(parent, 80)}"]`);
      edges.push(`MORE_${parentId} -.-> ${parentId}`);
    }
  }
  const nodes = [...labelled.keys()].sort(byCodePoint).map((key) => `  ${labelled.get(key)}`);
  return ["flowchart BT", ...nodes, ...edges.sort(byCodePoint).map((e) => `  ${e}`)].join("\n");
}

/**
 * The P3 inheritance tree of `focus`, or undefined when the table is not in the knowledge.
 * Children are ranked custom first, then by their own descendant count, then by name; every
 * table of the path shows the same number of children, the largest number that keeps the
 * diagram within `caps`.
 */
export function inheritanceTree(kb: Knowledge, focus: string, caps: Caps = CAPS.tree): InheritanceTree | undefined {
  if (!kb.tables.has(focus)) return undefined;
  const path = ancestry(kb, focus);
  const memo = new Map<string, number>();
  const ranked = new Map<string, string[]>();
  path.forEach((table, i) => {
    const below = i > 0 ? path[i - 1] : undefined;
    const kids = [...new Set(kb.children.get(table) ?? [])].filter((c) => c !== below && !path.includes(c));
    kids.sort(
      (a, b) =>
        Number(isCustomTable(kb, b)) - Number(isCustomTable(kb, a)) ||
        descendantCount(kb, b, memo) - descendantCount(kb, a, memo) ||
        byCodePoint(a, b),
    );
    ranked.set(table, kids);
  });
  const most = Math.max(0, ...[...ranked.values()].map((k) => k.length));
  const layout = (limit: number): InheritanceTree => {
    const shown = new Map<string, string[]>();
    const hidden = new Map<string, number>();
    let nodes = path.length;
    for (const [table, kids] of ranked) {
      const drawn = kids.slice(0, limit);
      if (drawn.length) shown.set(table, drawn);
      nodes += drawn.length;
      if (kids.length > limit) {
        hidden.set(table, kids.length - limit);
        nodes++;
      }
    }
    return { path, shown, hidden, nodes, edges: nodes - 1, source: treeSource(path, shown, hidden) };
  };
  if (most === 0) {
    const { source: _linear, ...tree } = layout(0);
    return tree;
  }
  for (let limit = most; limit >= 0; limit--) {
    const tree = layout(limit);
    if (tree.source !== undefined && withinCaps(tree.source, tree.nodes, tree.edges, caps)) return tree;
  }
  const { source: _tooDeep, ...tree } = layout(0);
  return tree;
}

/** The Markdown section of an inheritance tree: path line, diagram, and what was collapsed. */
export function inheritanceSection(tree: InheritanceTree): string[] {
  const name = nameText;
  const lines = [`path: ${tree.path.map(name).join(" → ")} (root)`];
  if (tree.source === undefined && tree.hidden.size === 0 && tree.shown.size === 0) {
    lines.push("Linear inheritance: no other children on the path, so no diagram.");
    return lines;
  }
  if (tree.source === undefined) {
    lines.push("The path alone is over the diagram caps; no diagram.");
  } else {
    lines.push("", mermaidFence(tree.source), "");
  }
  const collapsed = tree.path.filter((t) => tree.hidden.has(t));
  if (collapsed.length) {
    lines.push(`Collapsed (not drawn): ${collapsed.map((t) => `${name(t)} +${tree.hidden.get(t)} more children`).join(" · ")}`);
    lines.push(`Every child: ${collapsed.map((t) => `kb table ${name(t)}`).join(" · ")} (the card lists them, or names its children part)`);
  }
  const hashed = [...new Set([...tree.path, ...[...tree.shown.values()].flat()])].filter((t) => nodeId(t) !== t).sort(byCodePoint);
  if (hashed.length) lines.push(`Node ids for names that are not plain identifiers: ${hashed.map((t) => `${nodeId(t)} = ${name(t)}`).join(" · ")}`);
  return lines;
}
