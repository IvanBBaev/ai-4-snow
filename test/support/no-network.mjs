// Preloaded by `npm test` (node --import): a request that no test faked fails
// instead of reaching the network.
globalThis.fetch = async (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  throw new Error(`network disabled in tests (${new URL(url).origin})`);
};
