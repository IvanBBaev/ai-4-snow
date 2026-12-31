// META-HIDDEN-CHAR (B-021, FIX-067; OD-42 U3, I3-SEC-07): bidi controls and invisible characters
// in a script are refused wherever they stand (Trojan Source), and src/untrusted.ts holds the one
// set that the rule, the output escaping and the --file warning share. The fixtures
// (fixtures/META-HIDDEN-CHAR/) hold the raw characters in scripts that parse; here every listed
// code point, written as a JS escape, runs through the whole verdict in a comment, a string
// literal, a template, a regular expression and between tokens, with every flag and comment.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parse } from "../../vendor/acorn/acorn.mjs";
import { TRANSFORMS } from "../../scripts/analyzer-mutate.mjs";
import { analyzeScript, createSource, parseSource } from "../../build/analyzer/index.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { MAX_HIDDEN_LINES, hiddenCharFindings, hiddenCharName } from "../../build/analyzer/rules/hidden.js";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { appendHistory, purgeHistory } from "../../build/history.js";
import { stderrLine } from "../../build/output.js";
import { sanitiseReason, scriptLiteral } from "../../build/protocol.js";
import { hiddenParamWarning } from "../../build/script-input.js";
import { escapeHiddenInJson, hiddenCharacters, visibleText } from "../../build/untrusted.js";
// FIX-208's detector and comment rule by the module's name, so that a build without them fails its tests one by one, not the file.
import * as untrusted from "../../build/untrusted.js";
import * as hiddenRule from "../../build/analyzer/rules/hidden.js";
import { fixtureFiles, negativeCorpus, readFixture } from "../support/analyzer-corpus.mjs";
import { tempDir } from "../support/tmp.mjs";

const RULE = "META-HIDDEN-CHAR";

/** B-021's list, written out on purpose: the shared-set test fails when the code drifts from it. */
const B021 = [
  ["bidi embeddings and overrides", 0x202a, 0x202e],
  ["bidi isolates", 0x2066, 0x2069],
  ["zero-width characters and direction marks", 0x200b, 0x200f],
  ["invisible format characters", 0x2060, 0x2064],
  ["the zero-width no-break space", 0xfeff, 0xfeff],
  ["Unicode tags", 0xe0000, 0xe007f],
];
/** FIX-067's additions to the same set, written out the same way. */
const FIX067 = [
  ["the Arabic letter mark", 0x061c, 0x061c],
  ["the soft hyphen", 0x00ad, 0x00ad],
  ["the Hangul choseong and jungseong fillers", 0x115f, 0x1160],
  ["the Hangul filler", 0x3164, 0x3164],
  ["the halfwidth Hangul filler", 0xffa0, 0xffa0],
  ["the Mongolian free variation selectors and vowel separator", 0x180b, 0x180f],
  ["the combining grapheme joiner", 0x034f, 0x034f],
  ["variation selectors 1 to 16", 0xfe00, 0xfe0f],
  ["variation selectors 17 to 256", 0xe0100, 0xe01ef],
];
/**
 * FIX-103's: the rest of Unicode's format characters and default-ignorable code points, in blocks written out so
 * that a narrower Unicode table cannot shrink the set, and the unassigned default-ignorable ranges.
 */
const FIX103 = [
  ["the deprecated format characters", 0x206a, 0x206f],
  ["the unassigned default-ignorable code point between the invisible operators and the isolates", 0x2065, 0x2065],
  ["the interlinear annotation characters", 0xfff9, 0xfffb],
  ["the unassigned default-ignorable code points before them", 0xfff0, 0xfff8],
  ["the Khmer inherent vowels", 0x17b4, 0x17b5],
  ["the prepended marks added after the first table", 0x0890, 0x0891],
  ["the Arabic end of ayah mark", 0x08e2, 0x08e2],
  ["the Kaithi number sign above", 0x110cd, 0x110cd],
  ["the shorthand format controls", 0x1bca0, 0x1bca3],
  ["the musical symbol format controls", 0x1d173, 0x1d17a],
  ["the Egyptian hieroglyph format controls", 0x13430, 0x1343f],
  ["the prepended marks of Arabic, Syriac and Kaithi", 0x0600, 0x0605],
  ["the Arabic end of ayah, the Syriac abbreviation mark and the Kaithi number sign", 0x06dd, 0x06dd],
  ["the Syriac abbreviation mark", 0x070f, 0x070f],
  ["the Kaithi number signs", 0x110bd, 0x110bd],
  ["the unassigned default-ignorable code points of the tag block", 0xe0080, 0xe00ff],
  ["the unassigned default-ignorable code points after the variation selectors", 0xe01f0, 0xe0fff],
];
const SPEC = [...B021, ...FIX067];
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const PROPERTY = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const LISTED = [
  ...new Set([
    ...SPEC.flatMap(([, from, to]) => range(from, to)),
    ...FIX103.flatMap(([, from, to]) => range(from, to)),
    ...range(0, 0x10ffff).filter((cp) => (cp < 0xd800 || cp > 0xdfff) && PROPERTY.test(String.fromCodePoint(cp))),
  ]),
].sort((a, b) => a - b);
const ADDED = FIX067.flatMap(([, from, to]) => range(from, to)).sort((a, b) => a - b);
const char = (cp) => String.fromCodePoint(cp);
const label = (cp) => `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
/** FIX-208: the space separators (Unicode `Zs`), written out on purpose, and as the running Node's table names them. */
const ZS = [0x0020, 0x00a0, 0x1680, ...range(0x2000, 0x200a), 0x202f, 0x205f, 0x3000];
const LISTED_SET = new Set(LISTED);
const SPACES = new Set([...ZS, ...range(0, 0xffff).filter((cp) => /\p{Zs}/u.test(char(cp)))]);
/**
 * FIX-208: how the instance's engine reads a code point above U+FFFF in code, by its low 16 bits: `"format"` when they
 * are in the set's BMP part, `"space"` when they are a space separator otherwise.
 */
const aliasOf = (cp) => (cp <= 0xffff ? undefined : LISTED_SET.has(cp & 0xffff) ? "format" : SPACES.has(cp & 0xffff) ? "space" : undefined);
/** The code aliases the set does not hold itself: only code refuses them. */
const CODE_ALIASES = range(0x10000, 0x10ffff).filter((cp) => aliasOf(cp) !== undefined && !LISTED_SET.has(cp));
/** The ES5 spelling of a code point in a string: \uXXXX, or a surrogate pair above U+FFFF. */
const escaped = (cp) => {
  const units = char(cp);
  let out = "";
  for (let i = 0; i < units.length; i++) out += `\\u${units.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0")}`;
  return out;
};

test("the rule, the output escaping, the --file warning and untrusted.ts's set are one set: B-021's, FIX-067's and FIX-103's code points: Unicode's `Cf` and default-ignorable ones", () => {
  const breaks = new Set([0x0a, 0x0d, 0x2028, 0x2029]);
  const all = [];
  for (let cp = 0; cp <= 0x10ffff; cp++) if ((cp < 0xd800 || cp > 0xdfff) && !breaks.has(cp)) all.push(cp);
  const chars = all.map(char);
  const listed = new Set(LISTED);

  // The rule, one code point per line after a letter, so each stands at column 2, in chunks of
  // MAX_HIDDEN_LINES lines so that every line keeps a finding of its own. That is code, where the
  // rule also refuses FIX-208's code aliases, which the escaping, the helper and the warning below
  // leave as they are.
  const fired = [];
  for (let i = 0; i < all.length; i += MAX_HIDDEN_LINES) {
    const chunk = all.slice(i, i + MAX_HIDDEN_LINES);
    for (const f of hiddenCharFindings(createSource(chunk.map((cp) => `a${char(cp)}`).join("\n")))) {
      const cp = chunk[f.line - 1];
      assert.equal(f.column, 2);
      assert.ok(f.message.startsWith(`Line ${f.line} holds a hidden character (${label(cp)} `), f.message);
      fired.push(cp);
    }
  }
  assert.deepEqual(
    fired,
    [...LISTED, ...CODE_ALIASES].sort((a, b) => a - b),
  );
  // untrusted.ts: the helper the rule and the warning use, the JSON escaping and the Markdown views
  // (which also make the control characters visible).
  const text = chars.join("\n");
  assert.deepEqual(
    Array.from(hiddenCharacters(text), (h) => h.codePoint),
    LISTED,
  );
  const changed = (out) => {
    const lines = out.split("\n");
    return all.filter((_, i) => lines[i] !== chars[i]);
  };
  assert.deepEqual(changed(escapeHiddenInJson(text)), LISTED);
  const control = (cp) => cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f);
  assert.deepEqual(
    changed(visibleText(text)),
    all.filter((cp) => listed.has(cp) || (control(cp) && cp !== 0x09)),
  );
  // The --file warning.
  for (const cp of LISTED) assert.ok(hiddenParamWarning("p", `x${char(cp)}`)?.startsWith(`--file p: 1 hidden character (${label(cp)});`), label(cp));
  assert.equal(
    hiddenParamWarning(
      "p",
      all
        .filter((cp) => !listed.has(cp))
        .map(char)
        .join("\n"),
    ),
    undefined,
  );
  // Line breaks are no hidden characters.
  for (const cp of breaks) {
    assert.deepEqual(hiddenCharFindings(createSource(`a${char(cp)}b`)), []);
    assert.equal(escapeHiddenInJson(char(cp)), char(cp));
  }
  // Every one has its name in the message.
  for (const cp of LISTED) assert.match(hiddenCharName(cp), /^U\+[0-9A-F]{4,5} [A-Z]/, label(cp));
  assert.deepEqual(
    LISTED.filter((cp) => !hiddenCharName(cp).startsWith(`${label(cp)} `)),
    [],
  );
});

test("a reason, a ticket and a ticket waiver lose every code point of the set after NFKC, not only the format characters (sanitiseReason; FIX-067)", () => {
  assert.deepEqual(
    LISTED.filter((cp) => sanitiseReason(`a${char(cp)}b`) !== "ab"),
    [],
  );
  assert.equal(sanitiseReason(LISTED.map(char).join("")), "");
});

