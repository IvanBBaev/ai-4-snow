// Every file a built module can load: its static imports and re-exports and its import("…") calls, followed.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "acorn";

/** The relative specifiers `file` imports, and whether it has an import() whose module is no literal. */
export function specifiersOf(file) {
  const specifiers = [];
  let computed = false;
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (typeof node.type !== "string") return;
    const literal = node.source?.type === "Literal" ? node.source.value : undefined;
    if (/^(Import|ExportNamed|ExportAll)/.test(node.type) && node.source) {
      if (literal === undefined) computed = true;
      else specifiers.push(literal);
    }
    for (const key of Object.keys(node)) if (key !== "type") visit(node[key]);
  };
  visit(parse(readFileSync(file, "utf8"), { ecmaVersion: "latest", sourceType: "module", allowHashBang: true }));
  return { specifiers, computed };
}

export function loadedFiles(start) {
  const seen = new Set();
  const queue = [start];
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.m?js$/.test(file)) continue;
    const { specifiers, computed } = specifiersOf(file);
    if (computed) throw new Error(`${file}: an import() of a computed name`);
    for (const specifier of specifiers) if (specifier.startsWith(".")) queue.push(path.resolve(path.dirname(file), specifier));
  }
  return [...seen].sort();
}
