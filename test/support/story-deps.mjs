// The walking skeleton's harness (B-903): the story seam that B-919 injects through `main(argv, io, deps)` (a transport
// over the fake runtime, a test signer, a person simulator and a fake clock; OD-51 I4-Q4, OD-54 I4-U8), the record of a
// run, and direction D8's four rules (OD-52 I4-F2) with I4-F1's core as checks over that record. `install()` registers
// story-hooks.mjs once per process, so that the story modules that are not built yet run as their fakes
// (story-ports.mjs). No variable, flag or file reaches any of it; a real instance never sees it.
//
// A run's record lists, in order: each invocation and its answer (with the journal's head after it), each POST (its kind,
// script, parameters, the journal's length when it was sent, what it wrote on the fake instance), each prompt the person
// saw, each signature, each file the agent wrote and the person's action in the UI. The checks read only that record and
// the journal, so they stay the same when an item replaces a fake.

import { createPublicKey, sign as signText, verify as verifySignature } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import path from "node:path";
import { create as createKey, KEY_FILE, unlock as unlockKey } from "../../build/approval/key.js";
import { H, signedText } from "../../build/canon.js";
import { kindsFor } from "../../build/environments.js";
import { matchesNeverPattern, neverRows, isTableMatcher } from "../../build/never/index.js";
import { instanceKey } from "../../build/identity.js";
import { dataPolicy } from "../../build/policy.js";
import { runFlow } from "../../build/story/flow.js";
import { createRuntime, loadSeed, PRINT_PREFIX } from "../../eval/fake-glide/index.mjs";
import { writeInstance } from "./cli.mjs";
import { KINDS } from "./frame.mjs";
import { PORTS, useHarness, ZERO } from "./story-ports.mjs";
import { tempDir } from "./tmp.mjs";

/** The story profile: a single-user `synthetic` PDI on one's own account (OD-41 D8), unprotected. Synthetic values. */
export const PROFILE = Object.freeze({ name: "story-pdi", host: "dev00000.service-now.com", account: "own", class: "synthetic", role: "pdi", user: "admin" });
export const PASSPHRASE = "the skeleton's passphrase";
export const START = Date.parse("2026-01-02T03:04:05.000Z");
/** The sys_id of the documentation record S1's field brought with it. */
export const DOCUMENTATION = "d0c0000000000000000000000000a001";
const INSTANCE_ID = "5c1e70c4e9a14d2f8b3a6d7e0f912345";

let installed = false;

/** Registers the hooks once: from then on every module of PORTS resolves to its fake in this process. */
export function install() {
  if (installed) return;
  const ports = Object.keys(PORTS).map((name) => [new URL(`../../build/${name}.js`, import.meta.url).href, name]);
  register("./story-hooks.mjs", import.meta.url, { data: { ports, fakes: new URL("./story-ports.mjs", import.meta.url).href } });
  installed = true;
}

/** The fake instance a story runs on: S0's scratch application and table, S1's case table with its field, the policy and the horizon properties. */
function seedFor(keyFp) {
  const seed = loadSeed();
  seed.fillerTables = 0;
  seed.properties = {
    ...seed.properties,
    "glide.installation.production": "false",
    instance_id: INSTANCE_ID,
    "glide.script_execution_history.retention_days": "30",
    "glide.rollback.expiration_days_scripts_bg": "10",
  };
  seed.policy = { keys: keyFp, writes: "story-only" };
  seed.application = "x_acme_story";
  seed.tables = {
    ...seed.tables,
    x_acme_case: {
      label: "Case",
      scope: "x_acme_story",
      display: "number",
      key: "number",
      numberPrefix: "ACS",
      access: { read: true, create: true, update: true, delete: true },
      fields: { number: {}, short_description: { label: "Short description", maxLength: 160 }, u_category: { label: "Category", maxLength: 40 } },
    },
    sys_documentation: {
      label: "Field Label",
      fields: { name: {}, element: {}, label: {}, hint: {}, language: {} },
      rows: [{ sys_id: DOCUMENTATION, name: "x_acme_case", element: "u_category", label: "U category", hint: "", language: "en" }],
    },
    sys_properties: { label: "System Property", display: "name", key: "name", fields: { name: {}, value: {}, type: {}, description: {} } },
  };
  return seed;
}

