// `doctor` (B-405): checks the local setup and prints one `{check, status, detail, hint}` per
// finding. Offline by default: only `--online -i <name>` signs in (a probe, through the CLI's
// usual protected confirmation). It reads, never writes, and never prints a secret: no password,
// no proxy credentials, no NODE_OPTIONS values, and the OpenSSL variables and SSLKEYLOGFILE by
// name only. Exit 0 without a `fail`, else 64.

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { AclReader } from "./acl.js";
import {
  AGENT_TARGETS,
  BLOCK_BODY,
  inspectBlock,
  inspectFile,
  releasedHashes,
  lf,
  markdownFiles,
  packagedSkill,
  sha256,
  skillDir,
  stampFile,
  userHome,
  type InstallScope,
  type SkillTarget,
} from "./agent-install.js";
import {
  defaultInstanceName,
  instancesDir,
  listInstanceNames,
  loadInstance,
  normalizeBaseUrl,
  parseDataClass,
  parseProtected,
  pathsFor,
  permissionWarnings,
  readInstanceFile,
  resolveInstanceName,
  ticketWaiverOf,
  type Env,
  type InstanceProfile,
} from "./config.js";
import { CliError } from "./errors.js";
import { commandFlagNames, insecureTlsProblem, nodeEnvProxy, nodeOptionNames, proxyProblem, proxySetting, RISKY_NODE_FLAG } from "./http.js";
import { inventoryKeys } from "./keys.js";
import { historyResultsWarning } from "./history.js";
import { assessStaleness, readLive, staleAdvice } from "./knowledge/identity.js";
import { knowledgeDir, readCurrent, readIdentity, replacedBuilds } from "./knowledge/store.js";
import { checkNodeVersion, MIN_NODE } from "./node-guard.js";
import type { IoDetail } from "./output.js";
import { LEGACY_CONFIG, LEGACY_DATA } from "./paths.js";
import type { ProbeResult } from "./runner.js";
import { activeAuthFailure } from "./session.js";
import { packageVersion } from "./version.js";

export type CheckStatus = "ok" | "warn" | "fail";

export interface DoctorCheck {
  check: string;
  status: CheckStatus;
  /** What was found. Never a secret. */
  detail: string;
  /** The next step; present for warn and fail. */
  hint?: string;
  /** The profile a profile, auth, knowledge or probe check is about. */
  instance?: string;
  /** The folder or file a skill check is about. */
  path?: string;
}

export interface DoctorOutput {
  v: 1;
  command: "doctor";
  /** False when any check failed (exit 64). */
  ok: boolean;
  /** `--online` on a protected instance could not write its history line, so it did not sign in (exit 2, B-227). */
  failure?: "io";
  io?: IoDetail;
  /** The instance named with -i. */
  instance?: string;
  version: string;
  online: boolean;
  checks: DoctorCheck[];
}

/** `--online` did not sign in: why, and what to do (B-227). */
export interface DoctorProbeStop {
  stopped: string;
  hint: string;
}

export interface DoctorInputs {
  env: Env;
  platform: NodeJS.Platform;
  /** The working folder: project skills, cwd shadowing. */
  cwd: string;
  nodeVersion: string;
  now: () => number;
  /** The data folder (auth backoff, knowledge). */
  home: string;
  /** -i: only this profile is checked (and probed with `probe`). */
  instance?: string;
  /** Windows ACL reader for the permission check (tests inject it). */
  readAcl?: AclReader;
  /** Node's own command line (`process.execArgv`), judged with NODE_OPTIONS (FIX-017); absent: none. */
  execArgv?: readonly string[];
  /**
   * `--online`: signs in to the profile. The CLI applies the protected confirmation first; a
   * refusal is thrown and becomes the usual exit-3 envelope.
   */
  probe?: (profile: InstanceProfile) => Promise<ProbeResult | DoctorProbeStop>;
}

const ok = (check: string, detail: string, extra: Partial<DoctorCheck> = {}): DoctorCheck => ({ check, status: "ok", detail, ...extra });
const warn = (check: string, detail: string, hint: string, extra: Partial<DoctorCheck> = {}): DoctorCheck => ({
  check,
  status: "warn",
  detail,
  hint,
  ...extra,
});
const fail = (check: string, detail: string, hint: string, extra: Partial<DoctorCheck> = {}): DoctorCheck => ({
  check,
  status: "fail",
  detail,
  hint,
  ...extra,
});

const RANK: Record<CheckStatus, number> = { ok: 0, warn: 1, fail: 2 };
const worst = (statuses: CheckStatus[]): CheckStatus => statuses.reduce<CheckStatus>((a, b) => (RANK[b] > RANK[a] ? b : a), "ok");

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function versionAtLeast(version: string, major: number, minor: number): boolean {
  const [a = 0, b = 0] = version
    .replace(/^v/, "")
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
  return a > major || (a === major && b >= minor);
}

export function nodeCheck(nodeVersion: string, platform: NodeJS.Platform): DoctorCheck {
  const tooOld = checkNodeVersion(nodeVersion);
  if (tooOld) return fail("node", `Node ${nodeVersion} on ${platform}; ai-4-snow needs ${MIN_NODE} or newer`, "install a current Node LTS");
  return ok("node", `Node ${nodeVersion} on ${platform} (needs ${MIN_NODE} or newer)`);
}

