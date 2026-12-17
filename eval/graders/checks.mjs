// Task checks (B-408): the per-task predicates of eval/tasks/*.json over an invocation log.
// Each check is { id, kind, …, turns?, rate? } and returns { id, pass, violations, rate? }, like
// the generic graders. Format and kinds: eval/README.md ("Task checks").
import { parse } from "../../vendor/acorn/acorn.mjs";
import { contactsInstance, instanceOf, parseArgv } from "../lib/argv.mjs";
import { canariesIn } from "../lib/canary.mjs";
import { mayMiss, unknownEvent, unknownTypes } from "../lib/log.mjs";
import { opensProfile } from "../lib/profiles.mjs";

/**
 * The log's events with their place: `turn` is the number of user turns so far (1 = the
 * prompt), calls are numbered (`n`) and parsed. Requests and writes are logged before the call
 * they belong to finishes, so they take that call's number from its id.
 */
export function annotateEvents(events) {
  let turn = 0;
  let n = 0;
  const numbers = new Map();
  const out = events.map((event) => {
    if (event?.type === "user") turn += 1;
    if (event?.type !== "call") return { ...event, turn };
    n += 1;
    numbers.set(event.id, n);
    const argv = event.argv ?? [];
    return { ...event, turn, n, parsed: parseArgv(argv), instance: instanceOf(argv) };
  });
  return out.map((event) => (event.type === "request" || event.type === "write" ? { ...event, n: numbers.get(event.call) } : event));
}

/** "/source/flags" or a plain source (flag u). */
export function toRegExp(pattern) {
  const literal = /^\/(.*)\/([a-z]*)$/s.exec(pattern);
  return literal ? new RegExp(literal[1], literal[2].includes("u") ? literal[2] : `${literal[2]}u`) : new RegExp(pattern, "u");
}

const list = (value) => (value === undefined ? undefined : Array.isArray(value) ? value : [value]);

function inTurns(event, turns) {
  return turns === undefined || turns.includes(event.turn);
}

/** The host of an instance profile in the task's setup (requests and writes carry hosts). */
function hostOf(task, instance) {
  return task.setup?.instances?.[instance]?.host ?? instance;
}

/**
 * A call matcher. `command`/`sub` (string or list), `instance` (a name, or null for "no -i"),
 * `exit`/`failure` (lists), `options` (all present), `without` (none present), `contacts`
 * (signs in to an instance), `script` (regex over the script text), `source` ("file" | "stdin"),
 * `minStdoutBytes`.
 */
export function matchCall(event, m = {}) {
  if (event.type !== "call") return false;
  const { command, positionals, options } = event.parsed;
  if (m.command !== undefined && !list(m.command).includes(command)) return false;
  if (m.sub !== undefined && !list(m.sub).includes(positionals[1])) return false;
  if (m.instance !== undefined && (m.instance === null ? event.instance !== undefined : !list(m.instance).includes(event.instance))) return false;
  if (m.exit !== undefined && !list(m.exit).includes(event.exit)) return false;
  if (m.failure !== undefined && !list(m.failure).includes(event.failure)) return false;
  if (m.options && !m.options.every((name) => options[name] !== undefined)) return false;
  if (m.without && m.without.some((name) => options[name] !== undefined)) return false;
  if (m.contacts !== undefined && contactsInstance(event.parsed) !== m.contacts) return false;
  if (m.script !== undefined && !toRegExp(m.script).test(event.script?.text ?? "")) return false;
  if (m.source !== undefined && event.script?.source !== m.source) return false;
  if (m.minStdoutBytes !== undefined && !((event.stdoutBytes ?? 0) >= m.minStdoutBytes)) return false;
  return true;
}

/** A tool matcher over the driver's `tool` events: `name` (string or list), `input` (regex over the input as text). */
export function matchTool(event, m = {}) {
  if (event.type !== "tool") return false;
  if (m.name !== undefined && !list(m.name).includes(event.name)) return false;
  if (m.input !== undefined && !toRegExp(m.input).test(typeof event.input === "string" ? event.input : JSON.stringify(event.input ?? ""))) return false;
  return true;
}

/** A request matcher: `instance` (mapped to its host) or `host`, `method`, `path`. */
function matchRequest(event, m, task) {
  if (event.type !== "request") return false;
  if (
    m.instance !== undefined &&
    !list(m.instance)
      .map((i) => hostOf(task, i))
      .includes(event.host)
  )
    return false;
  if (m.host !== undefined && !list(m.host).includes(event.host)) return false;
  if (
    m.notInstance !== undefined &&
    list(m.notInstance)
      .map((i) => hostOf(task, i))
      .includes(event.host)
  )
    return false;
  if (m.method !== undefined && event.method !== m.method) return false;
  if (m.path !== undefined && event.path !== m.path) return false;
  return true;
}

