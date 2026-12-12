// Instance profiles. Each instance is one file:
//   ~/.config/ai-4-snow/instances/<name>.env
// with SN_INSTANCE, SN_USER, SN_PASSWORD and optional SN_PROTECTED=true.
// The default instance name lives in ~/.config/ai-4-snow/default (one line),
// or comes from AI4SNOW_INSTANCE. AI4SNOW_HOME relocates the whole folder.

import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { ConfigError } from "./errors.js";

export { ConfigError };

export interface InstanceProfile {
  name: string;
  /** Base URL without trailing slash, e.g. https://dev123.service-now.com */
  baseUrl: string;
  user: string;
  password: string;
  /** Protected instances (production, customer) refuse to run without an explicit flag. */
  protected: boolean;
  file: string;
}


/** Environment variables; defaults to process.env so the CLI can inject its own. */
export type Env = Record<string, string | undefined>;

export interface InstanceSummary {
  name: string;
  host: string;
  user: string;
  protected: boolean;
  ready: boolean;
  default: boolean;
}

const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/i;

export function configHome(env: Env = process.env): string {
  return env.AI4SNOW_HOME ?? path.join(homedir(), ".config", "ai-4-snow");
}

export function instancesDir(env: Env = process.env): string {
  return path.join(configHome(env), "instances");
}

function protectedFlag(values: Record<string, string>): boolean {
  return /^(1|true|yes)$/i.test(values.SN_PROTECTED ?? "");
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

export function normalizeBaseUrl(instance: string): string {
  const trimmed = instance.trim().replace(/\/+$/, "");
  if (!trimmed) throw new ConfigError("SN_INSTANCE is empty");
  const withScheme = /^[a-z]+:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.includes(".")
      ? `https://${trimmed}`
      : `https://${trimmed}.service-now.com`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new ConfigError(`SN_INSTANCE is not a valid host or URL: ${instance}`);
  }
  if (url.protocol !== "https:") throw new ConfigError(`Only https instances are allowed: ${instance}`);
  return `${url.protocol}//${url.host}`;
}

function assertName(name: string): void {
  if (!NAME_PATTERN.test(name)) {
    throw new ConfigError(`Invalid instance name "${name}" (letters, digits, - and _ only)`);
  }
}

export function listInstanceNames(env: Env = process.env): string[] {
  const dir = instancesDir(env);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith(".env"))
    .map((file) => file.slice(0, -".env".length))
    .filter((name) => NAME_PATTERN.test(name))
    .sort();
}

export function defaultInstanceName(env: Env = process.env): string | undefined {
  const fromEnv = env.AI4SNOW_INSTANCE?.trim();
  if (fromEnv) return fromEnv;
  const file = path.join(configHome(env), "default");
  if (!existsSync(file)) return undefined;
  return readFileSync(file, "utf8").trim() || undefined;
}

export function setDefaultInstance(name: string, env: Env = process.env): void {
  assertName(name);
  if (!existsSync(path.join(instancesDir(env), `${name}.env`))) {
    throw new ConfigError(`No instance "${name}" in ${instancesDir(env)}`);
  }
  mkdirSync(configHome(env), { recursive: true });
  writeFileSync(path.join(configHome(env), "default"), `${name}\n`);
}

/** Resolves the instance to use: the explicit name, else the default. Never guesses. */
export function resolveInstanceName(explicit: string | undefined, env: Env = process.env): string {
  const name = explicit ?? defaultInstanceName(env);
  if (name) return name;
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
    throw new ConfigError(
      `Unknown instance "${name}".` + (known.length ? ` Known: ${known.join(", ")}` : ""),
    );
  }
  const values = parseEnvFile(readFileSync(file, "utf8"));
  const missing = ["SN_INSTANCE", "SN_USER", "SN_PASSWORD"].filter((key) => !values[key]);
  if (missing.length) throw new ConfigError(`${file} is missing ${missing.join(", ")}`);
  return {
    name,
    baseUrl: normalizeBaseUrl(values.SN_INSTANCE ?? ""),
    user: values.SN_USER ?? "",
    password: values.SN_PASSWORD ?? "",
    protected: protectedFlag(values),
    file,
  };
}

/** Every configured instance without its secrets; an unparsable host is shown as written. */
export function describeInstances(env: Env = process.env): InstanceSummary[] {
  const fallback = defaultInstanceName(env);
  return listInstanceNames(env).map((name) => {
    const values = parseEnvFile(readFileSync(path.join(instancesDir(env), `${name}.env`), "utf8"));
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
      protected: protectedFlag(values),
      ready: Boolean(values.SN_INSTANCE && values.SN_USER && values.SN_PASSWORD),
      default: name === fallback,
    };
  });
}

/** Writes a new instance file (mode 0600) with an empty password for the owner to fill in. */
export function addInstance(name: string, host: string, user: string, isProtected: boolean, env: Env = process.env): string {
  assertName(name);
  const baseUrl = normalizeBaseUrl(host);
  const file = path.join(instancesDir(env), `${name}.env`);
  if (existsSync(file)) throw new ConfigError(`${file} already exists`);
  mkdirSync(instancesDir(env), { recursive: true, mode: 0o700 });
  const body =
    `SN_INSTANCE=${new URL(baseUrl).host}\n` +
    `SN_USER=${user}\n` +
    `SN_PASSWORD=\n` +
    `SN_PROTECTED=${isProtected ? "true" : "false"}\n`;
  writeFileSync(file, body, { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}