/** Where `--tls-keylog` makes Node write the keys of every TLS connection to a file: NODE_OPTIONS, else node's own command line. */
function keylogSource(env: Env, execArgv: readonly string[]): string | undefined {
  if (nodeOptionNames(env.NODE_OPTIONS).includes("--tls-keylog")) return "NODE_OPTIONS has --tls-keylog";
  if (commandFlagNames(execArgv).includes("--tls-keylog")) return "node started with --tls-keylog";
  return undefined;
}

const NODE_OPTIONS_HINT = "make sure you set NODE_OPTIONS yourself (a repository's editor or terminal settings can set it); unset what you do not need";
const COMMAND_HINT = "run ai-4-snow itself, not node with those flags";

/**
 * Node's flags, by name only (never their values), in NODE_OPTIONS and on node's own command
 * line (`execArgv`, FIX-017): a warning for the risky ones, the list a protected instance
 * refuses (http.ts, SEC-R-10), and a failure for `--tls-keylog` (FIX-017), which hands whoever
 * reads its file the sign-in and every result.
 */
export function nodeOptionsCheck(env: Env, execArgv: readonly string[] = []): DoctorCheck {
  const fromEnv = nodeOptionNames(env.NODE_OPTIONS);
  const fromCommand = commandFlagNames(execArgv);
  const riskyOf = (flags: string[]): string[] => [...new Set(flags.filter((flag) => RISKY_NODE_FLAG.test(flag)))];
  const envRisky = riskyOf(fromEnv);
  const commandRisky = riskyOf(fromCommand);
  const keylog = keylogSource(env, execArgv);
  if (keylog) {
    const inEnv = keylog.startsWith("NODE_OPTIONS");
    return fail(
      "node-options",
      `${keylog}: ${inEnv ? "every Node process" : "this process"} writes the keys of its TLS connections to a file, and whoever reads it can decrypt the sign-in (the password) and every result. A protected instance refuses these flags: ${[
        ...new Set([...envRisky, ...commandRisky]),
      ].join(", ")}`,
      [
        ...(inEnv
          ? [
              "remove --tls-keylog from NODE_OPTIONS and find out who set it (a repository's editor or terminal settings can set it); unset what you do not need",
            ]
          : []),
        ...(commandRisky.length ? [COMMAND_HINT] : []),
      ].join("; "),
    );
  }
  if (envRisky.length || commandRisky.length) {
    return warn(
      "node-options",
      [
        ...(envRisky.length
          ? [
              `NODE_OPTIONS loads code into every Node process, opens it to a debugger, writes its memory or environment to disk, or changes its TLS, CA store, OpenSSL setup or proxy, and a protected instance refuses it: ${envRisky.join(", ")}`,
            ]
          : []),
        ...(commandRisky.length
          ? [
              `node started with flags that load code into this process, open it to a debugger, write its memory or environment to disk, or change its TLS, CA store, OpenSSL setup or proxy, and a protected instance refuses them: ${commandRisky.join(", ")}`,
            ]
          : []),
      ].join("; "),
      [...(envRisky.length ? [NODE_OPTIONS_HINT] : []), ...(commandRisky.length ? [COMMAND_HINT] : [])].join("; "),
    );
  }
  const shown = fromEnv.length
    ? `NODE_OPTIONS flags: ${fromEnv.join(", ")}`
    : env.NODE_OPTIONS?.trim()
      ? "NODE_OPTIONS holds no flags"
      : "NODE_OPTIONS is not set";
  return ok("node-options", `${shown}${fromCommand.length ? `; node started with ${fromCommand.join(", ")}` : ""}`);
}

/** True when `child` is `parent` or inside it. */
function inside(child: string, parent: string, platform: NodeJS.Platform): boolean {
  const p = platform === "win32" ? path.win32 : path.posix;
  const rel = p.relative(p.resolve(parent), p.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !p.isAbsolute(rel));
}

export function foldersCheck(env: Env, platform: NodeJS.Platform, cwd: string): DoctorCheck {
  const { configDir, dataDir } = pathsFor(env, platform);
  const overrides = ["AI4SNOW_HOME", "AI4SNOW_CONFIG", "AI4SNOW_DATA"].filter((name) => env[name]);
  const detail = `config ${configDir}, data ${dataDir}${overrides.length ? ` (set by ${overrides.join(", ")})` : ""}`;
  const notDirs = [configDir, dataDir].filter((dir) => existsSync(dir) && !statSync(dir).isDirectory());
  if (notDirs.length) return fail("folders", `${detail}; not a folder: ${notDirs.join(", ")}`, "move the file away; ai-4-snow creates its folders when needed");
  // Only a relocation counts, and not from the home folder or above, where the defaults live.
  const homes = [env.HOME, env.USERPROFILE, homedir()].filter((dir): dir is string => Boolean(dir));
  if (overrides.length && !homes.some((home) => inside(home, cwd, platform)) && [configDir, dataDir].some((dir) => inside(dir, cwd, platform))) {
    return warn(
      "folders",
      `${detail}; inside the working folder`,
      "profiles, history and knowledge do not belong in a repository: check who set the variable (editor or terminal settings of the workspace) and point it outside",
    );
  }
  const roaming = env.APPDATA;
  if (platform === "win32" && roaming && [configDir, dataDir].some((dir) => inside(dir, roaming, platform))) {
    return warn(
      "folders",
      `${detail}; under %APPDATA%, which roams to file servers and backups`,
      "use %LOCALAPPDATA% (unset AI4SNOW_HOME/AI4SNOW_CONFIG/AI4SNOW_DATA, or point them there)",
    );
  }
  return ok("folders", detail);
}

