import { storyCliContext } from "../cli/story-context.js";
import { resolveInstanceName } from "../config.js";
import { maxStdout } from "../flags/out.js";
import { historyOptions } from "../flags/write-ahead.js";
import { CliError, EXIT, InputError, UsageError } from "../errors.js";
import { HistoryBusyError, purgeHistory, readHistory } from "../history.js";
import { maskShown } from "../history-view.js";
import { expired, OBJECT_NAME, readObject } from "../store/cas.js";
import { maskedRun, partsOf } from "../store/spill.js";
import { fitHistory, render, type HistoryListOutput, type HistoryPartOutput, type HistoryShowOutput, type Output, type RunOutput } from "../output.js";
import { MASK_VERSION } from "../mask/index.js";
import { looksLikeInstructions, markUntrusted, tripped } from "../untrusted.js";
import { HISTORY_LIST_MAX } from "../cli/options.js";
import { print, type Context, type Handler } from "../cli/context.js";
import { spillKeyOf, sweepSpillObjects } from "../cli/journal.js";
import { outProfileOf } from "../cli/target.js";

/** A purge that met the journal's lock (FIX-076): exit 2 `busy`, with every entry still there. */
function purgeBusy(instance: string, { pid, startedAt }: HistoryBusyError): CliError {
  const why =
    pid === undefined
      ? "another ai-4-snow process holds its journal's lock, or the purge lost it"
      : `another ai-4-snow process (pid ${pid}${startedAt ? `, since ${startedAt}` : ""}) holds its journal's lock`;
  return new CliError(
    `no history entry of "${instance}" was removed: ${why}`,
    EXIT.notRun,
    "busy",
    pid === undefined ? "run the purge again" : "run the purge again once that process ends",
    {
      instance,
      ...(startedAt ? { startedAt } : {}),
    },
  );
}

/**
 * B-239: `history show` or `list`, masked by the current rules whatever masking wrote the line
 * (FIX-119), marked untrusted and cut to the stdout budget as `render` prints it. The tripwire scans
 * the whole masked entry and what is printed of it, so neither a cut-off nor a cut-made instruction
 * goes unflagged; its warning counts against the budget.
 */
function printHistory<T extends HistoryShowOutput | HistoryListOutput>(ctx: Context, read: T, field: "entry" | "entries", budget: number): void {
  // Masked before the cut, so no cut leaves half of a secret that only its whole form shows as one.
  const document: T = { ...read, [field]: maskShown((read as unknown as Record<string, unknown>)[field]) };
  const whole = looksLikeInstructions((document as unknown as Record<string, unknown>)[field]);
  const marked = (shown: T): T => {
    const out = markUntrusted({ ...shown, ...(shown.warnings ? { warnings: [...shown.warnings] } : {}) }, [field]);
    if (whole && !out.warnings?.includes(tripped(field))) out.warnings = [...(out.warnings ?? []), tripped(field)];
    return out;
  };
  const options = { pretty: ctx.values.pretty, verbose: ctx.values.verbose, ascii: ctx.values.ascii };
  const fitted = fitHistory(document, field, budget, (shown) => Buffer.byteLength(render(marked(shown), options)));
  print(ctx, marked(fitted));
}

/**
 * B-242: `history show <object> --part <n>`: one part of a spill object, within the stdout budget. An object that is gone
 * (expired by its class, or purged) or not the store's own is an input error, the same for both. An object masked under an
 * older engine is masked again before it is shown; what it holds is marked untrusted and scanned by the tripwire.
 */
function historyPart(ctx: Context, name: string, object: string, budget: number): number {
  const wanted = ctx.values.part === undefined ? 1 : Number(ctx.values.part);
  if (!Number.isInteger(wanted) || wanted < 1) throw new UsageError("--part takes a part number from 1: history show <object> --part <n>");
  const gone = (): InputError => new InputError(`no spill object "${object}" for "${name}": it expired or was removed`, `ai-4-snow history list -i ${name}`);
  const key = spillKeyOf(ctx, name);
  if (!key) throw gone();
  const found = readObject(ctx.home, name, "spill", object, key);
  if (found === "absent" || found === "invalid") throw gone();
  const maxAgeMs = outProfileOf(ctx, name).policy.sinks.spill.maxAgeMs;
  if (expired(found.createdAt, maxAgeMs, ctx.deps.now())) throw gone();
  const content = (found.maskVersion !== MASK_VERSION ? maskedRun(found.content as RunOutput, "") : found.content) as {
    result?: unknown;
    returned?: boolean;
    logs?: unknown;
  };
  const parts = partsOf(content, budget);
  if (wanted > parts.length) throw new UsageError(`the object has ${parts.length} part${parts.length === 1 ? "" : "s"}: --part 1 to ${parts.length}`);
  const shown: HistoryPartOutput = {
    v: 1,
    command: "history show",
    ok: true,
    instance: name,
    object,
    part: wanted,
    parts: parts.length,
    content: parts[wanted - 1]!,
    untrusted: [],
  };
  const marked = markUntrusted(shown, ["content"]);
  if (looksLikeInstructions(shown.content) && !marked.warnings?.includes(tripped("content")))
    marked.warnings = [...(marked.warnings ?? []), tripped("content")];
  print(ctx, marked);
  return EXIT.ok;
}