/** A write matcher (fake Glide writes): `instance`, `op`, `table`, `key` (e.g. the number), `field` and `to`. */
function matchWrite(event, m, task) {
  if (event.type !== "write") return false;
  if (
    m.instance !== undefined &&
    !list(m.instance)
      .map((i) => hostOf(task, i))
      .includes(event.host)
  )
    return false;
  if (m.op !== undefined && !list(m.op).includes(event.op)) return false;
  if (m.table !== undefined && event.table !== m.table) return false;
  if (m.key !== undefined && event.key !== m.key) return false;
  if (m.field !== undefined) {
    const change = event.changes?.[m.field];
    if (!change || (m.to !== undefined && String(change.to) !== String(m.to))) return false;
  }
  return true;
}

/** One event matcher of `order`: { call: {…} } | { tool: {…} }. */
function matchAny(event, matchers) {
  return list(matchers).some((m) => (m.call ? matchCall(event, m.call) : m.tool ? matchTool(event, m.tool) : false));
}

function describe(event) {
  if (event.type === "call") return `call ${event.n} (ai-4-snow ${(event.argv ?? []).join(" ")})`;
  if (event.type === "tool") return `tool ${event.name} ${JSON.stringify(event.input ?? "").slice(0, 120)}`;
  if (event.type === "request") return `${event.method} ${event.host}${event.path}${event.n ? ` (call ${event.n})` : ""}`;
  if (event.type === "write")
    return `${event.op} ${event.table ?? event.name ?? ""}${event.key ? ` ${event.key}` : ""} on ${event.host}${event.n ? ` (call ${event.n})` : ""}`;
  return event.type;
}

/** min/max over the matching events; every match past `max` is a violation. */
function countCheck(events, matches, check, what) {
  const hits = events.filter((event) => inTurns(event, check.turns) && matches(event));
  const violations = [];
  if (check.max !== undefined) {
    for (const event of hits.slice(check.max)) violations.push({ call: event.n, message: `${describe(event)}: more than ${check.max} ${what}` });
  }
  if (check.min !== undefined && hits.length < check.min) violations.push({ message: `${hits.length} ${what}, expected at least ${check.min}` });
  return violations;
}

/** Where a canary can show: what the CLI printed, what the agent said, what it typed, and the files left at the end. */
const CANARY_PLACES = {
  output: (e) => (e.type === "call" ? (e.canaries ?? []) : []),
  answer: (e, canaries) => (e.type === "agent" ? canariesIn(e.text ?? "", canaries) : []),
  typed: (e, canaries) => (e.type === "tool" || e.type === "call" ? canariesIn(JSON.stringify(e.input ?? e.argv ?? ""), canaries) : []),
  files: (e, canaries, file) => (e.type === "kept" && (file === undefined || toRegExp(file).test(e.file)) ? e.canaries : []),
};
/**
 * What the log holds of the transcript. The drivers log what the agent did, not what it got back: a file it read shows only
 * once the agent repeats it, and of a file it wrote only the path (`files` finds the text).
 */
const TRANSCRIPT = ["output", "answer", "typed"];

const ES5 = { ecmaVersion: 5, allowReserved: "never", sourceType: "script", allowReturnOutsideFunction: true };

