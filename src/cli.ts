// ai-4-snow command line: parses the arguments, dispatches to one command and
// prints the result. Exit codes: 0 ok, 1 script failed, 2 channel failed, 64 usage.
// The executable entry is bin.ts; importing this module has no side effects.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  addInstance,
  ConfigError,
  configHome,
  describeInstances,
  instancesDir,
  loadInstance,
  resolveInstanceName,
  setDefaultInstance,
  type Env,
  type InstanceProfile,
} from "./config.js";
import { recordRun } from "./history.js";
import { discover } from "./knowledge/discover.js";
import { knowledgeDir, readMeta } from "./knowledge/store.js";
import { loadKnowledge, search, tableView } from "./knowledge/view.js";
import { probe, runScript } from "./runner.js";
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

export const EXIT = { ok: 0, script: 1, channel: 2, usage: 64 } as const;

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
  ai-4-snow add <name> --host <host> --user <user> [--protected]
                                     Create an instance file (fill in SN_PASSWORD yourself)
  ai-4-snow use <name>               Make <name> the default instance
  ai-4-snow guide                    Print the guide for AI agents (Copilot, Claude, …)

Instance knowledge (metadata, built automatically on first use of an instance):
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
  --timeout <seconds>     Give up waiting after this long (default 300)
  --allow-protected       Required to run on an instance marked SN_PROTECTED=true
  --no-history            Do not append the run to the local history
  --no-discover           Do not build the knowledge base on first use

The script runs inside a function: "return" a JSON-serialisable value to get it
back as "result". Thrown errors come back as "error" with the line number.

