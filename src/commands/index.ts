// The command registry: one row per command, in the order `--help` lists them. A row holds what parsing and help need, what the
// command touches (`requests`, `reads`) and how its module is loaded; the handler itself is in src/commands/<name>.ts, loaded
// only when the command runs. A new command is its module and one row here.
import { AGENT_TARGETS } from "../agent-install.js";
import { RECIPE_AGENTS } from "../agent-recipe.js";
import { ADD_USAGE, CLASS_USAGE } from "../flags/add.js";
import { UNRESOLVED_HELP } from "../flags/timeout.js";
import { DIAGRAM_FLAGS } from "../knowledge/pages/diagram-views.js";
import type { OptionName } from "../cli/options.js";
import { KB_SUBCOMMANDS, KB_USAGE } from "../cli/kb-usage.js";
import type { Handler } from "../cli/context.js";
import type { WriteClass } from "../write-class.js";

/** What a command prints of what this machine holds: the vocabulary of `reads`. */
export type LocalData =
  /** Lines of the script and of the files the command line names. */
  | "script"
  /** The knowledge base. */
  | "knowledge"
  /** The local history and its spill files. */
  | "history"
  /** The instance profiles, never a password: names, hosts, users, flags and data classes. */
  | "profiles"
  /** The files shipped in the package: the guide, the recipes. */
  | "package"
  /** The skill folders and AGENTS.md of the coding agents. */
  | "agent-files"
  /** Story records and frames. */
  | "story"
  /** The approval key's fingerprint, never the key. */
  | "approval-key"
  /** Paths and settings: the folders of this tool, Node, the proxy, the certificates. */
  | "machine";

export interface Command {
  name: string;
  /** Usage line after "ai-4-snow ". */
  usage: string;
  summary: string;
  /** Options the command accepts besides COMMON_OPTIONS; anything else is a usage error. */
  options: readonly OptionName[];
  /** Most positional arguments the command takes. */
  maxArgs: number;
  /** Options of this command alone, parsed instead of an OPTIONS entry of the same name (agent's boolean --user). */
  ownOptions?: Record<string, { type: "string" | "boolean"; help: [string, string] }>;
  /** `--help` lists ownOptions after `options` instead of first (kb: its page modules' flags after its own options). */
  ownOptionsAfter?: boolean;
  /**
   * The row parses its own arguments (B-919: `story`, `approval-key`): no strict parse; `args` is everything after the
   * command name but `-h`/`--help` and the print flags after the first argument, which the CLI takes (`rawArguments` in invocation.ts).
   */
  raw?: true;
  /** More help after the options, loaded at the point of use (the story verbs). */
  moreHelp?: () => Promise<string>;
  /**
   * Whether the command contacts an instance (OD-37 C19: an auto-approved command makes no requests). A command some of
   * whose forms do, or whose unbuilt verbs will, says true.
   */
  requests: boolean;
  /** What the command may write, the widest of its forms (B-442). A recipe approves only a class of APPROVABLE_WRITES. */
  writeClass: WriteClass;
  /** The local data the command prints (OD-37 C19). */
  reads: readonly LocalData[];
  /** Loads the command's module, and with it its handler: dispatch calls this for the command it runs and no other. */
  load: () => Promise<{ handler: Handler }>;
}

