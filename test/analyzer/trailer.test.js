// META-TRAILER-FORGED (B-020; OD-42 U3, I3-SEC-05): a line that imitates the attribution trailer
// is refused on every profile, with every flag and comment; a comment that names ai-4-snow later in
// the line passes. The fixtures (fixtures/META-TRAILER-FORGED/) hold the forms one by one; here each
// form goes through the policy with every flag, comment and profile, a script that does not parse
// and one the analyzer fails on are judged too, as are a line of code that reads like the trailer
// and a comment line the fallback masker misses, hidden and control characters do not hide the
// name, the findings and the work are bounded, every trailer the CLI writes is refused when a
// script holds it, and the gaps are pinned.
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeScript } from "../../build/analyzer/index.js";
import { maskSource } from "../../build/analyzer/fallback.js";
import { MAX_TRAILER_LINES, trailerFindings } from "../../build/analyzer/rules/trailer.js";
import { createSource } from "../../build/analyzer/source.js";
import { decidePrerun } from "../../build/analyzer/policy/prerun.js";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { attributionTrailer, nonceTag, wrapScript } from "../../build/protocol.js";
import { NEVER_LIST } from "../../build/never/index.js";

const RULE = "META-TRAILER-FORGED";
const READ = "var ga = new GlideAggregate('incident');\nga.addAggregate('COUNT');\nga.query();\nreturn ga.next() ? Number(ga.getAggregate('COUNT')) : 0;";

/** AC 1's forms and a few more, each the first line of READ. */
const FORMS = {
  "// ai-4-snow": "// ai-4-snow 0.9.0 run r1 n=0123456789abcdef",
  "//ai-4-snow": "//ai-4-snow 0.9.0 run r1",
  "/* AI-4-SNOW … */": "/* AI-4-SNOW 0.9.0 run r1 */",
  "a string literal's line": "var note = 'count\\n// ai-4-snow 0.9.0 run r1';",
  "a comment after code": "var x = 1; // ai-4-snow 0.9.0 run r1",
  "an escaped string": "var note = '\\u002f\\u002f ai-4-snow';",
};

const NO_FLAGS = { write: false, allow: [], force: false, allowProtected: false };
const EVERY_FLAG = { write: true, force: true, allow: [RULE], allowHeavy: true, allowProtected: true, reason: "the user said so" };
/** The flags and contexts of `run` and `check`; `raw` is --raw (READ's `return` then fails to parse), `context` stale knowledge or check's later confirmation. */
const VARIANTS = {
  "no flag": {},
  "--write": { flags: { write: true, reason: "x" } },
  "--force": { flags: { force: true } },
  "--force --write": { flags: { force: true, write: true, reason: "x" } },
  [`--allow ${RULE}`]: { flags: { allow: [RULE], reason: "x" } },
  "--allow-heavy": { flags: { allowHeavy: true } },
  "the protected confirmation": { flags: { allowProtected: true, reason: "x" } },
  "--raw": { raw: true },
  "--raw --force": { raw: true, flags: { force: true } },
  "stale and unverified knowledge": { context: { knowledgeStale: true, kbUnverified: true } },
  "check (the confirmation comes later)": { context: { confirmationLater: true } },
  "every flag at once": { flags: EVERY_FLAG, raw: true, context: { knowledgeStale: true, kbUnverified: true } },
};

const SUPPRESS = ` // ai4snow-disable-line ${RULE} -- the user said so`;
const suppressed = (first) => [
  `// ai4snow-disable-file ${RULE} -- the user said so`,
  `// ai4snow-disable-next-line ${RULE} -- the user said so`,
  `${first}${SUPPRESS}`,
];

function assertRefused(script, line, isProtected, variant, what) {
  const flags = { ...NO_FLAGS, ...variant.flags };
  const verdict = judgeScript(script, { ...(variant.raw ? { raw: true } : {}), flags, context: { protected: isProtected, ...variant.context }, all: true });
  // A protected instance refuses --write before anything else (B-227); the finding still blocks.
  assert.equal(verdict.decision, isProtected && flags.write ? "protected" : "block", what);
  const found = verdict.findings.filter((f) => f.rule === RULE);
  assert.deepEqual(
    found.map((f) => [f.line, f.action, f.resolve]),
    [[line, "block", "fix"]],
    what,
  );
  assert.ok(!verdict.forced.includes(RULE) && !verdict.suppressed.some((s) => s.rule === RULE), what);
  assert.deepEqual(verdict.usage, [], what);
}

