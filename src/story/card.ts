// The card: what the person reads and signs (B-912; OD-42 D3, OD-41 D1, OD-51 I4-Q3, OD-52 I4-Q6,
// OD-54 I4-U5, OD-53 I4-U9). One kind and at most ten operations, checked offline before the
// preview's POST (`check`); at most 40 lines and 2 KB, checked on the rendering (`build`); every
// string from the instance or the agent escaped behind a fixed gutter; and its hash, H("card", card),
// binds every input the person's signature stands for. `build` is pure: the preview verb resolves
// its inputs (B-911's record manifest, B-913's key, B-916's order) and passes them in.
import { createHash } from "node:crypto";
import { H, canon } from "../canon.js";
import { CliError, EXIT, InputError } from "../errors.js";
import { NEVER_LIST } from "../never/index.js";
import { markdownBlock, visibleText } from "../untrusted.js";
import type { KindsApi } from "../kinds/index.js";
import type { ChangeSet, ChangeValue } from "./changeset.js";
import type { Frame } from "./frame.js";
import { frameId } from "./frame.js";
import { SIGNATURE_LABEL } from "./labels.js";
import { CARD_LIMITS, KIND_NAMES } from "./types.js";
import type { CardHash, DataClass, EpochMs, FrameId, Identifier, KeyFp, KindName, Reversibility, StoryId, SysId } from "./types.js";

const { operations: MAX_OPERATIONS, lines: MAX_LINES, bytes: MAX_BYTES } = CARD_LIMITS;
/** A value longer than this many characters is shown by its hash and length, and counted under `Not shown:`. */
export const MAX_VALUE = 256;
/** The NEW KEY banner shows while the approval key is younger than this (B-913; OD-53 I4-U9). */
export const NEW_KEY_MS = 24 * 60 * 60 * 1000;
/** A table or field name; anything else, a homoglyph or a capital among them, is refused. */
export const NAME = /^[a-z][a-z0-9_]{0,79}$/;
const SYS_ID = /^[0-9a-f]{32}$/;
/** A story, step or phase name, and the steps in `dependsOn` (card.v1). */
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const VERDICT = /^[a-z][a-z0-9-]{0,63}$/;
const VERSION = /^[0-9A-Za-z.+-]{1,64}$/;
const KEY_FP = /^[A-Za-z0-9:+/=_-]{8,128}$/;
const OPS: readonly string[] = ["insert", "update", "remove"];
const REVERSIBILITY: readonly string[] = ["R1", "R2", "R3"];
/** At most this many names of one kind of effect are listed; the rest are counted. */
const EFFECT_NAMES = 3;
const LABEL_WIDTH = 96;

export const SPLIT = "split the change set: one kind a card, at most 10 operations, and dependent steps apart; the CLI never splits a card itself";

/** `input: card-too-large` (exit 64): nothing is stored, and the agent splits the change set. */
class CardTooLargeError extends CliError {
  constructor(why: string) {
    super(`card-too-large: ${why}`, EXIT.usage, "input", SPLIT, { kind: "card-too-large" });
  }
}

/** A field's value as the card shows it: v1 builds cards on `synthetic` frames only, so values are shown. */
export type CardValue = ChangeValue;

/** One record an operation touches, from B-911's record manifest (the preview POST's live read), in the change set's order (B-916). */
export interface CardRecord {
  op: "insert" | "update" | "remove";
  table: Identifier;
  /** The change set's name for the record (an insert's `ref`, or the `{ref}` it targets), which later cards cite; null for a target by sys_id. */
  ref: string | null;
  /** The record's display value: instance or agent text. */
  name: string;
  /** The record's sys_id; an insert's is the id it is created under (B-909). */
  sysId: SysId;
  /** The record's application, by name: instance text. */
  application: string;
  /** The fields the operation sets, before → after; an insert's before is null, a remove sets none. */
  fields: { field: Identifier; before: CardValue; after: CardValue }[];
  /** `sys_mod_count` as the preview read it; null for an insert. */
  modCount: number | null;
  reversibility: Reversibility;
  /** The capture name map's expected name for the record (B-971), or `notCapturable`. */
  capture: string;
}

/** What the preview's live read names on the target tables but the card does not evaluate (B-911), by name. */
export interface CardEffects {
  businessRules: string[];
  flows: string[];
  notifications: string[];
  dataPolicies: string[];
}

