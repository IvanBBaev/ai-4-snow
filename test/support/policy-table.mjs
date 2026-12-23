// The one table of `ai4snow.policy` texts (B-966): src/instance-policy.ts and the ES5 fragment of src/prelude/policy.ts are
// both held to it, and to each other on every text of it.

export const FP = `SHA256:${"a".repeat(43)}`;
export const OTHER_FP = `SHA256:${"B-_9".repeat(10)}xyz`;
/** The property's read throws. */
export const UNREADABLE = Symbol("unreadable");

const GOOD = `keys=${FP}; writes=story-only`;
/** A policy v0 takes as written: the keys, whether it says writes=story-only. */
const plain = (keys, writes = null) => ({ present: true, keys, writes, mode: null, fault: null });
const NONE = { present: false, keys: [], writes: null, mode: null, fault: null };
const OFF = { mode: "off", fault: null };
const READ_ONLY = { present: true, keys: [], writes: null, mode: "read-only", fault: "malformed" };
/** Malformed, and it names off or no-copy: every POST stops. */
const STOPS = { present: true, keys: [], writes: null, mode: "off", fault: "malformed" };
const later = (keys = [], writes = null) => ({ present: true, keys, writes, mode: "read-only", fault: "unsupported" });

/** [text, what it parses to]. */
export const POLICIES = [
  // Missing, empty, unreadable.
  [null, NONE],
  ["", NONE],
  [" \t\r\n ", NONE],
  [UNREADABLE, STOPS],
  // keys and writes.
  [GOOD, plain([FP], "story-only")],
  [`  KEYS = ${FP} ,\t${OTHER_FP}\r\n;\nWrites = Story-Only  `, plain([FP, OTHER_FP], "story-only")],
  [`keys=${FP}`, plain([FP])],
  [`keys=${OTHER_FP};writes=story-only`, plain([OTHER_FP], "story-only")],
  ["writes=story-only", plain([], "story-only")],
  // mode off and no-copy, alone, with others and in any case.
  ["mode=off", { ...plain([]), ...OFF }],
  ["mode=no-copy", { ...plain([]), ...OFF }],
  ["MODE=OFF", { ...plain([]), ...OFF }],
  ["mode=No-Copy", { ...plain([]), ...OFF }],
  ["mode=off,off", { ...plain([]), ...OFF }],
  ["mode=read-only,no-copy", { ...plain([]), ...OFF }],
  ["mode=ticket-required , off", { ...plain([]), ...OFF }],
  [`mode=off; ${GOOD}`, { ...plain([FP], "story-only"), ...OFF }],
  ["mode=off; stories=on; never=incident", { ...plain([]), ...OFF }],
  // Grammar v2's other values, which v0 does not build.
  ["mode=read-only", later()],
  ["mode=ticket-required", later()],
  ["mode=none", later()],
  ["mode=read-only,ticket-required", later()],
  [`stories=on; ${GOOD}`, later([FP], "story-only")],
  ["stories=off", later()],
  [`${GOOD}; never=incident, x_acme_*`, later([FP], "story-only")],
  ["writes=any", later()],
  ["writes=none", later()],
  // Unknown keys, OD-31's levers among them.
  ["knowledgeChecks=off", STOPS],
  ["code=off", STOPS],
  [`${GOOD}; maxSessions=1`, READ_ONLY],
  [`${GOOD}; discoverWindow=22:00-05:00 UTC`, READ_ONLY],
  [`${GOOD}; constructor=1`, READ_ONLY],
  [`${GOOD}; __proto__=1`, READ_ONLY],
  [`${GOOD}; toString=on`, READ_ONLY],
  // Duplicate keys and keys in the list.
  [`${GOOD}; writes=story-only`, READ_ONLY],
  [`keys=${FP}; KEYS=${OTHER_FP}`, READ_ONLY],
  [`keys=${FP},${FP}`, READ_ONLY],
  // Stray parts and separators.
  [`${GOOD};`, READ_ONLY],
  [`; ${GOOD}`, READ_ONLY],
  [`keys=${FP};; writes=story-only`, READ_ONLY],
  [`keys=${FP} writes=story-only`, READ_ONLY],
  [`keys=${FP}, writes=story-only`, READ_ONLY],
  ["story-only", READ_ONLY],
  ["off", STOPS],
  [";", READ_ONLY],
  ["=", READ_ONLY],
  ["=off", STOPS],
  ["mode", READ_ONLY],
  ["neverx", READ_ONLY],
  // Values that are none.
  ["mode=", READ_ONLY],
  ["mode=off,", STOPS],
  ["mode=off=off", STOPS],
  ["mode=on", READ_ONLY],
  ["mode=off; bogus=1", STOPS],
  ["mode=constructor", READ_ONLY],
  ["writes=", READ_ONLY],
  ["writes=storyonly", READ_ONLY],
  ["writes=constructor", READ_ONLY],
  ["writes=story-only,story-only", READ_ONLY],
  ["writes=story-only,any", READ_ONLY],
  ["stories=", READ_ONLY],
  ["stories=maybe", READ_ONLY],
  ["stories=toString", READ_ONLY],
  ["stories=constructor", READ_ONLY],
  ["never=", READ_ONLY],
  ["never=incident,", READ_ONLY],
  ["never=in*cident", READ_ONLY],
  ["never=*", READ_ONLY],
  ["never=Incident", READ_ONLY],
  ["never=incident**", READ_ONLY],
  [`never=${"a".repeat(80)}`, later()],
  [`never=${"a".repeat(81)}`, READ_ONLY],
  // Fingerprints that are none.
  ["keys=", READ_ONLY],
  [`keys=${FP},`, READ_ONLY],
  [`keys=${FP}a`, READ_ONLY],
  [`keys=${FP.slice(0, -1)}`, READ_ONLY],
  [`keys=sha256:${"a".repeat(43)}`, READ_ONLY],
  [`keys=${"a".repeat(43)}`, READ_ONLY],
  [`keys=SHA256:${"a".repeat(42)}+`, READ_ONLY],
  [`keys=SHA256:${"a".repeat(42)}=`, READ_ONLY],
  [`keys=*`, READ_ONLY],
  [`keys="${FP}"`, READ_ONLY],
  // Characters one engine might fold or trim and another not: a Kelvin sign, a long s, a no-break space, a BOM, a vertical tab.
  [`\u212Aeys=${FP}`, READ_ONLY],
  ["write\u017F=story-only", READ_ONLY],
  ["mode=\u00A0off", STOPS],
  ["\uFEFFmode=off", STOPS],
  ["mode=off\u000B", STOPS],
  ["mode=off\u2028", STOPS],
  ["\u00A0", READ_ONLY],
  ["mode=\u043Eff", READ_ONLY],
  ["\u00E9\u20AC\u{1F600}\uD800x\uDC00", READ_ONLY],
  // A malformed policy that names no-copy anywhere, in any case.
  ["mode=no-copy; maxSessions=1", STOPS],
  ["MODE=No-Copy,bogus", STOPS],
  ["NO-COPY", STOPS],
  ["mode=no-copy;", STOPS],
  ["mode=no-copy; mode=read-only", STOPS],
  ["xno-copyx", STOPS],
  ["never=no-copy", STOPS],
  ["bogus=1; note: please, nO-cOpY!", STOPS],
  // A malformed policy that holds the word off (OD-78 E18-Q1): the slips of an emergency stop, in any case.
  ["mode=off;", STOPS],
  ["mode=read-only; mode=off", STOPS],
  ["mode=off; mode=read-only", STOPS],
  [`${GOOD}\nmode=off`, STOPS],
  ["mode: off", STOPS],
  ["mode:off", STOPS],
  ["mode off", STOPS],
  ["Off", STOPS],
  ["OFF!", STOPS],
  ["please turn it oFf.", STOPS],
  ['mode="off"', STOPS],
  ["mode=on,off", STOPS],
  // Whatever key it stands under; well formed, stories=off is only not supported (above).
  ["stories=off; bogus", STOPS],
  ["writes=off", STOPS],
  // Part of another word, on either side: no off.
  ["xoff", READ_ONLY],
  ["bogus=x-off", READ_ONLY],
  ["bogus=x_off", READ_ONLY],
  ["bogus=9off", READ_ONLY],
  ["bogus=Zoff", READ_ONLY],
  ["offx", READ_ONLY],
  ["bogus=off-x", READ_ONLY],
  ["bogus=off_x", READ_ONLY],
  ["bogus=off9", READ_ONLY],
  ["bogus=offZ", READ_ONLY],
  [`keys=SHA256:${"a".repeat(19)}-off-${"b".repeat(19)};`, READ_ONLY],
  [`keys=SHA256:${"a".repeat(39)}-off;`, READ_ONLY],
  ["never=off_x;", READ_ONLY],
  ["never=off_x", later()],
  // A whole one after a part of a word is still one; a misspelled one is none.
  ["xoff off", STOPS],
  ["mode=of", READ_ONLY],
  ["mode=of f", READ_ONLY],
  // Longer than a policy is read: malformed, whatever it says.
  [`${GOOD}${" ".repeat(4000 - GOOD.length)}`, plain([FP], "story-only")],
  [`${GOOD}${" ".repeat(4001 - GOOD.length)}`, READ_ONLY],
  [`mode=no-copy${" ".repeat(4001)}`, STOPS],
  [`mode=off${" ".repeat(4001)}`, STOPS],
  [`${"x".repeat(4001)} off`, STOPS],
  [`${"x".repeat(4001)}off`, READ_ONLY],
  [" ".repeat(5000), NONE],
];

