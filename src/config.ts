// Instance profiles. Each instance is one file:
//   ~/.config/ai-4-snow/instances/<name>.env
// with SN_INSTANCE, SN_USER, SN_PASSWORD and optional SN_PROTECTED=true. A host outside the
// ServiceNow domains also needs SN_CUSTOM_DOMAIN=true (written by `add --custom-domain`).
// SN_TICKET_WAIVER="<who, why>" lifts the ticket a protected instance needs (OD-11, B-227); only
// a person writes it into the file: no flag, command or environment variable sets it.
// SN_DATA_CLASS=synthetic|internal|confidential is the data class (OD-19, OD-31; src/policy.ts):
// parsed fail-closed, `confidential` with a warning when missing.
// The default instance name lives in ~/.config/ai-4-snow/default (one line),
// or comes from AI4SNOW_INSTANCE. AI4SNOW_HOME relocates the whole folder.

import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { ConfigError } from "./errors.js";
import { isDeviceName } from "./knowledge/paths.js";
import { resolvePaths, type Paths } from "./paths.js";
import { sanitiseReason } from "./protocol.js";
import { isDataClass, type DataClass } from "./policy.js";

export { ConfigError };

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
  /** SN_DATA_CLASS; `confidential` when the profile has none (OD-19, OD-31). */
  dataClass: DataClass;
  /** Set when SN_DATA_CLASS is missing: the class counts as `confidential` (B-271 shows it). */
  dataClassWarning?: string;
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
  ready: boolean;
  default: boolean;
  /** SN_TICKET_WAIVER, one line: who waived the ticket a protected instance needs, and why. */
  ticketWaiver?: string;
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

/** Reads an instance file; a key defined twice is a ConfigError (no silent override). */
export function readInstanceFile(file: string): Record<string, string> {
  const text = readFileSync(file, "utf8");
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const key = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/)?.[1];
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
 * The https origin of an instance. Rejects userinfo, paths, queries, fragments, ports other than
 * 443 and hosts outside the ServiceNow domains unless `customDomain` is set. `label` names the
 * value's source in the messages (SN_INSTANCE, or `--host` for `add`). A message never repeats
 * the value as written, which may hold a password (FIX-014): it shows at most the parsed host
 * name, and only when that is a plain DNS name.
 */
