// Fake Glide runtime for evals and tests (B-407). See README.md.
export {
  DEFAULT_NOW,
  DEFAULT_SEED_FILE,
  PRINT_PREFIX,
  cancelPageAnswer,
  createRuntime,
  loadSeed,
  loginPageAnswer,
  renderScriptsPage,
  scriptsPageAnswer,
} from "./runtime.mjs";
export { Database, hashId } from "./db.mjs";