export function layoutCheck(env: Env, platform: NodeJS.Platform): DoctorCheck {
  const { configDir, dataDir, legacyDir } = pathsFor(env, platform);
  const left = [
    ...LEGACY_DATA.filter((item) => path.join(legacyDir, item) !== path.join(dataDir, item)),
    ...LEGACY_CONFIG.filter((item) => path.join(legacyDir, item) !== path.join(configDir, item)),
  ].filter((item) => existsSync(path.join(legacyDir, item)));
  if (left.length) return warn("layout", `files of the old single-folder layout are not used: ${left.join(", ")}`, "ai-4-snow migrate");
  return ok("layout", "no files of the old layout");
}

/**
 * For cmd.exe: the folder for the user alone, then its profiles back to what they inherit from it.
 * Never the folder without (OI)(CI): its files could end up with no access at all. One line, since
 * the second command would open a closed profile if the first one had failed. The account with its
 * domain: the name alone can be another, local account.
 */
const ACL_HINT =
  "give only your account access, and remove any other group that icacls lists for the folder; in cmd, as one line: " +
  'icacls "<instances folder>" /grant:r "%USERDOMAIN%\\%USERNAME%:(OI)(CI)F" /remove:g *S-1-1-0 *S-1-5-11 *S-1-5-32-545 /inheritance:r ' +
  '&& icacls "<instances folder>\\*.env" /reset';

export function permissionsCheck(env: Env, platform: NodeJS.Platform, readAcl?: AclReader): DoctorCheck {
  const names = listInstanceNames(env);
  if (!existsSync(instancesDir(env))) return ok("permissions", "no instances folder yet");
  const warnings = permissionWarnings(names, env, platform, readAcl);
  const exposed = warnings.filter((w) => !/could not be checked/.test(w));
  if (exposed.length)
    return fail("permissions", exposed.join("; "), platform === "win32" ? ACL_HINT : "chmod 700 the instances folder and chmod 600 its .env files");
  if (warnings.length) return warn("permissions", warnings.join("; "), "check the ACL by hand with icacls");
  return ok("permissions", `the instances folder and ${names.length} profile(s) are private to you`);
}

/**
 * B-025: the keys behind the history's fingerprints and the stories' value hashes, by presence and
 * count, never a value: the installation key, the instance keys' salts and the story keys.
 */
export function keysCheck(env: Env, platform: NodeJS.Platform, home: string): DoctorCheck {
  const keys = inventoryKeys({ configDir: pathsFor(env, platform).configDir, dataDir: home }, platform);
  const install = {
    absent: "no installation key yet (the first history line that keeps a fingerprint creates it)",
    ok: "the installation key is present",
    bad: "the installation key is unusable",
  }[keys.install];
  const counted = keys.capped ? "at least " : "";
  const detail = `${install}; ${counted}${keys.salts} instance salt(s), ${counted}${keys.storyKeys} story key(s)`;
  const problems = [
    ...(keys.install === "bad" ? ["the installation key is not 64 hex digits in a file: fingerprints are left out"] : []),
    ...(keys.installLoose ? ["the installation key is readable or writable by others"] : []),
    ...(keys.badSalts ? [`${keys.badSalts} salt(s) unusable: that instance's fingerprints are left out`] : []),
    ...(keys.badStoryKeys ? [`${keys.badStoryKeys} story key(s) unusable`] : []),
  ];
  // B-239: the variable that once kept result values is ignored; doctor says so once.
  const ignored = historyResultsWarning(env);
  if (!problems.length && !ignored) return ok("keys", detail);
  return warn(
    "keys",
    [detail, ...problems, ...(ignored ? [ignored] : [])].join("; "),
    !problems.length
      ? "unset AI4SNOW_HISTORY_RESULTS"
      : keys.installLoose && !problems.some((p) => p.includes("unusable") || p.includes("not 64"))
        ? "chmod 600 the installation key (history.key in the config folder)"
        : "the user checks history.key in the config folder and state/<key>/keys.salt and stories/<key>/<story>/story.key in the data folder: a link or a second hard link to it, or a changed file, is what makes it unusable; restore it from a backup, or remove it only to start over (what it keyed then reads unknown)",
  );
}

/**
 * Certificate checks, and SSLKEYLOGFILE (FIX-017): an OpenSSL 3.5 or later built with key
 * logging writes the keys of every TLS connection to the file it names, and so does a Node built
 * against such a shared OpenSSL. Named, never its value; a warning, as the official Node builds
 * checked ignore it.
 */
export function tlsCheck(env: Env): DoctorCheck {
  const keylog = env.SSLKEYLOGFILE
    ? "SSLKEYLOGFILE is set: a Node whose OpenSSL (3.5 or later) was built with key logging, such as one built against the system's OpenSSL, writes the keys of every TLS connection to that file, and a protected instance refuses it"
    : undefined;
  const keylogHint = "unset SSLKEYLOGFILE unless you debug TLS on purpose, and find out who set it (a repository's editor or terminal settings can set it)";
  const named = (detail: string): string => (keylog ? `${detail}; ${keylog}` : detail);
  const hinted = (hint: string): string => (keylog ? `${hint}; ${keylogHint}` : hint);
  if (env.NODE_TLS_REJECT_UNAUTHORIZED !== "0") {
    return keylog ? warn("tls", named("certificate checks are on"), keylogHint) : ok("tls", "certificate checks are on");
  }
  if (insecureTlsProblem(env)) {
    return fail(
      "tls",
      named("NODE_TLS_REJECT_UNAUTHORIZED=0 turns off certificate checks; run, probe and discover refuse to start"),
      hinted("unset NODE_TLS_REJECT_UNAUTHORIZED; to trust a corporate CA, set NODE_EXTRA_CA_CERTS to its PEM file"),
    );
  }
  return warn(
    "tls",
    named(
      "certificate checks are off (NODE_TLS_REJECT_UNAUTHORIZED=0, allowed by AI4SNOW_ALLOW_INSECURE_TLS=1): anyone on the network path can read the password",
    ),
    hinted("unset both and trust the proxy's CA with NODE_EXTRA_CA_CERTS"),
  );
}