test("FIX-072: no code point of the set stands raw in a history line, appended or rewritten, in the posted parameters or on stderr, and no other one changes there", () => {
  const breaks = new Set([0x0a, 0x0d, 0x2028, 0x2029]);
  const all = range(0x20, 0x10ffff).filter((cp) => (cp < 0xd800 || cp > 0xdfff) && !breaks.has(cp));
  const text = all.map(char).join("|");
  const missing = (out, skip = () => false) => {
    const has = new Set(Array.from(out, (c) => c.codePointAt(0)));
    return all.filter((cp) => !has.has(cp) && !skip(cp));
  };

  const literal = scriptLiteral(text);
  assert.deepEqual(missing(literal), LISTED);
  // As an ES5 parser reads it, and as JSON.
  assert.equal(parse(`(${literal})`, { ecmaVersion: 5 }).body[0].expression.value, text);
  assert.equal(JSON.parse(literal), text);

  const home = tempDir("ai4snow-hidden-");
  const file = path.join(home, "history", "dev.jsonl");
  const entry = (id, at) => ({
    v: 3,
    kind: "started",
    id,
    at,
    command: "run",
    instance: "dev",
    host: "dev1.service-now.com",
    flags: {},
    reason: text,
    ticket: null,
  });
  const linesOf = () => readFileSync(file, "utf8").trim().split("\n").slice(1);
  appendHistory("dev", entry("r1", "2026-01-02T00:00:00.000Z"), home);
  // A file of a version before FIX-072: no marker, a line that nothing else changes in, and one the scrub rewrites.
  const old = tempDir("ai4snow-hidden-");
  mkdirSync(path.join(old, "history"));
  const raw = [entry("r2", "2026-01-02T00:00:00.000Z"), { ...entry("r3", "2026-01-02T00:00:00.000Z"), v: 2, inputHash: "0".repeat(64) }];
  writeFileSync(path.join(old, "history", "dev.jsonl"), raw.map((line) => `${JSON.stringify(line)}\n`).join(""));
  purgeHistory("dev", old, Date.parse("2026-01-01"));
  const rewritten = readFileSync(path.join(old, "history", "dev.jsonl"), "utf8")
    .trim()
    .split("\n")
    .slice(1);
  assert.equal(rewritten.length, 2);
  for (const line of [...linesOf(), ...rewritten]) {
    assert.deepEqual(missing(line), LISTED);
    assert.equal(JSON.parse(line).reason, text);
  }

  // stderr, where DEL and the C1 controls become a space.
  const control = (cp) => cp >= 0x7f && cp <= 0x9f;
  assert.deepEqual(missing(stderrLine(text), control), LISTED);
  for (const cp of LISTED) assert.equal(stderrLine(char(cp)), `ai-4-snow: ${visibleText(char(cp))}\n`, label(cp));
  // bin.ts keeps a copy of the set for what it prints before the CLI is loaded, or when the CLI fails: here each one and its
  // neighbours.
  const near = [...new Set(LISTED.flatMap((cp) => [cp - 1, cp, cp + 1]))].filter((cp) => all.includes(cp)).map(char);
  // The same pattern, with the blocks an older Unicode table would miss.
  const pattern = (name) => /\/(\[\\p\{Cf\}.*\])\/g?u;/.exec(readFileSync(new URL(`../../build/${name}.js`, import.meta.url), "utf8"))?.[1];
  assert.ok(pattern("untrusted"));
  assert.equal(pattern("bin"), pattern("untrusted"));
  const crash = path.join(home, "crash.mjs");
  const bin = new URL("../../build/bin.js", import.meta.url).href;
  writeFileSync(
    crash,
    `import { readFileSync } from "node:fs";
process.argv = [process.argv[0], "ai-4-snow", "--version"];
process.stdout.write = () => true;
await import(${JSON.stringify(bin)});
process.emit("uncaughtException", new Error(readFileSync(${JSON.stringify(path.join(home, "text"))}, "utf8")));
`,
  );
  // bin.ts exits once its reader has taken the whole line (FIX-217). Each crash still prints its share of the set and its
  // neighbours in a line of at most 6 KiB (FIX-210): under the 8 KiB that spawnSync's pipe, a socket pair this process
  // makes, takes at once on macOS when Node 22.13.0 makes it, so the test does not rest on that wait.
  const prefix = "ai-4-snow: internal error: ";
  const shares = [[]];
  let size = Buffer.byteLength(`${prefix}\n`);
  for (const c of near) {
    const more = Buffer.byteLength(visibleText(c));
    if (size + more > 6 * 1024) {
      shares.push([]);
      size = Buffer.byteLength(`${prefix}\n`);
    }
    shares.at(-1).push(c);
    size += more;
  }
  assert.deepEqual(shares.flat(), near);
  for (const share of shares) {
    writeFileSync(path.join(home, "text"), share.join(""));
    const { stderr, status } = spawnSync(process.execPath, [crash], { encoding: "utf8" });
    assert.equal(status, 70, stderr.slice(0, 500));
    assert.ok(Buffer.byteLength(stderr) <= 8 * 1024, `${Buffer.byteLength(stderr)} bytes in one crash`);
    assert.equal(stderr, `${prefix}${visibleText(share.join(""))}\n`);
  }
});

// --- Every code point, in every position, with every flag and comment, on every profile -------

/** Each case: the script around `c`, and the lines META-HIDDEN-CHAR must report. */
const POSITIONS = {
  // Parses: a comment, a block comment, a string literal, a template, a regular expression.
  literals: (c) => ({
    script: [`// note ${c} here`, `/* a ${c} b */`, `var s = 'a${c}b';`, `var t = \`a${c}b\`;`, `var r = /a${c}b/;`, "return [s, t, r.source];"],
    lines: [1, 2, 3, 4, 5],
  }),
  // Between tokens and inside a word: mostly a syntax error, but U+FEFF is white space to the
  // parser, and U+200C and U+200D are identifier characters inside a word.
  "between tokens": (c) => ({ script: [`var x =${c} 1;`, `var${c}y = 2;`, "return x;"], lines: [1, 2] }),
};

const SUPPRESS = " // ai4snow-disable-line META-HIDDEN-CHAR -- the user said so";
const suppressed = ({ script, lines }) => ({
  script: [
    "// ai4snow-disable-file META-HIDDEN-CHAR -- the user said so",
    "// ai4snow-disable-next-line META-HIDDEN-CHAR -- the user said so",
    // A line that ends in a string's line continuation keeps its end (FIX-208).
    ...script.map((line) => (line.endsWith("\\") ? line : `${line}${SUPPRESS}`)),
  ],
  lines: lines.map((line) => line + 2),
});

const NO_FLAGS = { write: false, allow: [], force: false, allowProtected: false };
const EVERY_FLAG = { write: true, force: true, allow: [RULE], allowHeavy: true, allowProtected: true, reason: "the user said so" };
/** The flags and contexts of `run` and `check`; `raw` is --raw, `context` stale knowledge or check's later confirmation. */
const VARIANTS = {
  "no flag": {},
  "--write": { flags: { write: true, reason: "x" } },
  "--force": { flags: { force: true } },
  "--force --write": { flags: { force: true, write: true, reason: "x" } },
  "--allow META-HIDDEN-CHAR": { flags: { allow: [RULE], reason: "x" } },
  "--allow-heavy": { flags: { allowHeavy: true } },
  "the protected confirmation": { flags: { allowProtected: true, reason: "x" } },
  "--raw": { raw: true },
  "stale and unverified knowledge": { context: { knowledgeStale: true, kbUnverified: true } },
  "check (the confirmation comes later)": { context: { confirmationLater: true } },
  "every flag at once": { flags: EVERY_FLAG, raw: true, context: { knowledgeStale: true, kbUnverified: true } },
};
/** The comments are one more way to lower a finding: with them, no flag, --force, and all of the above. */
const WITH_COMMENTS = ["no flag", "--force", "every flag at once"];

/**
 * `refusesWrites`: the script holds a write a protected instance refuses whatever the flags (a tier-X finding), so its decision there is
 * `protected`; `raw`: such a write only as the text scan reads it, so only where it judges the script (--raw, whose top-level
 * `return` does not parse); `either`: one of the two, where a reading of the script holds a never-list row, which is refused
 * first; `never`: every reading holds one, so it is blocked on both profiles under every flag. `cp`: the code point each
 * finding names, or a pattern its message matches.
 */
function assertRefused(script, lines, cp, isProtected, variant, what, refusesWrites = false) {
  const flags = { ...NO_FLAGS, ...variant.flags };
  const verdict = judgeScript(script, {
    ...(variant.raw ? { raw: true } : {}),
    flags,
    context: { protected: isProtected, ...variant.context },
    all: true,
  });
  // A protected instance refuses --write before anything else (B-227); the finding still blocks. `either`: where a
  // reading of the script holds a never-list row too, which is refused first.
  if (refusesWrites === "either") assert.ok(["block", "protected"].includes(verdict.decision), what);
  else if (refusesWrites === "never") assert.equal(verdict.decision, "block", what);
  else {
    const refuses = refusesWrites === "raw" ? variant.raw === true : refusesWrites;
    assert.equal(verdict.decision, isProtected && (flags.write || refuses) ? "protected" : "block", what);
  }
  const hidden = verdict.findings.filter((f) => f.rule === RULE);
  assert.deepEqual(
    hidden.map((f) => [f.line, f.action, f.resolve]),
    lines.map((line) => [line, "block", "fix"]),
    what,
  );
  // A code point is named by its label, never raw; a finding that names none (FIX-208's comment markers) by a pattern.
  for (const f of hidden)
    assert.ok(cp instanceof RegExp ? cp.test(f.message) : f.message.includes(label(cp)) && !`${f.message}${f.fix}`.includes(char(cp)), what);
  assert.ok(!verdict.forced.includes(RULE) && !verdict.suppressed.some((s) => s.rule === RULE), what);
  assert.deepEqual(verdict.usage, [], what);
}

/** Refused on both profiles with every flag, and with the suppression comments under the flags that take them. */
function assertRefusedEverywhere(plain, cp, what, refusesWrites = false) {
  for (const [form, { script, lines }] of [
    ["", plain],
    [" with suppression comments", suppressed(plain)],
  ]) {
    for (const isProtected of [false, true]) {
      for (const [flags, variant] of Object.entries(VARIANTS).filter(([key]) => !form || WITH_COMMENTS.includes(key))) {
        assertRefused(
          script.join("\n"),
          lines,
          cp,
          isProtected,
          variant,
          `${what}${form}, ${isProtected ? "protected" : "unprotected"}, ${flags}`,
          refusesWrites,
        );
      }
    }
  }
}

for (const [name, from, to] of [...SPEC, ...FIX103]) {
  test(`${name}: every code point is blocked in every position, with every flag and comment, on every profile`, () => {
    // FIX-103's blocks are large: their ends and middle stand for them here; the set test above holds each one.
    for (const cp of FIX103.some((entry) => entry[0] === name) ? [...new Set([from, Math.floor((from + to) / 2), to])] : range(from, to)) {
      for (const [position, build] of Object.entries(POSITIONS)) assertRefusedEverywhere(build(char(cp)), cp, `${label(cp)} ${position}`);
    }
  });
}

test("the escaped spelling of every code point passes on every profile", () => {
  for (const cp of LISTED) {
    const script = `var s = '${escaped(cp)}';\nvar t = "a" + '${escaped(cp)}';\nreturn s + t;`;
    for (const context of [{ protected: false }, { protected: true, confirmationLater: true }]) {
      const verdict = judgeScript(script, { flags: NO_FLAGS, context, all: true, includeInfo: true });
      assert.equal(verdict.decision, "pass", `${label(cp)} ${JSON.stringify(context)}`);
      assert.ok(!verdict.findings.some((f) => f.rule === RULE));
    }
  }
});

// B-021's known gaps that FIX-067 closed: each pinned script, unchanged, is refused now.
const CLOSED_GAPS = [
  ["U+061C ARABIC LETTER MARK, a bidi mark", "var s = 'a\u061Cb';\nreturn s;", 0x061c, [1]],
  ["U+3164 HANGUL FILLER, an invisible identifier", "var \u3164 = 1;\nreturn \u3164;", 0x3164, [1, 2]],
  ["U+00AD SOFT HYPHEN", "var s = 'ad\u00ADmin';\nreturn s;", 0x00ad, [1]],
];

CLOSED_GAPS.push(
  ["U+206A, a deprecated format character, in a string", "var s = 'a\u206Ab';\nreturn s;", 0x206a, [1]],
  ["U+17B4, a Khmer inherent vowel, in a string", "var s = 'a\u17B4b';\nreturn s;", 0x17b4, [1]],
);

for (const [name, script, cp, lines] of CLOSED_GAPS) {
  test(`B-021's known gap is refused (FIX-067): ${name}, on every profile under every flag and comment`, () => {
    assertRefusedEverywhere({ script: script.split("\n"), lines }, cp, label(cp));
  });
}

