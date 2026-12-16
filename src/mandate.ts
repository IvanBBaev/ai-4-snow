// The authorisation record of a profile (B-230; OD-19 Q16, OD-31 C6 and Q5, OD-58 I4-Q28): the SN_AUTH_* lines a person
// writes into the instance file from README's template. Here: its fields and the grammar of SN_AUTH_ALLOWS, parsed fail
// closed, its id, whether it is in force on a day, and what `instances` and `doctor` show of it. Pure, no I/O. What a
// record turns on is policy.ts's: level (a), the cells of a `confidential` profile, and level (b), checkFrameRecord.
//
// Nothing of the CLI writes a record: no command, flag or environment variable makes, extends or replaces one. A record
// that is there and is not complete and well formed is a ConfigError on every class, so it is never read as an allowance.
// Days are UTC days, so the machine's time zone moves no expiry, and the day of expiry is the last one the record is valid.

import { createHash } from "node:crypto";
import { ConfigError } from "./errors.js";
import type { DataPolicy, RecordState } from "./policy.js";

/** The tokens of SN_AUTH_ALLOWS without a value, each a line of README's template. */
export const ALLOW_TOKENS = ["runs:scoped", "code", "outline", "edges", "code-frame", "values"] as const;
export type AllowToken = (typeof ALLOW_TOKENS)[number];

/** The kinds `story=` may name: KIND_NAMES of src/story/types.ts, which the CLI's start must not load; test/mandate.test.js compares them. */
export const STORY_KINDS = [
  "data",
  "config",
  "schema:add-field",
  "logic",
  "tests",
  "code",
  "schema",
  "security-config",
  "baseline",
  "data-to-promote",
  "integration",
  "executors",
  "exercise-scoped",
  "tests:run",
  "raw",
] as const;

/** What a person confirms was done after a clone (OD-31 C13); on `confidential` a dev, test or clone profile needs both. */
export const CLEANUP_STEPS = ["email-off", "integrations-redirected"] as const;
export type CleanupStep = (typeof CLEANUP_STEPS)[number];

export interface AuthRecord {
  /** The first 32 hex digits of a SHA-256 of the fields: what the journal keeps, and the form a frame's authId takes. */
  id: string;
  owner: string;
  /** The approval's reference. */
  approval: string;
  purpose: string;
  /** YYYY-MM-DD, as `expires`: the day of the approval. */
  date: string;
  /** The last day the record is valid, at most 12 months after `date`. */
  expires: string;
  allows: AllowToken[];
  /** The sys_ids of `domains=`. */
  domains: string[];
  /** The kinds of `story=`. */
  story: string[];
  /** The `provider=` values, `<harness>/<provider>/<plan>`. */
  providers: string[];
  cleanup?: { steps: CleanupStep[]; date: string };
}

const REQUIRED = ["SN_AUTH_OWNER", "SN_AUTH_APPROVAL", "SN_AUTH_PURPOSE", "SN_AUTH_DATE", "SN_AUTH_EXPIRES"] as const;
const FIELDS: readonly string[] = [...REQUIRED, "SN_AUTH_ALLOWS", "SN_AUTH_CLEANUP", "SN_AUTH_CLEANUP_DATE"];
const TEXT_MAX = 200;
const ALLOWS_MAX = 2000;
const HINT = 'a person fixes the authorisation record in their own editor (README: "The authorisation record")';

/** C0 and C1 control characters, DEL, and the Unicode line and paragraph separators. */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const SYS_ID = /^[0-9a-f]{32}$/;
/** `<harness>/<provider>/<plan>`: three names of at most 40 characters, no wildcard. */
const PROVIDER = /^[a-z0-9][a-z0-9._-]{0,39}(?:\/[a-z0-9][a-z0-9._-]{0,39}){2}$/;

