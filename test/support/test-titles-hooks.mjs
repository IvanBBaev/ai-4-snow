// The loader hook of test-titles.mjs: node:test resolves to the recorder.
const RECORDER = new URL("./test-titles-recorder.mjs", import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  return specifier === "node:test" ? { url: RECORDER, shortCircuit: true } : nextResolve(specifier, context);
}
