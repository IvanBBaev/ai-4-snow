// FIX-159, folding FIX-NEW-java-top-packages: one set of the ways a script reaches Java
// (src/analyzer/java-roots.ts), which the code's lists read. The data files name that set; each way is
// EXEC-JAVA on both paths, in a read and in a write, with --raw too, and no flag but its own allow
// lowers it; a member's getClass, through which a Java object hands out its class, is too. The
// names are fictional where they are not Java's (OD-64).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JAVA_PACKAGES, JAVA_ROOTS } from "../../build/analyzer/java-roots.js";
import { isNamespaceName } from "../../build/analyzer/rules/never.js";
import { reachesDefiner } from "../../build/analyzer/rules/query-script.js";
import { RULE_CATALOG, judgeScript } from "../../build/analyzer/verdict.js";
import { NEVER_LIST, NEVER_RULES } from "../../build/never/index.js";

const data = (file) => JSON.parse(readFileSync(new URL(`../../src/analyzer/data/${file}`, import.meta.url), "utf8"));
const RHINO = "for each (var kgfixN in [1]) {}\n";

test("the catalogue's EXEC-JAVA globals are the one set, the packages as prefixes, the names past the first four unverified", () => {
  const java = data("glide-api.json").globals.filter((entry) => entry.rule === "EXEC-JAVA");
  assert.deepEqual(java.map((entry) => entry.name).sort(), [...JAVA_ROOTS].sort());
  for (const entry of java) assert.equal(entry.prefix === true, JAVA_PACKAGES.includes(entry.name), entry.name);
  const verified = java.filter((entry) => entry.verified).map((entry) => entry.name);
  assert.deepEqual(verified.sort(), ["JavaImporter", "Packages", "java", "javax"]);
});

test("the server globals know the one set, and no other Java name", () => {
  const groups = data("server-globals.json").groups.filter((group) => group.id === "rhino" || group.id === "rhino-java");
  const names = groups.flatMap((group) => group.names).filter((name) => name !== "global");
  assert.deepEqual(names.sort(), [...JAVA_ROOTS].sort());
  assert.equal(groups.find((group) => group.id === "rhino-java").verified, false);
});

test("the class-word rule takes each for a namespace's root, a query's script for code the analyzer does not read, a frame refuses each", () => {
  const frame = { id: "x-acme-frame", neverVersion: NEVER_LIST.version };
  for (const name of JAVA_ROOTS) {
    assert.ok(isNamespaceName(`${name}.kgfix`), name);
    assert.ok(reachesDefiner(name), name);
    const framed = judgeScript(`var kgfixValue = ${name};\nreturn kgfixValue;`, {
      flags: { write: false, allow: [], force: false, allowProtected: false },
      context: { protected: false, frame },
    });
    assert.ok(
      framed.findings.some((f) => f.rule === "FRAME-READ-STRICT" && f.action === "block" && f.message.includes("reaches Java")),
      name,
    );
  }
});

const WRITE = "\nvar kgfixRecord = new GlideRecord('x_kg_t');\nif (kgfixRecord.get('x_kg_id')) {\n  kgfixRecord.x_kg_stage = 2;\n  kgfixRecord.update();\n}";
const FORMS = [
  ...JAVA_PACKAGES.map((name) => [`a class under ${name}`, `var kgfixTool = new ${name}.acme.kgfix.KgfixTool();`]),
  ["getClass", "var kgfixType = getClass(gs);"],
  ["JavaImporter", "var kgfixImports = new JavaImporter(kgfixPackage);"],
  ["JavaAdapter", "var kgfixAdapter = new JavaAdapter(kgfixInterface, {});"],
  ["importClass", "importClass(kgfixClass);"],
  ["importPackage", "importPackage(kgfixPackage);"],
  ["a member's getClass, then its class loader", "gs.getClass().getClassLoader().loadClass(kgfixClassName);"],
  ["a member's getClass, then a method run", "gs.getClass().getMethod('kgfix').invoke(gs);"],
  ["a member's getClass, then an object made", "gs.getClass().newInstance();"],
  ["a member's getClass, then a field", "gs.getClass().getField('kgfix').get(null);"],
  ["a record's getClass by a literal key", "var kgfixRec = new GlideRecord('x_kg_t');\nkgfixRec['getClass']().getMethod('kgfix');"],
];
for (const [name, code] of FORMS) {
  test(`Java by ${name} is EXEC-JAVA on both paths, in a read and a write, --raw too, and no other flag lowers it`, () => {
    for (const text of [code, `${code}${WRITE}`].flatMap((script) => [script, RHINO + script])) {
      for (const raw of [false, true]) {
        const at = `${JSON.stringify({ raw })}\n${text}`;
        const judge = (flags, context = { protected: false }) =>
          judgeScript(text, {
            flags: { write: false, allow: [], force: false, allowProtected: false, ...flags },
            context,
            all: true,
            ...(raw ? { raw: true } : {}),
          });
        const found = judge({});
        assert.ok(
          found.findings.some((f) => f.rule === "EXEC-JAVA" && f.action === "block"),
          at,
        );
        const others = [...new Set(found.findings.map((f) => f.rule))].filter(
          (rule) => rule !== "EXEC-JAVA" && RULE_CATALOG.get(rule)?.tier === "X" && !NEVER_RULES.has(rule),
        );
        const forced = judge({ write: true, force: true, allowHeavy: true, allow: [...new Set([...others, "WRITE-UNRESOLVED-TABLE"])], reason: "approved" });
        assert.equal(forced.decision, "block", at);
        assert.ok(
          forced.findings.some((f) => f.rule === "EXEC-JAVA" && f.action === "block"),
          at,
        );
        const guarded = judge({ write: true, allow: [...others, "EXEC-JAVA"], allowProtected: true, reason: "approved" }, { protected: true });
        assert.ok(["protected", "block"].includes(guarded.decision), at);
      }
    }
  });
}

test("a member's getClass taken by destructuring is EXEC-JAVA, parsed", () => {
  const verdict = judgeScript("var { getClass: kgfixGet } = gs;\nkgfixGet.call(gs);", {
    flags: { write: false, allow: [], force: false, allowProtected: false },
    context: { protected: false },
    all: true,
  });
  assert.ok(verdict.findings.some((f) => f.rule === "EXEC-JAVA" && f.action === "block"));
});

test("a declared variable of a Java root's name, and the words in a string, are no Java", () => {
  for (const script of ["var org = { name: 'kgfix' };\ngs.info(org.name);", "var net = 1;\ngs.info(net + 1);", "gs.info('see org.kgfix and com.kgfix');"]) {
    const verdict = judgeScript(script, { flags: { write: false, allow: [], force: false, allowProtected: false }, context: { protected: false }, all: true });
    assert.ok(!verdict.findings.some((f) => f.rule === "EXEC-JAVA"), script);
  }
});
