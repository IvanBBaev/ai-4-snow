// B-976 (OD-57 I4-U18): the S tasks have one registry, eval/tasks/registry.json. Every task id in eval/tasks/ begins
// with an adopted family letter and is unique; a defined entry has its task file with a pass agent and failing agents,
// an undefined one has none; no task file is an S task the registry lacks; and eval/ names the code stage CODE-1 only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { EVAL_ROOT } from "../../eval/harness.mjs";
import { REGISTRY, loadTasks } from "../../eval/run.mjs";

/** The families of OD-57 (I4-U18). A new letter joins here only after a decision epoch adopts it. */
const FAMILIES = ["T", "D", "P", "K", "F", "S", "J"];
const FIELDS = ["id", "title", "kinds", "stage", "counted", "status", "file", "variants", "builtBy", "decision"];
const TASKS = path.join(EVAL_ROOT, "tasks");
const registry = JSON.parse(readFileSync(path.join(TASKS, REGISTRY), "utf8"));

/** The task files of eval/tasks/ but the registry, as { file, task }. */
const taskFiles = () =>
  readdirSync(TASKS)
    .filter((file) => file.endsWith(".json") && file !== REGISTRY)
    .sort()
    .map((file) => ({ file, task: JSON.parse(readFileSync(path.join(TASKS, file), "utf8")) }));

