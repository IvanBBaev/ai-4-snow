// Module hooks for the Mermaid parser in Node (test/support/mermaid.mjs): Mermaid sanitises
// labels with DOMPurify, which needs a browser DOM. Parsing does not, so `dompurify` resolves to
// a stub that passes text through.
const STUB = `data:text/javascript,${encodeURIComponent(
  "const purify = { addHook() {}, removeHook() {}, removeHooks() {}, removeAllHooks() {}, setConfig() {}, clearConfig() {}, sanitize: (text) => String(text), isSupported: false }; export default purify;",
)}`;

export async function resolve(specifier, context, next) {
  if (specifier === "dompurify") return { url: STUB, shortCircuit: true };
  return next(specifier, context);
}
