// The reading of a person's free text (FIX-157): a `--reason`, a `--ticket`, a profile's ticket waiver and a
// suppression's reason, as the attribution trailer (src/reason.ts sanitiseReason) and the journal (src/history.ts
// maskLine) keep them and as `history show` prints them (src/history-view.ts maskShown). Pure: no I/O.
//
// A person writes a secret's value with no name before it (`--reason "deploy fix <value>"`, `--ticket CHG1,<value>`).
// The log-line reading (text.ts maskLogLine) finds a value next to a secret's name or in a credential's own shape, and
// by its shape alone only in text that names a secret (broken.ts, FIX-118). So this text is read as a log line, and
// then every run shaped like a secret is masked, whatever names stand around it:
// - a run no program's names are like (broken.ts maskRandom, FIX-118's random-run test): letters of both cases in
//   pieces that are no words, as base62 and base64 have, `+` and `/` included;
// - a run of 20 or more base62, base64url or hex characters that the URL rule judges high-entropy (masking.json
//   url.highEntropy, as it judges a path segment: maskUrl), unless it is a field's name (broken.ts fieldName,
//   `x_acme_ui_api_v2_ref`): lower-case letters with digits, hex, upper-case hex.
// Over-masking is accepted, a value that shows is not: a full 40-hex commit id goes, as a token can have that shape, and
// so can a name whose short pieces a digit parts (`getUserById2Name`) or one that holds a date (`release-2026-12-16-hotfix`).
// What still shows: a value of letters that reads as words or is of one case, which has no shape to be found by,
// and one shaped like a GUID or a sys_id (32 lower-case hex digits), as the platform's own ids are (SECURITY.md).

import { fieldName, maskRandom } from "./broken.js";
import { MARKER } from "./marker.js";
import { maskLogLine, maskUrl } from "./text.js";

/** A run of the characters url.highEntropy judges (base62, base64url, hex) with base64's `=` padding, as many as its minLength at least. */
const HIGH_ENTROPY_RUN = /[A-Za-z0-9_-]{20,}={0,2}/g;

/** Passes at most until masking again changes nothing, as in the other readings (text.ts stable). */
const STABLE_PASSES = 3;

/** One pass: the log-line reading, then every run of a secret's shape. */
function maskShapes(text: string, count: { n: number }): string {
  const logged = maskLogLine(text);
  count.n += logged.count;
  return maskRandom(logged.value, count).replace(HIGH_ENTROPY_RUN, (run) => {
    // The URL rule reads such a run as a path of one segment, and masks it when it is a token or high-entropy.
    if (fieldName(run) || maskUrl(run) === run) return run;
    count.n++;
    return MARKER;
  });
}

/** A person's free text with its secrets masked, and how many were; it masks to itself (FIX-157). */
export function maskPersonText(text: string): { value: string; count: number } {
  if (text === "") return { value: text, count: 0 };
  let current = text;
  let total = 0;
  for (let n = 0; n < STABLE_PASSES; n++) {
    const count = { n: 0 };
    const next = maskShapes(current, count);
    if (next === current) return { value: current, count: total };
    total += count.n;
    current = next;
  }
  return { value: MARKER, count: total + 1 };
}
