// Who can read a file on Windows (B-104, FIX-016). `icacls <file>` prints account names in the
// language of Windows ("Jeder", "VORDEFINIERT\Benutzer"), so its output is not read. `icacls
// <file> /save` writes the same list in SDDL, which names every account by its SID or by a fixed
// two-letter alias, the same on every Windows. It finds broad groups, not another single account
// or a narrower group that was granted access.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** The text `icacls <file> /save` writes: the file's name, then its access list in SDDL (injectable for tests). */
export type AclReader = (file: string) => string;

/**
 * How icacls saves the access list of `file` to `out`: by its full path, so that a program of that
 * name in the working folder or on PATH never runs, and silently, since its messages are in the
 * console's code page.
 */
export function icaclsSave(file: string, out: string, systemRoot: string = process.env.SystemRoot || "C:\\Windows") {
  return {
    command: path.win32.join(systemRoot, "System32", "icacls.exe"),
    args: [file, "/save", out, "/q"],
    options: { stdio: "ignore", windowsHide: true, timeout: 5_000 },
  } as const;
}

export const systemAclReader: AclReader = (file) => {
  const folder = mkdtempSync(path.join(tmpdir(), "ai4snow-acl-"));
  try {
    const out = path.join(folder, "acl");
    const { command, args, options } = icaclsSave(file, out);
    execFileSync(command, args, options);
    return readFileSync(out, "utf16le");
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
};

/** The groups that every account of the machine or the domain is in, or that anyone can sign in as: SDDL alias (when it has one) and SID. */
const BROAD: ReadonlySet<string> = new Set([
  ...["WD", "S-1-1-0"], // Everyone
  ...["S-1-2-0", "S-1-2-1"], // LOCAL, CONSOLE LOGON
  ...["NU", "S-1-5-2"], // NETWORK
  ...["IU", "S-1-5-4"], // INTERACTIVE
  ...["AN", "S-1-5-7"], // ANONYMOUS LOGON
  ...["AU", "S-1-5-11"], // Authenticated Users
  "S-1-5-14", // REMOTE INTERACTIVE LOGON
  "S-1-5-15", // This Organization
  "S-1-5-113", // Local account
  "S-1-18-1", // Authentication authority asserted identity: every domain sign-in
  ...["BU", "S-1-5-32-545"], // Users
  ...["BG", "S-1-5-32-546"], // Guests
  ...["RU", "S-1-5-32-554"], // Pre-Windows 2000 Compatible Access
  ...["DU", "DG"], // Domain Users, Domain Guests
]);
/** Domain Users and Domain Guests by SID, of any domain. */
const BROAD_DOMAIN_SID = /^S-1-5-21-\d+-\d+-\d+-51[34]$/;

/** One entry: type; flags; rights; object; inherited object; account. A condition may follow the account. */
const ENTRY = /\(([A-Z]+);([^;()]*);([^;()]*);([^;()]*);([^;()]*);([^;()]+)/g;
/** The entry types that deny. */
const DENIES: ReadonlySet<string> = new Set(["D", "OD", "XD"]);

/**
 * Whether the access list in `saved` (see AclReader) grants a broad group anything. A file without
 * a list is open to everyone. Throws when the text holds no list, one without an entry, or one with
 * an entry it cannot read.
 */
export function grantsBroadAccess(saved: string): boolean {
  const list = /^D:(.*)$/m.exec(saved)?.[1];
  if (list === undefined) throw new Error("no access list");
  if (list.includes("NO_ACCESS_CONTROL")) return true;
  const entries = [...list.matchAll(ENTRY)];
  // Every entry opens a bracket at the start of the list, after its flags or after another entry.
  if (!entries.length || entries.length < (list.match(/(?:^[A-Z]*|\))\(/g) ?? []).length) throw new Error("an access list that is not understood");
  return entries.some(([, type, , , , , account]) => !DENIES.has(type!) && (BROAD.has(account!) || BROAD_DOMAIN_SID.test(account!)));
}
