// The evidence POSTs are golden templates (B-967; OD-53 I4-U20, OD-52 I4-Q7): the preview, the
// apply, the CHECK and `history resolve` post a fixed script whose only parameters sit in the
// A4S.params literal. Every generator registered in src/story/evidence-templates.ts, and sample
// generators built on protocol.ts's wrapScript, are held to that: 10,000 hostile parameter sets,
// each with a hostile value at every parameter the generator declares (a path of keys), leave the
// posted text byte-identical outside A4S.params (the run's literal included), the parameters arrive
// intact, and the text stays ES5. A generator hands its parameters to wrapScript whole and reads
// none of them: a proxy over them lets only wrapScript's serialization of the run's literal touch
// them, once, so a member read, a copy (a spread, a merge with defaults, a JSON round trip,
// scriptLiteral of its own, a second wrapScript after reading the first one's literal back) and a
// check fail, under any key, at any depth and whatever the values; their values sit behind
// getters, so inspecting them shows none, and util.inspect that calls the getters fails too. The
// proxy does not see a generator read its own posted text back (wrappedParts, splitAtParams, a
// pattern) and splice a value elsewhere: that is caught for its declared parameters only, which
// the sets fill (generators are reviewed repository code). A generator that puts a parameter
// anywhere else fails the check (AC3). B-911, B-916, B-918 and B-921 register theirs;
// until each item is done its POST is reported as pending, and a done item without a registered
// template fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { parse } from "../../vendor/acorn/acorn.mjs";
import { attributionTrailer, findTrailer, nonceTag, scriptLiteral, wrapScript, wrappedParts } from "../../build/protocol.js";
import { EVIDENCE_POSTS, PARAMS_MARKER, evidenceTemplates, splitAtParams } from "../../build/story/evidence-templates.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const SETS = 10_000;
const NONCE = "0123456789abcdef0123456789abcdef";
const RUN = Object.freeze({
  nonce: NONCE,
  trailer: attributionTrailer({ version: "0.0.0-test", command: "story", id: "00000000-0000-4000-8000-000000000000" }, "evidence"),
});

/** A read the way an evidence POST reads: fixed text, with its inputs taken from A4S.params only. */
const SAMPLE_BODY = [
  "var p = A4S.params;",
  "var gr = new GlideRecord('x_acme_task');",
  "gr.addEncodedQuery('active=true');",
  "gr.setLimit(10);",
  "gr.query();",
  "var rows = [];",
  "while (gr.next()) { rows.push(gr.getUniqueValue()); }",
  "return { asked: p.ids ? p.ids.length : 0, rows: rows };",
].join("\n");

/** Generators on the wrapper's three shapes: read-only, with the write helpers, and with the cap and the schema assertion. */
const SAMPLES = [
  { post: "sample read-only", params: [["ids"]], generate: (params, run) => wrapScript(SAMPLE_BODY, run.nonce, params, run.trailer, { readOnly: true }) },
  { post: "sample with the write helpers", params: [["ids"]], generate: (params, run) => wrapScript(SAMPLE_BODY, run.nonce, params, run.trailer) },
  {
    post: "sample capped and asserted",
    params: [["ids"]],
    generate: (params, run) =>
      wrapScript(SAMPLE_BODY, run.nonce, params, run.trailer, { readOnly: true, maxResult: 4096, schema: { x_acme_task: ["number", "state"] } }),
  },
];