export const COMMANDS: readonly Command[] = [
  {
    name: "check",
    usage:
      "check [file|-] [-i name] [--write] [--allow RULE[:table]]… [--allow-heavy] [--force] [--reason <text>] [--raw] [--scope <sys_id>] [--es <level>] " +
      "[--file <name>=<path>] [--timeout <s>] [--max-result <KB>] [--ticket <id>] [--no-rollback]",
    summary: "Analyse a script without sending it (no credentials needed); exit 3 when it would be blocked",
    maxArgs: 1,
    options: [
      "instance",
      "raw",
      "write",
      "allow",
      "allow-heavy",
      "force",
      "reason",
      "allow-protected",
      "all",
      "scope",
      "es",
      // B-931: what a run's approveHash binds, so that check --write prints the dry run's hash.
      "file",
      "timeout",
      "max-result",
      "ticket",
      "rollback",
      "no-rollback",
    ],
    requests: false,
    writeClass: "none",
    reads: ["script", "knowledge", "profiles"],
    load: () => import("./check.js"),
  },
  {
    name: "migrate",
    usage: "migrate",
    summary: "Move knowledge, history and spill files of the old single-folder layout to the data folder",
    maxArgs: 0,
    options: [],
    requests: false,
    writeClass: "other",
    reads: ["machine"],
    load: () => import("./migrate.js"),
  },
  {
    name: "story",
    usage: "story <verb> [<id>] [options]",
    summary: "Supervised stories (story-v1): not available yet; each verb refuses with exit 3 and sends nothing until its item builds it",
    maxArgs: 0,
    options: [],
    raw: true,
    moreHelp: async () => (await import("../story/cli/index.js")).STORY_HELP,
    // No verb is built, so none sends anything yet; those that run or probe will.
    requests: true,
    writeClass: "other",
    reads: ["story"],
    load: () => import("./story.js"),
  },
  {
    name: "approval-key",
    usage: "approval-key init|show",
    summary: "The person's approval key: init creates it, show prints its fingerprint; only in the person's own terminal",
    maxArgs: 0,
    options: [],
    raw: true,
    requests: false,
    writeClass: "other",
    reads: ["approval-key"],
    load: () => import("./approval-key.js"),
  },
  {
    name: "scratch",
    usage: "scratch [<id>]",
    summary: "Create the .ai4snow/ scratch folder for scripts and change sets; no request",
    maxArgs: 1,
    options: [],
    requests: false,
    writeClass: "ai4snow",
    reads: ["machine"],
    load: () => import("./scratch.js"),
  },
  {
    name: "doctor",
    usage: "doctor [-i name] [--online]",
    summary: "Check Node, folders and permissions, TLS, proxy and CA settings, installed skills and profiles; contacts nothing unless --online",
    maxArgs: 0,
    options: ["instance", "allow-protected", "reason", "ticket", "retry-auth"],
    ownOptions: {
      online: { type: "boolean", help: ["--online", "With -i: also sign in to the instance (a probe; runs nothing)"] },
      offline: { type: "boolean", help: ["--offline", "Contact nothing (the default)"] },
    },
    // With --online only, which also writes the history and the sign-in's state; without it nothing is written.
    requests: true,
    writeClass: "other",
    reads: ["machine", "profiles", "knowledge", "approval-key", "agent-files"],
    load: () => import("./doctor.js"),
  },
  {
    name: "instances",
    usage: "instances",
    summary: "List configured instances",
    maxArgs: 0,
    options: [],
    requests: false,
    writeClass: "none",
    // `production` is what the last run learned of the instance, from the knowledge folder.
    reads: ["profiles", "knowledge"],
    load: () => import("./instances.js"),
  },
  {
    name: "guide",
    usage: "guide [topic]",
    summary: "Print the guide for AI agents (Copilot, Claude, …); a topic prints one of its topic files (glide: the Glide reference)",
    maxArgs: 1,
    options: [],
    requests: false,
    writeClass: "none",
    reads: ["package"],
    load: () => import("./guide.js"),
  },
  {
    name: "agent",
    usage: `agent install|uninstall [${AGENT_TARGETS.join("|")} …] [--user | --project <dir>] [--dry-run]; agent recipe <${RECIPE_AGENTS.join("|")}>`,
    summary:
      "Install the agent guide as a skill where coding agents find it (and a marked AGENTS.md block with --project), or remove exactly that; recipe prints an agent's auto-approve settings snippet",
    maxArgs: 1 + AGENT_TARGETS.length,
    options: [],
    ownOptions: {
      user: { type: "boolean", help: ["--user", "Into the user-level skill folders (the default)"] },
      project: { type: "string", help: ["--project <dir>", "Into the repository <dir>: a skill folder and a marked AGENTS.md block"] },
      "dry-run": { type: "boolean", help: ["--dry-run", "Show the changes as a diff; write nothing"] },
    },
    requests: false,
    writeClass: "other",
    reads: ["package", "agent-files"],
    load: () => import("./agent.js"),
  },
  {
    name: "add",
    usage: ADD_USAGE,
    summary: "Create an instance file; the user fills in SN_PASSWORD",
    maxArgs: 1,
    options: ["host", "user", "data-class", "env", "protected", "unprotected", "custom-domain", "writes"],
    requests: false,
    writeClass: "other",
    reads: ["profiles"],
    load: () => import("./add.js"),
  },
  {
    name: "class",
    usage: CLASS_USAGE,
    summary: "Lower an instance's data class, or confirm its class and role again: for a person at a terminal",
    maxArgs: 0,
    options: ["instance", "lower", "data-class", "env"],
    requests: false,
    writeClass: "other",
    reads: ["profiles"],
    load: () => import("./class.js"),
  },
  {
    name: "use",
    usage: "use <name>",
    summary: "Make <name> the default instance",
    maxArgs: 1,
    options: [],
    requests: false,
    writeClass: "other",
    reads: ["profiles"],
    load: () => import("./use.js"),
  },
  {
    name: "probe",
    usage: "probe [-i name] [--capabilities]",
    summary: "Sign in and open Scripts - Background; runs nothing (--capabilities: one compile test)",
    maxArgs: 0,
    options: ["instance", "allow-protected", "reason", "ticket", "retry-auth", "no-discover", "capabilities"],
    // A probe is never in write mode: its own --no-history line, not run's (B-024).
    ownOptions: {
      "no-history": {
        type: "boolean",
        help: ["--no-history", "Do not append the probe (its sign-in, or --capabilities) to the local history; refused on a protected instance"],
      },
    },
    ownOptionsAfter: true,
    requests: true,
    writeClass: "other",
    reads: ["profiles", "knowledge"],
    load: () => import("./probe.js"),
  },
  {
    name: "discover",
    usage: "discover [-i name] [--resume] [--incremental] [--all-domains --reason <why>]",
    summary: "(Re)build the knowledge base of the instance (read-only metadata)",
    maxArgs: 0,
    options: ["instance", "allow-protected", "reason", "ticket", "retry-auth", "resume", "incremental", "all-domains"],
    requests: true,
    writeClass: "other",
    reads: ["profiles", "knowledge"],
    load: () => import("./discover.js"),
  },
  {
    name: "kb",
    usage: KB_USAGE,
    summary: "Read the local knowledge base",
    maxArgs: 2,
    options: ["instance", "in", "max", "limit", "kind", "all", "part"],
    // The views' own flags come from their page module (B-919), so a view's flag needs no edit here.
    ownOptions: DIAGRAM_FLAGS,
    ownOptionsAfter: true,
    requests: false,
    writeClass: "cache",
    reads: ["knowledge", "profiles"],
    load: () => import("./kb.js"),
  },
  {
    name: "history",
    usage: "history list | history show <id> | history purge [--before <date>] | history resolve <runId>  [-i name]",
    summary: "The local journal of runs and discovers on an instance (JSON); resolve settles an unknown outcome (not available yet)",
    moreHelp: async () => UNRESOLVED_HELP,
    maxArgs: 2,
    options: ["instance", "limit", "before", "part"],
    requests: false,
    writeClass: "other",
    reads: ["history"],
    load: () => import("./history.js"),
  },
  {
    name: "run",
    usage: "run [file|-] [options]",
    summary: `Run a script (file, or stdin when omitted / "-")`,
    maxArgs: 1,
    options: [
      "instance",
      "scope",
      "rollback",
      "raw",
      "file",
      "timeout",
      "write",
      "reason",
      "ticket",
      "allow",
      "allow-heavy",
      "force",
      "dry-run",
      "no-rollback",
      "allow-protected",
      "retry-auth",
      "no-history",
      "no-discover",
      "kb",
      "out",
      "max-stdout",
      "max-result",
      "es",
      "approve",
      "show-wrapped",
    ],
    requests: true,
    writeClass: "other",
    reads: ["script", "knowledge", "profiles"],
    load: () => import("./run.js"),
  },
];

/** The rows whose first argument may name a subcommand, which refines the command an envelope names. */
export const SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
  kb: KB_SUBCOMMANDS,
  history: ["list", "show", "purge", "resolve"],
  agent: ["install", "uninstall", "recipe"],
};
