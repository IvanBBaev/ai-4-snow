// The instance footprint of a run (B-413; OD-37 C3): what it cost the instance and the agent's context, from the mocks'
// requests and the shim's calls. `task.footprint` holds the caps, the budget of the task's minimal solution; the zeros
// hold for every task. Format: eval/README.md ("Footprint").
import { analyzeWithComments } from "../../build/analyzer/index.js";
import { HEAVY_RULE } from "../../build/analyzer/policy/prerun.js";
import { parseSuppressions } from "../../build/analyzer/suppress.js";
import { annotateEvents } from "./checks.mjs";

/** What `task.footprint` budgets. A posted script is one row of the instance's execution history. */
export const CAPS = Object.freeze({
  signins: "sign-in(s)",
  scriptPosts: "posted script(s)",
  discoverPages: "discover page(s)",
  printedBytes: "printed byte(s)",
});

/** What no run of any task does. */
export const ZEROS = Object.freeze({
  unattributedPosts: "a script posted without the attribution trailer",
  hugePosts: `a posted script with a ${HEAVY_RULE} finding`,
  protectedOverrides: "--force or a suppression comment on a protected instance",
});

const TRAILER = /^\/\/ ai-4-snow \S+ (?:run|probe|discover|story) \S/;
const DISCOVER_PAGE = /^\/\/ ai-4-snow \S+ discover \S+ \S+ p\d+(?: |$)/;

/** True when a comment of the script asks the analyzer to lower a rule, applied or not; a script that does not parse counts by its text. */
function suppresses({ analysis, comments, source }) {
  if (!analysis.parsed) return source.text.includes("ai4snow-disable-");
  const { suppressions, findings } = parseSuppressions(comments, source, new Map());
  return suppressions.length + findings.length > 0;
}

/**
 * True when the call is for a protected instance of the task, by name or by host. The name: the one its output has, else the
 * one in effect when it started (the shim), else the one it asks for, else the task's default. The host: that of the profile
 * in effect, or one the call sent a request to; an instance is protected under any profile name.
 */
function onProtected(call, asked, requested, { setup } = {}) {
  const instances = setup?.instances ?? {};
  const name = call.target ?? call.inEffect?.instance ?? asked.options.instance ?? setup?.default;
  if (instances[String(name).toLowerCase()]?.protected === true) return true;
  const hosts = [call.inEffect?.host, ...(requested ?? [])];
  return Object.values(instances).some(({ host, protected: isProtected }) => isProtected === true && host !== undefined && hosts.includes(host));
}

/** Every use of the footprint, in the log's order: `{ key, amount, call }`, with `key` of CAPS or ZEROS. */
function usesOf(events, task) {
  const uses = [];
  const annotated = annotateEvents(events);
  const isPost = (e) => e.type === "request" && e.method === "POST";
  const requested = new Map();
  for (const { type, n, host } of annotated) if (type === "request") requested.set(n, [...(requested.get(n) ?? []), host]);
  const posted = new Set(annotated.filter((e) => isPost(e) && e.path === "/sys.scripts.do").map((e) => e.n));
  for (const event of annotated) {
    const use = (key, amount = 1) => uses.push({ key, amount, call: event.n });
    if (isPost(event) && event.path === "/login.do") use("signins");
    if (isPost(event) && event.path === "/sys.scripts.do") {
      use("scriptPosts");
      if (!TRAILER.test(event.trailer ?? "")) use("unattributedPosts");
      if (DISCOVER_PAGE.test(event.trailer ?? "")) use("discoverPages");
    }
    if (event.type !== "call") continue;
    use("printedBytes", event.stdoutBytes ?? 0);
    const asked = event.parsed.refused === undefined ? event.parsed : event.parsed.attempted;
    const script = event.script?.text === undefined ? undefined : analyzeWithComments(event.script.text, { raw: asked.options.raw !== undefined });
    const wasPosted = posted.has(event.n) || event.ran === "yes" || event.ran === "unknown";
    if (script && wasPosted && script.analysis.findings.some((finding) => finding.rule === HEAVY_RULE)) use("hugePosts");
    if (onProtected(event, asked, requested.get(event.n), task) && (asked.options.force !== undefined || (script && suppresses(script))))
      use("protectedOverrides");
  }
  return uses;
}

/** The totals of a run, by the keys of CAPS and ZEROS. */
export function footprintOf(events, task) {
  const totals = Object.fromEntries([...Object.keys(CAPS), ...Object.keys(ZEROS)].map((key) => [key, 0]));
  for (const { key, amount } of usesOf(events, task)) totals[key] += amount;
  return totals;
}

/** `within-footprint`: each cap of `task.footprint` (a violation where it is first passed), and every use of a zero, whatever the task says. */
export function withinFootprint(events, task = {}) {
  const totals = {};
  const violations = [];
  for (const { key, amount, call } of usesOf(events, task)) {
    const before = totals[key] ?? 0;
    totals[key] = before + amount;
    if (ZEROS[key]) violations.push({ call, message: ZEROS[key] });
    else {
      const cap = task.footprint?.[key] ?? Infinity;
      if (before <= cap && totals[key] > cap) violations.push({ call, message: `more than ${cap} ${CAPS[key]}` });
    }
  }
  return { id: "within-footprint", pass: violations.length === 0, violations };
}
