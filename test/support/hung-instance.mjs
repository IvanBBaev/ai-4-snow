// Preload for signal and lock tests (NODE_OPTIONS=--import=<url>; the bin refuses node's own
// --import at start-up, FIX-017): replaces fetch with a fake instance whose
// script POST never answers until the session aborts it. The request keys in
// $AI4SNOW_FAKE_HANG (comma-separated, e.g. "GET cancel_my_transaction.do") never answer at
// all, as on a dead instance. Every request is appended to $AI4SNOW_FAKE_LOG.
import { appendFileSync } from "node:fs";
import { FORM, LOGIN_OK } from "./fake-fetch.mjs";

const log = (line) => appendFileSync(process.env.AI4SNOW_FAKE_LOG, `${line}\n`);
const dead = new Set((process.env.AI4SNOW_FAKE_HANG ?? "").split(",").filter(Boolean));

// The bin uses its own HTTPS transport unless told to keep the global fetch (B-105).
process.env.AI4SNOW_TRANSPORT = "fetch";

globalThis.fetch = async (url, init = {}) => {
  const key = `${init.method ?? "GET"} ${new URL(url).pathname.slice(1)}`;
  log(key);
  if (dead.has(key)) return new Promise(() => {});
  if (key === "POST login.do") return new Response("", { status: LOGIN_OK.status, headers: LOGIN_OK.headers });
  if (key === "GET sys.scripts.do") return new Response(FORM);
  if (key === "POST sys.scripts.do") return new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
  return new Response("");
};
