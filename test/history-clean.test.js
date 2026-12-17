// FIX-131: the sweep also cleans the lines an older CLI appends after the marker of the current scrub, and
// reads only what was added since a file was last found clean. Offline: isolated data folders.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { appendHistory, historyFile, historyFirstLineReads, purgeHistory, readHistory } from "../build/history.js";
import { cleanNoteFile } from "../build/history-clean.js";
import { MASK_VERSION } from "../build/mask/index.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { tempDir } from "./support/tmp.mjs";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const CANARY = "canary-value-131";
const SCRIPT = "return 2;";
const PLAIN = [sha256(SCRIPT), sha256("input"), sha256("a,b\n1,2\n"), sha256(CANARY)];
const MARKER = JSON.stringify({ v: 3, kind: "scrubbed", at: "2026-01-01T00:00:00.000Z", scrub: 3, mask: MASK_VERSION });
const AT = "2026-01-03T00:00:00.000Z";

const started = (id, extra = {}) => ({
  v: 2,
  kind: "started",
  id,
  at: AT,
  command: "run",
  instance: "dev",
  host: "dev1.service-now.com",
  user: "admin",
  cliVersion: "0",
  flags: {},
  reason: null,
  ticket: null,
  ...extra,
});
const finished = (id, result, v = 2) => ({ v, kind: "finished", id, at: AT, outcome: { ok: true, ran: "yes" }, result, durationMs: 3 });
const hmac = `0123abcd:${"ab".repeat(32)}`;

/** A file's state as the sweep reads it, from an open file: on Windows, libuv before 1.51 can name another device for a path. */
function openStat(file) {
  const fd = nodeFs.openSync(file, "r");
  try {
    return nodeFs.fstatSync(fd, { bigint: true });
  } finally {
    nodeFs.closeSync(fd);
  }
}

/** The lines of one run as each older build wrote them, and whether the scrub has to change them. */
const WRITERS = {
  0.1: [{ at: AT, options: { scope: "global" }, script: SCRIPT, result: { ok: true, result: [CANARY], logs: [CANARY] } }],
  "B-211, which kept results": [
    started("b211", { script: SCRIPT, scriptSha256: sha256(SCRIPT) }),
    finished("b211", { returned: true, shape: { [CANARY]: "string" }, bytes: 20, sha256: sha256(CANARY), value: { [CANARY]: CANARY } }),
  ],
  "B-252": [
    started("b252", { script: SCRIPT, scriptSha256: sha256(SCRIPT) }),
    finished("b252", { returned: true, shape: "string", bytes: 20, hmac: "cd".repeat(32) }),
  ],
  "B-017": [
    started("b017", {
      script: SCRIPT,
      scriptSha256: sha256(SCRIPT),
      inputHash: sha256("input"),
      flags: { files: [{ name: "rows", bytes: 8, sha256: sha256("a,b\n1,2\n") }] },
    }),
    {
      v: 2,
      kind: "blocked",
      id: "b017b",
      at: AT,
      command: "run",
      instance: "dev",
      decision: "blocked",
      failure: "blocked",
      message: "m",
      flags: {},
      scriptSha256: sha256(SCRIPT),
    },
  ],
};
/** An older build of B-239 writes lines this scrub changes nothing of. */
const B239 = [
  started("b239", { v: 3, script: SCRIPT, scriptHmac: hmac, inputHmac: hmac }),
  finished("b239", { returned: true, shape: "number", bytes: 1, hmac }, 3),
];
const text = (lines) => lines.map((line) => `${JSON.stringify(line)}\n`).join("");

function journal(content) {
  const home = tempDir("ai4snow-hclean-");
  const file = historyFile("dev", home);
  mkdirSync(path.dirname(file), { recursive: true });
  if (content !== undefined) writeFileSync(file, content);
  return { home, file };
}
/** src/history.ts as a new process loads it: nothing is known of any file. */
let processes = 0;
const newProcess = () => import(`../build/history.js?process=${++processes}`);
const noteOf = (file) => JSON.parse(readFileSync(cleanNoteFile(file), "utf8"));
const assertClean = (file) => {
  const now = readFileSync(file, "utf8");
  for (const plain of [...PLAIN, '"sha256"', '"scriptSha256"', '"inputHash"', '"value"']) assert.ok(!now.includes(plain), `${plain} in ${now}`);
  // The canary stands in no line but as the 0.1 and B-211 results' own values and key names.
  assert.ok(!now.includes(CANARY), now);
};

