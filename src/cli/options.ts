// The options the commands share, by name, with their help lines.
import { APPROVE_HELP } from "../flags/approve.js";
import { TIMEOUT_HELP } from "../flags/timeout.js";
import { DEFAULT_MAX_RESULT_KB } from "../protocol.js";

/** `--max-result` upper bound in KB; larger results belong in an export, not a background script. */
export const MAX_RESULT_KB = 64 * 1024;
/** `history list --limit` upper bound (B-239). */
export const HISTORY_LIST_MAX = 200;

export const OPTIONS = {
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
  allow: { type: "string", multiple: true },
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

export type OptionName = keyof typeof OPTIONS;

/** Options every command accepts. */
export const COMMON_OPTIONS: readonly OptionName[] = ["pretty", "verbose", "ascii", "quiet", "help"];

/** Per-option help lines; an option without one is accepted but not listed (deprecated). */
export const OPTION_HELP: Partial<Record<OptionName, [string, string]>> = {
  instance: ["-i, --instance <name>", 'Instance to use (default: the one set with "use")'],
  scope: ["--scope <sys_id>", "Application scope sys_id (default: global)"],
  rollback: ["--rollback", "Record data changes for rollback"],
  raw: ["--raw", "Post the script as written (no return-value wrapper); refused with --write, or when the analyzer finds a write or tier-X operation"],
  file: ["--file <name>=<path>", "Pass a local text file to the script as A4S.params.<name> (repeatable; 1 MB in total)"],
  timeout: ["--timeout <seconds>", TIMEOUT_HELP],
  "allow-protected": ["--allow-protected", "Required to run on an instance marked SN_PROTECTED=true"],
  "retry-auth": ["--retry-auth", "Sign in even within 15 minutes of a failed sign-in"],
  "no-history": ["--no-history", "Do not append the run to the local history; refused with --write, or when the analyzer finds a write or tier-X operation"],
  resume: ["--resume", "Continue an interrupted discover from its last stored page (with --all-domains --reason when that one read every domain)"],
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
  reason: [
    "--reason <text>",
    "Why the run is needed (required with --write, with discover --all-domains and on protected instances); never a secret, a token or a password",
  ],
  ticket: [
    "--ticket <id>",
    "The change or incident the run belongs to; required on a protected instance unless its profile waives it; kept in history and the script trailer; its number only, never a secret, a token or a password",
  ],
  allow: [
    "--allow <RULE[:table]>",
    "One tier-X operation the user approved: RULE:table when the finding names its table, RULE when it names none; on a protected instance only a heavy read, as RULE:table; repeat the flag for each; never a rule of the never list",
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
