// doctor's shadowing check: which program the name ai-4-snow starts.

import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Env } from "../config.js";
import { ok, warn, fail, realPath, type DoctorCheck } from "./check.js";

/** What cmd.exe runs without its extension when PATHEXT is not set. */
const CMD_EXTENSIONS = ".com;.exe;.bat;.cmd;.vbs;.vbe;.js;.jse;.wsf;.wsh;.msc";

/** This program, which the installed `ai-4-snow` links to on POSIX (npm writes shims on Windows). */
const PROGRAM = fileURLToPath(new URL("../bin.js", import.meta.url));

/** Whether a shell would run `file`: a file, on POSIX one that this account may execute. One that cannot be looked at does not run either. */
function runnable(file: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (platform !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * A program of the same name in the working folder that a shell runs instead of the CLI
 * (SEC-R-10): for cmd.exe one with an extension it runs, since it looks there before PATH (unless
 * NoDefaultCurrentDirectoryInExePath is set); for any other shell one that PATH leads to first.
 */
export function shadowingCheck(env: Env, platform: NodeJS.Platform, cwd: string): DoctorCheck {
  const windows = platform === "win32";
  const p = windows ? path.win32 : path.posix;
  const pathValue = env.PATH ?? env.Path;
  // An empty entry is the working folder on POSIX, and nothing on Windows.
  const entries = pathValue === undefined ? [] : pathValue.split(windows ? ";" : ":").filter((entry) => entry !== "" || !windows);
  const relative = entries.filter((entry) => !p.isAbsolute(entry));
  const extensions = (env.PATHEXT || CMD_EXTENSIONS)
    .split(";")
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => /^\.[a-z0-9_]+$/.test(ext));
  const named = (list: string[]): string[] => list.map((ext) => `ai-4-snow${ext}`);
  // What PowerShell and Git Bash run, too.
  const throughPath = named(windows ? [...extensions, "", ".ps1"] : [""]);
  const here = (dir: string): boolean => dir === p.resolve(cwd) || (platform === process.platform && realPath(dir) === realPath(cwd));
  const first = entries.map((entry) => p.resolve(cwd, entry)).find((dir) => here(dir) || throughPath.some((name) => runnable(path.join(dir, name), platform)));
  const names = [
    ...(windows && env.NoDefaultCurrentDirectoryInExePath === undefined ? named(extensions) : []),
    ...(first !== undefined && here(first) ? throughPath : []),
  ];
  // The installed program, run from the folder it is linked in, is no shadow of itself.
  const found = [...new Set(names)].filter((name) => runnable(path.join(cwd, name), platform) && realPath(path.join(cwd, name)) !== realPath(PROGRAM));
  if (found.length) {
    return fail(
      "shadowing",
      `the working folder has ${found.join(", ")}, which runs instead of the installed ai-4-snow`,
      "do not run ai-4-snow from this folder, or call the CLI by its full path; remove the file only if it is not the installed program",
    );
  }
  if (relative.length)
    return warn(
      "shadowing",
      "PATH has relative entries, so a program in the working folder can run instead of the installed one",
      'remove the relative entries ("." or empty) from PATH',
    );
  return ok("shadowing", "no other program named ai-4-snow in the working folder");
}
