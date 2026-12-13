// Line-based readers of the workflow files for the static tests (test/repo-hygiene.test.js,
// test/identifier-gate.test.js). No YAML parser: the workflows keep two-space indentation, one key
// per line, and `needs:` on one line.

/** The jobs of a workflow by id, each the text of its block: the lines under `  <id>:`, up to the next job. */
export function workflowJobs(text) {
  const jobs = new Map();
  const start = text.indexOf("\njobs:\n");
  if (start < 0) return jobs;
  let id = null;
  for (const line of text.slice(start + "\njobs:\n".length).split("\n")) {
    const key = /^ {2}([\w-]+):$/.exec(line);
    if (key) jobs.set((id = key[1]), "");
    else if (/^\S/.test(line)) break;
    else if (id !== null && !/^ {2}#/.test(line)) jobs.set(id, `${jobs.get(id)}${line}\n`);
  }
  return jobs;
}

/** The value of a job's own key (four spaces in), or undefined. */
export function jobField(job, key) {
  return new RegExp(`^ {4}${key}: (.+)$`, "m").exec(job)?.[1];
}

/** The ids a job needs, from `needs: a` or `needs: [a, b]`. */
export function jobNeeds(job) {
  return (jobField(job, "needs") ?? "")
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((need) => need.trim())
    .filter(Boolean);
}

/** The `permissions:` block `indent` spaces in (0: the workflow's, 4: a job's) as "key: value" lines, or null without one. */
export function permissionsAt(text, indent) {
  const pad = " ".repeat(indent);
  const block = new RegExp(`^${pad}permissions:(.*)\\n((?:${pad}  \\S.*\\n)*)`, "m").exec(text);
  if (!block) return null;
  if (block[1].trim()) return [block[1].trim()];
  return block[2]
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