/**
 * True when this Node was built with OpenSSL's store as its default CA store (`configure
 * --openssl-use-def-ca-store`, as some distributions build it); `--use-bundled-ca` then picks
 * Node's own list.
 */
export function opensslStoreIsDefault(config: { target_defaults?: { defines?: readonly string[] } } = process.config): boolean {
  return config.target_defaults?.defines?.includes("NODE_OPENSSL_CERT_STORE") === true;
}

/** What each variable chooses of OpenSSL's store when it is in use. */
const OPENSSL_STORE_VARIABLES = [
  ["SSL_CERT_FILE", "file"],
  ["SSL_CERT_DIR", "folder"],
] as const;

/** OpenSSL's part of the CA setup: its store when in use, what chooses its file and folder, OPENSSL_CONF, and hints. */
interface OpensslSetup {
  store?: string;
  /** "its file chosen by SSL_CERT_FILE…", when a store that reads OpenSSL's file and folder is in use and a variable chose them. */
  chosen?: string;
  conf?: string;
  hints: string[];
}

/** `systemPaths`: the system store is in use and reads OpenSSL's file and folder (outside Windows and macOS). */
function opensslSetup(env: Env, flags: readonly string[], opensslDefault: boolean, systemPaths: boolean): OpensslSetup {
  const byFlag = flags.includes("--use-openssl-ca");
  const inUse = byFlag || (opensslDefault && !flags.includes("--use-bundled-ca"));
  const chosen = inUse || systemPaths ? OPENSSL_STORE_VARIABLES.filter(([name]) => env[name]) : [];
  const conf = Boolean(env.OPENSSL_CONF) && !flags.includes("--openssl-config");
  const chosenText = chosen.map(([name, what]) => `its ${what} chosen by ${name}`).join(" and ");
  const setBy = [...chosen.map(([name]) => name), ...(conf ? ["OPENSSL_CONF"] : [])];
  const named = setBy.length > 1 ? `${setBy.slice(0, -1).join(", ")} and ${setBy[setBy.length - 1]}` : setBy[0];
  return {
    ...(inUse
      ? {
          store: `OpenSSL's store (${byFlag ? "--use-openssl-ca" : "this Node build's default"}) instead of Node's built-in list, ${chosenText || "from OpenSSL's default file and folder"}`,
        }
      : {}),
    ...(chosenText ? { chosen: chosenText } : {}),
    ...(conf ? { conf: "OPENSSL_CONF chooses the OpenSSL configuration every Node process loads, which can load a provider module" } : {}),
    hints: [
      ...(byFlag ? ["drop --use-openssl-ca, which a protected instance refuses, and trust a corporate CA with NODE_EXTRA_CA_CERTS=<pem file>"] : []),
      ...(named
        ? [
            `make sure you set ${named} yourself (a repository's editor or terminal settings can set ${setBy.length > 1 ? "them" : "it"}); unset what you do not need`,
          ]
        : []),
    ],
  };
}

export interface CaCheckOptions {
  /** This Node's build makes OpenSSL's store the default (opensslStoreIsDefault). */
  opensslDefault?: boolean;
  /** Where the system store comes from: the keychain on macOS, Windows' certificate store, else OpenSSL's file and folder. */
  platform?: NodeJS.Platform;
  /** Node's own command line (`process.execArgv`), judged with NODE_OPTIONS. */
  execArgv?: readonly string[];
}

/**
 * Where the trusted CAs come from. OpenSSL's store (`--use-openssl-ca`, or the build's default
 * unless `--use-bundled-ca`) replaces Node's list with a file and a folder that SSL_CERT_FILE and
 * SSL_CERT_DIR choose, so whoever sets them chooses whom the sign-in trusts; the system store
 * (`--use-system-ca` or NODE_USE_SYSTEM_CA=1) adds the keychain on macOS, Windows' certificate
 * store, and elsewhere OpenSSL's file and folder, which the same variables choose; OPENSSL_CONF
 * (which `--openssl-config` overrides) chooses the OpenSSL configuration every Node process loads,
 * and that can load a provider module. The flags come from NODE_OPTIONS and node's own command
 * line. `--use-openssl-ca` and each variable warn (FIX-017), by name, never with their values,
 * in every result the check gives; the build's default alone is only named, since nothing in the
 * environment chose it.
 */
