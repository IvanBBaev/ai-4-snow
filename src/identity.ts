// The instance key, a leaf (B-902): it moved here unchanged from src/knowledge/identity.ts, which
// re-exports it, so that src/story/** and src/approval/** can use it without the knowledge's import
// closure. It imports nothing of the CLI, the knowledge or the analyzer.

import { createHash } from "node:crypto";
import { ConfigError } from "./errors.js";

export const KEY_MAX = 40;

const SERVICENOW_LABEL = /^([a-z0-9-]+)\.service-now\.com$/;
// N4 of the knowledge's naming rules (src/knowledge/paths.ts): a Windows device name gets a leading `_`.
const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const avoidDeviceName = (name: string): string => (DEVICE_NAME.test(name.split(".")[0] ?? "") ? `_${name}` : name);

/**
 * The instance key: `<label>.service-now.com` gives `<label>`, any other host the full host
 * with every character outside `[a-z0-9-]` (runs of them) replaced by `-`. Lowercased,
 * trimmed of `-`, at most 40 characters (a longer one keeps its head plus `--<hash6>` of the
 * host), and a Windows device name gets a leading `_`.
 */
export function instanceKey(host: string): string {
  let name = host.trim().toLowerCase();
  if (name.includes("://")) {
    try {
      name = new URL(name).hostname;
    } catch {
      /* treated as a plain host below */
    }
  }
  name = name.replace(/:\d*$/, "").replace(/\.+$/, "");
  const label = SERVICENOW_LABEL.exec(name)?.[1];
  let key = (label ?? name).replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!key) throw new ConfigError(`cannot derive an instance key from host "${host}"`);
  if (key.length > KEY_MAX) {
    const hash = createHash("sha256").update(name).digest("hex").slice(0, 6);
    key = `${key.slice(0, KEY_MAX - hash.length - 2).replace(/-+$/, "")}--${hash}`;
  }
  return avoidDeviceName(key);
}

/**
 * FIX-245: the first two of `profiles` whose hosts differ but share an instance key, as
 * `dev.example.com` and `dev-example.com`, or `[2001:db8::1]` and `[2001:db8:1::]`, do: every store
 * keyed by it (the history, the state folder, the approval keys) would mix the two instances. A host
 * is read as the key and its binding (src/keys.ts) read it, lowercased and without a port or a
 * trailing dot, so the same host in two profiles shares its stores, as it always has; a caller passes
 * an IPv6 address in one spelling. A host without a key is left out: every command that needs its key
 * refuses it.
 */
export function sharedKey<P extends { host: string }>(profiles: readonly P[]): { key: string; first: P; second: P } | undefined {
  const named = (host: string): string => host.trim().toLowerCase().replace(/:\d*$/, "").replace(/\.+$/, "");
  const byKey = new Map<string, P>();
  for (const profile of profiles) {
    let key: string;
    try {
      key = instanceKey(profile.host);
    } catch (error) {
      if (error instanceof ConfigError) continue;
      throw error;
    }
    const first = byKey.get(key);
    if (!first) byKey.set(key, profile);
    else if (named(first.host) !== named(profile.host)) return { key, first, second: profile };
  }
  return undefined;
}
