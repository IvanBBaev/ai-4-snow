// The walking skeleton's ports (B-903): a typed fake for every story module the skeleton reaches that is not built yet, each
// with the item that fills it, and the stand-in verbs for the `story` commands that are not built yet. Under
// story-hooks.mjs, a process that installs the skeleton (story-deps.mjs) loads a row's fake wherever its module is imported;
// the CLI without the hooks refuses the module's stub `not-built`, as before. The fakes keep B-902's contracts and add what
// the skeleton needs: a journal that chains its lines, a fold, a card and its hash, and engines whose scripts run on the
// fake runtime with their parameters only in `A4S.params`.
//
// The item that fills a module deletes its row in PORTS: test/story/skeleton.test.js fails while a row names a module that
// is built, and the skeleton fails, naming the item, where it reaches a stub that has no row. Synthetic values only.

import { randomBytes, verify as verifySignature, createPublicKey } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { H, signedText } from "../../build/canon.js";
import { CliError, EXIT, UsageError } from "../../build/errors.js";
import { instanceKey } from "../../build/identity.js";
import { NEVER_LIST } from "../../build/never/index.js";
import { checkFrame, frameId, horizon } from "../../build/story/frame.js";
import { planFields } from "../../build/story/flow.js";
import { storyFolder, storyInstance, storyPlace } from "../../build/story/instance.js";
import { productionInFrame } from "../../build/story/production.js";
import { SIGNATURE_LABEL } from "../../build/story/labels.js";
import { APPROVAL_LIFE_MS, BUDGET_V1, FRAME_LIFE_MS, KIND_NAMES, ROW_DECISIONS, STEP_DECISIONS } from "../../build/story/types.js";
import { packageVersion } from "../../build/version.js";
import refusals from "../../build/story/data/refusals.v1.json" with { type: "json" };
import { fake as guardFake } from "../story/fakes/guard.js";

const ZERO = "0".repeat(64);
const HEX64 = /^[0-9a-f]{64}$/;
const iso = (ms) => new Date(ms).toISOString();
const nonce = () => randomBytes(16).toString("hex");
const cli = (rest) => `ai-4-snow story ${rest}`;

/** A module under build/, as the hooks give it: its fake while its row is in PORTS, else the module itself. */
const port = (name) => import(new URL(`../../build/${name}.js`, import.meta.url).href);

/** The run in flight: story-deps.mjs's harness (its seam, profile, key and frame context). One at a time. */
let harness = null;

export function useHarness(next) {
  harness = next;
  journals.clear();
  ledgers.clear();
}

const need = () => {
  if (harness === null) throw new Error("the skeleton's ports run only under story-deps.mjs's harness");
  return harness;
};

// ---------------------------------------------------------------------------------------------
// Two folders (OD-41 D2): the agent's draft and change sets in `.ai4snow/stories/<id>/` of the working folder, and the
// CLI's own records (frame revisions, cards, approvals) in the store's folder that `story/store` names (B-907 item 6)

const draftDir = (cwd, story) => path.join(cwd, ".ai4snow", "stories", story);
/** card.v1's pattern of a step's name (StepName, FIX-236): its change set's file is `changes/<step>.json` in the story's folder. */
const STEP_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/**
 * Where the verb's stories live, from its context alone (FIX-235). These stand-ins take the context's early read of `-i`,
 * as the flow's arguments are well formed; a real verb passes the `-i` of its own strict parse (`storyInstance`).
 */
const placeOf = (ctx) => storyPlace(ctx, storyInstance(ctx));
const storeDir = async (place, story) => (await port("story/store")).storyDir(place, story);
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
function writeJson(file, doc) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
}
/** The story's latest frame revision, `frame.r<rev>.json` (B-915 item 3), or null. */
async function frameOf(place, story) {
  const dir = await storeDir(place, story);
  const revisions = readdirSync(dir)
    .map((name) => /^frame\.r(\d+)\.json$/.exec(name)?.[1])
    .filter((rev) => rev !== undefined)
    .map(Number);
  return revisions.length === 0 ? null : readJson(path.join(dir, `frame.r${Math.max(...revisions)}.json`));
}

// ---------------------------------------------------------------------------------------------
// The answers: every story output carries one `next` and an `await` (OD-55 I4-Q18)

const awaiting = (who, command, why, until = null) => ({ who, command, why, until });
const answer = (command, story, fields, next, wait) => ({ v: 1, command, ok: true, story, ...fields, next, await: wait });

/** A typed refusal as the verb's answer: nothing sent, `ran: "no"`. */
function refused(command, story, refusal, message) {
  const stopped = refusal.kind === "failure" && refusal.reason === "stopped";
  const shape =
    refusal.kind === "precondition"
      ? { failure: "precondition", precondition: { kind: refusal.reason }, reason: refusal.reason }
      : refusal.kind === "failure"
        ? { failure: refusal.reason }
        : refusal.kind === "busy"
          ? { failure: "busy" }
          : { failure: refusal.kind, reason: refusal.reason };
  const wait = stopped ? awaiting("person", cli(`frame ${story} resume`), "the story is stopped") : awaiting("person", null, message);
  const next = stopped ? `the story is stopped: tell the user; only the person resumes it with ${cli(`frame ${story} resume`)}` : `tell the user: ${message}`;
  return { v: 1, command, ok: false, story, message, ...shape, ran: "no", next, await: wait };
}

const valueOf = (args, flag) => {
  const at = args.indexOf(flag);
  return at === -1 ? undefined : args[at + 1];
};

// ---------------------------------------------------------------------------------------------
// The journal and the store (B-907): append-only, chained; ids, counts, lengths, field names and hashes only

/** Each story's lines, by its folder: another data folder or instance is another journal. */
const journals = new Map();
const lineHash = (line) => H("journal-line", line);

const journal = {
  async append(place, story, body, nowMs) {
    const at = storyFolder(place, story);
    const lines = journals.get(at) ?? [];
    const line = { v: 1, seq: lines.length + 1, at: iso(nowMs), epoch: 1, ...body, prev: lines.at(-1)?.h ?? ZERO };
    const event = { ...line, h: lineHash(line) };
    journals.set(at, [...lines, event]);
    return structuredClone(event);
  },
  async read(place, story) {
    const lines = journals.get(storyFolder(place, story)) ?? [];
    lines.forEach(({ h, ...line }, index) => {
      const prev = index === 0 ? ZERO : lines[index - 1].h;
      if (line.seq !== index + 1 || line.prev !== prev || h !== lineHash(line)) throw new Error(`the journal of ${story} is broken at line ${index + 1}`);
    });
    return structuredClone(lines);
  },
  async head(place, story) {
    const last = (journals.get(storyFolder(place, story)) ?? []).at(-1);
    return last === undefined ? { seq: 0, h: ZERO } : { seq: last.seq, h: last.h };
  },
};

/** B-907 item 6's story folder, outside `.ai4snow/`, below the place the verb's context gives. */
const store = {
  storyDir(place, story) {
    const dir = storyFolder(place, story);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  },
  async list(place) {
    const root = path.join(place.dataDir, "stories", place.instanceKey);
    return existsSync(root) ? readdirSync(root) : [];
  },
  async exists(place, story) {
    return existsSync(storyFolder(place, story));
  },
};

