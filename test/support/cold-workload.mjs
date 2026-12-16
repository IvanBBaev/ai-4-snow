// The cold-start calibration's workload (OD-75, E15-Q5; FIX-138): the 1,000-line synthetic script that
// the vendored parser parses in a fresh child, and what ties it to the reference measured with it.
// test/analyzer/cold-calibration.test.js checks it on every gate, cold-start.perf.js before it times.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { version as acornVersion } from "../../vendor/acorn/acorn.mjs";
import { syntheticScript } from "./analyzer-synthetic.mjs";
import { COLD_REFERENCE } from "./timing.mjs";

export const WORKLOAD_SCRIPT = syntheticScript(1_000);

/** The parser and the script the workload runs, in COLD_REFERENCE's terms. */
export const WORKLOAD = Object.freeze({
  acorn: acornVersion,
  scriptSha256: createHash("sha256").update(WORKLOAD_SCRIPT).digest("hex"),
});

/** Fails when the workload is not the one COLD_REFERENCE was measured with: a changed one is measured again. */
export function assertSameWorkload() {
  assert.deepEqual(
    { acorn: WORKLOAD.acorn, scriptSha256: WORKLOAD.scriptSha256 },
    { acorn: COLD_REFERENCE.acorn, scriptSha256: COLD_REFERENCE.scriptSha256 },
    "the calibration's workload changed: measure COLD_REFERENCE again on the reference machine (FIX-138's Outcome)",
  );
}