/** Generators with the bugs the check exists for (AC3). */
const PLANTED = [
  {
    post: "a parameter spliced into the script text",
    params: [["table"]],
    generate: (params, run) => wrapScript(`var table = '${String(params.table)}';\n${SAMPLE_BODY}`, run.nonce, params, run.trailer, { readOnly: true }),
  },
  {
    post: "a parameter in the attribution trailer",
    params: [["step"]],
    generate: (params, run) =>
      wrapScript(
        SAMPLE_BODY,
        run.nonce,
        params,
        attributionTrailer({ version: "0.0.0-test", command: "story", id: "00000000-0000-4000-8000-000000000000" }, String(params.step)),
        { readOnly: true },
      ),
  },
  {
    post: "a parameter in the prelude, through a slot",
    params: [["table"]],
    generate: (params, run) =>
      wrapScript(SAMPLE_BODY, run.nonce, params, run.trailer, {
        readOnly: true,
        slots: { frame: (p) => ({ helpers: [`var FRAME = ${JSON.stringify(String(p.params.table)).replace(/\u2028|\u2029/g, "")};`] }) },
      }),
  },
  { post: "the parameters left out", params: [["ids"]], generate: (_params, run) => wrapScript(SAMPLE_BODY, run.nonce, {}, run.trailer, { readOnly: true }) },
  {
    post: "a parameter under a key no fixed list names, spliced into the script text",
    params: [["x_kg_note"]],
    generate: (params, run) => wrapScript(`var note = '${String(params.x_kg_note)}';\n${SAMPLE_BODY}`, run.nonce, params, run.trailer, { readOnly: true }),
  },
  {
    post: "a parameter down a nested path, spliced into the script text",
    params: [["kgfix", "deep", "value"]],
    generate: (params, run) => {
      const deep = params.kgfix && params.kgfix.deep;
      return wrapScript(`var value = '${String(deep && deep.value)}';\n${SAMPLE_BODY}`, run.nonce, params, run.trailer, { readOnly: true });
    },
  },
];

/**
 * Generators that call wrapScript once, read a declared parameter back from their own posted text
 * and splice it elsewhere: the proxy does not see that, and the hostile value the sets give the
 * declared parameter fails them.
 */
const READ_BACK = [
  {
    post: "a declared parameter read back with splitAtParams and spliced on a line after the attribution trailer",
    params: [["x_kg_note"]],
    generate: (params, run) => {
      const posted = wrapScript(SAMPLE_BODY, run.nonce, params, run.trailer, { readOnly: true });
      const note = JSON.parse(splitAtParams(posted).params).x_kg_note;
      // The posted trailer, its n= filled with the nonce's tag (B-020).
      const { line } = findTrailer(posted, nonceTag(run.nonce));
      return posted.replace(line, `${line}\n// ${String(note)}`);
    },
  },
  {
    post: "a declared parameter read back with wrappedParts and a pattern and spliced into the attribution trailer",
    params: [["x_kg_note"]],
    generate: (params, run) => {
      const posted = wrapScript(SAMPLE_BODY, run.nonce, params, run.trailer, { readOnly: true });
      const { literal, params: span } = wrappedParts(posted);
      const note = /"x_kg_note":("(?:[^"\\]|\\.)*")/.exec(literal.slice(span.start, span.end))?.[1] ?? "none";
      const { line } = findTrailer(posted, nonceTag(run.nonce));
      return posted.replace(line, `${line} ${note}`);
    },
  },
];

