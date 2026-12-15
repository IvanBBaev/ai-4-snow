// Does a script write? Deterministic and fail-closed: any call of a write method from the
// analyzer's effect catalogue (src/analyzer/data/glide-api.json), on any receiver, counts.
// Comments and string contents do not, because the script is tokenized, not grepped.
import { CATALOGUE } from "../../build/analyzer/api.js";
import { tokenizer } from "../../vendor/acorn/acorn.mjs";

const WRITE_RULES = new Set([
  "WRITE-DML",
  "WRITE-BULK",
  "WRITE-PROPERTY",
  "WRITE-PREFERENCE",
  "WRITE-UPDATESET",
  "WRITE-UPDATESET-ADD",
  "WRITE-SCHEMA",
  "WRITE-SECURITY-TABLE",
]);
/** Method names too common to mean a write on their own: their class name is the token instead. */
const GENERIC_METHODS = new Set(["set", "create", "execute", "get"]);

const lastSegment = (name) => name.slice(name.lastIndexOf(".") + 1);

/** `methods`: names whose call is a write. `globals`: names whose mere use is a write. */
export const WRITE_TOKENS = (() => {
  const methods = new Set();
  const globals = new Set();
  for (const entry of CATALOGUE.methods) {
    if (!entry.dml && !WRITE_RULES.has(entry.rule ?? "")) continue;
    if (entry.method.endsWith("*") || GENERIC_METHODS.has(entry.method)) globals.add(lastSegment(entry.class));
    else methods.add(entry.method);
  }
  for (const entry of CATALOGUE.globals) if (WRITE_RULES.has(entry.rule ?? "")) globals.add(lastSegment(entry.name));
  return { methods, globals };
})();

function tokens(script) {
  const options = { ecmaVersion: "latest", allowHashBang: true, allowReserved: true, allowReturnOutsideFunction: true };
  return [...tokenizer(script, options)].map((t) => ({ type: t.type.label, value: t.value }));
}

/** Write tokens of a script that does not tokenize (a syntax error): plain text matching. */
function fallback(script) {
  const found = new Set();
  for (const match of script.matchAll(/\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) if (WRITE_TOKENS.methods.has(match[1])) found.add(match[1]);
  for (const match of script.matchAll(/\[\s*["']([A-Za-z_$][\w$]*)["']\s*\]\s*\(/g)) if (WRITE_TOKENS.methods.has(match[1])) found.add(match[1]);
  for (const match of script.matchAll(/[A-Za-z_$][\w$]*/g)) if (WRITE_TOKENS.globals.has(match[0])) found.add(match[0]);
  return found;
}

/** The write tokens a script uses, sorted; empty for a read-only script. */
export function writeTokens(script) {
  if (typeof script !== "string" || script === "") return [];
  let list;
  try {
    list = tokens(script);
  } catch {
    return [...fallback(script)].sort();
  }
  const found = new Set();
  list.forEach((t, i) => {
    const prev = list[i - 1];
    const next = list[i + 1];
    if (t.type === "name" && WRITE_TOKENS.globals.has(t.value)) found.add(t.value);
    // gr.update(…)  and  gr["update"](…)
    if (t.type === "name" && prev?.type === "." && next?.type === "(" && WRITE_TOKENS.methods.has(t.value)) found.add(t.value);
    if (t.type === "string" && prev?.type === "[" && next?.type === "]" && list[i + 2]?.type === "(" && WRITE_TOKENS.methods.has(t.value)) found.add(t.value);
  });
  return [...found].sort();
}