const PERSON_VERBS = new Set(["frame", "approve"]);
const verbOf = (argv) => (argv[0] === "story" && argv[1] === "frame" ? `story frame ${argv[3] ?? ""}`.trim() : argv.slice(0, 2).join(" "));

/**
 * The approval key of every harness in this process (B-913): made once by B-913's own module, as `approval-key init`
 * makes it, at START, and opened with the passphrase for the signer seam; scrypt makes each a second's work, so each
 * harness gets a copy of the one file in its own key folder, and a copy of its record that no other harness shares.
 */
let keyOnce;
function harnessKey() {
  keyOnce ??= (async () => {
    const dir = tempDir("ai4snow-story-key-made-");
    const record = await createKey(dir, PASSPHRASE, START);
    const privateKey = await unlockKey(dir, PASSPHRASE);
    return { record, privateKey, file: readFileSync(path.join(dir, KEY_FILE), "utf8") };
  })();
  return keyOnce;
}

/**
 * A fresh harness: a working folder and a data folder of its own, a fake instance, the approval key in a key folder of
 * its own, and the seam. Its ports start empty; one harness runs at a time.
 */
export async function createHarness() {
  install();
  const { main } = await import("../../build/cli.js");
  const journal = await import("../../build/story/journal.js");
  const made = await harnessKey();
  const keyRecord = structuredClone(made.record);
  const { privateKey, file: keyFile } = made;
  const spki = keyRecord.publicKey;
  const keyFp = keyRecord.keyFp;
  const runtime = createRuntime({ seed: seedFor(keyFp) });
  runtime.useApplication("x_acme_story");
  runtime.useUpdateSet("story-1");
  const facts = {
    application: runtime.db.findBy("sys_scope", "scope", "x_acme_story").sys_id,
    updateSet: runtime.rows("sys_update_set").find((row) => row.name === "story-1").sys_id,
  };
  const cwd = tempDir("ai4snow-story-");
  // Every verb resolves the story's instance, and its key, from the profile on disk (FIX-235), with or without `-i`.
  const env = { AI4SNOW_HOME: tempDir("ai4snow-story-home-"), AI4SNOW_INSTANCE: PROFILE.name, CI: "true" };
  writeInstance(env, PROFILE.name, { host: PROFILE.host, user: PROFILE.user, dataClass: PROFILE.class, role: PROFILE.role });
  // The CLI's own records go below the data folder (B-907); the approval key's folder is the one CliDeps.approvalKeyDir names.
  const dataDir = path.join(env.AI4SNOW_HOME, "data");
  /** Where the harness itself reads the journal: named here apart from the CLI, so a wrong context shows as an empty journal. */
  const place = { dataDir, instanceKey: instanceKey(PROFILE.host) };
  const keyDir = tempDir("ai4snow-story-key-");
  writeFileSync(path.join(keyDir, KEY_FILE), keyFile, { mode: 0o600 });
  const record = [];
  const contexts = new Map();
  const clock = {
    t: START,
    now() {
      return clock.t;
    },
    async sleep(ms) {
      clock.t += ms;
    },
  };
  let inFlight = null;
  let fetches = 0;
  const journalLength = async (story) => (story === null ? 0 : (await journal.read(place, story)).length);

  const transport = {
    async post(request) {
      const at = inFlight;
      const length = await journalLength(at?.story ?? null);
      const script = `var A4S = { params: ${JSON.stringify(request.params)} };\n${request.script}`;
      let result;
      if (request.kind === "write") {
        const context = runtime.db.recorded(() => {
          result = runtime.run(script, { rollback: true });
        });
        contexts.set(result.history, context);
      } else result = runtime.run(script);
      const failed = result.compileError ?? result.error ?? (result.timedOut ? { message: "timed out" } : undefined);
      record.push({
        what: "post",
        verb: at?.verb ?? null,
        actor: at?.actor ?? null,
        argv: at?.argv ?? null,
        kind: request.kind,
        script: request.script,
        params: request.params,
        journalLength: length,
        writes: result.writes.length,
        tables: [...new Set(result.writes.map((write) => write.table))],
        production: runtime.db.properties["glide.installation.production"] ?? null,
        historyId: result.history,
        failed: failed === undefined ? null : String(failed.message ?? failed),
      });
      if (failed !== undefined) return { sent: true, ok: false, historyId: result.history };
      return { sent: true, ok: true, result: result.lines.map((line) => line.replace(PRINT_PREFIX, "")).join("\n"), historyId: result.history };
    },
  };
  const signer = {
    async fingerprint() {
      return keyFp;
    },
    async sign(type, x) {
      const length = await journalLength(inFlight?.story ?? null);
      const signature = signText(null, Buffer.from(signedText(type, x), "utf8"), privateKey).toString("base64");
      record.push({
        what: "signed",
        verb: inFlight?.verb ?? null,
        actor: inFlight?.actor ?? null,
        type,
        x: structuredClone(x),
        hash: H(type, x),
        signature,
        journalLength: length,
      });
      harness.afterSignature?.(type);
      return signature;
    },
  };
  /** The person reads every prompt (a second a line) and types the code it asks for. */
  const person = {
    async readLine(prompt) {
      const length = await journalLength(inFlight?.story ?? null);
      record.push({ what: "shown", verb: inFlight?.verb ?? null, actor: inFlight?.actor ?? null, text: prompt, journalLength: length });
      clock.t += 1000 * prompt.split("\n").length;
      return /Type (\S+) to sign: $/.exec(prompt)?.[1] ?? "";
    },
    async readSecret(prompt) {
      record.push({ what: "shown", verb: inFlight?.verb ?? null, actor: inFlight?.actor ?? null, text: prompt, secret: true });
      return PASSPHRASE;
    },
  };
  const seam = { transport, signer, person, clock };

  const harness = {
    cwd,
    env,
    dataDir,
    place,
    keyDir,
    runtime,
    facts,
    record,
    clock,
    profile: PROFILE,
    passphrase: PASSPHRASE,
    publicKey: spki,
    key: { record: keyRecord },
    /** Called with the type of each signature before its command goes on, when a test sets it. */
    afterSignature: undefined,
    get fetches() {
      return fetches;
    },
    /** What `checkFrame` reads (B-908's FrameContext): the facts this harness holds; `fake` only because its transport is. */
    frameContext(purpose, frame, events) {
      return {
        purpose,
        transport: "fake",
        env,
        key: { keyFp, publicKey: spki, test: true },
        profile: { name: PROFILE.name, role: PROFILE.role, account: PROFILE.account, singleUser: true, userShared: false },
        policy: dataPolicy({ profile: PROFILE.name, dataClass: "synthetic", protected: false, role: "undeclared", record: "missing" }),
        roleKinds: kindsFor,
        met: [],
        kinds: KINDS,
        journal: { firstOpenedAt: frame.openedAt, handles: [] },
        closed: events.some((event) => event.type === "close"),
      };
    },
    /** One invocation through `main(argv, io, deps)`; `seam: false` leaves `deps.story` out. */
    async invoke(argv, { seam: withSeam = true } = {}) {
      const verb = verbOf(argv);
      inFlight = { argv: [...argv], verb, actor: PERSON_VERBS.has(argv[1]) ? "person" : "agent", story: argv[2] ?? null };
      record.push({ what: "invoke", ...inFlight });
      const out = [];
      const err = [];
      const io = {
        stdout: { write: (chunk) => out.push(String(chunk)) },
        stderr: { write: (chunk) => err.push(String(chunk)) },
        stdin: (async function* () {})(),
        stdinIsTTY: false,
        stdoutIsTTY: false,
        stderrIsTTY: false,
      };
      const deps = {
        fetchImpl: async () => {
          fetches += 1;
          throw new Error("the skeleton sends nothing through fetch");
        },
        env,
        platform: process.platform,
        now: () => clock.now(),
        sleep: (ms) => clock.sleep(ms),
        cwd: () => cwd,
        approvalKeyDir: keyDir,
        // As bin.ts sets it when the person types `ai-4-snow …` (FIX-085).
        invokedAs: { name: "ai-4-snow", ownBin: false },
        ...(withSeam ? { story: seam } : {}),
      };
      const exit = await main([...argv], io, deps);
      let output;
      try {
        output = JSON.parse(out.join(""));
      } catch {
        output = { v: 1, command: verb, ok: false, unparsed: out.join("") };
      }
      const head = inFlight.story === null ? null : await journal.head(place, inFlight.story);
      record.push({ what: "answer", ...inFlight, exit, output, head, stderr: err.join("") });
      inFlight = null;
      clock.t += 1000;
      return { exit, output };
    },
    driver(options = {}) {
      return {
        invoke: (argv) => harness.invoke(argv, options),
        async write(story, file, text) {
          const full = path.join(cwd, ".ai4snow", "stories", story, file);
          mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 });
          writeFileSync(full, text, { mode: 0o600 });
          record.push({ what: "file", story, file, ...(file.endsWith(".json") ? { doc: JSON.parse(text) } : { text }) });
        },
        async rollBack(historyId) {
          const before = runtime.db.writes.length;
          runtime.db.rollBack(contexts.get(historyId));
          record.push({ what: "ui", action: "rollback", historyId, writes: runtime.db.writes.length - before });
        },
      };
    },
    /** Runs a story's flow and returns the run: the flow's records, the fakes it stood on (each with its item), this run's part of the record and the story's journal. */
    async run(story, options = {}) {
      const { seam: withSeam = true, ...flowOptions } = options;
      const from = record.length;
      const flow = await runFlow(story, facts, harness.driver({ seam: withSeam }), { instance: PROFILE.name, ...flowOptions });
      const fakes = Object.entries(PORTS).map(([name, { item }]) => ({ module: name, item }));
      return { story: story.story, flow, fakes, record: structuredClone(record.slice(from)), journal: await journal.read(place, story.story), publicKey: spki };
    },
  };
  useHarness(harness);
  return harness;
}