/** Every regular file under eval/ but dotfiles, as text by its path from the repository root; a link is not followed. */
function evalTexts(dir = EVAL_ROOT, rel = "eval") {
  return Object.fromEntries(
    readdirSync(dir, { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith("."))
      .flatMap((entry) => {
        const full = path.join(dir, entry.name);
        const name = `${rel}/${entry.name}`;
        if (entry.isDirectory()) return Object.entries(evalTexts(full, name));
        return entry.isFile() ? [[name, readFileSync(full, "utf8")]] : [];
      }),
  );
}

/**
 * A text's sentences: one ends at a full stop before a space or the end, at a blank line, or where a list item, table
 * row, heading or quote begins, so it spans wrapped lines and a dot such as 1.0's.
 */
const sentences = (text) => text.split(/\.(?=\s|$)|\n[ \t]*\n|\n(?=[ \t]*(?:[-*+|#>]|\d+\.\s))/);

/** The old labels in the sentences that say "code stage". */
const proseLabels = (text) =>
  sentences(text)
    .filter((sentence) => /\bcode[\s-]+stage\b/i.test(sentence))
    .flatMap((sentence) => [...sentence.matchAll(/\b(S3|C1)\b/gi)].map((m) => m[1]));

/** The code stage under an old label: a JSON `id` or `stage` of S3 or C1, or a sentence of prose or of a JSON string that says "code stage" and S3 or C1. */
const OLD_CODE_STAGE = ["S3", "C1"];
function oldCodeStage(name, text) {
  if (!name.endsWith(".json")) return proseLabels(text);
  const found = [];
  const walk = (value, key) => {
    if (typeof value === "string") {
      if ((key === "id" || key === "stage") && OLD_CODE_STAGE.includes(value.toUpperCase())) found.push(value);
      found.push(...proseLabels(value));
    } else if (Array.isArray(value)) value.forEach((item) => walk(item));
    else if (value && typeof value === "object") for (const [field, item] of Object.entries(value)) walk(item, field);
  };
  walk(JSON.parse(text));
  return found;
}

/** The fake agents that fail on purpose: "pass" and "pass-…" are right ways, the others name what they fail. */
const failingAgents = (task) =>
  Object.entries(task.fakeAgents ?? {}).filter(([name, agent]) => !name.startsWith("pass") && Array.isArray(agent.failed) && agent.failed.length > 0);

/** What breaks the registry or the families, given the registry, the task files and the texts of eval/. */
function registryProblems({ registry, tasks, texts }) {
  const problems = [];
  if (JSON.stringify(registry.families?.letters) !== JSON.stringify(FAMILIES)) {
    problems.push(`the registry's families are ${registry.families?.letters}, not OD-57's ${FAMILIES.join(", ")}`);
  }
  const seen = new Map();
  for (const { file, task } of tasks) {
    const id = String(task.id ?? "");
    if (!FAMILIES.includes(id[0])) problems.push(`${file}: task ${id} is of no adopted family`);
    const key = id.toUpperCase();
    if (seen.has(key)) problems.push(`${file}: duplicate task id ${id}, also in ${seen.get(key)}`);
    else seen.set(key, file);
  }
  const entries = registry.sTasks ?? [];
  const entryIds = entries.map((entry) => entry.id);
  for (const id of new Set(entryIds)) if (entryIds.filter((other) => other === id).length > 1) problems.push(`registry: duplicate entry ${id}`);
  const byFile = new Map(tasks.map(({ file, task }) => [file, task]));
  for (const entry of entries) {
    const missing = FIELDS.filter((field) => !(field in entry));
    if (missing.length) problems.push(`registry ${entry.id}: no ${missing.join(", ")}`);
    const variants = entry.variants ?? [];
    if (entry.status === "defined") {
      const task = byFile.get(entry.file);
      if (!task) {
        problems.push(`registry ${entry.id}: defined, but its file ${entry.file} is missing`);
      } else {
        if (task.id !== entry.id) problems.push(`registry ${entry.id}: its file ${entry.file} is task ${task.id}`);
        if (!task.fakeAgents?.pass) problems.push(`registry ${entry.id}: its file has no pass agent`);
        if (failingAgents(task).length === 0) problems.push(`registry ${entry.id}: its file has no failing agent`);
      }
      for (const variant of variants) if (!byFile.has(variant)) problems.push(`registry ${entry.id}: its variant ${variant} is missing`);
    } else if (entry.status === "undefined") {
      if (entry.file !== null || variants.length > 0) problems.push(`registry ${entry.id}: undefined, but it names a file or variants`);
    } else {
      problems.push(`registry ${entry.id}: status ${entry.status} is neither defined nor undefined`);
    }
  }
  const registered = new Set(entries.filter((entry) => entry.status === "defined").flatMap((entry) => [entry.file, ...(entry.variants ?? [])]));
  for (const { file, task } of tasks) {
    if (/^S/i.test(String(task.id)) && !registered.has(file)) problems.push(`${file}: S task ${task.id} is no defined entry's file or variant`);
  }
  for (const [name, text] of Object.entries(texts)) {
    if (/S1\s*[–-]\s*S3/.test(text)) problems.push(`${name}: names the S1–S3 that OD-57 retired`);
    for (const label of oldCodeStage(name, text)) problems.push(`${name}: names the code stage ${label}, not CODE-1`);
  }
  return problems;
}

const tree = () => ({ registry, tasks: taskFiles(), texts: evalTexts() });

test("the registry holds the S tasks the record names, the families hold, and eval/ names the code stage CODE-1 only (B-976)", () => {
  assert.deepEqual(
    registry.sTasks.map((entry) => entry.id),
    ["S0", "S1", "S2", "CODE-1", "S4", "S5", "S6"],
  );
  assert.deepEqual(Object.fromEntries(registry.sTasks.map((entry) => [entry.id, [entry.status, entry.builtBy]])), {
    S0: ["undefined", "B-429"],
    S1: ["undefined", "B-429"],
    S2: ["undefined", "B-430"],
    "CODE-1": ["undefined", null],
    S4: ["undefined", null],
    S5: ["undefined", null],
    S6: ["undefined", null],
  });
  assert.deepEqual(registryProblems(tree()), []);
  assert.ok(!loadTasks().some((task) => task.sTasks), "the task loader skips the registry");
});

test("the check fails on another family, a duplicate id, a defined entry without its file or agents, an S task the registry lacks, and a retired label (B-976)", () => {
  const base = tree();
  const agents = { pass: { turns: [[]] }, "fail-answer": { failed: ["answer-correct"], turns: [[]] } };
  const defined = (patch) => ({ ...registry, sTasks: registry.sTasks.map((entry) => (entry.id === "S0" ? { ...entry, status: "defined", ...patch } : entry)) });
  const planted = {
    "another family": [
      { ...base, tasks: [...base.tasks, { file: "c01.json", task: { id: "C01", fakeAgents: agents } }] },
      /c01\.json: task C01 is of no adopted family/,
    ],
    "a duplicate id": [
      { ...base, tasks: [...base.tasks, { file: "t01-again.json", task: { id: "t01", fakeAgents: agents } }] },
      /duplicate task id t01, also in t01\.json/,
    ],
    "a defined entry without its file": [{ ...base, registry: defined({ file: "s00.json" }) }, /registry S0: defined, but its file s00\.json is missing/],
    "a defined entry without its agents": [
      { ...base, registry: defined({ file: "s00.json" }), tasks: [...base.tasks, { file: "s00.json", task: { id: "S0", fakeAgents: {} } }] },
      /registry S0: its file has no pass agent.*registry S0: its file has no failing agent/s,
    ],
    "an S task the registry lacks": [
      { ...base, tasks: [...base.tasks, { file: "s07.json", task: { id: "S7", fakeAgents: agents } }] },
      /s07\.json: S task S7 is no defined entry's file or variant/,
    ],
    "an undefined entry with a file": [
      { ...base, registry: { ...registry, sTasks: [{ ...registry.sTasks[0], file: "s00.json" }, ...registry.sTasks.slice(1)] } },
      /registry S0: undefined, but it names a file/,
    ],
    "S1–S3 in eval/": [
      { ...base, texts: { ...base.texts, "eval/README.md": "The story tasks S1–S3 come later." } },
      /eval\/README\.md: names the S1–S3 that OD-57 retired/,
    ],
    "a code stage called C1": [
      { ...base, texts: { ...base.texts, "eval/tasks/x.json": '{ "stage": "C1" }' } },
      /eval\/tasks\/x\.json: names the code stage C1, not CODE-1/,
    ],
    "a code stage called S3": [
      { ...base, texts: { ...base.texts, "eval/README.md": "S3 is the code stage." } },
      /eval\/README\.md: names the code stage S3, not CODE-1/,
    ],
    "a task with the id S3": [
      { ...base, texts: { ...base.texts, "eval/tasks/s03.json": '{ "id": "S3" }' } },
      /eval\/tasks\/s03\.json: names the code stage S3, not CODE-1/,
    ],
    "a code stage called S3 in a JSON string": [
      { ...base, texts: { ...base.texts, "eval/tasks/t98.json": '{ "id": "T98", "prompts": ["Build the code stage S3."] }' } },
      /eval\/tasks\/t98\.json: names the code stage S3, not CODE-1/,
    ],
    "a code stage called C1 on a wrapped line": [
      { ...base, texts: { ...base.texts, "eval/README.md": "Then the code stage, which an older draft called\nC1, runs." } },
      /eval\/README\.md: names the code stage C1, not CODE-1/,
    ],
    "a code stage called C1 past a dot in the sentence": [
      { ...base, texts: { ...base.texts, "eval/README.md": "The code stage in 1.0 was C1." } },
      /eval\/README\.md: names the code stage C1, not CODE-1/,
    ],
    "another letter in the families": [{ ...base, registry: { ...registry, families: { ...registry.families, letters: [...FAMILIES, "C"] } } }, /not OD-57's/],
  };
  for (const [name, [input, expected]] of Object.entries(planted)) {
    assert.match(registryProblems(input).join("\n"), expected, name);
  }
  // A defined entry with its file, a pass agent and a failing agent passes, and so does a citation of the iteration-2 label C1,
  // also in the sentence after one that says "code stage".
  const ok = {
    ...base,
    registry: defined({ file: "s00.json" }),
    tasks: [...base.tasks, { file: "s00.json", task: { id: "S0", fakeAgents: agents } }],
    texts: {
      ...base.texts,
      "eval/tasks/t99.json": '{ "id": "T99", "source": "B-227; OD-30 (C1)" }',
      "eval/README.md": "The code stage is CODE-1.\nRead-only is OD-30 (C1).\n\n- The code stage comes last.\n- S3 of the iteration-2 plan is not here.",
    },
  };
  assert.deepEqual(registryProblems(ok), []);
});