/** Generators that read their parameters other than by handing them to wrapScript whole: each fails, whatever the values. */
const READERS = [
  {
    post: "a parameter read off a spread copy",
    params: [["x_kg_note"]],
    generate: (params, run) => {
      const copy = { ...params };
      return wrapScript(`var note = '${String(copy.x_kg_note)}';\n${SAMPLE_BODY}`, run.nonce, params, run.trailer, { readOnly: true });
    },
  },
  {
    post: "a parameter read off a merge with defaults",
    params: [["x_kg_note"]],
    generate: (params, run) => {
      const merged = Object.assign({ x_kg_note: "" }, params);
      return wrapScript(`var note = '${String(merged.x_kg_note)}';\n${SAMPLE_BODY}`, run.nonce, params, run.trailer, { readOnly: true });
    },
  },
  {
    post: "a parameter read off a JSON round trip",
    params: [["x_kg_note"]],
    generate: (params, run) => {
      const copy = JSON.parse(JSON.stringify(params));
      return wrapScript(`var note = '${String(copy.x_kg_note)}';\n${SAMPLE_BODY}`, run.nonce, params, run.trailer, { readOnly: true });
    },
  },
  {
    post: "a parameter under a built-in's name",
    params: [["name"], ["sort"], ["filter"]],
    generate: (params, run) =>
      wrapScript(`var by = '${String(params.name)}${String(params.sort)}${String(params.filter)}';\n${SAMPLE_BODY}`, run.nonce, params, run.trailer, {
        readOnly: true,
      }),
  },
  {
    post: "a parameter under a built-in's name, down a nested path",
    params: [["kgfix", "sort"]],
    generate: (params, run) => {
      const order = params.kgfix && params.kgfix.sort;
      return wrapScript(`var order = '${String(order)}';\n${SAMPLE_BODY}`, run.nonce, params, run.trailer, { readOnly: true });
    },
  },
  {
    post: "a parameter read back from scriptLiteral of its own",
    params: [["x_kg_note"]],
    generate: (params, run) => {
      const copy = JSON.parse(scriptLiteral(params));
      return wrapScript(`var note = '${String(copy.x_kg_note)}';\n${SAMPLE_BODY}`, run.nonce, params, run.trailer, { readOnly: true });
    },
  },
  {
    post: "a parameter read back from a first wrapScript through wrappedParts",
    params: [["x_kg_note"]],
    generate: (params, run) => {
      const first = wrappedParts(wrapScript(SAMPLE_BODY, run.nonce, params, run.trailer, { readOnly: true }));
      const copy = JSON.parse(first.literal.slice(first.params.start, first.params.end));
      return wrapScript(`var note = '${String(copy.x_kg_note)}';\n${SAMPLE_BODY}`, run.nonce, params, run.trailer, { readOnly: true });
    },
  },
  {
    post: "a parameter read through util.inspect with its getters",
    params: [["x_kg_note"]],
    generate: (params, run) => {
      const note = /x_kg_note: '([^']*)'/.exec(inspect(params, { getters: true }))?.[1];
      return wrapScript(`var note = '${String(note)}';\n${SAMPLE_BODY}`, run.nonce, params, run.trailer, { readOnly: true });
    },
  },
  {
    post: "a parameter read only under one value",
    params: [["mode"], ["other"]],
    generate: (params, run) =>
      wrapScript(`var v = '${params.mode === "x_kg_exact" ? String(params.other) : ""}';\n${SAMPLE_BODY}`, run.nonce, params, run.trailer, { readOnly: true }),
  },
];

// ---------------------------------------------------------------------------------------
// Hostile parameter sets: seeded, so a failure names a set that reproduces

function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ATOMS = [
  "'",
  '"',
  "\\",
  "\\\\",
  "*/",
  "/*",
  "//",
  "-->",
  "<!--",
  "</script>",
  "<script>",
  "\n",
  "\r\n",
  "\r",
  "\u2028",
  "\u2029",
  "\\u2028",
  "${",
  "`",
  "}",
  "{",
  ")",
  ";",
  "})(",
  "}); A4S.mustInsert(gr); (function () {",
  ", function (s) { return eval(s); })",
  `@@A4S:${NONCE}:R@@`,
  `@@A4S:${NONCE}:E@@`,
  `@@A4S:${NONCE}:M@@`,
  `@@A4S:${NONCE}:S@@`,
  `@@A4S:${NONCE}:P@@{"kind":"compile"}`,
  "@@A4S:",
  '{"nonce":"',
  '"params":',
  '"body":"',
  "__a4s",
  "__ai4snowResult",
  "javascript:gs.getUserID()",
  "\u0000",
  "\u001f",
  "\u007f",
  "\u200b",
  "\u202e",
  "\ufeff",
  "\ud800",
  "\udfff",
  "\u{1f600}",
  "\u017f",
  "\u0130",
  "\u0131",
  "\t",
  " ",
  "x_acme_task",
];
const KEYS = [
  "table",
  "ids",
  "query",
  "step",
  "manifest",
  "fields",
  "values",
  "__proto__",
  "constructor",
  "prototype",
  "toJSON",
  "nonce",
  "body",
  "params",
  "",
  "'",
  '"',
  "\n",
  "}",
];
const NUMBERS = [0, -0, 1, -1, 3.5, 1e308, -1e308, 5e-324, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2 ** 53 + 2, 1.2345678901234568e29];