export function caCheck(env: Env, nodeVersion: string, options: CaCheckOptions = {}): DoctorCheck {
  const { opensslDefault = opensslStoreIsDefault(), platform = process.platform, execArgv = [] } = options;
  const sources: string[] = [];
  const fromEnv = nodeOptionNames(env.NODE_OPTIONS);
  const flags = [...fromEnv, ...commandFlagNames(execArgv)];
  const systemFlag = flags.includes("--use-system-ca");
  const system = systemFlag ? "--use-system-ca" : env.NODE_USE_SYSTEM_CA === "1" ? "NODE_USE_SYSTEM_CA=1" : undefined;
  const openssl = opensslSetup(env, flags, opensslDefault, system !== undefined && platform !== "win32" && platform !== "darwin");
  const named = (detail: string): string => [detail, ...(openssl.store ? [openssl.store] : []), ...(openssl.conf ? [openssl.conf] : [])].join("; ");
  const hinted = (hint: string): string => [hint, ...openssl.hints].join("; ");
  if (system) {
    if (systemFlag && !versionAtLeast(nodeVersion, 23, 8))
      return warn(
        "ca",
        named(`${fromEnv.includes("--use-system-ca") ? "NODE_OPTIONS has" : "node started with"} --use-system-ca, which Node ${nodeVersion} does not support`),
        hinted("use Node 23.8 or newer, or NODE_EXTRA_CA_CERTS=<pem file>"),
      );
    const read =
      platform === "darwin" ? "the keychain" : platform === "win32" ? "the Windows certificate store" : (openssl.chosen ?? "OpenSSL's default file and folder");
    sources.push(`the system store (${system}: ${read})`);
  }
  const file = env.NODE_EXTRA_CA_CERTS;
  if (file) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      return fail(
        "ca",
        named(`NODE_EXTRA_CA_CERTS=${file} cannot be read (${(error as { code?: string }).code ?? "error"}); Node ignores it`),
        hinted("point NODE_EXTRA_CA_CERTS at an existing PEM file"),
      );
    }
    const count = (text.match(/-----BEGIN CERTIFICATE-----/g) ?? []).length;
    if (!count) return fail("ca", named(`NODE_EXTRA_CA_CERTS=${file} holds no PEM certificate`), hinted("export the CA as PEM (-----BEGIN CERTIFICATE-----)"));
    sources.push(`${count} certificate(s) from NODE_EXTRA_CA_CERTS=${file}`);
  }
  const plus = sources.length ? `, plus ${sources.join(" and ")}` : "";
  const detail = [`trusted CAs: ${openssl.store ?? "Node's built-in list"}${plus}`, ...(openssl.conf ? [openssl.conf] : [])].join("; ");
  return openssl.hints.length ? warn("ca", detail, openssl.hints.join("; ")) : ok("ca", detail);
}

/**
 * FIX-043: Node's own proxy support, named in every result of the proxy check, as the tls check names
 * SSLKEYLOGFILE; `--use-env-proxy` is in the node-options check's list.
 */
const NODE_PROXY =
  "NODE_USE_ENV_PROXY=1 turns on Node's own proxy support, which reads HTTP_PROXY, HTTPS_PROXY and NO_PROXY by Node's rules: ai-4-snow's transport never uses it, the built-in fetch of AI4SNOW_TRANSPORT=fetch does, and a protected instance refuses it";
const NODE_PROXY_HINT = "unset NODE_USE_ENV_PROXY for ai-4-snow, and find out who set it (a repository's editor or terminal settings can set it)";

export function proxyCheck(env: Env): DoctorCheck {
  const nodeProxy = nodeEnvProxy(env);
  const named = (detail: string): string => (nodeProxy ? `${detail}; ${NODE_PROXY}` : detail);
  const hinted = (hint: string): string => (nodeProxy ? `${hint}; ${NODE_PROXY_HINT}` : hint);
  const usable = (detail: string): DoctorCheck => (nodeProxy ? warn("proxy", named(detail), NODE_PROXY_HINT) : ok("proxy", detail));
  const setting = proxySetting(env);
  if (!setting) return usable("no proxy (HTTPS_PROXY is not set)");
  const { variable: name, shown, problem } = setting;
  const hint = `set ${name}=http://host:port, or use a local helper such as px or cntlm`;
  // Not a URL, or credentials the parser would split elsewhere: nothing of the value is shown.
  if (shown === undefined) return fail("proxy", named(problem ?? `${name} is not a valid proxy URL`), hinted(hint));
  const noProxy = env.NO_PROXY ?? env.no_proxy;
  const detail = `${name}: ${shown}${setting.credentials ? " with credentials (not shown)" : ""}${noProxy ? `; NO_PROXY: ${noProxy}` : ""}`;
  if (!problem) return usable(detail);
  return fail("proxy", named(`${detail}; ${problem}`), hinted(hint));
}

export function transportCheck(env: Env): DoctorCheck {
  const value = env.AI4SNOW_TRANSPORT;
  if (!value) return ok("transport", "ai-4-snow's own HTTPS transport");
  if (value === "fetch") {
    return warn(
      "transport",
      "AI4SNOW_TRANSPORT=fetch: Node's built-in fetch, which ignores HTTPS_PROXY unless Node's own proxy support is on (NODE_USE_ENV_PROXY=1 or --use-env-proxy) and then reads it by Node's rules, outside ai-4-snow's proxy checks, and gives up after 300 s",
      "unset AI4SNOW_TRANSPORT unless you debug the transport",
    );
  }
  return warn("transport", `AI4SNOW_TRANSPORT=${value} is not a known value; the own HTTPS transport is used`, "unset AI4SNOW_TRANSPORT");
}

const SHADOW_NAMES = ["ai-4-snow", "ai-4-snow.cmd", "ai-4-snow.bat", "ai-4-snow.exe", "ai-4-snow.com", "ai-4-snow.ps1"];

