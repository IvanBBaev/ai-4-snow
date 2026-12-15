import { test } from "node:test";
import assert from "node:assert/strict";
import * as realFs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../../build/fs/atomic.js";
import { appendLine } from "../../build/fs/append.js";
import { mkdirPrivate } from "../../build/fs/dirs.js";
import { LocalIoError } from "../../build/fs/errors.js";
import { retryFs } from "../../build/fs/retry.js";
import { nodeFs } from "../../build/fs/ops.js";
import { tempDir } from "../support/tmp.mjs";

const posix = process.platform !== "win32";
const fail = (code) => Object.assign(new Error(`${code} at /secret/abs/path`), { code });

/** node:fs with faults: `faults[name](...args)` runs first and may throw or return a replacement. */
function faulty(faults, calls = []) {
  const fs = { ...nodeFs };
  for (const name of Object.keys(faults)) {
    fs[name] = (...args) => {
      calls.push(name);
      return faults[name](args, () => nodeFs[name](...args));
    };
  }
  return fs;
}
const listing = (dir) => realFs.readdirSync(dir).sort();

test("writeFileAtomic writes 0600 through a temp file and leaves only the target", () => {
  const dir = tempDir("ai4snow-fs-");
  const file = path.join(dir, "state.json");
  writeFileAtomic(file, "one", { root: dir });
  writeFileAtomic(file, new Uint8Array([50, 51]), { root: dir });
  assert.equal(realFs.readFileSync(file, "utf8"), "23");
  assert.deepEqual(listing(dir), ["state.json"]);
  if (posix) assert.equal(realFs.statSync(file).mode & 0o777, 0o600);
});

test("writeFileAtomic drops group and other bits of a wider mode", { skip: !posix }, () => {
  const dir = tempDir("ai4snow-fs-");
  const file = path.join(dir, "f");
  writeFileAtomic(file, "x", { mode: 0o666 });
  assert.equal(realFs.statSync(file).mode & 0o777, 0o600);
});

for (const code of ["EPERM", "EBUSY", "ENOSPC"]) {
  test(`writeFileAtomic: a rename failing with ${code} leaves no temp file and the old file intact`, () => {
    const dir = tempDir("ai4snow-fs-");
    const file = path.join(dir, "sub", "state.json");
    mkdirPrivate(path.dirname(file));
    writeFileAtomic(file, "old");
    const fs = faulty({
      renameSync: () => {
        throw fail(code);
      },
    });
    assert.throws(
      () => writeFileAtomic(file, "new", { fs, root: dir }),
      (error) => {
        assert.ok(error instanceof LocalIoError);
        assert.equal(error.code, code);
        assert.equal(error.path, "sub/state.json");
        assert.equal(error.retryable, code !== "ENOSPC");
        assert.ok(!error.message.includes("secret") && !error.message.includes(dir));
        return true;
      },
    );
    assert.equal(realFs.readFileSync(file, "utf8"), "old");
    assert.deepEqual(listing(path.dirname(file)), ["state.json"]);
  });
}

test("writeFileAtomic retries the rename on Windows and gives up after the budget", () => {
  const dir = tempDir("ai4snow-fs-");
  const file = path.join(dir, "f");
  let failures = 2;
  const sleeps = [];
  const fs = faulty({
    renameSync: (_args, real) => {
      if (failures-- > 0) throw fail("EBUSY");
      return real();
    },
  });
  writeFileAtomic(file, "ok", { fs, platform: "win32", sleep: (ms) => sleeps.push(ms) });
  assert.deepEqual(sleeps, [50, 100]);
  assert.equal(realFs.readFileSync(file, "utf8"), "ok");

  const stuck = faulty({
    renameSync: () => {
      throw fail("EPERM");
    },
  });
  assert.throws(() => writeFileAtomic(file, "no", { fs: stuck, platform: "win32", sleep: () => {} }), { code: "EPERM", retryable: true });
  assert.equal(realFs.readFileSync(file, "utf8"), "ok");
  assert.deepEqual(listing(dir), ["f"]);
});