/** What the table's asks expect of a parsed policy; written out from the item's rules, not from the code. */
export function expected(policy, text, ask) {
  if (policy.mode === "off") return policy.fault === "malformed" ? "malformed" : "mode";
  if (ask?.ask === "read") return null;
  if (policy.fault) return policy.fault;
  if (ask?.ask === "write") return policy.writes ? "writes" : null;
  if (!["story", "open"].includes(ask?.ask) || !policy.keys.includes(ask.keyFp)) return "key";
  if (ask.ask === "open") return policy.writes && ask.profileWrites === "story-only" ? null : "story-only";
  return ask.signed === text ? null : "changed";
}

/** Every ask for one text: a read, another write, story POSTs under the same and another text, the opening, and asks that are none. */
export const asksFor = (text) => [
  { ask: "read" },
  { ask: "write" },
  { ask: "story", keyFp: FP, signed: text },
  { ask: "story", keyFp: FP, signed: `${String(text)} ` },
  { ask: "story", keyFp: FP, signed: null },
  { ask: "story", keyFp: FP },
  { ask: "story", keyFp: OTHER_FP, signed: text },
  { ask: "story", signed: text },
  { ask: "story", keyFp: "", signed: text },
  { ask: "open", keyFp: FP, profileWrites: "story-only" },
  { ask: "open", keyFp: FP, profileWrites: null },
  { ask: "open", keyFp: FP, profileWrites: "Story-Only" },
  { ask: "open", keyFp: FP },
  { ask: "open", keyFp: OTHER_FP, profileWrites: "story-only" },
  { ask: "bogus", keyFp: FP, signed: text, profileWrites: "story-only" },
  { keyFp: FP, signed: text },
  null,
];
