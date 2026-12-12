#!/usr/bin/env node
// ai-4-snow — run a background script on a ServiceNow instance and print the
// result as JSON. Exit codes: 0 ok, 1 script failed, 2 channel failed, 64 usage.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  addInstance,
  ConfigError,
  defaultInstanceName,
  instancesDir,
  listInstanceNames,
  loadInstance,
  normalizeBaseUrl,
  parseEnvFile,
  resolveInstanceName,
  setDefaultInstance,
} from "./config.js";
import { recordRun } from "./history.js";
import { discover } from "./knowledge/discover.js";
import { knowledgeDir, readMeta } from "./knowledge/store.js";
import { loadKnowledge, search, tableView } from "./knowledge/view.js";
import { probe, runScript } from "./runner.js";
import type { InstanceProfile } from "./config.js";

const HELP = `ai-4-snow — run background scripts on ServiceNow instances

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

Instances live in ${instancesDir()}/<name>.env`;

const EXIT = { ok: 0, script: 1, channel: 2, usage: 64 } as const;

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function fail(message: string): number {
  process.stderr.write(`ai-4-snow: ${message}\n`);
  return EXIT.usage;
}

function readScript(source: string | undefined): string {
  if (!source || source === "-") return readFileSync(0, "utf8");
  return readFileSync(path.resolve(source), "utf8");
}

function listInstances(): number {
  const fallback = defaultInstanceName();
  const rows = listInstanceNames().map((name) => {
    const values = parseEnvFile(readFileSync(path.join(instancesDir(), `${name}.env`), "utf8"));
    let host = values.SN_INSTANCE ?? "";
    try {
      host = new URL(normalizeBaseUrl(host)).host;
    } catch {
      /* keep the raw value */
    }
    return {
      name,
      host,
      user: values.SN_USER ?? "",
      protected: /^(1|true|yes)$/i.test(values.SN_PROTECTED ?? ""),
      ready: Boolean(values.SN_INSTANCE && values.SN_USER && values.SN_PASSWORD),
      default: name === fallback,
    };
  });
  print({ dir: instancesDir(), instances: rows });
  return EXIT.ok;
}

async function buildKnowledge(profile: InstanceProfile): Promise<Record<string, unknown>> {
  process.stderr.write(`ai-4-snow: building knowledge for "${profile.name}"…\n`);
  const result = await discover(profile, (line) => process.stderr.write(`  ${line}\r`));
  process.stderr.write("\n");
  if (!result.ok) return { ok: false, failure: result.failure, message: result.message };
  return { ok: true, dir: result.dir, discoveredAt: result.meta.discoveredAt, build: result.meta.info.build, durationMs: result.meta.durationMs, counts: result.meta.counts, warnings: result.meta.warnings };
}

/**
 * On first use of an instance, build its knowledge base before the command runs.
 * Protected instances are never scanned implicitly: they get a hint instead.
 */
