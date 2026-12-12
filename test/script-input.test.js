import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { markersFor, parseOutput, wrapScript } from "../build/protocol.js";
import { NODE_GUARD_FS, readLocalFile, RefusedFileError } from "../build/local-file.js";
import { decodeScript, readStdin } from "../build/script-input.js";
import { runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { tempDir } from "./support/tmp.mjs";

const SOURCE = "return 'Иван';";
const utf16le = (text) => Buffer.from(text, "utf16le");
const FIXTURES = {
  utf8: Buffer.from(SOURCE, "utf8"),
  "utf8-bom": Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(SOURCE, "utf8")]),
  "utf16le-bom": Buffer.concat([Buffer.from([0xff, 0xfe]), utf16le(SOURCE)]),
  "utf16le-nobom": utf16le(SOURCE),
  "utf16be-bom": Buffer.concat([Buffer.from([0xfe, 0xff]), utf16le(SOURCE).swap16()]),
};
// "return 'Иван';" in Windows-1251, as PowerShell 5.1 Set-Content writes it.
const CP1251 = Buffer.concat([Buffer.from("return '"), Buffer.from([0xc8, 0xe2, 0xe0, 0xed]), Buffer.from("';")]);

function devEnv() {
  const env = testEnv();
  writeInstance(env, "dev");
  return env;
}

const RUN = ["run", "-i", "dev", "--no-discover", "--no-history"];

test("UTF-8, UTF-8+BOM, UTF-16LE/BE+BOM and UTF-16LE without BOM decode to the same script", () => {
  for (const [name, bytes] of Object.entries(FIXTURES)) assert.equal(decodeScript(bytes), SOURCE, name);
});

test("a legacy code page input is refused with the re-save hint", async () => {
  assert.throws(
    () => decodeScript(CP1251),
    (error) => error.failure === "input" && /re-save as UTF-8/.test(error.hint),
  );
  const instance = fakeFetch({});
  const { exit, json } = await runCli(RUN, { env: devEnv(), fetchImpl: instance.fetchImpl, stdin: CP1251 });
  assert.equal(exit, 64);
  assert.equal(json.failure, "input");
  assert.match(json.hint, /re-save as UTF-8/);
  assert.deepEqual(instance.log(), []);
});

test("CRLF is normalised and a throw on line 3 reports line 3", () => {
  const script = decodeScript(Buffer.from("var a = 1;\r\nvar b = 2;\r\nthrow new Error('boom');\r\n"));
  assert.ok(!script.includes("\r"));
  const nonce = "0123456789abcdef0123456789abcdef";
  const printed = [];
  const gs = { print: (text) => printed.push(`*** Script: ${text}`) };
  // Evaluated under the file name "script", so the stack frames read "script:<line>" as on the instance.
  vm.runInNewContext(wrapScript(script, nonce), { gs }, { filename: "script" });
  assert.ok(printed.some((line) => line.includes(markersFor(nonce).error)));
  const parsed = parseOutput(printed.join("\n"), nonce);
  assert.equal(parsed.error?.message, "boom");
  assert.equal(parsed.error?.line, 3);
});

test("no file and a TTY stdin exits 64 at once instead of waiting for input", async () => {
  const neverEnds = { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) };
  let timer;
  const timeout = new Promise((resolve) => (timer = setTimeout(resolve, 1000, "timed out")));
  const result = await Promise.race([runCli(RUN, { env: devEnv(), stdin: neverEnds, stdinIsTTY: true, fetchImpl: fakeFetch({}).fetchImpl }), timeout]);
  clearTimeout(timer);
  assert.notEqual(result, "timed out");
  assert.equal(result.exit, 64);
  assert.equal(result.json.failure, "usage");
  assert.match(result.json.message, /pass a script file or pipe one/);
});