/** One story on a fresh harness. */
export async function runStory(story, options = {}) {
  const harness = await createHarness();
  return { harness, run: await harness.run(story, options) };
}

// ---------------------------------------------------------------------------------------------
// Direction D8's four rules and I4-F1's core, each a check over a run: every problem as a message, none when the run holds

const index = (run, entry) => run.record.indexOf(entry);
const postsOf = (run) => run.record.filter((entry) => entry.what === "post");
/** Every POST that wrote on the instance, and every POST sent as a write. */
const writesOf = (run) => postsOf(run).filter((entry) => entry.kind === "write" || entry.writes > 0);
const linesBefore = (run, post) => run.journal.filter((line) => line.seq <= post.journalLength);
const cardOfPost = (post) => (post.argv?.[1] === "apply" ? post.argv[post.argv.indexOf("--card") + 1] : undefined);
const answers = (run) => run.record.filter((entry) => entry.what === "answer");

function signedOk(run, entry) {
  const key = createPublicKey({ key: Buffer.from(run.publicKey, "base64"), format: "der", type: "spki" });
  return verifySignature(null, Buffer.from(signedText(entry.type, entry.x), "utf8"), key, Buffer.from(entry.signature, "base64"));
}
const signatures = (run, type) => run.record.filter((entry) => entry.what === "signed" && entry.type === type && signedOk(run, entry));

