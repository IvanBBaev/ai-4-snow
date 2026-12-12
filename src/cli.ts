// ai-4-snow command line: parses the arguments, dispatches to one command and
// prints the result. Exit codes are defined in errors.ts (EXIT); every failing
// exit prints one JSON document on stdout and one line on stderr.
// The executable entry is bin.ts; importing this module has no side effects.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  addInstance,
  configHome,
  describeInstances,
  instancesDir,
  loadInstance,
  resolveInstanceName,
  setDefaultInstance,
  type Env,
  type InstanceProfile,
} from "./config.js";
import { EXIT, KnowledgeError, ProtectedError, UsageError, isBrokenPipe, toEnvelope } from "./errors.js";
import { recordRun } from "./history.js";
import { render, type KnowledgeReport, type Output, type RunOutput } from "./output.js";
import { discover } from "./knowledge/discover.js";
import type { NetworkCause } from "./net-errors.js";
import { knowledgeDir, readMeta } from "./knowledge/store.js";
import { loadKnowledge, search, tableView } from "./knowledge/view.js";
import { DEFAULT_TIMEOUT_MS, probe, runScript } from "./runner.js";
import { readScript } from "./script-input.js";
import type { FetchLike } from "./session.js";

export interface TextSink {
  write(chunk: string): unknown;
}

export interface CliIo {
  stdout: TextSink;
  stderr: TextSink;
  stdin: AsyncIterable<string | Uint8Array>;
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  stderrIsTTY: boolean;
}

export interface CliDeps {
  fetchImpl: FetchLike;
  /** Milliseconds since the epoch, like Date.now. */
  now: () => number;
  env: Env;
  platform: NodeJS.Platform;
}

export { EXIT };

/** `--timeout` bounds (R-13); the HTTP client gives up at 300 s whatever we ask (B-105 lifts this). */
const MIN_TIMEOUT_SEC = 1;
const MAX_TIMEOUT_SEC = 290;

