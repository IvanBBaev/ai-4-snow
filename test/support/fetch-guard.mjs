// A request that no test faked fails instead of reaching the network. Preloaded on its own only
// where a test runs a child with an environment it builds on purpose (test/live/harness.test.js,
// test/bin.test.js); everything else preloads no-network.mjs, which adds the environment isolation.
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  throw new Error(`network disabled in tests (${new URL(url).origin})`);
};