test("writeFileAtomic: ENOSPC or a torn write at byte n removes the temp file", () => {
  const dir = tempDir("ai4snow-fs-");
  const file = path.join(dir, "f");
  writeFileAtomic(file, "old");
  const torn = faulty({
    writeSync: ([fd, buf, off], _real) => {
      nodeFs.writeSync(fd, buf, off, 3);
      throw fail("ENOSPC");
    },
  });
  assert.throws(() => writeFileAtomic(file, "0123456789", { fs: torn }), { code: "ENOSPC", retryable: false });
  assert.equal(realFs.readFileSync(file, "utf8"), "old");
  assert.deepEqual(listing(dir), ["f"]);
});

test("writeFileAtomic continues after a short write", () => {
  const dir = tempDir("ai4snow-fs-");
  const file = path.join(dir, "f");
  const fs = faulty({ writeSync: ([fd, buf, off, len], _real) => nodeFs.writeSync(fd, buf, off, Math.min(len, 3)) });
  writeFileAtomic(file, "0123456789", { fs });
  assert.equal(realFs.readFileSync(file, "utf8"), "0123456789");
});

test("writeFileAtomic fsyncs the file before the rename and the folder after", { skip: !posix }, () => {
  const dir = tempDir("ai4snow-fs-");
  const calls = [];
  const fs = faulty(
    {
      fsyncSync: (_args, real) => (calls.push("fsync"), real()),
      renameSync: (_a, real) => (calls.push("rename"), real()),
    },
    [],
  );
  writeFileAtomic(path.join(dir, "f"), "x", { fs });
  assert.deepEqual(calls, ["fsync", "rename", "fsync"]);
});

test("writeFileAtomic refuses a link or a folder at the target and never writes through it", { skip: !posix }, () => {
  const dir = tempDir("ai4snow-fs-");
  const secret = path.join(dir, "secret");
  realFs.writeFileSync(secret, "keep");
  const link = path.join(dir, "link");
  realFs.symlinkSync(secret, link);
  assert.throws(() => writeFileAtomic(link, "x", { root: dir }), { code: "ELOOP", path: "link" });
  assert.equal(realFs.readFileSync(secret, "utf8"), "keep");
  assert.equal(realFs.lstatSync(link).isSymbolicLink(), true);
  realFs.mkdirSync(path.join(dir, "d"));
  assert.throws(() => writeFileAtomic(path.join(dir, "d"), "x"), { code: "EISDIR" });
  assert.deepEqual(listing(dir), ["d", "link", "secret"]);
});

test("writeFileAtomic never writes through a planted link at the temp name", { skip: !posix }, () => {
  const dir = tempDir("ai4snow-fs-");
  const secret = path.join(dir, "secret");
  realFs.writeFileSync(secret, "keep");
  realFs.symlinkSync(secret, path.join(dir, ".f.fixed.tmp"));
  assert.throws(() => writeFileAtomic(path.join(dir, "f"), "x", { randomName: () => "fixed" }), { code: "EEXIST" });
  assert.equal(realFs.readFileSync(secret, "utf8"), "keep");
});

test("appendLine appends durable lines, 0600, and fsyncs the folder only on creation", () => {
  const dir = tempDir("ai4snow-fs-");
  const file = path.join(dir, "journal");
  const calls = [];
  const fs = faulty({ fsyncSync: (_a, real) => (calls.push("fsync"), real()) });
  assert.equal(appendLine(file, "one", { fs, platform: "linux" }), true);
  assert.equal(appendLine(file, "two", { fs, platform: "linux" }), false);
  assert.equal(realFs.readFileSync(file, "utf8"), "one\ntwo\n");
  assert.deepEqual(calls, ["fsync", "fsync", "fsync"]);
  if (posix) assert.equal(realFs.statSync(file).mode & 0o777, 0o600);
});

test("appendLine: an injected failure is a LocalIoError with a relative path", () => {
  const dir = tempDir("ai4snow-fs-");
  const file = path.join(dir, "h", "journal");
  mkdirPrivate(path.dirname(file));
  for (const [name, code] of [
    ["writeSync", "ENOSPC"],
    ["fsyncSync", "EIO"],
    ["openSync", "EPERM"],
  ]) {
    const fs = faulty({
      [name]: () => {
        throw fail(code);
      },
    });
    assert.throws(
      () => appendLine(file, "x", { fs, root: dir }),
      (error) => error instanceof LocalIoError && error.code === code && error.path === "h/journal" && !error.message.includes(dir),
    );
  }
});