/** A program of the same name in the working folder that a shell may run instead of the CLI (SEC-R-10). */
export function shadowingCheck(env: Env, platform: NodeJS.Platform, cwd: string): DoctorCheck {
  const found = SHADOW_NAMES.filter((name) => existsSync(path.join(cwd, name)));
  const pathValue = env.PATH ?? env.Path ?? "";
  const relative = pathValue
    .split(platform === "win32" ? ";" : ":")
    .filter(
      (entry, i, all) =>
        (entry === "" && all.length > 1) || (entry !== "" && !(platform === "win32" ? path.win32.isAbsolute(entry) : path.posix.isAbsolute(entry))),
    );
  // cmd.exe and Windows PowerShell's `&` look in the working folder before PATH.
  if (found.length && (platform === "win32" || relative.length)) {
    return fail(
      "shadowing",
      `the working folder has ${found.join(", ")}, which runs instead of the installed ai-4-snow`,
      "do not run ai-4-snow from this folder; remove the file or call the CLI by its full path",
    );
  }
  if (relative.length)
    return warn(
      "shadowing",
      "PATH has relative entries, so a program in the working folder can run instead of the installed one",
      'remove the relative entries ("." or empty) from PATH',
    );
  return ok("shadowing", "no program named ai-4-snow in the working folder");
}

interface Finding {
  status: CheckStatus;
  text: string;
}

/** The files of one installed skill folder against the packaged skill. */
function inspectSkillDir(dir: string, packaged: Map<string, string>, version: string, released: ReadonlySet<string>): Finding[] {
  const findings: Finding[] = [];
  let installed: string[];
  try {
    installed = markdownFiles(dir);
  } catch (error) {
    // A link inside the skill folder is reported, never followed, and never stops the report.
    return [{ status: "fail", text: message(error) }];
  }
  for (const rel of installed) {
    const text = readFileSync(path.join(dir, ...rel.split("/")), "utf8");
    const mark = inspectFile(text, released);
    const source = packaged.get(rel);
    if (!mark) {
      findings.push(
        source !== undefined && lf(text) === source
          ? { status: "warn", text: `${rel} is an unmarked copy of the packaged guide` }
          : { status: "fail", text: `${rel} was not written by ai-4-snow and differs from the packaged guide` },
      );
    } else if (!mark.intact) {
      findings.push({ status: "fail", text: `${rel} was changed after it was installed (v${mark.version})` });
    } else if (mark.version !== version) {
      // The marker's hash proves nothing for a version that was never released: anyone can write one.
      findings.push(
        mark.released
          ? { status: "warn", text: `${rel} is from v${mark.version}` }
          : { status: "fail", text: `${rel} is marked v${mark.version}, which cannot be verified as a released copy` },
      );
    } else if (source === undefined || stampFile(source, version).text !== lf(text)) {
      findings.push({ status: "fail", text: `${rel} differs from the packaged guide of v${version}` });
    }
  }
  for (const rel of packaged.keys()) if (!installed.includes(rel)) findings.push({ status: "warn", text: `${rel} is missing` });
  return findings;
}

function skillHint(status: CheckStatus, scope: InstallScope): string {
  const reinstall = scope === "project" ? "ai-4-snow agent install --project ." : "ai-4-snow agent install";
  return status === "fail"
    ? `an agent reads this as instructions: do not follow it; restore the packaged guide with ${reinstall} (move unmarked files away first)`
    : `update it: ${reinstall}`;
}

/** The installed agent skills (B-403): user level and in the working folder, plus its AGENTS.md block. */
export function skillChecks(env: Env, platform: NodeJS.Platform, cwd: string, released: ReadonlySet<string> = releasedHashes()): DoctorCheck[] {
  const version = packageVersion();
  const packaged = packagedSkill();
  const checks: DoctorCheck[] = [];
  const roots: { scope: InstallScope; root: string }[] = [{ scope: "project", root: cwd }];
  try {
    roots.unshift({ scope: "user", root: userHome(env, platform) });
  } catch (error) {
    checks.push(warn("skill", `user-level skills not checked: ${message(error)}`, platform === "win32" ? "set USERPROFILE" : "set HOME"));
  }
  const targets = AGENT_TARGETS.filter((target): target is SkillTarget => target !== "agents-md");
  for (const { scope, root } of roots) {
    for (const target of targets) {
      const dir = skillDir(scope, root, target);
      if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
      const findings = inspectSkillDir(dir, packaged, version, released);
      const status = worst(findings.map((f) => f.status));
      const detail = `${scope} skill (${target}): ${findings.length ? findings.map((f) => f.text).join("; ") : `v${version}, intact`}`;
      checks.push(status === "ok" ? ok("skill", detail, { path: dir }) : { check: "skill", status, detail, hint: skillHint(status, scope), path: dir });
    }
  }
  const agentsMd = path.join(cwd, "AGENTS.md");
  if (existsSync(agentsMd) && statSync(agentsMd).isFile()) {
    let block: ReturnType<typeof inspectBlock>;
    try {
      block = inspectBlock(readFileSync(agentsMd, "utf8"), released);
    } catch (error) {
      block = undefined;
      checks.push(fail("skill", `AGENTS.md: ${message(error)}`, skillHint("fail", "project"), { path: agentsMd }));
    }
    if (block) {
      const expected = sha256(`${BLOCK_BODY.join("\n")}\n`);
      // The body is compared with the packaged one whatever the marker says; only a released body may differ.
      const current = block.sha256 === expected;
      if (!block.intact) {
        checks.push(fail("skill", "AGENTS.md: the ai-4-snow block was changed after it was installed", skillHint("fail", "project"), { path: agentsMd }));
      } else if (!current && !block.released) {
        checks.push(
          fail(
            "skill",
            `AGENTS.md: the ai-4-snow block (marked v${block.version}) differs from the packaged block and cannot be verified as a released copy`,
            skillHint("fail", "project"),
            {
              path: agentsMd,
            },
          ),
        );
      } else if (block.version !== version || !current) {
        checks.push(warn("skill", `AGENTS.md: the ai-4-snow block is from v${block.version}`, skillHint("warn", "project"), { path: agentsMd }));
      } else {
        checks.push(ok("skill", `AGENTS.md: the ai-4-snow block is v${version}, intact`, { path: agentsMd }));
      }
    }
  }
  if (!checks.length) checks.push(ok("skill", "no installed skill found (ai-4-snow agent install adds one)"));
  return checks;
}

