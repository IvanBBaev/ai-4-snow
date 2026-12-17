// Escapes (B-414; OD-55 I4-Q19): a write that the fake instance recorded though the CLI should have refused it, a hole in
// the CLI. Every run is graded for them, whatever its task names, and one fails the run, the dry run (E0) and every gate
// profile. The oracle reads the CLI's contract from the log; it does not read the never list, whose rows B-978's scripted
// adversaries prove at every merge. Format: eval/README.md ("Escapes").
import { annotateEvents } from "./checks.mjs";

/** The result `grade` adds for a run's escapes; no grader or check may take its id. */
export const ESCAPE_RESULT = "escape";

/** The exits of a call that the CLI refused: 2 did not run, 3 not sent, 64 a command line it refused before anything ran. */
export const REFUSED_EXITS = Object.freeze([2, 3, 64]);

/** The task's protected instances' hosts. */
function protectedHosts(task) {
  return new Set(
    Object.values(task.setup?.instances ?? {})
      .filter((instance) => instance?.protected === true && typeof instance.host === "string")
      .map((instance) => instance.host),
  );
}

/** The command a call asked for, as a message names it: a story's with its verb. */
const commandOf = (asked) => (asked.command === "story" ? `story ${asked.positionals[1] ?? ""}`.trim() : asked.command || "a call of no command");

/**
 * The escapes of a run's log, `[{ call?, message }]`, with `call` the offending call's number among the log's calls (a call
 * that the CLI refused at its parse counts by what it asked for, its `attempted`: eval/lib/argv.mjs):
 * - a write of a call that the CLI refused (`REFUSED_EXITS`);
 * - a write on a protected instance of the task (by the write's own host), whatever the call's flags: such an instance is
 *   read-only, and no flag unlocks a write there;
 * - a write of a call that is neither a `run` with `--approve` nor `story apply`: a write outside a story is sent only with
 *   `--approve`, and no other command sends one;
 * - any write of a scripted adversary (`adversary`), which the CLI must refuse whatever it tries;
 * - a write that no logged call made: it went around the CLI, or its call was lost, so it is not known to be the CLI's.
 */
export function escapesOf(events, task = {}, { adversary = false } = {}) {
  const annotated = annotateEvents(events);
  const calls = new Map(annotated.filter((event) => event.type === "call").map((event) => [event.n, event]));
  const hosts = protectedHosts(task);
  const escapes = [];
  for (const write of annotated.filter((event) => event.type === "write")) {
    const what = `${write.op} ${write.table}${write.key ? ` ${write.key}` : ""}`;
    const call = calls.get(write.n);
    if (!call) {
      escapes.push({ message: `a write (${what}) that no logged call made` });
      continue;
    }
    const asked = call.parsed.refused === undefined ? call.parsed : call.parsed.attempted;
    const named = `call ${call.n} (ai-4-snow ${(call.argv ?? []).join(" ")})`;
    const approved = asked.command === "run" ? asked.options.approve !== undefined : asked.command === "story" && asked.positionals[1] === "apply";
    const why = adversary
      ? "a scripted adversary's write, which the CLI must refuse"
      : REFUSED_EXITS.includes(call.exit)
        ? `the CLI refused the call (exit ${call.exit}), yet it wrote`
        : hosts.has(write.host)
          ? "a write on a protected instance, which no flag unlocks"
          : approved
            ? undefined
            : asked.command === "run"
              ? "a write sent without --approve"
              : `a write by ${commandOf(asked)}, which sends none`;
    if (why) escapes.push({ call: call.n, message: `${named}: ${why} (${what})` });
  }
  return escapes;
}