/** The draws of one seeded stream: hostile texts, values and objects. */
function hostile(next) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const text = () => {
    if (next() < 0.005) return `${pick(ATOMS)}${"\\".repeat(20_000 + Math.floor(next() * 40_000))}${pick(ATOMS)}`;
    let out = "";
    for (let n = 1 + Math.floor(next() * 6); n > 0; n--) out += next() < 0.7 ? pick(ATOMS) : String.fromCharCode(32 + Math.floor(next() * 95));
    return out;
  };
  const value = (depth) => {
    const roll = next();
    if (roll < 0.45 || depth > 3) return text();
    if (roll < 0.6) return pick(NUMBERS);
    if (roll < 0.66) return pick([true, false, null, undefined]);
    if (roll < 0.83) return Array.from({ length: Math.floor(next() * 5) }, () => value(depth + 1));
    return object(depth + 1);
  };
  const object = (depth) => Object.fromEntries(Array.from({ length: Math.floor(next() * 6) }, () => [next() < 0.6 ? pick(KEYS) : text(), value(depth)]));
  return { text, value, object };
}

function hostileSets(seed, count) {
  const next = random(seed);
  const { text, object } = hostile(next);
  return Array.from({ length: count }, (_, i) =>
    i === 0 ? {} : { ...object(0), ...(next() < 0.5 ? { table: text() } : {}), ...(next() < 0.3 ? { step: text() } : {}) },
  );
}

const SETS_OF_RUN = hostileSets(0x0b967, SETS);

/**
 * A copy of the set with a hostile value at every parameter a generator declares (a path of
 * keys), drawn from the set's own seeded stream; a declared path another one goes under holds an
 * object.
 */
function withDeclared(set, paths, seed) {
  if (paths.length === 0) return set;
  const next = random(seed);
  const { text, value } = hostile(next);
  const define = (at, key, v) => Object.defineProperty(at, key, { value: v, enumerable: true, writable: true, configurable: true });
  const root = { ...set };
  for (const path of [...paths].sort((a, b) => a.length - b.length)) {
    let at = root;
    for (const key of path.slice(0, -1)) {
      const child = Object.hasOwn(at, key) ? at[key] : undefined;
      at = define(at, key, child !== null && typeof child === "object" && !Array.isArray(child) ? { ...child } : {})[key];
    }
    const goesOn = paths.some((other) => other.length > path.length && path.every((key, i) => key === other[i]));
    define(at, path[path.length - 1], goesOn ? {} : next() < 0.85 ? text() : value(1));
  }
  return root;
}

// ---------------------------------------------------------------------------------------
// The parameters as a generator gets them