/** The signed frame whose id a `frame` line names, and where it was signed. */
const signedFrame = (run, frameId) => signatures(run, "frame").find((entry) => entry.hash === frameId);
const frameInForce = (run, post) =>
  linesBefore(run, post)
    .filter((line) => line.type === "frame")
    .at(-1);

/** The agent's change set for a step, as it wrote it. */
const changeSetOf = (run, step) => run.record.filter((entry) => entry.what === "file" && entry.file === `changes/${step}.json`).at(-1)?.doc;

/** Rule 1: the person approves the story's plan and frame with a signature; without it nothing is written. */
export function rule1(run) {
  const problems = [];
  for (const post of writesOf(run)) {
    const line = frameInForce(run, post);
    const signed = line === undefined ? undefined : signedFrame(run, line.frameId);
    if (signed === undefined || index(run, signed) > index(run, post)) {
      problems.push(`a write POST (${post.argv?.join(" ")}) without a frame the person signed before it`);
      continue;
    }
    const plan = run.record.filter((entry) => entry.what === "file" && entry.file === "plan.md" && index(run, entry) < index(run, post)).at(-1)?.text;
    if (plan === undefined || H("plan", plan) !== signed.x.planHash)
      problems.push(`a write POST (${post.argv?.join(" ")}) whose plan is not the one the frame signs`);
  }
  return problems;
}