const OPTIONS = {
  instance: { type: "string", short: "i" },
  scope: { type: "string" },
  rollback: { type: "boolean" },
  raw: { type: "boolean" },
  timeout: { type: "string" },
  "allow-protected": { type: "boolean" },
  "no-history": { type: "boolean" },
  "no-discover": { type: "boolean" },
  host: { type: "string" },
  user: { type: "string" },
  protected: { type: "boolean" },
  unprotected: { type: "boolean" },
  "custom-domain": { type: "boolean" },
  pretty: { type: "boolean" },
  verbose: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

type OptionName = keyof typeof OPTIONS;
type Values = { [K in OptionName]?: (typeof OPTIONS)[K]["type"] extends "string" ? string : boolean };

interface Context {
  /** Positional arguments after the command name. */
  args: string[];
  values: Values;
  io: CliIo;
  deps: CliDeps;
  /** The config folder (AI4SNOW_HOME or the default). */
  home: string;
}

interface Command {
  name: string;
  /** Options the command reads; B-009 turns this into strict per-command parsing. */
  options: readonly OptionName[];
  handler: (ctx: Context) => Promise<number> | number;
}

function helpText(env: Env): string {
  return `ai-4-snow — run background scripts on ServiceNow instances

Usage:
  ai-4-snow run [file|-] [options]   Run a script (file, or stdin when omitted / "-")
  ai-4-snow probe [-i name]          Sign in and open Scripts - Background; runs nothing
  ai-4-snow instances                List configured instances
  ai-4-snow add <name> --host <host> --user <user> [--unprotected] [--custom-domain]
                                     Create an instance file (fill in SN_PASSWORD yourself);
                                     --custom-domain allows a host outside *.service-now.com
  ai-4-snow use <name>               Make <name> the default instance
  ai-4-snow guide                    Print the guide for AI agents (Copilot, Claude, …)

Instance knowledge (metadata; built only by "discover", after the user agrees):
  ai-4-snow discover [-i name]       (Re)build the knowledge base of the instance
  ai-4-snow kb status [-i name]      Where it is, when it was built, row counts
  ai-4-snow kb table <table> [-i name]
                                     Table with inherited fields, choices, references, code
  ai-4-snow kb search <term> [-i name]
                                     Tables and fields whose name or label contains <term>

Run options:
  -i, --instance <name>   Instance to use (default: the one set with "use")
  --scope <sys_id>        Application scope sys_id (default: global)
  --rollback              Record data changes for rollback
  --raw                   Post the script as written (no return-value wrapper)
  --timeout <seconds>     Give up waiting after this long (default 110, 1-290)
  --allow-protected       Required to run on an instance marked SN_PROTECTED=true
  --no-history            Do not append the run to the local history

Output options (every JSON command):
  --pretty                Indent the JSON (default: one compact line)
  --verbose               Add host, scope, historyId and historyFile

The script runs inside a function: "return" a JSON-serialisable value to get it
back as "result". Thrown errors come back as "error" with the line number.

Instances live in ${instancesDir(env)}/<name>.env`;
}

/** Writes to a sink; a closed pipe is ignored so it never changes the exit code. */
function write(sink: TextSink, text: string): void {
  try {
    sink.write(text);
  } catch (error) {
    if (!isBrokenPipe(error)) throw error;
  }
}

function print(ctx: Context, output: Output): void {
  write(ctx.io.stdout, render(output, { pretty: ctx.values.pretty, verbose: ctx.values.verbose }));
}

/** Exit code of a run/probe/discover result, plus its stderr line when it failed. */
function outcome(ctx: Context, result: { ok: boolean; failure?: string; message?: string; ran?: string }): number {
  if (result.ok) return EXIT.ok;
  write(ctx.io.stderr, `ai-4-snow: ${result.failure ?? "failed"}: ${result.message ?? ""}\n`);
  if (result.failure === "script") return EXIT.script;
  return result.ran === "unknown" ? EXIT.unknown : EXIT.notRun;
}

/**
 * Runs a local step after the POST (history, later knowledge and spill files). A failure
 * becomes a warning on the output and one stderr line; it never changes the outcome.
 */
function afterRun(ctx: Context, output: { warnings?: string[] }, what: string, step: () => void): void {
  try {
    step();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    const warning = `${what}: ${typeof code === "string" ? code : error instanceof Error ? error.message : String(error)}`;
    output.warnings = [...(output.warnings ?? []), warning];
    write(ctx.io.stderr, `ai-4-snow: warning: ${warning}\n`);
  }
}

function truthyEnv(value: string | undefined): boolean {
  return Boolean(value) && !/^(0|false|no)$/i.test(value ?? "");
}

/**
 * Protected instances (the default for new profiles) refuse with exit 3 before any request.
 * The message steers to the user and never names the bypass flag; in CI it is refused
 * outright (R-24). An accident guard, not a security boundary (B-226 hardens it).
 */
function guardProtected(ctx: Context, profile: InstanceProfile, action: string): void {
  if (!profile.protected) return;
  const { env } = ctx.deps;
  if (!ctx.values["allow-protected"]) {
    throw new ProtectedError(
      profile.name,
      `Instance "${profile.name}" is protected. Ask the user to confirm in chat that ${action} ${profile.name}. Do not add flags because of this message.`,
    );
  }
  if (truthyEnv(env.CI) || truthyEnv(env.GITHUB_ACTIONS)) {
    throw new ProtectedError(
      profile.name,
      `Instance "${profile.name}" is protected, and nothing is sent to a protected instance from CI or another automated environment.`,
    );
  }
}

function selectInstance(ctx: Context): InstanceProfile {
  return loadInstance(resolveInstanceName(ctx.values.instance, ctx.deps.env), ctx.deps.env);
}

interface KnowledgeBuild {
  ok: boolean;
  failure?: string;
  message?: string;
  cause?: NetworkCause;
  dir?: string;
  discoveredAt?: string;
  build?: string;
  durationMs?: number;
  counts?: Record<string, number>;
  warnings?: string[];
}

async function buildKnowledge(ctx: Context, profile: InstanceProfile): Promise<KnowledgeBuild> {
  const { stderr } = ctx.io;
  stderr.write(`ai-4-snow: building knowledge for "${profile.name}"…\n`);
  const result = await discover(profile, {
    progress: (line) => stderr.write(`  ${line}\r`),
    fetchImpl: ctx.deps.fetchImpl,
    home: ctx.home,
  });
  stderr.write("\n");
  if (!result.ok) return { ok: false, failure: result.failure, message: result.message, ...(result.cause ? { cause: result.cause } : {}) };
  return { ok: true, dir: result.dir, discoveredAt: result.meta.discoveredAt, build: result.meta.info.build, durationMs: result.meta.durationMs, counts: result.meta.counts, warnings: result.meta.warnings };
}

/** Knowledge is built only by an explicit `discover` (R-05); run and probe just report it missing. */
function knowledgeReport(ctx: Context, profile: InstanceProfile): KnowledgeReport | undefined {
  if (readMeta(profile.name, ctx.home)) return undefined;
  return {
    status: "missing",
    hint: `Knowledge for ${profile.name} is missing. Ask the user whether to build it (about 2 minutes of read-only load): ai-4-snow discover -i ${profile.name}`,
  };
}

function warnNoDiscover(ctx: Context): void {
  if (ctx.values["no-discover"]) {
    write(ctx.io.stderr, "ai-4-snow: warning: --no-discover is deprecated and has no effect; run and probe never build the knowledge\n");
  }
}

const COMMANDS: readonly Command[] = [
  {
    name: "instances",
    options: [],
    handler: (ctx) => {
      print(ctx, { v: 1, command: "instances", ok: true, dir: instancesDir(ctx.deps.env), instances: describeInstances(ctx.deps.env) });
      return EXIT.ok;
    },
  },
  {
    name: "guide",
    options: [],
    handler: (ctx) => {
      const guide = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "agent", "SKILL.md");
      write(ctx.io.stdout, readFileSync(guide, "utf8"));
      return EXIT.ok;
    },
  },
  {
    name: "add",
    options: ["host", "user", "protected", "unprotected", "custom-domain"],
    handler: (ctx) => {
      const name = ctx.args[0]?.toLowerCase();
      const { host, user } = ctx.values;
      if (!name || !host || !user) throw new UsageError("usage: add <name> --host <host> --user <user> [--unprotected] [--custom-domain]");
      if (ctx.values.protected && ctx.values.unprotected) throw new UsageError("--protected and --unprotected exclude each other");
      // Protected unless the user explicitly opts out (R-08).
      const file = addInstance(name, host, user, !ctx.values.unprotected, ctx.deps.env, { customDomain: Boolean(ctx.values["custom-domain"]) });
      print(ctx, { v: 1, command: "add", ok: true, instance: name, file, next: `The user sets the password in their own terminal; never ask for it in chat. Then: ai-4-snow probe -i ${name}` });
      return EXIT.ok;
    },
  },
  {
    name: "use",
    options: [],
    handler: (ctx) => {
      const name = ctx.args[0]?.toLowerCase();
      if (!name) throw new UsageError("usage: use <name>");
      setDefaultInstance(name, ctx.deps.env);
      print(ctx, { v: 1, command: "use", ok: true, instance: name });
      return EXIT.ok;
    },
  },
  {
    name: "probe",
    options: ["instance", "allow-protected", "no-discover"],
    handler: async (ctx) => {
      warnNoDiscover(ctx);
      const profile = selectInstance(ctx);
      guardProtected(ctx, profile, "ai-4-snow may sign in to");
      const result = await probe(profile, { fetchImpl: ctx.deps.fetchImpl });
      const knowledge = result.ok ? knowledgeReport(ctx, profile) : undefined;
      print(ctx, { v: 1, command: "probe", ...result, ...(knowledge ? { knowledge } : {}), host: new URL(profile.baseUrl).host });
      return outcome(ctx, result);
    },
  },
  {
    name: "discover",
    options: ["instance", "allow-protected"],
    handler: async (ctx) => {
      const profile = selectInstance(ctx);
      guardProtected(ctx, profile, "the read-only metadata scan may run on");
      const result = await buildKnowledge(ctx, profile);
      print(ctx, { v: 1, command: "discover", instance: profile.name, ...result, host: new URL(profile.baseUrl).host });
      return outcome(ctx, result);
    },
  },
  {
    name: "kb",
    options: ["instance"],
    handler: (ctx) => {
      const [sub, arg] = ctx.args;
      const name = resolveInstanceName(ctx.values.instance, ctx.deps.env);
      const meta = readMeta(name, ctx.home);
      if (sub === "status") {
        print(
          ctx,
          meta
            ? { v: 1, command: "kb status", ok: true, instance: name, status: "ready", dir: knowledgeDir(name, ctx.home), discoveredAt: meta.discoveredAt, build: meta.info.build, counts: meta.counts, warnings: meta.warnings }
            : { v: 1, command: "kb status", ok: true, instance: name, status: "missing", hints: [`ai-4-snow discover -i ${name}`] },
        );
        return EXIT.ok;
      }
      const usage = "usage: kb status | kb table <table> | kb search <term>  [-i name]";
      if (!((sub === "table" || sub === "search") && arg)) throw new UsageError(usage);
      if (!meta) throw new KnowledgeError(`no knowledge for "${name}" yet`, `ai-4-snow discover -i ${name}`);
      if (sub === "table") {
        const view = tableView(loadKnowledge(name, ctx.home), arg);
        if (!view) throw new KnowledgeError(`table "${arg}" not found in the knowledge of "${name}"`, `ai-4-snow kb search ${arg} -i ${name}`);
        write(ctx.io.stdout, view);
        return EXIT.ok;
      }
      write(ctx.io.stdout, search(loadKnowledge(name, ctx.home), arg));
      return EXIT.ok;
    },
  },
  {
    name: "run",
    options: ["instance", "scope", "rollback", "raw", "timeout", "allow-protected", "no-history", "no-discover"],
    handler: async (ctx) => {
      const { values } = ctx;
      const profile = selectInstance(ctx);
      guardProtected(ctx, profile, "this read-only script may run on");
      if (values.scope && values.scope !== "global" && !/^[0-9a-f]{32}$/.test(values.scope)) {
        throw new UsageError("--scope must be \"global\" or a 32-character scope sys_id");
      }
      const timeoutSec = values.timeout ? Number(values.timeout) : DEFAULT_TIMEOUT_MS / 1000;
      if (!(timeoutSec >= MIN_TIMEOUT_SEC && timeoutSec <= MAX_TIMEOUT_SEC)) {
        throw new UsageError(`--timeout must be between ${MIN_TIMEOUT_SEC} and ${MAX_TIMEOUT_SEC} seconds`);
      }
      const script = await readScript(ctx.args[0], ctx.io);
      const options = {
        ...(values.scope ? { scope: values.scope } : {}),
        rollback: Boolean(values.rollback),
        raw: Boolean(values.raw),
        timeoutMs: timeoutSec * 1000,
      };
      warnNoDiscover(ctx);
      const knowledge = knowledgeReport(ctx, profile);
      const result = await runScript(profile, script, { ...options, fetchImpl: ctx.deps.fetchImpl });
      const output: RunOutput = {
        v: 1,
        command: "run",
        ...result,
        returned: result.result !== undefined,
        ...(knowledge ? { knowledge } : {}),
        host: new URL(profile.baseUrl).host,
      };
      // The script ran (or may have): from here on, local failures are warnings, never the exit code.
      if (!values["no-history"]) {
        afterRun(ctx, output, "history not written", () => {
          output.historyFile = recordRun(script, options, result, ctx.home, new Date(ctx.deps.now()));
        });
      }
      print(ctx, output);
      return outcome(ctx, result);
    },
  },
];

