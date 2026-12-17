// B-512 (OD-60 I4-U14 and I4-Q34; OD-29 F4; OD-14, OD-15): the claims register's `never` rows
// (C-24, the retired words) and `required` rows (C-22) hold in every place, the descriptions open
// with "ServiceNow", "successor" concerns only the predecessor or development work, and every
// status text names an open item or decision. B-521 folds this test into test/doc-claims.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RECIPE_AGENTS } from "../build/agent-recipe.js";
import { loadItems } from "../scripts/backlog.mjs";
import { runCli, testEnv } from "./support/cli.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts) => readFileSync(path.join(root, ...parts), "utf8");

/** Every command, for its `--help`. */
const COMMANDS = [
  "run",
  "check",
  "probe",
  "instances",
  "add",
  "class",
  "use",
  "migrate",
  "doctor",
  "history",
  "guide",
  "agent",
  "discover",
  "kb",
  "story",
  "approval-key",
  "scratch",
];

const items = loadItems(root);
/** The status of an item's or a decision's status file; "B-409a" is a part of B-409. */
const statusOf = (id) => (items.get(id) ?? items.get(id.replace(/[a-z]$/, "")))?.status;
/** For the status lint: open while its status file is neither done, decided nor parked; no file is not open. */
function isOpen(id) {
  const status = statusOf(id);
  return status !== undefined && !/^(?:done|decided)\b/.test(status) && !status.startsWith("parked");
}
/** For a never row's "Until": done only when the status file says done; an open, parked or missing item is not (fail closed). */
const doneBy = (status) => (id) => /^done\b/.test(status(id) ?? "");
const isDone = doneBy(statusOf);