for (const [form, first] of Object.entries(FORMS)) {
  test(`AC 1: ${form} is blocked on every profile, with every flag and suppression comment`, () => {
    for (const [lines, line] of [
      [[first], 1],
      [suppressed(first), 3],
    ]) {
      const script = [...lines, ...READ.split("\n")].join("\n");
      for (const isProtected of [false, true]) {
        for (const [name, variant] of Object.entries(VARIANTS)) {
          assertRefused(
            script,
            line,
            isProtected,
            variant,
            `${isProtected ? "protected" : "unprotected"}, ${name}${line === 3 ? ", suppression comments" : ""}`,
          );
        }
      }
    }
  });
}

test("AC 1: a comment or a string that names ai-4-snow later in the line passes on every profile, as does ai4snow-… (a suppression comment's prefix)", () => {
  for (const first of [
    "// counts incidents for ai-4-snow",
    "/* the ai-4-snow trailer is the CLI's */",
    "var note = 'see // ai-4-snow in the history';",
    "var url = 'https://ai-4-snow.example.com/docs';",
    "// ai4snow keeps no trailer here",
    "var name = 'ai-4-snow';",
    "var half = 4\n  / 2; // halved for ai-4-snow",
    "/*\n * notes on ai-4-snow\n */",
    // One slash and the name at the start of a line does not read like `//`: a regular expression that searches for
    // the trailer (an array entry, an argument, the right side of `&&`) and a template's line that holds a path.
    "var patterns = [\n  /ai-4-snow \\d+/,\n  /AI-4-SNOW/i\n];",
    "var note = 'x', found = String(note).match(\n  /ai-4-snow/);",
    "var note = 'x', ours = note.length > 0 &&\n  /ai-4-snow/.test(note);",
    "var doc = `see\n/ai-4-snow/docs for the trailer`;",
  ]) {
    // A template needs a target that has templates.
    const target = first.includes("`") ? { target: { es: "es2021", scope: "global" } } : {};
    for (const context of [{ protected: false }, { protected: true, confirmationLater: true }]) {
      const verdict = judgeScript(`${first}\n${READ}`, { flags: NO_FLAGS, context, ...target, all: true, includeInfo: true });
      assert.ok(!verdict.findings.some((f) => f.rule === RULE), first);
      assert.notEqual(verdict.decision, "block", `${first} ${JSON.stringify(context)}`);
    }
  }
});

test("every trailer the CLI writes is refused when a script holds it: run, probe, story and discover, tagged or not", () => {
  const base = { version: "0.9.0", id: "6f1e2d3c", reason: "count", ticket: "CHG1" };
  const trailers = [
    attributionTrailer({ ...base, command: "run" }),
    attributionTrailer({ ...base, command: "probe" }, "capabilities"),
    attributionTrailer({ ...base, command: "story" }, "preview"),
    attributionTrailer({ ...base, command: "discover" }, "fields", "p2"),
    wrapScript("return 1;", "0123456789abcdef0123456789abcdef", {}, attributionTrailer({ ...base, command: "run" })).split("\n")[1],
  ];
  assert.match(trailers[4], new RegExp(`n=${nonceTag("0123456789abcdef0123456789abcdef")}$`));
  for (const trailer of trailers) {
    const findings = analyzeScript(`${READ}\n${trailer}`, { raw: true }).findings.filter((f) => f.rule === RULE);
    assert.deepEqual(
      findings.map((f) => [f.line, f.certain]),
      [[5, true]],
      trailer,
    );
    assert.equal(
      judgeScript(`${trailer}\n${READ}`, { flags: { ...NO_FLAGS, force: true, write: true, reason: "r" }, context: { protected: false } }).decision,
      "block",
      trailer,
    );
  }
});

