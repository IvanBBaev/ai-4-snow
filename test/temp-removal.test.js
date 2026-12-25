// FIX-322: a writer whose rename fails, and whose temporary file then cannot be removed either, reports the rename.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { agentCommand } from "../build/agent-install.js";
import { attemptsFile, recordBlockedAttempt, resetAttempts } from "../build/analyzer/attempts.js";
import { appendHistory, historyFile, purgeHistory } from "../build/history.js";
import { writeAtomic } from "../build/knowledge/identity.js";
import { INDEX_DB_FILE, writeIndexDb } from "../build/knowledge/index-db.js";
import { writeFileAtomic } from "../build/knowledge/pages/core.js";
import { writeRowIndex } from "../build/knowledge/row-index.js";
import { Staging, STAGING_DIR } from "../build/knowledge/staging.js";
import { knowledgeDir, writeKnowledge } from "../build/knowledge/store.js";
import { withFaults } from "./support/file-faults.mjs";
import { plausible } from "./support/knowledge.mjs";
import { tempDir } from "./support/tmp.mjs";

const INFO = { instanceName: "dev1", build: "glide-test", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" };
const extracted = () => plausible({ info: INFO, warnings: [], datasets: {} });
/** A temporary file of any of the writers: `<name>.tmp-<pid>` or `<name>.<random>.tmp`. */
const TEMP = /\.tmp(-\d+)?$/;
const old = Date.parse("2026-01-01T00:00:00.000Z");

/** Per writer: what stands before, the write whose rename fails, and what must be there afterwards, unchanged. */
const WRITERS = {
  "the agent files": () => {
    const cwd = tempDir("ai4snow-temp-");
    return {
      write: () => agentCommand({ action: "install", targets: ["claude"], user: false, project: cwd, dryRun: false, env: {}, platform: process.platform, cwd }),
      folder: cwd,
    };
  },
  "the attempt guard": () => {
    const home = tempDir("ai4snow-temp-");
    recordBlockedAttempt(home, "dev\nstdin", "h", old);
    return { write: () => resetAttempts(home, "dev\nstdin", old), folder: path.dirname(attemptsFile(home)), file: attemptsFile(home) };
  },
  "a history file": () => {
    const home = tempDir("ai4snow-temp-");
    appendHistory("dev", { v: 3, id: "a", kind: "started", at: new Date(old).toISOString(), instance: "dev", host: "h", script: "1" }, home);
    const file = historyFile("dev", home);
    return { write: () => purgeHistory("dev", home, old + 1), folder: path.dirname(file), file };
  },
  "a knowledge marker": () => {
    const folder = tempDir("ai4snow-temp-");
    const file = path.join(folder, "live.json");
    writeFileSync(file, "before");
    return { write: () => writeAtomic(file, "after"), folder, file };
  },
  "a page": () => {
    const folder = tempDir("ai4snow-temp-");
    const file = path.join(folder, "p.md");
    writeFileSync(file, "before");
    return { write: () => writeFileAtomic(file, "after"), folder, file };
  },
  "a row index": () => {
    const folder = tempDir("ai4snow-temp-");
    writeFileSync(path.join(folder, "tables.tsv"), "name\tlabel\nincident\tIncident\n");
    return { write: () => writeRowIndex(folder, "tables"), folder };
  },
  "the pointer to the current build": () => {
    const home = tempDir("ai4snow-temp-");
    const root = knowledgeDir("dev", home);
    writeKnowledge("dev", "dev1.service-now.com", extracted(), 1, home);
    return {
      write: () => writeKnowledge("dev", "dev1.service-now.com", extracted(), 1, home),
      folder: root,
      file: path.join(root, "current.txt"),
      only: /current\.txt/,
    };
  },
};

for (const [name, make] of Object.entries(WRITERS)) {
  test(`FIX-322: ${name}: the error of a failed rename is the one thrown, also when the temporary file stays`, () => {
    const { write, folder, file, only = /./ } = make();
    const before = file && readFileSync(file, "utf8");
    let renamed;
    withFaults(
      {
        // Not one that Windows retries: the removal is what this test is about.
        rename: (from) => (TEMP.test(from) && only.test(from) ? ((renamed = from), "EXDEV") : undefined),
        remove: (at) => (at === renamed ? "EPERM" : undefined),
      },
      ({ tries }) => {
        assert.throws(write, (error) => (assert.match(`${error.code} ${error.message}`, /EXDEV/), true));
        assert.ok(tries.remove >= 1, "the removal was refused");
      },
    );
    assert.ok(renamed.startsWith(folder) && existsSync(renamed), "the temporary file stays");
    if (file) assert.equal(readFileSync(file, "utf8"), before);
  });
}

test("FIX-322: a history rewrite that fails while it streams removes its temporary file, and reports its own error when that stays", () => {
  for (const removal of [undefined, "EPERM"]) {
    const { write, file } = WRITERS["a history file"]();
    const before = readFileSync(file, "utf8");
    const temp = `${file}.tmp-${process.pid}`;
    withFaults(
      { write: () => (existsSync(temp) ? "ENOSPC" : undefined), remove: (at) => (at === temp && existsSync(temp) ? removal : undefined) },
      ({ tries }) => {
        assert.throws(write, { code: "ENOSPC" });
        assert.equal(tries.write, 1);
      },
    );
    assert.equal(existsSync(temp), removal !== undefined);
    assert.equal(readFileSync(file, "utf8"), before);
  }
});

test("FIX-322: writeIndexDb never throws: it gives its own reason, also when the unfinished file stays", () => {
  const dir = tempDir("ai4snow-temp-");
  // A header with one name twice: no table can be made of it. Without SQLite the reason is another, and no file is made.
  writeFileSync(path.join(dir, "tables.tsv"), "name\tname\n");
  let calls = 0;
  const result = withFaults({ remove: (file) => (path.basename(file) === INDEX_DB_FILE && calls++ > 0 ? "EPERM" : undefined) }, () => writeIndexDb(dir));
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.reason, /injected/);
});

