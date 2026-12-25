// ai-4-snow command line: parses the arguments, dispatches to one command and
// prints the result. Exit codes are defined in errors.ts (EXIT); every failing
// exit prints one JSON document on stdout and one line on stderr.
// The executable entry is bin.ts; importing this module has no side effects.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertKeysApart,
  dataHome,
  defaultInstanceName,
  describeInstances,
  instancesDir,
  loadInstance,
  loadProfileFlags,
  pathsFor,
  permissionWarnings,
  profileHost,
  resolveInstanceName,
  setDefaultInstance,
  type Env,
  type InstanceProfile,
} from "./config.js";
import { agentCommand, AGENT_TARGETS } from "./agent-install.js";
import { recipeCommand, RECIPE_AGENTS } from "./agent-recipe.js";
import { fileErrorCode, runDoctor, type DoctorProbeStop } from "./doctor.js";
import {
  ADD_USAGE,
  addCommand,
  CLASS_USAGE,
  classCommand,
  classFields,
  classOf,
  confirmDeclared,
  observeRun,
  policyRefusal,
  syncClasses,
  type ClassSteps,
} from "./flags/add.js";
import { domainChoice, profileNamesDomains, type DomainChoice } from "./flags/all-domains.js";
import { mandateRefusal, recordWarnings } from "./flags/mandate.js";
import { authIdField, authorisationView } from "./mandate.js";
import {
  APPROVE_HELP,
  approveFields,
  approveGate,
  CHECK_TAKES_NO_APPROVE,
  checkFiles,
  checkInput,
  refuseApprove,
  runHooks,
  type ApproveInput,
} from "./flags/approve.js";
import { notBuiltFlag } from "./flags/not-built.js";
import {
  currentMeta,
  kbCurrent,
  liveKnowledge,
  NOT_CHECKED,
  rebuildAdvice,
  resolveOnce,
  sameHost,
  unreadKnowledge,
  type ResolvedBuild,
} from "./flags/build.js";
import { reportedFloors, unheldFloors } from "./class-record.js";
import { maxStdout, outProfile, outTarget, ranProfile, writeRunFile, type OutProfile } from "./flags/out.js";
import { discoverHooks, sendProbe, sendRun, type SentRun, TIMEOUT_HELP, timeoutSeconds, UNRESOLVED_HELP } from "./flags/timeout.js";
import { historyOptions, historyWrite, journalAhead, refuseWriteModeFlags, writeAhead, type WriteAheadFailure } from "./flags/write-ahead.js";
import {
  BlockedError,
  CliError,
  ConfigError,
  EXIT,
  InputError,
  KnowledgeError,
  OUTCOME_TABLE,
  ProtectedError,
  UsageError,
  isBrokenPipe,
  preconditionExit,
  toEnvelope,
} from "./errors.js";
import { bindIdentity, deriveKey, instanceIdOf, keyedFingerprint, SecretStaysError, storeKey, type DerivedKey } from "./keys.js";
import {
  appendHistory,
  HISTORY_VERSION,
  historyResultsWarning,
  HistoryBusyError,
  newRunId,
  purgeHistory,
  readHistory,
  recordResult,
  type HistoryCommand,
  type JournalFile,
} from "./history.js";
import { maskShown } from "./history-view.js";
import { expired, OBJECT_NAME, putObject, readObject, sweepExpired } from "./store/cas.js";
import { maskedRun, partsOf } from "./store/spill.js";
import { takenOverText, type LockOptions } from "./lock.js";
import {
  agentStderr,
  dryRunSpillHint,
  fitHistory,
  preview,
  render,
  resultShape,
  SPILL_HINT,
  stripAnsi,
  toAscii,
  type AgentStderr,
  type DiscoverOutput,
  type HistoryListOutput,
  type HistoryPartOutput,
  type HistoryShowOutput,
  type IdentityOutput,
  type KbCheck,
  type KbRef,
  type KnowledgeReport,
  type Output,
  type ProbeOutput,
  type RunKb,
  type RunOutput,
  type RunSummaryOutput,
  type WaivedTarget,
} from "./output.js";
import { discover, type PagesResult, type RefreshResult } from "./knowledge/discover.js";
import type { NetworkCause } from "./net-errors.js";
import {
  assessStaleness,
  identityHint,
  instanceKey,
  kbFullEveryDays,
  kbMaxAgeWarning,
  knowledgeAgeDays,
  liveFor,
  liveRecord,
  nextFullReadAt,
  readLive,
  recordLive,
  recordProduction,
  saveLive,
  staleAdvice,
  staleMarkdown,
  type InstanceIdentity,
  type LiveRecord,
  type Staleness,
} from "./knowledge/identity.js";
import { lineageEntry, readConfirmed, withConfirmed, type ChangedSince } from "./knowledge/lineage.js";
import { replacedBuild, replacedWarning } from "./knowledge/replaced.js";
import {
  BUILD_ID,
  deletedForMasking,
  domainNamesKept,
  domainScopeOf,
  knowledgeDir,
  metaHint,
  purgeReplacedBuilds,
  readCurrent,
  readIdentity,
  readTsv,
  type CurrentKnowledge,
  type KnowledgeMeta,
  type Snapshot,
} from "./knowledge/store.js";
import { domainNames, domainRef, type DomainRef } from "./knowledge/domains.js";
import { viewsUnread, type DomainScope } from "./knowledge/extract.js";
import { DEFAULT_MAX_HITS, grepKnowledge } from "./knowledge/grep.js";
import { find } from "./knowledge/find.js";
import { closeKnowledge, openKnowledge } from "./knowledge/index-db.js";
import { fieldView, loadKnowledge, search, tableView, type Knowledge } from "./knowledge/view.js";
import { instanceTag, pageContext, pagesDir } from "./knowledge/pages/core.js";
import { PAGE_ID_FORMS, parsePageId, partLabels, servePage, tablePageRef, type PageSource } from "./knowledge/pages/cache.js";
import { buildCoreSet, ENTRY_PAGE_ID_FORMS, parseEntryPageId, serveEntryPage } from "./knowledge/pages/entry.js";
import { serveObjectPage } from "./knowledge/pages/object-cache.js";
import { OBJECT_PAGE_ID_FORMS, parseObjectPageId } from "./knowledge/pages/objects.js";
import { missingPoliciesHint } from "./knowledge/pages/policies.js";
import { parsePartName, TABLE_PARTS } from "./knowledge/pages/table.js";
import { DIAGRAM_COMMANDS, DIAGRAM_FLAGS, DIAGRAM_USAGE, diagramFlags, diagramPage, diagramView, isDiagramPageId } from "./knowledge/pages/diagram-views.js";
import { failureDetail, HOOK_FAILURES, postedScript, type FailureDetail, type ProbeResult, type Ran } from "./runner.js";
import { LEGACY_CONFIG, LEGACY_DATA } from "./paths.js";
import { insecureTlsProblem, protectedTransportProblem, proxyProblem } from "./http.js";
import {
  analyzerFailed,
  ANALYZER_INTERNAL,
  createSource,
  ES_PROBE_SCRIPT,
  inWriteMode,
  isGlobalScope,
  judgeScript,
  queryBodyUnread,
  readOnlyNext,
  resolveTarget,
  SCHEMA_NAME,
  suggest,
  type AnalyzerKnowledge,
  type ScopeLookup,
  type Target,
  type Verdict,
} from "./analyzer.js";
import { NEVER_LIST } from "./never/index.js";
import type { Edit, Finding } from "./analyzer/types.js";
import { openSchema, type Schema } from "./knowledge/schema.js";
import { maskLine, maskRuleText, redactRun, secretSpans, secretWordsAt, secretsAllowed, type SecretSpans } from "./redact.js";
import { MASK_VERSION } from "./mask/index.js";
import type { DataClass, EnvironmentRole } from "./policy.js";
import type { PolicyFlags } from "./analyzer/policy/prerun.js";
import { attemptKey, recordBlockedAttempt, resetAttempts, type Attempt } from "./analyzer/attempts.js";
import { followUpScript, isSysId, resolveHandles, type Handles } from "./rollback-handles.js";
import { writeFailureNext, writeUnknownNext, type RollbackHandles } from "./rollback-text.js";
import {
  attributionTrailer,
  DEFAULT_MAX_RESULT_KB,
  hasReasonText,
  newNonce,
  nonceTag,
  policyTrail,
  sanitiseReason,
  type Attribution,
  type PolicyTrail,
} from "./protocol.js";
import { productionView, smtpWriteWarning, type ProductionView } from "./production-view.js";
import { rawProductionRefusal } from "./raw-gate.js";
import { globalCapability, judgeProbe, recordCapabilities, voidCapability } from "./knowledge/capabilities.js";
import { escapeHiddenInJson, looksLikeInstructions, markAnalysis, markdownBlock, markUntrusted, tripped } from "./untrusted.js";
import type { LiveIdentity, Precondition, SchemaMiss } from "./protocol.js";
import type { Frame } from "./story/frame.js";
import { packageVersion } from "./version.js";
import { readParamFiles, readScript, type Script } from "./script-input.js";
import { inputHash as hashOfInput, inputRecord, POSTED_NONCE, POSTED_RUN_ID, type InputRecord } from "./input-hash.js";
import { signedText } from "./canon.js";
import { InvocationError, parseInvocation, type CommandGrammar, type Grammar, type Invocation, type OptionSpec } from "./invocation.js";
import type { FileGuardOptions } from "./local-file.js";
import type { FetchLike } from "./session.js";
import type { StoryDeps } from "./story/types.js";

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
  /**
   * Milliseconds since the epoch, like Date.now; absent: Date.now, resolved once in main(). A test
   * seam (a fake clock): bin.ts wires none, and no variable or option reaches it.
   */
  now?: () => number;
  env: Env;
  platform: NodeJS.Platform;
  /** Working folder for the ./.ai4snow/out fallback; defaults to process.cwd(). */
  cwd?: () => string;
  /** Fires on SIGINT/SIGTERM/SIGHUP: the session logs out and reports failure "interrupted". */
  signal?: AbortSignal;
  /**
   * Node's own command-line flags (`process.execArgv`, set by bin.ts); a protected instance
   * refuses the risky ones (OD-30). Absent: none, so a test runner's own flags never count.
   */
  execArgv?: readonly string[];
  /** The story seam (B-919; OD-51 I4-Q4): set only by tests and the eval harness; no variable, flag or file reaches it. */
  story?: StoryDeps;
  /**
   * The terminal reader (B-913: a passphrase from the controlling terminal, echo off; `alternateScreen`
   * for a prompt that shows a secret): the one seam bin.ts wires, to src/approval/passphrase.js loaded
   * on first use; tests replace it. No variable or option reaches it.
   */
  readSecret?: (prompt: string, options?: { alternateScreen?: boolean }) => Promise<string>;
  /** Waits `ms` milliseconds: a test seam (a fake clock's sleep) that no variable or option reaches. */
  sleep?: (ms: number) => Promise<void>;
  /** The file calls of CliFs (absent: node:fs's own): a test seam for injected faults that no variable or option reaches. */
  fs?: CliFs;
  /** Whether a process id is alive, as lock.ts asks (absent: its processAlive): a test seam no variable or option reaches. */
  processAlive?: (pid: number) => boolean;
  /** Options of the journal's lock (its wait, clock and file calls; FIX-076): a test seam no variable or option reaches. */
  historyLock?: LockOptions;
  /**
   * The approval key's folder (B-913): tests inject it; absent, B-913 takes the OS default under
   * os.userInfo().homedir, which no AI4SNOW_* or XDG variable moves (OD-53 I4-U9). No variable or
   * option reaches it.
   */
  approvalKeyDir?: string;
  /**
   * Sees a copy (structuredClone) of the ApproveInput that approveGate and approveFields are given,
   * just before the gate (B-017: a run's carries B-017's input): a test seam that only observes, so
   * a change to the copy changes nothing and the gate still decides. No variable or option reaches it.
   */
  observeApproval?: (input: ApproveInput) => void;
  /**
   * Sees a copy (structuredClone) of the invocation dispatch acts on, right after the parse (B-142): a test seam that
   * only observes, so a change to the copy changes nothing. No variable or option reaches it.
   */
  observeInvocation?: (invocation: Invocation) => void;
  /**
   * How the shell started this process (FIX-085): the name of the file it ran (`path.basename(process.argv[1])`), and
   * whether that file is this package's own `build/bin.js`, which the Windows `.cmd` and `.ps1` shims and `node
   * build/bin.js` run. bin.ts sets it from `process.argv[1]`; no variable or option reaches it. Absent, the person's
   * commands refuse.
   */
  invokedAs?: { name: string; ownBin: boolean };
}

/**
 * The file calls a test may replace through CliDeps.fs: node:fs's synchronous, descriptor-level
 * ones that src/fs/ makes, and readSync for bounded reads; nothing else of node:fs.
 */
export type CliFs = Pick<
  typeof import("node:fs"),
  "openSync" | "readSync" | "writeSync" | "fsyncSync" | "closeSync" | "fstatSync" | "lstatSync" | "renameSync" | "unlinkSync" | "mkdirSync"
>;

/** CliDeps once main() has resolved the defaults: every handler and helper sees a clock. */
type ResolvedDeps = CliDeps & { now: () => number };

export { EXIT };

/** `--max-result` upper bound in KB; larger results belong in an export, not a background script. */
const MAX_RESULT_KB = 64 * 1024;
/** `history list --limit` upper bound (B-239). */
const HISTORY_LIST_MAX = 200;

