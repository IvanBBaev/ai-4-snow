// B-902 spine: every story module refuses `not-built` until its item fills it, every fake keeps the module's signatures, the schemas
// accept the examples and refuse what they must, and the story, approval and kinds trees never reach the CLI shell or the analyzer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NotBuiltError } from "../../build/story/types.js";
import { runStory } from "../../build/story/cli/index.js";
import { instanceKey as leafKey, KEY_MAX as leafMax } from "../../build/identity.js";
import { instanceKey as knowledgeKey, KEY_MAX as knowledgeMax } from "../../build/knowledge/identity.js";
import { expectedPackFiles } from "../support/pack-list.mjs";
import { SCHEMAS } from "../support/schema.mjs";
import * as examples from "./fakes/examples.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (file) => readFileSync(path.join(root, file), "utf8");

// module (under src/, no extension) → the item that fills it
const MODULES = {
  "story/machine": "B-906",
  "story/next": "B-906",
  "story/commands/new": "B-906",
  "story/commands/status": "B-906",
  "story/journal": "B-907",
  "story/store": "B-907",
  "story/frame": "B-908",
  "story/changeset": "B-909",
  "story/preview": "B-911",
  "story/engine/preview": "B-911",
  "story/commands/preview": "B-911",
  "story/card": "B-912",
  "story/capture-names": "B-971",
  "story/render": "B-912",
  "story/labels": "B-912",
  "approval/key": "B-913",
  "approval/key-file": "B-913",
  "approval/terminal": "B-913",
  "approval/passphrase": "B-913",
  "approval/sign": "B-913",
  "approval/cli": "B-913",
  "approval/approve": "B-914",
  "story/commands/approve": "B-914",
  "story/engine/frame-open": "B-915",
  "story/commands/frame": "B-915",
  "story/ledger": "B-916",
  "story/engine/apply": "B-916",
  "story/commands/apply": "B-916",
  "story/verify": "B-918",
  "story/engine/check": "B-918",
  "story/commands/verify": "B-918",
  "story/cli/index": "B-919",
  "story/instance": "FIX-081",
  "story/stop": "B-920",
  "story/commands/stop": "B-920",
  "history-resolve": "B-921",
  "story/evidence-templates": "B-967",
  "story/flow": "B-903",
  "story/lease": "B-922",
  "story/budget": "B-922",
  "story/guard": "B-948",
  "kinds/index": "B-949",
  "story/report": "B-955",
  "story/commands/report": "B-955",
  environments: "B-965",
  "instance-policy": "B-966",
  "story/production": "B-969",
  "story/table-access": "B-968",
  "story/knowledge": "B-981",
  "input-hash": "B-017",
  workdir: "B-238",
  scratch: "B-415",
};

const functions = (mod) => Object.entries(mod).filter(([, value]) => typeof value === "function");
// A module whose source no longer calls `notBuilt(` has been filled by its item: the stub check skips it.
const isStub = (name) => read(`src/${name}.ts`).includes("notBuilt(");

test("every stub refuses with precondition: not-built, names its item and sends nothing", async () => {
  for (const [name, item] of Object.entries(MODULES)) {
    if (!isStub(name)) continue;
    const mod = await import(pathToFileURL(path.join(root, "build", `${name}.js`)).href);
    const fns = functions(mod);
    assert.ok(fns.length > 0, `${name} exports a function`);
    for (const [fnName, fn] of fns) {
      await assert.rejects(
        async () => fn(),
        (error) => {
          assert.ok(error instanceof NotBuiltError, `${name}.${fnName}`);
          assert.equal(error.notBuilt, item, `${name}.${fnName}`);
          assert.equal(error.exit, 3);
          assert.equal(error.failure, "precondition");
          assert.deepEqual(error.details, { reason: "not-built", notBuilt: item, ran: "no" });
          return true;
        },
        `${name}.${fnName}`,
      );
    }
  }
});