test("FIX-322: staged rows held open are removed on a second try; ones that stay fail the step, which keeps its checkpoint", () => {
  const datasets = [{ file: "tables", table: "sys_db_object", fields: [] }];
  const state = { pages: 1, rows: 1, cursor: "c" };
  for (const step of [(staging) => staging.skip("tables", "no access"), (staging) => staging.refill("tables", "changed")]) {
    const root = tempDir("ai4snow-temp-");
    const { staging } = Staging.open(root, { host: "dev1.service-now.com", info: INFO, datasets });
    const rows = path.join(root, STAGING_DIR, "tables.tsv");
    staging.page("tables", [["incident"]], state);
    withFaults({ platform: "win32", remove: (file) => (file === rows ? "EBUSY" : undefined) }, () => assert.throws(() => step(staging), { code: "EBUSY" }));
    assert.equal(staging.state("tables").rows, 1);
    withFaults({ platform: "win32", remove: (file, before) => (file === rows && before < 1 ? "EBUSY" : undefined) }, ({ waits }) => {
      step(staging);
      assert.deepEqual(waits, [50]);
    });
    assert.equal(existsSync(rows), false);
    assert.equal(staging.state("tables").rows, 0);
  }
});

test("FIX-322: merged rows held open are removed on a second try when a dataset is staged again", () => {
  const root = tempDir("ai4snow-temp-");
  const { staging } = Staging.open(root, { host: "dev1.service-now.com", info: INFO, datasets: [{ file: "tables", table: "sys_db_object", fields: [] }] });
  staging.page("tables", [["b"]], { pages: 1, rows: 1, cursor: "b" });
  const base = path.join(root, "base.tsv");
  writeFileSync(base, "a\n");
  assert.deepEqual(staging.merge("tables", base, 0, "code"), { rows: 2 });
  const merged = staging.rawFile("tables");
  const held = (times) => ({ platform: "win32", remove: (file, before) => (file === merged && before < times ? "EBUSY" : undefined) });
  withFaults(held(Infinity), () => assert.throws(() => staging.refill("tables", "changed"), { code: "EBUSY" }));
  assert.equal(existsSync(merged), true);
  withFaults(held(1), ({ waits }) => {
    staging.refill("tables", "changed");
    assert.deepEqual(waits, [50]);
  });
  assert.equal(existsSync(merged), false);
});