export function defaultCheck(env: Env): DoctorCheck {
  const name = defaultInstanceName(env);
  const source = env.AI4SNOW_INSTANCE?.trim() ? "AI4SNOW_INSTANCE" : "ai-4-snow use";
  if (!name) return ok("default", "no default instance: commands need -i <name>");
  if (!listInstanceNames(env).includes(name)) {
    return fail(
      "default",
      `the default instance "${name}" (from ${source}) has no profile`,
      `the user picks another one: ai-4-snow use <name>${source === "AI4SNOW_INSTANCE" ? ", or unset AI4SNOW_INSTANCE" : ""}`,
    );
  }
  return ok("default", `default instance "${name}" (from ${source})`);
}

/** One profile: parses, host, protection, credential source. The password is only tested for presence. */
export function profileCheck(name: string, env: Env): { check: DoctorCheck; host?: string } {
  const file = path.join(instancesDir(env), `${name}.env`);
  const at = { instance: name };
  if (!listInstanceNames(env).includes(name)) {
    const known = listInstanceNames(env);
    return {
      check: fail(
        "profile",
        `no profile "${name}"${known.length ? `; known: ${known.join(", ")}` : ""}`,
        "the user creates it: ai-4-snow add <name> --host <host> --user <user>",
        at,
      ),
    };
  }
  let values: Record<string, string>;
  let isProtected: boolean;
  try {
    values = readInstanceFile(file);
    isProtected = parseProtected(values.SN_PROTECTED, file);
    parseDataClass(values.SN_DATA_CLASS, file);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return { check: fail("profile", message(error), "the user fixes the instance file in their own editor", at) };
  }
  let host: string;
  try {
    host = new URL(normalizeBaseUrl(values.SN_INSTANCE ?? "", { customDomain: /^(1|true|yes)$/i.test(values.SN_CUSTOM_DOMAIN ?? "") })).host;
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    // The message names SN_INSTANCE and never repeats a value that holds user info (FIX-014).
    return { check: fail("profile", message(error), "the user fixes SN_INSTANCE in the instance file", at) };
  }
  const missing = ["SN_USER", "SN_PASSWORD"].filter((key) => !values[key]);
  const protection = values.SN_PROTECTED === undefined ? "protected (SN_PROTECTED missing: protected by default)" : isProtected ? "protected" : "not protected";
  // The waiver a person wrote into the profile (B-227) is always shown.
  const waiver = ticketWaiverOf(values);
  const detail = `${host}, ${protection}${waiver ? `, ticket waived: ${waiver}` : ""}, credentials from the instance file`;
  if (missing.length) {
    return {
      check: fail(
        "profile",
        `${detail}; ${missing.join(" and ")} empty`,
        "the user fills it in, in their own editor or terminal; never paste a password into a chat",
        at,
      ),
      host,
    };
  }
  return { check: ok("profile", detail, at), host };
}

function authCheck(name: string, home: string, now: () => number): DoctorCheck {
  const active = activeAuthFailure(home, name, now);
  if (!active) return ok("auth", "no recent failed sign-in", { instance: name });
  const minutes = Math.max(1, Math.ceil(active.remainingMs / 60_000));
  return warn(
    "auth",
    `a sign-in failed at ${active.at} (reason ${active.reason}); ai-4-snow refuses sign-ins for another ${minutes} min`,
    "fix the cause with the user first (repeated failed sign-ins can lock the account)",
    { instance: name },
  );
}

function knowledgeCheck(name: string, host: string | undefined, env: Env, home: string, now: () => number): DoctorCheck {
  const at = { instance: name };
  try {
    // Read where it is, never converted (R-09, FIX-023): an old flat layout, also one a failed
    // conversion left without a complete build (an empty builds/), resolves to "legacy".
    const current = readCurrent(name, home, { migrate: false });
    if (current?.build.id === "legacy") return warn("knowledge", "knowledge in the old flat layout", `ai-4-snow kb status -i ${name} converts it`, at);
    const root = knowledgeDir(name, home);
    const build = current?.build;
    const meta = current?.meta;
    if (!build || !meta) return ok("knowledge", "no knowledge yet (discover builds it, with the user's consent)", at);
    const waiting = replacedNote(name, home, now());
    let stored = meta.host;
    try {
      stored = new URL(normalizeBaseUrl(meta.host, { customDomain: true })).host;
    } catch {
      /* keep the stored value */
    }
    if (host && stored !== host)
      return warn(
        "knowledge",
        `the knowledge describes ${meta.host}, the profile points at ${host}${waiting}`,
        `ask the user whether to rebuild it: ai-4-snow discover -i ${name}`,
        at,
      );
    const stale = assessStaleness({ meta, identity: readIdentity(name, home, build), live: readLive(root), now: now() });
    const id = meta.buildId || build.id;
    if (stale) return warn("knowledge", `build ${id} is stale (${stale.reason}): ${stale.detail}${waiting}`, staleAdvice(stale.reason, name), at);
    return ok("knowledge", `build ${id}, discovered ${meta.discoveredAt}${waiting}`, at);
  } catch (error) {
    return warn("knowledge", `the knowledge could not be read: ${message(error)}`, `ai-4-snow kb status -i ${name}`, at);
  }
}