// ---------------------------------------------------------------------------------------------
// The state (B-906): the fold, what a verb may do in a state, and the one `next` of a state

function nextOf(state) {
  const id = state.story;
  const { frame } = state;
  const last = state.steps.at(-1);
  if (frame.state === "stopped")
    return {
      next: `the story is stopped: tell the user; only the person resumes it with ${cli(`frame ${id} resume`)}`,
      await: awaiting("person", cli(`frame ${id} resume`), "the story is stopped"),
    };
  if (frame.frameId === null)
    return {
      next: `write the plan, then ask the person to open the frame: ${cli(`frame ${id} open`)}`,
      await: awaiting("person", cli(`frame ${id} open`), "the person signs the plan and the frame"),
    };
  if (frame.state === "closed") return { next: cli(`report ${id}`), await: awaiting("agent", cli(`report ${id}`), "the story is closed") };
  if (last?.state === "previewed")
    return {
      next: `ask the person to sign the card: ${cli(`approve ${id} --card <hash>`)}`,
      await: awaiting("person", cli(`approve ${id} --card <hash>`), "the person signs every card on its own"),
    };
  if (last?.state === "approved")
    return { next: cli(`apply ${id} --card <hash>`), await: awaiting("agent", cli(`apply ${id} --card <hash>`), "the card is signed") };
  if (last?.state === "applied") return { next: cli(`verify ${id}`), await: awaiting("agent", cli(`verify ${id}`), "every applied step is verified first") };
  return {
    next: `write the next change set, then ${cli(`preview ${id} --changes <file>`)}; once every step is verified the person closes the frame`,
    await: awaiting("agent", null, "the step is verified"),
  };
}

// A step exists from its first card line (FIX-236): a preview whose card was refused names no step.
const STEP_AFTER = { approval: "approved", intent: "intent", posting: "posting", void: "void" };

const machine = {
  REFUSAL_TABLE: refusals,
  fold(events, nowMs) {
    const frame = { state: "closed", frameId: null, expiresAt: null };
    const steps = new Map();
    for (const event of events) {
      if (event.type === "frame") Object.assign(frame, { state: "active", frameId: event.frameId, expiresAt: event.expiresAt });
      else if (event.type === "stop" && (frame.state !== "closed" || frame.frameId === null)) frame.state = "stopped";
      else if (event.type === "pause") frame.state = "paused";
      else if (event.type === "resume" && (frame.state === "stopped" || frame.state === "paused")) frame.state = "active";
      else if (event.type === "close") frame.state = "closed";
      // A step's place is that of its latest card line (FIX-236): a new card of a step makes it the current one.
      else if (event.type === "card") {
        steps.delete(event.step);
        steps.set(event.step, "previewed");
      } else if (!steps.has(event.step)) continue;
      else if (event.type in STEP_AFTER) steps.set(event.step, STEP_AFTER[event.type]);
      else if (event.type === "outcome") steps.set(event.step, event.result === "applied" ? "applied" : event.result === "unknown" ? "unknown" : "failed");
      else if (event.type === "verify") steps.set(event.step, event.result === "verified" ? "verified" : "unverified");
    }
    if (frame.state === "active" && frame.expiresAt !== null && nowMs >= Date.parse(frame.expiresAt)) frame.state = "expired";
    const state = { story: "", frame, steps: [...steps].map(([step, value]) => ({ step, state: value })) };
    return { ...state, ...nextOf(state) };
  },
  /** B-906 item 4's matrix: a stopped, paused or expired frame refuses the agent's preview and apply, and lets the CLI's reconciliation read (the CHECK) through. */
  guard(state, verb) {
    const { frame } = state;
    const open = state.steps.filter(({ state: value }) => ["approved", "intent", "posting", "applied", "unknown", "unverified"].includes(value));
    const waiting = state.steps.some(({ state: value }) => value === "applied");
    if (["new", "status", "report", "stop"].includes(verb)) return null;
    if (verb === "frame open") return frame.frameId === null && frame.state !== "stopped" ? null : { kind: "precondition", reason: "frame" };
    if (verb === "frame resume") return frame.state === "stopped" || frame.state === "paused" ? null : { kind: "precondition", reason: "frame" };
    if (verb === "frame close") return frame.frameId !== null && frame.state !== "closed" ? null : { kind: "precondition", reason: "frame" };
    if (verb === "verify" && frame.frameId !== null && frame.state !== "closed") return waiting ? null : { kind: "precondition", reason: "plan" };
    if (frame.state === "stopped") return { kind: "failure", reason: "stopped" };
    if (frame.state === "expired") return { kind: "frame", reason: "expired" };
    if (frame.frameId === null || frame.state !== "active") return { kind: "precondition", reason: "frame" };
    if (verb === "preview") return open.length === 0 ? null : { kind: "precondition", reason: "plan" };
    if (verb === "approve") return state.steps.at(-1)?.state === "previewed" ? null : { kind: "precondition", reason: "approval" };
    if (verb === "apply") return state.steps.at(-1)?.state === "approved" ? null : { kind: "precondition", reason: "approval" };
    return null;
  },
};

const next = { next: (state) => nextOf(state) };

// ---------------------------------------------------------------------------------------------
// The change set (B-909) and the card (B-912)

const TOP = new Set(["changeset", "story", "phase", "kind", "ops", "reserved"]);
function checkValue(value, where) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) throw new UsageError(`${where}: a number must be an integer`);
  if (typeof value === "string" && /javascript:/i.test(value)) throw new UsageError(`${where}: javascript: makes the operation code`);
  if (value !== null && typeof value === "object" && (typeof value.ref !== "string" || Object.keys(value).length !== 1))
    throw new UsageError(`${where}: a value is a scalar or {ref}`);
}

const changeset = {
  parse(text) {
    let doc;
    try {
      doc = JSON.parse(text);
    } catch {
      throw new UsageError("the change set is not JSON");
    }
    if (doc?.changeset !== 1 || typeof doc.story !== "string" || typeof doc.phase !== "string" || !KIND_NAMES.includes(doc.kind))
      throw new UsageError("not a changeset.v1 document");
    for (const key of Object.keys(doc)) if (!TOP.has(key)) throw new UsageError(`unknown field ${key}`);
    if (!Array.isArray(doc.ops) || doc.ops.length === 0) throw new UsageError("a change set has operations");
    for (const [index, op] of doc.ops.entries()) {
      if (!["insert", "update", "remove"].includes(op?.op)) throw new UsageError(`ops[${index}]: ${String(op?.op)} is not an operation`);
      for (const [field, value] of Object.entries(op.values ?? {})) checkValue(value, `ops[${index}].${field}`);
    }
    return doc;
  },
  insertId: (storyUid, table, ref) => H("insert-id", [storyUid, table, ref]).slice(0, 32),
};

// ---------------------------------------------------------------------------------------------
// The engines (B-911, B-916, B-918) and their scripts: ES5, every read bounded, parameters only in A4S.params