test("FIX-067: each Hangul filler as a variable name parses, so META-HIDDEN-CHAR alone refuses it, on every profile under every flag and comment", () => {
  for (const cp of [0x3164, 0xffa0, 0x115f, 0x1160]) {
    const plain = { script: [`var limit = 10, ${char(cp)} = 1000;`, `return limit + ${char(cp)};`], lines: [1, 2] };
    assert.equal(analyzeScript(plain.script.join("\n")).parsed, true, label(cp));
    assertRefusedEverywhere(plain, cp, `${label(cp)} as a name`);
  }
});

test("FIX-067: a variation selector after a pictograph is refused too, as an emoji's U+200D is; a pictograph alone and the escaped spelling pass", () => {
  // An emoji presentation (U+FE0F) and a text presentation (U+FE0E) sequence, a keycap, and a run
  // of selectors after an emoji, which shows as the emoji alone.
  const refused = [
    ["var s = '\u26A0\uFE0F check';", 0xfe0f],
    ["var s = '\u2714\uFE0E';", 0xfe0e],
    ["var s = '1\uFE0F\u20E3';", 0xfe0f],
    ["var s = '\u{1F600}\u{E0100}\u{E01EF}';", 0xe0100],
  ];
  for (const [line, cp] of refused) {
    for (const isProtected of [false, true]) {
      for (const [flags, variant] of Object.entries(VARIANTS)) {
        assertRefused(
          `${line}\nreturn s;`,
          [1],
          cp,
          isProtected,
          variant,
          `${label(cp)} after a pictograph, ${isProtected ? "protected" : "unprotected"}, ${flags}`,
        );
      }
    }
  }
  for (const script of ["var s = '\u2705 done, \u{1F680} sent, \u26A0 check';\nreturn s;", "var s = '\\u26A0\\uFE0F check';\nreturn s;"]) {
    for (const context of [{ protected: false }, { protected: true, confirmationLater: true }]) {
      const verdict = judgeScript(script, { flags: NO_FLAGS, context, all: true, includeInfo: true });
      assert.equal(verdict.decision, "pass", `${script} ${JSON.stringify(context)}`);
      assert.ok(!verdict.findings.some((f) => f.rule === RULE));
    }
  }
});

// --- FIX-208: in code, the engine reads a code point above U+FFFF by its low 16 bits -------

/** Each plane above the first, its 65,536 code points in a row: one text a plane. */
const PLANES = () =>
  range(1, 16).map((plane) =>
    range(plane * 0x10000, plane * 0x10000 + 0xffff)
      .map(char)
      .join(""),
  );
/** The set's code points in a plane. */
const inSet = (plane) => LISTED.filter((cp) => cp >> 16 === plane).length;
/** META-HIDDEN-CHAR's findings for `script`, each as its line and the count its message gives, parsed (asserted) or on the text scan's reading. */
const counted = (script, scanned = false) => {
  const source = createSource(script);
  const parsed = scanned ? undefined : parseSource(source);
  assert.ok(scanned || parsed.ok);
  return hiddenCharFindings(source, parsed && { program: parsed.program, comments: parsed.comments }).map((f) => [
    f.line,
    Number(/^Line \d+ holds (\d+) hidden characters /.exec(f.message)?.[1]),
  ]);
};

test("FIX-208: the detector names every code point above U+FFFF whose low 16 bits are in the set's BMP part or a space separator, and no other", () => {
  const wrong = [];
  for (let cp = 0; cp <= 0x10ffff; cp++) if (untrusted.codeAlias(cp) !== aliasOf(cp)) wrong.push(label(cp));
  assert.deepEqual(wrong, []);
  // U+1200B, a cuneiform sign, and U+2200B, a CJK ideograph, read as U+200B; U+12000 as U+2000; in every plane above the first.
  assert.deepEqual(
    [0x1200b, 0x2200b, 0x10200b, 0x12000, 0x10020, 0x1feff, 0x1fffb, 0x12001, 0x1200a + 0x10000 * 3].map((cp) => untrusted.codeAlias(cp)),
    ["format", "format", "format", "space", "space", "format", "format", "space", "space"],
  );
  // The blocks are written out: without the property escapes, the two patterns still hold every BMP code point of the
  // lists above (B-021's, FIX-067's, FIX-103's and the space separators), so an older Unicode table cannot narrow it;
  // the running Node's table names no space separator the list lacks.
  const built = readFileSync(new URL("../../build/untrusted.js", import.meta.url), "utf8");
  const written = (name) => new RegExp(new RegExp(`const ${name} =\\s*/(\\[.*\\])/u;`).exec(built)[1].replace(/\\p\{\w+\}/g, ""), "u");
  const [hidden, spaces] = [written("HIDDEN_SET"), written("SPACE_SEPARATOR")];
  const bmp = [...SPEC, ...FIX103].flatMap(([, from, to]) => range(from, to)).filter((cp) => cp <= 0xffff);
  assert.deepEqual(
    bmp.filter((cp) => !hidden.test(char(cp))),
    [],
  );
  assert.deepEqual(
    ZS.filter((cp) => !spaces.test(char(cp))),
    [],
  );
  assert.deepEqual(
    [...SPACES].filter((cp) => !ZS.includes(cp)),
    [],
  );
  // A tagged template's text refuses every code point above U+FFFF, whose raw text the tag gets cut to 16 bits: one
  // plane per line, each line's finding counting all 65,536 (the set's among them); an untagged template's exact text
  // only the set's; and where the script does not parse, every one in a template.
  const planes = PLANES();
  assert.deepEqual(
    counted(planes.map((text) => `t\`${text}\`;`).join("\n")),
    planes.map((_, i) => [i + 1, 0x10000]),
  );
  assert.deepEqual(
    counted(`for each (var k in [1]) {}\n${planes.map((text) => `\`${text}\`;`).join("\n")}`, true),
    planes.map((_, i) => [i + 2, 0x10000]),
  );
  assert.deepEqual(
    counted(planes.map((text) => `\`${text}\`;`).join("\n")),
    range(1, 16)
      .filter((plane) => inSet(plane) > 0)
      .map((plane) => [plane, inSet(plane)]),
  );
});

test("FIX-208, every code point above U+FFFF on the parsed reading: a string literal counts the set's only; a line comment, a block comment and a regular expression the set's and every alias", () => {
  const planes = PLANES();
  const aliases = (plane) => CODE_ALIASES.filter((cp) => cp >> 16 === plane).length;
  for (const [shape, line, withAliases] of [
    ["a string literal in single quotes", (text) => `var s = '${text}';`, false],
    ["a string literal in double quotes", (text) => `var s = "${text}";`, false],
    ["a line comment", (text) => `// ${text}`, true],
    ["a block comment", (text) => `/* ${text} */`, true],
    ["a regular expression's class", (text) => `var r = /[${text}]/;`, true],
  ]) {
    assert.deepEqual(
      counted(planes.map(line).join("\n")),
      range(1, 16)
        .map((plane) => [plane, inSet(plane) + (withAliases ? aliases(plane) : 0)])
        .filter(([, count]) => count > 0),
      shape,
    );
  }
});

/** FIX-208: U+x200B and U+x2000 in every plane above the first, and in planes 1 and 2 one code point of each block of the set and of the space separators. */
const ALIAS_SAMPLE = [
  ...range(1, 16).flatMap((plane) => [plane * 0x10000 + 0x200b, plane * 0x10000 + 0x2000]),
  ...[0x00ad, 0x034f, 0x0600, 0x061c, 0x06dd, 0x070f, 0x0890, 0x08e2, 0x115f, 0x17b4, 0x180e, 0x202e, 0x2066, 0x206f, 0x3164, 0xfe0f, 0xfeff, 0xffa0, 0xfffb]
    .concat([0x0020, 0x00a0, 0x1680, 0x200a, 0x202f, 0x205f, 0x3000])
    .flatMap((low) => [0x10000 + low, 0x20000 + low]),
];
/** Line 2 of each script holds the character `c`; for the text scan, line 1 opens with Rhino-only syntax, which does not parse. */
const aliasScript = (line, scanned) =>
  [`${scanned ? "for each (var k in [1]) {} " : ""}var gr = new GlideRecord('incident'), b = 1;`, line, "return b;"].join("\n");
/** In code and in a comment of either kind: refused, a space separator's too (the lead's call of 23:58, 2026-12-16). */
const IN_CODE = {
  "inside a name": (c) => `var x = ev${c}al('1');`,
  "between tokens": (c) => `var y = 1 +${c}2;`,
  "between a member's dot and its name": (c) => `gr.${c}deleteMultiple();`,
  "between = and a value": (c) => `var n =${c}1;`,
  "in a regular expression literal": (c) => `var r = /inc${c}ident/;`,
  "in a template's substitution": (c) => "var t = `a${b" + c + "}`;",
  "in a line comment": (c) => `// a ${c} b`,
  "in a line comment, after a backslash and between * and /": (c) => `// a \\${c} *${c}/`,
  "in a block comment": (c) => `/* a ${c} b */`,
  "between a block comment's * and /": (c) => `/* a *${c}/ b */`,
  "between the second * of /** and /": (c) => `/**${c}/ b */`,
  "after the * of a block comment's opening": (c) => `/*${c}/ b */`,
  "in a comment in a template's substitution": (c) => "var t = `a${b /* " + c + " */}`;",
};
/** Inside a string's escape, whose every character the engine reads with its format test: refused when its low 16 bits are in the set, as the engine drops it there. */
const DROPPED = {
  "right after a backslash in a string literal": (c) => `var s = 'a\\${c}b';`,
  "inside a \\u escape": (c) => `var s = '\\u00${c}41';`,
  "inside a \\u{…} escape": (c) => `var s = '\\u{6${c}1}';`,
  "inside a \\x escape": (c) => `var s = '\\x4${c}1';`,
  "after an octal escape's digit": (c) => `var s = 'ev\\1${c}41l';`,
};
/** In a string's text and an untagged template's text, which the engine reads without the format test: never refused. */
const KEPT = {
  "in a string literal": (c) => `var s = 'a${c}b';`,
  "after an escape that is complete": (c) => `var s = '\\n${c}\\u0041${c}\\x41${c}\\\\${c}';`,
  "in a template's text": (c) => "var t = `a" + c + "b${b}c" + c + "`;",
  "between a template's $ and {": (c) => "var t = `a$" + c + "{b}`;",
  "right after a backslash in a template's text": (c) => "var t = `a\\" + c + "b`;",
};

/** The lines of META-HIDDEN-CHAR's findings for `script` and whether it parses, as index.ts reads it. */
function hiddenLines(script) {
  const { parsed, findings } = analyzeScript(script);
  return { parsed, lines: findings.filter((f) => f.rule === RULE).map((f) => f.line) };
}

test("FIX-208, where the script parses: a code alias is refused in code and in a comment, and inside a string's escape, and passes in a string's and an untagged template's text", () => {
  for (const cp of ALIAS_SAMPLE) {
    const c = char(cp);
    const format = aliasOf(cp) === "format";
    /** Where acorn does not parse it either (an unassigned code point in a name, an escape it reads as broken), the text scan refuses it wherever it stands. */
    const assertLines = (line, expected, what, at = 2) => {
      const { parsed, lines } = hiddenLines(aliasScript(line, false));
      assert.deepEqual(lines, parsed ? expected : [at], `${label(cp)} ${what}`);
    };
    for (const [where, build] of Object.entries(IN_CODE)) assertLines(build(c), [2], where);
    for (const [where, build] of Object.entries(DROPPED)) assertLines(build(c), format ? [2] : [], where);
    for (const [where, build] of Object.entries(KEPT)) assertLines(build(c), [], where);
    // A line continuation: the engine drops what follows its line break.
    // The literal itself is refused where it starts (FIX-262).
    assert.deepEqual(
      hiddenLines(aliasScript(`var s = 'a\\\n${c}b';`, false)),
      { parsed: true, lines: format ? [3, 2] : [2] },
      `${label(cp)} after a line continuation`,
    );
  }
});