test("a piped UTF-16LE CRLF script given as - runs through main decoded", async () => {
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const stdin = Buffer.concat([Buffer.from([0xff, 0xfe]), utf16le("var n = 1;\r\nreturn 'Иван';\r\n")]);
  const { exit, json } = await runCli(["run", "-", ...RUN.slice(1)], { env: devEnv(), fetchImpl: instance.fetchImpl, stdin });
  assert.equal(exit, 0);
  assert.equal(json.result, 1);
  const posted = instance.calls[2].body.get("script");
  assert.ok(posted.includes("var n = 1;\nreturn 'Иван';\n"));
  assert.ok(!posted.includes("\r"));
});

test("stdin above 5 MB exits 64", async () => {
  const { exit, json } = await runCli(RUN, { env: devEnv(), fetchImpl: fakeFetch({}).fetchImpl, stdin: Buffer.alloc(6 * 1024 * 1024, "a") });
  assert.equal(exit, 64);
  assert.equal(json.failure, "input");
  assert.match(json.message, /larger than 5 MB/);
});

test("readStdin stops at the first chunk over the limit", async () => {
  let pulled = 0;
  async function* chunks() {
    for (;;) {
      pulled++;
      yield Buffer.alloc(4);
    }
  }
  await assert.rejects(readStdin(chunks(), 10), (error) => error.failure === "input");
  assert.equal(pulled, 3);
});

test("an empty or whitespace-only script exits 64", async () => {
  for (const stdin of ["", " \r\n\t", Buffer.from([0xef, 0xbb, 0xbf, 0x0a])]) {
    const { exit, json } = await runCli(RUN, { env: devEnv(), fetchImpl: fakeFetch({}).fetchImpl, stdin });
    assert.equal(exit, 64);
    assert.equal(json.message, "the script is empty");
  }
});

// ---------------------------------------------------------------------------------------
// The local-file guard (B-251): check, run and --file never read ai-4-snow's folders,
// credential folders or secret files, whatever the path, and print nothing of a refused file.

const SECRET = "SECRET-b251-4711";

/** Writes `text` to `file`, creating its folders; returns the path. */
function put(file, text = `var a = 1;\nSN_PASSWORD=${SECRET} !\n`) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

/** Makes a link; false where the OS does not allow it (symlinks need a privilege on Windows). */
function made(link) {
  try {
    link();
    return true;
  } catch {
    return false;
  }
}

async function refused(argv, env, reason, hint = /never reads its own folders, ~\/\.ssh, ~\/\.aws or secret files/) {
  const instance = fakeFetch({});
  const out = await runCli(argv, { env, fetchImpl: instance.fetchImpl });
  assert.equal(out.exit, 64, `${argv.join(" ")}: ${out.stdout}`);
  assert.equal(out.json.failure, "input");
  assert.match(out.json.message, reason, argv.join(" "));
  assert.match(out.json.hint, hint);
  assert.ok(!`${out.stdout}${out.stderr}`.includes(SECRET), `${argv.join(" ")}: nothing of the file is printed`);
  assert.deepEqual(instance.calls, []);
}