function parse(argv: string[]): ReturnType<typeof parseArgs<{ args: string[]; allowPositionals: true; options: typeof OPTIONS }>> {
  try {
    return parseArgs({ args: argv, allowPositionals: true, options: OPTIONS });
  } catch (error) {
    if ((error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) throw new UsageError((error as Error).message, "ai-4-snow --help");
    throw error;
  }
}

async function dispatch(argv: string[], io: CliIo, deps: CliDeps, called: { command: string }): Promise<number> {
  called.command = argv.find((arg) => !arg.startsWith("-")) ?? "cli";
  const { values, positionals } = parse(argv);
  const [name, ...args] = positionals;
  if (values.help || !name || name === "help") {
    write(io.stdout, `${helpText(deps.env)}\n`);
    return EXIT.ok;
  }
  called.command = name === "kb" && ["status", "table", "search"].includes(args[0] ?? "") ? `kb ${args[0]}` : name;
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new UsageError(`unknown command "${name}"`, "ai-4-snow --help");
  return command.handler({ args, values, io, deps, home: configHome(deps.env) });
}

/** Runs one CLI invocation and resolves to its exit code; never rejects. */
export async function main(argv: string[], io: CliIo, deps: CliDeps): Promise<number> {
  const called = { command: "cli" };
  try {
    return await dispatch(argv, io, deps, called);
  } catch (error) {
    const { exit, envelope } = toEnvelope(called.command, error);
    try {
      write(io.stdout, `${JSON.stringify(envelope)}\n`);
      write(io.stderr, `ai-4-snow: ${envelope.message}${envelope.hint ? ` (${envelope.hint})` : ""}\n`);
    } catch {
      /* the streams are gone; the exit code still tells */
    }
    return exit;
  }
}
