// Pack smoke (B-103): packs the package (prepack rebuilds build/), installs the tarball
// globally into a temporary prefix and runs the installed shim in every shell it supports,
// with an empty AI4SNOW_HOME. Nothing contacts an instance.
//
//   npm run pack:smoke [-- --dir <parent> --shells bash,zsh,pwsh,powershell,cmd --keep]
//
// Without --shells, every shell found on this machine is used. With --shells, a missing
// shell is a failure (CI names the shells it expects).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";
const npmCli = process.env.npm_execpath;
if (!npmCli) {
  console.error("pack smoke: run it through npm (npm run pack:smoke)");
  process.exit(2);
}

const { values } = parseArgs({
  options: { dir: { type: "string" }, shells: { type: "string" }, keep: { type: "boolean", default: false } },
});

const script = (ext) => path.join(root, "scripts", `pack-smoke.${ext}`);
const posixScript = script("sh").replaceAll("\\", "/");
// On Windows, "bash" on PATH can be WSL's; use Git Bash, as GitHub's `shell: bash` does.
function bashPath() {
  if (!windows) return "bash";
  const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout?.trim();
  const gitBash = exec && path.resolve(exec, "..", "..", "..", "bin", "bash.exe");
  return gitBash && existsSync(gitBash) ? gitBash : "bash";
}
const bash = bashPath();
const SHELLS = {
  bash: { probe: [bash, ["-c", "exit 0"]], run: () => [bash, [posixScript]] },
  zsh: { probe: ["zsh", ["-c", "exit 0"]], run: () => ["zsh", [posixScript]] },
  pwsh: { probe: ["pwsh", ["-NoProfile", "-Command", "exit 0"]], run: () => ["pwsh", ["-NoProfile", "-NonInteractive", "-File", script("ps1")]] },
  powershell: {
    windowsOnly: true,
    probe: ["powershell", ["-NoProfile", "-Command", "exit 0"]],
    run: () => ["powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script("ps1")]],
  },
  cmd: { windowsOnly: true, probe: ["cmd.exe", ["/d", "/c", "exit 0"]], run: () => ["cmd.exe", ["/d", "/c", script("cmd")]] },
};

const required = values.shells
  ?.split(",")
  .map((name) => name.trim())
  .filter(Boolean);
for (const name of required ?? []) {
  if (!SHELLS[name]) {
    console.error(`pack smoke: unknown shell "${name}" (known: ${Object.keys(SHELLS).join(", ")})`);
    process.exit(2);
  }
}

function npm(args, cwd) {
  const result = spawnSync(process.execPath, [npmCli, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  if (result.status !== 0) throw new Error(`npm ${args.join(" ")} exited ${result.status}\n${result.stdout}`);
  return result.stdout;
}

const base = mkdtempSync(path.join(path.resolve(values.dir ?? process.env.RUNNER_TEMP ?? tmpdir()), "ai4snow-pack-"));
let failed = 0;
try {
  const version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
  // The repo's .npmrc sets ignore-scripts; prepack must run here.
  // Lifecycle banners may precede the JSON on some npm versions.
  const packOut = npm(["pack", "--json", "--ignore-scripts=false", "--pack-destination", base], root);
  const packed = JSON.parse(packOut.slice(packOut.search(/^\[/m)));
  const tarball = path.join(base, packed[0].filename);
  const prefix = path.join(base, "prefix");
  npm(["install", "--global", "--prefix", prefix, "--no-audit", "--no-fund", "--ignore-scripts", tarball], base);

  // Check the installed copy, including the front matter used for agent discovery.
  const modules = windows ? prefix : path.join(prefix, "lib");
  const skill = path.join("skills", "ai-4-snow", "SKILL.md");
  const installed = readFileSync(path.join(modules, "node_modules", "ai-4-snow", skill));
  if (!installed.equals(readFileSync(path.join(root, skill)))) throw new Error("Installed SKILL.md differs from the tested source");

  const bin = windows ? prefix : path.join(prefix, "bin");
  const home = path.join(base, "home");
  mkdirSync(home);
  const env = { ...process.env, AI4SNOW_HOME: home, AI4SNOW_EXPECT_VERSION: version };
  for (const key of Object.keys(env)) if (/^npm_/i.test(key)) delete env[key];
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  env[pathKey] = `${bin}${path.delimiter}${env[pathKey] ?? ""}`;

  console.log(`pack smoke: ${packed[0].filename} (${packed[0].entryCount} files) installed in ${prefix}`);
  for (const [name, shell] of Object.entries(SHELLS)) {
    const wanted = required ? required.includes(name) : !shell.windowsOnly || windows;
    if (!wanted) continue;
    const [probeCmd, probeArgs] = shell.probe;
    if (spawnSync(probeCmd, probeArgs, { stdio: "ignore" }).status !== 0) {
      if (required) {
        console.error(`pack smoke: ${name}: shell not found`);
        failed++;
      } else console.log(`pack smoke: ${name}: skipped (not installed)`);
      continue;
    }
    const [cmd, args] = shell.run();
    const result = spawnSync(cmd, args, { cwd: base, env, stdio: "inherit" });
    if (result.status === 0) console.log(`pack smoke: ${name}: ok`);
    else {
      console.error(`pack smoke: ${name}: FAILED (exit ${result.status ?? result.signal})`);
      failed++;
    }
  }
} catch (error) {
  console.error(`pack smoke: ${error.message}`);
  failed++;
} finally {
  if (values.keep) console.log(`pack smoke: kept ${base}`);
  else rmSync(base, { recursive: true, force: true, maxRetries: 3 });
}
process.exitCode = failed ? 1 : 0;