test("check, run and --file refuse ai-4-snow's folders, ~/.ssh, ~/.aws, AI4SNOW_* paths and secret file names", async () => {
  const home = tempDir("ai4snow-home-");
  const env = { ...devEnv(), HOME: home, USERPROFILE: home, AI4SNOW_DATA: tempDir("ai4snow-data-"), AI4SNOW_RECORD_DIR: tempDir("ai4snow-rec-") };
  const work = tempDir("ai4snow-work-");
  const script = put(path.join(work, "q.js"), "return 1;");
  const cases = [
    [path.join(env.AI4SNOW_HOME, "instances", "dev.env"), /name marks a secret file \(dev\.env\)/],
    [put(path.join(env.AI4SNOW_HOME, "notes.txt")), /in ai-4-snow's config folder/],
    [put(path.join(env.AI4SNOW_DATA, "history", "dev.jsonl")), /in ai-4-snow's data folder/],
    // The default folders stay protected while AI4SNOW_HOME points elsewhere.
    [put(path.join(home, ".config", "ai-4-snow", "instances", "old.txt")), /in ai-4-snow's (old )?config folder/],
    [put(path.join(home, ".ssh", "id_ed25519")), /in ~\/\.ssh/],
    [put(path.join(home, ".aws", "credentials")), /in ~\/\.aws/],
    [put(path.join(env.AI4SNOW_RECORD_DIR, "x.js")), /in the path set in AI4SNOW_RECORD_DIR/],
    ...[".env", ".env.local", ".envrc", "prod.env", "Server.PEM", "id.key", ".netrc", "_netrc", ".git-credentials", ".npmrc"].map((name) => [
      put(path.join(work, name)),
      /name marks a secret file/,
    ]),
  ];
  for (const [file, reason] of cases) {
    await refused(["check", file], env, reason);
    await refused(["run", script, "-i", "dev", "--file", `p=${file}`], env, reason);
  }
  await refused(["run", path.join(env.AI4SNOW_HOME, "instances", "dev.env"), "-i", "dev", "--dry-run"], env, /secret file/);
});

test("a path with a .. segment is refused as given, before it is resolved: the script of check and run, and --file (OD-37)", async () => {
  const env = devEnv();
  const work = tempDir("ai4snow-work-");
  const script = put(path.join(work, "q.js"), "return 1;");
  put(path.join(work, "sub", "x.js"), "return 2;");
  const parent = /its path has a \.\. segment/;
  const without = /name the file without \.\.: a path from the working folder down, or an absolute one/;
  for (const file of ["../q.js", "sub/../q.js", ".ai4snow/../q.js", [work, "sub", "..", "q.js"].join(path.sep), [work, "sub", ".."].join(path.sep)]) {
    await refused(["check", file], env, parent, without);
    await refused(["run", file, "-i", "dev", "--dry-run"], env, parent, without);
    await refused(["run", script, "-i", "dev", "--file", `p=${file}`], env, parent, without);
    assert.throws(
      () => readLocalFile(file, { env, platform: process.platform, cwd: path.join(work, "sub") }),
      (error) => error instanceof RefusedFileError && parent.test(error.reason),
      file,
    );
  }
  // Only a whole segment counts: dots inside a name are fine.
  const dotted = put(path.join(work, "v1..2", "..q.js"), "return 3;");
  assert.equal(readLocalFile(path.relative(work, dotted), { env, platform: process.platform, cwd: work }).bytes.toString(), "return 3;");
});

test("a file read says whether it is in the working folder's .ai4snow folder, whose lines findings may show (OD-37)", () => {
  const env = devEnv();
  const work = tempDir("ai4snow-work-");
  const read = (file, cwd = work) => readLocalFile(file, { env, platform: process.platform, cwd }).scratch;
  const own = put(path.join(work, ".ai4snow", "deep", "q.js"), "return 1;");
  assert.equal(read(".ai4snow/deep/q.js"), true, "relative to the working folder");
  assert.equal(read(own), true, "absolute");
  assert.equal(read(put(path.join(work, "q.js"), "return 1;")), false, "the working folder itself");
  assert.equal(read(own, path.join(work, ".ai4snow")), false, "another working folder's .ai4snow is not this one's");
  const other = tempDir("ai4snow-other-");
  assert.equal(read(put(path.join(other, ".ai4snow", "q.js"), "return 1;")), false, "another project's .ai4snow");
  // A case-insensitive file system (macOS, Windows) names the folder under another spelling too.
  const shouting = path.join(work, ".AI4SNOW", "deep", "q.js");
  if (existsSync(shouting)) assert.equal(read(shouting), true, "other letter case");
  // A .ai4snow folder that is a link shows nothing, even for a file reached by its own path.
  const linked = tempDir("ai4snow-linked-");
  if (made(() => symlinkSync(path.join(other, ".ai4snow"), path.join(linked, ".ai4snow"), "junction"))) {
    assert.equal(read(path.join(other, ".ai4snow", "q.js"), linked), false, "the working folder's .ai4snow is a link");
  }
});

test("links, hard links, other spellings, devices and a .ai4snow path that leaves the folder are refused too", async () => {
  const env = devEnv();
  const profile = path.join(env.AI4SNOW_HOME, "instances", "dev.env");
  const notes = put(path.join(env.AI4SNOW_HOME, "notes.txt"));
  const work = tempDir("ai4snow-work-");
  const scratch = path.join(work, ".ai4snow");
  const own = put(path.join(scratch, "q.js"), "return 1;");
  const plain = put(path.join(work, "plain.js"), "return 2;");
  for (const file of [own, plain]) assert.equal((await runCli(["check", file], { env })).exit, 0, `${file} is read`);

  const inside = /inside the \.ai4snow folder, with no links in its path/;
  // Any file with other hard links: one of its names may be a secret file's, wherever it is.
  const copy = /pass a plain copy of your own file instead/;
  if (made(() => linkSync(profile, path.join(work, "hard.js")))) {
    await refused(["check", path.join(work, "hard.js")], env, /other hard links \(2 names in all\)/, copy);
    await refused(["run", own, "-i", "dev", "--file", `p=${path.join(work, "hard.js")}`], env, /other hard links/, copy);
  }
  if (made(() => linkSync(put(path.join(work, ".env"), `KEY=${SECRET}\n`), path.join(work, "notes.js")))) {
    await refused(["check", path.join(work, "notes.js")], env, /other hard links/, copy);
  }
  if (made(() => linkSync(plain, path.join(scratch, "twin.js")))) await refused(["check", path.join(scratch, "twin.js")], env, /other hard links/, copy);
  if (made(() => symlinkSync(notes, path.join(work, "link.js")))) await refused(["check", path.join(work, "link.js")], env, /in ai-4-snow's config folder/);
  if (made(() => symlinkSync(profile, path.join(scratch, "p.js")))) await refused(["check", path.join(scratch, "p.js")], env, /secret file \(dev\.env\)/);
  if (made(() => symlinkSync(plain, path.join(scratch, "out.js"))))
    await refused(["check", path.join(scratch, "out.js")], env, /leaves the \.ai4snow folder/, inside);
  const other = tempDir("ai4snow-other-");
  if (made(() => symlinkSync(scratch, path.join(other, ".ai4snow"), "junction"))) {
    await refused(["check", path.join(other, ".ai4snow", "q.js")], env, /the \.ai4snow folder is a link/, inside);
  }
  // A case-insensitive file system (macOS, Windows) opens the folder under another spelling.
  const shouting = path.join(path.dirname(env.AI4SNOW_HOME), path.basename(env.AI4SNOW_HOME).toUpperCase(), "notes.txt");
  if (existsSync(shouting)) await refused(["check", shouting], env, /in ai-4-snow's config folder/);
  if (process.platform !== "win32") await refused(["check", "/dev/null"], env, /not a regular file/, /or - to read the script from stdin/);
  // A pipe is refused without waiting for a writer.
  const fifo = path.join(work, "pipe.js");
  if (process.platform !== "win32" && made(() => execFileSync("mkfifo", [fifo]))) await refused(["check", fifo], env, /not a regular file/, /stdin/);
});

test(
  "a file swapped for a link, a hard link or a pipe after its path was resolved is never read",
  { skip: process.platform === "win32" ? "symlinks and pipes" : false },
  () => {
    const env = devEnv();
    const profile = path.join(env.AI4SNOW_HOME, "instances", "dev.env");
    const target = put(path.join(tempDir("ai4snow-race-"), "q.js"), "return 1;");
    const real = realpathSync.native(target);
    const swaps = {
      link: () => symlinkSync(profile, target),
      "hard link": () => linkSync(profile, target),
      pipe: () => execFileSync("mkfifo", [target]),
    };
    for (const [name, swap] of Object.entries(swaps)) {
      put(target, "return 1;");
      let swapped = false;
      // The swap lands between the guard's realpath and its open, as a racing process would.
      const racing = {
        ...NODE_GUARD_FS,
        realpath: (file) => {
          const resolved = NODE_GUARD_FS.realpath(file);
          if (!swapped && resolved === real) {
            swapped = true;
            rmSync(target);
            swap();
          }
          return resolved;
        },
      };
      try {
        assert.throws(() => readLocalFile(target, { env, platform: process.platform, fs: racing }), RefusedFileError, name);
        assert.ok(swapped, name);
      } finally {
        rmSync(target, { force: true });
      }
    }
  },
);

test(
  "a link made to the opened file after the open is counted: a folder swapped back with a hard link in place is refused",
  { skip: process.platform === "win32" ? "symlinks" : false },
  () => {
    const home = tempDir("ai4snow-home-");
    const env = { ...devEnv(), HOME: home, USERPROFILE: home };
    const key = put(path.join(home, ".ssh", "id_test"), `${SECRET}\n`);
    const target = put(path.join(tempDir("ai4snow-race-"), "sub", "id_test"), "return 1;");
    const real = realpathSync.native(target);
    const sub = path.dirname(target);
    let step = 0;
    // A racer swaps the folder for a link to ~/.ssh before the open, then puts it back with a hard
    // link to the key in place before the path is checked again.
    const racing = {
      ...NODE_GUARD_FS,
      realpath: (file) => {
        const resolved = NODE_GUARD_FS.realpath(file);
        if (step === 0 && resolved === real) {
          step = 1;
          renameSync(sub, `${sub}.away`);
          symlinkSync(path.join(home, ".ssh"), sub);
        }
        return resolved;
      },
      fstat: (fd) => {
        const stat = NODE_GUARD_FS.fstat(fd);
        if (step === 1) {
          step = 2;
          rmSync(sub);
          mkdirSync(sub);
          linkSync(key, path.join(sub, "id_test"));
        }
        return stat;
      },
    };
    assert.throws(() => readLocalFile(target, { env, platform: process.platform, fs: racing }), /other hard links/);
    assert.equal(step, 2, "both swaps happened");
  },
);

test(
  "a file replaced by another after the open is never read: the path must still name the opened file",
  { skip: process.platform === "win32" ? "an open file cannot be replaced" : false },
  () => {
    const dir = tempDir("ai4snow-race-");
    const target = put(path.join(dir, "q.js"), "return 1;");
    const other = put(path.join(dir, "other.js"), "return 2;");
    let swapped = false;
    const racing = {
      ...NODE_GUARD_FS,
      fstat: (fd) => {
        const stat = NODE_GUARD_FS.fstat(fd);
        if (!swapped) {
          swapped = true;
          renameSync(other, target);
        }
        return stat;
      },
    };
    assert.throws(() => readLocalFile(target, { env: devEnv(), platform: process.platform, fs: racing }), /changed while it was checked/);
    assert.ok(swapped);
  },
);

test("a path whose last name is a link at both opens and a plain file at the re-check is refused: the path's own stat must be the opened file", () => {
  // As on Windows, where the open follows a link in the last name: a racer points it at a key for
  // both opens and puts a plain file there for the path's own stat and its realpath.
  const home = tempDir("ai4snow-home-");
  const env = { ...devEnv(), HOME: home, USERPROFILE: home };
  const key = put(path.join(home, ".ssh", "id_test"), `${SECRET}\n`);
  const target = put(path.join(tempDir("ai4snow-race-"), "q.js"), "return 1;");
  const real = realpathSync.native(target);
  const toggling = { ...NODE_GUARD_FS, open: (file, flags) => NODE_GUARD_FS.open(file === real ? key : file, flags) };
  assert.throws(() => readLocalFile(target, { env, platform: process.platform, fs: toggling }), /changed while it was checked/);
});

/** A copy of `stat` that reports `dev` as its device. */
const withDevice = (stat, dev) => Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { dev });

test("the path's own stat must show the opened file's device where a stat by path reports it, and its inode always", () => {
  const env = devEnv();
  const target = put(path.join(tempDir("ai4snow-device-"), "q.js"), "return 1;");
  const real = realpathSync.native(target);
  const fd = NODE_GUARD_FS.open(real, 0);
  const volume = NODE_GUARD_FS.fstat(fd).dev;
  NODE_GUARD_FS.close(fd);
  const read = (dev, pathDevice) =>
    readLocalFile(target, {
      env,
      platform: process.platform,
      fs: { ...NODE_GUARD_FS, pathDevice, lstat: (file) => (file === real ? withDevice(NODE_GUARD_FS.lstat(file), dev) : NODE_GUARD_FS.lstat(file)) },
    }).bytes.toString();
  assert.equal(read(volume | (0x5a5an << 32n), true), "return 1;", "a 64-bit volume serial whose low half is the descriptor's");
  assert.throws(() => read(volume ^ 1n, true), /changed while it was checked/, "a file with the same inode on another volume");
  // Windows before libuv 1.51: a stat by path has no usable device, and the inode decides.
  assert.equal(read(0n, false), "return 1;");
});

test("a short name the native resolver lengthens is the same folder, and a path's stat need not report the descriptor's device", () => {
  // As on a Windows runner with Node 22.13: TEMP and the home are reached through 8.3 names
  // (C:\Users\RUNNER~1) that GetFinalPathNameByHandle lengthens, and libuv before 1.51 reports the
  // upper half of a file's 128-bit id (0 on NTFS) as the device of a stat by path. Short names
  // cannot be made on macOS or Linux, so a stand-in for the file system plays them.
  const base = tempDir("ai4snow-8dot3-");
  const long = path.join(base, "runneradmin");
  const short = path.join(base, "RUNNER~1");
  const lengthen = (file) => (file === short || file.startsWith(`${short}${path.sep}`) ? `${long}${file.slice(short.length)}` : file);
  const byPath = (stat) => withDevice(stat, 0n);
  const windowsLike = {
    ...NODE_GUARD_FS,
    pathDevice: false,
    realpath: (file) => NODE_GUARD_FS.realpath(lengthen(file)),
    stat: (file) => byPath(NODE_GUARD_FS.stat(lengthen(file))),
    lstat: (file) => byPath(NODE_GUARD_FS.lstat(lengthen(file))),
    open: (file, flags) => NODE_GUARD_FS.open(lengthen(file), flags),
    readdir: (dir) => NODE_GUARD_FS.readdir(lengthen(dir)),
  };
  const options = { env: { AI4SNOW_HOME: path.join(short, "a4s"), HOME: short, USERPROFILE: short }, platform: process.platform, fs: windowsLike };
  const script = put(path.join(long, "AppData", "Local", "Temp", "work", "q.js"), "return 1;");
  for (const file of [script, path.join(short, "AppData", "Local", "Temp", "work", "q.js")]) {
    assert.equal(readLocalFile(file, options).bytes.toString(), "return 1;", file);
  }
  const key = put(path.join(long, ".ssh", "id_test"), `${SECRET}\n`);
  const notes = put(path.join(long, "a4s", "notes.txt"));
  for (const [file, reason] of [
    [key, /in ~\/\.ssh/],
    [path.join(short, ".ssh", "id_test"), /in ~\/\.ssh/],
    [notes, /in ai-4-snow's config folder/],
    [path.join(short, "a4s", "notes.txt"), /in ai-4-snow's config folder/],
  ]) {
    assert.throws(
      () => readLocalFile(file, options),
      (error) => error instanceof RefusedFileError && reason.test(error.reason),
      file,
    );
  }
});