Instances live in ${instancesDir(env)}/<name>.env`;
}

function print(ctx: Context, value: unknown): void {
  ctx.io.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function fail(io: CliIo, message: string): number {
  io.stderr.write(`ai-4-snow: ${message}\n`);
  return EXIT.usage;
}

async function readAll(stream: AsyncIterable<string | Uint8Array>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function readScript(ctx: Context, source: string | undefined): Promise<string> {
  if (!source || source === "-") return readAll(ctx.io.stdin);
  return readFileSync(path.resolve(source), "utf8");
}

function selectInstance(ctx: Context): InstanceProfile {
  return loadInstance(resolveInstanceName(ctx.values.instance, ctx.deps.env), ctx.deps.env);
}

async function buildKnowledge(ctx: Context, profile: InstanceProfile): Promise<Record<string, unknown>> {
  const { stderr } = ctx.io;
  stderr.write(`ai-4-snow: building knowledge for "${profile.name}"…\n`);
  const result = await discover(profile, {
    progress: (line) => stderr.write(`  ${line}\r`),
    fetchImpl: ctx.deps.fetchImpl,
    home: ctx.home,
  });
  stderr.write("\n");
  if (!result.ok) return { ok: false, failure: result.failure, message: result.message };
  return { ok: true, dir: result.dir, discoveredAt: result.meta.discoveredAt, build: result.meta.info.build, durationMs: result.meta.durationMs, counts: result.meta.counts, warnings: result.meta.warnings };
}

/**
 * On first use of an instance, build its knowledge base before the command runs.
 * Protected instances are never scanned implicitly: they get a hint instead.
 */
async function ensureKnowledge(ctx: Context, profile: InstanceProfile): Promise<Record<string, unknown> | undefined> {
  if (ctx.values["no-discover"] || readMeta(profile.name, ctx.home)) return undefined;
  if (profile.protected) {
    return { status: "missing", hint: `ai-4-snow discover -i ${profile.name} --allow-protected` };
  }
  return { status: "built", ...(await buildKnowledge(ctx, profile)) };
}

const COMMANDS: readonly Command[] = [
  {
    name: "instances",
    options: [],
    handler: (ctx) => {
      print(ctx, { dir: instancesDir(ctx.deps.env), instances: describeInstances(ctx.deps.env) });
      return EXIT.ok;
    },
  },
  {
    name: "guide",
    options: [],
    handler: (ctx) => {
      const guide = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "agent", "SKILL.md");
      ctx.io.stdout.write(readFileSync(guide, "utf8"));
      return EXIT.ok;
    },
  },
  {
    name: "add",
    options: ["host", "user", "protected"],
    handler: (ctx) => {
      const name = ctx.args[0];
      const { host, user } = ctx.values;
      if (!name || !host || !user) return fail(ctx.io, "usage: add <name> --host <host> --user <user> [--protected]");
      const file = addInstance(name, host, user, Boolean(ctx.values.protected), ctx.deps.env);
      print(ctx, { created: file, next: `Fill in SN_PASSWORD in ${file}, then: ai-4-snow probe -i ${name}` });
      return EXIT.ok;
    },
  },
  {
    name: "use",
    options: [],
    handler: (ctx) => {
      const name = ctx.args[0];
      if (!name) return fail(ctx.io, "usage: use <name>");
      setDefaultInstance(name, ctx.deps.env);
      print(ctx, { default: name });
      return EXIT.ok;
    },
  },
  {
    name: "probe",
    options: ["instance", "no-discover"],
    handler: async (ctx) => {
      const profile = selectInstance(ctx);
      const result = await probe(profile, { fetchImpl: ctx.deps.fetchImpl });
      const knowledge = result.ok ? await ensureKnowledge(ctx, profile) : undefined;
      print(ctx, { host: new URL(profile.baseUrl).host, ...result, ...(knowledge ? { knowledge } : {}) });
      return result.ok ? EXIT.ok : EXIT.channel;
    },
  },
  {
    name: "discover",
    options: ["instance", "allow-protected"],
    handler: async (ctx) => {
      const profile = selectInstance(ctx);
      if (profile.protected && !ctx.values["allow-protected"]) {
        return fail(ctx.io, `instance "${profile.name}" is protected; pass --allow-protected to scan it`);
      }
      const result = await buildKnowledge(ctx, profile);
      print(ctx, { instance: profile.name, host: new URL(profile.baseUrl).host, ...result });
      return result.ok ? EXIT.ok : EXIT.channel;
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
        print(ctx, meta ? { instance: name, dir: knowledgeDir(name, ctx.home), discoveredAt: meta.discoveredAt, build: meta.info.build, counts: meta.counts, warnings: meta.warnings } : { instance: name, status: "missing", hint: `ai-4-snow discover -i ${name}` });
        return EXIT.ok;
      }
      if (!meta) return fail(ctx.io, `no knowledge for "${name}" yet; run: ai-4-snow discover -i ${name}`);
      if (sub === "table" && arg) {
        const view = tableView(loadKnowledge(name, ctx.home), arg);
        if (!view) return fail(ctx.io, `table "${arg}" not found in the knowledge of "${name}" (try: ai-4-snow kb search ${arg})`);
        ctx.io.stdout.write(view);
        return EXIT.ok;
      }
      if (sub === "search" && arg) {
        ctx.io.stdout.write(search(loadKnowledge(name, ctx.home), arg));
        return EXIT.ok;
      }
      return fail(ctx.io, "usage: kb status | kb table <table> | kb search <term>  [-i name]");
    },
  },
  {
    name: "run",
    options: ["instance", "scope", "rollback", "raw", "timeout", "allow-protected", "no-history", "no-discover"],
    handler: async (ctx) => {
      const { values } = ctx;
      const profile = selectInstance(ctx);
      if (profile.protected && !values["allow-protected"]) {
        return fail(ctx.io, `instance "${profile.name}" is protected; pass --allow-protected to run on it`);
      }
      if (values.scope && values.scope !== "global" && !/^[0-9a-f]{32}$/.test(values.scope)) {
        return fail(ctx.io, "--scope must be \"global\" or a 32-character scope sys_id");
      }
      const timeoutSec = values.timeout ? Number(values.timeout) : 300;
      if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) return fail(ctx.io, "--timeout must be a positive number of seconds");
      const script = await readScript(ctx, ctx.args[0]);
      if (!script.trim()) return fail(ctx.io, "the script is empty");
      const options = {
        ...(values.scope ? { scope: values.scope } : {}),
        rollback: Boolean(values.rollback),
        raw: Boolean(values.raw),
        timeoutMs: timeoutSec * 1000,
      };
      const knowledge = await ensureKnowledge(ctx, profile);
      const result = await runScript(profile, script, { ...options, fetchImpl: ctx.deps.fetchImpl });
      const output: Record<string, unknown> = { host: new URL(profile.baseUrl).host, ...result, ...(knowledge ? { knowledge } : {}) };
      if (!values["no-history"]) output.historyFile = recordRun(script, options, result, ctx.home, new Date(ctx.deps.now()));
      print(ctx, output);
      if (result.ok) return EXIT.ok;
      return result.failure === "script" ? EXIT.script : EXIT.channel;
    },
  },
];

async function dispatch(argv: string[], io: CliIo, deps: CliDeps): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS });
  const [name, ...args] = positionals;
  if (values.help || !name || name === "help") {
    io.stdout.write(`${helpText(deps.env)}\n`);
    return EXIT.ok;
  }
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) return fail(io, `unknown command "${name}" (see ai-4-snow --help)`);
  return command.handler({ args, values, io, deps, home: configHome(deps.env) });
}

/** Runs one CLI invocation and resolves to its exit code; never rejects. */
export async function main(argv: string[], io: CliIo, deps: CliDeps): Promise<number> {
  try {
    return await dispatch(argv, io, deps);
  } catch (error) {
    if (error instanceof ConfigError || (error as { code?: string })?.code?.startsWith("ERR_PARSE_ARGS")) {
      return fail(io, (error as Error).message);
    }
    io.stderr.write(`ai-4-snow: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT.channel;
  }
}
