// The Mermaid parser (dev dependency only, reviews/08 §4.3) for diagram tests: parse() throws on
// a syntax error; diagram() also returns the parsed model, so a test can count what was drawn.
import { register } from "node:module";

register("./mermaid-hooks.mjs", import.meta.url);
const { default: mermaid } = await import("mermaid");
// The first parse registers the diagram types that getDiagramFromText() needs.
await mermaid.parse("flowchart LR\n  a");

/** Parses `source`; throws on a syntax error. */
export async function parse(source) {
  return mermaid.parse(source);
}

/**
 * The parsed model of `source`: `nodes` (flowchart vertices, ER entities, states without the
 * start/end pseudo-states) and `edges` as `{ from, to }` node ids (flowchart edges, ER
 * relationships, state transitions; `[*]` arrows start at "root_start").
 */
export async function diagram(source) {
  await mermaid.parse(source);
  const { type, db } = await mermaid.mermaidAPI.getDiagramFromText(source);
  if (type === "er") {
    const entities = db.getEntities();
    const name = new Map([...entities].map(([key, entity]) => [entity.id, key]));
    const edges = db.getRelationships().map((r) => ({ from: name.get(r.entityA), to: name.get(r.entityB), label: r.roleA }));
    return { type, nodes: [...entities.keys()], edges, db };
  }
  if (type.startsWith("flowchart")) return { type, nodes: [...db.getVertices().keys()], edges: db.getEdges().map((e) => ({ from: e.start, to: e.end })), db };
  if (type.startsWith("state")) {
    const nodes = [...db.getStates().keys()].filter((id) => !/^root_(start|end)$/.test(id));
    return { type, nodes, edges: db.getRelations().map((r) => ({ from: r.id1, to: r.id2 })), db };
  }
  return { type, nodes: [], edges: [], db };
}

/** The Mermaid blocks of a Markdown text. */
export function mermaidBlocks(text) {
  return [...text.matchAll(/```mermaid\n([\s\S]*?)\n```/g)].map((m) => m[1]);
}