for (const [writer, lines] of Object.entries(WRITERS)) {
  test(`AC 1: lines as the writer of ${writer} wrote them, appended after the marker, hold no value and no plain hash after the next command, and history shows the same runs`, async () => {
    for (const command of ["list", "show", "run", "other"]) {
      const env = testEnv();
      writeInstance(env, "dev");
      writeInstance(env, "prod");
      const script = path.join(tempDir("ai4snow-hcleans-"), "q.js");
      writeFileSync(script, "return 1;");
      const run = (name) => runCli(["run", script, "-i", name], { env, fetchImpl: fakeFetch(scriptsBackground(scriptResult(1))).fetchImpl });
      assert.equal((await run("dev")).exit, 0);
      const file = historyFile("dev", dataDir(env));
      const own = readFileSync(file, "utf8");
      appendFileSync(file, text(lines));
      // What readers show of the lines, read by a build that knows nothing of the file, on a copy.
      const copy = journal(readFileSync(file, "utf8"));
      const before = (await newProcess()).readHistory("dev", copy.home);
      const id = before.at(-1).id;
      const out = {
        list: () => runCli(["history", "list", "-i", "dev"], { env }),
        show: () => runCli(["history", "show", id, "-i", "dev"], { env }),
        run: () => run("dev"),
        other: () => runCli(["history", "list", "-i", "prod"], { env }),
      };
      const { exit, stdout } = await out[command]();
      assert.equal(exit, 0, stdout);
      assertClean(file);
      const after = readHistory("dev", dataDir(env));
      const summary = (records) => records.map(({ id, at, status, ok, ran, command }) => ({ id, at, status, ok, ran, command }));
      assert.deepEqual(summary(after).slice(0, before.length), summary(before), "the same runs");
      const now = readFileSync(file, "utf8");
      assert.equal(now.split("\n")[0], own.split("\n")[0], "the marker keeps its time");
      assert.ok(now.startsWith(own), "a clean line keeps its bytes");
      // AC 2: a second command, in this process or a new one, changes no byte.
      await runCli(["history", "list", "-i", "dev"], { env });
      (await newProcess()).readHistory("dev", dataDir(env));
      assert.equal(readFileSync(file, "utf8"), now);
    }
  });
}

test("AC 2: a clean file is not rewritten: lines an older B-239 build added, a blank line, Windows line ends and an unfinished last line stay as they are", async () => {
  const lines = `${MARKER}\n${text(B239)}\n${JSON.stringify(started("crlf", { v: 3 }))}\r\n${JSON.stringify(started("last", { v: 3 }))}`;
  const { home, file } = journal(lines);
  const { ino } = statSync(file);
  for (let i = 0; i < 2; i++) assert.equal((await newProcess()).readHistory("dev", home).length, 3);
  assert.equal(readFileSync(file, "utf8"), lines);
  assert.equal(statSync(file).ino, ino, "not replaced either");
  // The last line has no end yet: the next look reads it again, with what follows it.
  assert.equal(noteOf(file).offset, Buffer.byteLength(lines) - Buffer.byteLength(JSON.stringify(started("last", { v: 3 }))));
  appendHistory("dev", started("next"), home);
  assert.equal(readFileSync(file, "utf8").startsWith(`${lines}\n`), true);
});

