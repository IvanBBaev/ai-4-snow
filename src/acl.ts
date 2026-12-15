// Who can read a file on Windows, from icacls (B-104, FIX-016). icacls prints account names in the
// language of Windows ("Jeder", "VORDEFINIERT\Benutzer"), never SIDs, so a name is judged by the
// SID that `whoami /groups` gives it on the same machine: Everyone, Authenticated Users and Users
// are groups of every account that signs in. Best effort: it finds broad groups, not a single
// other account that was granted access.

import { execFileSync } from "node:child_process";
import path from "node:path";

/** The two Windows tools' output (injectable for tests), one character per byte: both write the console's code page. */
export interface AclReader {
  /** `icacls <file>`. */
  acl: (file: string) => string;
  /** `whoami /groups /fo csv /nh`: the signed-in account's groups, with their SIDs. */
  groups: () => string;
}

/** By full path: a program of the same name in the working folder or earlier on PATH (Git for Windows has a whoami) never runs. */
const system32 = (tool: string): string => path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", tool);
const OPTIONS = { encoding: "latin1", windowsHide: true, timeout: 5_000 } as const;

export const systemAclReader: AclReader = {
  // In its own folder, so the name icacls prints before the first entry is the profile's, which is
  // ASCII, whatever the folder is called.
  acl: (file) => execFileSync(system32("icacls.exe"), [path.basename(file)], { ...OPTIONS, cwd: path.dirname(file) }),
  groups: () => execFileSync(system32("whoami.exe"), ["/groups", "/fo", "csv", "/nh"], OPTIONS),
};

/** The groups that every account of the machine or the domain is in, or that anyone can sign in as. */
const BROAD_SIDS: ReadonlySet<string> = new Set([
  "S-1-1-0", // Everyone
  "S-1-2-0", // LOCAL
  "S-1-5-2", // NETWORK
  "S-1-5-4", // INTERACTIVE
  "S-1-5-7", // ANONYMOUS LOGON
  "S-1-5-11", // Authenticated Users
  "S-1-5-32-545", // Users
  "S-1-5-32-546", // Guests
]);
/** A domain's or the machine's Domain Users and Domain Guests. */
const BROAD_DOMAIN_SID = /^S-1-5-21-\d+-\d+-\d+-51[34]$/;
/** The three that every sign-in has: a group list without them was not understood. */
const ALWAYS = ["S-1-1-0", "S-1-5-11", "S-1-5-32-545"];

const isBroadSid = (sid: string): boolean => BROAD_SIDS.has(sid) || BROAD_DOMAIN_SID.test(sid);
const fold = (name: string): string => name.trim().toLowerCase();
/** A name with each run of non-ASCII characters as one mark: equal for two code pages of the same name. */
const blurred = (name: string): string => fold(name).replace(/[^\x00-\x7f]+/g, "\u0000");

/** The broad groups' names on this machine; throws when the list was not understood. */
export function broadGroups(whoami: string): ReadonlySet<string> {
  const found = new Set<string>();
  const names = new Set<string>();
  for (const [, name, sid] of whoami.matchAll(/^"([^"]+)","[^"]*","(S-1-[\d-]+)"/gm)) {
    found.add(sid!);
    if (isBroadSid(sid!)) names.add(fold(name!));
  }
  if (ALWAYS.some((sid) => !found.has(sid))) throw new Error("the account's groups could not be read");
  return names;
}

/**
 * The accounts `icacls <file>` grants something, as it prints them; an entry that denies, (DENY)
 * or (N) for no access, is left out. The file's name, as it was given or its last part, stands
 * before the first one and is cut off whole. Throws when the output holds no entry or does not
 * start with the name.
 */
export function aclPrincipals(output: string, file: string): string[] {
  const text = output.replace(/^\s+/, "");
  const printed = [file, path.basename(file)].find((name) => text.startsWith(`${name} `));
  if (printed === undefined) throw new Error("the output does not name the file");
  const entries = [...text.slice(printed.length).matchAll(/^[ \t]*(\S[^\r\n]*?):((?:\([^()\r\n]*\))+)[ \t]*$/gm)];
  if (!entries.length) throw new Error("the output holds no entry");
  return entries.filter(([, , rights]) => !/\((?:DENY|N)\)/.test(rights!)).map(([, name]) => name!);
}

/**
 * Whether the ACL of `file` grants a broad group anything. Throws when that cannot be told: the
 * tools failed, or a name could be a broad group's in another code page.
 */
export function grantsBroadAccess(output: string, file: string, broad: ReadonlySet<string>): boolean {
  const granted = aclPrincipals(output, file).map(fold);
  // A name Windows cannot resolve is printed as its SID.
  if (granted.some((name) => broad.has(name) || isBroadSid(name.toUpperCase()))) return true;
  const doubtful = new Set([...broad].map(blurred).filter((name) => name.includes("\u0000")));
  if (granted.some((name) => doubtful.has(blurred(name)))) throw new Error("a group's name could not be read");
  return false;
}
