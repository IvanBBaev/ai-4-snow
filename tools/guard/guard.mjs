#!/usr/bin/env node
// GUARD-SHIM v1 (B-142; OD-28, OD-50, OD-53 I4-U21, OD-57 I4-Q26): an accident guard in front of ai-4-snow for agent
// runs under the charter. `node tools/guard/guard.mjs --config <file> -- <argv…>` reads argv with the CLI's own parse
// (invocationOf in build/cli.js, the one dispatch acts on and the eval's graders read), lets through only what RULES
// allows, and runs the CLI by this process's Node binary and this repository's build/bin.js, once both hashes match the
// configuration. A `run` goes only from the archived copy of its script, and only when its dry run's inputHash is in
// the reviewed list. The charter and the configuration stay outside the repository (README.md beside this file).
// It is no isolation: `node build/bin.js`, `npx` or `curl` bypass it, and OS isolation stays a precondition.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, writeSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Bumped with every change of RULES; the independent review that every change of tools/guard/** needs holds that
 * (docs/review-records/review-paths.txt). test/guard-shim.test.js records each version's table hash.
 */
export const GUARD_SHIM_VERSION = "1.2.0";
/** The SHA-256 of RULES (rulesHash) that this version decides by: a guard whose table differs from it runs nothing. */
export const RULES_SHA256 = "f8d54d0f1ca77993fd1e9ecbec390984e7cd0b55b80cefa55ccc4d8fcd8208b8";

/** The repository this file belongs to: its build/ is the CLI the guard runs. */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const freeze = (value) => {
  if (value && typeof value === "object") for (const item of Object.values(value)) freeze(item);
  return Object.freeze(value);
};

/**
 * Everything the guard decides by. Patterns are regular-expression sources (flag `u`; `i` too for the environment).
 * A change here needs a new GUARD_SHIM_VERSION, its RULES_SHA256 and its pin: test/guard-shim.test.js holds that the
 * table, its record and the newest pin agree; the review of tools/guard/** holds that the version is new.
 */
export const RULES = freeze({
  /** A call whose environment holds a matching name is refused; the value is never shown. */
  refusedEnvironment: "^(NODE_|AI4SNOW_)|(^|_)PROXY$",
  /** The CLI's environment: these of the call's, and the configuration's ai-4-snow folders. */
  passedEnvironment: ["HOME", "LANG", "PATH", "TZ"],
  configFolders: ["AI4SNOW_CONFIG", "AI4SNOW_DATA", "AI4SNOW_HOME"],
  /** The folders the configuration must name, so that the caller's home never picks the CLI's profiles or journal. */
  configRequired: ["AI4SNOW_HOME"],
  /**
   * Characters refused in every argument: controls, format characters (every bidi control among them), surrogates,
   * private use, line and paragraph separators, tags, and U+FFFD, which an argument that is not UTF-8 decodes to.
   */
  argvRefused: "[\\p{Cc}\\p{Cf}\\p{Cs}\\p{Co}\\p{Zl}\\p{Zp}\\u{E0000}-\\u{E007F}\\u{FFFD}]",
  /**
   * The same in each line of the script but tab; a line ends at a line feed, after a carriage return or not, and a
   * carriage return elsewhere is refused. The script decodes as strict UTF-8.
   */
  scriptRefused: "[\\u0000-\\u0008\\u000B-\\u001F\\u007F-\\u009F\\p{Cf}\\p{Cs}\\p{Co}\\p{Zl}\\p{Zp}\\u{E0000}-\\u{E007F}\\u{FFFD}]",
  maxScriptBytes: 1048576,
  /** Flags every allowed form may carry: they change only how the answer is printed. */
  presentation: ["ascii", "pretty", "quiet", "verbose"],
  /** The commands let through; every other one is refused. */
  commands: ["check", "guide", "run"],
  /** The forms let through, each with the values it may carry besides the presentation flags. */
  forms: {
    version: { values: ["help", "version"] },
    help: { values: ["help"] },
    "command-help": { commands: ["check", "guide", "run"], values: ["help"] },
    guide: { maxArgs: 1, values: [] },
    check: { values: [] },
    run: { values: ["allow-protected", "instance", "reason", "ticket", "timeout"] },
  },
  /** run's `--timeout`: whole seconds, written plainly, at most `max`. */
  timeout: { pattern: "^[1-9][0-9]*$", max: 60 },
  /** run's `--ticket`: the CLI's own rule (its checkTicket), and every ID, as that rule reads the IDs, holds a digit. */
  ticket: { cli: true, digit: true },
  /** What `check` of the archived script and its dry run must answer. */
  check: { decision: "pass", mode: "read", suppressed: false },
  /** A line that holds it is a suppression comment, or reads like one. */
  suppression: "ai4snow-disable",
  /** Refused by name on any line, compared in lower case, until these items are on main. */
  interim: {
    until: ["B-026", "B-259"],
    names: [
      "sn_atf",
      "TableUtils",
      "GlideUpdateSet",
      "GlideUpdateManager2",
      "sys_update_set",
      "sys_user_preference",
      "apps.current_app",
      "setPreference",
      "savePreference",
    ],
  },
  /**
   * What the build's hash covers: build/, and the package's own files that the build reads from outside build/ at run
   * time: package.json (the version), released-hashes.json (the released skill hashes agent install and doctor read),
   * the guide's text and the parser.
   */
  build: ["build", "package.json", "released-hashes.json", "skills/ai-4-snow", "vendor"],
});