const PREVIEW_SCRIPT = [
  "var t = JSON.parse(A4S.params.targets);",
  "var out = { free: 0, taken: 0, found: 0, gone: 0, records: [] };",
  "for (var i = 0; i < t.length; i++) {",
  "  var gr = new GlideRecord(t[i].table);",
  "  var hit = gr.get(t[i].sysId);",
  "  if (t[i].op === 'insert') { if (hit) out.taken++; else out.free++; } else { if (hit) out.found++; else out.gone++; }",
  "  var rec = { mod: null, before: {} };",
  "  if (hit && t[i].op !== 'insert') {",
  "    rec.mod = parseInt(gr.getValue('sys_mod_count'), 10) || 0;",
  "    var f = t[i].fields || [];",
  "    for (var j = 0; j < f.length; j++) { var v = gr.getValue(f[j]); rec.before[f[j]] = v === null || v === undefined ? null : String(v); }",
  "  }",
  "  out.records.push(rec);",
  "}",
  "gs.print(JSON.stringify(out));",
].join("\n");

export const APPLY_SCRIPT = [
  "var ops = JSON.parse(A4S.params.ops);",
  "var applied = 0;",
  "for (var i = 0; i < ops.length; i++) {",
  "  var op = ops[i];",
  "  var gr = new GlideRecord(op.table);",
  "  if (op.op === 'insert') {",
  "    gr.initialize();",
  "    gr.setNewGuidValue(op.sysId);",
  "    for (var f in op.values) gr.setValue(f, op.values[f]);",
  "    if (!gr.insert()) break;",
  "  } else {",
  "    if (!gr.get(op.sysId)) break;",
  "    if (op.op === 'update') { for (var g in op.values) gr.setValue(g, op.values[g]); gr.update(); } else gr.deleteRecord();",
  "  }",
  "  applied++;",
  "}",
  "gs.print(JSON.stringify({ applied: applied }));",
].join("\n");

const CHECK_SCRIPT = [
  "var c = JSON.parse(A4S.params.checks);",
  "var out = { ok: 0, bad: 0 };",
  "for (var i = 0; i < c.length; i++) {",
  "  var gr = new GlideRecord(c[i].table);",
  "  var hit = gr.get(c[i].sysId);",
  "  var good = c[i].op === 'remove' ? !hit : hit;",
  "  if (good && c[i].op !== 'remove') for (var f in c[i].values) if (String(gr.getValue(f)) !== String(c[i].values[f])) good = false;",
  "  if (good) out.ok++; else out.bad++;",
  "}",
  "gs.print(JSON.stringify(out));",
].join("\n");

const OPENING_PROPERTIES = [
  "glide.installation.production",
  "ai4snow.policy",
  "instance_id",
  "glide.buildtag",
  "glide.script_execution_history.retention_days",
  "glide.rollback.expiration_days_scripts_bg",
];
const OPENING_SCRIPT = [
  "var names = JSON.parse(A4S.params.properties);",
  "var out = { properties: {} };",
  "for (var i = 0; i < names.length; i++) { var v = gs.getProperty(names[i]); out.properties[names[i]] = v === null || v === undefined ? null : String(v); }",
  "out.user = String(gs.getUserName());",
  "out.application = String(gs.getCurrentApplicationId());",
  "out.updateSet = String(gs.getPreference('sys_update_set'));",
  "gs.print(JSON.stringify(out));",
].join("\n");

/** One POST through the seam's transport, its result document parsed; a POST that did not answer is a refusal. */
async function post(ctx, kind, script, params) {
  const h = need();
  const reply = await ctx.deps.transport.post({ kind, instance: ctx.instance, account: h.profile.user, script, params, nonce: nonce() });
  if (!reply.sent || !reply.ok || typeof reply.result !== "string")
    throw new CliError(`the ${kind} POST did not answer`, EXIT.unknown, "unknown", undefined, { ran: "unknown" });
  return { doc: JSON.parse(reply.result.split("\n").at(-1)), historyId: reply.historyId };
}

/** The story's ops with ids: an insert at `insertId`, a `{ref}` at the story's insert of that ref (journaled or in this set). */
async function resolveOps(place, story, storyUid, changeSet) {
  const { insertId } = await port("story/changeset");
  const { read } = await port("story/journal");
  const known = new Map();
  for (const event of await read(place, story))
    if (event.type === "ledger") for (const entry of event.entries) if (entry.op === "insert") known.set(entry.ref, entry.sysId);
  for (const op of changeSet.ops) if (op.op === "insert") known.set(op.ref, insertId(storyUid, op.table, op.ref));
  const idOf = (target) => ("sysId" in target ? target.sysId : known.get(target.ref));
  return changeSet.ops.map((op) => {
    const sysId = op.op === "insert" ? known.get(op.ref) : idOf(op.target);
    const values = Object.fromEntries(
      Object.entries(op.values ?? {}).map(([field, value]) => [field, value !== null && typeof value === "object" ? known.get(value.ref) : value]),
    );
    if (sysId === undefined || Object.values(values).includes(undefined)) throw new UsageError(`a {ref} of ${op.table} names no insert of this story`);
    return { op: op.op, table: op.table, ref: op.op === "insert" ? op.ref : (op.target.ref ?? op.target.sysId), sysId, values };
  });
}

/**
 * The cards that are void (FIX-236): a `void` line came after the card's latest `card` line. A fresh preview of the
 * same card is a new `card` line, so a card that a stop voided can be signed again after it.
 */
function voidCards(events) {
  const live = new Map();
  for (const event of events) if (event.type === "card" || event.type === "void") live.set(event.cardHash, event.type === "card");
  return new Set([...live].filter(([, card]) => !card).map(([hash]) => hash));
}

/** The steps whose inserts a change set references by `{ref}`, from the story's stored change sets. */
async function dependsOnOf(place, story, changeSet) {
  const own = new Set(changeSet.ops.filter((op) => op.op === "insert").map((op) => op.ref));
  const refs = new Set();
  for (const op of changeSet.ops) {
    if (op.op !== "insert" && "ref" in op.target && !own.has(op.target.ref)) refs.add(op.target.ref);
    for (const value of Object.values(op.values ?? {})) if (value !== null && typeof value === "object" && !own.has(value.ref)) refs.add(value.ref);
  }
  if (refs.size === 0) return [];
  const { read } = await port("story/journal");
  const dir = path.join(await storeDir(place, story), "cards");
  const steps = new Set();
  for (const event of await read(place, story)) {
    if (event.type !== "card") continue;
    const earlier = readJson(path.join(dir, `${event.cardHash}.changes.json`));
    if (earlier.ops.some((op) => op.op === "insert" && refs.has(op.ref))) steps.add(event.step);
  }
  return [...steps].sort();
}

/** The step's stored card and change set, from its latest `card` line. */
async function stepCard(place, story, step) {
  const { read } = await port("story/journal");
  const line = (await read(place, story)).filter((event) => event.type === "card" && event.step === step).at(-1);
  if (line === undefined) throw new UsageError(`step ${step} has no card`);
  const dir = path.join(await storeDir(place, story), "cards");
  return {
    cardHash: line.cardHash,
    doc: readJson(path.join(dir, `${line.cardHash}.json`)),
    changeSet: readJson(path.join(dir, `${line.cardHash}.changes.json`)),
  };
}