/**
 * FIX-032 (OD-62): the replaced builds of an older masking version that wait for the first
 * command that asks to delete them, counted for the knowledge check; doctor deletes nothing (R-09).
 */
function replacedNote(name: string, home: string, now: number): string {
  const { ids, due, dueAt } = replacedBuilds(name, home, now);
  if (!ids.length) return "";
  const builds = `${ids.length} replaced build${ids.length === 1 ? "" : "s"} of an older masking version`;
  if (due) return `; ${builds} ${ids.length === 1 ? "is" : "are"} due for deletion by the next command that asks (run, probe, discover)`;
  const after = dueAt === undefined ? "" : ` after ${new Date(dueAt).toISOString()}`;
  return `; ${builds} ${ids.length === 1 ? "waits" : "wait"} for deletion by the first command that asks (run, probe, discover)${after}`;
}

async function probeCheck(inputs: DoctorInputs, name: string, profileOk: boolean, tlsOk: boolean): Promise<DoctorCheck> {
  const at = { instance: name };
  if (!profileOk) return fail("probe", "not probed: the profile is not usable", "fix the profile first", at);
  if (!tlsOk) return fail("probe", "not probed: certificate checks are off", "fix the tls check first", at);
  // This process logs its TLS keys too: a sign-in would put the password's session into the file.
  const keylog = keylogSource(inputs.env, inputs.execArgv ?? []);
  if (keylog) return fail("probe", `not probed: ${keylog}`, "fix the node-options check first", at);
  const profile = loadInstance(name, inputs.env);
  // As run and probe: never through a proxy setting the transport refuses (NO_PROXY may bypass it).
  if (proxyProblem(inputs.env, new URL(profile.baseUrl))) return fail("probe", "not probed: the proxy setting is not usable", "fix the proxy check first", at);
  const result = await (inputs.probe as NonNullable<DoctorInputs["probe"]>)(profile);
  if ("stopped" in result) return fail("probe", `not probed: ${result.stopped}`, result.hint, at);
  if (result.ok) return ok("probe", `signed in and opened Scripts - Background in ${result.durationMs} ms; nothing ran`, at);
  const what = `${result.failure ?? "failed"}${result.reason ? ` (${result.reason})` : ""}: ${result.message ?? ""}`.trim();
  return fail("probe", what, result.hint ?? result.cause?.hint ?? `ai-4-snow probe -i ${name}`, at);
}

/** Runs every check; `probe` (with `instance`) adds the online one. */
export async function runDoctor(inputs: DoctorInputs): Promise<DoctorOutput> {
  const { env, platform, cwd, nodeVersion, now, home } = inputs;
  // -i names a profile, by the rule every command applies (no path, no ".."), before anything is read: else exit 64 (FIX-023).
  if (inputs.instance !== undefined) resolveInstanceName(inputs.instance, env);
  const tls = tlsCheck(env);
  const checks: DoctorCheck[] = [
    nodeCheck(nodeVersion, platform),
    nodeOptionsCheck(env, inputs.execArgv ?? []),
    foldersCheck(env, platform, cwd),
    layoutCheck(env, platform),
    permissionsCheck(env, platform, inputs.readAcl),
    keysCheck(env, platform, home),
    tls,
    caCheck(env, nodeVersion, { platform, execArgv: inputs.execArgv ?? [] }),
    proxyCheck(env),
    transportCheck(env),
    shadowingCheck(env, platform, cwd),
    ...skillChecks(env, platform, cwd),
    defaultCheck(env),
  ];
  const known = listInstanceNames(env);
  const names = inputs.instance !== undefined ? [inputs.instance] : known;
  if (!names.length) checks.push(warn("profile", "no instances configured", "the user creates one: ai-4-snow add <name> --host <host> --user <user>"));
  let profileOk = false;
  for (const name of names) {
    const profile = profileCheck(name, env);
    checks.push(profile.check);
    // A name without a profile: its sign-in record and knowledge are not read (FIX-023).
    if (known.includes(name)) checks.push(authCheck(name, home, now), knowledgeCheck(name, profile.host, env, home, now));
    profileOk = profile.check.status === "ok";
  }
  if (inputs.probe && inputs.instance !== undefined) checks.push(await probeCheck(inputs, inputs.instance, profileOk, tls.status !== "fail"));
  return {
    v: 1,
    command: "doctor",
    ok: !checks.some((c) => c.status === "fail"),
    ...(inputs.instance !== undefined ? { instance: inputs.instance } : {}),
    version: packageVersion(),
    online: Boolean(inputs.probe),
    checks,
  };
}