/** A value without its inline "# comment". */
const bare = (raw: string): string =>
  raw
    .replace(/\s+#.*$/, "")
    .replace(/^#.*$/, "")
    .trim();

/** True for a calendar day written YYYY-MM-DD: 2027-02-30 is none. */
function isDay(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === text;
}

/** The same day a year later, to compare a day with as text: 29 February gives a day that is none, and still sorts after the 28th. */
const yearAfter = (day: string): string => `${String(Number(day.slice(0, 4)) + 1).padStart(4, "0")}${day.slice(4)}`;

/**
 * The record of a profile's values; undefined without any SN_AUTH_* line. Anything else than a complete and well-formed
 * record is a ConfigError naming the file and the field, never the value: it may be a pasted secret.
 */
export function parseAuthRecord(values: Readonly<Record<string, string>>, file: string): AuthRecord | undefined {
  const given = Object.keys(values).filter((key) => /^SN_AUTH_/i.test(key));
  if (!given.length) return undefined;
  const bad = (why: string): ConfigError => new ConfigError(`${file}: ${why}`, HINT);
  const unknown = given.find((key) => !FIELDS.includes(key));
  // The name is repeated only when it looks like a mistyped field: anything else may be a value pasted before the "=".
  if (unknown !== undefined)
    throw bad(`${/^SN_AUTH_[A-Z_]{0,16}$/i.test(unknown) ? unknown : "a line that starts with SN_AUTH_"} is not a field of the authorisation record`);
  // An empty SN_AUTH_ALLOWS is an answer: no opt-in.
  const missing: string[] = REQUIRED.filter((key) => /^(?:#(?:\s.*)?)?$/.test((values[key] ?? "").trim()));
  if (values.SN_AUTH_ALLOWS === undefined) missing.push("SN_AUTH_ALLOWS");
  if (missing.length) throw bad(`the authorisation record is not complete: ${missing.join(", ")} missing or empty`);

  const text = (key: (typeof REQUIRED)[number]): string => {
    const value = (values[key] ?? "").trim();
    if (value.length > TEXT_MAX || CONTROL_CHARACTERS.test(value) || /<[^>]*>/.test(value))
      throw bad(`${key} must be one plain line of at most ${TEXT_MAX} characters, without the template's <placeholder>`);
    return value;
  };
  const day = (key: string): string => {
    const value = bare(values[key] ?? "");
    if (!isDay(value)) throw bad(`${key} must be a calendar day written YYYY-MM-DD`);
    return value;
  };
  /** The distinct, non-empty parts of a list; `what` names it in the message. */
  const parts = (list: string, separator: string, what: string, known: (part: string) => boolean): string[] => {
    const found = list.split(separator).map((part) => part.trim());
    found.forEach((part, i) => {
      if (!known(part)) throw bad(`${what}: entry ${i + 1} is not known or not well formed`);
      if (found.indexOf(part) !== i) throw bad(`${what}: entry ${i + 1} is there twice`);
    });
    return found;
  };

  const [owner, approval, purpose] = [text("SN_AUTH_OWNER"), text("SN_AUTH_APPROVAL"), text("SN_AUTH_PURPOSE")];
  const [date, expires] = [day("SN_AUTH_DATE"), day("SN_AUTH_EXPIRES")];
  if (expires < date) throw bad("SN_AUTH_EXPIRES is before SN_AUTH_DATE");
  if (expires > yearAfter(date)) throw bad("SN_AUTH_EXPIRES is more than 12 months after SN_AUTH_DATE");

  const allowed = bare(values.SN_AUTH_ALLOWS ?? "").toLowerCase();
  if (allowed.length > ALLOWS_MAX) throw bad(`SN_AUTH_ALLOWS is longer than ${ALLOWS_MAX} characters`);
  const allows: AllowToken[] = [];
  const providers: string[] = [];
  const lists: { domains: string[]; story: string[] } = { domains: [], story: [] };
  const take = (token: string): boolean => {
    const value = token.slice(token.indexOf("=") + 1);
    if ((ALLOW_TOKENS as readonly string[]).includes(token)) allows.push(token as AllowToken);
    else if (token.startsWith("provider=") && PROVIDER.test(value)) providers.push(value);
    else if (token.startsWith("domains=") && !lists.domains.length) lists.domains = parts(value, "|", "SN_AUTH_ALLOWS domains=", (id) => SYS_ID.test(id));
    else if (token.startsWith("story=") && !lists.story.length)
      lists.story = parts(value, "+", "SN_AUTH_ALLOWS story=", (kind) => (STORY_KINDS as readonly string[]).includes(kind));
    else return false;
    return true;
  };
  if (allowed) parts(allowed, ",", "SN_AUTH_ALLOWS", take);

  const steps = bare(values.SN_AUTH_CLEANUP ?? "").toLowerCase();
  const isStep = (step: string): boolean => (CLEANUP_STEPS as readonly string[]).includes(step);
  let cleanup: AuthRecord["cleanup"];
  if (steps || bare(values.SN_AUTH_CLEANUP_DATE ?? ""))
    cleanup = { steps: parts(steps, ",", "SN_AUTH_CLEANUP", isStep) as CleanupStep[], date: day("SN_AUTH_CLEANUP_DATE") };

  const fields = { owner, approval, purpose, date, expires, allows: allows.sort(), domains: lists.domains.sort(), story: lists.story.sort() };
  const record = { ...fields, providers: providers.sort(), ...(cleanup ? { cleanup: { ...cleanup, steps: cleanup.steps.sort() } } : {}) };
  return { id: createHash("sha256").update(JSON.stringify(record)).digest("hex").slice(0, 32), ...record };
}

/** What dataPolicy reads of a record. */
export interface RecordInput {
  record: RecordState;
  recordExpired?: string;
  recordWhy?: string;
  cleanedUp?: boolean;
  authorisation?: AuthRecord;
}

/**
 * The state of a profile's record on the UTC day of `now`, which only a profile with one asks, before the class, the role
 * and a suspected clone count (policy.ts).
 */
export function recordOn(authorisation: AuthRecord | undefined, now: () => number): RecordInput {
  if (!authorisation) return { record: "missing" };
  const today = new Date(now()).toISOString().slice(0, 10);
  const { date, expires, cleanup } = authorisation;
  const cleanedUp = cleanup !== undefined && cleanup.date <= today && CLEANUP_STEPS.every((step) => cleanup.steps.includes(step));
  if (today > expires) return { record: "expired", recordExpired: expires, cleanedUp, authorisation };
  if (today < date) return { record: "invalid", recordWhy: `it starts on ${date}`, cleanedUp, authorisation };
  return { record: "valid", cleanedUp, authorisation };
}

/** What `instances` and `doctor` show of a record: never its owner, approval or purpose, which are a person's free text. */
export interface AuthorisationView extends Partial<Pick<AuthRecord, "id" | "expires" | "allows" | "domains" | "story" | "providers" | "cleanup">> {
  state: RecordState;
  /** Why a record that is there is `invalid`. */
  why?: string;
}

/** The view of a profile's record; undefined for a profile that has none and needs none. */
export function authorisationView({ record, authorisation }: Pick<DataPolicy, "record" | "authorisation">): AuthorisationView | undefined {
  const { state, why, given } = authorisation;
  if (!given) return record === "not-needed" ? undefined : { state };
  const { id, expires, allows, domains, story, providers, cleanup } = given;
  return { state, ...(why ? { why } : {}), id, expires, allows, domains, story, providers, ...(cleanup ? { cleanup } : {}) };
}

/** The same view as one phrase of `doctor`'s detail; without a record only a profile that needs one has a view. */
export function authorisationText(view: AuthorisationView): string {
  if (view.id === undefined) return "no authorisation record: discover is refused";
  const allows = [
    ...(view.allows ?? []),
    ...(view.domains?.length ? [`domains=${view.domains.join("|")}`] : []),
    ...(view.story?.length ? [`story=${view.story.join("+")}`] : []),
    ...(view.providers ?? []).map((provider) => `provider=${provider}`),
  ];
  const cleanup = view.cleanup ? `, cleanup ${view.cleanup.steps.join(" and ")} on ${view.cleanup.date}` : "";
  return `authorisation record ${view.id} ${view.state}${view.why ? ` (${view.why})` : ""}, expires ${view.expires}, allows ${allows.join(", ") || "no opt-in"}${cleanup}`;
}

/** The `authId` of a `started` line: only on `confidential` (level a), null without a valid record. */
export function authIdField({ record, authorisation }: Pick<DataPolicy, "record" | "authorisation">): { authId?: string | null } {
  if (record === "not-needed") return {};
  return { authId: record === "valid" ? (authorisation.given?.id ?? null) : null };
}