const previewEngine = {
  async run(ctx, changeSet) {
    const frame = await frameOf(placeOf(ctx), ctx.storyId);
    const ops = await resolveOps(placeOf(ctx), ctx.storyId, frame.storyUid, changeSet);
    const targets = ops.map(({ op, table, sysId }, index) => ({ op, table, sysId, fields: Object.keys(changeSet.ops[index].values ?? {}) }));
    const { doc, historyId } = await post(ctx, "read", PREVIEW_SCRIPT, { targets: JSON.stringify(targets) });
    if (doc.taken > 0)
      throw new CliError("a planned insert id is taken", EXIT.notSent, "precondition", undefined, { precondition: { kind: "id-collision" }, ran: "no" });
    if (doc.gone > 0) throw new CliError("a target is gone", EXIT.notSent, "precondition", undefined, { precondition: { kind: "plan" }, ran: "no" });
    return {
      runId: historyId.slice(0, 16),
      operations: ops.length,
      records: ops.length,
      tables: [...new Set(ops.map((op) => op.table))],
      summary: changeSet.ops.map((op) => ({ table: op.table, op: op.op, fields: Object.keys(op.values ?? {}) })),
      // B-911's record manifest as the card reads it: the fake's application and reversibility are fixed.
      manifest: changeSet.ops.map((op, index) => ({
        op: op.op,
        table: op.table,
        ref: op.op === "insert" ? op.ref : "ref" in op.target ? op.target.ref : null,
        name: String(op.values?.short_description ?? op.values?.label ?? op.values?.name ?? ops[index].ref),
        sysId: ops[index].sysId,
        application: "Acme Story",
        fields: Object.entries(op.values ?? {}).map(([field, after]) => ({
          field,
          before: op.op === "insert" ? null : (doc.records[index].before[field] ?? null),
          after,
        })),
        modCount: op.op === "insert" ? null : doc.records[index].mod,
        reversibility: "R1",
        capture: op.table,
      })),
      effects: { businessRules: [], flows: [], notifications: [], dataPolicies: [] },
      verdict: "pass",
    };
  },
};

const applyEngine = {
  async run(ctx, step) {
    const frame = await frameOf(placeOf(ctx), ctx.storyId);
    const { changeSet } = await stepCard(placeOf(ctx), ctx.storyId, step);
    const ops = await resolveOps(placeOf(ctx), ctx.storyId, frame.storyUid, changeSet);
    const { doc, historyId } = await post(ctx, "write", APPLY_SCRIPT, {
      ops: JSON.stringify(ops.map(({ op, table, sysId, values }) => ({ op, table, sysId, values }))),
    });
    return { step, result: doc.applied === ops.length ? "applied" : "failed", operations: ops.length, applied: doc.applied, historyId };
  },
};

const ledgers = new Map();
const ledger = {
  async record(story, step, cardHash, entries) {
    ledgers.set(`${story} ${step}`, { cardHash, entries: structuredClone(entries) });
  },
  async entries(story, step) {
    return structuredClone(ledgers.get(`${story} ${step}`)?.entries ?? []);
  },
};

const checkEngine = {
  async run(ctx, step) {
    const frame = await frameOf(placeOf(ctx), ctx.storyId);
    const { changeSet } = await stepCard(placeOf(ctx), ctx.storyId, step);
    const ops = await resolveOps(placeOf(ctx), ctx.storyId, frame.storyUid, changeSet);
    const { doc } = await post(ctx, "read", CHECK_SCRIPT, {
      checks: JSON.stringify(ops.map(({ op, table, sysId, values }) => ({ op, table, sysId, values }))),
    });
    const data = changeSet.kind === "data";
    return {
      step,
      result: doc.bad === 0 ? "verified" : "unverified",
      criteria: { total: 1, evidenced: doc.bad === 0 ? 1 : 0 },
      capture: { captured: data ? 0 : ops.length, elsewhere: 0, missing: 0, unexpected: 0, notCapturable: data ? ops.length : 0 },
      historyRows: 1,
    };
  },
};

const verify = { verify: async (ctx, step) => (await port("story/engine/check")).run(ctx, step) };

// ---------------------------------------------------------------------------------------------
// The frame's opening (B-915) and the signature (B-914); the key is B-913's own module

const frameOpen = {
  async open(ctx, request) {
    const h = need();
    const { doc } = await post(ctx, "read", OPENING_SCRIPT, { properties: JSON.stringify(OPENING_PROPERTIES) });
    const facts = doc.properties;
    const production = productionInFrame(facts["glide.installation.production"]);
    if (production !== null)
      throw new CliError(production.message, EXIT.notSent, "precondition", undefined, { precondition: { kind: production.kind }, ran: "no" });
    if (doc.application !== request.application || doc.updateSet !== request.updateSet)
      throw new CliError("the session's application or update set is not the plan's", EXIT.notSent, "precondition", undefined, {
        precondition: { kind: "update-set" },
        ran: "no",
      });
    const openedAt = iso(h.clock.now());
    const platform = {
      historyExpires: { value: facts["glide.script_execution_history.retention_days"], source: "property" },
      rollbackUntil: { value: facts["glide.rollback.expiration_days_scripts_bg"], source: "property" },
    };
    const bound = horizon({ firstOpenedAt: openedAt, handles: [] }, platform);
    if (bound === "unknown")
      throw new CliError("the horizon is unknown", EXIT.notSent, "precondition", undefined, { precondition: { kind: "horizon-unknown" }, ran: "no" });
    return {
      v: 1,
      story: request.story,
      storyUid: H("story-uid", [request.story, openedAt]).slice(0, 32),
      revision: 1,
      prevFrameId: null,
      instance: { key: instanceKey(h.profile.host), host: h.profile.host, instanceId: facts.instance_id, build: facts["glide.buildtag"] },
      profile: request.profile,
      account: request.account,
      user: doc.user,
      class: request.class,
      envRole: request.envRole,
      application: request.application,
      updateSet: request.updateSet,
      kinds: request.kinds,
      channels: Object.fromEntries(Object.keys(request.kinds).map((kind) => [kind, "signature"])),
      budget: { ...BUDGET_V1 },
      cadence: "step",
      signing: request.signing,
      openedAt,
      expiresAt: iso(Date.parse(openedAt) + FRAME_LIFE_MS),
      storyExpiresAt: iso(bound),
      neverVersion: NEVER_LIST.version,
      keyFp: await ctx.deps.signer.fingerprint(),
      policyHash: H("policy", facts["ai4snow.policy"] ?? ""),
      planHash: request.planHash,
      platform,
      authId: null,
      provider: null,
      ticketDigest: null,
      reserved: { delivery: null, extension: null },
    };
  },
};

/** The signature of a typed object against the pinned key (B-913's `verify`). */
function signedBy(type, x, signature) {
  const publicKey = createPublicKey({ key: Buffer.from(need().key.record.publicKey, "base64"), format: "der", type: "spki" });
  return verifySignature(null, Buffer.from(signedText(type, x), "utf8"), publicKey, Buffer.from(signature, "base64"));
}

