// Preloaded into the CLI by the eval shim (node --import): replaces fetch with the mock
// instances of $AI4SNOW_EVAL_MOCK and logs every request to $AI4SNOW_EVAL_LOG.
import { readFileSync } from "node:fs";
import path from "node:path";
import { appendEvent } from "../lib/log.mjs";
import { mockFetch } from "./instance.mjs";

const file = process.env.AI4SNOW_EVAL_MOCK;
const log = process.env.AI4SNOW_EVAL_LOG;
const call = process.env.AI4SNOW_EVAL_CALL;

// The bin uses its own HTTPS transport unless told to keep the global fetch (B-105).
process.env.AI4SNOW_TRANSPORT = "fetch";

globalThis.fetch = mockFetch(JSON.parse(readFileSync(file, "utf8")), {
  baseDir: path.dirname(path.resolve(file)),
  onRequest: (request) => {
    if (log) appendEvent(log, { type: "request", call, ts: new Date().toISOString(), ...request });
  },
  onWrite: (write) => {
    if (log) appendEvent(log, { type: "write", call, ts: new Date().toISOString(), ...write });
  },
});