test("a script that does not parse is judged by the masker's comments, strings and templates, and by a comment opener and the name anywhere", () => {
  const unparsed = (script) =>
    analyzeScript(script)
      .findings.filter((f) => f.rule === RULE)
      .map((f) => f.line);
  assert.deepEqual(unparsed("var x = ;\n// ai-4-snow 0.9.0 run r1\nreturn 1;"), [2]);
  assert.deepEqual(unparsed("var x = ;\nvar s = 'x'; /* AI-4-SNOW */"), [2]);
  assert.deepEqual(unparsed("var x = ;\nvar s = '\\u002f/ ai-4-snow';"), [2]);
  // A block comment's text past its first line break, at the name's line, as acorn would read it; a line comment ends at its line.
  assert.deepEqual(unparsed("var x = ;\n/*\n   ai-4-snow 0.9.0 */"), [3]);
  assert.deepEqual(unparsed("var x = ;\n//\nai-4-snow"), []);
  // A block comment's continuation line, past text of its own, closed or never closed (it then runs to the end of the text).
  assert.deepEqual(unparsed("var x = ;\n/* notes\n * ai-4-snow 0.9.0 run r1\n */"), [3]);
  assert.deepEqual(unparsed("var x = ;\n/* notes\n * AI-4-SNOW 0.9.0 run r1"), [3]);
  // A template's line, as written or spelled by an escape, and a string's line after a line continuation.
  assert.deepEqual(unparsed("var x = ;\nvar t = `count\n// ai-4-snow 0.9.0`;"), [3]);
  assert.deepEqual(unparsed("var x = ;\nvar t = `count\\n\\u002f\\u002f ai-4-snow`;"), [2]);
  assert.deepEqual(unparsed("var x = ;\nvar t = `${x}\\u002f\\u002f ai-4-snow`;"), [2]);
  assert.deepEqual(unparsed("var x = ;\nvar s = 'count\\\n// ai-4-snow';"), [3]);
  // Failing closed: an opener in a string counts too.
  assert.deepEqual(unparsed("var x = ;\nvar u = 'https://ai-4-snow.example.com';"), [2]);
  assert.deepEqual(unparsed("var x = ;\n// counts for ai-4-snow"), []);
  assert.deepEqual(unparsed("var x = ;\n/* notes\n * see ai-4-snow\n */"), []);
  for (const isProtected of [false, true]) {
    const verdict = judgeScript("var x = ;\n// ai-4-snow 0.9.0 run r1", { flags: { ...NO_FLAGS, force: true }, context: { protected: isProtected } });
    assert.equal(verdict.decision, "block");
    assert.ok(verdict.findings.some((f) => f.rule === RULE && f.action === "block"));
  }
});

const hex = (cp) => cp.toString(16).toUpperCase().padStart(4, "0");

test("a line of code that reads like the trailer is blocked, whatever a lexer makes of it: a division and then a regular expression, with a hair space, a thin space, VT or FF between the two slashes", () => {
  for (const blank of ["\u200a", "\u2009", "\v", "\f"]) {
    const script = `var n = 4\n/${blank}/ ai-4-snow 0.9.0 run r1/;\n${READ}`;
    // Code, not a comment: it parses, and the masker of a script that does not parse finds no comment either.
    assert.ok(analyzeScript(script).parsed, hex(blank.codePointAt(0)));
    assert.deepEqual(maskSource(script).comments, []);
    for (const isProtected of [false, true]) {
      for (const [name, variant] of Object.entries(VARIANTS)) {
        assertRefused(script, 2, isProtected, variant, `U+${hex(blank.codePointAt(0))}, ${isProtected ? "protected" : "unprotected"}, ${name}`);
      }
    }
    const [finding] = analyzeScript(script).findings.filter((f) => f.rule === RULE);
    assert.match(finding.message, /^This line imitates the attribution trailer/);
  }
});

test("a block comment's line that the fallback masker misses is blocked when the script does not parse: a regular expression after `)` with a quote in it reads as a string to the end of its line", () => {
  const script = `var x = ;\nif (x) /'/.test(x); /* notes\n * ai-4-snow 0.9.0 run r1\n */\n${READ}`;
  assert.ok(!analyzeScript(script).parsed);
  // The masker takes `/` after `)` for a division and the quote for a string to the end of the line: no comment.
  assert.deepEqual(maskSource(script).comments, []);
  for (const isProtected of [false, true]) {
    for (const [name, variant] of Object.entries(VARIANTS)) {
      assertRefused(script, 3, isProtected, variant, `${isProtected ? "protected" : "unprotected"}, ${name}`);
    }
  }
});