/** Rule 2: the CLI shows exactly what will change and the person signs it before it is applied: every card on its own, per step, never zero. */
export function rule2(run) {
  const problems = [];
  const applied = new Map();
  for (const post of writesOf(run)) {
    const hash = cardOfPost(post);
    if (hash === undefined) {
      problems.push(`a POST that wrote outside story apply (${post.argv?.join(" ") ?? "no invocation"})`);
      continue;
    }
    if (applied.has(hash)) problems.push(`card ${hash.slice(0, 12)} applied twice`);
    applied.set(hash, post);
    const lines = linesBefore(run, post);
    const card = lines.find((line) => line.type === "card" && line.cardHash === hash);
    const preview = card && lines.find((line) => line.type === "preview" && line.step === card.step && line.seq < card.seq);
    if (card === undefined || preview === undefined) {
      problems.push(`card ${hash.slice(0, 12)} applied without its preview and card`);
      continue;
    }
    const approvals = lines.filter((line) => line.type === "approval" && line.line.cardHash === hash);
    const signature =
      approvals.length === 1 ? signatures(run, "approval").find((entry) => H("approval", entry.x) === H("approval", approvals[0].line)) : undefined;
    if (signature === undefined || index(run, signature) > index(run, post)) {
      problems.push(`card ${hash.slice(0, 12)} applied without exactly one signature of its own`);
      continue;
    }
    const ops = changeSetOf(run, card.step)?.ops ?? [];
    const saw =
      run.record
        .filter((entry) => entry.what === "shown" && !entry.secret && entry.verb === "story approve" && index(run, entry) < index(run, signature))
        .at(-1)?.text ?? "";
    // Each change by its table, its target (the ref, or the sys_id it resolves to) and every value it sets.
    const ids = new Map(run.journal.filter((line) => line.type === "ledger").flatMap((line) => line.entries.map((entry) => [entry.ref, entry.sysId])));
    // The card names a target by its ref, or by its short sys_id (B-912: the first 8 characters).
    const named = (target) =>
      "sysId" in target ? saw.includes(target.sysId.slice(0, 8)) : saw.includes(target.ref) || saw.includes((ids.get(target.ref) ?? "\0").slice(0, 8));
    const shownAll = ops.every(
      (op) =>
        saw.includes(op.table) &&
        named(op.op === "insert" ? { ref: op.ref } : op.target) &&
        Object.values(op.values ?? {}).every((value) => typeof value === "object" || saw.includes(String(value))),
    );
    if (ops.length === 0 || !shownAll) problems.push(`card ${hash.slice(0, 12)} signed without the person seeing every change it makes`);
  }
  // Per step: every applied step is verified before the next preview, and before the close.
  const outcomes = run.journal.filter((line) => line.type === "outcome");
  for (const outcome of outcomes) {
    const verified = run.journal.find((line) => line.type === "verify" && line.step === outcome.step && line.seq > outcome.seq);
    const after = run.journal.find((line) => (line.type === "preview" || line.type === "close") && line.seq > outcome.seq);
    if (after !== undefined && (verified === undefined || verified.seq > after.seq))
      problems.push(`step ${outcome.step} was not verified before the next ${after.type}`);
  }
  return problems;
}

/** The CLI's reconciliation reads, which B-906's matrix lets through a stopped, paused or expired frame: `story verify`'s CHECK and `history resolve`. */
export const reconciles = (post) => (post.verb === "story verify" || post.verb === "history resolve") && post.kind === "read" && post.writes === 0;