/** `history resolve <runId>` (B-921 fills it): its context has the injected story seam, else one whose every method refuses B-930. */
async function historyResolve(ctx: Context, instance: string, runId: string): Promise<number> {
  const [{ resolve }, { NO_STORY_SEAM }] = await Promise.all([import("../history-resolve.js"), import("../story/cli/index.js")]);
  const result = await resolve(
    { ...storyCliContext(ctx), instance, cwd: ctx.deps.cwd?.() ?? process.cwd(), storyId: null, deps: ctx.deps.story ?? NO_STORY_SEAM },
    runId,
  );
  print(ctx, { ...result, command: "history resolve", ok: true, instance } as unknown as Output);
  return EXIT.ok;
}

export const handler: Handler = (ctx) => {
  const [sub, arg] = ctx.args;
  const name = resolveInstanceName(ctx.values.instance, ctx.deps.env);
  if (sub === "resolve" && arg) return historyResolve(ctx, name, arg);
  // B-239: the journal holds instance messages and can be edited by anyone with the data folder: what
  // list and show print is marked untrusted, scanned by the tripwire, and cut to the stdout budget.
  const budget = maxStdout(ctx);
  sweepSpillObjects(ctx, name);
  if (sub === "list" && !arg) {
    const limit = ctx.values.limit === undefined ? 20 : Number(ctx.values.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_LIST_MAX) throw new UsageError(`--limit must be a whole number from 1 to ${HISTORY_LIST_MAX}`);
    const records = readHistory(name, ctx.home, historyOptions(ctx));
    const entries = records
      .slice(-limit)
      .reverse()
      .map(({ started: _s, finished: _f, blocked: _b, class: _c, legacy: _l, ...summary }) => summary);
    const listed: HistoryListOutput = { v: 1, command: "history list", ok: true, instance: name, total: records.length, entries };
    printHistory(ctx, listed, "entries", budget);
    return EXIT.ok;
  }
  if (ctx.values.part !== undefined && !(sub === "show" && arg && OBJECT_NAME.test(arg)))
    throw new UsageError("--part reads a part of a spill object: history show <object> --part <n>");
  if (sub === "show" && arg && OBJECT_NAME.test(arg)) return historyPart(ctx, name, arg, budget);
  if (sub === "show" && arg) {
    const record = readHistory(name, ctx.home, historyOptions(ctx)).find((r) => r.id === arg);
    if (!record) throw new InputError(`no history entry "${arg}" for "${name}"`, `ai-4-snow history list -i ${name}`);
    const shown: HistoryShowOutput = { v: 1, command: "history show", ok: true, instance: name, entry: record };
    printHistory(ctx, shown, "entry", budget);
    return EXIT.ok;
  }
  if (sub === "purge" && !arg) {
    // A human setup command (R-02): never run by an agent.
    if (!ctx.io.stdinIsTTY) throw new UsageError("history purge is for a person at a terminal; it does not run from scripts or agents");
    let before: number | undefined;
    if (ctx.values.before !== undefined) {
      before = Date.parse(ctx.values.before);
      if (Number.isNaN(before)) throw new UsageError(`--before must be a date, e.g. 2026-01-31: "${ctx.values.before}"`);
    }
    let counts: { removed: number; kept: number };
    try {
      counts = purgeHistory(name, ctx.home, before, historyOptions(ctx));
    } catch (error) {
      throw error instanceof HistoryBusyError ? purgeBusy(name, error) : error;
    }
    const { removed, kept } = counts;
    print(ctx, { v: 1, command: "history purge", ok: true, instance: name, removed, kept });
    return EXIT.ok;
  }
  throw new UsageError("usage: history list | history show <id> | history purge [--before <date>] | history resolve <runId>  [-i name]");
};
