// The analyzer, for the CLI (FIX-160). The build replaces this module's output with the bundle of
// src/analyzer/entry.ts (scripts/bundle-analyzer.mjs), so build/analyzer.js imports no module of build/analyzer/.
export * from "./analyzer/entry.js";