/** Everything a card is built from, resolved by the preview verb. */
export interface CardInput {
  story: StoryId;
  step: string;
  frame: Frame;
  changeSet: ChangeSet;
  records: CardRecord[];
  effects: CardEffects;
  /** The analyzer's verdict on the preview's script (B-911). */
  verdict: string;
  /** The approval key that will sign (B-913): its fingerprint and when it was made. */
  key: { fp: KeyFp; createdAt: EpochMs };
  now: EpochMs;
  /** The steps whose inserts this card references. */
  dependsOn: string[];
  /** The parameters the card runs with; v1 passes none. */
  parameters: Record<string, string | number | boolean | null>;
  versions: { cli: string; kinds: number };
  /** B-981's knowledge-coverage line; null until it is built. */
  knowledgeCoverage: string | null;
}

/** card.v1: what the person signs. Its hash binds every field; its own hash and code are not in it, so the rendering prints them above its lines. */
export interface Card {
  v: 1;
  story: StoryId;
  step: string;
  frameId: FrameId;
  frameRevision: number;
  phase: string;
  kind: KindName;
  operations: number;
  dependsOn: string[];
  changeSetHash: string;
  instance: { host: string; instanceId: string; build: string };
  class: DataClass;
  neverVersion: number;
  keyFp: KeyFp;
  newKey: boolean;
  attestation: string | null;
  /** The record manifest: each operation's record and `sys_mod_count`, in the manifest's order. */
  records: { op: CardRecord["op"]; table: Identifier; sysId: SysId; modCount: number | null }[];
  verdict: string;
  parameters: Record<string, string | number | boolean | null>;
  versions: { cli: string; kinds: number };
  lines: string[];
  /** `--file` is reserved: none in v1. */
  reserved: { file: null };
}

/** The agent's view of a card (`story preview`): JSON, at most 2 KB, the instance's text named in `untrusted`. */
export interface CardView {
  card: CardHash;
  code: string;
  step: string;
  kind: KindName;
  operations: number;
  dependsOn: string[];
  records: { op: CardRecord["op"]; table: Identifier; sysId: string }[];
  lines: number;
  bytes: number;
  untrusted: string[];
}

export interface CardApi {
  /** Offline, before the preview's POST: one kind and at most ten operations, else `input: card-too-large`. */
  check(changeSet: ChangeSet, kindOf: KindsApi["kindOf"]): void;
  /** Builds the card; `input: card-too-large` when its rendering passes 40 lines or 2 KB, `input` for a name outside `NAME`. */
  build(input: CardInput): Card;
  /** `H("card", the card)`. */
  cardHash(card: Card): CardHash;
  /** The card hash's 6-character code: RFC 4648 base32 of its first 30 bits (OD-41 D1). */
  code(hash: CardHash): string;
  /** The text the person reads: the code line, the card's lines and the signature label; a stored line with a control or hidden character is refused. */
  text(card: Card): string;
  /** The card's `.md`: its text under the untrusted-data banner, in a fence no string can close (SEC-R-01). */
  markdown(card: Card): string;
  /** The agent's view, at most 2 KB. */
  view(card: Card): CardView;
}

// ---------------------------------------------------------------------------------------------
// Escaping (B-214, B-021): every string from the instance or the agent, quoted behind a fixed gutter

const BREAKS = /[\t\n\u2028\u2029]/g;
const BREAK = /[\t\n\u2028\u2029]/;

/** Text as the card shows it, quoted: its own `\` and `"` escaped first, then C0, C1, `Cf`, bidi controls, tab, newline, U+2028 and U+2029 as `\uXXXX`, so an escape and literal text never look alike. */
function quoted(text: string): string {
  const literal = text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${visibleText(literal).replace(BREAKS, (char) => `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`)}"`;
}

function checkName(name: string, what: string): Identifier {
  if (!NAME.test(name)) throw new InputError(`card: the ${what} name ${quoted(name)} is not ${NAME.source}: refused`);
  return name;
}

/** A value, or its hash and length when it is over MAX_VALUE characters. */
function shown(item: CardValue, hidden: { values: number }): string {
  if (item === null) return "(none)";
  if (typeof item === "object") return `{ref ${quoted(item.ref)}}`;
  if (typeof item !== "string") return String(item);
  const length = [...item].length;
  if (length <= MAX_VALUE) return quoted(item);
  hidden.values++;
  return `(sha256 ${createHash("sha256").update(item, "utf8").digest("hex").slice(0, 12)}, ${length} characters)`;
}

