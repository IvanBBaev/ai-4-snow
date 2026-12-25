// doctor's ca check: where the trusted certificates come from.

import { readFileSync } from "node:fs";
import type { Env } from "../config.js";
import { commandFlagNames, nodeOptionNames } from "../http.js";
import { ok, warn, fail, type DoctorCheck } from "./check.js";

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
export function caCheck(env: Env, options: CaCheckOptions = {}): DoctorCheck {
  const { opensslDefault = opensslStoreIsDefault(), platform = process.platform, execArgv = [] } = options;
  const sources: string[] = [];
  const fromEnv = nodeOptionNames(env.NODE_OPTIONS);
  const flags = [...fromEnv, ...commandFlagNames(execArgv)];
  // Node without --use-system-ca does not start with it, so a Node that runs this supports it.
  const system = flags.includes("--use-system-ca") ? "--use-system-ca" : env.NODE_USE_SYSTEM_CA === "1" ? "NODE_USE_SYSTEM_CA=1" : undefined;
  const openssl = opensslSetup(env, flags, opensslDefault, system !== undefined && platform !== "win32" && platform !== "darwin");
  const named = (detail: string): string => [detail, ...(openssl.store ? [openssl.store] : []), ...(openssl.conf ? [openssl.conf] : [])].join("; ");
  const hinted = (hint: string): string => [hint, ...openssl.hints].join("; ");
  if (system) {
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