test("every module of the spine is a file, and the files are the table", () => {
  const listed = new Set(Object.keys(MODULES).map((name) => `src/${name}.ts`));
  for (const file of listed) assert.ok(existsSync(path.join(root, file)), file);
  const walk = (dir) =>
    readdirSync(path.join(root, dir)).flatMap((entry) => {
      const rel = `${dir}/${entry}`;
      return statSync(path.join(root, rel)).isDirectory() ? walk(rel) : rel.endsWith(".ts") ? [rel] : [];
    });
  const found = ["src/story", "src/approval", "src/kinds"].flatMap(walk).filter((file) => file !== "src/story/types.ts");
  assert.deepEqual(found.sort(), [...listed].filter((file) => /^src\/(story|approval|kinds)\//.test(file)).sort());
});

// The import rule of story-v1 §17, on the text of one file. The CLI's command modules (src/commands/) are its shell too; a
// "commands/" is told from src/story/commands/ by where it leads from `file`.
const banned = /(?:from|import)\s*\(?\s*["'](?:\.\.?\/)+(?:cli|output|analyzer)(?:\/|\.js)/;
const commandImport = /(?:from|import)\s*\(?\s*["']((?:\.\.?\/)+commands\/[^"']*)["']/;
const bannedImport = (text, file = "src/story/cli/index.ts") =>
  text.split("\n").some((line) => {
    const target = commandImport.exec(line)?.[1];
    return banned.test(line) || (target !== undefined && path.posix.join(path.posix.dirname(file), target).startsWith("src/commands/"));
  });

test("src/story, src/approval and src/kinds never import the CLI shell, the output or the analyzer", () => {
  const walk = (dir) =>
    readdirSync(path.join(root, dir)).flatMap((entry) => {
      const rel = `${dir}/${entry}`;
      return statSync(path.join(root, rel)).isDirectory() ? walk(rel) : rel.endsWith(".ts") ? [rel] : [];
    });
  for (const file of ["src/story", "src/approval", "src/kinds"].flatMap(walk)) assert.ok(!bannedImport(read(file), file), file);
  assert.ok(bannedImport('import type { X } from "../cli.js";'), "the rule sees a type-only import");
  assert.ok(bannedImport('import { y } from "../analyzer/index.js";'));
  assert.ok(bannedImport('const m = await import("../../output.js");'));
  assert.ok(bannedImport('import { print } from "../cli/context.js";') && bannedImport('const m = await import("../../commands/run.js");'));
  assert.ok(bannedImport('import { handler } from "../commands/run.js";', "src/kinds/index.ts"));
  assert.ok(!bannedImport('const m = await import("../commands/new.js");'), "src/story/commands/ is story's own");
  assert.ok(!bannedImport('import { z } from "../errors.js";'));
});

test("the leaf identity imports nothing of the knowledge, and the knowledge re-exports it unchanged", () => {
  assert.ok(!/from "\.\/knowledge\//.test(read("src/identity.ts")));
  assert.equal(knowledgeKey, leafKey);
  assert.equal(knowledgeMax, leafMax);
  assert.match(read("src/knowledge/identity.ts"), /^export \{ instanceKey, KEY_MAX \} from "\.\.\/identity\.js";$/m);
  for (const host of ["Demo-One.example.test", "a".repeat(80), "localhost"]) assert.equal(leafKey(host), knowledgeKey(host), host);
});

test("every fake keeps the exported function names of its module and type-checks against its API", async () => {
  const map = {
    machine: "story/machine",
    journal: "story/journal",
    frame: "story/frame",
    changeset: "story/changeset",
    preview: "story/preview",
    card: "story/card",
    "approval-key": "approval/key",
    approve: "approval/approve",
    "frame-open": "story/engine/frame-open",
    apply: "story/engine/apply",
    verify: "story/verify",
    cli: "story/cli/index",
    stop: "story/stop",
    "history-resolve": "history-resolve",
    lease: "story/lease",
    guard: "story/guard",
    kinds: "kinds/index",
    report: "story/report",
    knowledge: "story/knowledge",
    environments: "environments",
    "instance-policy": "instance-policy",
    "input-hash": "input-hash",
    workdir: "workdir",
    scratch: "scratch",
  };
  for (const [fake, name] of Object.entries(map)) {
    const real = await import(pathToFileURL(path.join(root, "build", `${name}.js`)).href);
    const { fake: impl } = await import(pathToFileURL(path.join(root, "test", "story", "fakes", `${fake}.js`)).href);
    assert.deepEqual(
      Object.keys(impl).sort(),
      functions(real)
        .map(([key]) => key)
        .sort(),
      fake,
    );
    assert.ok(existsSync(path.join(root, "test", "story", "contract", `${fake}.test.js`)), `contract test for ${fake}`);
  }
  const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");
  execFileSync(process.execPath, [tsc, "-p", path.join(root, "test", "story", "fakes", "tsconfig.json")], { cwd: root, stdio: "pipe" });
});

const valid = (name, doc) => assert.ok(SCHEMAS[name](doc), `${name}: ${JSON.stringify(SCHEMAS[name].errors)}`);
const invalid = (name, doc, why) => assert.ok(!SCHEMAS[name](doc), `${name} must refuse ${why}`);

test("the examples satisfy their schemas", () => {
  valid("frame", examples.frame);
  valid("changeset", examples.changeset);
  valid("approval", examples.approval);
  valid("story-status", examples.status);
  valid("card", examples.card);
  valid("journal-event", examples.journalEvent);
  valid("approval-key", examples.approvalKey);
  valid("history-resolve", examples.historyResolve);
  valid("scratch", examples.scratchRecord);
  for (const verb of ["new", "frame", "approve", "preview", "apply", "verify", "report", "stop"]) {
    valid(`story-${verb}`, { ...examples.output, command: `story ${verb}` });
  }
});

test("the schemas refuse what story-v1 forbids", () => {
  invalid("approval", { ...examples.approval, line: { ...examples.approval.line, latencyMs: 12 } }, "latencyMs in the signed line");
  invalid("approval", { ...examples.approval, latencyMs: 12 }, "latencyMs beside the line");
  invalid("changeset", { ...examples.changeset, ops: [{ op: "ensure", table: "incident", ref: "r1", values: { a: 1 } }] }, "an ensure operation");
  invalid("changeset", { ...examples.changeset, ops: [{ op: "insert", table: "incident", ref: "r1", values: { a: 1.5 } }] }, "a float");
  invalid("changeset", { ...examples.changeset, reserved: { file: "x" } }, "a non-null reserved field");
  invalid("frame", { ...examples.frame, reserved: { delivery: "x", extension: null } }, "a non-null reserved delivery");
  invalid("frame", { ...examples.frame, cadence: "phase" }, "a phase cadence");
  invalid("frame", { ...examples.frame, cadence: "none" }, "cadence none");
  invalid("frame", { ...examples.frame, budget: { writeRuns: 16, records: 50, scriptPosts: 80 } }, "a budget above the cap");
  invalid("story-status", { ...examples.status, await: { who: "person" } }, "an await without its fields");
  invalid("story-status", { ...examples.status, next: undefined }, "a status without next");
  invalid("journal-event", { ...examples.journalEvent, value: "x" }, "a record value");
  invalid("journal-event", { ...examples.journalEvent, capture: { uncapturedChange: 1 } }, "the old capture label");
  invalid("journal-event", { ...examples.journalEvent, capture: { capturedElsewhere: 1 } }, "the old capture label");
  valid("journal-event", { ...examples.journalEvent, type: "verify", capture: { captured: 1, notCapturable: 2 } });
});

// A values-free schema: no property named like a value, and every string bounded by a pattern, an enum, a const or a length.
const VALUE_NAMES = new Set(["value", "values", "before", "after", "payload", "script", "result", "text", "content", "body", "record"]);
function valuesProblems(schema, where = "$") {
  const problems = [];
  const visit = (node, at) => {
    if (Array.isArray(node)) return node.forEach((child, i) => visit(child, `${at}[${i}]`));
    if (node === null || typeof node !== "object") return;
    if (node.type === "string" && !("pattern" in node || "enum" in node || "const" in node || "maxLength" in node)) problems.push(`${at}: unbounded string`);
    for (const [key, child] of Object.entries(node)) {
      if (key === "properties") {
        for (const name of Object.keys(child))
          if (VALUE_NAMES.has(name) && !(at === "$" && name === "result")) problems.push(`${at}.${name}: value-like property`);
      }
      visit(child, `${at}.${key}`);
    }
  };
  visit(schema, where);
  return problems;
}

test("the journal and approval schemas carry no value and bound every string", () => {
  for (const name of ["journal-event", "approval"]) {
    const schema = JSON.parse(read(`schemas/${name}.v1.json`));
    assert.deepEqual(valuesProblems(schema), [], name);
  }
  assert.notDeepEqual(valuesProblems({ type: "object", properties: { payload: { type: "string", maxLength: 3 } } }), [], "planted value property");
  assert.notDeepEqual(valuesProblems({ type: "object", properties: { n: { type: "string" } } }), [], "planted unbounded string");
});

test("the spine's files are in the pack list", () => {
  const listed = new Set(expectedPackFiles());
  for (const name of Object.keys(MODULES)) assert.ok(listed.has(`build/${name}.js`), name);
  for (const file of [
    "build/canon.js",
    "build/identity.js",
    "build/story/types.js",
    "build/story/data/refusals.v1.json",
    "skills/ai-4-snow/story.md",
    "skills/ai-4-snow/app.md",
  ]) {
    assert.ok(listed.has(file), file);
  }
  for (const name of Object.keys(SCHEMAS)) assert.ok(listed.has(`schemas/${name}.v1.json`), name);
});

test("frame.v1 is complete: signature required, kinds a per-kind map, x- the one extension slot", () => {
  const { signature: _signature, ...unsigned } = examples.frame;
  invalid("frame", unsigned, "a frame without its signature");
  invalid("frame", { ...examples.frame, kinds: ["data"], tables: ["incident"] }, "flat kinds and tables lists");
  invalid("frame", { ...examples.frame, kinds: { nonsense: ["incident"] } }, "an unknown kind");
  invalid("frame", { ...examples.frame, channels: { data: "email" } }, "a channel other than signature");
  invalid("frame", { ...examples.frame, application: "nope" }, "an application that is not a sys_id");
  invalid("frame", { ...examples.frame, platform: { historyExpires: { value: null, source: "property" } } }, "a platform without rollbackUntil");
  invalid("frame", { ...examples.frame, unknown: 1 }, "an unknown top-level field");
  invalid("frame", { ...examples.frame, "x-big": { a: 1 } }, "a non-scalar extension");
  invalid("frame", { ...examples.frame, reserved: { delivery: null } }, "reserved without extension");
  valid("frame", { ...examples.frame, "x-other": 3 });
  valid("frame", { ...examples.frame, authId: "00112233445566778899aabbccddeeff", provider: "demo", ticketDigest: "a".repeat(64) });
});

test("every instanceKey output satisfies the frame's instance.key pattern", () => {
  const hosts = ["Demo-One.example.test", "a", "x".repeat(80), "con", "NUL", "aux.example.test", "com1", "lpt9", "prn", "demo-two.example.test"];
  const keys = hosts.map((h) => leafKey(h));
  assert.ok(
    keys.some((k) => k.startsWith("_")),
    "a device name yields a leading _",
  );
  assert.ok(
    keys.some((k) => k.includes("--")),
    "a long host yields a --hash6 suffix",
  );
  for (const key of keys) valid("frame", { ...examples.frame, instance: { ...examples.frame.instance, key } });
});

test("the story CLI's not-built envelope validates against not-built.v1, and error.v1.json stays closed to it (B-919)", async () => {
  const envelope = await runStory(["status"], ".", {}, {});
  valid("not-built", envelope);
  assert.deepEqual([envelope.failure, envelope.reason, envelope.notBuilt, envelope.ran], ["precondition", "not-built", "B-930", "no"]);
  const e = new NotBuiltError("B-908");
  const thrown = { v: 1, command: "story", ok: false, failure: e.failure, message: e.message, ...e.details };
  invalid("error", envelope, "a not-built refusal: error.v1 has no failure precondition");
  invalid("error", thrown, "a thrown not-built refusal before the CLI adds next and await");
  invalid("not-built", thrown, "a not-built refusal without next and await");
});

test("a skill stub stays out of the installer only while it is a stub (B-906/B-907 remove the skip)", () => {
  const skip = /NOT_INSTALLED = new Set\(\[([^\]]*)\]\)/.exec(read("src/agent-install.ts"));
  assert.ok(skip, "NOT_INSTALLED found");
  for (const name of ["story.md", "app.md"]) {
    if (!skip[1].includes(`"${name}"`)) continue;
    assert.match(read(`skills/ai-4-snow/${name}`), /not available yet/i, `${name} is real now: remove it from NOT_INSTALLED in src/agent-install.ts`);
  }
});
