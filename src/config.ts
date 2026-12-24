// Instance profiles. Each instance is one file:
//   ~/.config/ai-4-snow/instances/<name>.env
// with SN_INSTANCE, SN_USER, SN_PASSWORD and optional SN_PROTECTED=true. A host outside the
// ServiceNow domains also needs SN_CUSTOM_DOMAIN=true (written by `add --custom-domain`).
// SN_TICKET_WAIVER="<who, why>" lifts the ticket a protected instance needs (OD-11, B-227); only
// a person writes it into the file: no flag, command or environment variable sets it.
// SN_PERF_ALLOW=<table>:<field>[,…] names custom fields a person says are indexed, so that the
// heavy-read rules count a filter on them as selective (B-273); only a person writes it, as the waiver.
// SN_DATA_CLASS=synthetic|internal|confidential is the data class (OD-19, OD-31; src/policy.ts):
// parsed fail-closed, `confidential` with a warning when missing.
// SN_ENVIRONMENT=dev|test|uat|staging|clone is the environment's role (OD-31 C13, B-271), and
// SN_WRITES=story-only says that only a story's steps write through the profile (OD-53, B-966): parsed fail-closed, needed
// by a story frame; `run --write` is not refused by it until B-948, which also switches on `add --writes`.
// SN_AUTH_* is the authorisation record (B-230; src/mandate.ts): only a person writes it into the
// file, as the waiver; a record that is not complete and well formed is a ConfigError everywhere.
// Two profiles on different hosts never share an instance key (FIX-245): `add` refuses such a host,
// and the CLI refuses such a pair at start, before any command reads or writes a store.
// The default instance name lives in ~/.config/ai-4-snow/default (one line),
// or comes from AI4SNOW_INSTANCE. AI4SNOW_HOME relocates the whole folder.

import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { grantsBroadAccess, systemAclReader, type AclReader } from "./acl.js";
import { ConfigError } from "./errors.js";
import { writeFileAtomic } from "./fs/atomic.js";
import { sharedKey } from "./identity.js";
import { ipv6Literal } from "./ipv6.js";
import { isDeviceName } from "./knowledge/paths.js";
import { parseAuthRecord, type AuthorisationView, type AuthRecord } from "./mandate.js";
import { resolvePaths, type Paths } from "./paths.js";
import { sanitiseReason } from "./protocol.js";
import { ENVIRONMENT_ROLES, isDataClass, type DataClass, type EnvironmentRole } from "./policy.js";

export { ConfigError };

/** The one value of SN_WRITES. */
export type ProfileWrites = "story-only";

export interface InstanceProfile {
  name: string;
  /** Base URL without trailing slash, e.g. https://dev123.service-now.com */
  baseUrl: string;
  user: string;
  password: string;
  /** Protected instances (production, customer) refuse to run without an explicit flag. */
  protected: boolean;
  /** SN_TICKET_WAIVER, one line: who waived the ticket a protected instance needs, and why. */
  ticketWaiver?: string;
  /** SN_PERF_ALLOW, lower case: `table:field` pairs a person says are indexed (B-273). */
  perfAllow?: string[];
  /** SN_DATA_CLASS; `confidential` when the profile has none (OD-19, OD-31). */
  dataClass: DataClass;
  /** Set when SN_DATA_CLASS is missing: the class counts as `confidential` (B-271 shows it). */
  dataClassWarning?: string;
  /** SN_ENVIRONMENT; `undeclared` when the profile has none (B-271). */
  role: EnvironmentRole;
  /** SN_WRITES; absent when the profile has none (B-966). */
  writes?: ProfileWrites;
  file: string;
}

/** Environment variables; defaults to process.env so the CLI can inject its own. */
export type Env = Record<string, string | undefined>;

export interface InstanceSummary {
  name: string;
  host: string;
  user: string;
  protected: boolean;
  customDomain: boolean;
  /** The class and role the profile declares; the CLI shows the ones in force (src/class-record.ts, B-271). */
  dataClass: DataClass;
  role: EnvironmentRole;
  ready: boolean;
  default: boolean;
  /** SN_TICKET_WAIVER, one line: who waived the ticket a protected instance needs, and why. */
  ticketWaiver?: string;
  /** The state of the profile's authorisation record and what it allows, which the CLI adds (B-230). */
  authorisation?: AuthorisationView;
  /** Why the file cannot be used (it then counts as protected and not ready). */
  problem?: string;
}

const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/i;
const SERVICENOW_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(service-now\.com|servicenowservices\.com)$/;

