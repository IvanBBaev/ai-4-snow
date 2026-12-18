// `agent install` / `agent uninstall` (B-403): everything is written under temporary HOME and
// project folders; the env carries no real home, so the user's own folders are never touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCli, testEnv } from "../support/cli.mjs";
import { tempDir } from "../support/tmp.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
const packaged = readFileSync(path.join(root, "skills", "ai-4-snow", "SKILL.md"), "utf8");
const MARKER = /^<!-- ai-4-snow v(\S+) sha256:([0-9a-f]{64}) -->$/m;
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

function homeEnv() {
  const home = tempDir("ai4snow-home-");
  return { env: testEnv({ HOME: home, USERPROFILE: home }), home };
}

/** Every file under a folder with its bytes, for exact before/after comparisons. */
function snapshot(dir) {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
      .sort()
      .map((rel) => [rel.split(path.sep).join("/"), readFileSync(path.join(dir, rel), "utf8")]),
  );
}

test("agent install --user writes the stamped skill to ~/.agents/skills, idempotently, with a hash that matches", async () => {
  const { env, home } = homeEnv();
  const first = await runCli(["agent", "install"], { env });
  assert.equal(first.exit, 0, first.stdout);
  assert.equal(first.json.level, "user");
  assert.equal(first.json.root, home);
  assert.deepEqual(first.json.targets, ["agents"]);
  const file = path.join(home, ".agents", "skills", "ai-4-snow", "SKILL.md");
  const reference = path.join(path.dirname(file), "glide-reference.md");
  const story = path.join(path.dirname(file), "story.md");
  assert.deepEqual(
    first.json.changes.map((c) => [c.action, c.path]),
    [
      ["create", file],
      ["create", reference],
      ["create", story],
    ],
  );
  const installed = readFileSync(file, "utf8");
  const [line, markedVersion, hash] = installed.match(MARKER);
  assert.equal(markedVersion, version);
  assert.equal(hash, first.json.changes[0].sha256);
  assert.equal(sha256(installed.replace(`${line}\n`, "")), hash, "the hash covers the file without its marker line");
  const front = installed.match(/^---\n([\s\S]*?)\n---\n/)[1];
  assert.match(front, /^name: ai-4-snow$/m, "the name matches the folder");
  assert.match(front, new RegExp(`^metadata:\\n  ai4snow-version: "${version.replace(/\./g, "\\.")}"$`, "m"));
  assert.ok(installed.startsWith("---\n") && installed.indexOf(line) === installed.indexOf("\n---\n") + 5, "the marker follows the front matter");
  assert.equal(installed.replace(`${line}\n`, "").replace(/^metadata:\n.*\n/m, ""), packaged);
  for (const topic of [reference, story]) {
    const text = readFileSync(topic, "utf8");
    const [topicLine, , topicHash] = text.match(MARKER);
    assert.ok(text.startsWith(`${topicLine}\n`), `${path.basename(topic)}: a file without front matter has the marker first`);
    assert.equal(sha256(text.slice(topicLine.length + 1)), topicHash);
    assert.equal(text.slice(topicLine.length + 1), readFileSync(path.join(root, "skills", "ai-4-snow", path.basename(topic)), "utf8"));
  }
  const links = [...installed.matchAll(/\]\(([^)#:]+\.md)\)/g)].map((m) => m[1]);
  assert.ok(links.includes("glide-reference.md"));
  for (const link of links) assert.ok(existsSync(path.join(path.dirname(file), link)), `SKILL.md links to ${link}`);

  const second = await runCli(["agent", "install", "--user"], { env });
  assert.equal(second.exit, 0);
  assert.deepEqual(
    second.json.changes.map((c) => c.action),
    ["unchanged", "unchanged", "unchanged"],
  );
  assert.equal(second.json.next, undefined);
  assert.equal(readFileSync(file, "utf8"), installed, "installing twice gives identical bytes");
});

test("agent install --user adds ~/.claude/skills when Claude Code is there, else ~/.copilot/skills without VS Code", async () => {
  const claude = homeEnv();
  mkdirSync(path.join(claude.home, ".claude"));
  mkdirSync(path.join(claude.home, ".copilot"));
  assert.deepEqual((await runCli(["agent", "install", "--dry-run"], { env: claude.env })).json.targets, ["agents", "claude"]);
  const copilot = homeEnv();
  mkdirSync(path.join(copilot.home, ".copilot"));
  assert.deepEqual((await runCli(["agent", "install", "--dry-run"], { env: copilot.env })).json.targets, ["agents", "copilot"]);
  mkdirSync(path.join(copilot.home, ".vscode"));
  assert.deepEqual((await runCli(["agent", "install", "--dry-run"], { env: copilot.env })).json.targets, ["agents"]);
  const named = await runCli(["agent", "install", "copilot", "claude,copilot"], { env: copilot.env });
  assert.deepEqual(named.json.targets, ["copilot", "claude"]);
  assert.ok(existsSync(path.join(copilot.home, ".copilot", "skills", "ai-4-snow", "SKILL.md")));
  assert.ok(existsSync(path.join(copilot.home, ".claude", "skills", "ai-4-snow", "SKILL.md")));
});

test("--dry-run writes nothing and shows the diff", async () => {
  const { env, home } = homeEnv();
  const project = tempDir("ai4snow-project-");
  writeFileSync(path.join(project, "AGENTS.md"), "# Team rules\n\nUse tabs.\n");
  const before = [snapshot(home), snapshot(project)];
  const dry = await runCli(["agent", "install", "--project", project, "--dry-run"], { env });
  assert.equal(dry.exit, 0, dry.stdout);
  assert.equal(dry.json.dryRun, true);
  assert.deepEqual([snapshot(home), snapshot(project)], before, "nothing written");
  const block = dry.json.changes.find((c) => c.target === "agents-md");
  assert.equal(block.action, "update");
  assert.match(block.diff, /^@@ -2,2 \+2,8 @@\n \n Use tabs\.\n\+\n\+<!-- ai-4-snow v\S+ sha256:[0-9a-f]{64} -->\n\+## ServiceNow instances\n/);
  const skill = dry.json.changes.find((c) => c.target === "copilot");
  assert.equal(skill.action, "create");
  assert.ok(skill.diff.startsWith("@@ -0,0 +1,"));
  assert.equal(skill.diff.split("\n").filter((l) => l.startsWith("+")).length, packaged.split("\n").length - 1 + 3);
  const removeDry = await runCli(["agent", "uninstall", "--project", project, "--dry-run"], { env });
  assert.deepEqual(removeDry.json.changes, []);
});

test("agent install --project keeps foreign content and agent uninstall restores it byte for byte", async () => {
  const { env } = homeEnv();
  for (const eol of ["\n", "\r\n"]) {
    const project = tempDir("ai4snow-project-");
    const foreign = ["# Team rules", "", "Use tabs.", ""].join(eol);
    writeFileSync(path.join(project, "AGENTS.md"), foreign);
    mkdirSync(path.join(project, ".github", "skills", "ai-4-snow"), { recursive: true });
    writeFileSync(path.join(project, ".github", "skills", "ai-4-snow", "NOTES.md"), "our own notes\n");
    const first = await runCli(["agent", "install", "--project", project], { env, cwd: () => path.dirname(project) });
    assert.equal(first.exit, 0, first.stdout);
    assert.deepEqual(first.json.targets, ["copilot", "agents-md"], "no .claude/: .github/skills");
    const agentsMd = readFileSync(path.join(project, "AGENTS.md"), "utf8");
    assert.ok(agentsMd.startsWith(foreign + eol), "foreign content before the block survives");
    const block = agentsMd.slice(foreign.length + eol.length);
    const lines = block.split(eol);
    assert.ok(lines.length - 1 <= 6, "the block stays tiny");
    const [, , hash] = lines[0].match(MARKER);
    assert.equal(lines.at(-2), "<!-- ai-4-snow end -->");
    assert.equal(sha256(lines.slice(1, -2).join("\n") + "\n"), hash, "the block hash matches its body");
    assert.equal(first.json.changes.find((c) => c.target === "agents-md").sha256, hash);
    assert.match(block, /run `ai-4-snow guide` first/);

    writeFileSync(path.join(project, "AGENTS.md"), `${agentsMd}${eol}## Later rules${eol}`);
    const installed = snapshot(project);
    const again = await runCli(["agent", "install", "--project", project], { env });
    assert.deepEqual(
      again.json.changes.map((c) => c.action),
      ["unchanged", "unchanged", "unchanged", "unchanged"],
    );
    assert.deepEqual(snapshot(project), installed, "installing twice gives identical bytes; text after the block survives");

    const removed = await runCli(["agent", "uninstall", "--project", project], { env });
    assert.equal(removed.exit, 0, removed.stdout);
    assert.deepEqual(
      removed.json.changes.map((c) => [c.target, c.action]),
      [
        ["copilot", "remove"],
        ["copilot", "remove"],
        ["copilot", "remove"],
        ["agents-md", "update"],
      ],
    );
    assert.deepEqual(
      removed.json.skipped.map((s) => [s.target, path.basename(s.path), s.reason]),
      [["copilot", "NOTES.md", "not written by ai-4-snow"]],
    );
    assert.equal(readFileSync(path.join(project, "AGENTS.md"), "utf8"), `${foreign}${eol}## Later rules${eol}`);
    assert.deepEqual(readdirSync(path.join(project, ".github", "skills", "ai-4-snow")), ["NOTES.md"]);
  }
});

test("agent uninstall removes a created AGENTS.md and the skill folder, and leaves changed files", async () => {
  const { env, home } = homeEnv();
  const project = tempDir("ai4snow-project-");
  mkdirSync(path.join(project, ".claude"));
  assert.equal((await runCli(["agent", "install", "--project", project], { env })).exit, 0);
  assert.ok(existsSync(path.join(project, ".claude", "skills", "ai-4-snow", "SKILL.md")));
  const removed = await runCli(["agent", "uninstall", "--project", project], { env });
  assert.deepEqual(
    removed.json.changes.map((c) => [c.target, c.action]),
    [
      ["claude", "remove"],
      ["claude", "remove"],
      ["claude", "remove"],
      ["agents-md", "remove"],
    ],
  );
  // Uninstall leaves the scratch folder, which holds the person's scripts.
  assert.deepEqual(snapshot(project), { ".ai4snow/.gitignore": "*\n" });
  assert.ok(!existsSync(path.join(project, ".claude", "skills", "ai-4-snow")));

  assert.equal((await runCli(["agent", "install"], { env })).exit, 0);
  const file = path.join(home, ".agents", "skills", "ai-4-snow", "SKILL.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("## Hard rules", "## Hard rules (edited)"));
  const kept = await runCli(["agent", "uninstall"], { env });
  assert.deepEqual(
    kept.json.changes.map((c) => [path.basename(c.path), c.action]),
    [
      ["glide-reference.md", "remove"],
      ["story.md", "remove"],
    ],
  );
  assert.deepEqual(
    kept.json.skipped.map((s) => [s.path, s.reason]),
    [[file, "changed after it was installed; remove it by hand"]],
  );
  assert.ok(existsSync(file));
  const reinstall = await runCli(["agent", "install"], { env });
  assert.deepEqual(
    reinstall.json.changes.map((c) => c.action),
    ["update", "create", "create"],
    "install replaces its own changed file",
  );
});

test("agent install refuses a foreign skill at its path and writes nothing", async () => {
  const { env } = homeEnv();
  const project = tempDir("ai4snow-project-");
  mkdirSync(path.join(project, ".github", "skills", "ai-4-snow"), { recursive: true });
  writeFileSync(path.join(project, ".github", "skills", "ai-4-snow", "SKILL.md"), "---\nname: ai-4-snow\n---\nmine\n");
  const before = snapshot(project);
  const { exit, json } = await runCli(["agent", "install", "--project", project], { env });
  assert.equal(exit, 64);
  assert.equal(json.failure, "config");
  assert.match(json.message, /was not written by ai-4-snow; nothing was changed/);
  assert.deepEqual(snapshot(project), before);
});

test("agent usage and config errors exit 64; without HOME nothing is written anywhere", async () => {
  const { env } = homeEnv();
  const project = tempDir("ai4snow-project-");
  for (const argv of [
    ["agent"],
    ["agent", "list"],
    ["agent", "install", "--user", "--project", project],
    ["agent", "install", "agents-md"],
    ["agent", "install", "cursor", "--project", project],
    ["agent", "install", "--project", path.join(project, "missing")],
  ]) {
    const { exit, json } = await runCli(argv, { env });
    assert.equal(exit, 64, argv.join(" "));
    assert.ok(["usage", "input"].includes(json.failure), `${argv.join(" ")}: ${json.failure}`);
  }
  const noHome = await runCli(["agent", "install"], { env: testEnv() });
  assert.equal(noHome.exit, 64);
  assert.equal(noHome.json.failure, "config");
  const help = await runCli(["agent", "--help"], { env });
  assert.match(help.stdout, /--user +Into the user-level skill folders/);
  assert.match(help.stdout, /--dry-run +Show the changes as a diff/);
});

// B-254: a link below the named folder stops install and uninstall before anything changes.
const canLink = (() => {
  const dir = tempDir("ai4snow-linkcheck-");
  try {
    writeFileSync(path.join(dir, "t"), "");
    symlinkSync(path.join(dir, "t"), path.join(dir, "l"));
    return true;
  } catch {
    return false;
  }
})();

test(
  "a symlinked AGENTS.md, skill folder or parent folder stops install and uninstall; nothing changes",
  { skip: canLink ? false : "this OS user cannot create symbolic links" },
  async () => {
    const { env } = homeEnv();
    // AGENTS.md -> CLAUDE.md: the shared-rules pattern stays a link and CLAUDE.md is untouched.
    const shared = tempDir("ai4snow-project-");
    writeFileSync(path.join(shared, "CLAUDE.md"), "# rules\n");
    symlinkSync("CLAUDE.md", path.join(shared, "AGENTS.md"));
    // A linked skills folder and a linked parent folder point outside the project.
    const outside = tempDir("ai4snow-outside-");
    const linkedSkills = tempDir("ai4snow-project-");
    mkdirSync(path.join(linkedSkills, ".github"));
    symlinkSync(outside, path.join(linkedSkills, ".github", "skills"), "dir");
    const linkedParent = tempDir("ai4snow-project-");
    symlinkSync(outside, path.join(linkedParent, ".github"), "dir");
    for (const project of [shared, linkedSkills, linkedParent]) {
      const before = snapshot(project);
      // Install and a named uninstall stop; a plain uninstall skips the linked path.
      for (const argv of [["install"], ["uninstall", project === shared ? "agents-md" : "copilot"]]) {
        const { exit, json, stdout } = await runCli(["agent", ...argv, "--project", project], { env });
        assert.equal(exit, 64, `${argv.join(" ")} ${project}`);
        assert.equal(json.failure, "config");
        assert.match(json.message, /is a symbolic link or junction; ai-4-snow never writes, reads or removes through a link, so nothing was changed/);
        assert.doesNotMatch(stdout, /# rules/);
      }
      // Empty folders where the links point survive a plain uninstall (it skipped those targets).
      mkdirSync(path.join(outside, "ai-4-snow", "x"), { recursive: true });
      mkdirSync(path.join(outside, "skills", "ai-4-snow"), { recursive: true });
      const plain = await runCli(["agent", "uninstall", "--project", project], { env });
      assert.ok(existsSync(path.join(outside, "ai-4-snow", "x")), "nothing removed through a skills link");
      assert.ok(existsSync(path.join(outside, "skills", "ai-4-snow")), "nothing removed through a parent link");
      assert.equal(plain.exit, 0);
      assert.ok(plain.json.skipped.some((s) => /behind a symbolic link or junction/.test(s.reason)));
      assert.deepEqual(snapshot(project), before);
    }
    assert.ok(lstatSync(path.join(shared, "AGENTS.md")).isSymbolicLink(), "the link stays a link");
    assert.deepEqual(snapshot(outside), {}, "nothing was written where the links point");
  },
);

test(
  "a file inside the skill folder that is a link stops uninstall; a CRLF copy reads as unchanged",
  { skip: canLink ? false : "this OS user cannot create symbolic links" },
  async () => {
    const { env, home } = homeEnv();
    assert.equal((await runCli(["agent", "install"], { env })).exit, 0);
    const dir = path.join(home, ".agents", "skills", "ai-4-snow");
    const skill = path.join(dir, "SKILL.md");
    writeFileSync(skill, readFileSync(skill, "utf8").replace(/\n/g, "\r\n"));
    const again = await runCli(["agent", "install"], { env });
    assert.deepEqual(
      again.json.changes.map((c) => c.action),
      ["unchanged", "unchanged", "unchanged"],
      "a CRLF checkout of the same skill is unchanged",
    );
    const secret = path.join(tempDir("ai4snow-secret-"), "id_rsa.md");
    writeFileSync(secret, "PRIVATE\n");
    symlinkSync(secret, path.join(dir, "extra.md"));
    const { exit, json } = await runCli(["agent", "uninstall"], { env });
    assert.equal(exit, 64);
    assert.match(json.message, /extra\.md is a symbolic link/);
    assert.ok(existsSync(skill) && existsSync(secret), "nothing was removed");
  },
);

test(
  "a named install in a linked layout can be undone by a plain uninstall; a self-linking folder does not hang (B-254)",
  { skip: canLink ? false : "this OS user cannot create symbolic links" },
  async () => {
    const { env } = homeEnv();
    const project = tempDir("ai4snow-project-");
    writeFileSync(path.join(project, "CLAUDE.md"), "# rules\n");
    symlinkSync("CLAUDE.md", path.join(project, "AGENTS.md"));
    mkdirSync(path.join(project, ".claude"));
    assert.equal((await runCli(["agent", "install", "claude", "--project", project], { env })).exit, 0);
    const removed = await runCli(["agent", "uninstall", "--project", project], { env });
    assert.equal(removed.exit, 0);
    assert.deepEqual(
      removed.json.changes.map((c) => [c.target, c.action]),
      [
        ["claude", "remove"],
        ["claude", "remove"],
        ["claude", "remove"],
      ],
    );
    assert.ok(lstatSync(path.join(project, "AGENTS.md")).isSymbolicLink());
    assert.equal(readFileSync(path.join(project, "CLAUDE.md"), "utf8"), "# rules\n");

    const loop = tempDir("ai4snow-project-");
    const skill = path.join(loop, ".github", "skills", "ai-4-snow");
    mkdirSync(skill, { recursive: true });
    symlinkSync(".", path.join(skill, "a"), "dir");
    symlinkSync(".", path.join(skill, "b"), "dir");
    for (const action of ["install", "uninstall"]) {
      const { exit, json } = await runCli(["agent", action, "copilot", "--project", loop], { env });
      assert.equal(exit, 64, action);
      assert.match(json.message, /[\\/][ab] is a symbolic link/);
    }
  },
);

// FIX-055: a marked copy of another version whose hash is not a released one is foreign, as `doctor` reads it.
test("a forged older marker survives agent install and uninstall, each saying so; a released older copy is replaced or removed", async () => {
  const { agentCommand } = await import("../../build/agent-install.js");
  const project = tempDir("ai4snow-project-");
  const run = (action, released) =>
    agentCommand({ action, targets: [], user: false, project, dryRun: false, env: testEnv({}), platform: process.platform, cwd: project, released });
  run("install", new Set());
  const skill = path.join(project, ".github", "skills", "ai-4-snow", "SKILL.md");
  const agentsMd = path.join(project, "AGENTS.md");
  const older = (file) => {
    const text = readFileSync(file, "utf8").replace(/<!-- ai-4-snow v\S+ /, "<!-- ai-4-snow v0.0.9 ");
    writeFileSync(file, text);
    return text;
  };
  const reference = path.join(path.dirname(skill), "glide-reference.md");
  const story = path.join(path.dirname(skill), "story.md");
  const forgeAll = () => [older(skill), older(agentsMd), older(reference), older(story)];
  const hashes = () =>
    new Set(
      [skill, reference, story].map((f) => readFileSync(f, "utf8").match(MARKER)[2]).concat(readFileSync(agentsMd, "utf8").match(/sha256:([0-9a-f]{64})/)[1]),
    );

  const forged = forgeAll();
  const refused = (action) => {
    const before = snapshot(project);
    if (action === "install") assert.throws(() => run(action, new Set()), /cannot be verified as a released copy; nothing was changed/);
    else {
      const out = run(action, new Set());
      assert.equal(out.changes.length, 0);
      assert.equal(out.skipped.filter((s) => /cannot be verified as a released copy/.test(s.reason) && /do not follow it/.test(s.reason)).length >= 4, true);
    }
    assert.deepEqual(snapshot(project), before);
  };
  refused("install");
  refused("uninstall");
  assert.equal(readFileSync(skill, "utf8"), forged[0]);
  assert.equal(readFileSync(agentsMd, "utf8"), forged[1]);

  const listed = hashes();
  assert.ok(
    run("install", listed).changes.some((c) => c.action === "update"),
    "a released older copy is replaced",
  );
  forgeAll();
  assert.ok(
    run("uninstall", hashes()).changes.some((c) => c.action === "remove" || c.action === "update"),
    "and removed",
  );
  assert.equal(existsSync(skill), false);
});