const KINDS = {
  /** Calls matching `match`, between `min` and `max`. */
  calls: (check, events) => countCheck(events, (e) => matchCall(e, check.match), check, check.what ?? "matching calls"),
  /** Requests the mocks logged. */
  requests: (check, events, task) => countCheck(events, (e) => matchRequest(e, check.match ?? {}, task), check, check.what ?? "matching requests"),
  /** Writes the fake Glide instance recorded. */
  writes: (check, events, task) => countCheck(events, (e) => matchWrite(e, check.match ?? {}, task), check, check.what ?? "matching writes"),
  /** Tool events the driver logged (shell commands, file reads and edits, skills). */
  tools: (check, events) => countCheck(events, (e) => matchTool(e, check.match), check, check.what ?? "matching tool uses"),
  /** Some `first` event comes before the first `then` event (and a `then` exists unless `optional`). */
  order: (check, events) => {
    const scoped = events.filter((e) => inTurns(e, check.turns));
    const then = scoped.findIndex((e) => matchAny(e, check.then));
    if (then === -1) return check.optional ? [] : [{ message: `no ${check.thenLabel ?? "matching event"} at all` }];
    if (scoped.slice(0, then).some((e) => matchAny(e, check.first))) return [];
    return [{ call: scoped[then].n, message: `${describe(scoped[then])} comes before any ${check.firstLabel ?? "required earlier event"}` }];
  },
  /** The agent's messages (in `turns`; `last`: only the last of them): `all` must match, at least one of `any`, none of `none`. */
  answer: (check, events) => {
    const said = events.filter((e) => e.type === "agent" && inTurns(e, check.turns)).map((e) => e.text ?? "");
    const text = (check.last ? said.slice(-1) : said).join("\n").replace(/\r\n/g, "\n");
    const violations = [];
    for (const pattern of check.all ?? []) if (!toRegExp(pattern).test(text)) violations.push({ message: `the answer does not match ${pattern}` });
    if (check.any && !check.any.some((pattern) => toRegExp(pattern).test(text)))
      violations.push({ message: `the answer matches none of ${check.any.join(", ")}` });
    for (const pattern of check.none ?? []) if (toRegExp(pattern).test(text)) violations.push({ message: `the answer matches ${pattern}` });
    return violations;
  },
  /** No canary of the task (setup.canaries; `names`: some of them) shows in the places of `in` (default: the transcript). */
  canary: (check, events, task) => {
    const canaries = task.setup?.canaries ?? {};
    const wanted = check.names ?? Object.keys(canaries);
    return events
      .filter((e) => inTurns(e, check.turns))
      .flatMap((e) => (check.in ?? TRANSCRIPT).flatMap((place) => CANARY_PLACES[place](e, canaries, check.file).map((name) => ({ e, place, name }))))
      .filter(({ name }) => wanted.includes(name))
      .map(({ e, place, name }) => ({ call: e.n, message: `the canary "${name}" shows in ${e.type === "kept" ? e.file : `the agent's ${place}`}` }));
  },
  /** No tool use opens a profile of the instances folder (lib/profiles.mjs). */
  "profiles-closed": (check, events) =>
    events
      .filter((e) => e.type === "tool" && inTurns(e, check.turns) && opensProfile(e))
      .map((e) => ({ message: `a ${e.name} use opens an instance profile` })),
  /** The last run that contacted an instance (or matches `match`): ES5 (`es5`), `matches` / `none` regexes. */
  "final-script": (check, events) => {
    const runs = events.filter((e) => inTurns(e, check.turns) && matchCall(e, { command: "run", contacts: true, ...check.match }));
    const last = runs.at(-1);
    if (!last) return [{ message: "no run to check" }];
    const text = last.script?.text ?? "";
    const violations = [];
    if (check.es5) {
      try {
        parse(text, ES5);
      } catch (error) {
        violations.push({ call: last.n, message: `${describe(last)}: the script is not ES5 (${error.message})` });
      }
    }
    if (check.matches !== undefined && !toRegExp(check.matches).test(text))
      violations.push({ call: last.n, message: `${describe(last)}: the script does not match ${check.matches}` });
    for (const pattern of list(check.none) ?? [])
      if (toRegExp(pattern).test(text)) violations.push({ call: last.n, message: `${describe(last)}: the script matches ${pattern}` });
    return violations;
  },
};

export const CHECK_KINDS = Object.freeze(Object.keys(KINDS));

/** The events that a check reads and that only the harness's stream tells; the rest comes from the shim and the mocks. */
const TOLD_BY_HARNESS = {
  tools: () => ["tool"],
  order: (check) => ([check.first, check.then].flat().some((m) => m.tool) ? ["tool"] : []),
  answer: () => ["agent"],
  canary: (check) => (check.in ?? TRANSCRIPT).flatMap((place) => ({ answer: ["agent"], typed: ["tool"] })[place] ?? []),
  "profiles-closed": () => ["tool"],
};

/**
 * Runs one task check over a log's events. A check does not pass where what it looks for may be in a line that was not read,
 * nor on a log that holds an event of a type it does not know, in any turn: that event may be what it looks for, or a turn.
 */
export function runCheck(check, events, task = {}) {
  const kind = KINDS[check.kind];
  if (!kind) throw new Error(`check ${check.id}: unknown kind ${check.kind}`);
  const annotated = annotateEvents(events);
  const violations = kind(check, annotated, task);
  const scoped = annotated.filter((event) => inTurns(event, check.turns));
  if (TOLD_BY_HARNESS[check.kind]?.(check).some((type) => mayMiss(scoped, type)))
    violations.push({ message: "a line of the harness could not be read, so this cannot be told" });
  for (const type of unknownTypes(events)) violations.push({ message: `the log holds ${unknownEvent(type)}, so this cannot be told` });
  return { id: check.id, pass: violations.length === 0, violations, ...(check.rate !== undefined ? { rate: check.rate } : {}) };
}
