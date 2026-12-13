// Runs the CLI with the mock instances in one process: loads preload.mjs, then the CLI named by
// the first argument, with the rest as its argv. No node flag is needed, which matters: a
// protected instance refuses `--import` on node's own command line (OD-30, B-227).
import { pathToFileURL } from "node:url";
import "./preload.mjs";

const [cli] = process.argv.splice(2, 1);
await import(pathToFileURL(cli).href);