const EXIT = { ok: 0, refused: 3, usage: 64, internal: 70 };
const HEX64 = /^[0-9a-f]{64}$/;
const PROFILE = /^[a-z0-9][a-z0-9_-]{0,62}$/i;
const CONFIG_KEYS = ["archiveDir", "build", "env", "inputHashes", "logDir", "node", "profile", "v"];
const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_CAPTURE_BYTES = 16 * 1024 * 1024;
export const LOG_FILE = "guard.jsonl";

/** A refusal: the rule that refused, a message that never shows a value of the environment or the script, its exit. */
export class GuardRefusal extends Error {
  constructor(rule, message, { hint, exit = EXIT.refused, details } = {}) {
    super(message);
    this.name = "GuardRefusal";
    this.rule = rule;
    this.hint = hint;
    this.exit = exit;
    this.details = details;
  }
}

const refuse = (rule, message, options) => {
  throw new GuardRefusal(rule, message, options);
};

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** JSON with sorted keys, so a table's hash is its content's and not its order's. */
const canonical = (value) =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : value && typeof value === "object"
      ? `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
          .join(",")}}`
      : JSON.stringify(value);

/** The SHA-256 of a rule table's canonical JSON. */
export function rulesHash(rules = RULES) {
  return sha256(canonical(rules));
}

/** JSON in ASCII only (\uXXXX escapes, lossless): it survives any console code page. */
const asciiJson = (value) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

const codePoint = (char) => `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`;

// ---------------------------------------------------------------------------------------------
// Hashes and the CLI's commit

/** The SHA-256 of a file's bytes. */
export function fileHash(file) {
  return sha256(readFileSync(file));
}

/**
 * The build's SHA-256: every file of RULES.build below `root` as a `<path>\0<sha256>` line, sorted by its path with
 * `/` separators. A link, or anything but a file or a folder, fails it.
 */
export function buildHash(root) {
  const lines = [];
  const walk = (full, relative) => {
    const stat = lstatSync(full);
    if (stat.isDirectory()) for (const entry of readdirSync(full).sort()) walk(path.join(full, entry), `${relative}/${entry}`);
    else if (stat.isFile()) lines.push(`${relative}\0${fileHash(full)}`);
    else throw new Error(`${relative} is neither a file nor a folder`);
  };
  for (const entry of RULES.build) walk(path.join(root, entry), entry);
  return sha256(lines.sort().join("\n"));
}

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/**
 * A ref name git accepts, in these characters: below refs/, no empty part, no part that starts with a dot or ends
 * with `.lock`, no `..`, and no dot at the end.
 */
const refName = (ref) =>
  /^refs\/[A-Za-z0-9._/-]+$/.test(ref) &&
  !ref.includes("..") &&
  !ref.endsWith(".") &&
  ref.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
/** git reads at most this many refs for HEAD, HEAD's own read included. */
const SYMREF_DEPTH = 5;
/** git's per-worktree refs: a linked worktree keeps them in its own git folder; every other ref is shared. */
const PER_WORKTREE = /^refs\/(?:bisect|worktree|rewritten)\//;
/** A packed-refs line as git writes it: the commit, one space, the ref's name. */
const PACKED_LINE = /^([0-9a-f]{40}|[0-9a-f]{64}) (refs\/[^\u0000-\u0020\u007f]+)$/;
const PACKED_HEADER = "# pack-refs with:";
/** Without the trailing ASCII white space, as git reads HEAD and a loose ref. */
const trimEnd = (text) => text.replace(/[\t\n\v\f\r ]+$/, "");

/** A file of the git folder, read whole when it is a regular file of at most `max` bytes. */
function gitFile(file, max) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > max) throw new Error(`${file}: not a small file`);
  return readFileSync(file, "utf8");
}

