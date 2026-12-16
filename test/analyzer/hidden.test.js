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
import { analyzeScript, createSource } from "../../build/analyzer/index.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { MAX_HIDDEN_LINES, hiddenCharFindings, hiddenCharName } from "../../build/analyzer/rules/hidden.js";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { appendHistory, purgeHistory } from "../../build/history.js";
import { stderrLine } from "../../build/output.js";
import { sanitiseReason, scriptLiteral } from "../../build/protocol.js";
import { hiddenParamWarning } from "../../build/script-input.js";
import { escapeHiddenInJson, hiddenCharacters, visibleText } from "../../build/untrusted.js";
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
  // MAX_HIDDEN_LINES lines so that every line keeps a finding of its own.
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
  assert.deepEqual(fired, LISTED);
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
  // bin.ts exits at once after its write, so only what the reader's socket took from that write arrives. spawnSync's
  // pipe is a socket pair that this process makes: on macOS it takes 8 KiB when Node 22.13.0 makes it, and 64 KiB from
  // 22.22.2 on, while Ubuntu's takes the whole line. So each crash prints its share of the set and its neighbours in a line
  // of at most 6 KiB (FIX-210).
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
    ...script.map((line) => `${line}${SUPPRESS}`),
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

function assertRefused(script, lines, cp, isProtected, variant, what) {
  const flags = { ...NO_FLAGS, ...variant.flags };
  const verdict = judgeScript(script, {
    ...(variant.raw ? { raw: true } : {}),
    flags,
    context: { protected: isProtected, ...variant.context },
    all: true,
  });
  // A protected instance refuses --write before anything else (B-227); the finding still blocks.
  assert.equal(verdict.decision, isProtected && flags.write ? "protected" : "block", what);
  const hidden = verdict.findings.filter((f) => f.rule === RULE);
  assert.deepEqual(
    hidden.map((f) => [f.line, f.action, f.resolve]),
    lines.map((line) => [line, "block", "fix"]),
    what,
  );
  for (const f of hidden) assert.ok(f.message.includes(label(cp)) && !`${f.message}${f.fix}`.includes(char(cp)), what);
  assert.ok(!verdict.forced.includes(RULE) && !verdict.suppressed.some((s) => s.rule === RULE), what);
  assert.deepEqual(verdict.usage, [], what);
}

/** Refused on both profiles with every flag, and with the suppression comments under the flags that take them. */
function assertRefusedEverywhere(plain, cp, what) {
  for (const [form, { script, lines }] of [
    ["", plain],
    [" with suppression comments", suppressed(plain)],
  ]) {
    for (const isProtected of [false, true]) {
      for (const [flags, variant] of Object.entries(VARIANTS).filter(([key]) => !form || WITH_COMMENTS.includes(key))) {
        assertRefused(script.join("\n"), lines, cp, isProtected, variant, `${what}${form}, ${isProtected ? "protected" : "unprotected"}, ${flags}`);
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

// The mutation recall gate (mutation.test.js) measures the tier-W and X rules; this tier-R rule
// gets the same two kinds of mutant here.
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
        assert.equal(verdict.decision, "block", `${name} ${label(cp)} mutant ${j}`);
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
    // sp_widget is a code table (B-259): the write needs --allow WRITE-CODE, and the gap stays.
    { write: true, reason: "x", allow: ["WRITE-CODE"] },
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