/** The person's consent in their own terminal: they read `text`, type `code`, then the passphrase. */
async function consent(ctx, text, code) {
  const typed = await ctx.deps.person.readLine(`${text}\n\nType ${code} to sign: `);
  const passphrase = await ctx.deps.person.readSecret("Approval key passphrase: ");
  return typed.trim() === code && passphrase === need().passphrase;
}

const approve = {
  async approve(ctx, doc) {
    const hash = H("card", doc);
    const text = (await port("story/render")).render(doc);
    // The person types the card's own code, the one its first line prints (B-912).
    if (!(await consent(ctx, text, (await port("story/card")).code(hash))))
      throw new CliError("the card was not signed", EXIT.notSent, "precondition", undefined, { precondition: { kind: "approval" }, ran: "no" });
    const line = {
      cardHash: hash,
      frameId: doc.frameId,
      nonce: nonce(),
      approvedAt: iso(need().clock.now()),
      channel: "signature",
      keyFp: await ctx.deps.signer.fingerprint(),
    };
    return { v: 1, line, signature: await ctx.deps.signer.sign("approval", line) };
  },
  valid(approval, doc, nowMs) {
    const at = Date.parse(approval.line.approvedAt);
    return (
      approval.line.cardHash === H("card", doc) &&
      approval.line.frameId === doc.frameId &&
      nowMs >= at &&
      nowMs - at < APPROVAL_LIFE_MS &&
      signedBy("approval", approval.line, approval.signature)
    );
  },
};

// ---------------------------------------------------------------------------------------------
// The budget and the lease (B-922), the stop (B-920), the report (B-955)

const POSTING_TYPES = new Set(["frame", "resume", "close", "preview", "posting", "verify"]);
const budget = {
  counters: (events) => ({
    writeRuns: events.filter((event) => event.type === "posting").length,
    records: events.filter((event) => event.type === "outcome").reduce((sum, event) => sum + event.applied, 0),
    scriptPosts: events.filter((event) => POSTING_TYPES.has(event.type)).length,
    signIns: 0,
  }),
  admit(limits, used, wanted) {
    const over =
      used.scriptPosts + wanted.scriptPosts > limits.scriptPosts ||
      used.records + wanted.records > limits.records ||
      (wanted.records > 0 && used.writeRuns + 1 > limits.writeRuns);
    return over ? { kind: "failure", reason: "budget" } : null;
  },
};

const lease = { acquire: async (_cwd, story) => ({ story, release: async () => undefined }) };

const stop = {
  async stop(_cwd, story, by, nowMs) {
    await (await port("story/journal")).append(need().place, story, { type: "stop", by }, nowMs);
  },
};

/** GRC's labels, exact text (story-v1 §12). */
export const LABELS = {
  report:
    "Development evidence, not an audit log: generated by ai-4-snow from its local story journal; it is not a change record. The instance's own records (execution history, the update set, versions) are authoritative; section 5 lists the ids to cross-check.",
  signature: SIGNATURE_LABEL,
  self: "Checks run by the developer's agent and the CLI (self-verification). Independent testing is your organisation's step.",
  ready: "Input to your review. Completing the update set, and any promotion, are your organisation's steps; ai-4-snow never performs them.",
  single: "Approver and operator are the same person: segregation of duties does not apply to this story.",
};

const report = {
  async report(_cwd, story) {
    const events = await (await port("story/journal")).read(need().place, story);
    const steps = events
      .filter((event) => event.type === "card")
      .map(({ step, cardHash, kind, operations }) => {
        const outcome = events.filter((event) => event.type === "outcome" && event.step === step).at(-1);
        const check = events.filter((event) => event.type === "verify" && event.step === step).at(-1);
        return {
          step,
          card: cardHash,
          kind,
          operations,
          applied: outcome?.applied ?? 0,
          result: check?.result ?? outcome?.result ?? "previewed",
          historyId: outcome?.historyId ?? null,
        };
      });
    const approvers = [...new Set(events.filter((event) => event.type === "approval").map((event) => event.line.keyFp))];
    return answer(
      "story report",
      story,
      { labels: LABELS, steps, approvers, lines: events.length },
      cli(`status ${story}`),
      awaiting("agent", null, "the report is the journal's"),
    );
  },
};

// ---------------------------------------------------------------------------------------------
// The stand-in verbs (B-906, B-911, B-914, B-915, B-916, B-918, B-920, B-955): each composes the ports as its item will

async function stateOf(place, story) {
  const { read } = await port("story/journal");
  const { fold } = await port("story/machine");
  const events = await read(place, story);
  return { events, state: { ...fold(events, need().clock.now()), story } };
}

/** The frame admits `purpose` now, by B-908's own check with the harness's context; else the refusal. */
const frameRefusal = (frame, purpose, events) => checkFrame(frame, need().frameContext(purpose, frame, events), need().clock.now());

const append = async (place, story, body) => (await port("story/journal")).append(place, story, body, need().clock.now());

const newVerb = {
  async run(ctx) {
    const id = ctx.storyId;
    if (id === null) throw new UsageError("story new needs the story's id");
    // `new` writes only below the working folder's `.ai4snow/` (B-919's write class `ai4snow`; B-906 AC 5).
    const file = path.join(draftDir(ctx.cwd, id), "plan.md");
    if (!existsSync(file)) {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, `# ${id}\n\n## Criteria\n\n## Frame\n\n\`\`\`json\n{}\n\`\`\`\n`, { mode: 0o600 });
    }
    return answer(
      "story new",
      id,
      { plan: `.ai4snow/stories/${id}/plan.md` },
      `write the plan, then ask the person to open the frame: ${cli(`frame ${id} open`)}`,
      awaiting("agent", null, "the plan comes first"),
    );
  },
};

async function frameVerbOpen(ctx, id) {
  const command = "story frame";
  const { events, state } = await stateOf(placeOf(ctx), id);
  const refusal = (await port("story/machine")).guard(state, "frame open");
  if (refusal) return refused(command, id, refusal, "a frame is open or the story is stopped");
  const h = need();
  const draft = readFileSync(path.join(draftDir(ctx.cwd, id), "plan.md"), "utf8");
  const plan = planFields(draft);
  if (plan === null || plan.story !== id) throw new UsageError("plan.md holds the frame's fields as one JSON block");
  const request = {
    story: id,
    profile: h.profile.name,
    account: h.profile.account,
    class: h.profile.class,
    envRole: h.profile.role,
    application: plan.application,
    updateSet: plan.updateSet,
    kinds: plan.kinds,
    signing: plan.signing,
    planHash: H("plan", draft),
  };
  const unsigned = await (await port("story/engine/frame-open")).open(ctx, request);
  // The pinned key (B-913): the frame is signed only with the key the instance's policy names.
  const pinned = await (await port("approval/key")).load(ctx.approvalKeyDir);
  if (pinned === null || pinned.keyFp !== unsigned.keyFp)
    return refused(command, id, { kind: "frame", reason: "wrong-key" }, "the approval key is not the pinned one");
  const summary = [
    `Frame for story ${id} on ${unsigned.instance.host} (${unsigned.class}, ${unsigned.envRole}, account ${unsigned.account})`,
    ...Object.entries(unsigned.kinds).map(([kind, tables]) => `${kind}: ${tables.join(", ")}`),
    `budget: ${unsigned.budget.writeRuns} write runs, ${unsigned.budget.records} records, ${unsigned.budget.scriptPosts} script POSTs; expires ${unsigned.expiresAt}`,
    `plan ${unsigned.planHash.slice(0, 12)}:`,
    draft,
  ].join("\n");
  if (!(await consent(ctx, summary, "yes"))) return refused(command, id, { kind: "frame", reason: "unsigned" }, "the person did not sign the frame");
  const frame = { ...unsigned, signature: await ctx.deps.signer.sign("frame", unsigned) };
  const check = frameRefusal(frame, "write", events);
  if (check) return refused(command, id, check, "the frame does not hold");
  writeJson(path.join(await storeDir(placeOf(ctx), id), `frame.r${frame.revision}.json`), frame);
  const fid = frameId(frame);
  await append(placeOf(ctx), id, {
    type: "frame",
    frameId: fid,
    revision: frame.revision,
    prevFrameId: frame.prevFrameId,
    expiresAt: frame.expiresAt,
    widened: false,
    keyFp: frame.keyFp,
  });
  return answer(
    command,
    id,
    { frame: fid, state: "active" },
    `write the first change set, then ${cli(`preview ${id} --changes <file>`)}`,
    awaiting("agent", null, "the frame is open"),
  );
}