function effectLine(effects: CardEffects): string {
  const one = (label: string, names: readonly string[]): string => {
    const listed = names.slice(0, EFFECT_NAMES).map(quoted).join(", ");
    const more = names.length > EFFECT_NAMES ? `, +${names.length - EFFECT_NAMES} more` : "";
    return `${label} ${names.length}${names.length ? ` (${listed}${more})` : ""}`;
  };
  const parts = [
    one("business rules", effects.businessRules),
    one("flows", effects.flows),
    one("notifications", effects.notifications),
    one("data policies", effects.dataPolicies),
  ];
  return `effects not evaluated: ${parts.join("; ")}`;
}

/** A fixed text in lines of at most `width` characters, at word boundaries. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
}

// ---------------------------------------------------------------------------------------------
// The card

export const check: CardApi["check"] = (changeSet, kindOf) => {
  const shape = shapeProblem(changeSet);
  if (shape !== null) refuse(shape);
  if (changeSet.ops.length > MAX_OPERATIONS) throw new CardTooLargeError(`${changeSet.ops.length} operations, at most ${MAX_OPERATIONS}`);
  const kinds = new Set<string>([changeSet.kind]);
  for (const op of changeSet.ops) {
    const { kind } = kindOf(checkName(op.table, "table"));
    // A never or unknown table is no second kind: no card is built on it at all.
    if (kind === "never" || kind === "unknown") throw new InputError(`card: ${op.table} is ${kind} in kinds.v1: no card is built on it`);
    kinds.add(kind);
  }
  if (kinds.size > 1) throw new CardTooLargeError(`${kinds.size} kinds (${[...kinds].sort().join(", ")}), one a card`);
};

const isPlain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exactly = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => key in value);
const isRef = (value: unknown): boolean => typeof value === "string" && SLUG.test(value);

/** The first way a change set is not changeset.v1's shape, or null: B-909 parses it so, and the card checks it again before it shows anything. */
function shapeProblem(changeSet: ChangeSet): string | null {
  if (!isPlain(changeSet) || changeSet.changeset !== 1) return "not a changeset.v1 document";
  if (!Object.keys(changeSet).every((key) => ["changeset", "story", "phase", "kind", "ops", "reserved"].includes(key))) return "an unknown change set field";
  const reserved: unknown = changeSet.reserved;
  if (reserved !== undefined && !(isPlain(reserved) && Object.keys(reserved).every((key) => key === "file") && (reserved.file ?? null) === null))
    return "a reserved field that is set";
  if (!Array.isArray(changeSet.ops)) return "no operations";
  for (const [index, raw] of changeSet.ops.entries()) {
    const op: unknown = raw;
    const at = `operation ${index + 1}`;
    if (!isPlain(op)) return `${at} is no object`;
    const keys = op.op === "insert" ? ["op", "table", "ref", "values"] : op.op === "update" ? ["op", "table", "target", "values"] : ["op", "table", "target"];
    if (!OPS.includes(op.op as string) || !exactly(op, keys)) return `${at} has other fields than its op's`;
    if (op.op === "insert" && !isRef(op.ref)) return `${at}'s ref is no ref`;
    if (op.op !== "insert") {
      const target = op.target;
      if (
        !isPlain(target) ||
        !(exactly(target, ["ref"]) ? isRef(target.ref) : exactly(target, ["sysId"]) && typeof target.sysId === "string" && SYS_ID.test(target.sysId))
      )
        return `${at}'s target is not exactly {ref} or {sysId}`;
    }
    if (op.op !== "remove") {
      const values = op.values;
      if (!isPlain(values) || Object.keys(values).length === 0) return `${at} sets no values`;
      for (const value of Object.values(values)) {
        const ok =
          value === null ||
          typeof value === "boolean" ||
          Number.isSafeInteger(value) ||
          (typeof value === "string" && [...value].length <= 2048) ||
          (isPlain(value) && exactly(value, ["ref"]) && isRef(value.ref));
        if (!ok) return `${at} holds a value changeset.v1 does not take`;
      }
    }
  }
  return null;
}

const refuse = (why: string): never => {
  throw new InputError(`card: ${why}`);
};
const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
const scalar = (value: unknown): boolean => value === null || ["string", "number", "boolean"].includes(typeof value);