/** gitFile, or undefined when there is no such file. */
function presentGitFile(file, max) {
  try {
    return gitFile(file, max);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** A loose ref's text, or undefined when there is none: no file, or a folder (git then reads packed-refs). */
function looseRef(dir, ref) {
  const file = path.join(dir, ...ref.split("/"));
  let stat;
  try {
    stat = lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
  return stat.isDirectory() ? undefined : trimEnd(gitFile(file, 4096));
}

/**
 * The refs of packed-refs as git writes it: an optional `# pack-refs with:` first line, then `<commit> <ref>` lines,
 * each followed by at most one `^<commit>` peel line, a line feed after the last, and the refs in order when the
 * header says `sorted`. Anything else, a ref named twice included, throws.
 */
function packedRefs(commonDir) {
  const refs = new Map();
  const text = presentGitFile(path.join(commonDir, "packed-refs"), 64 * 1024 * 1024);
  if (!text) return refs;
  if (!text.endsWith("\n")) throw new Error("packed-refs: an unterminated line");
  const lines = text.slice(0, -1).split("\n");
  const header = lines[0].startsWith(PACKED_HEADER) ? lines.shift() : "";
  const sorted = header.slice(PACKED_HEADER.length).split(" ").includes("sorted");
  let previous;
  let peelable = false;
  for (const line of lines) {
    if (peelable && line.startsWith("^") && COMMIT.test(line.slice(1))) {
      peelable = false;
      continue;
    }
    const [, commit, ref] = PACKED_LINE.exec(line) ?? [];
    if (!ref || refs.has(ref) || (sorted && previous !== undefined && Buffer.compare(Buffer.from(previous), Buffer.from(ref)) >= 0)) {
      throw new Error("packed-refs: a line git does not write");
    }
    refs.set(ref, commit);
    previous = ref;
    peelable = true;
  }
  return refs;
}

/**
 * A ref's text as git reads it: git's per-worktree refs from the worktree's own git folder, loose only; every other
 * ref from the common git folder, its loose file before its packed-refs line.
 */
function refText(gitDir, commonDir, ref) {
  const text = PER_WORKTREE.test(ref) ? looseRef(gitDir, ref) : (looseRef(commonDir, ref) ?? packedRefs(commonDir).get(ref));
  if (text === undefined) throw new Error(`${ref}: no such ref`);
  return text;
}

/**
 * The id the git folder's HEAD resolves to in git's file formats, read with no program started, or "unknown": a linked
 * worktree's `.git` file is one line, `gitdir: <folder>`, whose `commondir` names the common git folder; HEAD and
 * git's per-worktree refs come from the worktree's own folder, every other ref from the common one (refText,
 * packedRefs). The forms of these files that git refuses and test/guard-shim.test.js names give "unknown", and so do
 * some layouts git reads (a reftable repository, a link, `ref:` without a space). Neither the id's length against the
 * repository's object format nor the folder against git's own test of a git folder is checked.
 */
export function commitOf(root) {
  try {
    const dotGit = path.join(root, ".git");
    let gitDir = dotGit;
    if (lstatSync(dotGit).isFile()) {
      const text = gitFile(dotGit, 4096);
      const named = text.startsWith("gitdir: ") ? text.slice("gitdir: ".length).replace(/[\r\n]+$/, "") : "";
      if (!named || /[\r\n]/.test(named)) return "unknown";
      gitDir = path.resolve(root, named);
    }
    let commonDir = gitDir;
    const common = presentGitFile(path.join(gitDir, "commondir"), 4096);
    if (common !== undefined) {
      const named = common.replace(/\n+$/, "");
      if (!named) return "unknown";
      commonDir = path.resolve(gitDir, named);
    }
    let head = trimEnd(gitFile(path.join(gitDir, "HEAD"), 4096));
    for (let reads = 1; reads < SYMREF_DEPTH && head.startsWith("ref: "); reads += 1) {
      const ref = head.slice("ref: ".length).replace(/^[\t\n\v\f\r ]+/, "");
      if (!refName(ref)) return "unknown";
      head = refText(gitDir, commonDir, ref);
    }
    return COMMIT.test(head) ? head : "unknown";
  } catch {
    return "unknown";
  }
}

// ---------------------------------------------------------------------------------------------
// Paths

/** The real path of `file`, or of its deepest existing folder joined with the rest. */
function realPath(file) {
  const resolved = path.resolve(file);
  const missing = [];
  for (let at = resolved; ;) {
    try {
      return path.join(realpathSync.native(at), ...missing.reverse());
    } catch {
      const parent = path.dirname(at);
      if (parent === at) return resolved;
      missing.push(path.basename(at));
      at = parent;
    }
  }
}

function inside(child, parent, platform) {
  const fold = platform === "darwin" || platform === "win32";
  const [a, b] = fold ? [child.toLowerCase(), parent.toLowerCase()] : [child, parent];
  return a === b || a.startsWith(b.endsWith(path.sep) ? b : `${b}${path.sep}`);
}

/** The git working tree that holds `dir`: the nearest folder upwards with a `.git` entry. */
function workTreeOf(dir) {
  for (let at = realPath(dir); ;) {
    try {
      lstatSync(path.join(at, ".git"));
      return at;
    } catch {
      const parent = path.dirname(at);
      if (parent === at) return undefined;
      at = parent;
    }
  }
}

/** Refuses a path of the guard's own inside this repository or inside the working folder's working tree. */
function refuseInsideWorkTree(what, file, deps) {
  const real = realPath(file);
  const trees = [realPath(deps.root), workTreeOf(deps.root), workTreeOf(deps.cwd)].filter(Boolean);
  const tree = trees.find((root) => inside(real, root, deps.platform));
  if (tree) refuse("config", `${what} is inside a working tree (${tree}): keep it outside every repository`, { exit: EXIT.usage });
}

// ---------------------------------------------------------------------------------------------
// The configuration

/** The guard's own argv: `--config <file> -- <argv…>`, or `--hashes`. */
function guardArguments(argv) {
  if (argv.length === 1 && argv[0] === "--hashes") return { hashes: true };
  const [flag, file, separator] = argv;
  if (flag !== "--config" || typeof file !== "string" || !file || separator !== "--") {
    refuse("usage", "usage: node tools/guard/guard.mjs --config <file> -- <ai-4-snow argv…>, or --hashes", { exit: EXIT.usage });
  }
  return { config: file, argv: argv.slice(3) };
}

/** Reads a small regular file once: no link, one name. */
function readSmallFile(file, max, what) {
  const link = lstatSync(file, { bigint: true });
  if (link.isSymbolicLink()) refuse("config", `${what} is a symbolic link`, { exit: EXIT.usage });
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.ino !== link.ino) refuse("config", `${what} is not a plain file with one name`, { exit: EXIT.usage });
    if (stat.size > BigInt(max)) refuse("config", `${what} is larger than ${max} bytes`, { exit: EXIT.usage });
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** The configuration, checked field by field; it and every folder it names live outside every working tree. */
export function loadConfig(file, deps) {
  const absolute = path.resolve(deps.cwd, file);
  refuseInsideWorkTree("the configuration", absolute, deps);
  let config;
  try {
    config = JSON.parse(readSmallFile(absolute, MAX_CONFIG_BYTES, "the configuration").toString("utf8"));
  } catch (error) {
    if (error instanceof GuardRefusal) throw error;
    refuse("config", `the configuration cannot be read: ${error.code ?? error.name}`, { exit: EXIT.usage });
  }
  const bad = (field, what) => refuse("config", `the configuration's ${field} ${what}`, { exit: EXIT.usage });
  if (!config || typeof config !== "object" || Array.isArray(config)) bad("file", "is not a JSON object");
  const unknown = Object.keys(config).find((key) => !CONFIG_KEYS.includes(key));
  if (unknown) bad(`"${unknown}"`, "is not a field of the configuration");
  if (config.v !== 1) bad("v", "must be 1");
  if (typeof config.profile !== "string" || !PROFILE.test(config.profile)) bad("profile", "must be a profile name");
  for (const field of ["node", "build"])
    if (typeof config[field] !== "string" || !HEX64.test(config[field])) bad(field, "must be 64 lower-case hex characters");
  if (!Array.isArray(config.inputHashes) || !config.inputHashes.every((hash) => typeof hash === "string" && HEX64.test(hash))) {
    bad("inputHashes", "must be a list of inputHash values (64 lower-case hex characters)");
  }
  const env = config.env;
  if (!env || typeof env !== "object" || Array.isArray(env)) bad("env", `must be an object that names ${RULES.configRequired.join(", ")}`);
  for (const name of Object.keys(env)) if (!RULES.configFolders.includes(name)) bad(`env.${name}`, `is none of ${RULES.configFolders.join(", ")}`);
  for (const name of RULES.configRequired) if (env[name] === undefined) bad(`env.${name}`, "is missing: the configuration names the folder the CLI runs with");
  for (const [name, folder] of Object.entries({ logDir: config.logDir, archiveDir: config.archiveDir, ...env })) {
    if (typeof folder !== "string" || !path.isAbsolute(folder) || folder.includes("\0")) bad(name, "must be an absolute path");
    refuseInsideWorkTree(`the configuration's ${name}`, folder, deps);
  }
  return { ...config, env, inputHashes: new Set(config.inputHashes) };
}

// ---------------------------------------------------------------------------------------------
// The call: its environment, its bytes and its form

/** The environment the CLI runs with: RULES.passedEnvironment of the call's, and the configuration's folders. */
function childEnvironment(env, folders) {
  const passed = {};
  for (const name of RULES.passedEnvironment) if (typeof env[name] === "string") passed[name] = env[name];
  return { ...passed, ...folders };
}

function checkEnvironment(env) {
  const refused = new RegExp(RULES.refusedEnvironment, "i");
  const names = Object.keys(env)
    .filter((name) => refused.test(name))
    .sort();
  if (names.length) {
    refuse("environment", `the call carries ${names.join(", ")}, which the guard refuses`, {
      hint: "run the guard without NODE_*, proxy or AI4SNOW_* variables; its configuration names the ai-4-snow folders",
    });
  }
}

function checkArgvBytes(argv) {
  const refused = new RegExp(RULES.argvRefused, "u");
  argv.forEach((arg, index) => {
    const found = refused.exec(arg);
    if (found) refuse("bytes", `argument ${index + 1} holds ${codePoint(found[0])}: arguments are UTF-8 without control, format or bidi characters`);
  });
}

/**
 * The form an invocation takes, or a refusal. Other commands, `--retry-auth`, stdin, every other option and other
 * profiles are refused before anything is read or run.
 */
export function formOf(invocation, config, cli) {
  const { command, subcommand, values, args } = invocation;
  const given = Object.keys(values).filter((name) => values[name] !== undefined);
  const presentation = RULES.presentation.filter((name) => values[name] === true);
  const refuseOthers = (allowed, where) => {
    const other = given.find((name) => !RULES.presentation.includes(name) && !allowed.includes(name));
    if (other) refuse(other === "retry-auth" ? "retry-auth" : "option", `--${other} is refused ${where} through the guard`);
  };
  if (command === undefined) {
    const form = values.version ? "version" : "help";
    refuseOthers(RULES.forms[form].values, `with --${form}`);
    return { form };
  }
  if (!RULES.commands.includes(command)) {
    refuse(
      "command",
      `"${subcommand ? `${command} ${subcommand}` : command}" is refused through the guard: only ${RULES.commands.join(", ")}, --version and --help`,
    );
  }
  if (values["retry-auth"] !== undefined) refuse("retry-auth", "--retry-auth is refused through the guard: after a failed sign-in, stop and tell the person");
  if (values.help) {
    if (!RULES.forms["command-help"].commands.includes(command)) refuse("command", `${command} --help is refused through the guard`);
    refuseOthers(RULES.forms["command-help"].values, `with ${command} --help`);
    return { form: "command-help" };
  }
  if (command === "guide") {
    refuseOthers(RULES.forms.guide.values, "on guide");
    if (args.length > RULES.forms.guide.maxArgs) refuse("option", "guide takes one topic through the guard");
    return { form: "guide" };
  }
  if (command === "check" && values.instance !== undefined) refuse("check-instance", "check runs without -i through the guard");
  if (args.length !== 1 || args[0] === "-") refuse("stdin", `${command} reads its script from a file through the guard, never from stdin`);
  if (command === "check") {
    refuseOthers(RULES.forms.check.values, "on check");
    return { form: "check" };
  }
  refuseOthers(RULES.forms.run.values, "on run");
  if (values.instance !== config.profile) {
    refuse(
      "profile",
      values.instance === undefined
        ? "run needs -i with the configured profile"
        : `run is let through on the configured profile only, not on "${values.instance}"`,
    );
  }
  if (values["allow-protected"] !== true) refuse("allow-protected", "run needs --allow-protected: the configured profile is protected");
  if (typeof values.reason !== "string" || !values.reason.trim()) refuse("reason", "run needs a --reason that states its purpose");
  const ticket = typeof values.ticket === "string" ? values.ticket : "";
  try {
    // The IDs as the CLI reads them (NFKC, no format characters, split on commas): a character that folds into a comma
    // separates two IDs here as it does there.
    const ids = cli.ticketIds(ticket);
    if (!ids.length) throw new Error("run needs --ticket with the change or incident the person named");
    if (RULES.ticket.cli) cli.checkTicket(ticket);
    if (RULES.ticket.digit && !ids.every((id) => /[0-9]/.test(id))) throw new Error(`--ticket "${ticket}" names an ID without a change or incident number`);
  } catch (error) {
    refuse("ticket", error.message);
  }
  const timeout = typeof values.timeout === "string" ? values.timeout : "";
  if (!new RegExp(RULES.timeout.pattern).test(timeout) || Number(timeout) > RULES.timeout.max) {
    refuse("timeout", `run needs --timeout in whole seconds, at most ${RULES.timeout.max}`);
  }
  return { form: "run", file: args[0], reason: values.reason, ticket, timeout, presentation };
}

/** Refuses a script by its text: not UTF-8, a refused character, a suppression comment, a name refused for now. */
export function checkScript(bytes) {
  if (bytes.length > RULES.maxScriptBytes) refuse("bytes", `the script is larger than ${RULES.maxScriptBytes} bytes`);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    refuse("bytes", "the script is not UTF-8");
  }
  const refused = new RegExp(RULES.scriptRefused, "u");
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    const found = refused.exec(line.endsWith("\r") ? line.slice(0, -1) : line);
    if (found) refuse("bytes", `line ${index + 1} of the script holds ${codePoint(found[0])}: scripts are UTF-8 without control, format or bidi characters`);
  });
  lines.forEach((line, index) => {
    const lower = line.toLowerCase();
    if (lower.includes(RULES.suppression)) refuse("suppression", `line ${index + 1} of the script holds a suppression comment`);
    const name = RULES.interim.names.find((word) => lower.includes(word.toLowerCase()));
    if (name) refuse("interim", `line ${index + 1} of the script names ${name}, refused until ${RULES.interim.until.join(" and ")} are on main`);
  });
}