export function normalizeBaseUrl(instance: string, options: { customDomain?: boolean; label?: string } = {}): string {
  const label = options.label ?? "SN_INSTANCE";
  const trimmed = instance.trim().replace(/\/+$/, "");
  if (!trimmed) throw new ConfigError(`${label} is empty`);
  if (trimmed.includes("@")) throw new ConfigError(`${label} must not contain user info ("@"); give the instance host only`);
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
  if (!existsSync(path.join(instancesDir(env), `${name}.env`))) {
    throw new ConfigError(`No instance "${name}" in ${instancesDir(env)}`);
  }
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
  if (!existsSync(file)) {
    const known = listInstanceNames(env);
    throw new ConfigError(`Unknown instance "${name}".` + (known.length ? ` Known: ${known.join(", ")}` : ""));
  }
  const values = readInstanceFile(file);
  const isProtected = parseProtected(values.SN_PROTECTED, file);
  const { dataClass, warning } = parseDataClass(values.SN_DATA_CLASS, file);
  const missing = ["SN_INSTANCE", "SN_USER", "SN_PASSWORD"].filter((key) => !values[key]);
  if (missing.length) throw new ConfigError(`${file} is missing ${missing.join(", ")}`);
  const ticketWaiver = ticketWaiverOf(values);
  return {
    name,
    baseUrl: normalizeBaseUrl(values.SN_INSTANCE ?? "", { customDomain: customDomainFlag(values) }),
    user: values.SN_USER ?? "",
    password: values.SN_PASSWORD ?? "",
    protected: isProtected,
    ...(ticketWaiver ? { ticketWaiver } : {}),
    dataClass,
    ...(warning ? { dataClassWarning: warning } : {}),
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
    let problem: string | undefined;
    try {
      values = readInstanceFile(file);
      isProtected = parseProtected(values.SN_PROTECTED, file);
      parseDataClass(values.SN_DATA_CLASS, file);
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
 * its own, such as SN_PROTECTED or the SN_TICKET_WAIVER only a person may write (B-227).
 */
function assertPlainValue(option: string, what: string, value: string): void {
  if (CONTROL_CHARACTERS.test(value)) {
    throw new ConfigError(`${option} must not contain line breaks or other control characters`, `type the ${what} as one plain line`);
  }
}

/**
 * Writes a new instance file (mode 0600) with an empty password for the owner to fill in.
 * The name is lower-cased; one that differs from an existing name only by case is refused.
 * Host and user must be plain lines (no control characters).
 */
export function addInstance(
  input: string,
  host: string,
  user: string,
  isProtected: boolean,
  env: Env = process.env,
  options: { customDomain?: boolean } = {},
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
  mkdirSync(instancesDir(env), { recursive: true, mode: 0o700 });
  const body =
    `SN_INSTANCE=${new URL(baseUrl).host}\n` +
    `SN_USER=${user}\n` +
    `SN_PASSWORD=\n` +
    `SN_PROTECTED=${isProtected ? "true" : "false"}\n` +
    (customDomain ? `SN_CUSTOM_DOMAIN=true\n` : "");
  writeFileSync(file, body, { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}

/** Runs `icacls <file>` and returns its output (Windows only; injectable for tests). */
export type AclReader = (file: string) => string;

const defaultAclReader: AclReader = (file) => execFileSync("icacls", [file], { encoding: "utf8", windowsHide: true, timeout: 5_000 });

/** Principals whose read access makes a credential file readable by other users. */
const BROAD_PRINCIPALS = /^\s*(?:\S+\s+)?(Everyone|BUILTIN\\Users|NT AUTHORITY\\Authenticated Users|Users):\((?:[^)]*\))*/im;

/**
 * Warnings about who can read the instance profiles. POSIX: the folder must be 0700 and the
 * files 0600. Windows: best effort with icacls (no Everyone/Users read). Messages name files,
 * never full paths.
 */
export function permissionWarnings(
  names: readonly string[],
  env: Env = process.env,
  platform: NodeJS.Platform = process.platform,
  readAcl: AclReader = defaultAclReader,
): string[] {
  const dir = instancesDir(env);
  if (!existsSync(dir)) return [];
  const warnings: string[] = [];
  const files = names.map((name) => ({ label: `${name}.env`, file: path.join(dir, `${name}.env`) })).filter(({ file }) => existsSync(file));
  if (platform === "win32") {
    for (const { label, file } of [{ label: "the instances folder", file: dir }, ...files]) {
      try {
        if (BROAD_PRINCIPALS.test(readAcl(file)))
          warnings.push(`${label} can be read by other users of this machine (ACL grants Everyone/Users); restrict it to your account`);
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
  if (!existsSync(file)) {
    const known = listInstanceNames(env);
    throw new ConfigError(`Unknown instance "${name}".` + (known.length ? ` Known: ${known.join(", ")}` : ""));
  }
  const values = readInstanceFile(file);
  return new URL(normalizeBaseUrl(values.SN_INSTANCE ?? "", { customDomain: customDomainFlag(values) })).host;
}

/** The protection, the ticket waiver and the data class of a profile, read without needing its password (for `check`). */
export function loadProfileFlags(name: string, env: Env = process.env): { protected: boolean; ticketWaiver?: string; dataClass: DataClass } {
  assertName(name);
  const file = path.join(instancesDir(env), `${name}.env`);
  if (!existsSync(file)) {
    const known = listInstanceNames(env);
    throw new ConfigError(`Unknown instance "${name}".` + (known.length ? ` Known: ${known.join(", ")}` : ""));
  }
  const values = readInstanceFile(file);
  const isProtected = parseProtected(values.SN_PROTECTED, file);
  const ticketWaiver = isProtected ? ticketWaiverOf(values) : undefined;
  return {
    protected: isProtected,
    ...(ticketWaiver ? { ticketWaiver } : {}),
    dataClass: parseDataClass(values.SN_DATA_CLASS, file).dataClass,
  };
}