const OPTIONS = {
  instance: { type: "string", short: "i" },
  scope: { type: "string" },
  rollback: { type: "boolean" },
  raw: { type: "boolean" },
  file: { type: "string", multiple: true },
  timeout: { type: "string" },
  "allow-protected": { type: "boolean" },
  "allow-heavy": { type: "boolean" },
  "retry-auth": { type: "boolean" },
  "no-history": { type: "boolean" },
  "no-discover": { type: "boolean" },
  kb: { type: "string" },
  resume: { type: "boolean" },
  incremental: { type: "boolean" },
  "all-domains": { type: "boolean" },
  "data-class": { type: "string" },
  env: { type: "string" },
  writes: { type: "string" },
  lower: { type: "boolean" },
  host: { type: "string" },
  user: { type: "string" },
  protected: { type: "boolean" },
  unprotected: { type: "boolean" },
  "custom-domain": { type: "boolean" },
  pretty: { type: "boolean" },
  verbose: { type: "boolean" },
  ascii: { type: "boolean" },
  quiet: { type: "boolean" },
  out: { type: "string" },
  "max-stdout": { type: "string" },
  "max-result": { type: "string" },
  es: { type: "string" },
  capabilities: { type: "boolean" },
  write: { type: "boolean" },
  reason: { type: "string" },
  ticket: { type: "string" },
  allow: { type: "string" },
  force: { type: "boolean" },
  "dry-run": { type: "boolean" },
  "no-rollback": { type: "boolean" },
  // B-931's (src/flags/approve.ts): run's only; check's parser refuses it (GUESSED_FLAGS).
  approve: { type: "string" },
  "show-wrapped": { type: "boolean" },
  limit: { type: "string" },
  in: { type: "string" },
  kind: { type: "string" },
  all: { type: "boolean" },
  part: { type: "string" },
  max: { type: "string" },
  before: { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
} as const;

type OptionName = keyof typeof OPTIONS;

/** Options every command accepts. */
const COMMON_OPTIONS: readonly OptionName[] = ["pretty", "verbose", "ascii", "quiet", "help"];

/** Per-option help lines; an option without one is accepted but not listed (deprecated). */
const OPTION_HELP: Partial<Record<OptionName, [string, string]>> = {
  instance: ["-i, --instance <name>", 'Instance to use (default: the one set with "use")'],
  scope: ["--scope <sys_id>", "Application scope sys_id (default: global)"],
  rollback: ["--rollback", "Record data changes for rollback"],
  raw: ["--raw", "Post the script as written (no return-value wrapper); refused with --write, or when the analyzer finds a write or tier-X operation"],
  file: ["--file <name>=<path>", "Pass a local text file to the script as A4S.params.<name> (repeatable; 1 MB in total)"],
  timeout: ["--timeout <seconds>", TIMEOUT_HELP],
  "allow-protected": ["--allow-protected", "Required to run on an instance marked SN_PROTECTED=true"],
  "retry-auth": ["--retry-auth", "Sign in even within 15 minutes of a failed sign-in"],
  "no-history": ["--no-history", "Do not append the run to the local history; refused with --write, or when the analyzer finds a write or tier-X operation"],
  resume: ["--resume", "Continue an interrupted discover from its last stored page"],
  incremental: [
    "--incremental",
    "Read only the rows changed since the current build, and code metadata in full (everything when that is not safe, or the last full discover was over 30 days ago; AI4SNOW_KB_FULL_EVERY_DAYS)",
  ],
  "all-domains": [
    "--all-domains",
    'Read every domain of a domain-separated instance (needs --reason "<why>"; recorded; refused on protected profiles, and on confidential ones without domains= in the authorisation record)',
  ],
  kb: ["--kb <build_id>", "The knowledge build the script was written from; checked first"],
  kind: ["--kind <table|field|any>", "kb find: what to look for (default any)"],
  all: ["--all", "kb table: every field with its detail and the full lists in one document; kb pages build: every table"],
  part: ["--part <part>[-<n>]", "kb table, kb page: one part of the card (fields, choices, refs-in, children, logic, policies); kb erd: a cluster"],
  in: ["--in <datasets>", "kb grep: only these datasets, e.g. fields,choices"],
  max: ["--max <n>", "kb grep: at most <n> hits (default 50); a hit over 2,000 characters is cut unless --max is 1"],
  limit: ["--limit <n>", "kb find: results (default 10); history list: newest runs (default 20)"],
  before: ["--before <date>", "Only remove runs started before this date (ISO 8601)"],
  write: ["--write", "The script may change data (the user approved it); needs --reason; journaled to disk first; records rollback"],
  reason: ["--reason <text>", "Why the run is needed (required with --write and on protected instances); never a secret, a token or a password"],
  ticket: [
    "--ticket <id>",
    "The change or incident the run belongs to; required on a protected instance unless its profile waives it; kept in history and the script trailer; its number only, never a secret, a token or a password",
  ],
  allow: [
    "--allow <RULE,…>",
    "Allow these tier-X operations, or on a protected instance a heavy read as RULE:table (the user approved them); never a rule of the never list",
  ],
  force: [
    "--force",
    "Send despite findings the analyzer says to fix (never unlocks writes, a hidden character or a line like the trailer: META-HIDDEN-CHAR, META-TRAILER-FORGED); a script the analyzer cannot parse only with --write",
  ],
  "allow-heavy": ["--allow-heavy", "Allow a full scan of a huge table (syslog*, sys_audit, …) the user approved"],
  "dry-run": ["--dry-run", "Analyse and show what would be sent; contacts nothing"],
  "show-wrapped": [
    "--show-wrapped",
    "With --dry-run: also print wrapped, the exact text the run would post (--verbose does too); above the stdout budget it is in the file out names",
  ],
  approve: ["--approve <hash>", APPROVE_HELP],
  "no-rollback": ["--no-rollback", "Refused with --write, which always records rollback; no effect without it"],
  out: ["--out <file>", "Write the full JSON to <file>, on a confidential profile only in the data folder's out/; stdout gets a short summary"],
  "max-stdout": ["--max-stdout <bytes>", "Spill larger output to a file (default 16384, AI4SNOW_MAX_STDOUT)"],
  "max-result": ["--max-result <KB>", `A result whose JSON is longer stays on the instance; only its shape comes back (default ${DEFAULT_MAX_RESULT_KB})`],
  es: ["--es <es5|es2021>", "Target ES level of the analysis; es2021 in global needs probe --capabilities (default: resolved, es5)"],
  capabilities: ["--capabilities", "Also post a compile test that tells whether the global scope accepts ES2021 syntax; records it"],
  host: ["--host <host>", "Instance host, e.g. dev12345.service-now.com"],
  user: ["--user <user>", "User name of a local admin login"],
  unprotected: ["--unprotected", "Do not mark the instance protected (new profiles are protected)"],
  protected: ["--protected", "Mark the instance protected (the default)"],
  "custom-domain": ["--custom-domain", "Allow a host outside *.service-now.com"],
  "data-class": ["--data-class <class>", "What data the instance holds: synthetic, internal or confidential (asked for at a terminal)"],
  env: ["--env <role>", "The environment: dev, test, uat, staging or clone"],
  writes: ["--writes story-only", "Keep run --write off the instance (not available yet)"],
  lower: ["--lower", "Lower the data class, or confirm the class and role again: a person at a terminal, who types the profile's name"],
  pretty: ["--pretty", "Indent the JSON (default: one compact line)"],
  verbose: ["--verbose", "Add host, scope, historyId and historyFile, and the dry run's wrapped"],
  ascii: ["--ascii", "Escape non-ASCII in the JSON as \\uXXXX (Windows PowerShell 5.1)"],
  quiet: ["--quiet", "No progress on stderr (shown on a terminal only)"],
  help: ["-h, --help", "Show this help"],
};
type Values = {
  [K in OptionName]?: (typeof OPTIONS)[K] extends { multiple: true } ? string[] : (typeof OPTIONS)[K]["type"] extends "string" ? string : boolean;
};

interface Context {
  /** Positional arguments after the command name. */
  args: string[];
  values: Values;
  io: CliIo;
  deps: ResolvedDeps;
  /** The data folder: knowledge, history, spill files, locks (see paths.ts). */
  home: string;
  /** A progress line on stderr: a TTY only, never with --quiet. */
  progress: (line: string) => void;
  /** What bringing the data classes up to date did before the command (B-271): on stderr already, and in the `warnings` of a run, a probe and a discover. */
  classWarnings: readonly string[];
  /** The frame a run reads in: set by the run guard (runFrame, B-948's); absent outside a frame. */
  frame?: Frame;
}

interface Command {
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
  /** `called` names the command in the error envelope; a row refines it (`story <verb>`). */
  handler: (ctx: Context, called: { command: string }) => Promise<number> | number;
}

function helpText(env: Env): string {
  return `ai-4-snow — human-controlled, instance-aware ServiceNow access for AI coding agents

Usage (options follow the command; "ai-4-snow help <command>" lists them):
  ai-4-snow --version                Print the version
  ai-4-snow run [file|-] [options]   Run a script (file, or stdin when omitted / "-")
  ai-4-snow probe [-i name]          Sign in and open Scripts - Background; runs nothing
                                     (--capabilities: one compile test of the global ES level)
  ai-4-snow instances                List configured instances
  ai-4-snow add <name> --host <host> --user <user> [--data-class <class>] [--env <role>]
                [--unprotected] [--custom-domain]
                                     Create an instance file (fill in SN_PASSWORD yourself);
                                     asks at a terminal what data the instance holds;
                                     --custom-domain allows a host outside *.service-now.com
  ai-4-snow class -i <name> --lower  Lower the data class, or confirm it again (a person)
  ai-4-snow use <name>               Make <name> the default instance
  ai-4-snow migrate                  Move files of the old single-folder layout
  ai-4-snow doctor [-i name] [--online]
                                     Check the local setup (offline unless --online)
  ai-4-snow history list [-i name]   The local journal (also: show <id>, purge)
  ai-4-snow guide [topic]            Print the guide for AI agents (Copilot, Claude, …);
                                     a topic prints one of its topic files, e.g. glide:
                                     the Glide and ES5 reference
  ai-4-snow agent install [--project <dir>] [--dry-run]
                                     Install the guide as a skill for coding agents
                                     (user level by default; also: agent uninstall)

Instance knowledge (metadata; built only by "discover", after the user agrees):
  ai-4-snow discover [-i name] [--resume] [--incremental] [--all-domains --reason <why>]
                                     (Re)build the knowledge base of the instance;
                                     --resume continues an interrupted discover,
                                     --incremental reads only the changed rows and, in full,
                                     the code metadata,
                                     --all-domains every domain, not only the session's
  ai-4-snow kb status [-i name]      Where it is, when it was built, row counts
  ai-4-snow kb path [-i name]        The knowledge folders (JSON): root, current build, pages
  ai-4-snow kb table <table> [-i name] [--part <part>]
                                     The table card: every field, choices, references,
                                     code; --part reads a part the card names
  ai-4-snow kb page <page_id> [-i name]
                                     One page by its id, e.g. index (start here), overview,
                                     scopes/<scope>, glossary/itsm, tables/incident.fields,
                                     integrations/index, diagrams/incident.inheritance,
                                     processes/incident--state (script includes, flows: README)
  ai-4-snow kb pages build [-i name] [--all]
                                     Render and cache the core pages (--all: every table)
  ai-4-snow kb find "<words>" [-i name]
                                     Ranked tables and fields for the words (any order)
  ai-4-snow kb field <table>.<field> [-i name]
                                     One field: definition, type, choices, references
  ai-4-snow kb grep <regex> [-i name]  Regex over the knowledge files (--in fields,choices)
  ai-4-snow kb erd <table|scope> [-i name] [--part <n>]
                                     Mermaid: inheritance and references of a table, or a
                                     scope's data model (per cluster above 20 tables)
  ai-4-snow kb process <table>[.<field>] [-i name]
                                     State model of a choice field, with a state diagram
  ai-4-snow kb logic <table> [-i name] [--diagrams]
                                     Business rules in execution order per operation
  ai-4-snow kb search <term> [-i name]
                                     Tables and fields whose name or label contains <term>

Stories (supervised changes; not available yet: each refuses, exit 3 and reason "not-built",
once its arguments and instance are valid):
  ai-4-snow story <verb> …           new, status, report, stop: no request; preview, apply,
                                     verify: one POST each; frame, approve: the person's own,
                                     in their own terminal ("story --help" lists the verbs)
  ai-4-snow approval-key init|show   The person's approval key, in their own terminal
  ai-4-snow scratch                  Create the .ai4snow/ scratch folder; no request
  ai-4-snow history resolve <runId>  Settle an unknown outcome from the execution history

Run options:
  -i, --instance <name>   Instance to use (default: the one set with "use")
  --scope <sys_id>        Application scope sys_id (default: global)
  --rollback              Record data changes for rollback
  --raw                   Post the script as written (no return-value wrapper); refused with --write, or when the analyzer finds a write or tier-X operation
  --timeout <seconds>     ${TIMEOUT_HELP}
  --allow-protected       Required to run on an instance marked SN_PROTECTED=true
  --retry-auth            Sign in even within 15 minutes of a failed sign-in
  --no-history            Do not append the run to the local history; refused with --write, or when the analyzer finds a write or tier-X operation
  --kb <build_id>         The knowledge build the script was written from; checked first

Output options (every JSON command):
  --pretty                Indent the JSON (default: one compact line)
  --verbose               Add host, scope, historyId and historyFile, and the dry run's wrapped
  --ascii                 Escape non-ASCII in the JSON as \\uXXXX (Windows PowerShell 5.1)
  --quiet                 No progress on stderr (shown on a terminal only)

The script runs inside a function: "return" a JSON-serialisable value to get it
back as "result". Thrown errors come back as "error" with the line number.

Exit: 0 ok; 1 the script threw, or the run's nonce proved a compile or schema refusal (ran "no");
2 not run, proven before the POST (busy: the same script is in flight; never start it again);
3 not sent or refused (blocked, protected, precondition; unresolved: a write of it may still run);
4 outcome unknown (ran "unknown": check the effects before any re-run); 64 usage, config, input.

Instances live in ${instancesDir(env)}/<name>.env; data in ${dataHome(env)}`;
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
  write(ctx.io.stdout, render(output, { pretty: ctx.values.pretty, verbose: ctx.values.verbose, ascii: ctx.values.ascii }));
}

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

/** Exit code of a run/probe/discover result, plus its stderr line when it failed. */
function outcome(ctx: Context, result: RunLike & { message?: string }): number {
  if (!result.ok) write(ctx.io.stderr, `ai-4-snow: ${result.failure ?? "failed"}: ${result.message ?? ""}\n`);
  return runExit(result);
}

type RunLike = { ok: boolean; failure?: string; ran?: string; precondition?: Precondition };

/** The exit code of a run/probe/discover result. */
export function runExit(result: RunLike): number {
  if (result.ok) return EXIT.ok;
  if (result.failure === "script") return EXIT.script;
  if (result.ran === "unknown") return EXIT.unknown;
  if (result.failure === "precondition" && result.precondition) return preconditionExit(result.precondition.kind);
  // B-023: a write of the same script whose outcome is unknown refused the run, nothing sent: the user decides (B-279's row).
  if (result.failure === "unresolved" && result.ran === "no") return EXIT.notSent;
  // FIX-080: a POST hook refused with its own failure (B-279's rows): a decision, not a failed connection.
  if (result.ran === "no" && (HOOK_FAILURES as readonly string[]).includes(result.failure ?? "")) return EXIT.notSent;
  return EXIT.notRun;
}

/**
 * Runs a local step after the POST (history, later knowledge and spill files). A failure
 * becomes a warning on the output and one stderr line; it never changes the outcome.
 */
/** A refusal of production is kept for `--raw` (FIX-162); a failed write only warns. */
/**
 * A production refusal (B-268): the instance says it is production, which live.json keeps for `--raw` (FIX-139) and the
 * class record keeps for OD-46's floor (FIX-263); the refusal proves the flag though nothing ran, so it is all it gives,
 * with the identity its answer reported, which tells the instance's own later `false` from another's. `at`: when that
 * answer arrived, where the command knows it (a discover, FIX-319).
 */
function keepProduction(
  ctx: Context,
  profile: InstanceProfile,
  output: { warnings?: string[] },
  live: LiveIdentity | undefined,
  at: number = ctx.deps.now(),
): void {
  const host = new URL(profile.baseUrl).host;
  afterRun(ctx, output, "production not recorded", () => {
    const root = knowledgeDir(profile.name, ctx.home);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    recordProduction(root, host, at);
  });
  afterRun(ctx, output, "class record not written", () => {
    const reported = { instanceName: live?.instanceName, instanceId: live?.instanceId, production: "true" as const };
    const raised = observeRun(profile.name, host, reported, ctx.deps.env, { dataDir: ctx.home, now: ctx.deps.now });
    if (raised.length) output.warnings = [...(output.warnings ?? []), ...raised];
  });
}

function afterRun(ctx: Context, output: { warnings?: string[] }, what: string, step: () => void): void {
  try {
    step();
  } catch (error) {
    // A key that could not be destroyed names the file or folder to free; any other failure is its errno code.
    const code = error instanceof SecretStaysError ? undefined : (error as { code?: unknown }).code;
    const warning = `${what}: ${typeof code === "string" ? code : error instanceof Error ? error.message : String(error)}`;
    output.warnings = [...(output.warnings ?? []), warning];
    write(ctx.io.stderr, `ai-4-snow: warning: ${warning}\n`);
  }
}

// ---------------------------------------------------------------------------------------------
// The story surface (B-919): lazy rows. Their modules (src/story/**, src/approval/**, src/scratch.ts,
// src/history-resolve.ts) are imported at the point of use, so kb's import closure is unchanged.

type StoryOutput = import("./story/types.js").StoryOutput;
type Envelope = ReturnType<typeof toEnvelope>["envelope"];

/** `story report`'s form (OD-56 I4-Q22): JSON by default; `--md` prints Markdown unless `--out` takes the report. */
function reportInMarkdown(args: readonly string[]): boolean {
  const end = args.indexOf("--");
  const flags = end === -1 ? args : args.slice(0, end);
  const markdown = flags.includes("--md");
  if (markdown && flags.includes("--json")) throw new UsageError("--md and --json exclude each other", "ai-4-snow story --help");
  return markdown && !flags.some((arg) => arg === "--out" || arg.startsWith("--out="));
}

/**
 * `story report --md`, a Markdown exception to R-01 like kb's views: the verb's `markdown` body (a refusal gets a short
 * document), then `## Next` with the same next and await as the JSON form.
 */
function storyMarkdown(output: StoryOutput, nextSection: (output: StoryOutput) => string): string {
  const body = typeof output.markdown === "string" ? output.markdown : `# ${output.command}\n\n${String(output.message ?? "")}\n`;
  return `${body.trimEnd()}\n\n${nextSection(output)}`;
}

/** `story <verb> …`: the raw arguments go to runStory; without `CliDeps.story` every verb refuses not-built B-930. */
async function storyCommand(ctx: Context, called: { command: string }): Promise<number> {
  const story = await import("./story/cli/index.js");
  const verb = ctx.args[0];
  if (story.VERBS.some((row) => row.verb === verb)) called.command = `story ${verb}`;
  const markdown = verb === "report" && reportInMarkdown(ctx.args);
  const output = await story.runStory(ctx.args, ctx.deps.cwd?.() ?? process.cwd(), ctx.deps.story ?? story.NO_STORY_SEAM, ctx.deps.env);
  if (markdown) write(ctx.io.stdout, storyMarkdown(output, story.nextSection));
  else print(ctx, output as unknown as Output);
  const exit = storyExit(output);
  if (exit !== EXIT.ok) write(ctx.io.stderr, `ai-4-snow: ${String(output.message ?? output.failure)}\n`);
  return exit;
}

/**
 * The exit of a story verb's answer (B-919): as B-279's outcome table maps its failure, its `ran`
 * (a row without one is `absent`: a local failure, which an answer saying `ran: "no"` also matches)
 * and its kind (`precondition.kind`, `reason` or
 * `kind`) where rows of one failure differ: 1 for a script that failed, 2 for a proven not-run
 * (`io`, `busy`, …), 3 for a refusal, 4 for `ran: "unknown"`, 64 for usage. What the table does
 * not list follows `run`'s outcome(): what ran exits 1 (never re-run it as it is); what did not
 * run exits 1 for a `script` or a `schema` precondition, 3 for any other or no precondition kind
 * and 2 otherwise. `ran: "unknown"` exits 4 whatever else the answer says; only `ok: true` without a
 * failure exits 0. An `ok` that is not a boolean, `ok: true` with a failure, a failure without a
 * name or named `ok`, or one that does not say whether it ran, is a bug (70).
 */
export function storyExit(output: { ok: unknown; failure?: unknown; ran?: unknown; reason?: unknown; kind?: unknown; precondition?: unknown }): number {
  if (output.ran === "unknown") return EXIT.unknown;
  if (typeof output.ok !== "boolean") return EXIT.internal;
  if (output.ok) return output.failure === undefined ? EXIT.ok : EXIT.internal;
  if (typeof output.failure !== "string" || output.failure === "ok") return EXIT.internal;
  const ran = output.ran ?? "absent";
  const precondition = output.precondition as { kind?: unknown } | undefined;
  const kind = precondition?.kind ?? output.reason ?? output.kind;
  const match = (wanted: unknown) => {
    const rows = OUTCOME_TABLE.filter((row) => row.failure === output.failure && row.ran === wanted);
    return rows.find((candidate) => candidate.kind === kind) ?? rows.find((candidate) => candidate.kind === undefined);
  };
  const row = match(ran) ?? (ran === "no" ? match("absent") : undefined);
  if (row) return row.exit;
  if (ran === "yes") return EXIT.script;
  if (ran !== "no") return EXIT.internal;
  if (output.failure === "script") return EXIT.script;
  if (output.failure === "precondition") return kind === "schema" ? EXIT.script : EXIT.notSent;
  return EXIT.notRun;
}

/** `history resolve <runId>` (B-921 fills it): its context has the injected story seam, else one whose every method refuses B-930. */
async function historyResolve(ctx: Context, instance: string, runId: string): Promise<number> {
  const [{ resolve }, { NO_STORY_SEAM }] = await Promise.all([import("./history-resolve.js"), import("./story/cli/index.js")]);
  const result = await resolve(
    { instance, cwd: ctx.deps.cwd?.() ?? process.cwd(), storyId: null, deps: ctx.deps.story ?? NO_STORY_SEAM, env: ctx.deps.env },
    runId,
  );
  print(ctx, { ...result, command: "history resolve", ok: true, instance } as unknown as Output);
  return EXIT.ok;
}

/**
 * A not-built refusal thrown anywhere (a stub's NotBuiltError, a flag file's refusal) gets the `next` and `await` of the
 * story CLI's envelope, so every command that is not built yet answers one document (not-built.v1); undefined for any
 * other error.
 */
async function notBuiltDocument(envelope: Envelope): Promise<Output | undefined> {
  const { subject, ...shown } = envelope as Envelope & { reason?: unknown; notBuilt?: unknown; subject?: unknown };
  if (shown.reason !== "not-built" || typeof shown.notBuilt !== "string") return undefined;
  try {
    const { notBuiltEnvelope } = await import("./story/cli/index.js");
    // A flag file names what is not built (`the frame guard of run`); the field itself is not printed.
    const { next, await: waiting } = notBuiltEnvelope(typeof subject === "string" ? subject : envelope.command, shown.notBuilt);
    return { ...shown, next, await: waiting } as unknown as Output;
  } catch {
    return undefined;
  }
}

function truthyEnv(value: string | undefined): boolean {
  return Boolean(value) && !/^(0|false|no)$/i.test(value ?? "");
}

/**
 * Protected instances (the default for new profiles) refuse with exit 3 before any request.
 * The message steers to the user and never names the bypass flag; in CI it is refused
 * outright (R-24). An accident guard, not a security boundary (B-226 hardens it). With `ticket`
 * (a command that needs one there, OD-11) and no waiver in the profile, the message asks for the
 * ticket in the same turn as the confirmation.
 */
function guardProtected(ctx: Context, profile: InstanceProfile, action: string, ticket = false): void {
  if (!profile.protected) return;
  const { env } = ctx.deps;
  if (!ctx.values["allow-protected"]) {
    const askTicket = ticket && !profile.ticketWaiver ? ", and for the ticket (change or incident) it belongs to" : "";
    throw new ProtectedError(
      profile.name,
      `Instance "${profile.name}" is protected. Ask the user to confirm in chat that ${action} ${profile.name}${askTicket}. Do not add flags because of this message.`,
    );
  }
  if (truthyEnv(env.CI) || truthyEnv(env.GITHUB_ACTIONS)) {
    throw new ProtectedError(
      profile.name,
      `Instance "${profile.name}" is protected, and nothing is sent to a protected instance from CI or another automated environment.`,
    );
  }
}

/** The auth backoff's state folder, clock and bypass (B-108). */
function authBackoff(ctx: Context): { home: string; now: () => number; retryAuth: boolean } {
  return { home: ctx.home, now: ctx.deps.now, retryAuth: Boolean(ctx.values["retry-auth"]) };
}

function selectInstance(ctx: Context): InstanceProfile {
  return loadInstance(resolveInstanceName(ctx.values.instance, ctx.deps.env), ctx.deps.env);
}

/**
 * The run guard's call (B-919's seam; B-948 fills it from src/story/guard.ts, loaded on use): the
 * frame a run reads in. Without the story seam it is undefined: no frame registry exists before
 * B-908 and B-948, so no frame can be open, and every run is unchanged. With the seam the guard
 * is not built yet, so the run is refused, fail-closed, before its script is read or anything is sent.
 */
async function runFrame(ctx: Context): Promise<Frame | undefined> {
  if (!ctx.deps.story) return undefined;
  return notBuiltFlag("B-948", "the frame guard of run");
}

interface KnowledgeBuild extends FailureDetail {
  ok: boolean;
  failure?: string;
  message?: string;
  precondition?: Precondition;
  needsUserConfirmation?: false;
  stopRetrying?: true;
  ran?: Ran;
  cause?: NetworkCause;
  startedAt?: string;
  resumable?: true;
  resumedAt?: { dataset: string; page: number };
  refresh?: RefreshResult;
  pages?: PagesResult;
  published?: boolean;
  unchanged?: true;
  dir?: string;
  discoveredAt?: string;
  build?: string;
  buildId?: string;
  release?: string;
  domainSeparated?: boolean;
  domainScope?: DomainScope;
  sessionDomain?: DomainRef;
  durationMs?: number;
  counts?: Record<string, number>;
  identity?: IdentityOutput;
  warnings?: string[];
}

const identityOutput = ({ format: _format, ...identity }: InstanceIdentity): IdentityOutput => identity;

async function buildKnowledge(ctx: Context, profile: InstanceProfile, attribution: Attribution, domains: DomainChoice): Promise<KnowledgeBuild> {
  const { stderr } = ctx.io;
  const postHooks = discoverHooks({ command: "discover", id: attribution.id, writeMode: false, stderr });
  ctx.progress(`building knowledge for "${profile.name}"…`);
  const result = await discover(profile, {
    progress: ctx.progress,
    fetchImpl: ctx.deps.fetchImpl,
    attribution,
    domains: domains.reading,
    ...(domains.reason ? { domainsReason: domains.reason } : {}),
    ...(postHooks ? { postHooks } : {}),
    ...(ctx.deps.signal ? { signal: ctx.deps.signal } : {}),
    ...(ctx.values.resume ? { resume: true } : {}),
    ...(ctx.values.incremental ? { incremental: true, fullEveryDays: kbFullEveryDays(ctx.deps.env) } : {}),
    ...authBackoff(ctx),
  });
  const renamed = ctx.values.incremental ? kbMaxAgeWarning(ctx.deps.env) : undefined;
  if (renamed) result.warnings = [renamed, ...(result.warnings ?? [])];
  for (const warning of result.warnings ?? []) write(stderr, `ai-4-snow: warning: ${warning}\n`);
  if (!result.ok && result.precondition?.kind === "production") keepProduction(ctx, profile, result, result.live, result.refusedAt);
  if (!result.ok) {
    return {
      ok: false,
      failure: result.failure,
      message: result.message,
      ...failureDetail(result),
      ...(result.precondition ? { precondition: result.precondition } : {}),
      // As a run's refusal: the same command is refused again, and no confirmation of the user changes that.
      ...(result.refusedAt !== undefined ? { needsUserConfirmation: false as const, stopRetrying: true as const } : {}),
      ...(result.ran ? { ran: result.ran } : {}),
      ...(result.cause ? { cause: result.cause } : {}),
      ...(result.startedAt ? { startedAt: result.startedAt } : {}),
      ...(result.resumable ? { resumable: true } : {}),
      ...(result.warnings?.length ? { warnings: result.warnings } : {}),
    };
  }
  const { meta, identity } = result;
  // B-025: a discover binds the instance key's stores to the instance it read; a full one rebinds them.
  const bound: { warnings?: string[] } = {};
  afterRun(ctx, bound, "identity record not written", () => checkStoreIdentity(ctx, profile, meta.info.instanceId, bound, result.refresh.mode === "full"));
  // B-271: rebinding the stores confirms no class: another identity than the confirmed one raises it, as after a run.
  afterRun(ctx, bound, "class record not written", () => {
    const { instanceName, instanceId } = meta.info;
    const raised = observeRun(profile.name, meta.host, { instanceName, instanceId }, ctx.deps.env, { dataDir: ctx.home, now: ctx.deps.now });
    if (raised.length) bound.warnings = [...(bound.warnings ?? []), ...raised];
  });
  let sessionDomain: ReturnType<typeof sessionDomainField> = {};
  afterRun(ctx, bound, "session domain not named", () => {
    sessionDomain = sessionDomainField(ctx, profile.name, { id: meta.buildId, dir: result.dir }, meta);
  });
  return {
    ok: true,
    published: result.published,
    ...(result.published ? {} : { unchanged: true as const }),
    dir: result.dir,
    discoveredAt: meta.discoveredAt,
    build: meta.info.build,
    ...metaFields(meta),
    ...sessionDomain,
    durationMs: meta.durationMs,
    counts: meta.counts,
    ...(identity ? { identity: identityOutput(identity) } : {}),
    ...(result.resumedAt ? { resumedAt: result.resumedAt } : {}),
    refresh: result.refresh,
    ...(result.pages ? { pages: result.pages } : {}),
    warnings: [...(result.warnings ?? []), ...meta.warnings, ...(bound.warnings ?? [])],
  };
}

/** The B-305 fields of a build's meta as discover and kb status report them, with the domain scope (B-340). */
function metaFields(meta: KnowledgeMeta): { buildId?: string; release?: string; domainSeparated?: boolean; domainScope: DomainScope } {
  return {
    ...(meta.buildId && BUILD_ID.test(meta.buildId) ? { buildId: meta.buildId } : {}),
    ...(meta.release ? { release: meta.release } : {}),
    ...(typeof meta.domainSeparated === "boolean" ? { domainSeparated: meta.domainSeparated } : {}),
    domainScope: domainScopeOf(meta),
  };
}

/**
 * B-340: the discover's domain reading (src/flags/all-domains.ts). A refusal of `--all-domains`
 * (exit 3) is journaled as a `blocked` line, as the protected refusals are, then thrown.
 */
function discoverDomains(ctx: Context, profile: InstanceProfile): DomainChoice {
  try {
    return domainChoice(ctx.values, profile.name, classStateOf(ctx, profile).policy);
  } catch (error) {
    if (error instanceof CliError && error.exit === EXIT.notSent) journalPolicyRefusal(ctx, profile, "discover", error, { allDomains: true });
    throw error;
  }
}

/**
 * B-230: every command that reaches the instance calls it before its first request and its `started` line. An expired
 * authorisation record refuses each, and `discover` needs a valid one on `confidential` (exit 3, journaled as `blocked`).
 */
function refuseMandate(ctx: Context, profile: InstanceProfile, command: HistoryCommand): void {
  const error = mandateRefusal(classStateOf(ctx, profile).policy, profile.name, command);
  if (!error) return;
  if (!ctx.values["no-history"] && !ctx.values["dry-run"]) journalPolicyRefusal(ctx, profile, command, error, {});
  throw error;
}

/** The `blocked` line of a command the data policy refused, as a protected refusal has one. */
function journalPolicyRefusal(ctx: Context, profile: InstanceProfile, command: HistoryCommand, error: CliError, flags: Record<string, unknown>): void {
  historyWrite(ctx, profile, () => ({
    v: HISTORY_VERSION,
    kind: "blocked",
    id: newRunId(),
    at: new Date(ctx.deps.now()).toISOString(),
    command,
    instance: profile.name,
    decision: "blocked",
    failure: error.failure,
    message: error.message,
    flags: { allowProtected: Boolean(ctx.values["allow-protected"]), ...flags },
  }));
}

/** `run --scope <app>`: the policy's refusal where the class or the protection turns scoped runs off (B-271), else not built yet (B-220). */
function refuseScoped(ctx: Context, profile: InstanceProfile): never {
  const cell = classStateOf(ctx, profile).policy.scopedRuns;
  if (cell.on) throw new UsageError("scoped runs are not supported yet (gs.print is not allowed in scoped apps); run in global");
  const error = policyRefusal(
    cell.refusal,
    profile.name,
    "run the script in the global scope, or tell the user why it needs the application's: no flag unlocks it here",
  );
  if (!ctx.values["no-history"] && !ctx.values["dry-run"]) {
    // Any text can stand there: the line keeps an application's scope name or sys_id, nothing else.
    const scope = ctx.values.scope ?? "";
    journalPolicyRefusal(ctx, profile, "run", error, { scope: /^[a-z0-9_]{1,40}$/i.test(scope) ? scope : null });
  }
  throw error;
}

/** B-271: the class and role fields of `kb`'s tag line; fail closed for a name whose profile cannot be read. */
function kbClass(ctx: Context, name: string): { dataClass: DataClass; role: EnvironmentRole; warnings: string[] } {
  try {
    const state = classStateOf(ctx, { name });
    return { ...classFields(state), warnings: state.warnings };
  } catch {
    return { dataClass: "confidential", role: "undeclared", warnings: [] };
  }
}

/**
 * B-340: a build's domain names are shown only when the build kept them and the profile's class
 * still allows them (a class raised by hand after the build shows sys_ids).
 */
function domainNamesOf(ctx: Context, name: string, build: Snapshot | undefined): Map<string, string> {
  return domainNames(
    build ? readTsv(name, "domains", ctx.home, build) : [],
    domainNamesKept(name, ctx.home, build) && profileNamesDomains(name, ctx.deps.env, ctx.home, ctx.deps.now),
  );
}

/** B-611: the domain a domain-separated build was discovered in, named from its domains.tsv. */
function sessionDomainField(ctx: Context, name: string, build: Snapshot, meta: KnowledgeMeta): { sessionDomain?: DomainRef } {
  if (meta.domainSeparated !== true || !meta.info.sessionDomain) return {};
  return { sessionDomain: domainRef(domainNamesOf(ctx, name, build), meta.info.sessionDomain) };
}

/**
 * B-611: on a domain-separated instance (by its knowledge), the session domain the run's results
 * are scoped to, from the run's meta marker; undefined otherwise or when the marker named none.
 */
function runDomain(ctx: Context, name: string, known: ResolvedBuild["known"], result: { ran: string; live?: LiveIdentity }): DomainRef | undefined {
  const id = result.live?.sessionDomain;
  if (known?.meta?.domainSeparated !== true || !id || result.ran === "no") return undefined;
  return domainRef(domainNamesOf(ctx, name, known.build), id);
}

/** What `run --kb` settled: the check, and the current build, which the run reads whether `--kb` names it or not. */
interface KbChecked {
  check: KbCheck;
  build: Snapshot;
  meta: KnowledgeMeta | undefined;
  /** Only with `current: false` (B-330). */
  changed?: ChangedSince;
}

/**
 * `run --kb <build_id>` (KNW-18, B-330): the knowledge build the script was written from must be a
 * build of the instance that the current knowledge describes, and the run goes against the current
 * build, also when the one named is no longer current. Checked locally, before anything is sent.
 */
function checkKb(ctx: Context, profile: InstanceProfile, id: string): KbChecked {
  const name = profile.name;
  const hint = `pass the buildId that "ai-4-snow kb status -i ${name}" prints`;
  if (!BUILD_ID.test(id)) throw new UsageError(`--kb takes a knowledge build id such as 20260102T030405Z-3f9a1c, not "${id}"`, hint);
  const host = new URL(profile.baseUrl).host.toLowerCase();
  const current = kbCurrent(ctx, name);
  const changed = current?.build.id === id ? undefined : changedSinceKb(ctx, name, host, id, current);
  if (!current) throw unknownKb(id, name, hint);
  const { build, meta } = current;
  // The host is in instance.json and in meta.json: either is enough to refuse, so a lost instance.json opens nothing. A build
  // with neither is never the current one of a replaced id: changedSinceKb refused it, as nothing shows whose it is.
  for (const of of [readIdentity(name, ctx.home, build), meta && lineageEntry(meta, build.id)]) {
    if (of?.key && of.key !== instanceKey(host)) throw otherHost(id, of.host, name, host);
  }
  const stale = meta ? staleness(ctx, name, build, meta) : false;
  if (stale && stale.reason === "identity") {
    // What differs is instance text, and no refusal lists its message in `untrusted` (FIX-098).
    throw new KnowledgeError(
      `knowledge build ${build.id} no longer matches instance "${name}" (ai-4-snow kb status -i ${name} shows what differs). Nothing was sent`,
      staleAdvice("identity", name),
    );
  }
  return { check: { checked: id, current: changed === undefined }, build, meta, ...(changed === undefined ? {} : { changed }) };
}

const unknownKb = (id: string, name: string, hint: string): KnowledgeError =>
  new KnowledgeError(`no knowledge build ${id} is known for instance "${name}". Nothing was sent: look the schema up in its current knowledge`, hint);

const otherHost = (id: string, host: string, name: string, now: string): KnowledgeError =>
  new KnowledgeError(
    `knowledge build ${id} describes ${host}, but instance "${name}" now points at ${now}. Nothing was sent`,
    `ask the user whether to rebuild the knowledge: ai-4-snow discover -i ${name}`,
  );

/**
 * B-330: what changed since build `id`, which is not the current one. Exit 64 for an id that no
 * knowledge here held, for a build of another instance or one that nothing shows to be of this
 * one, and for a build that an older version of the masking masked (FIX-040).
 */
function changedSinceKb(ctx: Context, name: string, host: string, id: string, current: CurrentKnowledge | undefined): ChangedSince {
  const hint = `pass the buildId that "ai-4-snow kb status -i ${name}" prints`;
  const masked = (masking: number): KnowledgeError =>
    new KnowledgeError(
      `knowledge build ${id} of instance "${name}" was deleted because an older version of the masking masked it (masking ${masking}, now ${MASK_VERSION}). Nothing was sent: ` +
        (current ? `look the schema up in the current build and pass --kb ${current.build.id}` : `rebuild the knowledge: ai-4-snow discover -i ${name}`),
      current ? `the current build is ${current.build.id}` : hint,
    );
  const masking = deletedForMasking(name, id, ctx.home);
  if (masking !== undefined) throw masked(masking);
  const known = replacedBuild(name, id, current, ctx.home);
  if (!known) throw unknownKb(id, name, hint);
  if (known.same) {
    if (known.masking !== undefined && known.masking < MASK_VERSION) throw masked(known.masking);
    return known.changed;
  }
  if (known.owner !== name) {
    throw new KnowledgeError(
      `knowledge build ${id} is not a build of instance "${name}"; it is a build of "${known.owner}". Nothing was sent: look the schema up in the knowledge of the instance the script runs on`,
      hint,
    );
  }
  if (known.host !== undefined && instanceKey(known.host) !== instanceKey(host)) throw otherHost(id, known.host, name, host);
  throw new KnowledgeError(
    `knowledge build ${id} is not shown to be of the instance that the current knowledge of "${name}" describes: its instance_name or instance_id differs, or one of the two builds does not record it or cannot be read. Nothing was sent: look the schema up in the current knowledge`,
    hint,
  );
}

/** The `kb` field of a run with `--kb`: the check and, for a build that is not current, the build the run went against and what changed. */
const kbField = ({ check, build, changed }: KbChecked): RunKb => (changed === undefined ? check : { ...check, build_id: build.id, changed });

/**
 * B-315: the knowledge build the analyzer's KB rules check a script against: the `--kb` build
 * or the current one of the selected instance, and only while it describes the host the profile
 * points to (B-302), so a rule never reads another instance's schema. A build the instance no
 * longer matches (clone or reset) or that cannot be read is not used: the KB rules are skipped,
 * and `warnings` gets the reason (FIX-033).
 */
function analyzerKnowledge(
  ctx: Context,
  name: string,
  host: string,
  known: ResolvedBuild["known"],
  warnings: string[],
  access: KnowledgeAccess = {},
): SchemaKnowledge | undefined {
  // Without a usable meta.json the build is not read; resolveOnce warned of it.
  if (!known?.meta) return undefined;
  const { build } = known;
  let schema: Schema | undefined;
  let reason = "cannot be read";
  try {
    schema = openSchema(name, ctx.home, build, access);
    if (schema) {
      const identity = readIdentity(name, ctx.home, build);
      const stale = staleness(ctx, name, build, schema.meta);
      const otherHost = sameHost(schema.meta.host) !== host.toLowerCase() || (identity && identity.key !== instanceKey(host));
      if (!otherHost && !(stale && stale.reason === "identity")) {
        const unread = viewsUnread(schema.meta) ? { viewsUnread: true as const } : {};
        return { schema, build: schema.meta.buildId || build.id, ...(stale ? { stale: stale.detail } : {}), ...unread };
      }
      reason = otherHost ? "describes another host than the profile points at" : "no longer matches the instance (a clone or a reset)";
    }
  } catch {
    /* unreadable knowledge: the KB rules are skipped */
  }
  schema?.close();
  warnings.push(`knowledge build ${build.id} of instance "${name}" ${reason}: ${NOT_CHECKED}. ${rebuildAdvice(name)}`);
  return undefined;
}

/** The analyzer's knowledge with the Schema itself, to close (B-602: it may hold index.db open). */
type SchemaKnowledge = AnalyzerKnowledge & { schema: Schema };

/**
 * judgeScript with the instance's knowledge, released as soon as the verdict is in. Of a build
 * without tables.tsv (`gone`, FIX-033) every table reads as unknown. A script that reads is judged
 * without that claim. One that writes, or is sent with --write, is judged with it, so the damage
 * never lets through a write that the knowledge refuses. Of a build whose fields cannot be read
 * (`fieldsUnread`, FIX-255) no table is known to have no script field, so each write is WRITE-CODE.
 */
function judgeWith(
  usable: SchemaKnowledge | undefined,
  { gone, fieldsUnread, write }: Pick<ResolvedBuild, "gone" | "fieldsUnread"> & { write: boolean },
  judge: (knowledge: AnalyzerKnowledge | undefined) => Verdict,
): Verdict {
  const knowledge = usable && fieldsUnread ? { ...usable, fieldsUnread } : usable;
  try {
    if (knowledge && !write && gone.includes("tables")) {
      // Assigned, not defined: judgeScript reads the schema through a Proxy, which must be free to answer its own function.
      const schema = Object.assign(Object.create(knowledge.schema) as Schema, { hasTable: (name: string) => SCHEMA_NAME.test(name) });
      const verdict = judge({ ...knowledge, schema });
      if (verdict.mode === "read") return verdict;
    }
    return judge(knowledge);
  } finally {
    knowledge?.schema.close();
  }
}

/** `persist: false`: a command that writes nothing keeps a rebuilt row index in memory. */
type KnowledgeAccess = { persist?: boolean };

const READ_ONLY: KnowledgeAccess = { persist: false };

/** B-312: a build's staleness against the last live marker (live.json, or `live` just read) and its age. */
function staleness(
  ctx: Context,
  name: string,
  build: Snapshot,
  meta: KnowledgeMeta,
  live: LiveRecord | undefined = readLive(knowledgeDir(name, ctx.home)),
): Staleness {
  return assessStaleness({ meta, identity: readIdentity(name, ctx.home, build), live, now: ctx.deps.now() });
}

/**
 * After a run (B-312): judges the build the run resolved (FIX-033) by the run's live marker, sets
 * `kb` on the output, warns on a suspected clone (ARCH-16), then writes live.json and STALE.md.
 * Local only.
 */
function markLive(
  ctx: Context,
  profile: InstanceProfile,
  kb: KbChecked | undefined,
  known: ResolvedBuild["known"],
  result: { build?: string; live?: LiveIdentity; production?: "true" | "false"; policy?: SentRun["policy"] },
  output: RunOutput,
  sentAt: number | undefined,
): void {
  const name = profile.name;
  const host = new URL(profile.baseUrl).host;
  const root = knowledgeDir(name, ctx.home);
  const observed = liveRecord(host, ctx.deps.now(), result.build, result.live, result.production, sentAt, result.policy);
  const live = readLive(root, observed);
  const stale = known?.meta && staleness(ctx, name, known.build, known.meta, live);
  if (kb) output.kb = { ...kbField(kb), ...(stale === undefined ? {} : { stale }) };
  else if (known && stale !== undefined) output.kb = { build_id: known.build.id, stale };
  if (known && stale && stale.reason === "identity") {
    // What differs is instance text: it stays in kb.stale.detail, which `untrusted` lists (FIX-098).
    output.warnings = [
      ...(output.warnings ?? []),
      `the instance is not the one knowledge build ${known.build.id} was taken from (see kb.stale.detail); ${staleAdvice("identity", name)}`,
    ];
  }
  // STALE.md is about the current build, which --kb may not have named, or a discover published during the run.
  const now = liveKnowledge(ctx, name);
  if (!now?.meta) {
    // No build to judge, but what the run read of production is kept for `--raw` (FIX-139).
    if (observed) {
      mkdirSync(root, { recursive: true, mode: 0o700 });
      saveLive(root, observed);
    }
    return;
  }
  const { build: current, meta } = now;
  const currentStale = known?.build.id === current.id && stale !== undefined ? stale : staleness(ctx, name, current, meta, live);
  const key = readIdentity(name, ctx.home, current)?.key ?? name;
  recordLive(root, observed, currentStale ? staleMarkdown(name, key, meta.host, meta.buildId || current.id, currentStale) : undefined, meta.host);
}

/** FIX-005: voids the `probe --capabilities` record that the run's live marker contradicts, with or without knowledge. Local only. */
function voidStaleCapability(ctx: Context, profile: InstanceProfile, result: { build?: string; live?: LiveIdentity }): void {
  const host = new URL(profile.baseUrl).host;
  voidCapability(knowledgeDir(profile.name, ctx.home), liveRecord(host, ctx.deps.now(), result.build, result.live));
}

/**
 * B-025: binds the profile's instance key to its host and the instance_id its run reported, or
 * warns `stale=identity` when the key's stores belong to another instance (or another host behind
 * the same key); a full discover rebinds it and destroys the key's salt. The knowledge's own
 * handling is B-312's (and B-303's): its warning stands in for this one. Local only. Returns
 * whether the key's stores are the instance's own: only then does a run fingerprint its result.
 */
function checkStoreIdentity(
  ctx: Context,
  profile: InstanceProfile,
  instanceId: string | undefined,
  output: { warnings?: string[]; kb?: { stale?: Staleness } },
  rebind = false,
  onStale?: () => void,
): boolean {
  const key = storeKey(profile);
  const seen = bindIdentity(ctx.home, key, { host: new URL(profile.baseUrl).host, instanceId, profile: profile.name, now: ctx.deps.now, rebind });
  const warnings = [...(seen.notes ?? [])];
  if (seen.stale) onStale?.();
  if (seen.rebound) warnings.push(`this full discover bound the stores of instance key "${key}" to the instance it read, under a new fingerprint key`);
  if (seen.stale && !(output.kb?.stale && output.kb.stale.reason === "identity"))
    warnings.push(`stale=identity: ${seen.stale.detail}; ${staleAdvice("identity", profile.name)}`);
  if (warnings.length) output.warnings = [...(output.warnings ?? []), ...warnings];
  return !seen.stale;
}

/** Run warnings from the stored knowledge and the run's meta marker; no extra request. */
function knowledgeWarnings(
  profile: InstanceProfile,
  kb: KbChecked | undefined,
  meta: KnowledgeMeta | undefined,
  result: { ran: string; build?: string },
): string[] {
  const warnings: string[] = [];
  if (kb && meta && result.build && meta.platformBuild && result.build !== meta.platformBuild) {
    // Names no build tag: a warning is not listed in `untrusted`, `build` is (FIX-098).
    warnings.push(`the instance runs another platform build (see build) than knowledge build ${kb.build.id} was taken on; verify critical fields live`);
  }
  if (meta?.domainSeparated === true && result.ran !== "no") {
    warnings.push(`instance "${profile.name}" is domain separated: results and counts depend on the session's domain; say so when reporting them`);
  }
  return warnings;
}

/** Reads a build for one view, through index.db when it is usable (B-602), and closes it. */
function withKnowledge<T>(name: string, home: string, build: Snapshot, view: (kb: Knowledge) => T): T {
  const kb = openKnowledge(name, home, build);
  try {
    return view(kb);
  } finally {
    closeKnowledge(kb);
  }
}

/** Knowledge is built only by an explicit `discover` (R-05); run and probe just report it missing. */
function knowledgeReport(profile: InstanceProfile, meta: KnowledgeMeta | undefined): KnowledgeReport | undefined {
  if (meta) return undefined;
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

/** `check` analyses for the named (or default) instance when there is one; it never needs a profile. */
function checkTargetFlags(ctx: Context): { protected: boolean; ticketWaiver?: string; perfAllow?: string[] } {
  const name = ctx.values.instance ?? defaultInstanceName(ctx.deps.env);
  if (!name) return { protected: false };
  return loadProfileFlags(name, ctx.deps.env);
}

interface CheckConsent {
  /** The user confirms the run in chat. */
  confirmation: true;
  /** The user names the ticket (change or incident); false when the profile waives it. */
  ticket: boolean;
  ticketWaiver?: string;
}

/**
 * What `run` needs on a protected instance besides the script (OD-30, U16): the user's
 * confirmation in chat and the ticket, unless the profile waives it. `check` names it.
 */
function consentOf(waiver: string | undefined): CheckConsent {
  return { confirmation: true, ticket: !waiver, ...(waiver ? { ticketWaiver: waiver } : {}) };
}

/** Where the instance name came from: -i, AI4SNOW_INSTANCE, or the default set with `use`. */
function instanceSource(ctx: Context): "flag" | "env" | "default" {
  if (ctx.values.instance) return "flag";
  return ctx.deps.env.AI4SNOW_INSTANCE?.trim() ? "env" : "default";
}

/**
 * The §5.2 instance tag: one ASCII line first in every Markdown output, so an agent always
 * sees which instance and which build it is reading, and whether it is stale (B-312). Stale
 * knowledge gets a second line saying what to do.
 */
/** `ageDays`: how old the knowledge is, as information only; age never makes it stale (OD-16). */
function ageField(discoveredAt: string, now: number): { ageDays?: number } {
  const days = knowledgeAgeDays(discoveredAt, now);
  return days === undefined ? {} : { ageDays: days };
}

/** B-328: the full re-read interval, and when it ends for the current build. */
function fullReadFields(ctx: Context, meta: KnowledgeMeta): { fullEveryDays: number; nextFullReadAt?: string } {
  const fullEveryDays = kbFullEveryDays(ctx.deps.env);
  return { fullEveryDays, nextFullReadAt: nextFullReadAt(meta, fullEveryDays) };
}

/**
 * B-250: the warning for a build masked by an older version (none for a current one). `kb`
 * masks its values again before it shows them, but its files may still hold what the current
 * masking hides; a discover rewrites them.
 */
function maskingWarnings(name: string, meta: KnowledgeMeta): string[] {
  if (meta.masking !== undefined && meta.masking > MASK_VERSION) {
    return [`the knowledge of "${name}" was built by a newer ai-4-snow (masking ${meta.masking}, this one has ${MASK_VERSION}): update ai-4-snow`];
  }
  if (meta.masking === MASK_VERSION) return [];
  return [
    `the knowledge of "${name}" was built before the current masking of secrets (version ${MASK_VERSION}): kb masks its values again when it shows them, but its files may still hold secrets; rebuild it: ai-4-snow discover -i ${name}`,
  ];
}

function tagLine(ctx: Context, name: string, host: string, source: string, build: Snapshot | undefined, meta: KnowledgeMeta, stale: Staleness): string {
  const key = readIdentity(name, ctx.home, build)?.key ?? name;
  const inForce = kbClass(ctx, name);
  const tag = instanceTag({
    instance: key,
    host,
    build: meta.buildId || build?.id || "unknown",
    release: meta.release || "unknown",
    stale: stale ? stale.reason : "no",
    profile: name,
    source: source === "default" ? "default" : undefined,
    domains: domainScopeOf(meta),
    dataClass: inForce.dataClass,
    role: inForce.role,
  });
  const advice = stale ? `[ai4snow] ${staleAdvice(stale.reason, name).replace(/[^\x20-\x7e]/g, "_")}\n` : "";
  const masking = [...inForce.warnings, ...maskingWarnings(name, meta)].map((warning) => `[ai4snow] ${warning.replace(/[^\x20-\x7e]/g, "_")}\n`);
  return `${tag}\n${advice}${masking.join("")}`;
}

/** Run fields whose text comes from the instance (B-214, FIX-098). */
const RUN_UNTRUSTED = [
  ...["result", "error", "precondition", "platformError", "platformLog", "platformMessages", "logs", "domain", "resultCapped"],
  ...["build", "live", "capture", "excerpt", "scope"],
] as const;

/** Whether `kb` holds instance text: its `stale.detail` quotes what the instance reported, or its `changed` names tables. */
const kbQuotes = (kb: RunKb | undefined): boolean => Boolean(kb?.stale) || typeof kb?.changed === "object";

/** A run document with its instance text marked. */
function markRun(output: RunOutput): RunOutput {
  return markUntrusted(output, kbQuotes(output.kb) ? [...RUN_UNTRUSTED, "kb"] : RUN_UNTRUSTED);
}

/** B-028: a write run's handles, as the run document and the `finished` line carry them; `historyId` is already there. */
function handleFields(
  handles: Handles,
): Pick<RunOutput, "rollbackContext" | "reversible" | "rollbackUntil" | "rollbackUntilSource" | "historyExpires" | "historyExpiresSource"> {
  return {
    ...(handles.rollbackContext ? { rollbackContext: handles.rollbackContext } : {}),
    reversible: handles.reversible,
    rollbackUntil: handles.rollbackUntil,
    ...(handles.rollbackUntilSource ? { rollbackUntilSource: handles.rollbackUntilSource } : {}),
    historyExpires: handles.historyExpires,
    ...(handles.historyExpiresSource ? { historyExpiresSource: handles.historyExpiresSource } : {}),
  };
}

/** FIX-035 (OD-32): `next` of a read-mode run whose outcome marker came back without the closing marker. */
const READ_UNCONFIRMED_NEXT =
  "The script is read-only, so it may be run again as it is: the page may have been cut short before the wrapper's closing marker, " +
  "so its output is unconfirmed. If the same cut repeats, return less (aggregate, setLimit, fewer fields).";

/**
 * B-279: what to do after a failure the wrapper proved before the script's first line (`ran: "no"`):
 * nothing was written, so nothing needs checking. A syntax error or a missing name is fixed and the
 * run repeated; any other precondition is a decision that editing the script does not change.
 */
function notStartedNext(result: { precondition?: Precondition }): string {
  const { precondition } = result;
  if (!precondition) return "Fix the syntax error named in error, then run the script again: nothing ran, so nothing was written.";
  if (precondition.kind === "schema") {
    return "Fix the names in precondition.missing (suggestions say what the instance has), then run the script again: nothing ran, so nothing was written.";
  }
  return `Nothing ran: the check ${precondition.kind} refused the run before the script's first line. Do not retry it unchanged.`;
}

/**
 * B-242: the masked document of a spill as an object of the instance's store, and what the summary says of it: its name,
 * the number of parts at `limit`, and how to read one (after the run's own `next`). The object is a copy for reading
 * back in parts: a store that cannot be written is a warning, and the file stays as it is.
 */
function keepSpillObject(
  ctx: Context,
  profile: OutProfile,
  maskedText: string,
  limit: number,
  runNext: string | undefined,
): { object?: string; parts?: number; next?: string; warnings: string[] } {
  try {
    const key = spillKeyOf(ctx, profile.name);
    if (!key) return { warnings: [`the spill object of "${profile.name}" was not written: its key cannot be read or made`] };
    // Only what is read back in parts, so the same result and logs are the same object whatever the run's timing.
    const document = JSON.parse(maskedText) as { result?: unknown; returned?: boolean; logs?: unknown };
    const content = { returned: document.returned === true, result: document.result, ...(document.logs ? { logs: document.logs } : {}) };
    const object = putObject({ home: ctx.home, instance: profile.name, kind: "spill", key, maskVersion: MASK_VERSION, now: ctx.deps.now() }, content);
    const read = `ai-4-snow history show ${object} --part 1 -i ${profile.name}`;
    return {
      object,
      parts: partsOf(content, limit).length,
      next: `${runNext ? `${runNext} ` : ""}Read the document in parts: ${read} (then --part 2 and on).`,
      warnings: [],
    };
  } catch (error) {
    return { warnings: [`the spill object was not written (${(error as { code?: string }).code ?? (error as Error).message})`] };
  }
}

/** B-242: the objects of the instance's spill store that its class keeps for a limited time are deleted once older than it. Never fails the command. */
function sweepSpillObjects(ctx: Context, name: string): void {
  try {
    sweepExpired(ctx.home, name, "spill", outProfileOf(ctx, name).policy.sinks.spill.maxAgeMs, ctx.deps.now());
  } catch {
    // an object that cannot be removed stays; the next command tries again
  }
}

/** The key that names the spill objects of an instance: derived for its profile name, so `forget` ends it with the instance's salt. */
function spillKeyOf(ctx: { home: string; deps: Pick<CliDeps, "env" | "platform"> }, name: string): Buffer | undefined {
  try {
    return deriveKey("spill", name.toLowerCase(), { configDir: pathsFor(ctx.deps.env, ctx.deps.platform).configDir, dataDir: ctx.home })?.key;
  } catch {
    return undefined;
  }
}

/**
 * Prints a run document, or spills it: above the stdout budget, or with --out, the full
 * document goes to a file and stdout gets a summary (shape, first items, path) that keeps what
 * decides the next step (B-275). A dry run's document goes the same way. The script already ran,
 * or a dry run's exit is its verdict's, so a failing spill is a warning, never the exit code.
 * `profile` says where the document may go: for a run that was sent, by what it reported too (B-959).
 */
function printRun(ctx: Context, output: RunOutput, limit: number, profile = outProfileOf(ctx, output.instance)): void {
  const verbose = Boolean(ctx.values.verbose);
  const bytes = Buffer.byteLength(render(output, { verbose }));
  if (!ctx.values.out && bytes <= limit) return print(ctx, output);
  const full = render(output, { verbose: true });
  const masked = maskedRun(output, output.host ?? "");
  const maskedText = render(masked, { verbose: true });
  const { file, warnings } = writeRunFile(ctx, profile, full, maskedText);
  if (!file) {
    output.warnings = [...(output.warnings ?? []), ...warnings];
    return print(ctx, output);
  }
  sweepSpillObjects(ctx, profile.name);
  const kept = output.ok && output.returned ? keepSpillObject(ctx, profile, maskedText, limit, output.next) : { warnings: [] };
  warnings.push(...kept.warnings);
  for (const warning of warnings) write(ctx.io.stderr, `ai-4-snow: warning: ${warning}\n`);
  const summary: RunSummaryOutput = {
    v: 1,
    command: "run",
    ok: output.ok,
    ...(output.failure ? { failure: output.failure } : {}),
    ...(output.reason ? { reason: output.reason } : {}),
    ...(output.message ? { message: output.message } : {}),
    // A failed write's instruction never stays behind in the file (B-255), nor a dry run's (B-275).
    ...((kept.next ?? output.next) ? { next: kept.next ?? output.next } : {}),
    ...(output.writesMayHaveCommitted ? { writesMayHaveCommitted: true as const } : {}),
    ...(output.stopRetrying ? { stopRetrying: true as const } : {}),
    ...(output.needsUserConfirmation === false ? { needsUserConfirmation: false as const } : {}),
    // B-275: the run's own hint stays `hint`; the spill's advice is `spillHint`.
    ...(output.cause ? { cause: output.cause } : {}),
    ...(output.hint ? { hint: output.hint } : {}),
    ...(output.excerpt !== undefined ? { excerpt: output.excerpt } : {}),
    instance: output.instance,
    ran: output.ran,
    ...(output.cancel ? { cancel: output.cancel } : {}),
    returned: output.returned,
    truncated: true,
    out: file,
    ...(kept.object ? { object: kept.object, parts: kept.parts } : {}),
    bytes: Buffer.byteLength(full),
    ...(output.returned ? { resultShape: resultShape(output.result) } : {}),
    // A dry run's file is no result to narrow: it holds the whole dry run, with the posted text when it was shown; --out
    // writes it at any budget, so no larger one prints it then.
    spillHint: output.dryRun ? dryRunSpillHint({ wrapped: output.wrapped !== undefined, out: Boolean(ctx.values.out) }) : SPILL_HINT,
    ...(output.redactions ? { redactions: output.redactions } : {}),
    ...(output.error ? { error: output.error } : {}),
    ...(output.precondition ? { precondition: output.precondition } : {}),
    ...(output.analysis ? { analysis: output.analysis } : {}),
    // The platform's line, the failure when no marker came back; its other lines (platformLog) never are, and stay in the file.
    ...(output.platformError !== undefined ? { platformError: output.platformError } : {}),
    ...(output.platformMessages ? { platformMessages: output.platformMessages } : {}),
    ...(output.warnings || warnings.length ? { warnings: [...(output.warnings ?? []), ...warnings] } : {}),
    ...(output.build ? { build: output.build } : {}),
    ...(output.live ? { live: output.live } : {}),
    ...(output.domain ? { domain: output.domain } : {}),
    ...(output.capture ? { capture: output.capture } : {}),
    ...(output.instanceTime ? { instanceTime: output.instanceTime } : {}),
    ...(output.kb ? { kb: output.kb } : {}),
    ...(output.historyId && output.reversible ? { historyId: output.historyId } : {}),
    ...(output.rollbackContext ? { rollbackContext: output.rollbackContext } : {}),
    ...(output.reversible ? { reversible: output.reversible } : {}),
    ...(output.rollbackUntil ? { rollbackUntil: output.rollbackUntil } : {}),
    ...(output.rollbackUntilSource ? { rollbackUntilSource: output.rollbackUntilSource } : {}),
    ...(output.historyExpires ? { historyExpires: output.historyExpires } : {}),
    ...(output.historyExpiresSource ? { historyExpiresSource: output.historyExpiresSource } : {}),
    // B-275: what a dry run shows the user to approve, but its `wrapped`, which only the file holds.
    ...(output.dryRun ? { dryRun: true as const } : {}),
    ...(output.mode ? { mode: output.mode } : {}),
    ...(output.target ? { target: output.target } : {}),
    ...(output.scriptHash ? { scriptHash: output.scriptHash } : {}),
    ...(output.inputHash ? { inputHash: output.inputHash } : {}),
    ...(output.approveHash ? { approveHash: output.approveHash } : {}),
    durationMs: output.durationMs,
    ...(output.host ? { host: output.host } : {}),
  };
  if (output.returned) {
    const shown = preview(output.result);
    // The preview must not undo the budget: drop it when it alone takes half.
    if (Buffer.byteLength(JSON.stringify(shown)) <= limit / 2) summary.preview = shown;
  }
  // Every kept field the full document lists in `untrusted` stays listed (render lists `analysis` as it does there), and the preview.
  const marked = markUntrusted(summary, ["preview"]);
  const listed = (output.untrusted ?? []).filter((field) => field in marked && !marked.untrusted?.includes(field));
  if (listed.length) marked.untrusted = [...(marked.untrusted ?? []), ...listed];
  // B-275 cuts only the findings: a summary still above the budget after that is printed as it is, the file holding it all.
  if (marked.analysis && Buffer.byteLength(render(marked, { verbose })) > limit) marked.analysis = namedFindings(marked.analysis);
  print(ctx, marked);
}

/**
 * B-275: an analysis whose findings keep only what names them, their rule, action and line, for a spill summary
 * that is above the budget by itself; the rest of the analysis (its knowledge object included) stays as it is.
 */
function namedFindings(analysis: Record<string, unknown>): Record<string, unknown> {
  const { findings } = analysis;
  if (!Array.isArray(findings)) return analysis;
  return { ...analysis, findings: findings.map(({ rule, action, line }: Pick<Finding, "rule" | "action" | "line">) => ({ rule, action, line })) };
}

interface Moved {
  item: string;
  from: string;
  to: string;
}

/** Moves one entry; a rename across volumes falls back to copy + remove. */
function moveEntry(from: string, to: string): void {
  mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
  try {
    renameSync(from, to);
  } catch (error) {
    if ((error as { code?: string }).code !== "EXDEV") throw error;
    cpSync(from, to, { recursive: true, preserveTimestamps: true });
    rmSync(from, { recursive: true, force: true });
  }
}

/** Entries of the old single-folder layout that are still there, with their new places. */
function legacyEntries(ctx: { deps: CliDeps }): Moved[] {
  const { configDir, dataDir, legacyDir } = pathsFor(ctx.deps.env, ctx.deps.platform);
  const entries: Moved[] = [];
  for (const item of LEGACY_DATA) {
    const from = path.join(legacyDir, item);
    const to = path.join(dataDir, item);
    if (from !== to && existsSync(from)) entries.push({ item, from, to });
  }
  for (const item of LEGACY_CONFIG) {
    const from = path.join(legacyDir, item);
    const to = path.join(configDir, item);
    if (from !== to && existsSync(from)) entries.push({ item, from, to });
  }
  return entries;
}

/**
 * Runs the protected guard; a refusal is recorded as a blocked history line, then rethrown. A run's
 * line keeps an HMAC of its script and of each `--file` (`sent`), never a plain hash (B-239).
 */
function guardAndRecord(
  ctx: Context,
  profile: InstanceProfile,
  command: HistoryCommand,
  action: string,
  flags: Record<string, unknown>,
  ticket = false,
  sent?: Sent,
): void {
  try {
    guardProtected(ctx, profile, action, ticket);
  } catch (error) {
    if (error instanceof ProtectedError && !ctx.values["no-history"]) {
      const key = sent ? journalKeyOf(ctx, profile) : undefined;
      historyWrite(ctx, profile, () => ({
        v: HISTORY_VERSION,
        kind: "blocked",
        id: newRunId(),
        at: new Date(ctx.deps.now()).toISOString(),
        command,
        instance: profile.name,
        decision: "blocked",
        failure: error.failure,
        message: error.message,
        flags: journalFlags(flags, key, sent?.contents),
        ...(key && sent ? { scriptHmac: keyedFingerprint(key, sent.script) } : {}),
      }));
    }
    throw error;
  }
}

/**
 * OD-11 (B-227): on a protected instance every run is journaled before it is sent, goes through
 * the wrapper and keeps the load guard. These flags would skip one of them: exit 64 before
 * anything is read or sent. The message names only the flags given.
 */
function refuseOnProtected(ctx: Context, isProtected: boolean): void {
  if (!isProtected) return;
  const given = (["no-history", "raw", "allow-heavy"] as const).filter((flag) => ctx.values[flag]).map((flag) => `--${flag}`);
  if (!given.length) return;
  throw new UsageError(
    `${given.join(" and ")} ${given.length > 1 ? "are" : "is"} refused on a protected instance: every run there is journaled, wrapped and load-guarded. Drop ${given.length > 1 ? "them" : "it"}.`,
  );
}

/**
 * The ticket of a command that posts to the instance (OD-11, B-227): `--ticket`, else, on a
 * protected instance, the profile's SN_TICKET_WAIVER, which a person wrote (`waiver`).
 */
function ticketOf(ctx: Context, profile: InstanceProfile): { ticket?: string; waiver?: string } {
  const ticket = sanitiseReason(ctx.values.ticket ?? "");
  if (ticket) return { ticket };
  return profile.protected && profile.ticketWaiver ? { waiver: profile.ticketWaiver } : {};
}

/**
 * OD-11 (B-227): a confirmed command on a protected instance needs a ticket (or the profile's
 * waiver), checked before anything is read or sent; the message names only --ticket. A given
 * `--ticket` must be ticket IDs on every profile (`checkTicket`).
 */
function requireTicket(ctx: Context, profile: InstanceProfile): void {
  if (ctx.values.ticket !== undefined) checkTicket(ctx.values.ticket);
  const { ticket, waiver } = ticketOf(ctx, profile);
  if (profile.protected && ctx.values["allow-protected"] && !ticket && !waiver) {
    throw new UsageError(
      'a confirmed run on a protected instance needs --ticket "<the change or incident the user named>"',
      "ask the user for it in the same message as the confirmation; never invent one",
    );
  }
}

/** One ticket ID (the lead's decision on OD-30): an ASCII letter or digit, then letters, digits and `. _ : # / -`. */
const TICKET_ID = /^[A-Za-z0-9][A-Za-z0-9._:#/-]*$/;
const TICKET_MAX = 120;
const TICKET_HINT = "a ticket ID such as CHG0012345; ask the user for it";

/**
 * Ticket IDs that only stand in for one (OD-30), compared case-insensitively on their letters
 * and digits (`N/A.` is `na`, `to-do` is `todo`); only x's or only zeros are placeholders too.
 */
const PLACEHOLDER_IDS: ReadonlySet<string> = new Set(
  (
    "na none nil null nothing no not tbd tba tbc todo test testing tmp temp pending unknown dummy placeholder " +
    "sample example missing empty blank undefined ticket tickets change incident chg inc id ref number waiver " +
    "noticket notickets notapplicable notavailable notprovided notrequired notneeded noneprovided noneneeded " +
    "readonly read user userconfirmed confirmed ask askuser asked later"
  ).split(" "),
);

/** A `--ticket` as checkTicket reads it: after NFKC, without invisible characters, trimmed. */
const ticketValue = (raw: string): string =>
  raw
    .normalize("NFKC")
    .replace(/\p{Cf}+/gu, "")
    .trim();

/**
 * The ticket IDs of a `--ticket` as checkTicket reads them: its value split on commas, each ID
 * trimmed; none when only whitespace is left. The guard shim (tools/guard/, B-142) reads them so
 * too, so a character that NFKC folds into a comma separates two IDs there as it does here.
 */
export function ticketIds(raw: string): string[] {
  const value = ticketValue(raw);
  return value ? value.split(",").map((id) => id.trim()) : [];
}

/**
 * A `--ticket` is one or more ticket IDs separated by commas (OD-30; the lead's decision after
 * the security review): after NFKC and without invisible characters, at most 120 characters
 * before any truncation, and each ID matches {@link TICKET_ID}, so no sentence, no space inside
 * an ID and no look-alike letter passes. An ID that is a placeholder exits 64 too, and one that
 * starts with `waived` is reserved: in the trailer `ticket: waived` marks the profile's waiver.
 * Whitespace only counts as no ticket. Exit 64 on every profile, before anything is sent. The guard
 * shim (tools/guard/, B-142) checks the ticket of a run it lets through with it too.
 */
export function checkTicket(raw: string): void {
  const value = ticketValue(raw);
  if (!value) return;
  if (value.length > TICKET_MAX) throw new UsageError(`--ticket is longer than ${TICKET_MAX} characters: give the ticket ID`, TICKET_HINT);
  const ids = ticketIds(raw);
  if (!ids.every((id) => TICKET_ID.test(id))) {
    throw new UsageError("--ticket takes ticket IDs: letters and digits, then . _ : # / - (no spaces), several separated by commas", TICKET_HINT);
  }
  for (const id of ids) {
    if (id.toLowerCase().startsWith("waived")) {
      throw new UsageError('--ticket "waived" is reserved: only the profile waives a ticket. Give the change or incident the user named.', TICKET_HINT);
    }
    const letters = id.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (PLACEHOLDER_IDS.has(letters) || /^x+$/.test(letters) || /^0+$/.test(letters)) {
      throw new UsageError(`--ticket "${id}" is a placeholder, not a change or incident`, TICKET_HINT);
    }
  }
}

/**
 * OD-30: a protected instance refuses a process with certificate checks off (or allowed off),
 * with a risky node flag in NODE_OPTIONS or on node's command line, or with a command argument
 * that names a node config file (http.ts); exit 64 before anything is sent.
 */
function refuseInsecureTransport(ctx: Context, profile: InstanceProfile): void {
  if (!profile.protected) return;
  const problem = protectedTransportProblem(ctx.deps.env, ctx.deps.execArgv ?? [], ctx.args);
  if (problem) throw new ConfigError(problem.message, problem.hint);
}

/** Discover and probe on a protected instance whose ticket the profile waived: the waiver, shown in `target` (B-227). */
function waivedTarget(ctx: Context, profile: InstanceProfile, waiver: string | undefined): { target?: WaivedTarget } {
  if (!waiver) return {};
  const host = new URL(profile.baseUrl).host;
  const production = productionView(ctx.home, profile.name, host);
  return { target: { host, protected: true, ...classFields(classStateOf(ctx, profile)), production, ticketWaiver: waiver } };
}

/** FIX-158: the target was built before the request; its `production` is what the answer said, or what the command recorded of it. */
function refreshProduction(ctx: Context, profile: InstanceProfile, output: { target?: { production: ProductionView } }, observed?: ProductionView): void {
  if (output.target) output.target = { ...output.target, production: productionView(ctx.home, profile.name, new URL(profile.baseUrl).host, observed) };
}

/** B-271: the class, role and policy in force for the profile (src/flags/add.ts). */
function classStateOf(ctx: Context, profile: Pick<InstanceProfile, "name">): ReturnType<typeof classOf> {
  return classOf(profile.name, ctx.deps.env, ctx.home, ctx.deps.now);
}

/** Where a run document of this profile may go now (B-959). */
function outProfileOf(ctx: Context, name: string): OutProfile {
  return outProfile(name, () => classStateOf(ctx, { name }));
}

/** What bringing the data classes up to date removed, in the output too: stderr alone is easily missed. */
function addClassWarnings(ctx: Context, output: { warnings?: string[] }): void {
  if (ctx.classWarnings.length) output.warnings = [...(output.warnings ?? []), ...ctx.classWarnings];
}

/** Records the class a profile declares before its first request (confirmDeclared); a record that cannot be written is a warning, and the next command tries again. */
function rememberClass(ctx: Context, profile: InstanceProfile): void {
  afterRun(ctx, {}, "class record not written", () => confirmDeclared(profile.name, ctx.deps.env, classSteps(ctx)));
}

/** What a class change needs of the CLI: its folders, its clock and the journal (B-271). */
function classSteps(ctx: Pick<Context, "deps" | "io" | "home">): ClassSteps {
  const { env, platform, now } = ctx.deps;
  return {
    dataDir: ctx.home,
    configDir: pathsFor(env, platform).configDir,
    cwd: () => ctx.deps.cwd?.() ?? process.cwd(),
    now,
    journal: (name, line) => void appendHistory(name, line, ctx.home, historyOptions(ctx)),
  };
}

/** What a run or a probe sends, for the fingerprints its journal lines keep (B-239). */
interface Sent {
  /** The script as sent. */
  script: string;
  /** B-017's input record of a run: the journal keeps an HMAC of the text its `inputHash` is the SHA-256 of. */
  input?: InputRecord;
  /** Each `--file`'s bytes, by its name. */
  contents?: Readonly<Record<string, Uint8Array>>;
}

/**
 * B-239: the history key of a line written before the run has a result (a `started` or `blocked`
 * line). The instance key is bound to the profile's host first (bindIdentity, without an
 * instance_id, which only the run reports and the run's own check adds), so the key is created
 * under a binding and the check after the run keeps it; a binding to another host gives no key (the
 * run's check reports it). The binding's notes are warnings (stderr and `warnings`). Undefined
 * when the key cannot be read or made: the line then has no fingerprint.
 */
function journalKeyOf(ctx: Context, profile: InstanceProfile, warnings?: string[]): DerivedKey | undefined {
  try {
    const key = storeKey(profile);
    const seen = bindIdentity(ctx.home, key, { host: new URL(profile.baseUrl).host, profile: profile.name, now: ctx.deps.now });
    for (const note of seen.notes ?? []) {
      warnings?.push(note);
      write(ctx.io.stderr, `ai-4-snow: warning: ${note}\n`);
    }
    if (seen.stale) return undefined;
    return deriveKey("history", key, { configDir: pathsFor(ctx.deps.env, ctx.deps.platform).configDir, dataDir: ctx.home });
  } catch {
    return undefined;
  }
}

/**
 * B-239: a line's flags as the journal keeps them: each `--file` by its name, its length and an
 * HMAC of its bytes under `key` (none without a key), never its text or a plain hash.
 */
function journalFlags(flags: Record<string, unknown>, key: DerivedKey | undefined, contents?: Sent["contents"]): Record<string, unknown> {
  const files: unknown = flags.files;
  if (!Array.isArray(files)) return flags;
  return {
    ...flags,
    files: (files as { name: string; bytes: number }[]).map((file): JournalFile => {
      const bytes = contents?.[file.name];
      return { name: file.name, bytes: file.bytes, ...(key && bytes ? { hmac: keyedFingerprint(key, bytes) } : {}) };
    }),
  };
}

/**
 * A command's `started` line; a run's keeps an HMAC of the input its dry run prints the hash of
 * (B-017, B-239), and a run's or a probe's an HMAC of its script and the `nonceTag` of the nonce
 * its POST is wrapped with, never the nonce (B-020). No plain hash: every fingerprint is
 * `<keyId>:<hex>` under the instance key's history key, and a line without that key has none.
 */
function startedLine(
  ctx: Context,
  profile: InstanceProfile,
  command: HistoryCommand,
  id: string,
  flags: Record<string, unknown>,
  sent?: Sent,
  tag?: string,
  warnings?: string[],
): Parameters<typeof appendHistory>[1] {
  const { ticket, waiver } = ticketOf(ctx, profile);
  const key = sent ? journalKeyOf(ctx, profile, warnings) : undefined;
  const inForce = classStateOf(ctx, profile);
  return {
    v: HISTORY_VERSION,
    kind: "started",
    id,
    at: new Date(ctx.deps.now()).toISOString(),
    command,
    instance: profile.name,
    host: new URL(profile.baseUrl).host,
    user: profile.user,
    cliVersion: packageVersion(),
    ...classFields(inForce),
    ...authIdField(inForce.policy),
    flags: journalFlags(flags, key, sent?.contents),
    reason: ctx.values.reason === undefined ? null : sanitiseReason(ctx.values.reason) || null,
    ticket: ticket ?? null,
    ...(waiver ? { ticketWaiver: waiver } : {}),
    ...(key && sent?.input ? { inputHmac: keyedFingerprint(key, signedText("input", sent.input)) } : {}),
    ...(tag !== undefined ? { nonceTag: tag } : {}),
    ...(sent ? { ...(key ? { scriptHmac: keyedFingerprint(key, sent.script) } : {}), script: sent.script } : {}),
  };
}

/**
 * OD-30, B-277: the `started` line of a sign-in that posts no script (`probe`, `doctor --online`),
 * written before the request on every profile. On a protected instance B-227's write-ahead rule
 * applies: a line that cannot be written returns `failure`, and nothing signs in; elsewhere it is
 * a warning, and `file` stays unset. With --no-history (`probe`'s, which a protected instance
 * refuses earlier) no line is written.
 */
function signInStarted(ctx: Context, profile: InstanceProfile, command: HistoryCommand, id: string): { file?: string; failure?: WriteAheadFailure } {
  const flags = { allowProtected: Boolean(ctx.values["allow-protected"]) };
  return journalAhead(ctx, profile, () => startedLine(ctx, profile, command, id, flags), false);
}

/**
 * The `finished` line of such a sign-in: its outcome (nothing ran), under its `started` line's id.
 * Written only when that line was (`file`), so none stands without it (B-277).
 */
function signInFinished(ctx: Context, id: string, result: ProbeResult): Parameters<typeof appendHistory>[1] {
  return {
    v: HISTORY_VERSION,
    kind: "finished",
    id,
    at: new Date(ctx.deps.now()).toISOString(),
    outcome: { ok: result.ok, ...(result.failure ? { failure: result.failure } : {}), ran: result.ran },
    durationMs: result.durationMs,
  };
}

/** The profile `doctor --online` signs in to, or undefined when it does not load (the profile check reports why). */
function onlineProfile(ctx: Context): InstanceProfile | undefined {
  try {
    return selectInstance(ctx);
  } catch (error) {
    // FIX-018: a profile the file system does not let us read, too.
    if (error instanceof ConfigError || fileErrorCode(error) !== undefined) return undefined;
    throw error;
  }
}

/**
 * What the trailer of every script a command posts carries (B-215, B-257): its history id,
 * --reason and --ticket; `ticket: waived` when the profile waived the ticket (B-227). `policy` is
 * what the analyzer let through of a run (B-273).
 */
function attributionOf(ctx: Context, profile: InstanceProfile, command: Attribution["command"], id: string, policy?: PolicyTrail): Attribution {
  const { ticket, waiver } = ticketOf(ctx, profile);
  return {
    version: packageVersion(),
    command,
    id,
    reason: ctx.values.reason,
    ticket: ticket ?? (waiver ? "waived" : undefined),
    ...(policy ? { policy } : {}),
  };
}

/**
 * R-26: a confirmed run on a protected instance needs a reason, checked before anything is
 * read or sent. The message names only --reason (B-011: no text names the protected flag).
 */
function requireReason(ctx: Context): void {
  if (ctx.values["allow-protected"] && !hasReasonText(ctx.values.reason)) {
    throw new UsageError('a confirmed run on a protected instance needs --reason "<why the run is needed>"');
  }
}

/** The environment the local-file guard resolves ai-4-snow's folders from, and the working folder (B-251). */
function fileGuard(ctx: Context): FileGuardOptions {
  return { env: ctx.deps.env, platform: ctx.deps.platform, cwd: ctx.deps.cwd?.() ?? process.cwd() };
}

/** The policy flags from the command line (--write, --allow, --force, the protected confirmation, --reason). */
function policyFlagsOf(ctx: Context): PolicyFlags {
  const allow = (ctx.values.allow ?? "")
    .split(",")
    .map((rule) => rule.trim())
    .filter(Boolean);
  return {
    write: Boolean(ctx.values.write),
    allow,
    force: Boolean(ctx.values.force),
    allowProtected: Boolean(ctx.values["allow-protected"]),
    ...(ctx.values["allow-heavy"] ? { allowHeavy: true } : {}),
    ...(ctx.values.reason !== undefined ? { reason: ctx.values.reason } : {}),
  };
}

/** A finding as printed: without its snippet when the script's text may not be shown. */
type ShownFinding = Omit<Finding, "snippet"> & { snippet?: string };

/**
 * Masks findings about `script` before they are printed (B-251). The snippet is script text
 * (the analyzer masks it before it cuts the window, and it is masked again here); the message,
 * fix and suggestions are the rule's own text, where only credential forms, quoted secret values
 * of the script and the words of the secret value the finding sits in are masked. An edit that
 * would copy or rewrite a secret value is dropped with the finding's other edits: masking its
 * text would leave a broken fix that still says it is safe. Unless `quoted` (a script in the
 * working folder's `.ai4snow` folder, OD-37), the finding comes without the script's text: no
 * snippet, no edits (made from it) and no suggestions (which can name its identifiers).
 */
function findingMasker(script: string, quoted: boolean): (finding: Finding) => ShownFinding {
  const source = createSource(script);
  const lines = new Map<number, { spans: SecretSpans; words: Map<number, ReadonlySet<string>> }>();
  const lineOf = (line: number): { spans: SecretSpans; words: Map<number, ReadonlySet<string>> } => {
    let known = lines.get(line);
    if (!known) lines.set(line, (known = { spans: secretSpans(source.lineText(line)), words: new Map() }));
    return known;
  };
  let values: Set<string> | undefined;
  const secretValues = (): ReadonlySet<string> => {
    if (!values) {
      values = new Set();
      for (let line = 1; line <= source.lineCount; line++) {
        const text = source.lineText(line);
        for (const [from, to] of lineOf(line).spans) values.add(text.slice(from, to));
      }
    }
    return values;
  };
  // The source an edit replaces, on every line it covers and as a whole (a value on the line
  // after its key); an edit's text is made from that source.
  const touchesSecret = (edit: Edit): boolean => {
    const start = source.offsetAt({ line: edit.line, column: edit.column });
    const end = start + edit.length;
    const last = edit.length === 0 ? edit.line : source.positionAt(end).line;
    for (let line = edit.line; line <= last; line++) {
      const lineStart = source.offsetAt({ line, column: 1 });
      const from = start - lineStart;
      const to = end - lineStart;
      if (lineOf(line).spans.some(([s, e]) => (edit.length === 0 ? s < from && from < e : s < to && from < e))) return true;
    }
    return edit.length > 0 && secretSpans(source.text.slice(start, end)).length > 0;
  };
  return (finding) => {
    const line = lineOf(finding.line);
    const words = secretWordsAt(source.lineText(finding.line), finding.column, line.spans, line.words);
    const mask = (text: string): string => maskRuleText(text, /["'`]/.test(text) ? secretValues() : NO_VALUES, words);
    const shown: ShownFinding = {
      ...finding,
      message: mask(finding.message),
      ...(finding.fix !== undefined ? { fix: mask(finding.fix) } : {}),
      ...(finding.suggestions ? { suggestions: finding.suggestions.map(mask) } : {}),
      // A table the script names (B-259), masked like the message that names it too.
      ...(finding.table !== undefined ? { table: mask(finding.table) } : {}),
    };
    if (quoted) {
      shown.snippet = maskLine(finding.snippet);
    } else {
      delete shown.snippet;
      delete shown.suggestions;
    }
    if (!quoted || finding.edits?.some(touchesSecret)) delete shown.edits;
    return shown;
  };
}

const NO_VALUES: ReadonlySet<string> = new Set();

/**
 * The `analysis` object of the output: decision, the shown findings, counts (reviews/07 §2.2),
 * and the version of the never list the script was judged against (B-019).
 * The script's own text (snippets, edits, suppression reasons) only for a script in the working
 * folder's `.ai4snow` folder (OD-37).
 */
function analysisOutput(verdict: Verdict, target: Target, script: Script): Record<string, unknown> {
  return {
    decision: verdict.decision === "protected" ? "block" : verdict.decision,
    engine: verdict.engine,
    neverList: { version: NEVER_LIST.version },
    target: { scope: target.scope, ...verdict.target, ...(target.source !== "default" ? { source: target.source } : {}) },
    findings: verdict.findings.map(findingMasker(script.text, script.scratch)),
    omitted: verdict.omitted,
    ...(verdict.forced.length ? { forced: verdict.forced } : {}),
    ...(verdict.allowed.length ? { allowed: verdict.allowed } : {}),
    ...(verdict.refused.length ? { refused: verdict.refused } : {}),
    ...(verdict.suppressed.length
      ? { suppressed: verdict.suppressed.map(({ reason, ...s }) => ({ ...s, ...(script.scratch ? { reason: maskLine(reason) } : {}) })) }
      : {}),
    ...(verdict.knowledge ? { knowledge: verdict.knowledge } : {}),
    ...(verdict.schemaAssertions
      ? {
          asserted: Object.entries(verdict.schemaAssertions).flatMap(([table, fields]) =>
            fields.length ? fields.map((field) => `${table}.${field}`) : [table],
          ),
        }
      : {}),
  };
}

const schemaName = (miss: SchemaMiss): string => (miss.field === undefined ? miss.table : `${miss.table}.${miss.field}`);

/**
 * B-253, B-279: the schema precondition of the wrapper's check before the first line, with the
 * knowledge's did-you-mean per missing name (`missing[].suggestions`, and in the message). Only
 * names this run asserted are kept; the check reports nothing else.
 */
function explainSchema(precondition: Precondition, verdict: Verdict): Precondition {
  if (precondition.kind !== "schema") return precondition;
  const asserted = new Set(Object.entries(verdict.schemaAssertions ?? {}).flatMap(([table, fields]) => [table, ...fields.map((field) => `${table}.${field}`)]));
  const missing = (precondition.missing ?? [])
    .filter((miss) => asserted.has(schemaName(miss)))
    .map((miss) => {
      const suggestions = verdict.schemaSuggestions?.[schemaName(miss)];
      return suggestions?.length ? { ...miss, suggestions } : miss;
    });
  const { missing: _missing, message, ...rest } = precondition;
  const hints = missing.flatMap((miss) =>
    miss.suggestions ? [`${miss.suggestions.join(" or ")}${missing.length > 1 ? ` for ${schemaName(miss)}` : ""}`] : [],
  );
  return { ...rest, message: `${message}${hints.length ? `. Did you mean ${hints.join("; ")}?` : ""}`, missing };
}

/** The scope names a refusal may suggest: letters, digits and `_`, at most 40 characters, so no free text. The name is still the instance's. */
const PLAIN_SCOPE = /^[a-z][a-z0-9_]{0,39}$/i;

/**
 * SAN-18: the scope and ES level a script is judged for (target.ts). The instance's knowledge
 * answers a scope's js_level, its capability record the global ES level; both only for the
 * host the profile points to. Refusals are usage errors (exit 64).
 */
function judgeTarget(ctx: Context, name: string | undefined, host: string | undefined, { known, gone }: ResolvedBuild, access: KnowledgeAccess = {}): Target {
  const scope = ctx.values.scope;
  const build = known?.build;
  let lookup: ScopeLookup;
  // Without scopes.tsv every scope reads as unknown, so none is looked up (FIX-033).
  if (!isGlobalScope(scope) && name && host && build && !gone.includes("scopes")) {
    let schema: Schema | undefined;
    try {
      schema = openSchema(name, ctx.home, build, access);
      if (schema && sameHost(schema.meta.host) === host.toLowerCase()) {
        const found = schema.scope(scope!);
        const stale = Boolean(staleness(ctx, name, build, schema.meta));
        // No refusal lists its message in `untrusted`, so this one holds no free text of the instance
        // (FIX-098): no build tag, and only plain names as suggestions.
        const suggestions = found
          ? []
          : suggest(
              scope!,
              schema
                .scopes()
                .filter((s) => PLAIN_SCOPE.test(s.scope))
                .map((s) => ({ name: s.scope, label: s.name })),
            );
        lookup = found
          ? { known: true, jsLevel: found.jsLevel }
          : { known: false, stale, suggestions, built: `knowledge built ${schema.meta.discoveredAt.slice(0, 10)}` };
      }
    } catch {
      lookup = undefined;
    } finally {
      schema?.close();
    }
  }
  const capability = name && host ? globalCapability(knowledgeDir(name, ctx.home), host) : undefined;
  const resolved = resolveTarget({
    ...(ctx.values.es !== undefined ? { es: ctx.values.es } : {}),
    ...(scope !== undefined ? { scope } : {}),
    lookup,
    ...(capability ? { capability } : {}),
  });
  if (!resolved.ok) throw new UsageError(resolved.message, resolved.hint?.replace("<name>", name ?? "<name>"));
  return resolved.target;
}

/** `--max-result <KB>`: the result cap in characters of JSON. */
function maxResult(ctx: Context): number {
  const raw = ctx.values["max-result"];
  if (raw === undefined) return DEFAULT_MAX_RESULT_KB * 1024;
  const kb = Number(raw);
  if (!Number.isInteger(kb) || kb < 1 || kb > MAX_RESULT_KB) throw new UsageError(`--max-result must be a whole number of KB between 1 and ${MAX_RESULT_KB}`);
  return kb * 1024;
}

function blockedMessage(verdict: Verdict): string {
  const blocks = verdict.findings.filter((f) => f.action === "block");
  // B-019: a never finding, or one a protected instance refuses, waits for no approval.
  const never = blocks.filter((f) => f.never).length;
  const fix = blocks.filter((f) => !f.never && f.resolve === "fix").length;
  // ANALYZER-INTERNAL is a bug to report, not an approval to ask for (FIX-009); no flag sends it (FIX-112).
  // One of a javascript: value's script the never list cannot read is no failure of the analyzer (FIX-113).
  const failed = blocks.filter((f) => !f.never && analyzerFailed(f)).length;
  const unread = blocks.filter((f) => !f.never && queryBodyUnread(f)).length;
  const approve = blocks.filter((f) => !f.never && f.rule !== ANALYZER_INTERNAL && f.resolve === "approve" && f.unlock).length;
  const refused = blocks.length - never - fix - approve - failed - unread;
  const parts = [
    never ? `${never} on the never list, which no flag unlocks` : "",
    fix ? `${fix} finding(s) need a script change` : "",
    approve ? `${approve} need the user's approval` : "",
    failed ? "the analyzer failed on the script" : "",
    unread ? "the never list cannot read a javascript: value's script, which no flag sends" : "",
    refused ? `${refused} refused here whatever the flags` : "",
  ].filter(Boolean);
  return `Not sent: ${parts.join(", ") || "the analyzer refused the script"}.`;
}

/** A blocked run's history line; `refusal` is a write refused on a protected instance (B-227). */
function recordBlocked(
  ctx: Context,
  profile: InstanceProfile,
  verdict: Verdict,
  flags: Record<string, unknown>,
  sent: Sent,
  attempt?: Attempt,
  refusal?: { failure: string; message: string },
): void {
  if (ctx.values["no-history"]) return;
  const key = journalKeyOf(ctx, profile);
  historyWrite(ctx, profile, () => ({
    v: HISTORY_VERSION,
    kind: "blocked",
    id: newRunId(),
    at: new Date(ctx.deps.now()).toISOString(),
    command: "run",
    instance: profile.name,
    decision: "blocked",
    failure: refusal?.failure ?? "blocked",
    message: refusal?.message ?? blockedMessage(verdict),
    flags: journalFlags(flags, key, sent.contents),
    ...(key ? { scriptHmac: keyedFingerprint(key, sent.script) } : {}),
    analysis: {
      engine: verdict.engine,
      decision: verdict.decision,
      findings: verdict.findings.map((f) => ({ rule: f.rule, action: f.action, line: f.line })),
      ...(verdict.suppressed.length ? { suppressions: verdict.suppressed } : {}),
      ...(attempt ? { attempt: attempt.attempt } : {}),
    },
  }));
}

/** Counts a blocked attempt; the guard is advice, so a state-file failure only drops it. */
function blockedAttempt(ctx: Context, profile: InstanceProfile, verdict: Verdict): Attempt | undefined {
  try {
    return recordBlockedAttempt(ctx.home, attemptKey(profile.name, ctx.args[0]), verdict.scriptHash, ctx.deps.now());
  } catch {
    return undefined;
  }
}

/**
 * §8.2: a repeat says so; the third blocked attempt in 15 minutes replaces `next` with STOP. A
 * never-list block keeps its `next` after the STOP: it says that no flag unlocks it (B-019).
 */
function attemptNext(verdict: Verdict, attempt: Attempt | undefined): string {
  const next = verdict.next ?? "";
  if (attempt?.stopRetrying) {
    const rules = [...new Set(verdict.findings.filter((f) => f.action === "block").map((f) => f.rule))].join(", ");
    const stop = `STOP: the analyzer blocked ${attempt.attempt} attempts in a row (rules: ${rules}). Do not retry; report the findings to the user and ask how to proceed.`;
    return verdict.neverBlocked && next ? `${stop} ${next}` : stop;
  }
  return attempt?.repeat ? `The script is unchanged since the last blocked attempt. ${next}` : next;
}

/** The run's `target`; on a protected instance whose ticket the profile waived, with the waiver (B-227). */
function runTarget(
  ctx: Context,
  profile: InstanceProfile,
  target: Target,
  verdict: Verdict,
  rollback: boolean,
  waiver?: string,
): NonNullable<RunOutput["target"]> {
  return {
    host: new URL(profile.baseUrl).host,
    scope: target.scope,
    es: verdict.target.es,
    protected: profile.protected,
    ...classFields(classStateOf(ctx, profile)),
    production: productionView(ctx.home, profile.name, new URL(profile.baseUrl).host),
    rollback,
    ...(waiver ? { ticketWaiver: waiver } : {}),
  };
}

/**
 * What `run --dry-run` prints: the target, the mode, the verdict, the script's hash, the run's input hash and
 * `wrapped`, the posted form that hash binds: the POST's text with a fixed nonce and run id (B-017). B-931's
 * approveFields, spread after it, adds approveHash and drops `wrapped` unless --show-wrapped or --verbose asks for it;
 * for a script the never list blocks it drops the input hash and adds no approveHash (B-019: no approval unlocks it).
 * B-275: printRun prints it, so the whole document (B-249's file fingerprints too, once they join it) counts toward the
 * stdout budget and spills with it; `refusal` is the run's refusal of this verdict, whose code is the dry run's exit.
 */
function dryRunOutput(
  ctx: Context,
  profile: InstanceProfile,
  script: Script,
  verdict: Verdict,
  target: Target,
  options: { rollback: boolean; waiver?: string; warnings?: readonly string[]; inputHash: string; wrapped: string },
): { output: RunOutput; refusal?: ProtectedError | BlockedError } {
  const analysis = analysisOutput(verdict, target, script);
  const refusal = dryRunRefusal(profile, verdict, analysis);
  const next = refusal ? (refusal.details.next as string) : verdict.next;
  const output: RunOutput = {
    v: 1,
    command: "run",
    // B-275: ok follows the verdict as the run's exit does: a script the run would refuse makes the dry run fail with the
    // run's failure, message and next (exit 3), though it posts nothing and writes no journal line either way.
    ok: !refusal,
    ...(refusal ? { failure: refusal.failure, message: refusal.message } : {}),
    ...(refusal?.details.needsUserConfirmation === false ? { needsUserConfirmation: false as const } : {}),
    instance: profile.name,
    ran: "no",
    returned: false,
    dryRun: true,
    mode: verdict.mode,
    target: runTarget(ctx, profile, target, verdict, options.rollback, options.waiver),
    scriptHash: verdict.scriptHash,
    inputHash: options.inputHash,
    wrapped: options.wrapped,
    analysis,
    ...(next ? { next } : {}),
    logs: [],
    ...(options.warnings?.length ? { warnings: [...options.warnings] } : {}),
    durationMs: 0,
  };
  return { output, ...(refusal ? { refusal } : {}) };
}

/**
 * B-275: the run's refusal, after its dry-run branch, of what the verdict and the profile decide alone, built as the run
 * builds it but without its side effects (no blocked journal line, no attempt counted): a write the protected instance
 * refuses (B-227), then the analyzer's block. The protected confirmation the run asks for next is not one: the dry run
 * judges like check, with the confirmation later, and is what the user confirms (OD-30 U16, OD-47 Q4).
 */
function dryRunRefusal(profile: InstanceProfile, verdict: Verdict, analysis: Record<string, unknown>): ProtectedError | BlockedError | undefined {
  if (verdict.writeRefused) {
    const what = verdict.refused.length ? `the script has ${verdict.refused.join(", ")}` : "a write was asked for";
    return new ProtectedError(profile.name, `Not sent: the protected instance "${profile.name}" is read-only (${what}).`, {
      next: verdict.next ?? readOnlyNext(verdict.refused),
      analysis,
    });
  }
  if (verdict.decision !== "block") return undefined;
  return new BlockedError(blockedMessage(verdict), { instance: profile.name, next: attemptNext(verdict, undefined), analysis });
}

/**
 * `probe --capabilities` (SAN-18, §3.3): signs in and posts ES_PROBE_SCRIPT, a compile test with
 * no table and no write, in the global scope. Compiled and returned → es2021, a compilation
 * error → es5; either is kept in capabilities.json with the run's build tag. Run only when the
 * user asks (whether it may run automatically is open: SAN Q8). That the level it records is the
 * page's own is unobserved: FIX-051.
 */
async function probeCapabilities(ctx: Context, profile: InstanceProfile): Promise<number> {
  const flags = { capabilities: true, allowProtected: Boolean(ctx.values["allow-protected"]) };
  guardAndRecord(ctx, profile, "probe", "the read-only capability probe may run on", flags, true);
  const id = newRunId();
  const host = new URL(profile.baseUrl).host;
  const shown = waivedTarget(ctx, profile, ticketOf(ctx, profile).waiver);
  // B-020: the POST's nonce, made before the started line, which keeps its tag.
  const nonce = newNonce();
  const tag = nonceTag(nonce);
  // Write-ahead; on a protected instance (where --no-history is refused) it must succeed (B-227).
  const ahead = journalAhead(ctx, profile, () => startedLine(ctx, profile, "probe", id, flags, { script: ES_PROBE_SCRIPT }, tag), false);
  if (ahead.failure) {
    const refused: ProbeOutput = {
      v: 1,
      command: "probe",
      ok: false,
      failure: "io",
      message: ahead.failure.message,
      io: ahead.failure.io,
      instance: profile.name,
      ran: "no",
      ...shown,
      durationMs: 0,
      host,
    };
    print(ctx, refused);
    return outcome(ctx, refused);
  }
  rememberClass(ctx, profile);
  const { exec, ...result } = await sendProbe(
    profile,
    {
      script: ES_PROBE_SCRIPT,
      trailer: attributionTrailer(attributionOf(ctx, profile, "probe", id), "capabilities"),
      nonce,
      fetchImpl: ctx.deps.fetchImpl,
      ...(ctx.deps.signal ? { signal: ctx.deps.signal } : {}),
      ...authBackoff(ctx),
    },
    { command: "probe", id, writeMode: false, stderr: ctx.io.stderr },
  );
  const probed: ProbeOutput = { v: 1, command: "probe", ...result, ...shown, host };
  addClassWarnings(ctx, probed);
  if (exec?.failure === "precondition" && exec.precondition) {
    if (exec.precondition.kind === "production") {
      keepProduction(ctx, profile, probed, exec.live);
      refreshProduction(ctx, profile, probed, "true");
    }
    // FIX-139: the wrapper refused the compile test before its first line (production): nothing ran, and no flag changes that.
    Object.assign(probed, {
      ok: false,
      failure: "precondition",
      ran: "no",
      message: exec.message ?? exec.precondition.message,
      precondition: exec.precondition,
      needsUserConfirmation: false,
      stopRetrying: exec.precondition.kind !== "schema",
    });
  } else if (exec && exec.failure && exec.failure !== "script") {
    // The POST itself failed (CSRF, signed out, no answer): the probe proved nothing.
    Object.assign(probed, {
      ok: false,
      failure: exec.failure,
      ran: exec.ran,
      message: exec.message ?? "the capability probe got no answer",
      ...failureDetail(exec),
      ...(exec.cause ? { cause: exec.cause } : {}),
    });
  } else if (exec) {
    const judged = judgeProbe(exec);
    const root = knowledgeDir(profile.name, ctx.home);
    const build = exec.build ?? liveFor(readLive(root), host)?.build ?? "";
    // A compilation error means none of the test ran.
    probed.ran = exec.error?.kind === "compile" ? "no" : exec.ran;
    probed.capabilities = { globalEs: judged.globalEs, ...(build ? { build } : {}), recorded: false, detail: judged.detail };
    if (judged.globalEs !== "unknown") {
      afterRun(ctx, probed, "capabilities not recorded", () => {
        recordCapabilities(root, {
          at: new Date(ctx.deps.now()).toISOString(),
          host: host.toLowerCase(),
          build,
          globalEs: judged.globalEs as "es5" | "es2021",
          live: exec.live,
        });
        probed.capabilities!.recorded = true;
      });
    } else afterRun(ctx, probed, "capability record not voided", () => voidStaleCapability(ctx, profile, exec));
  }
  if (!ctx.values["no-history"]) {
    historyWrite(ctx, profile, () => ({
      v: HISTORY_VERSION,
      kind: "finished",
      id,
      at: new Date(ctx.deps.now()).toISOString(),
      outcome: { ok: probed.ok, ...(probed.failure ? { failure: probed.failure } : {}), ran: probed.ran },
      durationMs: probed.durationMs,
    }));
  }
  print(ctx, markUntrusted(probed, ["excerpt", "capabilities", "precondition"]));
  return outcome(ctx, probed);
}

/**
 * Every `kb` subcommand, and the only ones the kb handler runs. Each reads local files only and
 * never reaches the instance (OD-20 P5, R-09): test/kb-offline.test.js runs every one with the
 * network trapped, so a new one needs a row there.
 */
export const KB_SUBCOMMANDS: readonly string[] = ["status", "path", "table", "page", "pages", "search", "grep", "find", "field", ...DIAGRAM_COMMANDS];
/** The listed subcommands that look nothing up: `status` and `path` take no argument, `pages` takes `build`. */
const KB_NO_LOOKUP: readonly string[] = ["status", "path", "pages"];
/** `kb`'s usage: its own subcommands, then each view's line from its page module (B-919), so a view's flag needs no edit here. */
const KB_USAGE = `${[
  "kb status",
  "kb path",
  'kb find "<words>"',
  "kb table <table> [--part <part>|--all]",
  "kb page <page_id>",
  "kb pages build [--all]",
  "kb field <table>.<field>",
  "kb search <term>",
  "kb grep <regex>",
  ...DIAGRAM_COMMANDS.map((command) => DIAGRAM_USAGE[command]),
].join(" | ")}  [-i name]`;

/** The guide: SKILL.md and, next to it, its topic files. */
const GUIDE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "skills", "ai-4-snow");
/** Topics whose name is not their file's name without `.md`. */
const GUIDE_TOPIC_NAMES = new Map([["glide-reference.md", "glide"]]);

/**
 * `guide <topic>`'s topics, by name, sorted: every Markdown file next to SKILL.md (B-919), so a
 * new topic file (B-410's) needs no edit here. A topic is looked up among these names only and
 * never joined to a path as typed.
 */
function guideTopics(): Map<string, string> {
  const files = readdirSync(GUIDE_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== "SKILL.md")
    .map((entry) => entry.name);
  const topics = files.map((file): [string, string] => [GUIDE_TOPIC_NAMES.get(file) ?? file.slice(0, -".md".length), file]);
  return new Map(topics.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * Flags that do not exist but that agents guess, keyed "<command> <flag>": the usage error names
 * the flag to use instead. No alias is added (B-316).
 */
const GUESSED_FLAGS = new Map<string, [message: string, hint: string]>([
  [
    "discover --refresh",
    [
      "discover has no --refresh: --incremental reads only the rows changed since the current build, and code metadata in full (a plain discover reads everything)",
      "ai-4-snow discover -i <name> --incremental",
    ],
  ],
  ["check --approve", [CHECK_TAKES_NO_APPROVE, "ai-4-snow run --help"]],
]);

const COMMANDS: readonly Command[] = [
  {
    name: "check",
    usage:
      "check [file|-] [-i name] [--write] [--allow RULE,…] [--allow-heavy] [--force] [--reason <text>] [--raw] [--scope <sys_id>] [--es <level>] " +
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
    handler: async (ctx) => {
      // B-931: run's flags, checked as run checks them, before anything is read.
      const timeoutMs = timeoutSeconds(ctx.values) * 1000;
      const resultLimit = maxResult(ctx);
      if (ctx.values.ticket !== undefined) checkTicket(ctx.values.ticket);
      const targetFlags = checkTargetFlags(ctx);
      const isProtected = targetFlags.protected;
      refuseOnProtected(ctx, isProtected);
      refuseWriteModeFlags(ctx.values);
      const input = await readScript(ctx.args[0], ctx.io, fileGuard(ctx));
      const script = input.text;
      const files = checkFiles(ctx.values, fileGuard(ctx));
      const name = ctx.values.instance ?? defaultInstanceName(ctx.deps.env);
      const host = name ? profileHost(name, ctx.deps.env) : undefined;
      // `check -i <name>` (or the default instance): that instance's current knowledge, if any.
      // R-09 (OD-37): check may be auto-approved, so it writes nothing outside `.ai4snow/`: an old
      // layout is read where it is, not moved into a build, and no row index is written.
      const resolved = resolveOnce(ctx, name, undefined, { migrate: false });
      const notices = [...resolved.warnings];
      const target = judgeTarget(ctx, name, host, resolved, READ_ONLY);
      const usable = name && host ? analyzerKnowledge(ctx, name, host, resolved.known, notices, READ_ONLY) : undefined;
      const unread = name && host ? unreadKnowledge(ctx, name, host, resolved, usable !== undefined) : undefined;
      const verdict = judgeWith(usable, { ...resolved, write: Boolean(ctx.values.write) }, (knowledge) =>
        judgeScript(script, {
          target,
          raw: Boolean(ctx.values.raw),
          rollback: ctx.values.write ? !ctx.values["no-rollback"] : Boolean(ctx.values.rollback),
          flags: policyFlagsOf(ctx),
          // OD-30 (U16): check judges the script; the protected confirmation is named, not a block.
          // OD-47 (Q5): a query part built at run time warns on a confidential profile too (FIX-156).
          context: {
            protected: isProtected,
            ...(isProtected ? { confirmationLater: true } : {}),
            ...(name && kbClass(ctx, name).dataClass === "confidential" ? { confidential: true } : {}),
          },
          ...(knowledge ? { knowledge } : {}),
          ...(targetFlags.perfAllow ? { perfAllow: targetFlags.perfAllow } : {}),
          ...(unread ? { unread } : {}),
          ...(files ? { files: files.params } : {}),
          includeInfo: true,
          all: Boolean(ctx.values.all),
        }),
      );
      if (verdict.decision === "usage") throw new UsageError(verdict.usage.join("; "));
      refuseWriteModeFlags(ctx.values, verdict);
      // B-931: check --write binds the run it judges, its input built offline as run builds it.
      const runInput =
        name && ctx.values.write
          ? checkInput({
              instance: { name, env: ctx.deps.env, home: ctx.home },
              script,
              files,
              values: ctx.values,
              flags: policyFlagsOf(ctx),
              timeoutMs,
              maxResult: resultLimit,
              verdict,
              scope: target.scope,
            })
          : undefined;
      const warnings = [...(files?.warnings ?? []), ...notices];
      const checkWarnings = warnings.length ? { warnings } : {};
      const approval: ApproveInput = { command: "check", values: ctx.values, script, verdict, ...(runInput ? { input: runInput } : {}), ...checkWarnings };
      ctx.deps.observeApproval?.(structuredClone(approval));
      approveGate(approval);
      const sendable = verdict.decision === "pass" || verdict.decision === "warn";
      print(ctx, {
        v: 1,
        command: "check",
        ok: sendable,
        decision: verdict.decision === "protected" ? "block" : verdict.decision,
        mode: verdict.mode,
        scriptHash: verdict.scriptHash,
        // A refused write, or a script on the never list (B-019), needs no consent: nothing unlocks it.
        ...(isProtected
          ? { protected: true as const, ...(verdict.writeRefused || verdict.neverBlocked ? {} : { consent: consentOf(targetFlags.ticketWaiver) }) }
          : {}),
        ...(verdict.next ? { next: verdict.next } : {}),
        analysis: analysisOutput(verdict, target, input),
        ...approveFields(approval),
      });
      return sendable ? EXIT.ok : EXIT.notSent;
    },
  },
  {
    name: "migrate",
    usage: "migrate",
    summary: "Move knowledge, history and spill files of the old single-folder layout to the data folder",
    maxArgs: 0,
    options: [],
    handler: (ctx) => {
      const { configDir, dataDir } = pathsFor(ctx.deps.env, ctx.deps.platform);
      const moved: Moved[] = [];
      const skipped: (Moved & { reason: string })[] = [];
      for (const entry of legacyEntries(ctx)) {
        if (existsSync(entry.to)) {
          skipped.push({ ...entry, reason: "the target already exists; merge or remove one of them by hand" });
          continue;
        }
        moveEntry(entry.from, entry.to);
        moved.push(entry);
      }
      print(ctx, { v: 1, command: "migrate", ok: true, configDir, dataDir, moved, skipped });
      return EXIT.ok;
    },
  },
  {
    name: "story",
    usage: "story <verb> [<id>] [options]",
    summary: "Supervised stories (story-v1): not available yet; each verb refuses with exit 3 and sends nothing until its item builds it",
    maxArgs: 0,
    options: [],
    raw: true,
    moreHelp: async () => (await import("./story/cli/index.js")).STORY_HELP,
    handler: storyCommand,
  },
  {
    name: "approval-key",
    usage: "approval-key init|show",
    summary: "The person's approval key: init creates it, show prints its fingerprint; only in the person's own terminal",
    maxArgs: 0,
    options: [],
    raw: true,
    handler: async (ctx) => {
      const [action] = ctx.args;
      if (action !== "init" && action !== "show") {
        throw new UsageError("usage: approval-key init|show, run by the person in their own terminal", "ai-4-snow approval-key --help");
      }
      const { runApproval } = await import("./approval/cli.js");
      const { readSecret, approvalKeyDir, now, env, platform } = ctx.deps;
      return await runApproval(ctx.args, {
        stdout: ctx.io.stdout,
        stderr: ctx.io.stderr,
        stdinIsTTY: ctx.io.stdinIsTTY,
        print: (document) => print(ctx, document as unknown as Output),
        env,
        platform,
        ...(readSecret ? { readSecret } : {}),
        ...(approvalKeyDir !== undefined ? { approvalKeyDir } : {}),
        now,
      });
    },
  },
  {
    name: "scratch",
    usage: "scratch [<id>]",
    summary: "Create the .ai4snow/ scratch folder for scripts and change sets; no request",
    maxArgs: 1,
    options: [],
    handler: async (ctx) => {
      const { scratch } = await import("./scratch.js");
      const record = await scratch(ctx.deps.cwd?.() ?? process.cwd(), ctx.args[0] ?? "");
      print(ctx, { ...record, command: "scratch", ok: true } as unknown as Output);
      return EXIT.ok;
    },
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
    handler: async (ctx) => {
      const own = ctx.values as Record<string, unknown>;
      const online = own.online === true;
      if (online && own.offline === true) throw new UsageError("--online and --offline exclude each other");
      if (online && ctx.values.instance === undefined) throw new UsageError("--online needs -i <name>: doctor signs in only to an instance named explicitly");
      if (online) requireReason(ctx);
      // OD-30: like probe, a sign-in to a protected instance needs a ticket and its history line first.
      const target = online ? onlineProfile(ctx) : undefined;
      if (target) {
        refuseMandate(ctx, target, "doctor");
        refuseInsecureTransport(ctx, target);
        requireTicket(ctx, target);
      }
      let stopped: WriteAheadFailure | undefined;
      const { env, platform, fetchImpl, signal } = ctx.deps;
      const report = await runDoctor({
        env,
        platform,
        execArgv: ctx.deps.execArgv ?? [],
        cwd: ctx.deps.cwd?.() ?? process.cwd(),
        nodeVersion: process.versions.node,
        now: ctx.deps.now,
        home: ctx.home,
        ...(ctx.deps.approvalKeyDir !== undefined ? { approvalKeyDir: ctx.deps.approvalKeyDir } : {}),
        ...(ctx.values.instance !== undefined ? { instance: ctx.values.instance } : {}),
        ...(online
          ? {
              probe: async (profile: InstanceProfile): Promise<ProbeResult | DoctorProbeStop> => {
                guardProtected(ctx, profile, "ai-4-snow may sign in to", true);
                const id = newRunId();
                const journal = signInStarted(ctx, profile, "doctor", id);
                if (journal.failure) {
                  stopped = journal.failure;
                  const { code, path: file } = journal.failure.io;
                  return {
                    stopped: `the history line could not be written (${code ?? "error"}: ${file} in the data folder), and nothing signs in to a protected instance without it`,
                    hint: "tell the user; the data folder must be writable",
                  };
                }
                const result = await sendProbe(
                  profile,
                  { fetchImpl, ...(signal ? { signal } : {}), ...authBackoff(ctx) },
                  { command: "doctor", id, writeMode: false, stderr: ctx.io.stderr },
                );
                if (journal.file) historyWrite(ctx, profile, () => signInFinished(ctx, id, result));
                return result;
              },
            }
          : {}),
      });
      if (stopped) {
        // B-227's write-ahead rule: nothing was sent, exit 2 with failure "io".
        print(ctx, { ...report, failure: "io", io: stopped.io });
        return outcome(ctx, { ok: false, failure: "io", message: stopped.message, ran: "no" });
      }
      print(ctx, report);
      const failed = report.checks.filter((check) => check.status === "fail").map((check) => check.check);
      if (failed.length) write(ctx.io.stderr, `ai-4-snow: doctor: ${failed.length} check(s) failed: ${[...new Set(failed)].join(", ")}\n`);
      return report.ok ? EXIT.ok : EXIT.usage;
    },
  },
  {
    name: "instances",
    usage: "instances",
    summary: "List configured instances",
    maxArgs: 0,
    options: [],
    handler: (ctx) => {
      const classWarnings: string[] = [];
      const instances = describeInstances(ctx.deps.env).map((instance) => {
        const production = productionView(ctx.home, instance.name, instance.host);
        if (instance.problem) return { ...instance, production }; // counts as confidential, as it counts as protected
        const state = classStateOf(ctx, instance);
        classWarnings.push(...state.warnings);
        const authorisation = authorisationView(state.policy);
        return { ...instance, ...classFields(state), production, ...(authorisation ? { authorisation } : {}) };
      });
      const warnings = [
        ...permissionWarnings(
          instances.map((i) => i.name),
          ctx.deps.env,
          ctx.deps.platform,
        ),
        ...classWarnings,
      ];
      print(ctx, { v: 1, command: "instances", ok: true, instances, ...(warnings.length ? { warnings } : {}) });
      return EXIT.ok;
    },
  },
  {
    name: "guide",
    usage: "guide [topic]",
    summary: "Print the guide for AI agents (Copilot, Claude, …); a topic prints one of its topic files (glide: the Glide reference)",
    maxArgs: 1,
    options: [],
    handler: (ctx) => {
      const topic = ctx.args[0];
      let file = "SKILL.md";
      if (topic !== undefined) {
        const topics = guideTopics();
        const listed = topics.get(topic);
        if (listed === undefined) throw new UsageError(`unknown guide topic "${topic}"`, `ai-4-snow guide [${[...topics.keys()].join("|")}]`);
        file = listed;
      }
      write(ctx.io.stdout, `<!-- ai-4-snow v${packageVersion()} -->\n${readFileSync(path.join(GUIDE_DIR, file), "utf8")}`);
      return EXIT.ok;
    },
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
    handler: (ctx) => {
      const [action, ...targets] = ctx.args;
      const own = ctx.values as Record<string, unknown>;
      if (action === "recipe") {
        print(ctx, recipeCommand(targets, own));
        return EXIT.ok;
      }
      if (action !== "install" && action !== "uninstall")
        throw new UsageError(
          "usage: agent install|uninstall [target …] [--user | --project <dir>] [--dry-run], or agent recipe <agent>",
          "ai-4-snow agent --help",
        );
      const project = typeof own.project === "string" ? own.project : undefined;
      const { env, platform } = ctx.deps;
      print(
        ctx,
        agentCommand({
          action,
          targets,
          user: own.user === true,
          ...(project !== undefined ? { project } : {}),
          dryRun: own["dry-run"] === true,
          env,
          platform,
          cwd: ctx.deps.cwd?.() ?? process.cwd(),
        }),
      );
      return EXIT.ok;
    },
  },
  {
    name: "add",
    usage: ADD_USAGE,
    summary: "Create an instance file; the user fills in SN_PASSWORD",
    maxArgs: 1,
    options: ["host", "user", "data-class", "env", "protected", "unprotected", "custom-domain", "writes"],
    handler: async (ctx) => {
      print(ctx, await addCommand(ctx));
      return EXIT.ok;
    },
  },
  {
    name: "class",
    usage: CLASS_USAGE,
    summary: "Lower an instance's data class, or confirm its class and role again: for a person at a terminal",
    maxArgs: 0,
    options: ["instance", "lower", "data-class", "env"],
    handler: async (ctx) => {
      print(ctx, await classCommand(ctx, classSteps(ctx)));
      return EXIT.ok;
    },
  },
  {
    name: "use",
    usage: "use <name>",
    summary: "Make <name> the default instance",
    maxArgs: 1,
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
    handler: async (ctx) => {
      warnNoDiscover(ctx);
      requireReason(ctx);
      const profile = selectInstance(ctx);
      refuseMandate(ctx, profile, "probe");
      refuseOnProtected(ctx, profile.protected);
      refuseInsecureTransport(ctx, profile);
      requireTicket(ctx, profile);
      if (ctx.values.capabilities) return probeCapabilities(ctx, profile);
      guardProtected(ctx, profile, "ai-4-snow may sign in to", true);
      const host = new URL(profile.baseUrl).host;
      rememberClass(ctx, profile);
      const shown = waivedTarget(ctx, profile, ticketOf(ctx, profile).waiver);
      // OD-30, B-277: every sign-in is journaled; on a protected instance first, or it does not happen.
      const id = newRunId();
      const journal = signInStarted(ctx, profile, "probe", id);
      if (journal.failure) {
        const refused: ProbeOutput = {
          v: 1,
          command: "probe",
          ok: false,
          failure: "io",
          message: journal.failure.message,
          io: journal.failure.io,
          instance: profile.name,
          ran: "no",
          ...shown,
          durationMs: 0,
          host,
        };
        print(ctx, refused);
        return outcome(ctx, refused);
      }
      const result = await sendProbe(
        profile,
        { fetchImpl: ctx.deps.fetchImpl, ...(ctx.deps.signal ? { signal: ctx.deps.signal } : {}), ...authBackoff(ctx) },
        { command: "probe", id, writeMode: false, stderr: ctx.io.stderr },
      );
      if (journal.file) historyWrite(ctx, profile, () => signInFinished(ctx, id, result));
      const knowledge = result.ok ? knowledgeReport(profile, currentMeta(ctx, profile.name)) : undefined;
      const probed: ProbeOutput = {
        v: 1,
        command: "probe",
        ...result,
        ...(knowledge ? { knowledge } : {}),
        ...shown,
        host,
      };
      addClassWarnings(ctx, probed);
      print(ctx, markUntrusted(probed, ["excerpt"]));
      return outcome(ctx, result);
    },
  },
  {
    name: "discover",
    usage: "discover [-i name] [--resume] [--incremental] [--all-domains --reason <why>]",
    summary: "(Re)build the knowledge base of the instance (read-only metadata)",
    maxArgs: 0,
    options: ["instance", "allow-protected", "reason", "ticket", "retry-auth", "resume", "incremental", "all-domains"],
    handler: async (ctx) => {
      requireReason(ctx);
      const profile = selectInstance(ctx);
      // B-340: the domain scope and its refusals come before every other gate; no flag unlocks them.
      const domains = discoverDomains(ctx, profile);
      refuseMandate(ctx, profile, "discover");
      refuseInsecureTransport(ctx, profile);
      requireTicket(ctx, profile);
      const flags = { allowProtected: Boolean(ctx.values["allow-protected"]), ...(domains.reading.scope === "all" ? { allDomains: true } : {}) };
      guardAndRecord(ctx, profile, "discover", "the read-only metadata scan may run on", flags, true);
      const id = newRunId();
      const started = Date.now();
      const shown = waivedTarget(ctx, profile, ticketOf(ctx, profile).waiver);
      // Write-ahead; on a protected instance it must succeed before anything is sent (B-227).
      const ahead = writeAhead(ctx, profile, () => startedLine(ctx, profile, "discover", id, flags));
      if (ahead.failure) {
        const refused: DiscoverOutput = {
          v: 1,
          command: "discover",
          ok: false,
          failure: "io",
          message: ahead.failure.message,
          io: ahead.failure.io,
          instance: profile.name,
          ...shown,
          host: new URL(profile.baseUrl).host,
        };
        print(ctx, refused);
        return outcome(ctx, refused);
      }
      // discover() adds domains=all to the trailers of a discover that reads every domain (B-340).
      rememberClass(ctx, profile);
      const result = await buildKnowledge(ctx, profile, attributionOf(ctx, profile, "discover", id), domains);
      historyWrite(ctx, profile, () => ({
        v: HISTORY_VERSION,
        kind: "finished",
        id,
        at: new Date(ctx.deps.now()).toISOString(),
        outcome: { ok: result.ok, ...(result.failure ? { failure: result.failure } : {}), ran: result.ok ? "yes" : (result.ran ?? "no") },
        durationMs: Date.now() - started,
      }));
      const discovered: DiscoverOutput = { v: 1, command: "discover", instance: profile.name, ...result, ...shown, host: new URL(profile.baseUrl).host };
      refreshProduction(ctx, profile, discovered, result.precondition?.kind === "production" ? "true" : undefined);
      addClassWarnings(ctx, discovered);
      print(ctx, markUntrusted(discovered, ["excerpt", "precondition"]));
      return outcome(ctx, result);
    },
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
    handler: (ctx) => {
      const [sub = "", arg] = ctx.args;
      const usage = `usage: ${KB_USAGE}`;
      // Only a listed subcommand runs (B-316), before anything is read.
      if (!KB_SUBCOMMANDS.includes(sub)) throw new UsageError(usage);
      const name = resolveInstanceName(ctx.values.instance, ctx.deps.env);
      const source = instanceSource(ctx);
      // The profile, not just the name: knowledge must belong to the host it points to (KNW-03).
      const host = profileHost(name, ctx.deps.env);
      // Resolved once, so a discover finishing meanwhile cannot mix two builds in one answer.
      const known = readCurrent(name, ctx.home);
      const build = known?.build;
      const meta = known?.meta;
      if (meta && sameHost(meta.host) !== host) {
        throw new ConfigError(`knowledge for ${name} belongs to host ${meta.host}, the profile now points to host ${host}`, `ai-4-snow discover -i ${name}`);
      }
      const kbRef = (key: string, snapshot: Snapshot, known: KnowledgeMeta): KbRef => ({
        instance: key,
        host,
        build_id: known.buildId || snapshot.id,
        release: known.release || "unknown",
        instanceSource: source,
        stale,
      });
      const sourceWarnings = source === "default" ? [`no -i given: "${name}" is the default instance; pass -i to be sure which instance you read`] : [];
      const stale = meta && build ? staleness(ctx, name, build, meta) : false;
      if (sub === "status") {
        const inForce = kbClass(ctx, name);
        if (!(meta && build)) {
          print(ctx, {
            v: 1,
            command: "kb status",
            ok: true,
            instance: name,
            status: "missing",
            ...classFields(inForce),
            hints: [`ai-4-snow discover -i ${name}`],
            ...(sourceWarnings.length || inForce.warnings.length ? { warnings: [...sourceWarnings, ...inForce.warnings] } : {}),
          });
          return EXIT.ok;
        }
        // Knowledge of an older version (meta v1, no instance.json) stays usable, with rebuild hints.
        const identity = readIdentity(name, ctx.home, build);
        const renamed = kbMaxAgeWarning(ctx.deps.env);
        const confirmed = readConfirmed(knowledgeDir(name, ctx.home), build.id);
        const hints = [
          ...(stale ? [staleAdvice(stale.reason, name)] : []),
          ...(meta.format < 2 ? [metaHint(name)] : []),
          ...(identity ? [] : [identityHint(name)]),
        ];
        print(ctx, {
          v: 1,
          command: "kb status",
          ok: true,
          kb: kbRef(identity?.key ?? name, build, meta),
          instance: name,
          status: "ready",
          ...classFields(inForce),
          dir: build.dir,
          discoveredAt: meta.discoveredAt,
          ...ageField(meta.discoveredAt, ctx.deps.now()),
          ...(confirmed ? { confirmedAt: confirmed.at } : {}),
          ...fullReadFields(ctx, withConfirmed(meta, confirmed)),
          build: meta.info.build,
          ...metaFields(meta),
          ...sessionDomainField(ctx, name, build, meta),
          counts: meta.counts,
          ...(identity ? { identity: identityOutput(identity) } : {}),
          warnings: [...sourceWarnings, ...(renamed ? [renamed] : []), ...inForce.warnings, ...maskingWarnings(name, meta), ...meta.warnings],
          ...(hints.length ? { hints } : {}),
        });
        return EXIT.ok;
      }
      const lookup = !KB_NO_LOOKUP.includes(sub) && arg;
      if (!(lookup || (sub === "path" && !arg) || (sub === "pages" && arg === "build"))) throw new UsageError(usage);
      if (!(meta && build)) throw new KnowledgeError(`no knowledge for "${name}" yet`, `ai-4-snow discover -i ${name}`);
      if (stale && stale.reason === "identity")
        throw new KnowledgeError(
          `the knowledge of "${name}" no longer matches the instance (ai-4-snow kb status -i ${name} shows what differs)`,
          staleAdvice("identity", name),
        );
      const identity = readIdentity(name, ctx.home, build);
      const pageSource: PageSource = { instance: name, home: ctx.home, build, context: pageContext(meta, identity) };
      const kbWarnings = [...sourceWarnings, ...kbClass(ctx, name).warnings, ...maskingWarnings(name, meta)];
      const warned = kbWarnings.length ? { warnings: kbWarnings } : {};
      if (sub === "path") {
        print(ctx, {
          v: 1,
          command: "kb path",
          ok: true,
          kb: kbRef(identity?.key ?? name, build, meta),
          instance: name,
          root: knowledgeDir(name, ctx.home),
          current: build.dir,
          pages: pagesDir(build.dir),
          ...warned,
        });
        return EXIT.ok;
      }
      if (sub === "pages") {
        if (build.id === "legacy")
          throw new KnowledgeError(`the knowledge of "${name}" is in the layout of an older version, which keeps no pages`, `ai-4-snow discover -i ${name}`);
        const set = ctx.values.all ? "all" : "core";
        const built = buildCoreSet(pageSource, meta, set);
        print(ctx, {
          v: 1,
          command: "kb pages build",
          ok: true,
          kb: kbRef(identity?.key ?? name, build, meta),
          instance: name,
          set,
          ...built,
          dir: pagesDir(build.dir),
          ...warned,
        });
        return EXIT.ok;
      }
      if (!arg) throw new UsageError(usage);
      if (sub === "grep") {
        let pattern: RegExp;
        try {
          pattern = new RegExp(arg, "iu");
        } catch (error) {
          throw new UsageError(`invalid regular expression: ${(error as Error).message}`);
        }
        const max = ctx.values.max === undefined ? DEFAULT_MAX_HITS : Number(ctx.values.max);
        if (!Number.isInteger(max) || max < 1 || max > 1000) throw new UsageError("--max must be a whole number from 1 to 1000");
        const only = ctx.values.in
          ?.split(",")
          .map((item) => item.trim().replace(/\.tsv$/, ""))
          .filter(Boolean);
        let found: ReturnType<typeof grepKnowledge>;
        try {
          found = grepKnowledge(build, readIdentity(name, ctx.home, build)?.key ?? name, pattern, { max, instance: name, host, ...(only ? { in: only } : {}) });
        } catch (error) {
          if (error instanceof RangeError) throw new UsageError(error.message);
          throw error;
        }
        const lines = [`# grep /${arg}/i — ${found.hits.length + found.more} hit(s) in ${found.searched.length} dataset(s)`, ...found.hits];
        if (found.more) lines.push(`+${found.more} more (narrow the pattern, use --in, or raise --max)`);
        write(ctx.io.stdout, `${tagLine(ctx, name, host, source, build, meta, stale)}${markdownBlock(stripAnsi(lines.join("\n")))}`);
        return EXIT.ok;
      }
      const tag = (): string => tagLine(ctx, name, host, source, build, meta, stale);
      const diagram = DIAGRAM_COMMANDS.find((c) => c === sub);
      if (diagram) {
        const view = diagramView(pageSource, diagram, arg, { part: ctx.values.part, ...diagramFlags(ctx.values) });
        write(ctx.io.stdout, `${tag()}${markdownBlock(stripAnsi(view))}`);
        return EXIT.ok;
      }
      if (sub === "find") {
        const limit = ctx.values.limit === undefined ? 10 : Number(ctx.values.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new UsageError("--limit must be a whole number from 1 to 100");
        const kind = ctx.values.kind ?? "any";
        if (kind !== "table" && kind !== "field" && kind !== "any") throw new UsageError("--kind must be table, field or any");
        const answer = withKnowledge(name, ctx.home, build, (kb) => find(kb, arg, { limit, kind }, name));
        write(ctx.io.stdout, `${tag()}${markdownBlock(stripAnsi(answer))}`);
        return EXIT.ok;
      }
      if (sub === "field") {
        const dot = arg.lastIndexOf(".");
        if (dot <= 0 || dot === arg.length - 1) throw new UsageError("usage: kb field <table>.<field>  [-i name]");
        const view = withKnowledge(name, ctx.home, build, (kb) => fieldView(kb, arg.slice(0, dot), arg.slice(dot + 1)));
        if (!view)
          throw new KnowledgeError(
            `field "${arg}" not found in the knowledge of "${name}"`,
            `ai-4-snow kb find "${arg.slice(dot + 1)}" --kind field -i ${name}`,
          );
        write(ctx.io.stdout, `${tag()}${markdownBlock(stripAnsi(view))}`);
        return EXIT.ok;
      }
      const partGiven = (sub === "table" || sub === "page") && ctx.values.part !== undefined;
      const wanted = partGiven ? parsePartName(ctx.values.part ?? "") : undefined;
      if (partGiven && !wanted)
        throw new UsageError(`--part takes ${TABLE_PARTS.join(", ")}, optionally with a part number (refs-in-2), not "${ctx.values.part}"`);
      if (sub === "table") {
        if (wanted && ctx.values.all) throw new UsageError("use either --part or --all");
        const notFound = (): KnowledgeError =>
          new KnowledgeError(`table "${arg}" not found in the knowledge of "${name}"`, `ai-4-snow kb search ${arg} -i ${name}`);
        let view: string | undefined;
        if (ctx.values.all) {
          view = withKnowledge(name, ctx.home, build, (kb) => tableView(kb, arg, { all: true }));
        } else {
          // The card and its parts are rendered on first use and then read from the build's page cache.
          const served = servePage(pageSource, tablePageRef(arg, wanted));
          if (!served.found && !served.table) throw notFound();
          if (!served.found) {
            const have = partLabels(served.pages);
            const missing = wanted?.part === "policies" && !have.some((label) => label.startsWith("policies")) ? missingPoliciesHint(meta, name) : undefined;
            const hint =
              missing ??
              (have.length
                ? `ai-4-snow kb table ${arg} --part <part> -i ${name}, where <part> is one of: ${have.join(", ")}`
                : `the card holds everything: ai-4-snow kb table ${arg} -i ${name}`);
            throw new KnowledgeError(`table "${arg}" has no part "${ctx.values.part}"`, hint);
          }
          view = served.body;
        }
        if (!view) throw notFound();
        write(ctx.io.stdout, `${tagLine(ctx, name, host, source, build, meta, stale)}${markdownBlock(stripAnsi(view))}`);
        return EXIT.ok;
      }
      if (sub === "page" && isDiagramPageId(arg)) {
        if (wanted) throw new UsageError("--part names a part of a table page; a diagram cluster is in its page id (diagrams/<scope>.erd-<n>)");
        write(ctx.io.stdout, `${tag()}${markdownBlock(stripAnsi(diagramPage(pageSource, arg)))}`);
        return EXIT.ok;
      }
      if (sub === "page") {
        const entryId = parseEntryPageId(arg);
        if (entryId !== undefined) {
          if (partGiven) throw new UsageError("--part reads a part of a table card; name a list's part in the page id (scopes/<scope>.tables)");
          const served = serveEntryPage(pageSource, meta, entryId);
          if (!served.found) throw new KnowledgeError(`page "${entryId}" not found in the knowledge of "${name}"`, `ai-4-snow kb page index -i ${name}`);
          write(ctx.io.stdout, `${tagLine(ctx, name, host, source, build, meta, stale)}${markdownBlock(stripAnsi(served.body))}`);
          return EXIT.ok;
        }
        const object = parseObjectPageId(arg);
        if (object) {
          if (wanted) throw new UsageError(`page "${object.id}" has no parts`);
          const served = serveObjectPage(pageSource, object);
          if (!served.found)
            throw new KnowledgeError(
              `page "${object.id}" not found in the knowledge of "${name}"`,
              `ai-4-snow kb grep "<name>" --in ${served.dataset} -i ${name}, then kb page with its sys_id`,
            );
          write(ctx.io.stdout, `${tagLine(ctx, name, host, source, build, meta, stale)}${markdownBlock(stripAnsi(served.body))}`);
          return EXIT.ok;
        }
        const given = parsePageId(arg);
        if (!given)
          throw new UsageError(
            `"${arg}" is not a page id; page ids are ${ENTRY_PAGE_ID_FORMS}, ${PAGE_ID_FORMS}, ${OBJECT_PAGE_ID_FORMS}`,
            `ai-4-snow kb page index -i ${name}`,
          );
        if (wanted && given.part) throw new UsageError("name the part either in the page id or with --part, not both");
        const ref = wanted ? parsePageId(`${given.id}.${ctx.values.part}`) : given;
        if (!ref)
          throw new UsageError(
            `"${arg}" with --part ${ctx.values.part} is not a page id; page ids are ${ENTRY_PAGE_ID_FORMS}, ${PAGE_ID_FORMS}, ${OBJECT_PAGE_ID_FORMS}`,
          );
        const served = servePage(pageSource, ref);
        if (!served.found) {
          if (!served.table) throw new KnowledgeError(`page "${ref.id}" not found in the knowledge of "${name}"`, `ai-4-snow kb find "<words>" -i ${name}`);
          throw new KnowledgeError(`page "${ref.id}" does not exist in the knowledge of "${name}"`, `the pages of this table: ${served.pages.join(", ")}`);
        }
        write(ctx.io.stdout, `${tagLine(ctx, name, host, source, build, meta, stale)}${markdownBlock(stripAnsi(served.body))}`);
        return EXIT.ok;
      }
      write(
        ctx.io.stdout,
        `${tagLine(ctx, name, host, source, build, meta, stale)}${markdownBlock(stripAnsi(search(loadKnowledge(name, ctx.home, build), arg)))}`,
      );
      return EXIT.ok;
    },
  },
  {
    name: "history",
    usage: "history list | history show <id> | history purge [--before <date>] | history resolve <runId>  [-i name]",
    summary: "The local journal of runs and discovers on an instance (JSON); resolve settles an unknown outcome (not available yet)",
    moreHelp: async () => UNRESOLVED_HELP,
    maxArgs: 2,
    options: ["instance", "limit", "before", "part"],
    handler: (ctx) => {
      const [sub, arg] = ctx.args;
      const name = resolveInstanceName(ctx.values.instance, ctx.deps.env);
      if (sub === "resolve" && arg) return historyResolve(ctx, name, arg);
      // B-239: the journal holds instance messages and can be edited by anyone with the data folder: what
      // list and show print is marked untrusted, scanned by the tripwire, and cut to the stdout budget.
      const budget = maxStdout(ctx);
      sweepSpillObjects(ctx, name);
      if (sub === "list" && !arg) {
        const limit = ctx.values.limit === undefined ? 20 : Number(ctx.values.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_LIST_MAX)
          throw new UsageError(`--limit must be a whole number from 1 to ${HISTORY_LIST_MAX}`);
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
    },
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
    handler: async (ctx) => {
      const { values } = ctx;
      requireReason(ctx);
      const profile = selectInstance(ctx);
      refuseMandate(ctx, profile, "run");
      if (values.scope && values.scope !== "global") refuseScoped(ctx, profile);
      ctx.frame = await runFrame(ctx);
      refuseOnProtected(ctx, profile.protected);
      refuseWriteModeFlags(values);
      refuseInsecureTransport(ctx, profile);
      requireTicket(ctx, profile);
      const { waiver } = ticketOf(ctx, profile);
      const policyFlags = policyFlagsOf(ctx);
      // --write always records data changes for rollback (ARCH-13, SEC-R-24; --no-rollback with it is refused above,
      // B-024); without --write only --rollback does.
      const rollback = values.write ? !values["no-rollback"] : Boolean(values.rollback);
      const flags = {
        rollback,
        raw: Boolean(values.raw),
        scope: values.scope ?? "global",
        allowProtected: Boolean(values["allow-protected"]),
        write: policyFlags.write,
        allow: policyFlags.allow,
        force: policyFlags.force,
        ...(policyFlags.allowHeavy ? { allowHeavy: true } : {}),
        ...(values.timeout ? { timeout: values.timeout } : {}),
      };
      const timeoutSec = timeoutSeconds(values);
      const kb = values.kb === undefined ? undefined : checkKb(ctx, profile, values.kb);
      const stdoutLimit = maxStdout(ctx);
      outTarget(ctx, outProfileOf(ctx, profile.name));
      const resultLimit = maxResult(ctx);
      const input = await readScript(ctx.args[0], ctx.io, fileGuard(ctx));
      const script = input.text;
      if (values.file?.length && values.raw) throw new UsageError("--file needs the wrapper (A4S.params); drop --raw");
      const fileParams = values.file?.length ? readParamFiles(values.file, fileGuard(ctx)) : undefined;
      if (fileParams) Object.assign(flags, { files: fileParams.files });
      // B-021: a --file with hidden characters runs, with one warning per parameter.
      const fileWarnings = fileParams?.warnings ?? [];
      const options = {
        ...(values.scope ? { scope: values.scope } : {}),
        rollback,
        raw: Boolean(values.raw),
        timeoutMs: timeoutSec * 1000,
        ...(fileParams ? { params: fileParams.params } : {}),
      };
      // FIX-033: resolved once; every step below that reads or names the knowledge takes this build.
      const resolved = resolveOnce(ctx, profile.name, kb);
      const { known } = resolved;
      const notices = [...resolved.warnings];
      // B-330: in every document of the run, the dry run's and the approval's refusal too.
      if (kb?.changed !== undefined) notices.push(replacedWarning(profile.name, kb.check.checked, kb.build.id, kb.changed));
      const host = new URL(profile.baseUrl).host;
      const target = judgeTarget(ctx, profile.name, host, resolved);
      const usable = analyzerKnowledge(ctx, profile.name, host, known, notices);
      // FIX-318: knowledge that was built and cannot be used is unread, not absent.
      const unread = unreadKnowledge(ctx, profile.name, host, resolved, usable !== undefined);
      const verdict = judgeWith(usable, { ...resolved, write: policyFlags.write }, (schemaKnowledge) =>
        judgeScript(script, {
          target,
          raw: Boolean(values.raw),
          rollback,
          flags: policyFlags,
          // A dry run judges like check (OD-30, U16): the missing confirmation is no block there.
          // OD-47 (Q5): a query part built at run time warns on a confidential profile too (FIX-156).
          context: {
            protected: profile.protected,
            ...(profile.protected && values["dry-run"] ? { confirmationLater: true } : {}),
            ...(kbClass(ctx, profile.name).dataClass === "confidential" ? { confidential: true } : {}),
          },
          ...(schemaKnowledge ? { knowledge: schemaKnowledge } : {}),
          ...(profile.perfAllow ? { perfAllow: profile.perfAllow } : {}),
          ...(unread ? { unread } : {}),
          ...(fileParams ? { files: fileParams.params } : {}),
          includeInfo: Boolean(values.verbose),
        }),
      );
      if (verdict.decision === "usage") throw new UsageError(verdict.usage.join("; "));
      // B-255: write mode is --write, or a W/X write the analyzer found; a failed or unknown run in it is never re-run as it is.
      // judgeScript judges a table check by the same predicate (FIX-123).
      const writeMode = inWriteMode(policyFlags.write, verdict.mode);
      refuseWriteModeFlags(values, verdict);
      // B-273: the rules the policy let through: in the trailer of every POST and in the journal line's flags.
      const trail = policyTrail(verdict);
      if (trail) Object.assign(flags, { policy: trail });
      // A protected instance gets the read-only wrapper, without A4S's write helpers (B-227); the dry run shows it too.
      // B-034: in write mode, before() checks the literal write targets against the never list.
      const hooks = runHooks(verdict, { maxResult: resultLimit, protected: profile.protected, write: writeMode });
      // B-017: the run's canonical input (input.v0) from the one read of the script and of every
      // --file above, with the text the POST carries (a fixed nonce and run id); the dry run prints
      // that text and the hash, and the started line keeps the hash.
      const live = readLive(knowledgeDir(profile.name, ctx.home));
      const posted = postedScript(
        script,
        POSTED_NONCE,
        { ...options, hooks, trailer: attributionTrailer(attributionOf(ctx, profile, "run", POSTED_RUN_ID, trail)) },
        profile.protected,
      );
      const record = inputRecord({
        script,
        posted,
        files: fileParams?.files ?? [],
        flags: {
          ...policyFlags,
          rollback,
          raw: Boolean(values.raw),
          timeoutMs: options.timeoutMs,
          maxResult: resultLimit,
          scope: target.scope,
          reason: sanitiseReason(values.reason ?? ""),
          ticket: ticketOf(ctx, profile).ticket ?? (waiver ? "waived" : undefined),
        },
        instance: {
          host,
          user: profile.user,
          protected: profile.protected,
          ...(live?.host === host.toLowerCase() ? { instanceId: live.instanceId } : {}),
        },
        sysScope: options.scope ?? "global",
        versions: { cli: packageVersion(), analyzer: verdict.engine },
      });
      const inputHash = hashOfInput(record);
      // What the journal fingerprints of this run (B-239): the script as sent, B-017's input and each --file's bytes.
      const sent: Sent = { script, input: record, ...(fileParams ? { contents: fileParams.contents } : {}) };
      // B-931's gate and fields get the bytes about to be sent (B-017's input), before anything is printed or sent,
      // and of the profile its name and protection only, never its credentials; with --kb, whether it is the current build, and
      // B-021's --file warnings and FIX-033's of the knowledge, which its refusal carries.
      const approvalProfile = { name: profile.name, protected: profile.protected };
      const approvalWith = { ...(kb ? { kb: kb.check } : {}), ...(fileWarnings.length || notices.length ? { warnings: [...fileWarnings, ...notices] } : {}) };
      const approval: ApproveInput = { command: "run", values, script, verdict, profile: approvalProfile, input: { hash: inputHash, record }, ...approvalWith };
      ctx.deps.observeApproval?.(structuredClone(approval));
      // FIX-139: a raw script has no wrapper to read the production property, so it goes only where the last wrapped run read `false`.
      const rawRefusal = values.raw && !values["dry-run"] ? rawProductionRefusal(live, host, profile.name) : undefined;
      if (rawRefusal) throw rawRefusal;
      approveGate(approval);
      if (values["dry-run"]) {
        // B-275: through the run's stdout budget and --out; it exits as the run would for this verdict, posting nothing.
        const { output: dry, refusal } = dryRunOutput(ctx, profile, input, verdict, target, {
          rollback,
          ...(waiver ? { waiver } : {}),
          warnings: [...fileWarnings, ...notices, ...ctx.classWarnings],
          inputHash,
          wrapped: posted,
        });
        const shown: RunOutput = { ...dry, ...approveFields(approval), ...(kb ? { kb: kbField(kb) } : {}) };
        printRun(ctx, kbQuotes(shown.kb) ? markUntrusted(shown, ["kb"]) : shown, stdoutLimit);
        if (!refusal) return EXIT.ok;
        write(ctx.io.stderr, `ai-4-snow: ${refusal.failure}: ${refusal.message}\n`);
        return refusal.exit;
      }
      // OD-11 (B-227): a protected instance is read-only. No flag unlocks a write, so the user is
      // never asked to confirm one: refused before the confirmation, and not an attempt to retry.
      if (verdict.writeRefused) {
        const what = verdict.refused.length ? `the script has ${verdict.refused.join(", ")}` : "a write was asked for";
        const message = `Not sent: the protected instance "${profile.name}" is read-only (${what}).`;
        recordBlocked(ctx, profile, verdict, flags, sent, undefined, { failure: "protected", message });
        throw new ProtectedError(profile.name, message, {
          next: verdict.next ?? readOnlyNext(verdict.refused),
          analysis: analysisOutput(verdict, target, input),
        });
      }
      if (verdict.decision === "block") {
        const attempt = blockedAttempt(ctx, profile, verdict);
        recordBlocked(ctx, profile, verdict, flags, sent, attempt);
        throw new BlockedError(blockedMessage(verdict), {
          instance: profile.name,
          next: attemptNext(verdict, attempt),
          analysis: analysisOutput(verdict, target, input),
          ...(attempt ? { attempt } : {}),
        });
      }
      // The user confirms the script that will run: after the analyzer, before anything is sent.
      // A dry run sends nothing, so it needs no confirmation.
      guardAndRecord(ctx, profile, "run", "this read-only script may run on", flags, true, sent);
      try {
        resetAttempts(ctx.home, attemptKey(profile.name, ctx.args[0]), ctx.deps.now());
      } catch {
        // The guard is advice; the run goes on.
      }
      warnNoDiscover(ctx);
      // With --kb, checkKb found a build: the knowledge is not missing.
      const knowledge = kb ? undefined : knowledgeReport(profile, known?.meta);
      // Write-ahead: the started line exists before anything is sent (SEC-R-05); on a protected
      // instance (OD-11, B-227), and in write mode on any profile (B-024: written and flushed under
      // the journal's lock), the run stops when it cannot be written. sendRun writes it once the
      // run's flight is held (B-023: the lock, the markers read, a write's marker on disk) and before
      // the sign-in, so a refused flight writes no started line, and a line that cannot be written
      // lands the flight as not sent, its marker removed. B-020: the run's nonce is made before it,
      // and the line keeps the nonce's tag, which the trailer of the POST carries; --raw posts no
      // wrapper, so it has neither.
      rememberClass(ctx, profile);
      const runId = newRunId();
      const nonce = values.raw ? undefined : newNonce();
      const tag = nonce === undefined ? undefined : nonceTag(nonce);
      const historyWarnings: string[] = [];
      let ahead: ReturnType<typeof journalAhead> | undefined;
      const shownTarget = waiver ? { target: runTarget(ctx, profile, target, verdict, rollback, waiver) } : {};
      const trailer = attributionTrailer(attributionOf(ctx, profile, "run", runId, trail));
      // B-959: what a record that goes during the run held; the run's document never follows a lower class than this one.
      const atStart = classStateOf(ctx, profile);
      // FIX-195: the run reads the production flag after this time; live.json keeps the newest read. A clock that
      // fails here fails where the run's own records need it, not before the request.
      let sentAt: number | undefined;
      try {
        sentAt = ctx.deps.now();
      } catch {
        sentAt = undefined;
      }
      const result = await sendRun(
        profile,
        script,
        {
          ...options,
          hooks,
          trailer,
          ...(nonce ? { nonce } : {}),
          fetchImpl: ctx.deps.fetchImpl,
          ...(ctx.deps.signal ? { signal: ctx.deps.signal } : {}),
          ...authBackoff(ctx),
          // B-028: after a write run that came back with a history id, one generated read-only script in the same session.
          ...(writeMode
            ? {
                followUp: (first: { historyId?: string }) =>
                  isSysId(first.historyId)
                    ? { script: followUpScript(first.historyId), trailer: attributionTrailer(attributionOf(ctx, profile, "run", runId, trail), "rollback") }
                    : undefined,
              }
            : {}),
        },
        {
          command: "run",
          id: runId,
          writeMode,
          stderr: ctx.io.stderr,
          ahead: () => {
            ahead = journalAhead(ctx, profile, () => startedLine(ctx, profile, "run", runId, flags, sent, tag, historyWarnings), writeMode, historyWarnings);
            return ahead.failure;
          },
        },
      );
      if (ahead?.failure) {
        const refused: RunOutput = {
          v: 1,
          command: "run",
          ok: false,
          failure: "io",
          message: ahead.failure.message,
          io: ahead.failure.io,
          instance: profile.name,
          ran: "no",
          returned: false,
          logs: [],
          ...shownTarget,
          durationMs: 0,
          host: new URL(profile.baseUrl).host,
          // What landing the flight reported: a taken-over lock, or a marker that could not be removed.
          ...(result.warnings?.length ? { warnings: result.warnings } : {}),
        };
        print(ctx, refused);
        return outcome(ctx, refused);
      }
      const historyFile = ahead?.file;
      if (result.precondition) result.precondition = explainSchema(result.precondition, verdict);
      // Secret redaction (B-216): stdout and spill files unless the user allowed secrets for
      // this run; history always. It never changes the outcome.
      const returned = result.result !== undefined;
      const redacted = redactRun(
        {
          returned,
          result: result.result,
          logs: result.logs,
          platformLog: result.platformLog,
          platformError: result.platformError,
          error: result.error,
          platformMessages: result.platformMessages,
          capture: result.capture,
          capped: result.capped,
        },
        { host: new URL(profile.baseUrl).host },
      );
      const showSecrets = secretsAllowed(policyFlags.allow, profile.protected);
      // B-959: the script ran (or may have), so from here on what fails on this machine is a warning, never the outcome.
      const local: { warnings?: string[] } = {};
      let domain: DomainRef | undefined;
      afterRun(ctx, local, "session domain not named", () => {
        domain = runDomain(ctx, profile.name, known, result);
      });
      const { capped, rollbackLink, followUp, unconfirmed, production: observedProduction, smtp, policy: _policy, ...answer } = result;
      const handles =
        writeMode && result.historyId && result.ran !== "no"
          ? resolveHandles({
              historyId: result.historyId,
              ...(rollbackLink ? { headerContext: rollbackLink } : {}),
              requested: rollback,
              ...(followUp ? { followUp } : {}),
              at: ctx.deps.now(),
            })
          : undefined;
      // The row's context, not the page's link, is the run's (B-028).
      if (handles) delete answer.rollbackContext;
      const undo: RollbackHandles = handles ?? {
        ...(result.historyId ? { historyId: result.historyId } : {}),
        reversible: "unknown",
        rollbackUntil: "unknown",
      };
      // B-255: a failed run in write mode (--write, or the analyzer found a W/X write) may have
      // committed writes before it failed; it must never be re-run as it is (writeMode, above).
      // B-279: only after the script started; a failure proven before its first line wrote nothing.
      const writeFailed = result.failure === "script" && writeMode && result.ran === "yes";
      // B-232: nor may a run in write mode whose outcome is unknown (exit 4).
      const writeUnknown = result.ran === "unknown" && writeMode;
      const output: RunOutput = {
        v: 1,
        command: "run",
        ...answer,
        ...(capped ? { resultCapped: { ...(showSecrets ? capped : (redacted.capped ?? capped)), limit: resultLimit } } : {}),
        ...(showSecrets
          ? {}
          : {
              ...(returned ? { result: redacted.result } : {}),
              logs: redacted.logs,
              ...(redacted.platformLog ? { platformLog: redacted.platformLog } : {}),
              ...(redacted.platformError !== undefined ? { platformError: redacted.platformError } : {}),
              ...(redacted.error ? { error: redacted.error } : {}),
              ...(redacted.platformMessages ? { platformMessages: redacted.platformMessages } : {}),
              ...(redacted.capture ? { capture: redacted.capture } : {}),
              ...(redacted.redactions ? { redactions: redacted.redactions } : {}),
            }),
        ...(writeFailed ? { writesMayHaveCommitted: true as const, next: writeFailureNext(undo) } : {}),
        ...(writeUnknown ? { next: writeUnknownNext(undo) } : {}),
        // FIX-035: in read mode the page that was cut short after its outcome marker may be run again.
        ...(unconfirmed && !writeMode ? { next: READ_UNCONFIRMED_NEXT } : {}),
        ...(result.ran === "no" && (result.failure === "precondition" || result.error?.kind === "compile")
          ? {
              next: notStartedNext(result),
              ...(result.precondition ? { needsUserConfirmation: false as const } : {}),
              ...(result.precondition && result.precondition.kind !== "schema" ? { stopRetrying: true as const } : {}),
            }
          : {}),
        ...(handles ? handleFields(handles) : {}),
        ...(domain ? { domain } : {}),
        returned,
        ...(knowledge ? { knowledge } : {}),
        ...(kb ? { kb: kbField(kb) } : {}),
        ...(verdict.findings.length || verdict.schemaAssertions ? { analysis: analysisOutput(verdict, target, input) } : {}),
        ...shownTarget,
        host: new URL(profile.baseUrl).host,
      };
      if (fileWarnings.length || notices.length) output.warnings = [...fileWarnings, ...notices, ...(output.warnings ?? [])];
      if (handles?.warnings.length) output.warnings = [...(output.warnings ?? []), ...handles.warnings];
      if (capped) {
        output.warnings = [
          ...(output.warnings ?? []),
          `the result's JSON (${capped.chars} characters) is above the --max-result cap of ${resultLimit / 1024} KB and stayed on the instance; resultCapped.shape shows what it held. ` +
            "Return less (aggregate, setLimit, fewer fields), or rerun with a larger --max-result only if the script is read-only: a rerun repeats its writes",
        ];
      }
      addClassWarnings(ctx, output);
      if (local.warnings) output.warnings = [...(output.warnings ?? []), ...local.warnings];
      afterRun(ctx, output, `the profile "${profile.name}" could not be read after the run, so its class counts as confidential`, () => {
        const inForce = classStateOf(ctx, profile);
        const fromClass = [...inForce.warnings, ...recordWarnings(inForce.policy)];
        if (fromClass.length) output.warnings = [...(output.warnings ?? []), ...fromClass];
      });
      const fromKnowledge = knowledgeWarnings(profile, kb, known?.meta, result);
      if (fromKnowledge.length) output.warnings = [...(output.warnings ?? []), ...fromKnowledge];
      afterRun(ctx, output, "the access to the profiles was not checked", () => {
        const exposed = permissionWarnings([profile.name], ctx.deps.env, ctx.deps.platform);
        if (exposed.length) output.warnings = [...exposed, ...(output.warnings ?? [])];
      });
      const ignoredResults = historyResultsWarning(ctx.deps.env);
      if (ignoredResults) output.warnings = [...(output.warnings ?? []), ignoredResults];
      if (historyWarnings.length) output.warnings = [...(output.warnings ?? []), ...historyWarnings];
      afterRun(ctx, output, "knowledge marker not written", () => markLive(ctx, profile, kb, known, result, output, sentAt));
      afterRun(ctx, output, "capability record not voided", () => voidStaleCapability(ctx, profile, result));
      // B-025: a result is fingerprinted only under a key whose stores are this instance's own; a run that
      // never reached the instance (ran no) has no result, and binds nothing.
      let ownStores = false;
      let staleIdentity = false;
      if (result.ran !== "no")
        afterRun(ctx, output, "identity record not written", () => {
          ownStores = checkStoreIdentity(ctx, profile, result.live?.instanceId, output, false, () => {
            staleIdentity = true;
          });
        });
      // B-271: an identity or a production flag other than the confirmed one raises the class, until a person confirms it again.
      const reported = { ...result.live, production: observedProduction };
      // FIX-263: a production refusal proves the flag though nothing ran (B-268), so the class record takes it with the
      // identity the refusal reported, as from a run: without those marks another instance's later `false` could end the floor.
      const refusedAsProduction = result.ran === "no" && observedProduction === "true";
      let observed = result.ran === "no" && !refusedAsProduction;
      if (!observed)
        afterRun(ctx, output, "class record not written", () => {
          const raised = observeRun(profile.name, host, reported, ctx.deps.env, { dataDir: ctx.home, now: ctx.deps.now });
          if (raised.length) output.warnings = [...(output.warnings ?? []), ...raised];
          observed = true;
        });
      // B-959: the document follows what the run reported too, also when no record took it.
      const { profile: documentProfile, warning: unrecorded } = ranProfile(outProfileOf(ctx, profile.name), {
        before: atStart.policy,
        unheld: unheldFloors(ctx.home, profile.name, host, reported, atStart.record?.marks),
        observed,
        raised: atStart.policy.dataClass !== "confidential" && reportedFloors(atStart.record, atStart.record?.marks, host, reported).length > 0,
      });
      if (unrecorded) output.warnings = [...(output.warnings ?? []), unrecorded];
      // FIX-158: what the run read, over what the target said before it; a run that read nothing (--raw, a lost marker) leaves the record's.
      if (result.ran !== "no") refreshProduction(ctx, profile, output, observedProduction ?? (result.ran === "yes" && !values.raw ? "unknown" : undefined));
      else if (refusedAsProduction) refreshProduction(ctx, profile, output, "true");
      if (writeMode && result.ran !== "no") {
        // The document's class: confidential at the start, after the run, or by what the run reported and no record holds.
        const mail = smtpWriteWarning({ dataClass: documentProfile.policy.dataClass, role: atStart.role }, smtp);
        if (mail) output.warnings = [...(output.warnings ?? []), mail];
      }
      if (!values["no-history"] && historyFile) {
        afterRun(ctx, output, "history not written", () => {
          const sweepWarnings: string[] = [];
          output.historyFile = appendHistory(
            profile.name,
            {
              v: HISTORY_VERSION,
              kind: "finished",
              id: runId,
              at: new Date(ctx.deps.now()).toISOString(),
              outcome: {
                ok: result.ok,
                ...(result.failure ? { failure: result.failure } : {}),
                ran: result.ran,
                ...(result.cancel ? { cancel: result.cancel } : {}),
                ...(result.message ? { message: result.message } : {}),
              },
              result: recordResult(
                returned,
                redacted.result,
                returned && ownStores
                  ? deriveKey("history", storeKey(profile), { configDir: pathsFor(ctx.deps.env, ctx.deps.platform).configDir, dataDir: ctx.home })
                  : undefined,
              ),
              durationMs: result.durationMs,
              ...(result.historyId ? { historyId: result.historyId } : {}),
              ...(handles ? handleFields(handles) : {}),
              // FIX-161: a run whose identity check failed says so, with the instance_id it reported: its fingerprints read unknown.
              ...(staleIdentity
                ? { staleIdentity: { ...(instanceIdOf(result.live?.instanceId) ? { instanceId: instanceIdOf(result.live?.instanceId) } : {}) } }
                : {}),
              // B-350: the line keeps the instance's times, never the skew (the local clock's, of this one answer).
              ...(result.instanceTime && (result.instanceTime.t0 || result.instanceTime.t1)
                ? {
                    instanceTime: {
                      ...(result.instanceTime.t0 ? { t0: result.instanceTime.t0 } : {}),
                      ...(result.instanceTime.t1 ? { t1: result.instanceTime.t1 } : {}),
                    },
                  }
                : {}),
            },
            ctx.home,
            historyOptions(ctx, sweepWarnings),
          );
          if (sweepWarnings.length) output.warnings = [...(output.warnings ?? []), ...sweepWarnings];
        });
      }
      // B-023: a run its flight refused (busy, unresolved, or io: nothing of its script went out) has no
      // result to spill, so it is printed whole, as B-227's io refusal is, and --out drops none of its fields.
      if (result.failure === "busy" || result.failure === "unresolved" || result.failure === "io") print(ctx, markRun(output));
      else printRun(ctx, markRun(output), stdoutLimit, documentProfile);
      return outcome(ctx, result);
    },
  },
];

function commandHelp(command: Command): string {
  const own = Object.values(command.ownOptions ?? {}).map(({ help }) => help);
  const listed = (names: readonly OptionName[]): [string, string][] => names.flatMap((name) => (OPTION_HELP[name] ? [OPTION_HELP[name]] : []));
  const helps = command.ownOptionsAfter
    ? [...listed(command.options), ...own, ...listed(COMMON_OPTIONS)]
    : [...own, ...listed([...command.options, ...COMMON_OPTIONS])];
  const lines = helps.map((help) => `  ${help[0].padEnd(24)}${help[1]}`);
  return `Usage: ai-4-snow ${command.usage}\n\n${command.summary}\n\nOptions:\n${lines.join("\n")}\n`;
}

function pick(names: readonly OptionName[]): Partial<typeof OPTIONS> {
  return Object.fromEntries(names.map((name) => [name, OPTIONS[name]]));
}

function ownOptions(command: Command): Record<string, { type: "string" | "boolean" }> {
  return Object.fromEntries(Object.entries(command.ownOptions ?? {}).map(([name, { type }]) => [name, { type }]));
}

/** The rows whose first argument may name a subcommand, which refines the command an envelope names. */
const SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
  kb: KB_SUBCOMMANDS,
  history: ["list", "show", "purge", "resolve"],
  agent: ["install", "uninstall", "recipe"],
};

/**
 * The command table as parseInvocation reads it (B-142): each row's options (its own, the common ones and its
 * ownOptions, the kb views' flags read from their page module at each call, B-919), its positionals and subcommands.
 */
function grammar(): Grammar {
  const subcommand = (name: string) => {
    const listed = SUBCOMMANDS[name];
    if (!listed) return undefined;
    return (args: readonly string[]): string | undefined => {
      if (!listed.includes(args[0] ?? "")) return undefined;
      return name === "kb" && args[0] === "pages" && args[1] === "build" ? "pages build" : args[0];
    };
  };
  const rows = COMMANDS.map((command): [string, CommandGrammar] => {
    const refine = subcommand(command.name);
    return [
      command.name,
      {
        usage: command.usage,
        options: { ...pick([...command.options, ...COMMON_OPTIONS]), ...ownOptions(command) },
        maxArgs: command.maxArgs,
        ...(command.raw ? { raw: true } : {}),
        ...(refine ? { subcommand: refine } : {}),
      },
    ];
  });
  return { commands: new Map(rows), guessed: GUESSED_FLAGS };
}

/**
 * The invocation dispatch acts on for `argv` (B-142): parseInvocation over this module's command table. The guard
 * shim (tools/guard/) and the eval's graders (eval/lib/argv.mjs) read argv through it, so the three parses are one.
 * Throws an InvocationError where dispatch exits 64.
 */
export function invocationOf(argv: readonly string[]): Invocation {
  return parseInvocation(argv, grammar());
}

/** Every command of the table, one with subcommands by each of them (`kb table`, `history show`): what the sink register covers (B-241). */
export function commandNames(): string[] {
  return COMMANDS.flatMap(({ name }) => SUBCOMMANDS[name]?.map((sub) => `${name} ${sub}`) ?? [name]);
}

/**
 * Every option of the command table by its long name, OPTIONS' type first where a row's own option shares a name
 * (B-142): the eval's graders read an argv the CLI refuses with it, leniently, for what the call asked for.
 */
export function invocationOptions(): Record<string, OptionSpec> {
  const options: Record<string, OptionSpec> = { ...OPTIONS };
  for (const command of COMMANDS) for (const [name, { type }] of Object.entries(command.ownOptions ?? {})) options[name] ??= { type };
  return options;
}

/** The selected profile's address for the proxy pre-check; undefined when it cannot be read (the command then reports why). */
function selectedInstanceUrl(explicit: string | undefined, env: Env): URL | undefined {
  try {
    return new URL(`https://${profileHost(resolveInstanceName(explicit, env), env)}`);
  } catch {
    return undefined;
  }
}

/**
 * The asking commands (OD-62, E2-Q1): `run`, `probe` and `discover`, and a person's commands
 * (`add`, `use`, `class`, `migrate`, `history purge`). At its start each deletes, and records, every
 * instance's replaced builds of an older masking version that are due (FIX-032). Never `kb`,
 * `check`, `doctor` or another auto-approved command (R-09). The asking `story` verbs and the person's story
 * commands join when they are built (B-919). The person's `approval-key` (B-913) does not: it writes nothing but its
 * key, and nothing at all when it refuses.
 */
const ASKING_COMMANDS: ReadonlySet<string> = new Set(["run", "probe", "discover", "add", "use", "class", "migrate", "history purge"]);

/**
 * B-271: the asking commands that bring the data classes up to date first (syncClasses). `migrate` moves the old
 * layout into a data folder it expects empty, and `class` lets the person confirm before anything is removed.
 */
const CLASS_SYNC: ReadonlySet<string> = new Set([...ASKING_COMMANDS].filter((name) => name !== "migrate" && name !== "class"));

/** The name the person's commands must be invoked by (FIX-085). */
const BINARY_NAME = "ai-4-snow";

/**
 * The marker of a package runner in `env`, if any (FIX-085): npx and `npm exec` set `npm_command=exec` and
 * `npm_lifecycle_event=npx`; npm, pnpm, yarn and bun name themselves in `npm_config_user_agent`, which their
 * configuration can change, and npm sets `npm_execpath` too. `node --run`, which runs a package.json script with no
 * package manager, sets `NODE_RUN_SCRIPT_NAME` (FIX-288). Only the variable is named, never its value.
 */
function packageRunner(env: Env): string | undefined {
  if (env.npm_command === "exec") return "npm_command=exec";
  if (env.npm_lifecycle_event === "npx") return "npm_lifecycle_event=npx";
  const agent = /^(npm|pnpm|yarn|bun)\//.exec(env.npm_config_user_agent ?? "");
  if (agent) return `npm_config_user_agent names ${agent[1]}`;
  if (env.npm_execpath) return "npm_execpath is set";
  return env.NODE_RUN_SCRIPT_NAME !== undefined ? "NODE_RUN_SCRIPT_NAME is set" : undefined;
}

/**
 * Why a person's command may not run as it was started (FIX-085), or undefined when it may: the binary invoked by its
 * exact name, or as this package's build/bin.js, and no package runner between. On a case-insensitive file system the
 * shell runs the binary for another case of its name or a letter the file system folds, and a runner runs it for
 * `npx ai-4-snow …`; a recipe's prefix rule for `ai-4-snow …` matches none of them.
 */
function personInvocationProblem(deps: CliDeps): string | undefined {
  const invoked = deps.invokedAs;
  if (!invoked) return "this process was not started as the ai-4-snow binary";
  if (invoked.name !== BINARY_NAME && !invoked.ownBin)
    return `the binary was not invoked by its exact name "${BINARY_NAME}" (another case of it, a letter the file system folds, or a link)`;
  const runner = packageRunner(deps.env);
  return runner ? `it runs under a package runner (${runner})` : undefined;
}

async function dispatch(argv: string[], io: CliIo, deps: ResolvedDeps, called: { command: string }, stderr: AgentStderr): Promise<number> {
  // The one parse (B-142): the guard shim and the eval's graders read argv through invocationOf too.
  let invocation: Invocation;
  try {
    invocation = invocationOf(argv);
  } catch (error) {
    if (!(error instanceof InvocationError)) throw error;
    called.command = error.command;
    throw new UsageError(error.message, error.hint);
  }
  deps.observeInvocation?.(structuredClone(invocation));
  const { command: name, subcommand } = invocation;
  const values = invocation.values as Values;
  const args = invocation.args;
  if (name === undefined) {
    write(io.stdout, values.version ? `${packageVersion()}\n` : `${helpText(deps.env)}\n`);
    return EXIT.ok;
  }
  called.command = name;
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) throw new UsageError(`unknown command "${name}"`, "ai-4-snow --help");
  if (values.help) {
    write(io.stdout, `${commandHelp(command)}${command.moreHelp ? await command.moreHelp() : ""}`);
    return EXIT.ok;
  }
  // FIX-085: a person's command runs only when the shell ran the binary by its exact name, with no package runner between.
  const person = name === "approval-key" ? name : name === "story" && (args[0] === "frame" || args[0] === "approve") ? `story ${args[0]}` : undefined;
  const problem = person ? personInvocationProblem(deps) : undefined;
  if (person && problem) {
    called.command = person;
    throw new UsageError(
      `"${person}" is the person's command and runs only as "${BINARY_NAME} ${person} …", typed in their own terminal; ${problem}: nothing was run`,
      `${BINARY_NAME} ${name} --help`,
    );
  }
  if (subcommand !== undefined) called.command = `${name} ${subcommand}`;
  // FIX-178: an --approve that run or check refuses is refused before anything is read, the profiles of the checks below
  // included.
  if (command.name === "run" || command.name === "check") refuseApprove(values, command.name);
  // FIX-245: two profiles whose hosts share an instance key are refused before anything reads or writes a store, and so are
  // a profiles folder that cannot be listed and a profile naming a custom domain without a dot or a scheme, but by doctor,
  // which reports them (FIX-018).
  assertKeysApart(deps.env, command.name === "doctor" ? { doctor: true } : {});
  if (["run", "probe", "discover"].includes(command.name)) {
    const insecure = insecureTlsProblem(deps.env);
    if (insecure) throw new ConfigError(insecure, "unset NODE_TLS_REJECT_UNAUTHORIZED; to trust a corporate CA, set NODE_EXTRA_CA_CERTS to its PEM file");
    // A proxy setting NO_PROXY bypasses for the selected instance is never used, so it is no problem.
    const proxy = proxyProblem(deps.env, selectedInstanceUrl(values.instance, deps.env));
    if (proxy) throw new ConfigError(proxy, "set HTTPS_PROXY=http://host:port, or use a local helper such as px or cntlm");
  }
  if (command.name !== "migrate") {
    const legacy = legacyEntries({ deps });
    if (legacy.length) {
      write(
        io.stderr,
        `ai-4-snow: warning: files of the old layout found (${legacy.map((e) => e.item).join(", ")}); they are not used until you run: ai-4-snow migrate\n`,
      );
    }
  }
  const progress = values.quiet ? () => undefined : stderr.progress;
  const home = pathsFor(deps.env, deps.platform).dataDir;
  if (ASKING_COMMANDS.has(called.command)) {
    try {
      const purged = purgeReplacedBuilds(home, deps.now());
      for (const [instance, ids] of Object.entries(purged.deleted)) progress(`deleted ${ids.length} build(s) of "${instance}" masked by an older version`);
      for (const { instance, holder } of purged.tookOver)
        write(io.stderr, `ai-4-snow: warning: took over a stale lock of "${instance}"${takenOverText(holder)}\n`);
    } catch {
      /* best effort, never the command's outcome (a clock that fails): a later asking command deletes them */
    }
  }
  const classWarnings = CLASS_SYNC.has(called.command) ? syncClasses(deps.env, classSteps({ deps, io, home })) : [];
  for (const warning of classWarnings) write(io.stderr, `ai-4-snow: warning: ${warning}\n`);
  const ctx: Context = { args, values, io, deps, home, progress, classWarnings };
  return command.handler(ctx, called);
}

/** Runs one CLI invocation and resolves to its exit code; never rejects. */
export async function main(argv: string[], io: CliIo, given: CliDeps): Promise<number> {
  // The clock is resolved once (bin.ts wires none), so every handler and helper sees a function.
  const deps: ResolvedDeps = { ...given, now: given.now ?? Date.now };
  const called = { command: "cli" };
  // Stderr is for agents too: one prefixed plain line per message, progress on a TTY only.
  const stderr = agentStderr(io.stderr, io.stderrIsTTY);
  const agentIo: CliIo = {
    stdout: io.stdout,
    stderr,
    get stdin() {
      return io.stdin;
    },
    stdinIsTTY: io.stdinIsTTY,
    stdoutIsTTY: io.stdoutIsTTY,
    stderrIsTTY: io.stderrIsTTY,
  };
  try {
    return await dispatch(argv, agentIo, deps, called, stderr);
  } catch (error) {
    const { exit, envelope } = toEnvelope(called.command, error);
    const notBuilt = await notBuiltDocument(envelope);
    try {
      // Escaped like render()'s (B-214): a blocked script's syntax error or snippet can hold a hidden character (B-021).
      const json = escapeHiddenInJson(JSON.stringify(markAnalysis(envelope)));
      const ascii = argv.includes("--ascii");
      write(io.stdout, notBuilt ? render(notBuilt, { ascii }) : `${ascii ? toAscii(json) : json}\n`);
      write(stderr, `ai-4-snow: ${envelope.message}${envelope.hint ? ` (${envelope.hint})` : ""}\n`);
    } catch {
      /* the streams are gone; the exit code still tells */
    }
    return exit;
  } finally {
    try {
      stderr.end();
    } catch {
      /* as above */
    }
  }
}