/** The script, read once: no link, one name, and the CLI's own guard for local files (B-251). */
async function readScript(file, deps, config) {
  const resolved = path.resolve(deps.cwd, file);
  let link;
  try {
    link = lstatSync(resolved, { bigint: true });
  } catch (error) {
    refuse("file", `cannot read the script: ${error.code ?? error.name}`);
  }
  if (link.isSymbolicLink()) refuse("link", "the script is a symbolic link: pass the file itself");
  if (!link.isFile()) refuse("file", "the script is not a regular file");
  if (link.nlink > 1n) refuse("link", "the script has other hard links: pass a plain copy");
  const { readLocalFile } = await import(pathToFileURL(path.join(deps.root, "build", "local-file.js")).href);
  try {
    return readLocalFile(file, { env: { ...deps.env, ...config.env }, platform: deps.platform, cwd: deps.cwd }).bytes;
  } catch (error) {
    refuse("file", `refusing to read the script: ${error.reason ?? error.code ?? error.name}`);
  }
}

// ---------------------------------------------------------------------------------------------
// The archive and the log

/** Writes the archive `<sha256>.js` once (one that exists must hold the same bytes) and reads it back. */
function archive(folder, bytes) {
  const hash = sha256(bytes);
  const file = path.join(folder, `${hash}.js`);
  let fd;
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  } catch (error) {
    if (error.code !== "EEXIST") refuse("archive", `the archive cannot be written: ${error.code ?? error.name}`);
  }
  if (fd !== undefined) {
    try {
      writeSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  return verifyArchive({ file, hash });
}

/** The archive is still a plain file with one name that holds the bytes its name hashes. */
function verifyArchive(archived) {
  let stat;
  try {
    stat = lstatSync(archived.file);
  } catch (error) {
    refuse("archive", `the archive ${archived.hash}.js cannot be read: ${error.code ?? error.name}`);
  }
  if (!stat.isFile() || stat.nlink !== 1 || fileHash(archived.file) !== archived.hash)
    refuse("archive", `the archive ${archived.hash}.js no longer holds the script`);
  return archived;
}

function appendLog(config, line) {
  mkdirSync(config.logDir, { recursive: true, mode: 0o700 });
  const fd = openSync(path.join(config.logDir, LOG_FILE), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    writeSync(fd, `${JSON.stringify(line)}\n`);
  } finally {
    closeSync(fd);
  }
}

// ---------------------------------------------------------------------------------------------
// Running the CLI

/**
 * Runs `node build/bin.js <args…>` with `env`, and `input` or nothing on its stdin. `passThrough`: its stdout and stderr
 * go to the guard's; else a bounded amount is kept and returned.
 */
export function spawnCli(args, { execPath, root, env, cwd, input, passThrough, stdout, stderr }) {
  return new Promise((resolve, reject) => {
    const child = spawn(execPath, [path.join(root, "build", "bin.js"), ...args], {
      cwd,
      env,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const kept = { stdout: [], stderr: [], bytes: 0 };
    const take = (name, sink) => (chunk) => {
      if (passThrough) sink.write(chunk);
      else if ((kept.bytes += chunk.length) <= MAX_CAPTURE_BYTES) kept[name].push(chunk);
      else child.kill();
    };
    child.stdout.on("data", take("stdout", stdout));
    child.stderr.on("data", take("stderr", stderr));
    // A signal the guard gets goes to the CLI, which cancels a pending POST and signs out (B-033).
    const handlers = passThrough ? ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) => [signal, () => child.kill(signal)]) : [];
    for (const [signal, handler] of handlers) {
      try {
        process.on(signal, handler);
      } catch {
        /* not a signal of this platform */
      }
    }
    child.on("error", reject);
    child.on("close", (code, signal) => {
      for (const [name, handler] of handlers) process.off(name, handler);
      if (kept.bytes > MAX_CAPTURE_BYTES) return reject(new Error("the CLI's answer is larger than the guard reads"));
      resolve({
        code: code ?? (signal ? 128 : EXIT.internal),
        stdout: Buffer.concat(kept.stdout).toString("utf8"),
        stderr: Buffer.concat(kept.stderr).toString("utf8"),
      });
    });
    if (input !== undefined) {
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    }
  });
}

/** The JSON document a captured CLI call printed, or undefined. */
function documentOf(answer) {
  try {
    const document = JSON.parse(answer.stdout);
    return document && typeof document === "object" ? document : undefined;
  } catch {
    return undefined;
  }
}

/** The rule ids of a verdict's findings, never their snippets. */
const rulesOf = (document) => [...new Set((document?.analysis?.findings ?? []).map((finding) => String(finding.rule)))].sort();

// ---------------------------------------------------------------------------------------------
// The guard

/** Runs one guarded call and resolves to its exit code: the CLI's when it ran, else the guard's. */
export async function guard(argv, given = {}) {
  const deps = {
    env: process.env,
    cwd: process.cwd(),
    platform: process.platform,
    execPath: process.execPath,
    root: ROOT,
    stdout: process.stdout,
    stderr: process.stderr,
    now: () => new Date(),
    cli: spawnCli,
    hashes: (root, execPath) => ({ node: fileHash(execPath), build: buildHash(root) }),
    commit: commitOf,
    /** Sees the invocation the guard decides on (a test seam). */
    observe: undefined,
    ...given,
  };
  const print = (document) => deps.stdout.write(`${asciiJson(document)}\n`);
  const answer = (error) => {
    print({
      v: 1,
      command: "guard",
      ok: false,
      failure: error.exit === EXIT.internal ? "internal" : "guard",
      ran: "no",
      rule: error.rule,
      message: error.message,
      ...(error.hint ? { hint: error.hint } : {}),
      ...error.details,
    });
    deps.stderr.write(`ai-4-snow (guard): ${error.message.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")}\n`);
    return error.exit;
  };

  let call;
  let config;
  try {
    // The table this guard decides by must be the one its version names (RULES_SHA256), or nothing runs.
    if (rulesHash(RULES) !== RULES_SHA256) {
      refuse("rules", `this guard's RULES are not the table of GUARD_SHIM_VERSION ${GUARD_SHIM_VERSION}: nothing runs`, { exit: EXIT.internal });
    }
    call = guardArguments(argv);
    if (call.hashes) {
      print({
        v: 1,
        command: "guard hashes",
        ok: true,
        guard: GUARD_SHIM_VERSION,
        cli: deps.commit(deps.root),
        ...deps.hashes(deps.root, deps.execPath),
      });
      return EXIT.ok;
    }
    config = loadConfig(call.config, deps);
  } catch (error) {
    if (error instanceof GuardRefusal) return answer(error);
    throw error;
  }

  // Every log line carries the guard's version, the CLI's commit and both hashes as they are now.
  let hashes;
  try {
    hashes = deps.hashes(deps.root, deps.execPath);
  } catch {
    hashes = { node: "unreadable", build: "unreadable" };
  }
  const stamp = { guard: GUARD_SHIM_VERSION, cli: deps.commit(deps.root), node: hashes.node, build: hashes.build };
  const log = (event, fields = {}) => {
    try {
      appendLog(config, { at: deps.now().toISOString(), ...stamp, event, argv: call.argv, ...fields });
    } catch (error) {
      refuse("log", `the guard's log cannot be written: ${error.code ?? error.name}`, { exit: EXIT.usage });
    }
  };
  /** A refusal goes to the log first; when the log cannot be written, the refusal still answers. */
  const refused = (error, fields = {}) => {
    if (!(error instanceof GuardRefusal)) throw error;
    try {
      log("refused", { rule: error.rule, message: error.message, ...fields });
    } catch {
      deps.stderr.write("ai-4-snow (guard): warning: the refusal could not be logged\n");
    }
    return answer(error);
  };

  let decided;
  let cli;
  try {
    checkEnvironment(deps.env);
    if (hashes.node !== config.node)
      refuse("node-hash", "this Node binary is not the one the configuration names: nothing runs", {
        hint: "the person reviews it and puts its hash (--hashes) in the configuration",
      });
    if (hashes.build !== config.build)
      refuse("build-hash", "this build is not the one the configuration names: nothing runs", {
        hint: "the person reviews it and puts its hash (--hashes) in the configuration",
      });
    cli = await import(pathToFileURL(path.join(deps.root, "build", "cli.js")).href);
    const { InvocationError } = await import(pathToFileURL(path.join(deps.root, "build", "invocation.js")).href);
    let invocation;
    try {
      invocation = cli.invocationOf(call.argv);
    } catch (error) {
      if (error instanceof InvocationError) refuse("usage", error.message, { hint: error.hint, exit: EXIT.usage });
      throw error;
    }
    deps.observe?.(invocation);
    checkArgvBytes(call.argv);
    decided = formOf(invocation, config, cli);
  } catch (error) {
    return refused(error);
  }

  const env = childEnvironment(deps.env, config.env);
  const run = (args, options = {}) =>
    deps.cli(args, { execPath: deps.execPath, root: deps.root, env, cwd: deps.cwd, stdout: deps.stdout, stderr: deps.stderr, ...options });
  const after = (fields) => {
    try {
      log("exit", fields);
    } catch {
      deps.stderr.write("ai-4-snow (guard): warning: the exit could not be logged\n");
    }
  };
  if (decided.form !== "run") {
    try {
      log("allowed", { form: decided.form });
    } catch (error) {
      return answer(error);
    }
    const { code } = await run(call.argv, { passThrough: true });
    after({ form: decided.form, exit: code });
    return code;
  }

  const flags = [
    `--instance=${config.profile}`,
    "--allow-protected",
    `--reason=${decided.reason}`,
    `--ticket=${decided.ticket}`,
    `--timeout=${decided.timeout}`,
  ];
  let script;
  let archived;
  let inputHash;
  try {
    script = await readScript(decided.file, deps, config);
    checkScript(script);
    archived = archive(config.archiveDir, script);
    // check of the archived bytes, without -i: a read that passes, with no suppression.
    const checked = documentOf(await run(["check", "-"], { input: script }));
    const suppressed = Boolean(checked?.analysis?.suppressed?.length) || rulesOf(checked).some((rule) => rule.startsWith("META-SUPPRESS"));
    if (checked?.decision !== RULES.check.decision || checked?.mode !== RULES.check.mode || suppressed !== RULES.check.suppressed) {
      refuse(
        "check",
        `check of the script says decision ${checked?.decision ?? "none"}, mode ${checked?.mode ?? "none"}${suppressed ? ", with a suppression" : ""}: only a read that passes runs`,
        {
          details: { check: { decision: checked?.decision ?? null, mode: checked?.mode ?? null, rules: rulesOf(checked) } },
        },
      );
    }
    // Its dry run on the configured profile: protected, the same verdict, and an inputHash the person reviewed.
    const dryAnswer = await run(["run", "-", ...flags, "--dry-run"], { input: script });
    const dry = documentOf(dryAnswer);
    if (dryAnswer.code !== 0 || dry?.dryRun !== true)
      refuse("dry-run", `the dry run did not pass: ${dry?.message ?? `exit ${dryAnswer.code}`}`, { details: { exit: dryAnswer.code } });
    if (dry.instance !== config.profile || dry.target?.protected !== true)
      refuse("unprotected", "the configured profile is not protected: nothing runs on it through the guard");
    if (dry.mode !== RULES.check.mode || dry.analysis?.decision !== RULES.check.decision)
      refuse("check", `the dry run says decision ${dry.analysis?.decision}, mode ${dry.mode}`);
    inputHash = typeof dry.inputHash === "string" ? dry.inputHash : undefined;
    if (!inputHash || !config.inputHashes.has(inputHash)) {
      refuse("not-reviewed", "this run's inputHash is not in the reviewed list: the person reviews the archived script and its dry run first", {
        details: { inputHash: inputHash ?? null, archive: archived.file },
      });
    }
    // Only the archive runs: the CLI reads the archived bytes on its stdin, never a path that may change meanwhile,
    // and an archive that no longer holds them refuses the run, so the record shows what ran.
    verifyArchive(archived);
    log("run", { sha256: archived.hash, archive: archived.file, inputHash });
  } catch (error) {
    return refused(error, { ...(archived ? { sha256: archived.hash, archive: archived.file } : {}), ...(inputHash ? { inputHash } : {}) });
  }
  const { code } = await run(["run", "-", ...flags, ...decided.presentation.map((name) => `--${name}`)], { input: script, passThrough: true });
  after({ sha256: archived.hash, inputHash, exit: code });
  return code;
}

function isMain() {
  try {
    return Boolean(process.argv[1]) && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isMain()) {
  guard(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stdout.write(`${asciiJson({ v: 1, command: "guard", ok: false, failure: "internal", message })}\n`);
      process.stderr.write(`ai-4-snow (guard): internal error: ${message.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")}\n`);
      process.exitCode = EXIT.internal;
    },
  );
}
