import { test } from "node:test";
import assert from "node:assert/strict";
import { statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { grepKnowledge } from "../build/knowledge/grep.js";
import { currentBuild, writeKnowledge } from "../build/knowledge/store.js";
import { dataDir, runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { plausible, READ_CHUNK, watchReads } from "./support/knowledge.mjs";

const info = (name) => ({ instanceName: name, build: "glide-x", war: "", timeZone: "UTC", dateFormat: "", timeFormat: "", discoveredBy: "admin" });
const field = (table, name, label) => [table, name, label, "string", "", "40", "0", "0", "1", "0", "global"];

/** Two instances whose knowledge differs by one field (KNW-23 style). */
function setup() {
  const env = testEnv();
  writeInstance(env, "dev", { host: "acme-dev.service-now.com" });
  writeInstance(env, "prod", { host: "acme-prod.service-now.com" });
  const tables = [["t1", "x_acme_wo_order", "Work Order", "", "global", "0"]];
  const shared = Array.from({ length: 60 }, (_, i) => field("x_acme_wo_order", `u_vendor_${i}`, `Vendor ${i}`));
  writeKnowledge(
    "dev",
    "acme-dev.service-now.com",
    plausible({
      info: info("acme-dev"),
      warnings: [],
      datasets: {
        tables,
        fields: [...shared, field("x_acme_wo_order", "u_vendor_ref", "Vendor reference")],
        choices: [["x_acme_wo_order", "state", "1", "Vendor open", "1"]],
      },
    }),
    1,
    dataDir(env),
  );
  writeKnowledge(
    "prod",
    "acme-prod.service-now.com",
    plausible({ info: info("acme-prod"), warnings: [], datasets: { tables, fields: shared } }),
    1,
    dataDir(env),
  );
  return env;
}

const hits = (stdout) => stdout.split("\n").filter((line) => /^\[[a-z0-9_-]+\] [a-z_]+\.tsv:\d+: /.test(line));

test("every hit is prefixed with the instance key and the file; the cap is 50 with +N more", async () => {
  const env = setup();
  const { exit, stdout } = await runCli(["kb", "grep", "vendor", "-i", "dev"], { env });
  assert.equal(exit, 0);
  assert.match(stdout.split("\n")[0], /^\[ai4snow\] instance=acme-dev /);
  const lines = hits(stdout);
  assert.equal(lines.length, 50);
  assert.ok(lines.every((line) => line.startsWith("[acme-dev] ")));
  assert.match(stdout, /\n\+12 more \(narrow the pattern/);
  assert.match(lines[0], /^\[acme-dev\] choices\.tsv:2: x_acme_wo_order \| state \| 1 \| Vendor open/);
  assert.match(lines[1], /^\[acme-dev\] fields\.tsv:\d+: x_acme_wo_order \| u_vendor_\d+ \| Vendor \d+ \| string/);
});

test("--in limits the datasets and --max the hits; unknown datasets and bad patterns exit 64", async () => {
  const env = setup();
  const choices = await runCli(["kb", "grep", "vendor", "-i", "dev", "--in", "choices"], { env });
  assert.deepEqual(
    hits(choices.stdout).map((line) => line.split(":")[0]),
    ["[acme-dev] choices.tsv"],
  );
  assert.equal(hits((await runCli(["kb", "grep", "vendor", "-i", "dev", "--max", "3"], { env })).stdout).length, 3);
  const unknown = await runCli(["kb", "grep", "x", "-i", "dev", "--in", "secrets"], { env });
  assert.equal(unknown.exit, 64);
  assert.match(unknown.json.message, /unknown dataset secrets; available: .*fields/);
  assert.equal((await runCli(["kb", "grep", "(", "-i", "dev"], { env })).exit, 64);
  assert.equal((await runCli(["kb", "grep", "x", "-i", "dev", "--max", "0"], { env })).exit, 64);
});

test("grep never reads outside the one instance's build", async () => {
  const env = setup();
  const prod = await runCli(["kb", "grep", "vendor_ref|Vendor reference|Vendor open", "-i", "prod"], { env });
  assert.equal(prod.exit, 0);
  assert.deepEqual(hits(prod.stdout), []);
  assert.ok(!prod.stdout.includes("[acme-dev]"));
  const dev = await runCli(["kb", "grep", "vendor_ref", "-i", "dev"], { env });
  assert.equal(hits(dev.stdout).length, 1);
});

// B-250: the whole line is matched, a long hit is cut with a pointer, and --max 1 prints it whole.
test("grep matches the whole line; a hit over 2,000 characters is cut with the command that prints it whole", async () => {
  const env = testEnv();
  writeInstance(env, "dev", { host: "acme-dev.service-now.com" });
  const sysId = "b".repeat(32);
  const condition = `active=true^${"u_x=1^".repeat(1_000)}u_needle=1`;
  const rule = [sysId, "x_acme_wo_order", "Long", "before", "100", "1", "1", "1", "0", "0", "global", "1", condition, "2026-01-02 03:04:05"];
  writeKnowledge(
    "dev",
    "acme-dev.service-now.com",
    plausible({
      info: info("acme-dev"),
      warnings: [],
      datasets: {
        tables: [["t1", "x_acme_wo_order", "Work Order", "", "global", "0"]],
        fields: [field("x_acme_wo_order", "u_number", "Number")],
        business_rules: [rule],
      },
    }),
    1,
    dataDir(env),
  );
  const line = `${sysId} | x_acme_wo_order | Long | before | 100 | true | true | true | false | false | global | true | ${condition} | 2026-01-02 03:04:05`;
  const cut = await runCli(["kb", "grep", "u_needle", "-i", "dev"], { env });
  assert.equal(cut.exit, 0);
  assert.deepEqual(hits(cut.stdout), [
    `[acme-dev] business_rules.tsv:2: ${line.slice(0, 2_000)}… [cut: ${line.length - 2_000} more characters; ai-4-snow kb grep "${sysId}" --in business_rules --max 1 -i dev prints it whole]`,
  ]);
  const whole = await runCli(["kb", "grep", sysId, "--in", "business_rules", "--max", "1", "-i", "dev"], { env });
  assert.deepEqual(hits(whole.stdout), [`[acme-dev] business_rules.tsv:2: ${line}`], "--max 1 prints the hit whole");
});

test("kb grep reads a file larger than the chunk line by line, with the same hits and line numbers (FIX-181)", () => {
  const env = setup();
  const build = currentBuild("dev", dataDir(env));
  const file = path.join(build.dir, "fields.tsv");
  // Three-byte letters of varying number put a character over a chunk's end; every 7th line is empty and the last has no line break.
  const lines = ["table\tname\tlabel"];
  for (let i = 1; i < 12_000; i++)
    lines.push(i % 7 === 0 ? "" : `x_acme_wo_order\tu_field_${i}\t${"\u20ac".repeat(10 + (i % 13))} ${i % 1000 === 1 ? "marked" : "plain"}`);
  lines.push("x_acme_wo_order\tu_last\t\u20ac marked");
  writeFileSync(file, lines.join("\n"));
  assert.ok(statSync(file).size > 2 * READ_CHUNK, "the file spans several chunks");
  const expected = lines.flatMap((line, i) => (line.endsWith("marked") ? [`[acme] fields.tsv:${i + 1}: ${line.replaceAll("\t", " | ")}`] : []));
  assert.ok(expected.length > 10);
  const { value, whole, largest } = watchReads(file, () => grepKnowledge(build, "acme", /marked$/, { in: ["fields"], max: 1000 }));
  assert.deepEqual(value.hits, expected);
  assert.equal(value.more, 0);
  assert.equal(whole, 0, "the file is never read whole");
  assert.ok(largest > 0 && largest <= READ_CHUNK, `one read asks for ${largest} bytes`);
});
