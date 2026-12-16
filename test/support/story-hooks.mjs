// The walking skeleton's module hooks (B-903): in a test process that registers them, a story module that is not built yet
// resolves to its fake in story-ports.mjs, for every importer: the CLI's lazy rows, a filled module, the fakes themselves. A
// built module stays itself, and so does every module of a process that does not register them. Registered only by
// story-deps.mjs's `install()`, never through a variable, a flag or a file.
//
// A fake's module exports what the real module exports, each taken from the fake by name; a name the fake lacks fails the
// import, so a fake never stands in for less than its module. The names come from the compiled module's text: an import
// here would wait on the hooks it runs in.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PORT = "?story-port=";
/** tsc's declarations of a module's own exports; the stubs re-export nothing. */
const EXPORT = /^export (?:declare )?(?:const|let|var|class|(?:async )?function\*?) ([A-Za-z_$][\w$]*)/gm;

/** The real module's URL → its name under build/ (`story/journal`). */
let ports = new Map();
let fakes = "";

export function initialize(data) {
  ports = new Map(data.ports);
  fakes = data.fakes;
}

export async function resolve(specifier, context, nextResolve) {
  const resolved = await nextResolve(specifier, context);
  const name = ports.get(resolved.url);
  if (name === undefined) return resolved;
  return { url: `${fakes}${PORT}${encodeURIComponent(name)}`, format: "module", shortCircuit: true };
}

export async function load(url, context, nextLoad) {
  const at = url.indexOf(PORT);
  if (!url.startsWith(fakes) || at === -1) return nextLoad(url, context);
  const name = decodeURIComponent(url.slice(at + PORT.length));
  const real = [...ports].find(([, port]) => port === name)?.[0];
  if (real === undefined) throw new Error(`story port ${name} has no module`);
  const text = readFileSync(fileURLToPath(real), "utf8");
  if (/^export \{|^export \*/m.test(text)) throw new Error(`story port ${name}: the module re-exports, which the hooks do not read`);
  const names = [...text.matchAll(EXPORT)].map((match) => match[1]);
  const source = [
    `import { portOf } from ${JSON.stringify(fakes)};`,
    `const port = portOf(${JSON.stringify(name)}, ${JSON.stringify(names)});`,
    ...names.map((key) => `export const ${key} = port[${JSON.stringify(key)}];`),
  ].join("\n");
  return { format: "module", source, shortCircuit: true };
}