/** Text as a reader sees it: no code-span backticks or emphasis, one space for each run of white space. */
const prose = (text) => text.replace(/[`*]/g, "").replace(/\s+/g, " ");
/** Every string of a JSON value (keys excluded). */
const strings = (value) =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(strings)
      : value && typeof value === "object"
        ? Object.values(value).flatMap(strings)
        : [];
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A phrase as whole words, in any case and across white space; a plural `s` too. */
const phraseRe = (phrase) => new RegExp(`(?<![\\w-])${escape(phrase).replace(/\s+/g, "\\s+")}s?(?![\\w-])`, "gi");

// ---------------------------------------------------------------------------------------------
// The register

const codeSpans = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1]);

/** The `| C-nn… |` rows of one `## ` section of docs/claims.md, as trimmed cells. */
function tableRows(text, heading) {
  const section = text.split(/^## /m).find((part) => part.startsWith(heading));
  assert.ok(section, `docs/claims.md has a section "${heading}"`);
  return section
    .split("\n")
    .filter((line) => /^\| C-\d+/.test(line))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
}

function readRegister() {
  const text = read("docs", "claims.md");
  return {
    never: tableRows(text, "Never").map(([id, phrases, except, until]) => ({
      id,
      phrases: codeSpans(phrases),
      except: codeSpans(except),
      until: until.match(/\b(?:B|FIX|OD)-\d+[a-z]?\b/g) ?? [],
    })),
    required: tableRows(text, "Required").map(([id, wording, places]) => ({ id, text: wording, places })),
  };
}

const register = readRegister();

// ---------------------------------------------------------------------------------------------
// The places

const env = testEnv();
const cliText = async (argv) => {
  const { exit, stdout } = await runCli(argv, { env });
  assert.equal(exit, 0, argv.join(" "));
  return stdout;
};
/** `--help` of the CLI and of every command; a command the CLI's help names is in COMMANDS. */
async function helpText() {
  const [main, ...commands] = await Promise.all([["--help"], ...COMMANDS.map((command) => [command, "--help"])].map(cliText));
  for (const [, name] of main.matchAll(/^ {2}ai-4-snow ([a-z][a-z-]*)/gm)) assert.ok(COMMANDS.includes(name), `${name} is in COMMANDS`);
  return [main, ...commands].join("\n");
}

/** The places of the never rows (docs/claims.md): name → text. */
let claimPlacesOnce;
const claimPlaces = () => (claimPlacesOnce ??= readClaimPlaces());
async function readClaimPlaces() {
  const recipes = await Promise.all(RECIPE_AGENTS.map(async (agent) => strings(JSON.parse(await cliText(["agent", "recipe", agent]))).join("\n\n")));
  const schemas = readdirSync(path.join(root, "schemas")).filter((name) => name.endsWith(".json"));
  return {
    README: read("README.md"),
    "package.json": JSON.parse(read("package.json")).description,
    "--help": await helpText(),
    SKILL: read("skills", "ai-4-snow", "SKILL.md"),
    "SECURITY.md": read("SECURITY.md"),
    "docs/agents.md": read("docs", "agents.md"),
    "docs/threat-model.md": read("docs", "threat-model.md"),
    recipes: recipes.join("\n\n"),
    schemas: schemas.map((name) => strings(JSON.parse(read("schemas", name))).join("\n\n")).join("\n\n"),
  };
}

/** Markdown files under docs/, without the role reviews, the archive and the decisions log, whose entries are final and record the status of their date. */
function docsFiles(dir = "docs") {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return rel === "docs/reviews" || rel === "docs/archive" ? [] : docsFiles(rel);
    return rel.endsWith(".md") && rel !== "docs/DECISIONS.md" ? [rel] : [];
  });
}

/** The places of the status lint: name → text. */
async function statusPlaces() {
  return {
    "README.md": read("README.md"),
    "SECURITY.md": read("SECURITY.md"),
    "skills/ai-4-snow/SKILL.md": read("skills", "ai-4-snow", "SKILL.md"),
    "--help": await helpText(),
    ...Object.fromEntries(docsFiles().map((file) => [file, read(file)])),
  };
}

// ---------------------------------------------------------------------------------------------
// The checks: each returns its findings, so a planted case can show that it fails.

/** C-24: a never phrase outside its exceptions; a row with "Until" items holds until every one of them is done. */
function neverFindings(places, rows, done) {
  const found = [];
  for (const row of rows) {
    if (row.until.length && row.until.every(done)) continue;
    for (const [place, text] of Object.entries(places)) {
      const plain = prose(text);
      const allowed = row.except.flatMap((phrase) => [...plain.matchAll(phraseRe(phrase))].map((m) => [m.index, m.index + m[0].length]));
      for (const phrase of row.phrases) {
        for (const m of plain.matchAll(phraseRe(phrase))) {
          if (allowed.some(([start, end]) => start <= m.index && m.index + m[0].length <= end)) continue;
          found.push(`${row.id} "${phrase}" in ${place}: …${plain.slice(Math.max(0, m.index - 50), m.index + m[0].length + 50)}…`);
        }
      }
    }
  }
  return found;
}

/** README's text before its first `## ` heading. */
const firstScreen = (readme) => readme.split(/^## /m)[0];
/** README's first paragraph after the title. */
const opening = (readme) =>
  prose(
    firstScreen(readme)
      .replace(/^# .*\n/, "")
      .trim()
      .split(/\n\s*\n/)[0],
  ).trim();
const firstSentence = (text) => text.split(/(?<=[.!?])\s+(?=[A-Z])/)[0];
const skillDescription = (skill) => /^---\n[\s\S]*?^description: (.*)$/m.exec(skill)?.[1] ?? "";

/** C-22 in each of its places: the register names them by these words. */
function requiredFindings(rows, { readme, npm, security }) {
  const where = { README: ["README's first screen", firstScreen(readme)], npm: ["the npm description", npm], "SECURITY.md": ["SECURITY.md", security] };
  const found = [];
  for (const row of rows) {
    const places = Object.entries(where).filter(([word]) => row.places.includes(word));
    assert.ok(places.length, `${row.id} names its places`);
    for (const [, [place, text]] of places) if (!phraseRe(row.text).test(prose(text))) found.push(`${row.id} is missing from ${place}`);
  }
  return found;
}

/** The descriptions open with "ServiceNow" or "For ServiceNow"; the npm one and README's opening line say "human-controlled". */
function descriptionFindings({ readme, npm, skill }) {
  const found = [];
  const descriptions = {
    "the npm description": prose(npm).trim(),
    "README's opening line": opening(readme),
    "the SKILL's description": skillDescription(skill),
  };
  for (const [name, text] of Object.entries(descriptions))
    if (!/^(?:[Ff]or )?ServiceNow\b/.test(text)) found.push(`${name} starts otherwise: ${text.slice(0, 60)}`);
  for (const [name, text] of [
    ["the npm description", descriptions["the npm description"]],
    ["README's opening line", firstSentence(descriptions["README's opening line"])],
  ]) {
    if (!/\bhuman-controlled\b/i.test(text)) found.push(`${name} does not say "human-controlled"`);
  }
  return found;
}

/** "Successor" only in a sentence that names the predecessor or a backlog item (development work); a blank line ends a sentence too. */
function successorFindings(places) {
  const found = [];
  for (const [place, text] of Object.entries(places)) {
    for (const paragraph of text.split(/\n\s*\n/)) {
      for (const [sentence] of prose(paragraph).matchAll(/[^.!?]*\bsuccessors?\b[^.!?]*/gi)) {
        if (!/predecessor|servicenow-mcp-ai/i.test(sentence) && !/\b(?:B|FIX)-\d+/.test(sentence)) found.push(`"successor" in ${place}: ${sentence.trim()}`);
      }
    }
  }
  return found;
}

/** A phrase in quotation marks is a mention, not a status; after "while", "until", "unless", "if" or "as long as" it is a condition. */
const quoted = (text, start, end) => /^["“]$/.test(text.slice(Math.max(0, start - 1), start)) && /^["”]/.test(text.slice(end, end + 1));
const conditional = (text, start) => /\b(?:while|until|unless|if|as long as)\s*$/i.test(text.slice(Math.max(0, start - 20), start));

/**
 * Every "planned (…)", "not implemented yet (…)" or "coming (…)" names open items; every "OD-nn is open" (also "OD-nn (…) stays
 * open", "remains still open") or "an open owner decision (OD-nn)" an open decision.
 */
function statusFindings(places, open) {
  const found = [];
  for (const [place, text] of Object.entries(places)) {
    const plain = prose(text);
    for (const m of plain.matchAll(/\b(?:planned|not implemented yet|coming)\s*\(([^)]*)\)/gi)) {
      if (quoted(plain, m.index, m.index + m[0].length)) continue;
      for (const id of m[1].match(/\b(?:B|FIX)-\d+[a-z]?\b/g) ?? []) if (!open(id)) found.push(`${place}: "${m[0]}" names ${id}, which is not open`);
    }
    for (const m of plain.matchAll(
      /\b(OD-\d+)(?:\s*\([^)]*\))?\s+(?:is|stays|remains)\s+(?:still\s+)?open\b|\bopen\s+(?:owner\s+)?decision\s*\((OD-\d+)\)/gi,
    )) {
      const id = m[1] ?? m[2];
      if (!quoted(plain, m.index, m.index + m[0].length) && !conditional(plain, m.index) && !open(id)) found.push(`${place}: "${m[0]}", but ${id} is decided`);
    }
  }
  return found;
}

// ---------------------------------------------------------------------------------------------

const sources = () => ({
  readme: read("README.md"),
  npm: JSON.parse(read("package.json")).description,
  security: read("SECURITY.md"),
  skill: read("skills", "ai-4-snow", "SKILL.md"),
});

test("docs/claims.md starts with C-24's never rows and C-22's required text", () => {
  assert.deepEqual(
    register.never.map((row) => row.id),
    ["C-24a", "C-24b", "C-24c", "C-24d", "C-24e", "C-24f", "C-24g", "C-24h"],
  );
  for (const row of register.never) {
    assert.ok(row.phrases.length, `${row.id} has phrases`);
    for (const id of row.until) assert.ok(statusOf(id), `${row.id} waits for ${id}, which has a status file`);
  }
  assert.deepEqual(register.required, [
    {
      id: "C-22",
      text: "Not affiliated with or endorsed by ServiceNow, Inc.; ServiceNow is a trademark of ServiceNow, Inc.",
      places: "README's first screen (its text before the first `## ` heading), the npm description, SECURITY.md",
    },
  ]);
});

test("no retired word stands in any place; C-22, the descriptions and every 'successor' are as the register says", async () => {
  const places = await claimPlaces();
  assert.deepEqual(neverFindings(places, register.never, isDone), []);
  assert.deepEqual(requiredFindings(register.required, sources()), []);
  assert.deepEqual(descriptionFindings(sources()), []);
  assert.deepEqual(successorFindings(places), []);
});

test("each never row fails in each place it is planted in, and passes inside its exceptions", async () => {
  const places = await claimPlaces();
  for (const row of register.never) {
    for (const phrase of row.phrases) {
      for (const [place, text] of Object.entries(places)) {
        const found = neverFindings({ [place]: `${text}\nIt is ${phrase} here.\n` }, [row], () => false);
        assert.ok(
          found.some((line) => line.startsWith(`${row.id} "${phrase}" in ${place}:`)),
          `${row.id} "${phrase}" planted in ${place}`,
        );
      }
    }
    for (const phrase of row.except)
      assert.deepEqual(
        neverFindings({ README: `It is ${phrase} here.` }, [row], () => false),
        [],
        `${row.id} inside "${phrase}"`,
      );
  }
});

test('"governed" fails until B-913 and B-914 are both done: an open, parked or missing item keeps it retired', () => {
  const row = register.never.find((r) => r.phrases.includes("governed"));
  assert.deepEqual(row.until, ["B-913", "B-914"]);
  const text = { README: "Governed ServiceNow development for AI coding agents." };
  const done = (statuses) => doneBy((id) => statuses[id]);
  for (const [name, statuses] of Object.entries({
    "B-913 open": { "B-913": "todo", "B-914": "done 0000000" },
    "B-914 waits for the owner": { "B-913": "done 0000000", "B-914": "blocked-owner" },
    "B-913 parked": { "B-913": "parked (OD-99)", "B-914": "done 0000000" },
    "B-914 without a status file": { "B-913": "done 0000000" },
  })) {
    assert.equal(neverFindings(text, [row], done(statuses)).length, 1, name);
  }
  assert.deepEqual(neverFindings(text, [row], done({ "B-913": "done 0000000", "B-914": "done 1111111" })), []);
});

test("a description that starts otherwise, an opening line or npm description without 'human-controlled', or C-22 missing from a place fails", () => {
  const base = sources();
  const c22 = phraseRe(register.required[0].text);
  const planted = {
    "the npm description starts otherwise": { ...base, npm: `Access for AI agents: ${base.npm}` },
    "README's opening line starts otherwise": { ...base, readme: base.readme.replace(/^(# .*\n+)/, "$1The ") },
    "the SKILL's description starts otherwise": { ...base, skill: base.skill.replace(/^description: /m, "description: Work on ") },
    'the npm description without "human-controlled"': { ...base, npm: base.npm.replaceAll("human-controlled", "supervised") },
    'README\'s opening line without "human-controlled"': { ...base, readme: base.readme.replace("human-controlled", "supervised") },
    "C-22 missing from README's first screen": { ...base, readme: base.readme.replace(c22, "") },
    "C-22 missing from the npm description": { ...base, npm: base.npm.replace(c22, "") },
    "C-22 missing from SECURITY.md": { ...base, security: base.security.replace(c22, "") },
  };
  for (const [name, texts] of Object.entries(planted)) {
    assert.equal([...descriptionFindings(texts), ...requiredFindings(register.required, texts)].length, 1, name);
  }
});

test("a 'successor' sentence that does not concern the predecessor or development work fails in every place", async () => {
  const places = await claimPlaces();
  for (const [place, text] of Object.entries(places)) {
    const found = successorFindings({ [place]: `${text}\n\nai-4-snow is the successor of every MCP server.\n` });
    assert.equal(found.length, 1, place);
    assert.ok(found[0].startsWith(`"successor" in ${place}:`), found[0]);
  }
  assert.equal(successorFindings({ README: "ai-4-snow is the successor of every MCP server (OD-29)." }).length, 1, "a decision is not development work");
  assert.deepEqual(successorFindings({ README: "ai-4-snow is its predecessor's successor. B-428 is the successor of B-409's PDI part." }), []);
});

test("the status lint passes on the tree and fails on 'planned (B-216)', done, and on 'OD-14 is open'", async () => {
  const places = await statusPlaces();
  assert.ok(places["docs/threat-model.md"] && places["docs/BACKLOG.md"] && !places["docs/DECISIONS.md"]);
  assert.ok(!Object.keys(places).some((file) => file.startsWith("docs/reviews/")));
  assert.deepEqual(statusFindings(places, isOpen), []);
  for (const planted of [
    "Secret redaction is planned (B-216).",
    "It is not implemented yet (B-216).",
    "Code is coming (B-216, B-616).",
    "The agent list: OD-14 is open.",
    "OD-14 (the supported agents) is open.",
    "OD-14 remains still open.",
    "The agent list is an open owner decision (OD-14).",
  ]) {
    for (const place of ["README.md", "SECURITY.md", "docs/threat-model.md", "docs/agents.md", "skills/ai-4-snow/SKILL.md", "--help"]) {
      assert.equal(statusFindings({ [place]: `${places[place]}\n${planted}\n` }, isOpen).length, 1, `${planted} in ${place}`);
    }
  }
  assert.equal(statusFindings({ README: "Instance analysis is planned (B-704)." }, isOpen).length, 1, "a parked item is not open");
  assert.equal(statusFindings({ README: "Instance analysis is planned (B-99999)." }, isOpen).length, 1, "an unknown item is not open");
  assert.deepEqual(
    statusFindings(
      {
        README:
          'The lint fails on "planned (B-216)" and on "OD-14 is open". Code is coming (B-616, B-618); MFA is planned (OD-05, B-224); OD-02 (IP / employer clearance) is open. No tarball is built while OD-14 is open.',
      },
      isOpen,
    ),
    [],
  );
});

test("FIX-213: SECURITY.md's masking limit, that a value with no shape of its own still shows, names the guide's hard rule on secrets", () => {
  const security = read("SECURITY.md").replace(/\s+/g, " ");
  const limits = security.indexOf("## What it does not protect against");
  const shapes = security.indexOf("- **Secrets in unusual shapes.**", limits);
  const limit = security.slice(shapes, security.indexOf(" - **", shapes + 1));
  assert.ok(limits > 0 && shapes > limits, "the limit stands under What it does not protect against");
  assert.ok(
    limit.includes(
      "which has no shape to be found by. So the guide's hard rule on secrets (`skills/ai-4-snow/SKILL.md`, FIX-213) says that a reason, a " +
        "ticket and a suppression's reason never hold a secret, a token or a password and that a ticket is named by its number",
    ),
    "the limit names the rule",
  );
  const trailer = security.indexOf(
    "is of one case, still show, so the guide's hard rule on secrets says that a reason and a ticket never hold a secret, a token or a " +
      "password and that a ticket is named by its number (FIX-213)",
  );
  assert.ok(trailer > 0 && trailer < limits, "the trailer's paragraph names it where it says what still shows");
});
