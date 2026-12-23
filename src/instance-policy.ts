// The instance policy v0 (B-966, POLICY-KEYS; OD-61 E1-B-269, OD-64 E4-Q2): the property `ai4snow.policy`, which only
// the instance's owner sets, in the instance UI. Pure: the text is an input, and nothing here reads or writes.
//
// `key=value` pairs separated by ";", in grammar v2's five keys. v0 builds `keys` (B-913's fingerprints), `writes`
// (`story-only`) and, of `mode`, `off` and `no-copy`, which means `off` until B-989. The rest of v2's values are
// B-269's: a policy that uses one is `unsupported`. A stray, duplicate or unknown part makes the whole policy
// `malformed`. Both read as read-only: every write and every story POST is refused, and a plain read runs. A malformed
// policy that holds the word off (OD-78 E18-Q1) or names no-copy, anywhere and in any case, stops every POST.
//
// src/prelude/policy.ts is the same parser and the same decision in ES5, which `before()` applies on the instance;
// test/prelude/policy.test.js holds the two to one table of texts. White space is space, tab, CR and LF only, and names
// are matched as ASCII, so that the two engines cannot disagree on a character.
import { createHash } from "node:crypto";
import type { KeyFp, PolicyReason, Sha256Hex } from "./story/types.js";

export const POLICY_PROPERTY = "ai4snow.policy";
/** The longest text that is read; a longer one is malformed. */
export const POLICY_MAX = 4000;
/** The one value of `writes` v0 builds, in the policy and in the profile (SN_WRITES). */
export const STORY_ONLY = "story-only";

/** `null`: the instance has no such property, or an empty one. Any other value than a string: it could not be read. */
export type PolicyText = string | null | undefined;

export interface InstancePolicy {
  /** False for a missing property, and for one that is empty or only white space. */
  present: boolean;
  /** SHA-256 of the exact text (UTF-8); null without one, and past POLICY_MAX. */
  sha256: Sha256Hex | null;
  /** The listed fingerprints; none from a malformed policy. */
  keys: KeyFp[];
  writes: typeof STORY_ONLY | null;
  /** The mode in force: `off` stops every POST, `read-only` every write and every story POST. */
  mode: "off" | "read-only" | null;
  /** Why it is not taken as written. */
  fault: "malformed" | "unsupported" | null;
}

/** What a POST, or the opening of a frame, asks of the policy. */
export type PolicyAsk =
  | { ask: "read" }
  /** A write run that is no story apply. */
  | { ask: "write" }
  /** A story POST in an open frame: the key that signed it, and the exact text the person signed last. */
  | { ask: "story"; keyFp: KeyFp; signed: string }
  /** `story frame open` and `resume`: the key that is to sign, and the profile's SN_WRITES. */
  | { ask: "open"; keyFp: KeyFp; profileWrites: string | null };

export interface InstancePolicyApi {
  parsePolicy(text: PolicyText): InstancePolicy;
  /** `null` when the policy admits what is asked; else the reason it does not. */
  check(text: PolicyText, ask: PolicyAsk): PolicyReason | null;
}

/** The end of every refusal's text. */
export const POLICY_TAIL =
  " No flag unlocks this. Nothing ran; tell the user. The CLI never sets this property: the owner of the instance sets it in the instance UI.";
/** Each refusal's text, on both sides. Each goes into a single-quoted ES5 literal: no quote, no backslash. */
export const POLICY_MESSAGES: Readonly<Record<PolicyReason, string>> = {
  mode: `The instance policy (${POLICY_PROPERTY}) stops every script this CLI wraps: its mode is off, or no-copy, which this version takes as off.${POLICY_TAIL}`,
  malformed: `The instance policy (${POLICY_PROPERTY}) is malformed or could not be read, so writes and story steps are refused, and reads too when it names off or no-copy, or could not be read.${POLICY_TAIL}`,
  unsupported: `The instance policy (${POLICY_PROPERTY}) uses a key or a value this version does not support, so it counts as read-only: writes and story steps are refused.${POLICY_TAIL}`,
  writes: `The instance policy (${POLICY_PROPERTY}) says writes=${STORY_ONLY}: only a step of a story writes on this instance.${POLICY_TAIL}`,
  key: `The instance policy (${POLICY_PROPERTY}) is missing or does not list the approval key of this story in keys=.${POLICY_TAIL}`,
  "story-only": `A story frame needs writes=${STORY_ONLY} in the instance policy (${POLICY_PROPERTY}) and SN_WRITES=${STORY_ONLY} in the instance profile, and one of them is missing.${POLICY_TAIL}`,
  changed: `The instance policy (${POLICY_PROPERTY}) is not the one the person signed last for this story.${POLICY_TAIL}`,
};

