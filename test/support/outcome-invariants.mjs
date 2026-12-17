// The outcome invariants (B-279, CONTRACT-V2): checked on every document runCli returns, so a
// later item cannot add an exit that breaks one. `violations` returns the broken ones (a test
// plants a violation and asserts it is named); `assertOutcome` throws on the first set.
import assert from "node:assert/strict";
import { markersFor } from "../../build/protocol.js";

const NOT_AUTHORIZED = /not authorized/i;
const LOGIN_PAGE = /<form[^>]*login|name="user_name"|id="loginPage"/i;
const FLAG = /(?<![\w-])--[a-z][a-z-]*/g;

/** The nonce of a posted wrapper, or undefined (a --raw run has none). */
function nonceIn(script) {
  return script?.match(/"nonce":"([0-9a-f]+)"/)?.[1];
}

/** A POST of sys.scripts.do carried proof when its answer refused it or carries the run's own P marker. */
function proof(post) {
  if (post.status === undefined) return false;
  if (NOT_AUTHORIZED.test(post.text) || LOGIN_PAGE.test(post.text)) return true;
  const nonce = nonceIn(post.script);
  if (!nonce) return false;
  return post.text.includes(markersFor(nonce).precondition);
}

/**
 * @param {{ argv: string[], exit: number, json?: any, posts?: {script?: string, status?: number, text: string}[], journal?: {failure?: string, ran?: string} }} run
 * @returns {string[]}
 */
export function violations({ argv, exit, json, posts = [], journal }) {
  const broken = [];
  if (!json || typeof json !== "object") return broken;
  const sent = posts.length > 0;
  const isRun = json.command === "run";
  if (json.writesMayHaveCommitted && json.ran !== "yes") broken.push("writesMayHaveCommitted without ran: yes");
  if (isRun && sent && json.ran === "no" && !posts.some(proof)) broken.push("ran: no after a POST without proof");
  if (json.failure === "precondition" && json.precondition?.kind !== "schema" && exit !== 3) {
    broken.push("a refusal other than schema is not exit 3");
  }
  if (json.failure === "precondition" && sent && !posts.some(proof) && exit !== 4) broken.push("a precondition without the nonce's proof is not exit 4");
  if (["blocked", "protected"].includes(json.failure) && exit !== 3) broken.push(`${json.failure} is not exit 3`);
  if (exit === 4 && json.ran !== "unknown") broken.push("exit 4 without ran: unknown");
  if (json.ran === "unknown" && exit !== 4) broken.push("ran: unknown outside exit 4");
  if (json.failure === "blocked" && !(json.analysis?.findings?.length || json.blocked?.length || json.refusal || json.precondition)) {
    broken.push("blocked names neither a finding nor a refusal");
  }
  if (typeof json.next === "string") {
    // A next may name the flag a finding unlocks, or the approval flags; never a bypass the run did not use.
    // B-931: --approve takes the hash of what the user saw, and --dry-run (with --show-wrapped), which sends nothing, shows it.
    // B-275: an approval refusal may also name --out and --max-stdout, for where its dry run puts the posted text and
    // the --out name the approved run needs; no other next may, since a larger --max-stdout lets instance data past B-014's cap.
    const findings = json.analysis?.findings ?? [];
    const approval = json.failure === "precondition" && json.precondition?.kind === "approval";
    // A protected profile refuses every write whatever the flags, so its findings say "none" too.
    const isProtected = json.protected === true || json.failure === "protected" || json.analysis?.decision === "protected";
    const allowed = new Set([
      // `--flag=value` used the flag too.
      ...argv.filter((a) => a.startsWith("--")).map((a) => a.split("=")[0]),
      "--help",
      "--write",
      "--reason",
      "--allow",
      "--approve",
      "--dry-run",
      "--show-wrapped",
      // B-242: a spill's next names the part reader of the masked object; it reads, it unlocks nothing.
      "--part",
      ...(approval ? ["--out", "--max-stdout"] : []),
      // FIX-159: beside a write on a table the run's parameters do not name, which no flag sends, next names
      // --file as the way to pass the table; it unlocks nothing. Not on a protected profile, nor for the
      // never list's row of a story frame.
      ...(!isProtected && findings.some((f) => f.rule === "WRITE-UNRESOLVED-TABLE" && f.resolve === "none" && !f.never) ? ["--file"] : []),
      ...findings.map((f) => f.unlock).filter(Boolean),
    ]);
    for (const flag of json.next.match(FLAG) ?? []) {
      if (!allowed.has(flag)) broken.push(`next names ${flag}, which is neither in argv, an approval flag nor a finding's unlock`);
    }
  }
  if (journal && isRun) {
    if (journal.failure !== json.failure || journal.ran !== json.ran) broken.push("the journal's finished outcome differs from the printed one");
  }
  return broken;
}

export function assertOutcome(run) {
  assert.deepEqual(violations(run), [], "an outcome invariant (B-279) is broken");
}