test("AC 2: a command reads the lines added since the file was last found clean, once, and nothing more of a large journal", async () => {
  const many = Array.from({ length: 5000 }, (_, i) => started(`r${i}`, { v: 3, script: "return 1;", scriptHmac: hmac }));
  const { home, file } = journal(`${MARKER}\n${text(many)}`);
  const size = () => statSync(file).size;
  const checked = async (step) => {
    const history = await newProcess();
    step(history);
    return history.historyCheckedBytes();
  };
  const sweep = (history) => history.sweepHistory(home);
  assert.equal(await checked(sweep), size() - MARKER.length - 1, "a file no note knows is read once");
  assert.equal(await checked(sweep), 0, "then not at all");
  // Two lines of this version, appended by one process: it reads nothing, and the next one reads them.
  const was = size();
  const twice = (history) => [1, 2].map((n) => history.appendHistory("dev", started(`new${n}`, { v: 3 }), home));
  assert.equal(await checked(twice), 0);
  assert.equal(await checked(sweep), size() - was);
  assert.equal(await checked(sweep), 0);
  // An older CLI's clean line, seen by a process that already knows the file.
  const history = await newProcess();
  history.sweepHistory(home);
  const added = text([B239[0]]);
  appendFileSync(file, added);
  history.sweepHistory(home);
  history.sweepHistory(home);
  assert.equal(history.historyCheckedBytes(), added.length);
  // One the scrub changes: the file is rewritten, and then known again.
  appendFileSync(file, text(WRITERS["B-211, which kept results"]));
  assert.ok((await checked(sweep)) < 4096);
  assertClean(file);
  assert.equal(await checked(sweep), 0);
});

test("a note of another scrub, or one that does not read, is none: the file is read from its start", async () => {
  const dirty = text(WRITERS["B-211, which kept results"]);
  const clean = text(B239);
  const cases = {
    "no note": (file) => nodeFs.rmSync(cleanNoteFile(file)),
    "a note that is not JSON": (file) => writeFileSync(cleanNoteFile(file), "{"),
    "a note of other members": (file) => writeFileSync(cleanNoteFile(file), JSON.stringify({ ...noteOf(file), offset: "9" })),
    "a note longer than any": (file) => writeFileSync(cleanNoteFile(file), JSON.stringify({ ...noteOf(file), x: "y".repeat(2000) })),
    "another scrub's note": (file) => writeFileSync(cleanNoteFile(file), JSON.stringify({ ...noteOf(file), scrub: 2 })),
  };
  for (const [name, change] of Object.entries(cases)) {
    // The dirty line stands before the noted byte, as if the note were wrong: only a full read finds it.
    const { home, file } = journal(`${MARKER}\n${clean}`);
    readHistory("dev", home);
    writeFileSync(file, `${MARKER}\n${dirty}${clean}`);
    const stat = openStat(file);
    const signature = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    writeFileSync(cleanNoteFile(file), JSON.stringify({ ...noteOf(file), signature, offset: Number(stat.size) }));
    const trusting = readFileSync(file, "utf8");
    (await newProcess()).readHistory("dev", home);
    assert.equal(readFileSync(file, "utf8"), trusting, "the note is what saves the read");
    change(file);
    (await newProcess()).readHistory("dev", home);
    assertClean(file);
    assert.equal(noteOf(file).scrub, 3, name);
  }
});

/** Puts `content` in the file's place: another file of that name, or its bytes written over. */
function replace(file, how, content) {
  if (how === "rename") {
    writeFileSync(`${file}.backup`, content);
    renameSync(`${file}.backup`, file);
  } else writeFileSync(file, content);
}