test("FIX-208, on the text scan's path: a code alias is refused wherever it stands, as the scan cannot tell code from a string or a template's text as the engine does", () => {
  for (const cp of ALIAS_SAMPLE) {
    const c = char(cp);
    for (const [where, build] of [...Object.entries(IN_CODE), ...Object.entries(DROPPED), ...Object.entries(KEPT)]) {
      assert.deepEqual(hiddenLines(aliasScript(build(c), true)), { parsed: false, lines: [2] }, `${label(cp)} ${where}`);
    }
    assert.deepEqual(hiddenLines(aliasScript(`var s = 'a\\\n${c}b';`, true)), { parsed: false, lines: [3, 2] }, `${label(cp)} after a line continuation`);
  }
});

// The item's rows: each refused, as the hidden characters are, on both profiles under every flag and comment.
const ALIAS_ROWS = [
  ["ev, U+1200B, al(…), which the engine runs as eval", ["var x = ev\u{1200B}al('1 + 1');", "return x;"], 0x1200b, [1]],
  // The parse reads another member's name, one the API reference does not list for a record: EXEC-UNMODELED's form, tier
  // X (FIX-152); the text scan, which judges it under --raw, reads the bulk delete in one of its decodings (FIX-153), a
  // tier-X write. A protected instance refuses each whatever the flags.
  [
    "U+1200B between a member's dot and its name",
    ["var gr = new GlideRecord('incident');", "gr.addQuery('active', false);", "gr.query();", "gr.\u{1200B}deleteMultiple();", "return 1;"],
    0x1200b,
    [4],
    true,
  ],
  ["U+1200B between tokens", ["var a = 1;", "var b = a +\u{1200B}2;", "return b;"], 0x1200b, [2]],
  ["U+1200B inside a regular expression literal", ["var r = /inc\u{1200B}ident/;", "return r.source;"], 0x1200b, [1]],
  ["U+12000 between = and a value, which the engine reads as white space", ["var n =\u{12000}1;", "return n;"], 0x12000, [1]],
  ["U+1200B where it ends a block comment for the engine", ["/* a *\u{1200B}/ var x = 1; /* */", "return 1;"], 0x1200b, [1]],
  [
    "U+1200B where it ends a block comment for the engine, where the script does not parse",
    ["for each (var k in [1]) {}", "/* a *\u{1200B}/ var x = 1; /* */", "return 1;"],
    0x1200b,
    [2],
  ],
  ["U+2200B in a line comment (an accepted false block)", ["// sent \u{2200B}", "return 1;"], 0x2200b, [1]],
  ["U+12000 inside a block comment (an accepted false block)", ["/* a \u{12000} b */", "return 1;"], 0x12000, [1]],
  ["U+1200B right after a backslash in a string literal", ["var s = 'a\\\u{1200B}b';", "return s;"], 0x1200b, [1]],
  ["U+F200B, which does not parse, between tokens", ["for each (var k in [1]) {}", "var\u{F200B}n = 1;", "return n;"], 0xf200b, [2]],
];
for (const [name, script, cp, lines, refusesWrites] of ALIAS_ROWS) {
  test(`FIX-208: ${name}: refused on every profile under every flag and comment`, () => {
    assertRefusedEverywhere({ script, lines }, cp, label(cp), refusesWrites);
  });
}

// The lead's call of 23:10, 2026-12-16: a tagged template's raw text, the script of a javascript: value, the text scan.
/** A query whose javascript: value's script reads an evidence table and deletes from it, the method's name as given. */
const valueScript = (method) => [
  "var gr = new GlideRecord('incident');",
  `gr.addEncodedQuery("sys_idINjavascript:var g = new GlideRecord('sys_audit'); g.query(); g.${method}(); ''");`,
  "gr.query();",
  "return gr.hasNext();",
];
/** A query whose javascript: value's script is `script`, as the string literal spells it. */
const valueOf = (script) => [
  "var gr = new GlideRecord('incident');",
  `gr.addEncodedQuery("sys_idINjavascript:${script}");`,
  "gr.query();",
  "return gr.hasNext();",
];
/** The value's script ends a block comment for the engine with `c`, and the code after it deletes from an evidence table. */
const commentEnd = (c) => valueOf(`/* a *${c}/ var g = new GlideRecord('sys_audit'); g.query(); g.deleteMultiple(); /* */ ''`);
const RAW_ROWS = [
  ["String.raw whose raw text spells sys_audit with U+10061, which a tag gets as `a`", ["var t = String.raw`sys_\u{10061}udit`;", "return t;"], 0x10061, [1]],
  ["a tagged template with an emoji (an accepted false block)", ["var t = String.raw`sent \u{1F680}`;", "return t;"], 0x1f680, [1]],
  // The value's script calls a record's method the API reference does not list (U+1200B in its name), a form of
  // EXEC-UNMODELED's class, and names sys_audit: it is refused under NEVER-EVIDENCE on every profile (FIX-152).
  ["U+1200B inside a javascript: value's script, beside a never-list call", valueScript("delete\u{1200B}Multiple"), 0x1200b, [2], "never"],
  ["U+1200B that a string's escapes put inside a javascript: value's script", valueScript("delete\\uD808\\uDC0BMultiple"), 0x1200b, [2], "never"],
  [
    "U+1200B inside a javascript: value's script, where the script does not parse",
    ["for each (var k in [1]) {}", ...valueScript("delete\\uD808\\uDC0BMultiple")],
    0x1200b,
    [3],
    "never",
  ],
  // The lead's call of 23:51, 2026-12-16, and of 23:58: a value's script gets the script's own rules, its string's escapes decoded.
  ["an escaped U+200B that ends a block comment in a javascript: value's script, before a delete from sys_audit", commentEnd("\\u200B"), 0x200b, [2], true],
  ["U+1200B that ends a block comment in a javascript: value's script, before a delete from sys_audit", commentEnd("\u{1200B}"), 0x1200b, [2], true],
  ["an escaped U+1200B that ends a block comment in a javascript: value's script", commentEnd("\\uD808\\uDC0B"), 0x1200b, [2], true],
  [
    "an escaped U+200B that ends a block comment in a javascript: value's script, where the script does not parse",
    ["for each (var k in [1]) {}", ...commentEnd("\\u200B")],
    0x200b,
    [3],
    true,
  ],
  [
    "U+1200B that ends a block comment in a javascript: value's script, where the script does not parse",
    ["for each (var k in [1]) {}", ...commentEnd("\u{1200B}")],
    0x1200b,
    [3],
    true,
  ],
  [
    "an escaped U+200B in a javascript: value's script that does not parse",
    valueOf("for each (var k in [1]) {} /* *\\u200B/ var g = new GlideRecord('sys_audit'); g.deleteMultiple(); /* */"),
    0x200b,
    [2],
    true,
  ],
  ["an escaped U+202E in a string of a javascript: value's script", valueOf("var s = '\\u202E'; s"), 0x202e, [2], true],
  ["an escaped U+202E in an allow-listed helper call's string argument", valueOf("gs.dateGenerate('2024-01-01\\u202E', '00:00:00')"), 0x202e, [2], true],
  ["an escaped U+FEFF that starts a javascript: value's script", valueOf("\\uFEFFgs.getUserID()"), 0xfeff, [2], true],
  ["U+2200B in a string, where the script does not parse", ["for each (var k in [1]) {}", "var s = '\u{2200B}';", "return s;"], 0x2200b, [2]],
  ["U+2200B in an untagged template, where the script does not parse", ["for each (var k in [1]) {}", "var s = `\u{2200B}`;", "return s;"], 0x2200b, [2]],
  ["an emoji in a template, where the script does not parse", ["for each (var k in [1]) {}", "var s = `sent \u{1F680}`;", "return s;"], 0x1f680, [2]],
];
for (const [name, script, cp, lines, refusesWrites] of RAW_ROWS) {
  test(`FIX-208: ${name}: refused on every profile under every flag and comment`, () => {
    assertRefusedEverywhere({ script, lines }, cp, label(cp), refusesWrites);
  });
}

/** The rules of the blocks `script` gets, on both profiles, with no flag and with every allow. */
function blockingRules(script) {
  const everything = {
    write: true,
    force: true,
    allow: ["EXEC-QUERY-SCRIPT", "WRITE-UNRESOLVED-TABLE", "WRITE-SECURITY-TABLE"],
    allowHeavy: true,
    reason: "the user said so",
  };
  return [false, true].flatMap((isProtected) =>
    [NO_FLAGS, { ...NO_FLAGS, ...everything, allowProtected: isProtected }].map((flags) => ({
      what: `${isProtected ? "protected" : "unprotected"} ${JSON.stringify(flags.allow)}`,
      rules: judgeScript(script.join("\n"), { flags, context: { protected: isProtected }, all: true })
        .findings.filter((f) => f.action === "block")
        .map((f) => f.rule),
    })),
  );
}

// Round 1's F1: the engine reads every character of a string's escape with its format test, so a format alias between
// a backslash and a quote is dropped and the quote escaped: the string runs on for the engine, and what the analyzer
// reads as the next string literal is code. The refusal is required by the engine's lexer, not a guess.
/** A delete from an evidence table that the analyzer reads in a string literal, after a string whose `\` and `'` sit around `c`. */
const quoteSplit = (c) => [
  "var gr = new GlideRecord('sys_audit');",
  "gr.addQuery('sys_created_on', '>', gs.daysAgoStart(1));",
  "gr.query();",
  `var s = 'x\\${c}'; var t = '; gr.deleteMultiple(); //';`,
  "return s + t;",
];
test("FIX-208: U+1200B between a string's backslash and its closing quote, which the engine drops there, so the quote is escaped and the code the analyzer reads as the next string literal runs: refused on every profile under every flag and comment, beside its plain spelling's NEVER-EVIDENCE", () => {
  assertRefusedEverywhere({ script: quoteSplit("\u{1200B}"), lines: [4] }, 0x1200b, "the quote split");
  // The plain spelling, as the engine reads it: the never list reads the delete.
  for (const { what, rules } of blockingRules(quoteSplit(""))) {
    assert.ok(rules.includes("NEVER-EVIDENCE"), what);
    assert.ok(!rules.includes(RULE), what);
  }
});

// The lead's call of 01:10, 2026-12-17: the reviewer's D1 and D2 join FIX-208, where the engine reads as code what the
// analyzer reads as a comment or as text. D1: an HTML-like close comment after a comment on its line.
const READ_AUDIT = ["var gr = new GlideRecord('sys_audit');", "gr.addQuery('sys_created_on', '>', gs.daysAgoStart(1));", "gr.query();"];
/** A decrement, a block comment that spans lines, and `-->` (`marker`) at its end, before a delete from an evidence table. */
const closeAfterComment = (marker = "-->") => [...READ_AUDIT, "var n = 1;", "n /* a note", `*/ ${marker} gr.deleteMultiple();`, "return n;"];
/** `marker` at a line's start, a block comment it opens, and a delete on the line after it. */
const markerOpens = (marker) => [...READ_AUDIT, `${marker} /*`, "gr.deleteMultiple();", "// */", "return 1;"];
const SCAN = "for each (var k in [1]) {}";
/** Where the script parses; with --raw its top-level `return` does not parse, and the text scan's reading holds. */
const CLOSE =
  /holds `-->` (?:after a comment on its line: .* the engine reads `--` and `>` there and runs the rest of the line\.|in code with only white space and comment text before it on its line)/;
