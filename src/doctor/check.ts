// What the checks of `doctor` share: the shape of a finding and of the output, and how a check meets a file it cannot read.

import { accessSync, constants, opendirSync, realpathSync, statSync, type Stats } from "node:fs";
import path from "node:path";
import type { AclReader } from "../acl.js";
import { instancesDir, type Env, type InstanceProfile, type ProfileWrites } from "../config.js";
import type { AuthorisationView } from "../mandate.js";
import type { PolicyRecord } from "../knowledge/identity.js";
import type { IoDetail } from "../output.js";
import type { DataClass, EnvironmentRole } from "../policy.js";
import type { ProductionView } from "../production-view.js";
import type { ProbeResult } from "../runner.js";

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
  /** The class and role in force of the profile a profile check is about (B-271). */
  dataClass?: DataClass;
  role?: EnvironmentRole;
  /** What that profile's instance says of being production, as last read (FIX-158). */
  production?: ProductionView;
  /** That profile's authorisation record (B-230); absent when it has none and its class needs none. */
  authorisation?: AuthorisationView;
  /** The profile's SN_WRITES, on its profile check (B-966); absent when it has none. */
  writes?: ProfileWrites;
  /** On a policy check: the instance policy as a run last read it, and whether it lists the local approval key, where that is known (B-966). */
  policy?: Omit<PolicyRecord, "key"> & { keyListed?: boolean };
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
  /** The approval key's folder (CliDeps.approvalKeyDir, tests only); absent: its pinned OS default (B-913). */
  approvalKeyDir?: string;
  /** Node's own command line (`process.execArgv`), judged with NODE_OPTIONS (FIX-017); absent: none. */
  execArgv?: readonly string[];
  /**
   * `--online`: signs in to the profile. The CLI applies the protected confirmation first; a
   * refusal is thrown and becomes the usual exit-3 envelope.
   */
  probe?: (profile: InstanceProfile) => Promise<ProbeResult | DoctorProbeStop>;
}

export const ok = (check: string, detail: string, extra: Partial<DoctorCheck> = {}): DoctorCheck => ({ check, status: "ok", detail, ...extra });
export const warn = (check: string, detail: string, hint: string, extra: Partial<DoctorCheck> = {}): DoctorCheck => ({
  check,
  status: "warn",
  detail,
  hint,
  ...extra,
});
export const fail = (check: string, detail: string, hint: string, extra: Partial<DoctorCheck> = {}): DoctorCheck => ({
  check,
  status: "fail",
  detail,
  hint,
  ...extra,
});

const RANK: Record<CheckStatus, number> = { ok: 0, warn: 1, fail: 2 };
export const worst = (statuses: CheckStatus[]): CheckStatus => statuses.reduce<CheckStatus>((a, b) => (RANK[b] > RANK[a] ? b : a), "ok");

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The code of an error that a system call gave (EACCES, EISDIR, …); undefined for an error of ours or a fault in the code. */
export function fileErrorCode(error: unknown): string | undefined {
  const { code, syscall } = (error ?? {}) as NodeJS.ErrnoException;
  return typeof syscall === "string" && typeof code === "string" ? code : undefined;
}

/** What `file` is, or undefined when nothing is there; throws when that cannot be told (EACCES, ELOOP, …), which `existsSync` takes for "nothing". */
export function entryAt(file: string): Stats | undefined {
  try {
    return statSync(file);
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(fileErrorCode(error) ?? "")) return undefined;
    throw error;
  }
}

/** Why the names and files in the folder `dir` cannot be read, as an error code (ENOTDIR: it is no folder); undefined when they can, or when nothing is there. */
export function unreadableFolder(dir: string): string | undefined {
  try {
    const entry = entryAt(dir);
    if (!entry) return undefined;
    if (!entry.isDirectory()) return "ENOTDIR";
    accessSync(dir, constants.X_OK);
    opendirSync(dir).closeSync();
    return undefined;
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === undefined) throw error;
    return code;
  }
}

/** "<what> cannot be read (EACCES)" for a file-system error; any other error is a fault of ai-4-snow and is thrown again. */
export function unreadable(what: string, error: unknown): string {
  const code = fileErrorCode(error);
  if (code === undefined) throw error;
  return `${what} cannot be read (${code})`;
}

export const ACCESS_HINT = "give your account read access to it (its owner and permissions), or repair or remove what is there";

/** FIX-018: a check that meets a file-system error fails with its code, and the other checks still run. */
export function guarded(check: string, run: () => DoctorCheck | DoctorCheck[]): DoctorCheck[] {
  try {
    return [run()].flat();
  } catch (error) {
    return [fail(check, unreadable((error as NodeJS.ErrnoException).path ?? "a file or folder", error), ACCESS_HINT)];
  }
}

/** `file` without links and in the letter case on disk, as far as it exists; what does not exist yet is kept as written. */
export function realPath(file: string): string {
  for (let at = file; ; at = path.dirname(at)) {
    try {
      return path.join(realpathSync.native(at), path.relative(at, file));
    } catch {
      if (path.dirname(at) === at) return file;
    }
  }
}

/** True when `child` is `parent` or inside it, as written or behind links; a relative path counts from the working folder. */
export function inside(child: string, parent: string, platform: NodeJS.Platform, cwd: string): boolean {
  const p = platform === "win32" ? path.win32 : path.posix;
  const within = (from: string, to: string): boolean => {
    const rel = p.relative(from, to);
    return rel !== ".." && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel);
  };
  const [from, to] = [p.resolve(cwd, parent), p.resolve(cwd, child)];
  return within(from, to) || (platform === process.platform && within(realPath(from), realPath(to)));
}

/** Why the profiles cannot be listed or opened at all, for each check that would otherwise say there are none. */
export function unreadableInstances(env: Env): string | undefined {
  const dir = instancesDir(env);
  const code = unreadableFolder(dir);
  return code && `the instances folder ${dir} cannot be read (${code})`;
}