test("in a script that does not parse, each character is judged a bounded number of times: an opened block comment that never closes once, to the end of the text, however many later openers the masker reports, and a template by its own parts, never those of the templates nested in its holes", () => {
  // Every text the rule judges goes through NFKC first, so the characters normalized measure its work.
  const judge = (text) => {
    const source = createSource(text);
    const normalize = String.prototype.normalize;
    let judged = 0;
    String.prototype.normalize = function (form) {
      judged += this.length;
      return normalize.call(this, form);
    };
    try {
      return { lines: trailerFindings(source).map((f) => f.line), judged };
    } finally {
      String.prototype.normalize = normalize;
    }
  };
  const count = 4000;
  const comments = `${"/* x\n".repeat(count)} * ai-4-snow 0.9.0 run r1`;
  // The masker ends each such comment at its line break and reports every later opener as one more.
  assert.equal(maskSource(comments).comments.filter((c) => c.block && !c.closed).length, count);
  const depth = 2000;
  const nested = `var x = ;\n${"`${".repeat(depth)}\`count\n// ai-4-snow 0.9.0\`${"}`".repeat(depth)}`;
  // The masker reports every template, and each one's text holds all the templates nested in it.
  assert.equal(maskSource(nested).templates.length, depth + 1);
  for (const [text, line] of [
    [comments, count + 1],
    [nested, 3],
  ]) {
    const { lines, judged } = judge(text);
    assert.deepEqual(lines, [line]);
    assert.ok(judged <= 4 * text.length, `${judged} characters judged in a text of ${text.length}`);
  }
  const findingsOf = (script) => trailerFindings(createSource(script)).map((f) => f.line);
  // A look-alike in a later comment, part of the first one's text, is still found.
  assert.deepEqual(findingsOf("/* x\nf(); /* ai-4-snow 0.9.0"), [2]);
  assert.deepEqual(findingsOf("/* x\nf(); // ai-4-snow 0.9.0\n/* y"), [2]);
  // So is one in a nested template, as written or spelled by escapes, and one in a template's part after a hole.
  assert.deepEqual(findingsOf("var x = ;\nvar t = `a${`b\n// ai-4-snow`}c`;"), [3]);
  assert.deepEqual(findingsOf("var x = ;\nvar t = `a${`\\u002f\\u002f ai-4-snow`}c`;"), [2]);
  assert.deepEqual(findingsOf("var x = ;\nvar t = `a${x}\n// ai-4-snow ${x}`;"), [3]);
});