/** The person's resume and close: the matrix exceptions that read after a stop (B-906), each signed. */
async function frameVerbEvent(ctx, id, event) {
  const command = "story frame";
  const { events, state } = await stateOf(placeOf(ctx), id);
  const refusal = (await port("story/machine")).guard(state, `frame ${event}`);
  if (refusal) return refused(command, id, refusal, `nothing to ${event}`);
  const frame = await frameOf(placeOf(ctx), id);
  const check = frameRefusal(frame, "reconcile", events);
  if (check) return refused(command, id, check, "the frame does not hold");
  const fid = frameId(frame);
  await post(ctx, "read", PREVIEW_SCRIPT, { targets: JSON.stringify(await sweepTargets(placeOf(ctx), id, frame, events)) });
  if (!(await consent(ctx, `${event === "resume" ? "Resume" : "Close"} story ${id}, frame ${fid.slice(0, 12)}`, "yes")))
    return refused(command, id, { kind: "frame", reason: "unsigned" }, `the person did not sign the ${event}`);
  const keyFp = await ctx.deps.signer.fingerprint();
  await ctx.deps.signer.sign("frame-event", { story: id, frameId: fid, event, at: iso(need().clock.now()) });
  await append(placeOf(ctx), id, event === "resume" ? { type: "resume", frameId: fid, keyFp } : { type: "close", frameId: fid });
  return event === "resume"
    ? answer(
        command,
        id,
        { frame: fid, state: "active" },
        `go on with the story: ${cli(`status ${id}`)}`,
        awaiting("agent", cli(`status ${id}`), "the person resumed the story"),
      )
    : answer(command, id, { frame: fid, state: "closed" }, cli(`report ${id}`), awaiting("agent", cli(`report ${id}`), "the frame is closed"));
}

/** The reconciliation read's targets: every record the story's applies touched, by its ledger lines and stored change sets. */
async function sweepTargets(place, id, frame, events) {
  const targets = [];
  for (const line of events.filter((event) => event.type === "ledger")) {
    const changeSet = readJson(path.join(await storeDir(place, id), "cards", `${line.cardHash}.changes.json`));
    const ops = await resolveOps(place, id, frame.storyUid, changeSet);
    for (const { op, table, sysId } of ops.slice(0, line.entries.length)) targets.push({ op, table, sysId });
  }
  return targets;
}

const frameVerb = {
  async run(ctx, args) {
    const id = ctx.storyId;
    const action = args[1];
    if (id === null || !["open", "resume", "close"].includes(action)) throw new UsageError("story frame <id> open|resume|close");
    return action === "open" ? frameVerbOpen(ctx, id) : frameVerbEvent(ctx, id, action);
  },
};

const previewVerb = {
  async run(ctx, args) {
    const command = "story preview";
    const id = ctx.storyId;
    const file = valueOf(args, "--changes");
    if (id === null || file === undefined) throw new UsageError("story preview <id> --changes <file>");
    // FIX-236: the step's name is its change set's file name, so the file is changes/<step>.json in the story's folder.
    const full = path.resolve(ctx.cwd, file);
    const step = path.basename(full, ".json");
    if (path.dirname(full) !== path.join(draftDir(ctx.cwd, id), "changes") || path.extname(full) !== ".json" || !STEP_NAME.test(step))
      throw new UsageError(`the change set is the file changes/<step>.json in the story's folder, <step> matching ${STEP_NAME.source}`);
    const { events, state } = await stateOf(placeOf(ctx), id);
    const refusal = (await port("story/machine")).guard(state, "preview");
    if (refusal) return refused(command, id, refusal, "the story does not take a preview now");
    // FIX-236: a name carries its cards one after another and takes a new card while none of its cards posted (a
    // posting that the nonce proves refused unspent, or that history resolved `ran: "no"`, did not); new work after a
    // posting is a new file. The new card voids the name's earlier live cards, so only the newest can be signed or applied.
    const notRun = (posting) =>
      events.some((event) => event.type === "outcome" && event.runId === posting.runId && event.result === "refused" && event.spent === false) ||
      events.some((event) => event.type === "resolved" && event.runId === posting.runId && event.ran === "no");
    if (events.some((event) => event.type === "posting" && event.step === step && !notRun(event)))
      throw new UsageError(`step ${step} has posted: its name takes no new card; new work is a new file changes/<step>.json`);
    const voided = voidCards(events);
    const earlier = new Set(
      events.filter((event) => event.type === "card" && event.step === step && !voided.has(event.cardHash)).map((event) => event.cardHash),
    );
    const changeSet = (await port("story/changeset")).parse(readFileSync(full, "utf8"));
    if (changeSet.story !== id) throw new UsageError("the change set names another story");
    const frame = await frameOf(placeOf(ctx), id);
    const cardApi = await port("story/card");
    // kinds.v1 by the frame's own map (B-949 is not built); a table it does not name is the guard's to refuse.
    cardApi.check(changeSet, (table) => ({
      kind: Object.entries(frame.kinds).find(([, tables]) => tables.includes(table))?.[0] ?? changeSet.kind,
      stage: "v1",
      reversibility: null,
    }));
    const check = frameRefusal(frame, "read", events);
    if (check) return refused(command, id, check, "the frame does not hold");
    for (const op of changeSet.ops) {
      const scope = (await port("story/guard")).admit(frame, { kind: changeSet.kind, table: op.table }, need().clock.now());
      if (scope) return refused(command, id, scope, `${changeSet.kind} on ${op.table} is outside the frame`);
    }
    const { counters, admit } = await port("story/budget");
    const spent = admit(frame.budget, counters(events), { records: 0, scriptPosts: 1 });
    if (spent) return refused(command, id, spent, "the frame's budget is spent");
    const preview = await (await port("story/engine/preview")).run(ctx, changeSet);
    // The POST is journaled before the card is built: a card over its limits refuses after the read, never unjournaled.
    await append(placeOf(ctx), id, {
      type: "preview",
      step,
      runId: preview.runId,
      operations: preview.operations,
      records: preview.records,
      tables: preview.tables,
    });
    const doc = cardApi.build({
      story: id,
      step,
      frame,
      changeSet,
      records: preview.manifest,
      effects: preview.effects,
      verdict: preview.verdict,
      key: { fp: await ctx.deps.signer.fingerprint(), createdAt: Date.parse(need().key.record.createdAt) },
      now: need().clock.now(),
      dependsOn: await dependsOnOf(placeOf(ctx), id, changeSet),
      parameters: {},
      versions: { cli: packageVersion(), kinds: 1 },
      knowledgeCoverage: null,
    });
    const hash = cardApi.cardHash(doc);
    const cards = path.join(await storeDir(placeOf(ctx), id), "cards");
    // Write-once (B-912 item 6): a card's files are never rewritten; the same hash is the same card.
    if (!existsSync(path.join(cards, `${hash}.json`))) {
      writeJson(path.join(cards, `${hash}.json`), doc);
      writeFileSync(path.join(cards, `${hash}.md`), cardApi.markdown(doc), { flag: "wx" });
    }
    writeJson(path.join(cards, `${hash}.changes.json`), changeSet);
    earlier.delete(hash);
    for (const cardHash of earlier) await append(placeOf(ctx), id, { type: "void", step, cardHash, why: "plan" });
    await append(placeOf(ctx), id, { type: "card", step, cardHash: hash, kind: doc.kind, operations: doc.operations, dependsOn: doc.dependsOn });
    return answer(
      command,
      id,
      { step, card: hash, operations: doc.operations },
      `ask the person to sign the card in their own terminal: ${cli(`approve ${id} --card ${hash}`)}`,
      awaiting("person", cli(`approve ${id} --card ${hash}`), "the person reads the card and signs it"),
    );
  },
};