test("a file replaced, cut, or changed in place is read from its start, in this process and in a new one", async () => {
  const clean = text(B239);
  const oneLine = (extra) => text([started("swap", extra)]);
  const dirty = oneLine({ scriptSha256: PLAIN[0] });
  // A clean line of the same length as the dirty one that takes its place.
  const same = oneLine({ script: "" }).replace('"script":""', () => `"script":"${"x".repeat(dirty.length - oneLine({ script: "" }).length)}"`);
  assert.equal(same.length, dirty.length);
  assert.ok(clean.length > 256);
  const cases = {
    "longer, the noted byte inside a line": [`${MARKER}\n${clean}`, `${MARKER}\n${dirty}${clean}${clean}`],
    "longer, the noted byte still at a line's start": [`${MARKER}\n${clean}${same}`, `${MARKER}\n${clean}${dirty}${text(B239)}`],
    shorter: [`${MARKER}\n${clean}${clean}`, `${MARKER}\n${dirty}`],
    "the same size, far from the end": [`${MARKER}\n${same}${clean}`, `${MARKER}\n${dirty}${clean}`],
    "the same size, in the last line": [`${MARKER}\n${clean}${same}`, `${MARKER}\n${clean}${dirty}`],
  };
  for (const [name, [before, after]] of Object.entries(cases)) {
    if (name.startsWith("the same size")) assert.equal(after.length, before.length);
    for (const how of ["rename", "overwrite"]) {
      for (const load of [async () => ({ readHistory }), newProcess]) {
        const { home, file } = journal(before);
        readHistory("dev", home);
        assert.equal(readFileSync(file, "utf8"), before, name);
        replace(file, how, after);
        (await load()).readHistory("dev", home);
        assertClean(file);
      }
    }
  }
});

test("a line over the reader's limit, added after the marker, becomes what readers show of it", async () => {
  const { home, file } = journal(`${MARKER}\n${text(B239)}`);
  readHistory("dev", home, { maxLine: 1000 });
  appendFileSync(file, text([started("long", { scriptSha256: PLAIN[0], inputHash: PLAIN[1], script: "s".repeat(3000) })]));
  (await newProcess()).readHistory("dev", home, { maxLine: 1000 });
  assertClean(file);
  assert.match(readFileSync(file, "utf8"), /"id":"long".*"oversized":\d+/);
});

test("an unfinished blank tail stays unnoted, so a line glued to it is judged whole", async () => {
  const lines = `${MARKER}\n${text(B239)}`;
  const { home, file } = journal(`${lines}  `);
  readHistory("dev", home);
  assert.equal(noteOf(file).offset, lines.length);
});

test(
  "a note that is a link, a pipe or a folder is not read, nor written through, and the file is read whole",
  { skip: process.platform === "win32" },
  async () => {
    for (const kind of ["link", "pipe", "folder"]) {
      const { home, file } = journal(`${MARKER}\n${text(WRITERS["B-017"])}${text(B239)}`);
      // A note that would hide the dirty lines, were it read.
      const stat = openStat(file);
      const note = {
        scrub: 3,
        signature: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
        inode: String(stat.ino),
        offset: Number(stat.size),
        tail: "0",
      };
      const target = path.join(home, "elsewhere");
      writeFileSync(target, JSON.stringify(note));
      if (kind === "link") symlinkSync(target, cleanNoteFile(file));
      else if (kind === "pipe") execFileSync("mkfifo", [cleanNoteFile(file)]);
      else mkdirSync(cleanNoteFile(file));
      assert.equal((await newProcess()).readHistory("dev", home).length, 3, kind);
      assertClean(file);
      assert.equal(readFileSync(target, "utf8"), JSON.stringify(note));
      const left = nodeFs.readdirSync(path.dirname(file)).filter((name) => name.endsWith(".tmp"));
      assert.deepEqual(left, [], kind);
    }
  },
);

test("a line an older build without the lock appends while this version appends or rewrites is read by the next look", async () => {
  const dirty = text(WRITERS["B-211, which kept results"]);
  for (const call of ["openSync", "writeSync"]) {
    for (const load of [async () => ({ readHistory }), newProcess]) {
      const { home, file } = journal();
      appendHistory("dev", started("a"), home);
      let raced = false;
      const racing = {
        ...nodeFs,
        [call]: (...args) => {
          if (!raced) appendFileSync(file, dirty);
          raced = true;
          return nodeFs[call](...args);
        },
      };
      appendHistory("dev", started("b"), home, { fs: racing });
      assert.ok(readFileSync(file, "utf8").includes(CANARY), call);
      const records = (await load()).readHistory("dev", home);
      assert.deepEqual(
        records.map((record) => record.id),
        ["a", "b211", "b"],
      );
      assertClean(file);
    }
  }
  // Right after a rewrite put the new file in place, before its state is noted.
  for (const load of [async () => ({ readHistory }), newProcess]) {
    const { home, file } = journal(`${MARKER}\n${dirty}`);
    const { renameSync: rename } = nodeFs.default;
    nodeFs.default.renameSync = (from, to) => {
      rename(from, to);
      if (to === file) appendFileSync(file, dirty.replaceAll("b211", "late"));
    };
    syncBuiltinESMExports();
    try {
      readHistory("dev", home);
    } finally {
      nodeFs.default.renameSync = rename;
      syncBuiltinESMExports();
    }
    assert.ok(readFileSync(file, "utf8").includes(CANARY), "the race left a line");
    assert.deepEqual(
      (await load()).readHistory("dev", home).map((record) => record.id),
      ["b211", "late"],
    );
    assertClean(file);
  }
});