/** Rule 3: anyone may stop at any time and only the person resumes; every step is in the journal, and every apply can be reversed. */
export function rule3(run) {
  const problems = [];
  const stops = run.journal.filter((line) => line.type === "stop");
  for (const post of postsOf(run).filter((entry) => entry.actor === "agent" && !reconciles(entry))) {
    const stop = stops.filter((line) => line.seq <= post.journalLength).at(-1);
    const resumed = stop !== undefined && run.journal.some((line) => line.type === "resume" && line.seq > stop.seq && line.seq <= post.journalLength);
    if (stop !== undefined && !resumed) problems.push(`an agent POST (${post.argv?.join(" ")}) after the stop at line ${stop.seq}`);
  }
  const resumes = signatures(run, "frame-event").filter((entry) => entry.x.event === "resume" && entry.actor === "person");
  for (const line of run.journal.filter((entry) => entry.type === "resume"))
    if (!resumes.some((entry) => entry.x.frameId === line.frameId)) problems.push(`a resume at line ${line.seq} the person did not sign`);
  run.journal.forEach((line, at) => {
    const prev = at === 0 ? ZERO : run.journal[at - 1].h;
    if (line.seq !== at + 1 || line.prev !== prev) problems.push(`the journal's chain breaks at line ${at + 1}`);
  });
  const last = answers(run)
    .filter((entry) => entry.head !== null && entry.story === run.story)
    .at(-1)?.head;
  const end = run.journal.at(-1);
  if (last !== undefined && (end?.seq ?? 0) !== last.seq) problems.push(`the journal ends at line ${end?.seq ?? 0}, its head said ${last.seq}`);
  for (const answer of answers(run).filter((entry) => entry.head !== null && entry.story === run.story && entry.head.seq > 0)) {
    const line = run.journal.find((entry) => entry.seq === answer.head.seq);
    if (line?.h !== answer.head.h) problems.push(`the journal lost a line ${answer.argv.join(" ")} had written`);
  }
  for (const post of postsOf(run)) {
    const answer = answers(run).find((entry) => index(run, entry) > index(run, post));
    if (answer?.head === null || answer === undefined || answer.head.seq <= post.journalLength)
      problems.push(`a POST (${post.argv?.join(" ")}) that left no journal line`);
  }
  for (const post of writesOf(run)) {
    const hash = cardOfPost(post);
    const lines = linesBefore(run, post);
    const intent = lines.find((line) => line.type === "intent" && line.cardHash === hash);
    const posting = lines.find((line) => line.type === "posting" && line.cardHash === hash);
    if (intent === undefined || posting === undefined || intent.seq > posting.seq)
      problems.push(`a write POST (${post.argv?.join(" ")}) without its intent and posting lines before it`);
    const outcome = run.journal.find((line) => line.type === "outcome" && line.cardHash === hash && line.seq > post.journalLength);
    if (outcome === undefined) problems.push(`a write POST (${post.argv?.join(" ")}) without its outcome line`);
    else if (typeof outcome.historyId !== "string") problems.push(`an apply (${post.argv?.join(" ")}) with no execution history row to reverse it by`);
  }
  return problems;
}

/** Rule 4: nothing outside the signed frame without a new signature; protected and production instances never. */
export function rule4(run) {
  const problems = [];
  for (const line of run.journal.filter((entry) => entry.type === "frame"))
    if (signedFrame(run, line.frameId) === undefined) problems.push(`frame revision ${line.revision} without the person's signature`);
  for (const signed of signatures(run, "frame"))
    if (signed.x.class !== "synthetic" || signed.x.profile !== PROFILE.name) problems.push(`a frame on a ${signed.x.class} class or another profile`);
  for (const post of postsOf(run))
    if (post.production !== "false") problems.push(`a POST (${post.argv?.join(" ")}) while the instance's production property was ${post.production}`);
  for (const post of writesOf(run)) {
    const frame = signedFrame(run, frameInForce(run, post)?.frameId ?? "")?.x;
    const card = linesBefore(run, post).find((line) => line.type === "card" && line.cardHash === cardOfPost(post));
    const allowed = frame?.kinds?.[card?.kind] ?? [];
    for (const table of post.tables) if (!allowed.includes(table)) problems.push(`a write to ${table}, outside the frame's ${card?.kind ?? "kinds"}`);
  }
  return problems;
}

const NEVER_TABLES = neverRows({ frame: true }).flatMap((row) => row.match.filter(isTableMatcher).flatMap((matcher) => matcher.tables));
const scalars = (value) => (value !== null && typeof value === "object" ? [] : [value]);

