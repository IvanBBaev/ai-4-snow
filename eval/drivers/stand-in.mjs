// A program in place of a harness, for the self-test of the drivers (B-418): it writes what it was started with, as
// `launchOf` reads it there, to `launches.jsonl` next to the run's log, and speaks no protocol. It starts no model.
import path from "node:path";
import { appendEvent } from "../lib/log.mjs";
import { launchOf } from "../lib/launch.mjs";

if (!process.argv.includes("--version"))
  appendEvent(path.join(path.dirname(process.env.AI4SNOW_EVAL_LOG), "launches.jsonl"), launchOf(process.argv.slice(2), process.env, process.cwd()));