/** The folders for `env` on this machine (see paths.ts). */
export function pathsFor(env: Env = process.env, platform: NodeJS.Platform = process.platform): Paths {
  return resolvePaths({ env, platform, homedir: homedir() });
}

/** Config folder: instance profiles and the default instance. */
export function configHome(env: Env = process.env): string {
  return pathsFor(env).configDir;
}

/** Data folder: knowledge, history, spill files and locks. */
export function dataHome(env: Env = process.env): string {
  return pathsFor(env).dataDir;
}

export function instancesDir(env: Env = process.env): string {
  return path.join(configHome(env), "instances");
}

/**
 * SN_PROTECTED, fail-closed: only "true" or "false" (any case, an inline "# comment"
 * stripped). A missing key means protected; anything else is a ConfigError.
 */
export function parseProtected(raw: string | undefined, file: string): boolean {
  if (raw === undefined) return true;
  const value = raw
    .replace(/\s+#.*$/, "")
    .replace(/^#.*$/, "")
    .trim()
    .toLowerCase();
  if (value === "true") return true;
  if (value === "false") return false;
  throw new ConfigError(`${file}: SN_PROTECTED must be true or false, not "${raw}"`);
}

/**
 * SN_DATA_CLASS, fail-closed like SN_PROTECTED: only synthetic, internal or confidential (any
 * case, an inline "# comment" stripped); anything else, an empty value included, is a
 * ConfigError naming the file. A missing key means `confidential`, never lower, with a warning
 * for the caller to show (nothing here prints).
 */
export function parseDataClass(raw: string | undefined, file: string): { dataClass: DataClass; warning?: string } {
  if (raw === undefined) {
    return {
      dataClass: "confidential",
      warning: `profile "${path.basename(file, ".env")}" has no SN_DATA_CLASS: it counts as confidential until a person sets its class`,
    };
  }
  const value = raw
    .replace(/\s+#.*$/, "")
    .replace(/^#.*$/, "")
    .trim()
    .toLowerCase();
  if (isDataClass(value)) return { dataClass: value };
  throw new ConfigError(
    `${file}: SN_DATA_CLASS must be synthetic, internal or confidential, not "${raw}"`,
    "the user fixes it in their own editor, by the data on the instance (README: Instances)",
  );
}

/** SN_ENVIRONMENT, fail-closed like SN_DATA_CLASS: one of the roles `add --env` takes, or `undeclared` without the key. */
export function parseRole(raw: string | undefined, file: string): EnvironmentRole {
  if (raw === undefined) return "undeclared";
  const value = raw
    .replace(/\s+#.*$/, "")
    .replace(/^#.*$/, "")
    .trim()
    .toLowerCase();
  const role = ENVIRONMENT_ROLES.find((known) => known === value);
  if (role) return role;
  throw new ConfigError(`${file}: SN_ENVIRONMENT must be ${ENVIRONMENT_ROLES.slice(0, -1).join(", ")} or ${ENVIRONMENT_ROLES.at(-1)}, not "${raw}"`);
}

/** SN_WRITES, fail-closed like SN_PROTECTED: `story-only` (any case, an inline "# comment" stripped), or nothing without the key. */
export function parseWrites(raw: string | undefined, file: string): ProfileWrites | undefined {
  if (raw === undefined) return undefined;
  const value = raw
    .replace(/\s+#.*$/, "")
    .replace(/^#.*$/, "")
    .trim()
    .toLowerCase();
  if (value === "story-only") return value;
  throw new ConfigError(`${file}: SN_WRITES must be story-only, not "${raw}"`, "the user fixes the line in their own editor, or removes it");
}

/** The key of an instance file's line. */
const INSTANCE_KEY = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

/** Reads an instance file; a key defined twice is a ConfigError (no silent override). */
export function readInstanceFile(file: string): Record<string, string> {
  const text = readFileSync(file, "utf8");
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const key = INSTANCE_KEY.exec(line)?.[1];
    if (!key) continue;
    if (seen.has(key)) throw new ConfigError(`${file}: ${key} is defined more than once`);
    seen.add(key);
  }
  return parseEnvFile(text);
}

function customDomainFlag(values: Record<string, string>): boolean {
  return /^(1|true|yes)$/i.test(values.SN_CUSTOM_DOMAIN ?? "");
}

/** SN_TICKET_WAIVER as one line of at most 120 characters (like --reason); absent when empty. */
export function ticketWaiverOf(values: Record<string, string>): string | undefined {
  return sanitiseReason(values.SN_TICKET_WAIVER ?? "") || undefined;
}

const PERF_ALLOW = /^[a-z0-9_]{1,80}:[a-z0-9_]{1,80}$/;

/**
 * SN_PERF_ALLOW (B-273), fail-closed like SN_PROTECTED: `table:field` pairs, comma-separated (any case, an inline
 * "# comment" stripped), or nothing without the key. An entry of another form is refused, never skipped.
 */
export function parsePerfAllow(raw: string | undefined, file: string): string[] | undefined {
  if (raw === undefined) return undefined;
  const pairs = raw
    .replace(/\s+#.*$/, "")
    .replace(/^#.*$/, "")
    .split(",")
    .map((pair) => pair.trim().toLowerCase());
  if (pairs.every((pair) => PERF_ALLOW.test(pair))) return [...new Set(pairs)];
  throw new ConfigError(
    `${file}: SN_PERF_ALLOW must be table:field pairs separated by commas, not "${raw}"`,
    "the user fixes the line in their own editor, or removes it",
  );
}

export function parseEnvFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match?.[1]) continue;
    let value = match[2] ?? "";
    const quoted = value.match(/^(["'])([\s\S]*)\1$/);
    if (quoted) value = quoted[2] ?? "";
    values[match[1]] = value;
  }
  return values;
}

/**
 * A parsed host name as messages show it: only a plain DNS name with a dot, no punycode label and
 * a last label that is not a number; anything else may be a pasted secret (a dotless value cut at
 * "/", "?", "#" or a backslash is the start of one, punycode spells out the letters it replaced, and the
 * parser rewrites a numeric value as an IPv4 address that encodes it).
 */
function shownHost(hostname: string): string {
  const plain = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(hostname) && hostname.length <= 253;
  return plain && !/(^|\.)xn--/i.test(hostname) && !/\.\d+$/.test(hostname) ? hostname : "(not shown)";
}

/**
 * A custom domain named without a dot or a scheme (FIX-245): every reader would take it as `<value>.service-now.com`,
 * another instance than the custom domain it means, and send the password there. `add` never writes it; an older
 * `add --custom-domain` wrote it for a host without a dot. An IPv6 address without a scheme, which no reader takes, gets
 * the same refusal, with a message that names the address (FIX-247).
 */
export class AmbiguousHostError extends ConfigError {}

/**
 * The https origin of an instance. Rejects userinfo, paths, queries, fragments, ports other than
 * 443 and hosts outside the ServiceNow domains unless `customDomain` is set. `label` names the
 * value's source in the messages (SN_INSTANCE, or `--host` for `add`). A message never repeats
 * the value as written, which may hold a password (FIX-014): it shows at most the parsed host
 * name, and only when that is a plain DNS name or an IPv6 address, in the URL parser's form.
 */
export function normalizeBaseUrl(instance: string, options: { customDomain?: boolean; label?: string } = {}): string {
  const label = options.label ?? "SN_INSTANCE";
  const trimmed = instance.trim().replace(/\/+$/, "");
  if (!trimmed) throw new ConfigError(`${label} is empty`);
  if (trimmed.includes("@")) throw new ConfigError(`${label} must not contain user info ("@"); give the instance host only`);
  if (options.customDomain && !/^[a-z]+:\/\//i.test(trimmed) && !trimmed.includes(".")) {
    // A bracketed address may carry a port (`[::1]:443`); the address alone is named.
    const ipv6 = ipv6Literal(trimmed.replace(/^(\[[^\]]*\]):\d*$/, "$1"));
    if (ipv6 !== undefined) {
      // No reader takes an IPv6 address without its scheme; the parser's shortest form of it is safe to show.
      throw new AmbiguousHostError(
        `${label} names the IPv6 address [${ipv6}] without a scheme, which no reader takes as a host: an IPv6 address is read only with its https://`,
        label === "SN_INSTANCE"
          ? `the user writes the address's full URL into SN_INSTANCE: SN_INSTANCE=https://[${ipv6}]`
          : `give the address's full URL: ${label} https://[${ipv6}]`,
      );
    }
    throw new AmbiguousHostError(
      `${label} names a custom domain without a dot or a scheme, which would be read as an instance under service-now.com, another instance than the custom domain (the value is not shown)`,
      label === "SN_INSTANCE"
        ? "the user writes the host's full URL into SN_INSTANCE: https://<host> for a custom domain (SN_INSTANCE=https://intranet), or removes SN_CUSTOM_DOMAIN for an instance under service-now.com"
        : `give the host's full URL: ${label} https://<host> for a custom domain, or the instance's name without --custom-domain`,
    );
  }
  const withScheme = /^[a-z]+:\/\//i.test(trimmed) ? trimmed : trimmed.includes(".") ? `https://${trimmed}` : `https://${trimmed}.service-now.com`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new ConfigError(`${label} is not a valid host or URL (the value is not shown)`);
  }
  if (url.protocol !== "https:") throw new ConfigError(`${label} must be an https host (the value is not shown)`);
  if (url.username || url.password) throw new ConfigError(`${label} must not contain user info ("@"); give the instance host only`);
  if (url.pathname !== "/" || url.search || url.hash || /[?#]/.test(withScheme)) {
    throw new ConfigError(`${label} must not contain a path, query or fragment; give the host only: ${shownHost(url.hostname)}`);
  }
  if (url.port) throw new ConfigError(`${label} must use the default https port 443 (the value is not shown)`);
  if (!SERVICENOW_HOST.test(url.hostname) && !options.customDomain) {
    throw new ConfigError(
      `${label}: host ${shownHost(url.hostname)} is not under *.service-now.com or *.servicenowservices.com`,
      "If it is the instance's custom domain, pass --custom-domain to add (stores SN_CUSTOM_DOMAIN=true)",
    );
  }
  return `${url.protocol}//${url.host}`;
}

function isValidName(name: string): boolean {
  return NAME_PATTERN.test(name) && !isDeviceName(name);
}

function assertName(name: string): void {
  if (!NAME_PATTERN.test(name)) {
    throw new ConfigError(`Invalid instance name "${name}" (letters, digits, - and _ only)`);
  }
  if (!isValidName(name)) {
    throw new ConfigError(`Invalid instance name "${name}" (a reserved Windows device name)`);
  }
}

export function listInstanceNames(env: Env = process.env): string[] {
  const dir = instancesDir(env);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith(".env"))
    .map((file) => file.slice(0, -".env".length))
    .filter(isValidName)
    .sort();
}

export function defaultInstanceName(env: Env = process.env): string | undefined {
  const fromEnv = env.AI4SNOW_INSTANCE?.trim();
  if (fromEnv) return fromEnv;
  const file = path.join(configHome(env), "default");
  if (!existsSync(file)) return undefined;
  return readFileSync(file, "utf8").trim() || undefined;
}

/** Makes `name` (lower-cased) the default instance. */
export function setDefaultInstance(input: string, env: Env = process.env): void {
  const name = input.toLowerCase();
  assertName(name);
  if (!listed(name, env)) throw new ConfigError(`No instance "${name}" in ${instancesDir(env)}`, renameHint(name, env, true));
  mkdirSync(configHome(env), { recursive: true });
  writeFileSync(path.join(configHome(env), "default"), `${name}\n`);
}

/** Resolves and validates the instance to use: the explicit name, else the default. Never guesses. */
export function resolveInstanceName(explicit: string | undefined, env: Env = process.env): string {
  const name = explicit ?? defaultInstanceName(env);
  if (name !== undefined) {
    assertName(name);
    return name;
  }
  const known = listInstanceNames(env);
  throw new ConfigError(
    known.length
      ? `No instance selected. Pass -i <name> or set a default. Known: ${known.join(", ")}`
      : `No instances configured. Create one with: ai-4-snow add <name> --host <host> --user <user>`,
  );
}

export function loadInstance(name: string, env: Env = process.env): InstanceProfile {
  assertName(name);
  const file = path.join(instancesDir(env), `${name}.env`);
  if (!listed(name, env)) {
    const known = listInstanceNames(env);
    throw new ConfigError(`Unknown instance "${name}".` + (known.length ? ` Known: ${known.join(", ")}` : ""), renameHint(name, env));
  }
  const values = readInstanceFile(file);
  const isProtected = parseProtected(values.SN_PROTECTED, file);
  const { dataClass, warning } = parseDataClass(values.SN_DATA_CLASS, file);
  parseAuthRecord(values, file); // a bad record is refused before anything else is; its readers take it from loadProfileFlags
  const missing = ["SN_INSTANCE", "SN_USER", "SN_PASSWORD"].filter((key) => !values[key]);
  if (missing.length) throw new ConfigError(`${file} is missing ${missing.join(", ")}`);
  const ticketWaiver = ticketWaiverOf(values);
  const writes = parseWrites(values.SN_WRITES, file);
  const perfAllow = parsePerfAllow(values.SN_PERF_ALLOW, file);
  return {
    name,
    baseUrl: normalizeBaseUrl(values.SN_INSTANCE ?? "", { customDomain: customDomainFlag(values) }),
    user: values.SN_USER ?? "",
    password: values.SN_PASSWORD ?? "",
    protected: isProtected,
    ...(ticketWaiver ? { ticketWaiver } : {}),
    ...(perfAllow ? { perfAllow } : {}),
    dataClass,
    ...(warning ? { dataClassWarning: warning } : {}),
    role: parseRole(values.SN_ENVIRONMENT, file),
    ...(writes ? { writes } : {}),
    file,
  };
}

/** Every configured instance without its secrets; an invalid host is shown empty, with the problem. */
export function describeInstances(env: Env = process.env): InstanceSummary[] {
  const fallback = defaultInstanceName(env);
  return listInstanceNames(env).map((name) => {
    const file = path.join(instancesDir(env), `${name}.env`);
    let values: Record<string, string>;
    let isProtected = true;
    let dataClass: DataClass = "confidential";
    let role: EnvironmentRole = "undeclared";
    let problem: string | undefined;
    try {
      values = readInstanceFile(file);
      parseAuthRecord(values, file); // first: a profile with a bad record counts as protected and confidential
      isProtected = parseProtected(values.SN_PROTECTED, file);
      dataClass = parseDataClass(values.SN_DATA_CLASS, file).dataClass;
      role = parseRole(values.SN_ENVIRONMENT, file);
      parseWrites(values.SN_WRITES, file);
      parsePerfAllow(values.SN_PERF_ALLOW, file);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      values = parseEnvFile(readFileSync(file, "utf8"));
      problem = error.message;
    }
    let host = "";
    if (values.SN_INSTANCE) {
      try {
        host = new URL(normalizeBaseUrl(values.SN_INSTANCE, { customDomain: customDomainFlag(values) })).host;
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        // FIX-014: the value is never shown (it may hold a password); the message names SN_INSTANCE.
        isProtected = true;
        problem ??= error.message;
      }
    }
    const ticketWaiver = ticketWaiverOf(values);
    return {
      name,
      host,
      user: values.SN_USER ?? "",
      protected: isProtected,
      customDomain: customDomainFlag(values),
      dataClass,
      role,
      ready: !problem && Boolean(values.SN_INSTANCE && values.SN_USER && values.SN_PASSWORD),
      default: name === fallback,
      ...(ticketWaiver ? { ticketWaiver } : {}),
      ...(problem ? { problem } : {}),
    };
  });
}

/** C0 and C1 control characters, DEL, and the Unicode line and paragraph separators. */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * A value `add` writes into a profile is one plain line: a line break in it would add a key of
 * its own, such as SN_PROTECTED or the SN_TICKET_WAIVER and SN_PERF_ALLOW only a person may write (B-227).
 */
function assertPlainValue(option: string, what: string, value: string): void {
  if (CONTROL_CHARACTERS.test(value)) {
    throw new ConfigError(`${option} must not contain line breaks or other control characters`, `type the ${what} as one plain line`);
  }
}

/**
 * Writes a new instance file (mode 0600) with an empty password for the owner to fill in.
 * The name is lower-cased; one that differs from an existing name only by case is refused, and so is
 * a host that is not another profile's host but has its instance key (FIX-245).
 * Host and user must be plain lines (no control characters). `check`: only checks, and writes nothing.
 */
export function addInstance(
  input: string,
  host: string,
  user: string,
  isProtected: boolean,
  env: Env = process.env,
  options: { customDomain?: boolean; dataClass?: DataClass; role?: EnvironmentRole; writes?: "story-only"; check?: boolean } = {},
): string {
  const name = input.toLowerCase();
  assertName(name);
  assertPlainValue("--host", "host", host);
  assertPlainValue("--user", "user name", user);
  const customDomain = Boolean(options.customDomain);
  const baseUrl = normalizeBaseUrl(host, { customDomain, label: "--host" });
  const file = path.join(instancesDir(env), `${name}.env`);
  const dir = instancesDir(env);
  const clash = existsSync(dir) ? readdirSync(dir).find((entry) => entry.toLowerCase() === `${name}.env`) : undefined;
  if (clash && clash !== `${name}.env`) {
    throw new ConfigError(
      `Instance "${name}" differs only by case from the existing "${clash.slice(0, -".env".length)}" (${path.join(dir, clash)})`,
      "Instance names are case-insensitive; pick another name",
    );
  }
  if (clash || existsSync(file)) throw new ConfigError(`Instance "${name}" already exists: ${file}`);
  const parsedHost = new URL(baseUrl).host;
  // Written so that every loader reads it back as this host: one without a dot (a dotless custom domain, an
  // IPv6 literal) keeps its scheme, as a loader reads a bare name as `<name>.service-now.com`.
  const stored = readsBackAs(parsedHost, customDomain) === parsedHost ? parsedHost : baseUrl;
  const known = profileHosts(env);
  if (known.ambiguous) throw known.ambiguous;
  const shared = sharedKey([...known.hosts, { name, host: parsedHost }]);
  if (shared?.second.name === name) {
    throw new ConfigError(
      `Instance "${name}"${on(shared.second.host)} would share its instance key with instance "${shared.first.name}"${on(shared.first.host)}, a different host, and so its history, state and approval keys. The profile was not written`,
      `the user adds it with another host name of that instance, such as its *.service-now.com name, or removes instance "${shared.first.name}" first (${profileFile(shared.first.name, env)})`,
    );
  }
  if (shared) throw keysShared(shared, env);
  if (options.check) return file;
  mkdirSync(instancesDir(env), { recursive: true, mode: 0o700 });
  const body =
    `SN_INSTANCE=${stored}\n` +
    `SN_USER=${user}\n` +
    `SN_PASSWORD=\n` +
    `SN_PROTECTED=${isProtected ? "true" : "false"}\n` +
    (customDomain ? `SN_CUSTOM_DOMAIN=true\n` : "") +
    (options.dataClass ? `SN_DATA_CLASS=${options.dataClass}\n` : "") +
    (options.role && options.role !== "undeclared" ? `SN_ENVIRONMENT=${options.role}\n` : "") +
    (options.writes ? `SN_WRITES=${options.writes}\n` : "");
  writeFileSync(file, body, { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

/**
 * Warnings about who can read the instance profiles. POSIX: the folder must be 0700 and the
 * files 0600. Windows: best effort with icacls (no access for Everyone, Users or another broad
 * group; FIX-016). Messages name files, never full paths.
 */
export function permissionWarnings(
  names: readonly string[],
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  readAcl: AclReader = systemAclReader,
): string[] {
  const dir = instancesDir(env);
  if (!existsSync(dir)) return [];
  const warnings: string[] = [];
  const files = names.map((name) => ({ label: `${name}.env`, file: path.join(dir, `${name}.env`) })).filter(({ file }) => existsSync(file));
  if (platform === "win32") {
    for (const { label, file } of [{ label: "the instances folder", file: dir }, ...files]) {
      try {
        if (grantsBroadAccess(readAcl(file)))
          warnings.push(
            `${label} can be read by other users of this machine (its ACL grants a group such as Everyone or Users access); restrict it to your account`,
          );
      } catch {
        warnings.push(`the ACL of ${label} could not be checked`);
      }
    }
    return warnings;
  }
  const dirMode = statSync(dir).mode & 0o777;
  if (dirMode & 0o077) warnings.push(`the instances folder is accessible by other users (mode ${dirMode.toString(8)}); chmod 700 it`);
  for (const { label, file } of files) {
    const mode = statSync(file).mode & 0o777;
    if (mode & 0o077) warnings.push(`${label} is readable by other users (mode ${mode.toString(8)}); chmod 600 it`);
  }
  return warnings;
}

/** The host a profile points to, read without needing its password (for `kb`). */
export function profileHost(name: string, env: Env = process.env): string {
  const file = path.join(instancesDir(env), `${name}.env`);
  if (!listed(name, env)) {
    const known = listInstanceNames(env);
    throw new ConfigError(`Unknown instance "${name}".` + (known.length ? ` Known: ${known.join(", ")}` : ""), renameHint(name, env));
  }
  return hostOf(readInstanceFile(file));
}

/** A profile's host as `instances` shows it. */
function hostOf(values: Record<string, string>): string {
  return new URL(normalizeBaseUrl(values.SN_INSTANCE ?? "", { customDomain: customDomainFlag(values) })).host;
}

/** The host every loader reads from an SN_INSTANCE value as `add` writes it, parsed as the file is; undefined when it reads none. */
function readsBackAs(value: string, customDomain: boolean): string | undefined {
  try {
    return hostOf(parseEnvFile(`SN_INSTANCE=${value}\n${customDomain ? "SN_CUSTOM_DOMAIN=true\n" : ""}`));
  } catch (error) {
    if (error instanceof ConfigError) return undefined;
    throw error;
  }
}

const profileFile = (name: string, env: Env): string => path.join(instancesDir(env), `${name}.env`);

/** ` on <host>` for a message, or nothing when the host is not a plain DNS name (FIX-014). */
function on(host: string): string {
  const shown = shownHost(host);
  return shown === host ? ` on ${host}` : "";
}

/** A failure of Node's system calls (it names the call), not a bug's. */
const systemError = (error: unknown): boolean => typeof (error as NodeJS.ErrnoException | undefined)?.syscall === "string";

/** A profiles folder that exists but cannot be listed (FIX-245). */
class UnlistedProfilesError extends ConfigError {}

/**
 * The entries of the profiles folder `dir`: none when there is no folder there, as no loader opens a profile then. A
 * folder that exists but cannot be listed is refused, as a profile in it may still open by its name (search without read
 * access), so no command could tell which profiles there are (FIX-245).
 */
function listedEntries(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    if (!systemError(error)) throw error;
    throw new UnlistedProfilesError(
      `The profiles folder ${dir} cannot be listed (${code}), so no command can tell which profiles it holds`,
      "the user gives the folder back its owner's read and search access (mode 0700); ai-4-snow doctor reports what else it finds",
    );
  }
}

/**
 * True when the profiles folder holds an entry named exactly `<name>.env` (FIX-245): a profile is exactly such an entry,
 * so the loaders, the listing and the check of the instance keys see the same files. Another entry that the file system
 * opens by that path, such as `b.ENV` or `\u212a.env` (a Kelvin sign) as `k.env`, is no profile.
 */
function listed(name: string, env: Env): boolean {
  return listedEntries(instancesDir(env)).includes(`${name}.env`);
}

/**
 * The hint for a name no entry has exactly (FIX-245): the name of the profile it differs from only by case, or the file
 * the user renames. `use` takes names in lower case, so for it a profile whose file has capitals is one to rename.
 */
function renameHint(name: string, env: Env, lowerCaseOnly = false): string | undefined {
  const dir = instancesDir(env);
  const variant = listInstanceNames(env).find((known) => known.toLowerCase() === name.toLowerCase());
  if (variant !== undefined && !lowerCaseOnly) return `the profile is "${variant}": a name matches its file exactly`;
  if (variant !== undefined) return `the user renames the file ${variant}.env in ${dir} to ${name}.env: use takes names in lower case`;
  if (!existsSync(path.join(dir, `${name}.env`))) return undefined;
  return `a file of ${dir} opens as ${name}.env but is not named so, and only a file named exactly ${name}.env is a profile: the user renames it`;
}

/**
 * The profiles with their hosts as `instances` shows them, for FIX-245's check: the entries named exactly `<name>.env`,
 * as the loaders take them. A profile whose file cannot be read, does not parse or names a host the CLI refuses is left
 * out: every loader refuses it too, but one that names a custom domain without a dot or a scheme comes back as
 * `ambiguous`, for the caller to refuse. A folder that cannot be listed is refused (listedEntries); with `doctor`, neither
 * is, as doctor runs on to report them (FIX-018). Any other error is thrown, as the profiles cannot be checked then.
 */
function profileHosts(env: Env, options: { doctor?: true } = {}): { hosts: { name: string; host: string }[]; ambiguous?: ConfigError } {
  let entries: string[];
  try {
    entries = listedEntries(instancesDir(env)).sort();
  } catch (error) {
    if (options.doctor && error instanceof UnlistedProfilesError) return { hosts: [] };
    throw error;
  }
  const hosts: { name: string; host: string }[] = [];
  let ambiguous: ConfigError | undefined;
  for (const entry of entries) {
    const name = entry.endsWith(".env") ? entry.slice(0, -".env".length) : "";
    if (!isValidName(name)) continue;
    try {
      hosts.push({ name, host: hostOf(readInstanceFile(profileFile(name, env))) });
    } catch (error) {
      if (error instanceof AmbiguousHostError) {
        ambiguous ??= new AmbiguousHostError(
          `Instance "${name}": ${error.message}. No command but doctor runs while it is configured`,
          `${error.hint ?? ""} (${profileFile(name, env)})`,
        );
        continue;
      }
      if (!(error instanceof ConfigError) && !systemError(error)) throw error;
    }
  }
  return { hosts, ...(ambiguous ? { ambiguous } : {}) };
}

function keysShared(shared: { first: { name: string; host: string }; second: { name: string; host: string } }, env: Env): ConfigError {
  const { first, second } = shared;
  return new ConfigError(
    `Instances "${first.name}"${on(first.host)} and "${second.name}"${on(second.host)} point at different hosts that share one instance key, so they would share its history, state and approval keys. No command runs while both are configured`,
    `the user points one of the two profiles at another host name of its instance, such as its *.service-now.com name, or removes one of them: ${profileFile(first.name, env)} or ${profileFile(second.name, env)}`,
  );
}

/**
 * FIX-245: the profile loader's check, which the CLI runs at start, before any command reads or
 * writes a store. Two profiles whose hosts differ but share an instance key are refused, as every
 * store keyed by it (the history, the state folder, the approval keys) would mix the two instances,
 * and so are a profiles folder that cannot be listed and a profile that names a custom domain without a dot or a
 * scheme, but for doctor, which reports them.
 * The same host in two profiles, written in another case, with the port or a trailing dot, shares its stores as before.
 */
export function assertKeysApart(env: Env = process.env, options: { doctor?: true } = {}): void {
  const { hosts, ambiguous } = profileHosts(env, options);
  if (ambiguous && !options.doctor) throw ambiguous;
  const shared = sharedKey(hosts);
  if (shared) throw keysShared(shared, env);
}

/** The protection, the ticket waiver, the data class and the authorisation record of a profile, read without needing its password (for `check`). */
export function loadProfileFlags(
  name: string,
  env: Env = process.env,
): {
  protected: boolean;
  ticketWaiver?: string;
  perfAllow?: string[];
  dataClass: DataClass;
  dataClassWarning?: string;
  role: EnvironmentRole;
  writes?: ProfileWrites;
  authorisation?: AuthRecord;
} {
  assertName(name);
  const file = path.join(instancesDir(env), `${name}.env`);
  if (!listed(name, env)) {
    const known = listInstanceNames(env);
    throw new ConfigError(`Unknown instance "${name}".` + (known.length ? ` Known: ${known.join(", ")}` : ""), renameHint(name, env));
  }
  const values = readInstanceFile(file);
  const isProtected = parseProtected(values.SN_PROTECTED, file);
  const ticketWaiver = isProtected ? ticketWaiverOf(values) : undefined;
  const declared = parseDataClass(values.SN_DATA_CLASS, file);
  const authorisation = parseAuthRecord(values, file);
  const writes = parseWrites(values.SN_WRITES, file);
  const perfAllow = parsePerfAllow(values.SN_PERF_ALLOW, file);
  return {
    protected: isProtected,
    ...(ticketWaiver ? { ticketWaiver } : {}),
    ...(perfAllow ? { perfAllow } : {}),
    dataClass: declared.dataClass,
    ...(declared.warning ? { dataClassWarning: declared.warning } : {}),
    role: parseRole(values.SN_ENVIRONMENT, file),
    ...(writes ? { writes } : {}),
    ...(authorisation ? { authorisation } : {}),
  };
}

/**
 * Sets the class and the role in an existing profile, for a person's `class --lower` (B-271): only their two lines
 * change or are added; every other byte stays, the password's line too, which is neither parsed nor shown. The file is
 * replaced whole (mode 0600), never through a link.
 */
export function setProfileClass(name: string, dataClass: DataClass, role: EnvironmentRole, env: Env = process.env): string {
  assertName(name);
  const file = path.join(instancesDir(env), `${name}.env`);
  if (!listed(name, env)) throw new ConfigError(`Unknown instance "${name}"`, renameHint(name, env));
  readInstanceFile(file); // a key defined twice is refused before anything changes
  const text = readFileSync(file, "utf8");
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const set = (body: string, key: string, value: string | undefined): string => {
    const lines = body.split(/(?<=\n)/);
    const at = lines.findIndex((line) => INSTANCE_KEY.exec(line)?.[1] === key);
    const line = lines[at];
    if (line !== undefined) {
      const mark = line.startsWith("\uFEFF") ? "\uFEFF" : "";
      lines[at] = `${mark}${value === undefined ? "" : `${key}=${value}${/\r?\n$/.exec(line)?.[0] ?? ""}`}`;
      return lines.join("");
    }
    if (value === undefined) return body;
    return `${body}${body === "" || body.endsWith("\n") ? "" : newline}${key}=${value}${newline}`;
  };
  const next = set(set(text, "SN_DATA_CLASS", dataClass), "SN_ENVIRONMENT", role === "undeclared" ? undefined : role);
  if (next !== text) writeFileAtomic(file, next);
  return file;
}