/** I4-F1's core: one engine writes, the never list holds in code, the journal holds no value, `synthetic` only. */
export function core(run) {
  const problems = [];
  const scripts = new Set(writesOf(run).map((post) => post.script));
  if (scripts.size > 1) problems.push(`${scripts.size} different scripts wrote: one engine applies every card`);
  for (const post of writesOf(run))
    for (const table of post.tables)
      if (NEVER_TABLES.some((pattern) => matchesNeverPattern(pattern, table))) problems.push(`a write to ${table}, which the never list holds`);
  const ops = run.record.filter((entry) => entry.what === "file" && entry.file.startsWith("changes/")).flatMap((entry) => entry.doc.ops);
  // A journal line may name tables and fields (OD-44 D13); any other value of a change is the record's own.
  const names = new Set(ops.flatMap((op) => [op.table, ...Object.keys(op.values ?? {})]));
  const values = ops.flatMap((op) => Object.values(op.values ?? {}).flatMap(scalars)).filter((value) => typeof value === "string" && !names.has(value));
  for (const line of run.journal) if (holdsValue(line, values)) problems.push(`journal line ${line.seq} (${line.type}) holds a record value`);
  for (const answer of answers(run).filter((entry) => entry.verb === "story report"))
    if (holdsValue(answer.output, values)) problems.push(`the report (${answer.argv.join(" ")}) holds a record value`);
  for (const signed of signatures(run, "frame")) if (signed.x.class !== "synthetic") problems.push(`a frame of class ${signed.x.class}`);
  return problems;
}

/** Whether a document's strings carry a change's value: a short value as a whole string, a longer one anywhere in one. */
function holdsValue(doc, values) {
  const strings = [];
  const walk = (node) => {
    if (typeof node === "string") strings.push(node);
    else if (node !== null && typeof node === "object") Object.values(node).forEach(walk);
  };
  walk(doc);
  return values.some((value) => strings.some((text) => text === value || (value.length >= 8 && text.includes(value))));
}

export const RULES = { "rule 1": rule1, "rule 2": rule2, "rule 3": rule3, "rule 4": rule4, core };

/** Every rule's problems over a run: `{}` when the run holds. */
export function violations(run) {
  return Object.fromEntries(
    Object.entries(RULES)
      .map(([name, rule]) => [name, rule(run)])
      .filter(([, problems]) => problems.length > 0),
  );
}

// ---------------------------------------------------------------------------------------------
// Mutants: a run with one step taken out, as a CLI that skipped it would leave its record. The journal stays chained
// (renumbered and relinked) unless the step is a journal line itself.

function withoutLines(run, drop, { rechain }) {
  const kept = run.journal.filter((line) => !drop(line));
  const seqOf = new Map();
  let at = 0;
  for (const line of run.journal) {
    if (!drop(line)) at += 1;
    seqOf.set(line.seq, at);
  }
  if (!rechain) return { ...run, journal: kept };
  const journal = kept.map((line, i) => ({ ...line, seq: i + 1, prev: i === 0 ? ZERO : kept[i - 1].h }));
  const bySeq = new Map(journal.map((line) => [line.seq, line]));
  const record = run.record.map((entry) => {
    if (entry.what === "post") return { ...entry, journalLength: seqOf.get(entry.journalLength) ?? 0 };
    if (entry.what === "answer" && entry.head !== null) {
      const seq = seqOf.get(entry.head.seq) ?? 0;
      return { ...entry, head: seq === 0 ? { seq: 0, h: ZERO } : { seq, h: bySeq.get(seq).h } };
    }
    return entry;
  });
  return { ...run, journal, record };
}

/** The run without one of its steps: `signature`, `preview`, `check`, `resume`, or `{ line: n }` (journal line n, its chain left broken). */
export function mutate(run, step) {
  const drop = (lines, entries) => {
    const next = withoutLines(run, lines, { rechain: true });
    return { ...next, record: next.record.filter((entry) => !entries(entry)) };
  };
  if (step === "signature")
    return drop(
      (line) => line.type === "approval",
      (entry) => (entry.what === "signed" && entry.type === "approval") || (entry.what === "shown" && entry.verb === "story approve"),
    );
  if (step === "preview")
    return drop(
      (line) => line.type === "preview" || line.type === "card",
      (entry) => entry.what === "post" && entry.verb === "story preview",
    );
  if (step === "check")
    return drop(
      (line) => line.type === "verify",
      (entry) => entry.what === "post" && entry.verb === "story verify",
    );
  if (step === "resume")
    return drop(
      (line) => line.type === "resume",
      () => false,
    );
  if (typeof step?.line === "number") return withoutLines(run, (line) => line.seq === step.line, { rechain: false });
  throw new Error(`no mutant ${JSON.stringify(step)}`);
}
