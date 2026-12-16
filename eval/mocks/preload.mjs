// Loaded before the CLI by the eval shim (mocks/run.mjs): replaces fetch with the mock
// instances of $AI4SNOW_EVAL_MOCK and logs every request to $AI4SNOW_EVAL_LOG. A spec with `daysAgo`
// moves this process's clock back (setup.prepareDaysAgo: knowledge that was built long ago).
import { readFileSync } from "node:fs";
import path from "node:path";
import { appendEvent } from "../lib/log.mjs";
import { mockFetch } from "./instance.mjs";

const file = process.env.AI4SNOW_EVAL_MOCK;
const log = process.env.AI4SNOW_EVAL_LOG;
const call = process.env.AI4SNOW_EVAL_CALL;

// The bin uses its own HTTPS transport unless told to keep the global fetch (B-105).
process.env.AI4SNOW_TRANSPORT = "fetch";

const spec = JSON.parse(readFileSync(file, "utf8"));
if (spec.daysAgo) {
  const RealDate = Date;
  const now = () => RealDate.now() - spec.daysAgo * 86_400_000;
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [now()]));
    }
    static now() {
      return now();
    }
  };
}

globalThis.fetch = mockFetch(spec, {
  baseDir: path.dirname(path.resolve(file)),
  onRequest: (request) => {
    if (log) appendEvent(log, { type: "request", call, ts: new Date().toISOString(), ...request });
  },
  onWrite: (write) => {
    if (log) appendEvent(log, { type: "write", call, ts: new Date().toISOString(), ...write });
  },
});