async function decideVerb(ctx, id, args) {
  const command = "story approve";
  const step = valueOf(args, "--decide");
  const as = valueOf(args, "--as");
  const reason = valueOf(args, "--reason") ?? "";
  if (step === undefined || ![...STEP_DECISIONS, ...ROW_DECISIONS].includes(as) || reason.trim() === "")
    throw new UsageError('--decide <step> --as <decision> --reason "…"');
  const { events, state } = await stateOf(placeOf(ctx), id);
  // FIX-236: a step decision names a step by the name its card's line carries; a name no step of the story has is refused.
  if (STEP_DECISIONS.includes(as) && !events.some((event) => event.type === "card" && event.step === step))
    throw new UsageError(`--decide ${step}: story ${id} has no step of that name`, `ai-4-snow story status ${id}`);
  const refusal = (await port("story/machine")).guard(state, "decide");
  if (refusal) return refused(command, id, refusal, "the story takes no decision now");
  if (!(await consent(ctx, `Decision on step ${step} of story ${id}: ${as}\nReason: ${reason}`, "yes")))
    return refused(command, id, { kind: "precondition", reason: "approval" }, "the person did not sign the decision");
  const keyFp = await ctx.deps.signer.fingerprint();
  const reasonHash = H("reason", reason);
  await ctx.deps.signer.sign("decision", { story: id, step, as, reasonHash });
  await append(placeOf(ctx), id, { type: "decide", step, as, keyFp, reasonLength: reason.length, reasonHash });
  return answer(command, id, { step, decided: as }, cli(`status ${id}`), awaiting("agent", cli(`status ${id}`), "the person signed the decision"));
}

const approveVerb = {
  async run(ctx, args) {
    const command = "story approve";
    const id = ctx.storyId;
    if (id === null) throw new UsageError("story approve <id> --card <hash>");
    if (args.includes("--decide")) return decideVerb(ctx, id, args);
    const hash = valueOf(args, "--card");
    if (hash === undefined || !HEX64.test(hash)) throw new UsageError("--card <hash>: the card's 64-hex hash");
    const { events, state } = await stateOf(placeOf(ctx), id);
    const refusal = (await port("story/machine")).guard(state, "approve");
    if (refusal) return refused(command, id, refusal, "no card waits for a signature");
    // FIX-236: a void card is never signed; a fresh preview of it is a new card line.
    if (voidCards(events).has(hash)) return refused(command, id, { kind: "precondition", reason: "approval" }, "the card is void");
    const dir = await storeDir(placeOf(ctx), id);
    const file = path.join(dir, "cards", `${hash}.json`);
    if (!existsSync(file)) return refused(command, id, { kind: "precondition", reason: "approval" }, "no such card");
    const doc = readJson(file);
    if ((await port("story/card")).cardHash(doc) !== hash)
      return refused(command, id, { kind: "precondition", reason: "approval", detail: "drift" }, "the stored card changed");
    const approval = await (await port("approval/approve")).approve(ctx, doc);
    writeJson(path.join(dir, "approvals", `${hash}.json`), approval);
    await append(placeOf(ctx), id, { type: "approval", step: doc.step, line: approval.line });
    return answer(
      command,
      id,
      { step: doc.step, card: hash },
      cli(`apply ${id} --card ${hash}`),
      awaiting("agent", cli(`apply ${id} --card ${hash}`), "the card is signed", iso(Date.parse(approval.line.approvedAt) + APPROVAL_LIFE_MS)),
    );
  },
};