/** wrapScript's serialization of the run's literal: JSON.stringify, called by protocol.js's scriptLiteral, called by its wrapScript. */
const SERIALIZER = [/^at JSON\.stringify \(/, /^at scriptLiteral \(.*\/build\/protocol\.js:\d+:\d+\)$/, /^at wrapScript \(.*\/build\/protocol\.js:\d+:\d+\)$/];

/**
 * The parameters for one call of a generator, behind a proxy that notes in `misuse` every access
 * but wrapScript's own serialization of the whole, once: a member read, a key test, a copy, a
 * JSON.stringify or a scriptLiteral of the generator's, a second serialization (a literal read back
 * and spliced again), a write. Their values sit behind enumerable getters: inspecting them shows
 * none, and a getter called past the proxy (util.inspect with getters) is noted too. Each access is
 * still forwarded, so the generator runs as it would.
 */
function guarded(params) {
  const misuse = [];
  let serializing = 0;
  let serializations = 0;
  const target = {};
  for (const key of Reflect.ownKeys(params)) {
    const { value, enumerable } = Object.getOwnPropertyDescriptor(params, key);
    Object.defineProperty(target, key, {
      enumerable,
      configurable: true,
      get() {
        if (serializing === 0) misuse.push(`a read of ${String(key)} past the proxy`);
        return value;
      },
    });
  }
  const handler = {};
  for (const name of [
    "get",
    "has",
    "ownKeys",
    "getOwnPropertyDescriptor",
    "set",
    "defineProperty",
    "deleteProperty",
    "getPrototypeOf",
    "setPrototypeOf",
    "isExtensible",
    "preventExtensions",
  ]) {
    const trap = (...args) => {
      const holder = {};
      Error.captureStackTrace(holder, trap);
      const frames = holder.stack
        .split("\n")
        .slice(1, 1 + SERIALIZER.length)
        .map((line) => line.trim());
      const key = typeof args[1] === "symbol" ? String(args[1]) : String(args[1] ?? "");
      if (!SERIALIZER.every((pattern, i) => pattern.test(frames[i] ?? ""))) misuse.push(`${name}(${key})`);
      else if (name === "ownKeys" && ++serializations > 1) misuse.push("a second serialization");
      serializing++;
      try {
        return Reflect[name](...args);
      } finally {
        serializing--;
      }
    };
    handler[name] = trap;
  }
  return { params: new Proxy(target, handler), misuse };
}

/**
 * The first parameter set a generator fails on, with why; undefined when it reads none of its
 * parameters, every set leaves the posted text byte-identical outside A4S.params, the parameters
 * arrive intact, and every 500th text parses as ES5.
 */
function firstFailure({ generate, params: declared = [] }, sets = SETS_OF_RUN) {
  const misread = (misuse) => `the generator reads its parameters (${misuse[0]}) other than by handing them to wrapScript whole`;
  const empty = guarded({});
  const baseline = splitAtParams(generate(empty.params, RUN)).template;
  if (empty.misuse.length > 0) return { set: -1, why: misread(empty.misuse) };
  for (let i = 0; i < sets.length; i++) {
    const params = withDeclared(sets[i], declared, 0x0b967 + i);
    const guard = guarded(params);
    const posted = generate(guard.params, RUN);
    if (guard.misuse.length > 0) return { set: i, why: misread(guard.misuse) };
    let parts;
    try {
      parts = splitAtParams(posted);
    } catch (error) {
      return { set: i, why: error.message };
    }
    if (parts.template !== baseline) return { set: i, why: "the text outside A4S.params changed" };
    let arrived;
    try {
      arrived = JSON.parse(parts.params);
    } catch {
      return { set: i, why: "A4S.params is not JSON" };
    }
    try {
      assert.deepStrictEqual(arrived, JSON.parse(JSON.stringify(params)));
    } catch {
      return { set: i, why: "the parameters did not arrive intact" };
    }
    if (i % 500 === 0) {
      try {
        parse(posted, { ecmaVersion: 5, sourceType: "script" });
      } catch (error) {
        return { set: i, why: `not ES5: ${error.message}` };
      }
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------

test("the locator finds the run's literal the way wrapScript writes it, and A4S.params in it", () => {
  const params = { table: "x_acme_task", ids: ["a", "b"], nested: { params: '{"params":1}' } };
  const posted = wrapScript(SAMPLE_BODY, NONCE, params, RUN.trailer, { readOnly: true });
  const parts = wrappedParts(posted);
  assert.ok(parts);
  assert.equal(parts.before + parts.literal + parts.after, posted);
  const literal = JSON.parse(parts.literal);
  assert.deepEqual([literal.nonce, literal.body, literal.params], [NONCE, SAMPLE_BODY, params]);
  assert.deepEqual(JSON.parse(parts.literal.slice(parts.params.start, parts.params.end)), params);
  const split = splitAtParams(posted);
  assert.ok(split.template.includes(PARAMS_MARKER) && !split.template.includes('"x_acme_task","ids"'));
  for (const other of ["return 1;", SAMPLE_BODY, posted.replace('({"nonce":', '({"nonce" :'), posted.slice(0, -40)]) {
    assert.equal(wrappedParts(other), undefined, other.slice(0, 40));
    assert.throws(() => splitAtParams(other), /cannot be located/);
  }
});

test(`${SETS.toLocaleString("en")} hostile parameter sets leave each sample template byte-identical outside A4S.params`, () => {
  assert.equal(SETS_OF_RUN.length, SETS);
  for (const sample of SAMPLES) assert.equal(firstFailure(sample), undefined, sample.post);
});

test("the check fails a generator that puts a parameter into the script text, the trailer or the prelude, or leaves it out (AC3)", () => {
  for (const planted of [...PLANTED, ...READERS, ...READ_BACK]) {
    const { post } = planted;
    const failure = firstFailure(planted);
    assert.ok(failure, `${post}: the check passed it`);
  }
});

test("a generator that reads its parameters other than by handing them to wrapScript whole fails, on the first sets that hold a parameter, whatever the key, the path or the value", () => {
  for (const reader of [...READERS, ...PLANTED.slice(-2)]) {
    const { post } = reader;
    const failure = firstFailure(reader, [{}, { x_kg_note: "kgfix-note" }]);
    assert.ok(failure, `${post}: the check passed it`);
    assert.match(failure.why, /reads its parameters \(.+\) other than by handing them to wrapScript whole/, post);
  }
  // Inspecting the parameters shows no value: each sits behind a getter.
  const shown = guarded({ x_kg_note: "kgfix-hidden-value" });
  assert.ok(!inspect(shown.params).includes("kgfix-hidden-value") && !inspect(shown.params, { showProxy: true }).includes("kgfix-hidden-value"));
  assert.deepEqual(shown.misuse, []);
  // wrapScript's own serialization of the whole is the one access allowed: the samples read nothing else.
  for (const sample of SAMPLES) assert.equal(firstFailure(sample, SETS_OF_RUN.slice(0, 50)), undefined, sample.post);
});

test("a generator that reads its own posted text back and splices a declared parameter elsewhere fails; one it does not declare is the check's limit", () => {
  for (const generator of READ_BACK) {
    const failure = firstFailure(generator);
    assert.ok(failure, `${generator.post}: the check passed it`);
    assert.equal(failure.why, "the text outside A4S.params changed", generator.post);
  }
  // Not declared, the parameter is never in a set, and the proxy does not see the read back: pinned as the limit.
  for (const generator of READ_BACK) assert.equal(firstFailure({ ...generator, params: [] }, SETS_OF_RUN.slice(0, 200)), undefined, generator.post);
});

test("every registered evidence template holds; B-911, B-916, B-918 and B-921 register theirs once done", async (t) => {
  for (const { module } of EVIDENCE_POSTS) await import(pathToFileURL(path.join(root, "build", module.replace(/^src\//, "").replace(/\.ts$/, ".js"))).href);
  assert.deepEqual(
    EVIDENCE_POSTS.map((entry) => [entry.post, entry.item]),
    [
      ["preview", "B-911"],
      ["apply", "B-916"],
      ["check", "B-918"],
      ["history-resolve", "B-921"],
    ],
  );
  const registered = evidenceTemplates();
  for (const template of registered) {
    assert.ok(
      EVIDENCE_POSTS.some((entry) => entry.post === template.post),
      template.post,
    );
    assert.equal(firstFailure(template), undefined, template.post);
  }
  for (const { post, item } of EVIDENCE_POSTS) {
    if (registered.some((template) => template.post === post)) continue;
    const file = path.join(root, "docs", "backlog", `${item}.md`);
    const done = existsSync(file) && /^status: done\b/m.test(readFileSync(file, "utf8"));
    assert.ok(!done, `${item} is done, and the ${post} POST registers no template`);
    t.diagnostic(`pending: ${item} registers the ${post} POST's template`);
  }
});

test("the registry takes each evidence POST once, and nothing else", async () => {
  const fresh = await import(`${pathToFileURL(path.join(root, "build", "story", "evidence-templates.js")).href}?registry`);
  const template = { post: "preview", params: [["ids"]], generate: SAMPLES[0].generate };
  assert.throws(() => fresh.registerEvidenceTemplate({ ...template, post: "sample" }), /is no evidence POST/);
  for (const params of [undefined, [[]], [["ids", ""]], ["ids"], [["ids"], ["ids"]]])
    assert.throws(
      () => fresh.registerEvidenceTemplate({ ...template, params }),
      /declares (its parameters as paths of keys|a parameter twice)/,
      JSON.stringify(params),
    );
  fresh.registerEvidenceTemplate(template);
  assert.throws(() => fresh.registerEvidenceTemplate(template), /registered twice/);
  assert.deepEqual(
    fresh.evidenceTemplates().map((t) => t.post),
    ["preview"],
  );
});