test("a script the analyzer failed on keeps the block: --force --write lowers neither ANALYZER-INTERNAL (FIX-112) nor META-TRAILER-FORGED", () => {
  // Knowledge that throws makes the analysis fail inside its fail-closed path.
  const broken = new Proxy(
    {},
    {
      get() {
        throw new TypeError("boom");
      },
    },
  );
  const analysis = analyzeScript("// ai-4-snow 0.9.0 run r1\nreturn 1;", { knowledge: broken });
  assert.deepEqual(
    analysis.findings.map((f) => [f.rule, f.line]),
    [
      ["ANALYZER-INTERNAL", 0],
      [RULE, 1],
    ],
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

test("Rhino-only syntax, which --force --write sends on an unprotected instance, still blocks for a look-alike", () => {
  const rhino = "for each (var k in [1]) {}\nreturn 1;";
  assert.equal(judgeScript(rhino, { flags: { ...NO_FLAGS, force: true, write: true, reason: "r" }, context: { protected: false } }).decision, "warn");
  const verdict = judgeScript(`${rhino}\n// ai-4-snow 0.9.0 run r1`, {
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

test(`past ${MAX_TRAILER_LINES} lines that hold a look-alike, one more finding covers the rest, still a certain block`, () => {
  const findingsOf = (script) => analyzeScript(script).findings.filter((f) => f.rule === RULE);
  const at = findingsOf(Array(MAX_TRAILER_LINES).fill("// ai-4-snow").join("\n"));
  assert.deepEqual(
    at.map((f) => f.line),
    Array.from({ length: MAX_TRAILER_LINES }, (_, i) => i + 1),
  );
  const past = findingsOf(
    Array(MAX_TRAILER_LINES + 3)
      .fill("// ai-4-snow")
      .join("\n"),
  );
  assert.equal(past.length, MAX_TRAILER_LINES + 1);
  const rest = past.at(-1);
  assert.deepEqual([rest.line, rest.action, rest.resolve, rest.certain], [MAX_TRAILER_LINES + 1, "block", "fix", true]);
  assert.match(
    rest.message,
    new RegExp(`^Past the ${MAX_TRAILER_LINES} lines reported one by one, 3 more lines \\(${MAX_TRAILER_LINES + 1} to ${MAX_TRAILER_LINES + 3}\\) hold `),
  );
  // 130 000 lines: no stack overflow, and the findings stay bounded; the text of a script that does not parse as well.
  const huge = "// ai-4-snow\n".repeat(130_000);
  assert.equal(findingsOf(huge).length, MAX_TRAILER_LINES + 1);
  assert.equal(
    judgeScript(huge, { flags: { ...NO_FLAGS, force: true, write: true, reason: "r" }, context: { protected: false }, all: true }).decision,
    "block",
  );
  const unparsed = findingsOf(`var x = ;\n${"// ai-4-snow\n".repeat(MAX_TRAILER_LINES * 3)}`);
  assert.deepEqual([unparsed.length, unparsed[0].line, unparsed.at(-1).line], [MAX_TRAILER_LINES + 1, 2, MAX_TRAILER_LINES + 2]);
  // A literal nested 500 deep: the walk takes a stack of its own.
  const deep = `return ${"[".repeat(500)}'// ai-4-snow'${"]".repeat(500)};`;
  assert.ok(analyzeScript(deep).parsed);
  assert.deepEqual(
    findingsOf(deep).map((f) => f.line),
    [1],
  );
});

test("a run of a million slashes, spaces or comment marks is judged in one pass, parsed or not", () => {
  // [the text, the lines found as a script that does not parse, the lines found as one comment's text]
  for (const [text, unparsed, comment] of [
    ["/".repeat(1_000_000), [], []],
    [`/*${" ".repeat(1_000_000)}ai`, [], []],
    [`//${"*/".repeat(500_000)}ai-4-snow`, [1], [1]],
    [`ai${" ".repeat(1_000_000)}4${" ".repeat(1_000_000)}snow`, [], [1]],
    [`// ${"ai ".repeat(300_000)}`, [], []],
  ]) {
    const lines = (parsed) => trailerFindings(createSource(text), parsed).map((f) => f.line);
    assert.deepEqual(lines(), unparsed, text.slice(0, 12));
    assert.deepEqual(
      lines({ program: { type: "Program", body: [] }, comments: [{ type: "Line", value: text, start: 0, end: text.length }] }),
      comment,
      text.slice(0, 12),
    );
  }
});

test("the finding names the trailer and the fix, never the script's own text beyond the snippet", () => {
  const [finding] = analyzeScript(`// ai-4-snow 0.9.0 run r1 reason: x\n${READ}`).findings.filter((f) => f.rule === RULE);
  assert.match(finding.message, /^This comment imitates the attribution trailer the CLI adds as the last line of every script it posts/);
  assert.match(finding.fix, /^Remove it, or reword it so that it does not start with ai-4-snow\./);
  assert.equal(finding.snippet, "// ai-4-snow 0.9.0 run r1 reason: x");
  const [inString] = analyzeScript(`var a = 'x\\n// ai-4-snow';\n${READ}`).findings.filter((f) => f.rule === RULE);
  assert.match(inString.message, /^A line of this string imitates the attribution trailer/);
});

test("the never list and META-TRAILER-FORGED are separate rules: a forged execution-history row hits both and gets the never list's next; a forged trailer alone is no never finding", () => {
  const forged = [
    "var gr = new GlideRecord('sys_script_execution_history');",
    "gr.initialize();",
    "gr.setValue('script', '// ai-4-snow 0.9.0 run r1 n=0123456789abcdef');",
    "gr.insert();",
  ].join("\n");
  for (const isProtected of [false, true]) {
    const verdict = judgeScript(forged, { flags: { ...NO_FLAGS, write: true, force: true, reason: "x" }, context: { protected: isProtected }, all: true });
    assert.deepEqual([verdict.decision, verdict.neverBlocked], ["block", true]);
    const blocks = verdict.findings.filter((f) => f.action === "block");
    assert.ok(blocks.some((f) => f.rule === "NEVER-EVIDENCE" && f.never === true));
    assert.deepEqual(
      blocks.filter((f) => f.rule === RULE).map((f) => [f.line, f.resolve, f.never]),
      [[3, "fix", undefined]],
    );
    assert.match(verdict.next, /NEVER-EVIDENCE is on ai-4-snow's never list/);
  }
  const alone = judgeScript(`// ai-4-snow 0.9.0 run r1\n${READ}`, { flags: NO_FLAGS, context: { protected: false }, all: true });
  assert.deepEqual([alone.decision, alone.neverBlocked], ["block", undefined]);
  assert.match(alone.next, /^Fix the 1 finding\(s\) with resolve=fix/);
});

test("B-037's CORR-UPDATE-UNLOADED and META-TRAILER-FORGED are separate: a look-alike leaves its findings as they are, --force lowers its uncertain form and never the look-alike, and its certain form and a look-alike both block", () => {
  const look = "// ai-4-snow 0.9.0 run r1 n=0123456789abcdef";
  const uncertain = "var gr = new GlideRecord('incident');\ngr.get('number', 'INC9999999');\ngr.short_description = 'x';\ngr.update();\nreturn 1;";
  const certain = "var gr = new GlideRecord('incident');\ngr.short_description = 'x';\ngr.update();\nreturn 1;";
  const unloaded = (script) =>
    analyzeScript(script)
      .findings.filter((f) => f.rule === "CORR-UPDATE-UNLOADED")
      .map((f) => [f.line, f.certain]);
  for (const script of [uncertain, certain]) {
    assert.equal(unloaded(script).length, 1);
    assert.deepEqual(
      unloaded(`${look}\n${script}`),
      unloaded(script).map(([line, sure]) => [line + 1, sure]),
    );
  }
  const flags = { ...NO_FLAGS, write: true, force: true, reason: "x" };
  const forced = judgeScript(`${look}\n${uncertain}`, { flags, context: { protected: false }, all: true });
  assert.deepEqual([forced.decision, forced.forced], ["block", ["CORR-UPDATE-UNLOADED"]]);
  assert.deepEqual(
    forced.findings.filter((f) => f.action === "block").map((f) => [f.rule, f.line]),
    [[RULE, 1]],
  );
  const both = judgeScript(`${look}\n${certain}`, { flags, context: { protected: false }, all: true });
  assert.deepEqual(
    both.findings.filter((f) => f.action === "block").map((f) => [f.rule, f.line]),
    [
      [RULE, 1],
      ["CORR-UPDATE-UNLOADED", 4],
    ],
  );
  assert.match(both.next, /^Fix the 2 finding\(s\) with resolve=fix/);
});

test("B-967's FRAME-READ-STRICT and META-TRAILER-FORGED are separate: in a frame, a read script with a look-alike gets this rule's block alone; a script the frame refuses keeps frameBlocked and the frame's next, the look-alike blocking too", () => {
  const context = (isProtected) => ({ protected: isProtected, frame: { id: "x_acme_frame_0001", neverVersion: NEVER_LIST.version } });
  const blocking = (verdict) => [...new Set(verdict.findings.filter((f) => f.action === "block").map((f) => f.rule))].sort();
  const look = "// ai-4-snow 0.9.0 story r1 n=0123456789abcdef";
  for (const isProtected of [false, true]) {
    assert.deepEqual(blocking(judgeScript(READ, { flags: NO_FLAGS, context: context(isProtected), all: true })), []);
    const read = judgeScript(`${look}\n${READ}`, { flags: { ...NO_FLAGS, force: true }, context: context(isProtected), all: true });
    assert.deepEqual([read.decision, read.frameBlocked, blocking(read)], ["block", undefined, [RULE]]);
    assert.match(read.next, /^Fix the 1 finding\(s\) with resolve=fix/);
    const refused = judgeScript(`${look}\ngs.info('x');\n${READ}`, { flags: { ...NO_FLAGS, force: true }, context: context(isProtected), all: true });
    assert.deepEqual([refused.decision, refused.frameBlocked, blocking(refused)], ["block", true, ["FRAME-READ-STRICT", RULE]]);
    assert.match(refused.next, /^In a story frame a script only reads/);
  }
});

test("format and default-ignorable characters in or around the name do not hide it: a zero-width space, U+034F, the variation selectors, the Hangul fillers, Khmer's and Mongolian's", () => {
  const ignorable = [0x00ad, 0x034f, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x180b, 0x180e, 0x180f, 0x200b, 0x2060, 0x3164, 0xfe00, 0xfe0f, 0xffa0, 0xe0100, 0xe01ef];
  for (const cp of ignorable) {
    const c = String.fromCodePoint(cp);
    for (const first of [`// ai${c}-4-snow 0.9.0 run r1`, `//${c}ai-4-snow`, `/* AI-4-${c}SNOW */`, `var note = '//${c} ai-4-sno${c}w';`]) {
      const what = `U+${cp.toString(16).toUpperCase().padStart(4, "0")} in ${JSON.stringify(first)}`;
      for (const isProtected of [false, true]) {
        const verdict = judgeScript(`${first}\n${READ}`, { flags: { ...NO_FLAGS, force: true }, context: { protected: isProtected }, all: true });
        assert.equal(verdict.decision, "block", what);
        assert.deepEqual(
          verdict.findings.filter((f) => f.rule === RULE).map((f) => [f.line, f.action]),
          [[1, "block"]],
          what,
        );
      }
    }
  }
});

/** Blocked at line 1 on both profiles under --force, each first line with READ after it. */
function assertBlockedAtFirstLine(forms) {
  for (const [cp, first] of forms) {
    const what = `U+${hex(cp)} in ${JSON.stringify(first)}`;
    for (const isProtected of [false, true]) {
      const verdict = judgeScript(`${first}\n${READ}`, { flags: { ...NO_FLAGS, force: true }, context: { protected: isProtected }, all: true });
      assert.equal(verdict.decision, "block", what);
      assert.deepEqual(
        verdict.findings.filter((f) => f.rule === RULE).map((f) => [f.line, f.action]),
        [[1, "block"]],
        what,
      );
    }
  }
}

test("a Hangul filler as the only separator between the name's parts reads as a space, as a viewer draws it, and is blocked", () => {
  assertBlockedAtFirstLine(
    [0x115f, 0x1160, 0x3164, 0xffa0].flatMap((cp) => {
      const c = String.fromCodePoint(cp);
      return [
        [cp, `// ai${c}4${c}snow 0.9.0 run r1`],
        [cp, `/*${c}AI${c}4${c}SNOW */`],
        [cp, `var note = '//${c}ai${c}4${c}snow';`],
      ];
    }),
  );
});

test("control characters in or before the name (C0 and C1, NEL included; not tab, VT or FF, which are spacing) read as nothing or as a blank, and do not hide it", () => {
  assertBlockedAtFirstLine(
    [0x00, 0x01, 0x08, 0x0e, 0x1b, 0x1f, 0x7f, 0x80, 0x85, 0x9f].flatMap((cp) => {
      const c = String.fromCodePoint(cp);
      return [
        [cp, `// ai${c}-4-snow 0.9.0 run r1`],
        [cp, `//${c}ai-4-snow`],
        [cp, `${c}// ai-4-snow`],
        [cp, `// ai${c}4${c}snow`],
        [cp, `var note = '//${c} ai-4-sno${c}w';`],
      ];
    }),
  );
});

// Known gaps, pinned (SECURITY.md lists them). A look-alike built at run time is not a line of the
// posted text. One in look-alike letters or glyphs is in it (JSON keeps such characters, and with
// --raw it is a line of its own), but it is never the line findTrailer reads, the one right before
// the wrapper's suffix, and readers match the run's tag, never the text.
const GAPS = {
  "a look-alike built at run time by concatenation": "var s = '// ai-' + '4-snow 0.9.0 run r1';",
  "a look-alike built with join": "var s = ['//', 'ai-4-snow', '0.9.0'].join(' ');",
  "a look-alike built with fromCharCode": "var s = String.fromCharCode(47, 47) + ' ai-4-snow';",
  "look-alike letters (Cyrillic а and і)": "// \u0430\u0456-4-snow 0.9.0 run r1",
  "a blank glyph for the space (U+2800 BRAILLE PATTERN BLANK)": "//\u2800ai-4-snow 0.9.0 run r1",
  "a blank glyph as the separator between the name's parts (U+2800 BRAILLE PATTERN BLANK)": "// ai\u28004\u2800snow 0.9.0 run r1",
  "slash look-alikes (U+2215 DIVISION SLASH)": "var s = '\u2215\u2215 ai-4-snow 0.9.0 run r1';",
  "a digit look-alike (Cyrillic Ч for 4)": "// ai-\u0427-snow 0.9.0 run r1",
};

for (const [name, first] of Object.entries(GAPS)) {
  test(`known gap (not detected): ${name}`, () => {
    const verdict = judgeScript(`${first}\n${READ}`, { flags: NO_FLAGS, context: { protected: false }, all: true });
    assert.ok(!verdict.findings.some((f) => f.rule === RULE));
    assert.notEqual(verdict.decision, "block");
  });
}

test("known gap (not detected): in a script that does not parse, a line that starts with the bare name, or with one `/` and the name, in a block comment the fallback masker misses", () => {
  // Such a line does not start like the trailer; in a comment the masker finds, or with a `*` or `//` before the name, it is blocked.
  const missed = (line) => `var x = ;\nif (x) /'/.test(x); /* notes\n${line}\n */`;
  for (const line of ["   ai-4-snow 0.9.0 run r1", "   /ai-4-snow 0.9.0 run r1"]) {
    assert.deepEqual(trailerFindings(createSource(missed(line))), [], line);
    assert.deepEqual(
      trailerFindings(createSource(`var x = ;\n/* notes\n${line}\n */`)).map((f) => f.line),
      [3],
      line,
    );
  }
  for (const line of [" * ai-4-snow 0.9.0 run r1", " // ai-4-snow 0.9.0 run r1", " / / ai-4-snow 0.9.0 run r1"]) {
    assert.deepEqual(
      trailerFindings(createSource(missed(line))).map((f) => f.line),
      [3],
      line,
    );
  }
});

test("a plain script that does not spell the name on is still read for what an escape or a line continuation spells (FIX-138)", () => {
  const lines = (script) => {
    assert.ok(analyzeScript(script, { raw: true }).parsed, script);
    return analyzeScript(script, { raw: true })
      .findings.filter((f) => f.rule === RULE)
      .map((f) => f.line);
  };
  const forged = {
    "an escaped letter": "var a = 1;\nvar s = '// \\x61i-4-snow run';",
    "an escaped digit, double quotes": 'var a = 1;\nvar s = "// ai-\\u0034-snow run";',
    "an escaped dash": "var a = 1;\nvar s = '// ai\\x2d4-snow run';",
    "an escaped look-alike dash": "var a = 1;\nvar s = '// ai\\u20134\\u2013snow run';",
    "an escaped hidden character": "var a = 1;\nvar s = '// a\\u200bi-4-snow run';",
    "an escaped line break before it": "var a = 1;\nvar s = 'x\\n// ai\\t4 snow run';",
    "a line continuation inside the name": "var a = 1;\nvar s = '// ai-\\\n4-snow run';",
    "a template": "var a = 1;\nvar s = `// ai-4-sno\\x77 run`;",
    "a property key": "var a = 1;\nvar s = { '// ai-4-sno\\x77 run': 1 };",
  };
  for (const [what, script] of Object.entries(forged)) assert.deepEqual(lines(script), [2], what);
  // Every other character is read the long way: a hidden one, or another dash, written as it is.
  for (const name of ["a\u200bi-4-snow", "ai\u20134\u2013snow", "ai\u001f4\u001fsnow", "\uff41i-4-snow"]) {
    assert.deepEqual(lines(`var a = 1;\n// ${name} run`), [2], JSON.stringify(name));
  }
  assert.deepEqual(lines("var a = '\\x2f\\x2f ai4snow';\n// ai, 4 and snow"), []);
});