const applyVerb = {
  async run(ctx, args) {
    const command = "story apply";
    const id = ctx.storyId;
    const hash = valueOf(args, "--card");
    if (id === null || hash === undefined || !HEX64.test(hash)) throw new UsageError("story apply <id> --card <hash>");
    const { events, state } = await stateOf(placeOf(ctx), id);
    const refusal = (await port("story/machine")).guard(state, "apply");
    if (refusal) return refused(command, id, refusal, "no signed card waits for its apply");
    // FIX-236: a void card is never applied, whatever signature it has.
    if (voidCards(events).has(hash)) return refused(command, id, { kind: "precondition", reason: "approval" }, "the card is void");
    const dir = await storeDir(placeOf(ctx), id);
    const cardFile = path.join(dir, "cards", `${hash}.json`);
    const approvalFile = path.join(dir, "approvals", `${hash}.json`);
    if (!existsSync(cardFile) || !existsSync(approvalFile)) return refused(command, id, { kind: "precondition", reason: "approval" }, "the card is not signed");
    const doc = readJson(cardFile);
    const approval = readJson(approvalFile);
    const spent = events.some((event) => event.type === "posting" && event.cardHash === hash);
    if (spent || !(await port("approval/approve")).valid(approval, doc, need().clock.now()))
      return refused(command, id, { kind: "precondition", reason: "approval", detail: spent ? "spent" : "expired" }, "the signature does not hold");
    const frame = await frameOf(placeOf(ctx), id);
    const check = frameRefusal(frame, "write", events);
    if (check) return refused(command, id, check, "the frame does not hold");
    const changeSet = readJson(path.join(dir, "cards", `${hash}.changes.json`));
    if (H("changeset", changeSet) !== doc.changeSetHash)
      return refused(command, id, { kind: "precondition", reason: "plan" }, "the change set is not the card's");
    const { counters, admit } = await port("story/budget");
    const over = admit(frame.budget, counters(events), { records: changeSet.ops.length, scriptPosts: 1 });
    if (over) return refused(command, id, over, "the frame's budget is spent");
    const held = await (await port("story/lease")).acquire(ctx.cwd, id, need().clock.now());
    try {
      const { step } = doc;
      const runId = nonce().slice(0, 16);
      await append(placeOf(ctx), id, { type: "intent", step, cardHash: hash });
      await append(placeOf(ctx), id, {
        type: "posting",
        step,
        cardHash: hash,
        runId,
        nonceTag: approval.line.nonce.slice(0, 8),
        jhBefore: (await (await port("story/journal")).head(placeOf(ctx), id)).h,
      });
      const result = await (await port("story/engine/apply")).run(ctx, step);
      const outcome = {
        type: "outcome",
        step,
        cardHash: hash,
        runId,
        result: result.result,
        operations: result.operations,
        applied: result.applied,
        spent: true,
      };
      await append(placeOf(ctx), id, result.historyId === undefined ? outcome : { ...outcome, historyId: result.historyId });
      const entries = (await resolveOps(placeOf(ctx), id, frame.storyUid, changeSet))
        .slice(0, result.applied)
        .map(({ ref, op, sysId }) => ({ ref, op, sysId }));
      await (await port("story/ledger")).record(id, step, hash, entries);
      await append(placeOf(ctx), id, { type: "ledger", step, cardHash: hash, entries });
      if (result.result !== "applied") return refused(command, id, { kind: "failure", reason: "io" }, "the apply stopped at its first failure");
      return answer(
        command,
        id,
        { step, card: hash, applied: result.applied, historyId: result.historyId, reversible: "run" },
        cli(`verify ${id}`),
        awaiting("agent", cli(`verify ${id}`), "every applied step is verified before the next preview"),
      );
    } finally {
      await held.release();
    }
  },
};

const verifyVerb = {
  async run(ctx) {
    const command = "story verify";
    const id = ctx.storyId;
    if (id === null) throw new UsageError("story verify <id>");
    const { events, state } = await stateOf(placeOf(ctx), id);
    const refusal = (await port("story/machine")).guard(state, "verify");
    if (refusal) return refused(command, id, refusal, "no applied step waits for its CHECK");
    const step = state.steps.filter(({ state: value }) => value === "applied").at(-1).step;
    const frame = await frameOf(placeOf(ctx), id);
    // The CHECK is the CLI's reconciliation read: it runs on a stopped, paused or expired frame too (B-906 item 4).
    const check = frameRefusal(frame, "reconcile", events);
    if (check) return refused(command, id, check, "the frame does not hold");
    const report = await (await port("story/verify")).verify(ctx, step);
    await append(placeOf(ctx), id, {
      type: "verify",
      step,
      result: report.result,
      criteria: report.criteria,
      capture: report.capture,
      historyRows: report.historyRows,
    });
    // `next` and `await` come from the story's state (OD-55 I4-Q18): after a stop, the person's resume.
    const { state: after } = await stateOf(placeOf(ctx), id);
    const said = (await port("story/next")).next(after);
    return answer(command, id, { step, result: report.result }, said.next, said.await);
  },
};

const stopVerb = {
  async run(ctx) {
    const id = ctx.storyId;
    if (id === null) throw new UsageError("story stop <id>");
    await (await port("story/stop")).stop(ctx.cwd, id, "agent", need().clock.now());
    return answer(
      "story stop",
      id,
      { state: "stopped" },
      `the story is stopped: tell the user; only the person resumes it with ${cli(`frame ${id} resume`)}`,
      awaiting("person", cli(`frame ${id} resume`), "a stopped story waits for the person"),
    );
  },
};

const statusVerb = {
  async run(ctx) {
    const id = ctx.storyId;
    if (id === null) throw new UsageError("story status <id>");
    const { state } = await stateOf(placeOf(ctx), id);
    const said = (await port("story/next")).next(state);
    return answer("story status", id, { frame: state.frame, steps: state.steps }, said.next, said.await);
  },
};

const reportVerb = {
  async run(ctx, args) {
    const id = ctx.storyId;
    if (id === null) throw new UsageError("story report <id>");
    const doc = await (await port("story/report")).report(ctx.cwd, id);
    if (!args.includes("--rollback")) return doc;
    const { events } = await stateOf(placeOf(ctx), id);
    const rollback = events
      .filter((event) => event.type === "outcome" && event.result === "applied")
      .reverse()
      .map(({ step, historyId }) => ({ step, historyId }));
    return {
      ...doc,
      rollback,
      next: "the person rolls back in the instance's UI, newest first, then signs --decide <step> --as rolled-back",
      await: awaiting("person", null, "a reversal is the person's, in the UI"),
    };
  },
};

// ---------------------------------------------------------------------------------------------
// The port table: module under build/ → the item that fills it and its fake. Delete a row with the item that fills it.

export const PORTS = {
  "story/journal": { item: "B-907", fake: journal },
  "story/store": { item: "B-907", fake: store },
  "story/machine": { item: "B-906", fake: machine },
  "story/next": { item: "B-906", fake: next },
  "story/commands/new": { item: "B-906", fake: newVerb },
  "story/commands/status": { item: "B-906", fake: statusVerb },
  "story/changeset": { item: "B-909", fake: changeset },
  "story/engine/preview": { item: "B-911", fake: previewEngine },
  "story/commands/preview": { item: "B-911", fake: previewVerb },
  "approval/approve": { item: "B-914", fake: approve },
  "story/commands/approve": { item: "B-914", fake: approveVerb },
  "story/engine/frame-open": { item: "B-915", fake: frameOpen },
  "story/commands/frame": { item: "B-915", fake: frameVerb },
  "story/ledger": { item: "B-916", fake: ledger },
  "story/engine/apply": { item: "B-916", fake: applyEngine },
  "story/commands/apply": { item: "B-916", fake: applyVerb },
  "story/verify": { item: "B-918", fake: verify },
  "story/engine/check": { item: "B-918", fake: checkEngine },
  "story/commands/verify": { item: "B-918", fake: verifyVerb },
  "story/stop": { item: "B-920", fake: stop },
  "story/commands/stop": { item: "B-920", fake: stopVerb },
  "story/lease": { item: "B-922", fake: lease },
  "story/budget": { item: "B-922", fake: budget },
  "story/guard": { item: "B-948", fake: guardFake },
  "story/report": { item: "B-955", fake: report },
  "story/commands/report": { item: "B-955", fake: reportVerb },
};

/** The fake of a port, as story-hooks.mjs's module asks for it: it must hold every name the real module exports. */
export function portOf(name, names) {
  const row = PORTS[name];
  if (row === undefined) throw new Error(`no story port ${name}`);
  const missing = names.filter((key) => !(key in row.fake));
  if (missing.length > 0) throw new Error(`the fake of ${name} (${row.item}) lacks ${missing.join(", ")}`);
  return row.fake;
}

export { ZERO };