test("appendLine rejects a line with a newline and a file that is a link", { skip: !posix }, () => {
  const dir = tempDir("ai4snow-fs-");
  assert.throws(() => appendLine(path.join(dir, "j"), "a\nb"), { code: "EINVAL", retryable: false });
  const secret = path.join(dir, "secret");
  realFs.writeFileSync(secret, "keep");
  realFs.symlinkSync(secret, path.join(dir, "link"));
  assert.throws(() => appendLine(path.join(dir, "link"), "x", { root: dir }), LocalIoError);
  assert.equal(realFs.readFileSync(secret, "utf8"), "keep");
});

test("appendLine: a torn write at byte n is reported, not hidden", () => {
  const dir = tempDir("ai4snow-fs-");
  const file = path.join(dir, "j");
  let first = true;
  const fs = faulty({
    writeSync: ([fd, buf, off, len], _real) => {
      if (!first) throw fail("ENOSPC");
      first = false;
      return nodeFs.writeSync(fd, buf, off, Math.min(len, 2));
    },
  });
  assert.throws(() => appendLine(file, "abcdef", { fs }), { code: "ENOSPC" });
});

test("mkdirPrivate creates every missing folder 0700 and leaves existing ones alone", { skip: !posix }, () => {
  const dir = tempDir("ai4snow-fs-");
  const deep = path.join(dir, "a", "b", "c");
  assert.deepEqual(mkdirPrivate(deep), [path.join(dir, "a"), path.join(dir, "a", "b"), deep]);
  for (const p of [path.join(dir, "a"), path.join(dir, "a", "b"), deep]) assert.equal(realFs.statSync(p).mode & 0o777, 0o700);
  assert.deepEqual(mkdirPrivate(deep), []);
});

test("mkdirPrivate refuses a link or a file at the folder's name, and reports a failure typed", { skip: !posix }, () => {
  const dir = tempDir("ai4snow-fs-");
  realFs.mkdirSync(path.join(dir, "real"));
  realFs.symlinkSync(path.join(dir, "real"), path.join(dir, "link"));
  realFs.writeFileSync(path.join(dir, "file"), "");
  assert.throws(() => mkdirPrivate(path.join(dir, "link"), { root: dir }), { code: "ELOOP", path: "link" });
  assert.throws(() => mkdirPrivate(path.join(dir, "file"), { root: dir }), { code: "ENOTDIR" });
  const fs = faulty({
    mkdirSync: () => {
      throw fail("EACCES");
    },
  });
  assert.throws(() => mkdirPrivate(path.join(dir, "new"), { fs, root: dir }), { code: "EACCES", path: "new", retryable: true });
});

test("retryFs runs once off Windows and retries only transient codes on it", () => {
  let n = 0;
  assert.throws(() =>
    retryFs(
      () => (
        n++,
        (() => {
          throw fail("EBUSY");
        })()
      ),
      { platform: "linux" },
    ),
  );
  assert.equal(n, 1);
  n = 0;
  assert.throws(
    () =>
      retryFs(
        () => {
          n++;
          throw fail("ENOENT");
        },
        { platform: "win32", sleep: () => {} },
      ),
    { code: "ENOENT" },
  );
  assert.equal(n, 1);
});

test("no module outside src/fs imports it yet but the lock, and nothing imports its retryFs before B-987", () => {
  const walk = (d) =>
    realFs
      .readdirSync(d, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? (e.name === "fs" && d.endsWith("src") ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
  // B-022's lock throws LocalIoError and opens its files with ops.ts's NOFOLLOW; its own retryFs stays until B-987 moves it.
  const lock = path.resolve("src", "lock.ts");
  // B-025's keys.ts and FIX-131's history-clean.ts are new modules, written on src/fs/ from the start: B-987 moves the older writers.
  const born = new Set(["keys.ts", "history-clean.ts"].map((name) => path.resolve("src", name)));
  for (const f of walk(path.resolve("src")).filter((f) => f.endsWith(".ts") && !born.has(f)))
    assert.doesNotMatch(
      realFs.readFileSync(f, "utf8"),
      f === lock ? /from "\.\/fs\/(atomic|append|dirs|retry)\.js"/ : /from "(\.\.?\/)+fs\/(atomic|append|dirs|retry|errors|ops)\.js"/,
      f,
    );
});
