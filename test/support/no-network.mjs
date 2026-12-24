// Preloaded by `npm test` and `npm run check` (node --import): the environment is isolated
// (isolate.mjs, B-256), and a request that no test faked fails instead of reaching the network.
// Under coverage a test file that stops a child writing a coverage file fails (CHORE-015).
import "./isolate.mjs";
import "./fetch-guard.mjs";
import "./stopped-children.mjs";