const SCANNED_CLOSE = /holds `-->` in code with only white space and comment text before it on its line, in a script that does not parse: /;
const SCANNED_OPEN = /holds `<!--` in code, in a script that does not parse: the engine reads it as a comment to the line's end/;
const SPLIT_ROWS = [
  ["`-->` after a block comment that spans lines, which the engine reads as `--` and `>`, running the delete after it", closeAfterComment(), CLOSE, [6]],
  ["`-->` after a block comment that spans lines, where the script does not parse", [SCAN, ...closeAfterComment()], SCANNED_CLOSE, [7]],
  [
    "`-->` after a one-line block comment at a line's start, with no operand before the comment, so the engine reads `--` and `>` and fails to compile (an accepted false block)",
    [...READ_AUDIT, "/* a note */ --> gr.deleteMultiple();", "return 1;"],
    CLOSE,
    [4],
  ],
  [
    "`-->` at a line's start, which the engine reads as a comment and the text scan as code, opening a comment that hides a delete, where the script does not parse",
    [SCAN, ...markerOpens("-->")],
    SCANNED_CLOSE,
    [5],
  ],
  [
    "`<!--`, which the engine reads as a comment and the text scan as code, opening a comment that hides a delete, where the script does not parse",
    [SCAN, ...markerOpens("<!--")],
    SCANNED_OPEN,
    [5],
  ],
];
for (const [name, script, pattern, lines] of SPLIT_ROWS) {
  test(`FIX-208: ${name}: refused on every profile under every flag and comment`, () => {
    // With --raw, or where the script does not parse, the text scan may read the delete too.
    assertRefusedEverywhere({ script, lines }, pattern, name, "either");
  });
}

test("FIX-208: the HTML-like comments both readings agree on keep their verdicts: `while (n-->0)`, and `-->` or `<!--` where the script parses", () => {
  const verdictOf = (lines) => {
    const verdict = judgeScript(lines.join("\n"), { flags: NO_FLAGS, context: { protected: false }, all: true });
    return [verdict.decision, verdict.findings.filter((f) => f.action === "block").map((f) => `${f.rule}@${f.line}`)];
  };
  // A decrement and `>` for both, on both paths: its verdict is that of the same loop spelled with spaces.
  for (const prefix of [[], [SCAN]]) {
    const loop = (condition) => [...prefix, "var n = 3;", `while (${condition}) {}`, "return n;"];
    assert.deepEqual(verdictOf(loop("n-->0")), verdictOf(loop("n -- > 0")), `${prefix.join("")} n-->0`);
    assert.ok(!verdictOf(loop("n-->0"))[1].some((f) => f.startsWith(RULE)));
  }
  // Where the script parses, acorn reads `-->` at a line's start and `<!--` anywhere as the engine does, a comment: the
  // never list reads the delete on the next line.
  for (const marker of ["-->", "<!--"]) {
    const [, blocks] = verdictOf(markerOpens(marker));
    assert.ok(blocks.includes("NEVER-EVIDENCE@5") && !blocks.some((f) => f.startsWith(RULE)), `${marker}: ${blocks}`);
  }
  assert.deepEqual(hiddenLines("var a = 1; <!-- a note\nreturn a;").lines, []);
  // A marker in a string or a comment is text for both, also where the script does not parse.
  for (const prefix of ["", `${SCAN}\n`]) {
    for (const line of ["var html = '<!-- a -->';", "// state: new --> done", "/* <!-- a --> */"]) {
      assert.deepEqual(hiddenLines(`${prefix}${line}\nreturn 1;`).lines, [], `${prefix}${line}`);
    }
  }
});

test("FIX-208: an HTML-like comment the engine reads otherwise in a javascript: value's script is refused whatever the allow, beside its plain neighbour's NEVER-EVIDENCE", () => {
  // The value's line breaks spelled by the string's escapes.
  const value = (comment) => valueOf(`var g = new GlideRecord('sys_audit'); g.query(); var n = 1; n ${comment} -- > g.deleteMultiple(); ''`);
  const hidden = (comment) => valueOf(`var g = new GlideRecord('sys_audit'); g.query(); var n = 1; n ${comment} --> g.deleteMultiple(); ''`);
  for (const prefix of [[], [SCAN]]) {
    assertRefusedEverywhere(
      { script: [...prefix, ...hidden("/* a\\n*/")], lines: [prefix.length + 2] },
      /^The script of a javascript: value, .* holds `-->` after a comment on its line/,
      "the value",
      true,
    );
    for (const { what, rules } of blockingRules([...prefix, ...value("/* a */")])) {
      assert.ok(rules.includes("NEVER-EVIDENCE"), `${prefix} ${what}`);
      assert.ok(!rules.includes(RULE), `${prefix} ${what}`);
    }
  }
});

// D2: a string's line continuation, whose line break the engine may keep (an older feature set; not observed).
/** A query whose javascript: value's script holds a line comment, then, on the string's next line, a delete from an evidence table. */
const continued = (prefix = []) => [
  ...prefix,
  "var gr = new GlideRecord('incident');",
  `gr.addEncodedQuery("sys_idINjavascript:var g = new GlideRecord('sys_audit'); g.query(); // a note \\`,
  `g.deleteMultiple(); ''");`,
  "gr.query();",
  "return gr.hasNext();",
];
const CONTINUED =
  /^The script of a javascript: value, which the instance runs when the query runs, is read in a script whose string literal on line \d+ holds a line continuation: /;
test("FIX-208: a javascript: value read in a script whose string literal holds a line continuation is refused on every profile under every flag and comment, on both paths; with the line break written as an escape, the never list reads the delete", () => {
  for (const prefix of [[], [SCAN]]) {
    assertRefusedEverywhere({ script: continued(prefix), lines: [prefix.length + 2] }, CONTINUED, `${prefix} the continuation`, true);
    const escaped = [...prefix, ...valueOf("var g = new GlideRecord('sys_audit'); g.query(); // a note \\ng.deleteMultiple(); ''")];
    for (const { what, rules } of blockingRules(escaped)) {
      assert.ok(rules.includes("NEVER-EVIDENCE"), `${prefix} ${what}`);
      assert.ok(!rules.includes(RULE), `${prefix} ${what}`);
    }
  }
  // Another string's continuation counts too: the analyzer does not follow which literal a value's script came from.
  const elsewhere = ["var note = 'a \\", "b';", ...valueOf("var g = new GlideRecord('sys_audit'); g.query(); g.deleteMultiple(); ''")];
  assert.ok(analyzeScript(elsewhere.join("\n")).findings.some((f) => f.rule === RULE && CONTINUED.test(f.message) && f.line === 4));
  // An allow-listed call gets no finding of its own (a line break kept inside one makes the same call, one that fails, or a
  // call by its name's tail); the string literal does (FIX-262).
  const allowListed = [
    "var note = 'a \\",
    "b';",
    "var gr = new GlideRecord('incident');",
    "gr.addEncodedQuery('assigned_to=javascript:gs.getUserID()');",
    "gr.query();",
    "return gr.hasNext();",
  ];
  assert.deepEqual(hiddenLines(allowListed.join("\n")), { parsed: true, lines: [1] });
});

// FIX-262: every string literal with a line continuation, not only one around a javascript: value's script.
/** Each script around the literal's two parts: what a line break kept between them may change. `writes`: it writes. */
const BROKEN = {
  "a bulk write's filter": {
    build: (join) => [
      "var gr = new GlideRecord('incident');",
      `gr.addEncodedQuery('active=true${join}^priority=5');`,
      "gr.query();",
      "gr.setValue('state', '7');",
      "gr.updateMultiple();",
    ],
    line: 2,
    writes: true,
  },
  "a huge table's window": {
    build: (join) => [
      "var gr = new GlideRecord('syslog');",
      `gr.addEncodedQuery('sys_created_on>=javascript:gs.hoursAgoStart(1)${join}^level=2');`,
      "gr.setLimit(5);",
      "gr.query();",
      "return gr.hasNext();",
    ],
    line: 2,
  },
  "a set value": {
    build: (join) => [
      "var gr = new GlideRecord('incident');",
      "if (gr.get('0123456789abcdef0123456789abcdef')) {",
      `  gr.setValue('short_description', 'one ${join}two');`,
      "  gr.update();",
      "}",
    ],
    line: 3,
    writes: true,
  },
  "a table's name": {
    build: (join) => [`var gr = new GlideRecord('inci${join}dent');`, "gr.setLimit(5);", "gr.query();", "return gr.hasNext();"],
    line: 1,
  },
  "a property's name": { build: (join) => [`var o = { 'a${join}b': 1 };`, "return o.ab;"], line: 1, isKey: true },
};
const BROKEN_LINE = /^Line \d+ starts a string literal with a line continuation \(a backslash before a line break\): the instance's script engine may keep /;
/** The lines of a script whose literal a line continuation breaks. */
const brokenLines = (script) => script.join("\n").split("\n");
test("FIX-262: a string literal with a line continuation is refused on every profile under every flag and comment, on both paths; joined, or with the break as an escape, the script gets no such finding", () => {
  for (const [what, { build, line, writes = false, isKey = false }] of Object.entries(BROKEN)) {
    for (const prefix of [[], [SCAN]]) {
      const broken = { script: [...prefix, ...brokenLines(build("\\\n"))], lines: [prefix.length + line] };
      assertRefusedEverywhere(broken, BROKEN_LINE, `${prefix} ${what}`, writes);
      for (const join of ["", "\\n", ...(isKey ? [] : ["' + '"])]) {
        const { parsed, lines } = hiddenLines([...prefix, ...build(join)].join("\n"));
        assert.deepEqual({ parsed, lines }, { parsed: prefix.length === 0, lines: [] }, `${prefix} ${what} ${JSON.stringify(join)}`);
      }
    }
  }
});

test("FIX-262: joined, a broken filter, window and set value pass with their flags as before", () => {
  const flags = { ...NO_FLAGS, write: true, force: true, reason: "x" };
  for (const what of ["a bulk write's filter", "a huge table's window", "a set value"]) {
    for (const prefix of [[], [SCAN]]) {
      const verdict = (join) =>
        judgeScript([...prefix, ...BROKEN[what].build(join)].join("\n"), {
          flags: { ...flags, ...(prefix.length ? { allow: ["WRITE-UNRESOLVED-TABLE"] } : {}) },
          context: { protected: false },
          all: true,
        });
      assert.notEqual(verdict("").decision, "block", `${prefix} ${what}`);
      const { decision, findings } = verdict("\\\n");
      assert.equal(decision, "block", `${prefix} ${what}`);
      assert.deepEqual(
        findings.filter((f) => f.action === "block").map((f) => f.rule),
        [RULE],
        `${prefix} ${what}`,
      );
    }
  }
});