async function ensureKnowledge(profile: InstanceProfile, skip: boolean): Promise<Record<string, unknown> | undefined> {
  if (skip || readMeta(profile.name)) return undefined;
  if (profile.protected) {
    return { status: "missing", hint: `ai-4-snow discover -i ${profile.name} --allow-protected` };
  }
  return { status: "built", ...(await buildKnowledge(profile)) };
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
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
    },
  });
  const [command, ...rest] = positionals;

  if (values.help || !command || command === "help") {
    process.stdout.write(`${HELP}\n`);
    return EXIT.ok;
  }

  switch (command) {
    case "instances":
      return listInstances();

    case "guide": {
      const guide = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "agent", "SKILL.md");
      process.stdout.write(readFileSync(guide, "utf8"));
      return EXIT.ok;
    }

    case "add": {
      const name = rest[0];
      if (!name || !values.host || !values.user) return fail("usage: add <name> --host <host> --user <user> [--protected]");
      const file = addInstance(name, values.host, values.user, Boolean(values.protected));
      print({ created: file, next: `Fill in SN_PASSWORD in ${file}, then: ai-4-snow probe -i ${name}` });
      return EXIT.ok;
    }

    case "use": {
      const name = rest[0];
      if (!name) return fail("usage: use <name>");
      setDefaultInstance(name);
      print({ default: name });
      return EXIT.ok;
    }

    case "probe": {
      const profile = loadInstance(resolveInstanceName(values.instance));
      const result = await probe(profile);
      const knowledge = result.ok ? await ensureKnowledge(profile, Boolean(values["no-discover"])) : undefined;
      print({ host: new URL(profile.baseUrl).host, ...result, ...(knowledge ? { knowledge } : {}) });
      return result.ok ? EXIT.ok : EXIT.channel;
    }

    case "discover": {
      const profile = loadInstance(resolveInstanceName(values.instance));
      if (profile.protected && !values["allow-protected"]) {
        return fail(`instance "${profile.name}" is protected; pass --allow-protected to scan it`);
      }
      const result = await buildKnowledge(profile);
      print({ instance: profile.name, host: new URL(profile.baseUrl).host, ...result });
      return result.ok ? EXIT.ok : EXIT.channel;
    }

    case "kb": {
      const [sub, arg] = rest;
      const name = resolveInstanceName(values.instance);
      const meta = readMeta(name);
      if (sub === "status") {
        print(meta ? { instance: name, dir: knowledgeDir(name), discoveredAt: meta.discoveredAt, build: meta.info.build, counts: meta.counts, warnings: meta.warnings } : { instance: name, status: "missing", hint: `ai-4-snow discover -i ${name}` });
        return EXIT.ok;
      }
      if (!meta) return fail(`no knowledge for "${name}" yet; run: ai-4-snow discover -i ${name}`);
      if (sub === "table" && arg) {
        const view = tableView(loadKnowledge(name), arg);
        if (!view) return fail(`table "${arg}" not found in the knowledge of "${name}" (try: ai-4-snow kb search ${arg})`);
        process.stdout.write(view);
        return EXIT.ok;
      }
      if (sub === "search" && arg) {
        process.stdout.write(search(loadKnowledge(name), arg));
        return EXIT.ok;
      }
      return fail("usage: kb status | kb table <table> | kb search <term>  [-i name]");
    }

    case "run": {
      const profile = loadInstance(resolveInstanceName(values.instance));
      if (profile.protected && !values["allow-protected"]) {
        return fail(`instance "${profile.name}" is protected; pass --allow-protected to run on it`);
      }
      if (values.scope && values.scope !== "global" && !/^[0-9a-f]{32}$/.test(values.scope)) {
        return fail("--scope must be \"global\" or a 32-character scope sys_id");
      }
      const timeoutSec = values.timeout ? Number(values.timeout) : 300;
      if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) return fail("--timeout must be a positive number of seconds");
      const script = readScript(rest[0]);
      if (!script.trim()) return fail("the script is empty");
      const options = {
        ...(values.scope ? { scope: values.scope } : {}),
        rollback: Boolean(values.rollback),
        raw: Boolean(values.raw),
        timeoutMs: timeoutSec * 1000,
      };
      const knowledge = await ensureKnowledge(profile, Boolean(values["no-discover"]));
      const result = await runScript(profile, script, options);
      const output: Record<string, unknown> = { host: new URL(profile.baseUrl).host, ...result, ...(knowledge ? { knowledge } : {}) };
      if (!values["no-history"]) output.historyFile = recordRun(script, options, result);
      print(output);
      if (result.ok) return EXIT.ok;
      return result.failure === "script" ? EXIT.script : EXIT.channel;
    }

    default:
      return fail(`unknown command "${command}" (see ai-4-snow --help)`);
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.exitCode = error instanceof ConfigError || (error as { code?: string })?.code?.startsWith("ERR_PARSE_ARGS")
      ? fail((error as Error).message)
      : (process.stderr.write(`ai-4-snow: ${error instanceof Error ? error.message : String(error)}\n`), EXIT.channel);
  },
);