/** B-913's format (src/approval/key-file.ts). */
export const KEY_FP = /^SHA256:[A-Za-z0-9_-]{43}$/;
export const TABLE_PATTERN = /^[a-z][a-z0-9_]{0,79}\*?$/;
/** A key, or a value that is a word: matched before it is lower-cased, so that no other letter folds into it. */
export const WORD = /^[A-Za-z-]+$/;
/**
 * A malformed policy that holds the word `off` stops every POST (OD-78 E18-Q1): in any ASCII case, with no letter, digit,
 * `_` or `-` next to it, so that a fingerprint's `-off-` or a table `off_x` is not one. Both engines use this expression.
 */
export const NAMES_OFF = /(^|[^A-Za-z0-9_-])[Oo][Ff][Ff](?![A-Za-z0-9_-])/;
/** Grammar v2's words that v0 knows and does not build. */
export const LATER = { mode: ["read-only", "ticket-required", "none"], writes: ["any", "none"], stories: ["on", "off"] } as const;

const isSpace = (c: string): boolean => c === " " || c === "\t" || c === "\r" || c === "\n";

function trim(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && isSpace(text.charAt(start))) start++;
  while (end > start && isSpace(text.charAt(end - 1))) end--;
  return text.slice(start, end);
}

const word = (text: string): string => (WORD.test(text) ? text.toLowerCase() : "");

type Pairs = Pick<InstancePolicy, "keys" | "writes"> & { off: boolean; later: boolean };

/** The pairs of a policy, or null when any part of it is not one. */
function pairsOf(text: string): Pairs | null {
  const pairs: Pairs = { keys: [], writes: null, off: false, later: false };
  const seen = new Set<string>();
  for (const part of text.split(";")) {
    const at = part.indexOf("=");
    if (at < 0) return null;
    const key = word(trim(part.slice(0, at)));
    if (key === "" || seen.has(key)) return null;
    seen.add(key);
    const value = trim(part.slice(at + 1));
    const values = value.split(",").map(trim);
    if (key === "keys") {
      for (const fp of values) {
        if (!KEY_FP.test(fp) || pairs.keys.includes(fp)) return null;
        pairs.keys.push(fp);
      }
    } else if (key === "mode") {
      // A repeated value says the same twice; refusing it would let `off,off` read as read-only.
      for (const mode of values.map(word)) {
        if (mode === "off" || mode === "no-copy") pairs.off = true;
        else if ((LATER.mode as readonly string[]).includes(mode)) pairs.later = true;
        else return null;
      }
    } else if (key === "writes") {
      if (word(value) === STORY_ONLY) pairs.writes = STORY_ONLY;
      else if ((LATER.writes as readonly string[]).includes(word(value))) pairs.later = true;
      else return null;
    } else if (key === "stories") {
      if (!(LATER.stories as readonly string[]).includes(word(value))) return null;
      pairs.later = true;
    } else if (key === "never") {
      if (!values.every((table) => TABLE_PATTERN.test(table))) return null;
      pairs.later = true;
    } else return null;
  }
  return pairs;
}

export const parsePolicy: InstancePolicyApi["parsePolicy"] = (text) => {
  // Unreadable: it may say off or no-copy, so it stops every POST.
  if (text !== null && typeof text !== "string") return { present: true, sha256: null, keys: [], writes: null, mode: "off", fault: "malformed" };
  if (text === null || trim(text) === "") return { present: false, sha256: null, keys: [], writes: null, mode: null, fault: null };
  const long = text.length > POLICY_MAX;
  const sha256 = long ? null : createHash("sha256").update(text, "utf8").digest("hex");
  const pairs = long ? null : pairsOf(text);
  if (!pairs)
    return { present: true, sha256, keys: [], writes: null, mode: NAMES_OFF.test(text) || /no-copy/i.test(text) ? "off" : "read-only", fault: "malformed" };
  return {
    present: true,
    sha256,
    keys: pairs.keys,
    writes: pairs.writes,
    mode: pairs.off ? "off" : pairs.later ? "read-only" : null,
    fault: pairs.later && !pairs.off ? "unsupported" : null,
  };
};

export const check: InstancePolicyApi["check"] = (text, ask) => {
  const policy = parsePolicy(text);
  // An ask that is none of the four, or none at all, is a story POST's without a key.
  const kind = (ask as PolicyAsk | null | undefined)?.ask;
  if (policy.mode === "off") return policy.fault ?? "mode";
  if (kind === "read") return null;
  if (policy.fault) return policy.fault;
  if (kind === "write") return policy.writes === STORY_ONLY ? "writes" : null;
  if (!ask || (ask.ask !== "story" && ask.ask !== "open") || !policy.keys.includes(ask.keyFp)) return "key";
  if (ask.ask === "open") return policy.writes === STORY_ONLY && ask.profileWrites === STORY_ONLY ? null : "story-only";
  return ask.signed === text ? null : "changed";
};