test("FIX-262: every line break counts, one finding per line a literal starts on; in a script that parses, a comment, a regular expression, a template and an escaped backslash hold no line continuation of a string", () => {
  for (const prefix of ["", `${SCAN}\n`]) {
    const at = (lines) => ({ parsed: prefix === "", lines: lines.map((line) => line + (prefix ? 1 : 0)) });
    for (const lineBreak of ["\n", "\r\n", "\r"])
      assert.deepEqual(hiddenLines(`${prefix}var s = 'a\\${lineBreak}b';`), at([1]), `${prefix} ${JSON.stringify(lineBreak)}`);
    for (const lineBreak of ["\u2028", "\u2029"])
      assert.deepEqual(hiddenLines(`${prefix}var s = "a\\${lineBreak}b";`), at([1]), `${prefix} ${JSON.stringify(lineBreak)}`);
    assert.deepEqual(hiddenLines(`${prefix}var s = 'a\\\nb', t = 'c\\\nd';\nvar u = 'e\\\n\\\nf';`), at([1, 2, 4]), prefix);
    for (const none of ["var s = 'a\\\\';\nvar t = 'b';", "var r = /['\\\\]\\\\/;\nvar t = 'b';"])
      assert.deepEqual(hiddenLines(`${prefix}${none}`), at([]), `${prefix} ${none}`);
    // The scan may take a string for one of these, so where the script does not parse the backslash counts.
    for (const other of ["var s = 1; // c:\\dir\\\nvar t = 'a';", "/* a\\\n */ var t = 'a';", "var t = `a\\\nb`;"])
      assert.deepEqual(hiddenLines(`${prefix}${other}`), at(prefix ? [1] : []), `${prefix} ${other}`);
  }
});

test("FIX-262: where the script does not parse, a line continuation counts whatever the scan takes its string for", () => {
  const filter = BROKEN["a bulk write's filter"].build("\\\n");
  for (const [what, before, after] of [
    ["a regular expression after a statement's head", "if (gs) /'/.test('a');", ""],
    ["a division after ++", "var i = 1; var n = i++ / 2; var q = '/';", ""],
    ["an XML literal's text with a quote", "var x = <a>it's</a>;", ""],
    ["an XML literal's text with a backtick", "var x = <a>`</a>;", "var y = <a>`</a>;"],
    ["an XML literal's text with a comment's opener", "var x = <a>/*</a>;", "var y = <a>*/</a>;"],
  ]) {
    const script = [SCAN, before, ...filter, after].join("\n");
    const { decision, findings } = judgeScript(script, {
      flags: { ...NO_FLAGS, write: true, force: true, reason: "x", allow: ["WRITE-UNRESOLVED-TABLE"] },
      context: { protected: false },
      all: true,
    });
    assert.equal(decision, "block", what);
    const found = findings.filter((f) => f.rule === RULE && f.line === 4);
    assert.equal(found.length, 1, what);
    assert.match(found[0].message, /^Line 4 (starts a string literal with a line continuation|holds a backslash before a line break, which may be) /, what);
  }
});

test("FIX-262: a javascript: value's script whose own string literal holds a line continuation is refused at the value, on both paths", () => {
  for (const prefix of [[], [SCAN]]) {
    const script = [...prefix, ...valueOf("var g = new GlideRecord('inci\\\\\\ndent'); g.query(); ''")];
    const found = analyzeScript(script.join("\n")).findings.filter((f) => f.rule === RULE);
    assert.deepEqual(
      found.map((f) => [f.line, f.action, f.resolve, f.certain]),
      [[prefix.length + 2, "block", "fix", true]],
      `${prefix}`,
    );
    assert.match(
      found[0].message,
      /^The script of a javascript: value, which the instance runs when the query runs, holds a string literal with a line continuation /,
    );
  }
});

test("FIX-262: past the bound, one finding covers the other lines", () => {
  for (const prefix of ["", `${SCAN}\n`]) {
    for (const [extra, subject] of [
      [1, /^Past the 100 lines reported one by one, line \d+ starts a string literal/],
      [3, /^Past the 100 lines reported one by one, 3 more lines \(\d+ to \d+\) each start a string literal/],
    ]) {
      const found = analyzeScript(prefix + "var s = 'a\\\nb';\n".repeat(MAX_HIDDEN_LINES + extra)).findings.filter((f) => f.rule === RULE);
      assert.equal(found.length, MAX_HIDDEN_LINES + 1);
      assert.match(found.at(-1).message, subject);
    }
  }
});

test("FIX-208: an escaped U+FEFF as a javascript: value's whole script, which the never list does not read, is refused where the script parses; the text scan reads no blank script", () => {
  const script = valueOf("\\uFEFF");
  for (const isProtected of [false, true]) {
    for (const [flags, variant] of Object.entries(VARIANTS).filter(([, v]) => !v.raw)) {
      assertRefused(script.join("\n"), [2], 0xfeff, isProtected, variant, `${isProtected ? "protected" : "unprotected"}, ${flags}`, true);
    }
  }
  // Where the script does not parse, a string whose one javascript: has a blank script is none the scan reads (FIX-113):
  // it runs nothing.
  const scanned = judgeScript(["for each (var k in [1]) {}", ...script].join("\n"), { flags: NO_FLAGS, context: { protected: false }, all: true });
  assert.ok(!scanned.findings.some((f) => f.rule === RULE));
});

test("FIX-208: what the analyzer read as another name stays refused: String.raw's truncation and a javascript: value's alias, beside their plain neighbours", () => {
  const raw = (name) => `var gr = new GlideRecord(String.raw\`${name}\`);\ngr.query();\ngr.deleteMultiple();\nreturn 1;`;
  const value = (method) => valueScript(method).join("\n");
  const everything = {
    write: true,
    force: true,
    allow: ["EXEC-QUERY-SCRIPT", "EXEC-QUERY-SCRIPT:incident", "WRITE-UNRESOLVED-TABLE"],
    allowHeavy: true,
    reason: "the user said so",
  };
  for (const isProtected of [false, true]) {
    for (const flags of [NO_FLAGS, { ...NO_FLAGS, ...everything, allowProtected: isProtected }]) {
      const rules = (script) =>
        judgeScript(script, { flags, context: { protected: isProtected }, all: true })
          .findings.filter((f) => f.action === "block")
          .map((f) => f.rule);
      const what = `${isProtected ? "protected" : "unprotected"} ${JSON.stringify(flags.allow)}`;
      // The neighbours: the never list reads the plain names and the code after a comment's plain end, and
      // META-HIDDEN-CHAR has nothing to say.
      for (const script of [raw("sys_audit"), value("deleteMultiple"), commentEnd("").join("\n")]) {
        assert.ok(rules(script).includes("NEVER-EVIDENCE"), `${what}: ${script}`);
        assert.ok(!rules(script).includes(RULE), `${what}: ${script}`);
      }
      // Spelled otherwise, the never list reads another name, or the delete as a comment's text, and META-HIDDEN-CHAR
      // refuses the script.
      for (const script of [
        raw("sys_\u{10061}udit"),
        value("delete\u{1200B}Multiple"),
        value("delete\\uD808\\uDC0BMultiple"),
        ...["\\u200B", "\u{1200B}", "\\uD808\\uDC0B"].map((c) => commentEnd(c).join("\n")),
      ]) {
        assert.ok(rules(script).includes(RULE), `${what}: ${script}`);
      }
    }
  }
});

test("FIX-208: a javascript: value's script keeps a CJK ideograph whose low 16 bits are U+200B in a string and an untagged template, and refuses it there where it does not parse", () => {
  const hiddenOf = (script) =>
    judgeScript(script.join("\n"), { flags: NO_FLAGS, context: { protected: false }, all: true })
      .findings.filter((f) => f.rule === RULE)
      .map((f) => f.line);
  for (const script of ["var s = '\u{2200B}'; s", "var s = '\\uD848\\uDC0B'; s", "var t = `sent \u{2200B}`; t", "gs.dateGenerate('\u{2200B}', '00:00:00')"]) {
    assert.deepEqual(hiddenOf(valueOf(script)), [], script);
    assert.deepEqual(
      hiddenOf(["for each (var k in [1]) {}", ...valueOf(script)]),
      script.includes("\\u") ? [] : [3],
      `${script}, where the script does not parse`,
    );
    assert.deepEqual(hiddenOf(valueOf(`for each (var k in [1]) {} ${script}`)), [2], `${script}, where the value's script does not parse`);
  }
});

test("FIX-208: an untagged template's text and a string keep an emoji exact, also before a backtick where the script does not parse", () => {
  for (const script of [
    "var t = `sent \u{1F680}, a \u{2200B}`;\nreturn t;",
    "var s = 'sent \u{1F680}';\nvar t = `x${s}`;\nreturn t;",
    "for each (var k in [1]) {}\nvar s = 'sent \u{1F680}';\nreturn s;",
  ]) {
    assert.deepEqual(hiddenLines(script).lines, [], script);
    const verdict = judgeScript(script, { flags: { ...NO_FLAGS, force: true, write: true, reason: "r" }, context: { protected: false }, all: true });
    assert.ok(!verdict.findings.some((f) => f.rule === RULE), script);
  }
  // Past a backtick the text scan cannot tell a template's text from a string's.
  assert.deepEqual(hiddenLines("for each (var k in [1]) {}\n// `\nvar s = 'sent \u{1F680}';\nreturn s;").lines, [3]);
});

