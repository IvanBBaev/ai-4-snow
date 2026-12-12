// Preloaded by `npm run test:live` only: lets test/live/live.test.js reach the PDI
// named by AI4SNOW_LIVE_INSTANCE. `npm test` and `npm run check` never load it.
globalThis[Symbol.for("ai-4-snow.live-tier")] = true;