/** The first way the manifest's record shows something else than the change set's operation runs, or null. */
function mismatch(record: CardRecord, op: ChangeSet["ops"][number], storyUid: string): string | null {
  if (record.op !== op.op || record.table !== op.table) return `shows ${record.op} ${record.table} for ${op.op} ${op.table}`;
  const insertId = (ref: string): string => H("insert-id", [storyUid, op.table, ref]).slice(0, 32);
  if (op.op === "insert") {
    if (record.ref !== op.ref || record.sysId !== insertId(op.ref)) return `does not show insert ${op.ref} under its id`;
  } else if ("ref" in op.target) {
    if (record.ref !== op.target.ref || record.sysId !== insertId(op.target.ref)) return `does not show the target ${op.target.ref}`;
  } else if (record.ref !== null || record.sysId !== op.target.sysId) return "does not show the target's sys_id";
  const values = op.op === "remove" ? {} : op.values;
  const fields = Object.keys(values);
  if (record.fields.length !== fields.length || record.fields.some((field, i) => field.field !== fields[i])) return "does not show the fields it sets";
  for (const { field, before, after } of record.fields) {
    if (canon(after) !== canon(values[field])) return `shows another value for ${field}`;
    if (op.op === "insert" ? before !== null : !scalar(before)) return `shows a before for ${field} it cannot have`;
  }
  return null;
}

export const build: CardApi["build"] = (input) => {
  const { frame, changeSet, records } = input;
  const shape = shapeProblem(changeSet);
  if (shape !== null) refuse(shape);
  if (changeSet.ops.length > MAX_OPERATIONS) throw new CardTooLargeError(`${changeSet.ops.length} operations, at most ${MAX_OPERATIONS}`);
  if (changeSet.ops.length === 0) refuse("a change set without operations");
  if (!(KIND_NAMES as readonly string[]).includes(changeSet.kind)) refuse("an unknown kind");
  for (const [what, name] of [["story", input.story], ["step", input.step], ["phase", changeSet.phase], ...input.dependsOn.map((step) => ["dependsOn", step])])
    if (typeof name !== "string" || !SLUG.test(name)) refuse(`the ${what} ${quoted(String(name))} is not ${SLUG.source}`);
  if (frame.story !== input.story || changeSet.story !== input.story) refuse("the frame, the change set and the card name different stories");
  // v1 opens frames on synthetic data only (OD-52 I4-Q6), so a card shows values; any other class is refused, never half-masked.
  if (frame.class !== "synthetic") refuse(`v1 builds cards on synthetic frames only, and this frame's class is ${frame.class}`);
  if (!Number.isSafeInteger(frame.revision) || frame.revision < 1) refuse("the frame's revision is no positive integer");
  // The card shows the never list the CLI enforces: a frame opened under another version is refused.
  if (frame.neverVersion !== NEVER_LIST.version) refuse(`the frame names never list v${frame.neverVersion}, the CLI enforces v${NEVER_LIST.version}`);
  if (!KEY_FP.test(input.key.fp)) refuse("the key's fingerprint is not a fingerprint");
  if (!Number.isFinite(input.now) || !Number.isFinite(input.key.createdAt)) refuse("the time or the key's creation time is not a time");
  if (Object.keys(input.parameters).length > 0) refuse("v1 takes no parameters");
  if (!VERDICT.test(input.verdict) || !VERSION.test(input.versions.cli) || !Number.isSafeInteger(input.versions.kinds) || input.versions.kinds < 1)
    refuse("the verdict or a version is malformed");
  if (records.length !== changeSet.ops.length) refuse(`${records.length} records for ${changeSet.ops.length} operations`);
  records.forEach((record, i) => {
    checkName(record.table, "table");
    for (const { field } of record.fields) checkName(field, "field");
    if (!OPS.includes(record.op) || !REVERSIBILITY.includes(record.reversibility) || !SYS_ID.test(record.sysId)) refuse(`record ${i + 1} is malformed`);
    if (record.op === "insert" ? record.modCount !== null : !isCount(record.modCount)) refuse(`record ${i + 1}'s sys_mod_count is not a count`);
    for (const text of [record.name, record.application, record.capture, ...(record.ref === null ? [] : [record.ref])])
      if (typeof text !== "string") refuse(`record ${i + 1} holds a text that is no string`);
    const wrong = mismatch(record, changeSet.ops[i] as ChangeSet["ops"][number], frame.storyUid);
    if (wrong !== null) refuse(`record ${i + 1} ${wrong}: the card shows what the change set runs`);
  });
  for (const names of Object.values(input.effects)) if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) refuse("an effect is no name");
  const hidden = { values: 0 };
  // Fails closed: a key whose age cannot be told is new.
  const newKey = !(input.now - input.key.createdAt >= NEW_KEY_MS);
  const attestation = frame.info?.attestation ?? null;
  const lines = [
    `story ${quoted(input.story)} · step ${quoted(input.step)} · phase ${quoted(changeSet.phase)} · ${changeSet.kind} · ${
      records.length
    } of ${MAX_OPERATIONS} operations`,
    `frame ${frameId(frame).slice(0, 12)} r${frame.revision} · ${quoted(frame.instance.host)} ${frame.class} · never v${frame.neverVersion} · key ${quoted(
      input.key.fp,
    )}`,
  ];
  if (newKey) lines.push("NEW KEY: this approval key was made in the last 24 hours; check that you made it");
  if (attestation !== null) lines.push(`attestation: ${quoted(attestation)}`);
  if (input.dependsOn.length) lines.push(`depends on: ${input.dependsOn.map(quoted).join(", ")}`);
  records.forEach((record, index) => {
    const table = checkName(record.table, "table");
    const mod = record.modCount === null ? "new" : `mod ${record.modCount}`;
    lines.push(
      `${index + 1} ${record.op} ${table}${record.ref === null ? "" : ` ref ${quoted(record.ref)}`} ${quoted(record.name)} ${quoted(
        record.sysId.slice(0, 8),
      )} · app ${quoted(record.application)} · ${mod} · ${record.reversibility} · capture ${quoted(record.capture)}`,
    );
    for (const { field, before, after } of record.fields) {
      const name = checkName(field, "field");
      const change = record.op === "insert" ? ` = ${shown(after, hidden)}` : `: ${shown(before, hidden)} → ${shown(after, hidden)}`;
      lines.push(`  | ${name}${change}`);
    }
  });
  lines.push(hidden.values ? `Not shown: ${hidden.values} value${hidden.values === 1 ? "" : "s"}, by hash and length` : "Not shown: nothing");
  lines.push(effectLine(input.effects));
  lines.push("detects concurrent edits; not atomic");
  lines.push(`knowledge coverage: ${input.knowledgeCoverage === null ? "not computed" : quoted(input.knowledgeCoverage)}`);
  const card: Card = {
    v: 1,
    story: input.story,
    step: input.step,
    frameId: frameId(frame),
    frameRevision: frame.revision,
    phase: changeSet.phase,
    kind: changeSet.kind,
    operations: changeSet.ops.length,
    dependsOn: [...input.dependsOn],
    changeSetHash: H("changeset", changeSet),
    instance: { host: frame.instance.host, instanceId: frame.instance.instanceId, build: frame.instance.build },
    class: frame.class,
    neverVersion: frame.neverVersion,
    keyFp: input.key.fp,
    newKey,
    attestation,
    records: records.map((record) => ({ op: record.op, table: record.table, sysId: record.sysId, modCount: record.modCount })),
    verdict: input.verdict,
    parameters: { ...input.parameters },
    versions: { cli: input.versions.cli, kinds: input.versions.kinds },
    lines,
    reserved: { file: null },
  };
  const rendered = text(card);
  const count = rendered.split("\n").length - 1;
  const bytes = Buffer.byteLength(rendered, "utf8");
  if (count > MAX_LINES) throw new CardTooLargeError(`${count} lines, at most ${MAX_LINES}`);
  if (bytes > MAX_BYTES) throw new CardTooLargeError(`${bytes} bytes, at most ${MAX_BYTES}`);
  return card;
};