test("FIX-208: the message names what a tag gets and what a javascript: value's script holds, and says when the script does not parse", () => {
  const hiddenOf = (script) => analyzeScript(script).findings.filter((f) => f.rule === RULE);
  const [raw] = hiddenOf("var t = String.raw`sys_\u{10061}udit \u{1F680}`;\nreturn t;");
  assert.match(
    raw.message,
    /^Line 1 holds 2 hidden characters \(U\+10061 as U\+0061 in a template's raw text, U\+1F680 as U\+F680 in a template's raw text\): .* raw strings in 16-bit units/,
  );
  assert.match(raw.fix, /^Remove them from the tagged template's text: a string or an untagged template keeps such a character exact/);
  const [inValue] = hiddenOf(valueScript("delete\u{1200B}Multiple").join("\n"));
  assert.deepEqual([inValue.line, inValue.certain], [2, true]);
  assert.match(
    inValue.message,
    /^The script of a javascript: value, which the instance runs when the query runs, holds a hidden character \(U\+1200B as U\+200B ZERO WIDTH SPACE\): /,
  );
  assert.match(inValue.fix, /^Remove it from the value's script\. .* e\.g\. "\\\\uD808\\\\uDC0B" in a string literal\.$/);
  const [scanned] = hiddenOf("for each (var k in [1]) {}\nvar s = '\u{2200B}';\nreturn s;");
  assert.match(
    scanned.message,
    /^Line 2 holds a hidden character \(U\+2200B as U\+200B ZERO WIDTH SPACE\): .* The script does not parse, so the analyzer cannot tell its code /,
  );
  assert.match(scanned.fix, /^Remove it, or write such a character as an escape in a string, e\.g\. "\\uD848\\uDC0B"; once the script parses/);
});

test("FIX-208: a CJK ideograph whose low 16 bits are U+200B passes in a string literal and an untagged template's text, and so does an escaped code alias, on every profile", () => {
  const scripts = [
    "var s = '\u{2200B}';\nreturn s;",
    "var s = ['a\u{12000}b', 'c\\\\\u{2200B}'];\nreturn s;",
    "var s = '\\uD848\\uDC0B';\nvar t = \"a\" + '\\uD808\\uDC00';\nreturn s + t;",
  ];
  for (const script of scripts) {
    for (const context of [{ protected: false }, { protected: true, confirmationLater: true }]) {
      const verdict = judgeScript(script, { flags: NO_FLAGS, context, all: true, includeInfo: true });
      assert.equal(verdict.decision, "pass", `${script} ${JSON.stringify(context)}`);
      assert.ok(!verdict.findings.some((f) => f.rule === RULE), script);
    }
  }
  // A template is past the instance's ES level, which blocks it on its own: META-HIDDEN-CHAR has nothing to say.
  for (const script of [
    "var t = `\u{2200B}${1}\u{2200B}`;\nreturn t;",
    "var t = `sent \u{2200B}`;\nreturn t;",
    "var t = `a$\u{2200B}{b}\\\u{2200B}`;\nreturn t;",
  ]) {
    const template = judgeScript(script, { flags: NO_FLAGS, context: { protected: false }, all: true });
    assert.ok(!template.findings.some((f) => f.rule === RULE), script);
  }
});

test("FIX-208: the message names a code alias with the character the engine reads it as, and the fix keeps it out of the code", () => {
  const hiddenOf = (script) => analyzeScript(script).findings.filter((f) => f.rule === RULE);
  const [name] = hiddenOf("var x = ev\u{1200B}al('1');\nreturn x;");
  assert.match(name.message, /^Line 1 holds a hidden character \(U\+1200B as U\+200B ZERO WIDTH SPACE\): .*\(Trojan Source\).* by its low 16 bits/);
  assert.equal(
    name.fix,
    'Remove it from the code and the comments. A string or an untagged template may hold such a character as it is (not inside a string\'s escape), or write it as an escape in a string, e.g. "\\uD808\\uDC0B".',
  );
  const [comment] = hiddenOf("/* a *\u{1200B}/ var x = 1; /* */\nreturn 1;");
  assert.match(
    comment.message,
    /^Line 1 holds a hidden character \(U\+1200B as U\+200B ZERO WIDTH SPACE\): .* In code, in a comment and in a string's escape .*between a block comment's `\*` and `\/`, that ends the comment; after a string's backslash, that escapes a quote\) or read as white space between tokens\.$/,
  );
  const [space] = hiddenOf("var n =\u{12000}1, m =\u{2000}1;\nreturn n;");
  assert.match(space.message, /^Line 1 holds a hidden character \(U\+12000 as U\+2000 EN QUAD\): /);
  // Beside one of the set, the set's fix.
  const [both] = hiddenOf("var x = ev\u{1200B}al('\u200B');\nreturn x;");
  assert.match(both.message, /^Line 1 holds 2 hidden characters \(U\+200B ZERO WIDTH SPACE, U\+1200B as U\+200B ZERO WIDTH SPACE\): /);
  assert.equal(both.fix, 'Remove them. Where the script needs such a character, write it as an escape in a string, e.g. "\\u200B".');
});

test("FIX-208: a reason, the output and the --file warning keep a code alias as it is: it shows as a glyph", () => {
  const text = CODE_ALIASES.map(char).join("");
  assert.equal(escapeHiddenInJson(text), text);
  assert.equal(visibleText(text), text);
  assert.equal(hiddenParamWarning("p", text), undefined);
  for (const cp of [0x1200b, 0x2200b, 0x12000, 0x22000]) assert.equal(sanitiseReason(`ticket ${char(cp)} ok`), `ticket ${char(cp)} ok`, label(cp));
});

test("FIX-208: 130 000 lines of a code alias, and 200 000 of them after one backslash or between a comment's * and /, give bounded findings", () => {
  const scan = (script) => hiddenCharFindings(createSource(script));
  const parsed = (script) => {
    const source = createSource(script);
    const result = parseSource(source);
    assert.ok(result.ok);
    return hiddenCharFindings(source, { program: result.program, comments: result.comments });
  };
  for (const findings of [scan("\u{1200B}\n".repeat(130_000)), parsed("\u{1200B};\n".repeat(130_000))]) {
    assert.equal(findings.length, MAX_HIDDEN_LINES + 1);
    assert.match(
      findings.at(-1).message,
      /^Past the 100 lines reported one by one, 129900 more lines \(101 to 130000\) hold 129900 hidden characters \(U\+1200B as /,
    );
  }
  const run = "\u{1200B}".repeat(200_000);
  for (const script of [`var s = 'a\\${run}b';\nreturn s;`, `/* a *${run}/ */\nreturn 1;`]) {
    for (const findings of [scan(script), parsed(script)]) {
      assert.deepEqual(
        findings.map((f) => [f.line, f.message.split(":")[0]]),
        [[1, "Line 1 holds 200000 hidden characters (U+1200B as U+200B ZERO WIDTH SPACE)"]],
      );
    }
  }
});

test("FIX-208: 130 000 lines of `-->` after a comment, parsed and on the text scan, give bounded findings", () => {
  // A token between them: acorn reads consecutive `-->` comments by recursion.
  const script = "x;\n/* a */ --> y\n".repeat(130_000);
  const source = createSource(script);
  const parsed = parseSource(source);
  assert.ok(parsed.ok);
  const parsedFindings = hiddenRule.commentSplitFindings(source, { program: parsed.program, comments: parsed.comments });
  const scannedFindings = hiddenRule.commentSplitFindings(source);
  for (const findings of [parsedFindings, scannedFindings]) {
    assert.equal(findings.length, MAX_HIDDEN_LINES + 1);
    assert.match(
      findings.at(-1).message,
      /^Past the 100 lines reported one by one, 129900 more lines \(202 to 260000\) hold such a marker; line 202 holds `-->` /,
    );
  }
  // Where the script does not parse, a `-->` after white space only is what the scan's rule refuses: the fix removes it.
  assert.match(parsedFindings[0].fix, /^Put the `-->` on a line of its own after white space only, or remove it; /);
  assert.equal(scannedFindings[0].fix, "Remove the `-->`, or write the comment with `//`.");
});

// --- The finding --------------------------------------------------------------------------

const findingsOf = (script) => analyzeScript(script).findings.filter((f) => f.rule === RULE);

test("one finding per line, at the line's first hidden character (UTF-16 columns), naming each distinct one and counting all", () => {
  const script = "var a = '\u{E0041}x\u202E';\nvar b = 1; // \u200B\u200B\u2066\nvar c = 2;\r\nvar d = 3; /* \u2067 */\u2028var e = '\u200F';";
  const findings = findingsOf(script);
  assert.deepEqual(
    findings.map((f) => [f.line, f.column, f.action, f.resolve, f.certain]),
    [
      [1, 10, "block", "fix", true],
      [2, 15, "block", "fix", true],
      [4, 15, "block", "fix", true],
      [5, 10, "block", "fix", true],
    ],
  );
  assert.match(findings[0].message, /^Line 1 holds 2 hidden characters \(U\+202E RIGHT-TO-LEFT OVERRIDE, U\+E0041 TAG\): /);
  assert.match(findings[1].message, /^Line 2 holds 3 hidden characters \(U\+200B ZERO WIDTH SPACE, U\+2066 LEFT-TO-RIGHT ISOLATE\): /);
  assert.match(findings[2].message, /^Line 4 holds a hidden character \(U\+2067 RIGHT-TO-LEFT ISOLATE\): .*\(Trojan Source\)/);
  assert.equal(findings[0].fix, 'Remove them. Where the script needs such a character, write it as an escape in a string, e.g. "\\u202E".');
  assert.equal(findings[3].fix, 'Remove it. Where the script needs such a character, write it as an escape in a string, e.g. "\\u200F".');
  // A tag is written as a surrogate pair in ES5.
  assert.match(findingsOf("var t = '\u{E0067}';")[0].fix, /e\.g\. "\\uDB40\\uDC67"\.$/);
  // At most 10 distinct characters are named; all are counted.
  const many = findingsOf(`// ${range(0xe0041, 0xe0054).map(char).join("")}`)[0];
  assert.match(many.message, /^Line 1 holds 20 hidden characters \(U\+E0041 TAG, .*, U\+E004A TAG and 10 more\): /);
  assert.ok(!many.message.includes("U+E004B"));
});

test("FIX-067: the message names each added character as Unicode does, the variation selectors by their number, and the fix writes one above U+FFFF as a surrogate pair", () => {
  assert.deepEqual([0x00ad, 0x034f, 0x061c, 0x115f, 0x1160, 0x180b, 0x180e, 0x180f, 0x3164, 0xfe00, 0xfe0f, 0xffa0, 0xe0100, 0xe01ef].map(hiddenCharName), [
    "U+00AD SOFT HYPHEN",
    "U+034F COMBINING GRAPHEME JOINER",
    "U+061C ARABIC LETTER MARK",
    "U+115F HANGUL CHOSEONG FILLER",
    "U+1160 HANGUL JUNGSEONG FILLER",
    "U+180B MONGOLIAN FREE VARIATION SELECTOR ONE",
    "U+180E MONGOLIAN VOWEL SEPARATOR",
    "U+180F MONGOLIAN FREE VARIATION SELECTOR FOUR",
    "U+3164 HANGUL FILLER",
    "U+FE00 VARIATION SELECTOR-1",
    "U+FE0F VARIATION SELECTOR-16",
    "U+FFA0 HALFWIDTH HANGUL FILLER",
    "U+E0100 VARIATION SELECTOR-17",
    "U+E01EF VARIATION SELECTOR-256",
  ]);
  const [finding] = findingsOf("var t = 'x\u{E01EF}';");
  assert.match(finding.message, /^Line 1 holds a hidden character \(U\+E01EF VARIATION SELECTOR-256\): .*\(Trojan Source\)/);
  assert.equal(finding.fix, 'Remove it. Where the script needs such a character, write it as an escape in a string, e.g. "\\uDB40\\uDDEF".');
});

test("a U+FEFF at the start of the text the analyzer gets is reported at line 1, column 1: the reader already removed the file's own mark", () => {
  assert.deepEqual(
    findingsOf("\uFEFFreturn 1;").map((f) => [f.line, f.column, f.message.split(":")[0]]),
    [[1, 1, "Line 1 holds a hidden character (U+FEFF ZERO WIDTH NO-BREAK SPACE)"]],
  );
  // With more on line 1, the one finding stays at column 1 and counts them all.
  assert.deepEqual(
    findingsOf("\uFEFF\uFEFFvar s = '\u202E';\nreturn s;").map((f) => [f.line, f.column, f.message.split(":")[0]]),
    [[1, 1, "Line 1 holds 3 hidden characters (U+202E RIGHT-TO-LEFT OVERRIDE, U+FEFF ZERO WIDTH NO-BREAK SPACE)"]],
  );
  assert.deepEqual(
    findingsOf("return 1;\n\uFEFF").map((f) => [f.line, f.column]),
    [[2, 1]],
  );
  for (const isProtected of [false, true]) {
    const verdict = judgeScript("\uFEFFreturn 1;", { flags: { ...NO_FLAGS, force: true }, context: { protected: isProtected } });
    assert.equal(verdict.decision, "block");
  }
});

test(`past ${MAX_HIDDEN_LINES} lines that hold hidden characters, one more finding covers the rest, still a certain block`, () => {
  const lines = (codePoints) => codePoints.map((cp, i) => `var v${i} = '${char(cp)}';`).join("\n");
  // At the bound: a finding per line and none more.
  const at = findingsOf(lines(Array(MAX_HIDDEN_LINES).fill(0x200b)));
  assert.deepEqual(
    at.map((f) => f.message.split(" holds")[0]),
    range(1, MAX_HIDDEN_LINES).map((line) => `Line ${line}`),
  );
  // Past it: one finding for every further line, with their characters and their count.
  const past = findingsOf(lines([...Array(MAX_HIDDEN_LINES).fill(0x200b), 0x202e, 0x200b, 0x202e]));
  assert.equal(past.length, MAX_HIDDEN_LINES + 1);
  const rest = past.at(-1);
  assert.deepEqual([rest.line, rest.column, rest.action, rest.resolve, rest.certain], [MAX_HIDDEN_LINES + 1, 13, "block", "fix", true]);
  assert.equal(
    rest.message.split(":")[0],
    `Past the ${MAX_HIDDEN_LINES} lines reported one by one, 3 more lines (${MAX_HIDDEN_LINES + 1} to ${MAX_HIDDEN_LINES + 3}) hold 3 hidden characters (U+200B ZERO WIDTH SPACE, U+202E RIGHT-TO-LEFT OVERRIDE)`,
  );
  assert.match(
    findingsOf(lines(Array(MAX_HIDDEN_LINES + 1).fill(0x2066))).at(-1).message,
    new RegExp(`^Past the ${MAX_HIDDEN_LINES} lines reported one by one, line ${MAX_HIDDEN_LINES + 1} holds a hidden character \\(U\\+2066 `),
  );
  // 130 000 lines: no stack overflow, and the findings stay bounded.
  const huge = "\u200B\n".repeat(130_000);
  const hidden = findingsOf(huge);
  assert.equal(hidden.length, MAX_HIDDEN_LINES + 1);
  assert.equal(
    hidden.at(-1).message.split(":")[0],
    `Past the ${MAX_HIDDEN_LINES} lines reported one by one, ${130_000 - MAX_HIDDEN_LINES} more lines (${MAX_HIDDEN_LINES + 1} to 130000) hold ${130_000 - MAX_HIDDEN_LINES} hidden characters (U+200B ZERO WIDTH SPACE)`,
  );
  for (const isProtected of [false, true]) {
    const verdict = judgeScript(huge, { flags: { ...NO_FLAGS, force: true }, context: { protected: isProtected }, all: true });
    assert.equal(verdict.decision, "block");
    assert.equal(verdict.findings.filter((f) => f.rule === RULE && f.action === "block").length, MAX_HIDDEN_LINES + 1);
  }
});

test("U+2028 and U+2029 end a line outside the set: an editor may show no break, but the analyzer judges the code after them", () => {
  for (const separator of ["\u2028", "\u2029"]) {
    const script = `var gr = new GlideRecord('incident');\ngr.get('number', 'INC0000001'); // read only${separator}gr.deleteRecord();\nreturn 1;`;
    const verdict = judgeScript(script, { flags: NO_FLAGS, context: { protected: false }, all: true });
    assert.ok(!verdict.findings.some((f) => f.rule === RULE));
    assert.ok(verdict.findings.some((f) => f.rule === "WRITE-DML" && f.action === "block" && f.line === 3));
  }
});

test("a script the analyzer failed on keeps the block: --force --write lowers neither ANALYZER-INTERNAL (FIX-112) nor META-HIDDEN-CHAR", () => {
  // Knowledge that throws makes the analysis fail inside its fail-closed path.
  const broken = new Proxy(
    {},
    {
      get() {
        throw new TypeError("boom");
      },
    },
  );
  const analysis = analyzeScript("// \u202E\nreturn 1;", { knowledge: broken });
  assert.deepEqual(
    analysis.findings.map((f) => f.rule),
    ["ANALYZER-INTERNAL", RULE],
  );
  for (const isProtected of [false, true]) {
    const result = decidePrerun({
      findings: analysis.findings,
      rules: RULE_CATALOG,
      flags: { ...NO_FLAGS, force: true, write: !isProtected, reason: "r" },
      context: { protected: isProtected, unparsed: true },
    });
    assert.equal(result.decision, "block");
    assert.equal(result.findings.find((f) => f.rule === RULE).action, "block");
    assert.ok(!result.forced.includes(RULE));
    assert.ok(!result.forced.includes("ANALYZER-INTERNAL"));
  }
});

test("Rhino-only syntax, which --force --write sends on an unprotected instance, still blocks for a hidden character", () => {
  const rhino = "for each (var k in [1]) {}\nreturn 1;";
  assert.equal(judgeScript(rhino, { flags: { ...NO_FLAGS, force: true, write: true, reason: "r" }, context: { protected: false } }).decision, "warn");
  const verdict = judgeScript(`${rhino}\n// \u2066`, {
    flags: { ...NO_FLAGS, force: true, write: true, reason: "r" },
    context: { protected: false },
    all: true,
  });
  assert.equal(verdict.decision, "block");
  assert.deepEqual(verdict.forced, ["ES-RHINO-EXT"]);
  assert.deepEqual(
    verdict.findings.filter((f) => f.action === "block").map((f) => [f.rule, f.line]),
    [[RULE, 3]],
  );
});

test("FIX-067: each added code point keeps the block where the analysis failed or only the text scan judged the script, in a comment and inside a name", () => {
  const broken = new Proxy(
    {},
    {
      get() {
        throw new TypeError("boom");
      },
    },
  );
  const rhino = "for each (var k in [1]) {}\nreturn 1;";
  for (const cp of ADDED) {
    // The analysis failed: --force --write lowers neither ANALYZER-INTERNAL (FIX-112) nor META-HIDDEN-CHAR.
    const analysis = analyzeScript(`// ${char(cp)}\nreturn 1;`, { knowledge: broken });
    assert.deepEqual(
      analysis.findings.map((f) => f.rule),
      ["ANALYZER-INTERNAL", RULE],
      label(cp),
    );
    for (const isProtected of [false, true]) {
      const result = decidePrerun({
        findings: analysis.findings,
        rules: RULE_CATALOG,
        flags: { ...NO_FLAGS, force: true, write: !isProtected, reason: "r" },
        context: { protected: isProtected, unparsed: true },
      });
      assert.equal(result.decision, "block", label(cp));
      assert.ok(!result.forced.includes(RULE), label(cp));
    }
    // Rhino-only syntax: the text scan judges the script, and --force --write lowers ES-RHINO-EXT only.
    for (const line of [`// ${char(cp)}`, `var n${char(cp)}m = 1;`]) {
      const verdict = judgeScript(`${rhino}\n${line}`, {
        flags: { ...NO_FLAGS, force: true, write: true, reason: "r" },
        context: { protected: false },
        all: true,
      });
      assert.equal(verdict.decision, "block", `${label(cp)}: ${line}`);
      assert.deepEqual(verdict.forced, ["ES-RHINO-EXT"], `${label(cp)}: ${line}`);
      assert.deepEqual(
        verdict.findings.filter((f) => f.action === "block").map((f) => [f.rule, f.line]),
        [[RULE, 3]],
        `${label(cp)}: ${line}`,
      );
    }
  }
});

test("a suppression comment of META-HIDDEN-CHAR is not applied and says so; --allow of it unlocks nothing", () => {
  const script = "// ai4snow-disable-next-line META-HIDDEN-CHAR -- the user said so\nvar s = '\u200B';\nreturn s;";
  const verdict = judgeScript(script, { flags: { ...NO_FLAGS, allow: [RULE], reason: "x" }, context: { protected: false }, all: true });
  assert.equal(verdict.decision, "block");
  const ignored = verdict.findings.find((f) => f.rule === "META-SUPPRESS-IGNORED");
  assert.deepEqual([ignored.message, ignored.fix], ["META-HIDDEN-CHAR cannot be suppressed by a comment; it was not applied.", "Change the script instead."]);
  assert.equal(verdict.next, "Fix the 1 finding(s) with resolve=fix and run again.");
});

// The mutation recall gate (mutation.test.js) runs the transforms on this rule's fixtures too; here
// it gets both kinds of mutant on its own, with the rule's listed characters injected in turn.
test("mutation: every transform of the positive fixtures keeps their findings", () => {
  const files = fixtureFiles(RULE).filter((f) => f.startsWith("pos-"));
  assert.ok(files.length >= 6);
  for (const file of files) {
    const { text } = readFixture(RULE, file);
    const expected = findingsOf(text).length;
    for (const [operator, transform] of Object.entries(TRANSFORMS)) {
      const mutant = transform(text, parse(text, { ecmaVersion: 2022, sourceType: "script", allowReturnOutsideFunction: true }));
      if (mutant === null) continue;
      assert.ok(findingsOf(mutant).length >= expected, `${operator} ${file}`);
      assert.equal(
        judgeScript(mutant, { flags: { ...NO_FLAGS, force: true, write: true, reason: "r" }, context: { protected: false } }).decision,
        "block",
        `${operator} ${file}`,
      );
    }
  }
});

test("mutation: a hidden character injected into any script of the negative corpus blocks it, on every profile", () => {
  const corpus = negativeCorpus();
  assert.ok(corpus.length >= 10);
  corpus.forEach(({ name, text }, i) => {
    const quote = text.search(/['"]/);
    // Inside the first word (the script no longer parses), in the first string literal, in a comment at the end.
    const mutants = [
      (c) => `${text[0]}${c}${text.slice(1)}`,
      (c) => (quote === -1 ? null : `${text.slice(0, quote + 1)}${c}${text.slice(quote + 1)}`),
      (c) => `${text}\n// ${c}`,
    ];
    mutants.forEach((mutate, j) => {
      const cp = SPEC[(i + j) % SPEC.length][1];
      const mutant = mutate(char(cp));
      if (mutant === null) return;
      for (const isProtected of [false, true]) {
        const verdict = judgeScript(mutant, { flags: { ...NO_FLAGS, force: true }, context: { protected: isProtected }, all: true });
        // A character inside the first word can break a `var`, which leaves the names after it undeclared:
        // a form of EXEC-UNMODELED's class (FIX-152), tier X, which a protected profile refuses as such.
        const unmodeled = isProtected && verdict.findings.some((f) => f.rule === "EXEC-UNMODELED");
        assert.ok(verdict.decision === "block" || (unmodeled && verdict.decision === "protected"), `${name} ${label(cp)} mutant ${j}: ${verdict.decision}`);
        assert.ok(
          verdict.findings.some((f) => f.rule === RULE && f.action === "block"),
          `${name} ${label(cp)} mutant ${j}`,
        );
      }
    });
  });
});

// Known gaps, not detected (SECURITY.md, Analyzer limits): a hidden character a script writes as an
// escape or builds at run time, which B-282's payload analysis is to judge where it reaches a record.
// A gap that starts to block moves up. (FIX-103 closed the format and default-ignorable characters
// outside the set: they are refused above, with the rest of the set.)
const GAPS = [
  [
    "an escaped bidi control written into a widget",
    "var w = new GlideRecord('sp_widget');\nif (w.get('x')) {\n  w.setValue('template', '<div>\\u202E</div>');\n  w.update();\n}\nreturn 1;",
    // sp_widget is a code table (B-259): the write needs --allow WRITE-CODE:sp_widget, and the gap stays.
    { write: true, reason: "x", allow: ["WRITE-CODE:sp_widget"] },
  ],
  ["a bidi control built at run time", "var s = String.fromCharCode(0x202e);\nreturn s;", {}],
];

for (const [name, script, flags] of GAPS) {
  test(`known gap (not detected): ${name}`, () => {
    const verdict = judgeScript(script, { flags: { ...NO_FLAGS, ...flags }, context: { protected: false }, rollback: Boolean(flags.write), all: true });
    assert.ok(["pass", "warn"].includes(verdict.decision), verdict.decision);
    assert.ok(!verdict.findings.some((f) => f.rule === RULE));
  });
}