test("an append cleans what an older CLI added before it writes its own line", () => {
  const { home, file } = journal();
  appendHistory("dev", started("a"), home);
  appendFileSync(file, text(WRITERS["B-017"]));
  appendHistory("dev", started("b"), home);
  assertClean(file);
  assert.deepEqual(
    readHistory("dev", home).map((record) => record.id),
    ["a", "b017", "b017b", "b"],
  );
});

test("purge keeps the note with its file: --before notes the rewritten file, a whole purge removes both", async () => {
  const { home, file } = journal();
  appendHistory("dev", started("old", { at: "2026-01-01T00:00:00.000Z" }), home);
  appendHistory("dev", started("new"), home);
  assert.deepEqual(purgeHistory("dev", home, Date.parse("2026-01-02")), { removed: 1, kept: 1 });
  assert.equal(noteOf(file).offset, statSync(file).size);
  const history = await newProcess();
  assert.equal(history.readHistory("dev", home).length, 1);
  assert.equal(history.historyCheckedBytes(), 0);
  if (process.platform !== "win32") assert.equal(statSync(cleanNoteFile(file)).mode & 0o777, 0o600);
  assert.ok(!/return|dev1|admin/.test(readFileSync(cleanNoteFile(file), "utf8")), "no text of the journal");
  const note = readFileSync(cleanNoteFile(file), "utf8");
  assert.deepEqual(purgeHistory("dev", home), { removed: 1, kept: 0 });
  assert.equal(existsSync(cleanNoteFile(file)), false);
  // Also when the journal itself is gone already.
  writeFileSync(cleanNoteFile(file), note);
  assert.deepEqual(purgeHistory("dev", home), { removed: 0, kept: 0 });
  assert.equal(existsSync(cleanNoteFile(file)), false);
});

test("what is added to a file a newer version marked is that version's to judge: the file is not rewritten and gets no note", async () => {
  const newer = JSON.stringify({ v: 3, kind: "scrubbed", at: AT, scrub: 4 });
  const { home, file } = journal(`${newer}\n${text(WRITERS["B-017"])}`);
  const before = readFileSync(file, "utf8");
  readHistory("dev", home);
  const reads = historyFirstLineReads();
  readHistory("dev", home);
  assert.equal(historyFirstLineReads(), reads, "known while its stat stays");
  appendHistory("dev", started("next"), home);
  (await newProcess()).readHistory("dev", home);
  assert.equal(readFileSync(file, "utf8"), `${before}${JSON.stringify(started("next"))}\n`);
  assert.equal(existsSync(cleanNoteFile(file)), false);
});

test("the old layout's folder gets no note, and its lines added after a marker are scrubbed by its sweep", async () => {
  const { home } = journal();
  const legacy = path.join(tempDir("ai4snow-hcleanold-"), "history");
  mkdirSync(legacy, { recursive: true });
  const old = path.join(legacy, "dev.jsonl");
  writeFileSync(old, `${MARKER}\n${text(WRITERS["0.1"])}`);
  (await newProcess()).readHistory("dev", home, { legacy });
  assertClean(old);
  assert.deepEqual(
    nodeFs.readdirSync(legacy).filter((name) => name.includes("clean")),
    [],
  );
});