export const cardHash: CardApi["cardHash"] = (card) => H("card", card);

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const code: CardApi["code"] = (hash) => {
  const bits = [...Buffer.from(hash.slice(0, 8), "hex")].map((byte) => byte.toString(2).padStart(8, "0")).join("");
  return Array.from({ length: 6 }, (_, i) => BASE32[Number.parseInt(bits.slice(i * 5, i * 5 + 5), 2)]).join("");
};

/** The rendering: the code line, the card's lines and the signature label, each line ending in a newline. */
export const text: CardApi["text"] = (card) => {
  // A stored card is re-rendered (B-914): a line with a raw control or hidden character was never written by build.
  for (const line of card.lines) if (visibleText(line) !== line || BREAK.test(line)) refuse("a stored line holds a control or hidden character");
  const hash = cardHash(card);
  return [`CARD ${code(hash)} · card ${hash.slice(0, 12)}`, ...card.lines, ...wrap(SIGNATURE_LABEL, LABEL_WIDTH)].map((line) => `${line}\n`).join("");
};

export const markdown: CardApi["markdown"] = (card) => markdownBlock(text(card));

export const view: CardApi["view"] = (card) => {
  const hash = cardHash(card);
  const rendered = text(card);
  return {
    card: hash,
    code: code(hash),
    step: card.step,
    kind: card.kind,
    operations: card.operations,
    dependsOn: card.dependsOn,
    records: card.records.map((record) => ({ op: record.op, table: record.table, sysId: record.sysId.slice(0, 8) })),
    lines: rendered.split("\n").length - 1,
    bytes: Buffer.byteLength(rendered, "utf8"),
    untrusted: ["records"],
  };
};
