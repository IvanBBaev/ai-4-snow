import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseOutput, wrapScript } from "../build/protocol.js";
import { createRuntime } from "../eval/fake-glide/index.mjs";
import { NODE_GUARD_FS, readLocalFile, RefusedFileError } from "../build/local-file.js";
// FIX-025's walk bounds and variables, read off the module so that this file also runs against a
// guard that has none (What reviews keep finding, 6: a new test fails without the change).
import * as localFile from "../build/local-file.js";
import { decodeScript, readStdin } from "../build/script-input.js";
import { runCli, testEnv, writeInstance } from "./support/cli.mjs";
import { fakeFetch, scriptResult, scriptsBackground } from "./support/fake-fetch.mjs";
import { tempDir } from "./support/tmp.mjs";

const SOURCE = "return 'Иван';";
const utf16le = (text) => Buffer.from(text, "utf16le");
const FIXTURES = {
  utf8: Buffer.from(SOURCE, "utf8"),
  "utf8-bom": Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(SOURCE, "utf8")]),
  "utf16le-bom": Buffer.concat([Buffer.from([0xff, 0xfe]), utf16le(SOURCE)]),
  "utf16le-nobom": utf16le(SOURCE),
  "utf16be-bom": Buffer.concat([Buffer.from([0xfe, 0xff]), utf16le(SOURCE).swap16()]),
};
// "return 'Иван';" in Windows-1251, as PowerShell 5.1 Set-Content writes it.
const CP1251 = Buffer.concat([Buffer.from("return '"), Buffer.from([0xc8, 0xe2, 0xe0, 0xed]), Buffer.from("';")]);

function devEnv() {
  const env = testEnv();
  writeInstance(env, "dev");
  return env;
}

const RUN = ["run", "-i", "dev", "--no-discover", "--no-history"];

test("UTF-8, UTF-8+BOM, UTF-16LE/BE+BOM and UTF-16LE without BOM decode to the same script", () => {
  for (const [name, bytes] of Object.entries(FIXTURES)) assert.equal(decodeScript(bytes), SOURCE, name);
});

test("a legacy code page input is refused with the re-save hint", async () => {
  assert.throws(
    () => decodeScript(CP1251),
    (error) => error.failure === "input" && /re-save as UTF-8/.test(error.hint),
  );
  const instance = fakeFetch({});
  const { exit, json } = await runCli(RUN, { env: devEnv(), fetchImpl: instance.fetchImpl, stdin: CP1251 });
  assert.equal(exit, 64);
  assert.equal(json.failure, "input");
  assert.match(json.hint, /re-save as UTF-8/);
  assert.deepEqual(instance.log(), []);
});

test("CRLF is normalised and a throw on line 3 reports line 3", () => {
  const script = decodeScript(Buffer.from("var a = 1;\r\nvar b = 2;\r\nthrow new Error('boom');\r\n"));
  assert.ok(!script.includes("\r"));
  const nonce = "0123456789abcdef0123456789abcdef";
  // The fake instance evaluates it under the file name "script", so the stack frames read "script:<line>" as on the instance.
  const printed = createRuntime().run(wrapScript(script, nonce)).output;
  const parsed = parseOutput(printed, nonce);
  assert.equal(parsed.error?.message, "boom");
  assert.equal(parsed.error?.line, 3);
});

test("no file and a TTY stdin exits 64 at once instead of waiting for input", async () => {
  const neverEnds = { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) };
  let timer;
  const timeout = new Promise((resolve) => (timer = setTimeout(resolve, 1000, "timed out")));
  const result = await Promise.race([runCli(RUN, { env: devEnv(), stdin: neverEnds, stdinIsTTY: true, fetchImpl: fakeFetch({}).fetchImpl }), timeout]);
  clearTimeout(timer);
  assert.notEqual(result, "timed out");
  assert.equal(result.exit, 64);
  assert.equal(result.json.failure, "usage");
  assert.match(result.json.message, /pass a script file or pipe one/);
});

test("a piped UTF-16LE CRLF script given as - runs through main decoded", async () => {
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const stdin = Buffer.concat([Buffer.from([0xff, 0xfe]), utf16le("var n = 1;\r\nreturn 'Иван';\r\n")]);
  const { exit, json } = await runCli(["run", "-", ...RUN.slice(1)], { env: devEnv(), fetchImpl: instance.fetchImpl, stdin });
  assert.equal(exit, 0);
  assert.equal(json.result, 1);
  const posted = instance.calls[2].body.get("script");
  assert.ok(posted.includes('"body":"var n = 1;\\nreturn \'Иван\';\\n"'));
  assert.ok(!posted.includes("\r"));
});

test("stdin above 5 MB exits 64", async () => {
  const { exit, json } = await runCli(RUN, { env: devEnv(), fetchImpl: fakeFetch({}).fetchImpl, stdin: Buffer.alloc(6 * 1024 * 1024, "a") });
  assert.equal(exit, 64);
  assert.equal(json.failure, "input");
  assert.match(json.message, /larger than 5 MB/);
});

test("readStdin stops at the first chunk over the limit", async () => {
  let pulled = 0;
  async function* chunks() {
    for (;;) {
      pulled++;
      yield Buffer.alloc(4);
    }
  }
  await assert.rejects(readStdin(chunks(), 10), (error) => error.failure === "input");
  assert.equal(pulled, 3);
});

test("an empty or whitespace-only script exits 64", async () => {
  for (const stdin of ["", " \r\n\t", Buffer.from([0xef, 0xbb, 0xbf, 0x0a])]) {
    const { exit, json } = await runCli(RUN, { env: devEnv(), fetchImpl: fakeFetch({}).fetchImpl, stdin });
    assert.equal(exit, 64);
    assert.equal(json.message, "the script is empty");
  }
});

// ---------------------------------------------------------------------------------------
// The local-file guard (B-251): check, run and --file never read ai-4-snow's folders,
// credential folders or secret files, whatever the path, and print nothing of a refused file.

const SECRET = "SECRET-b251-4711";

/** Writes `text` to `file`, creating its folders; returns the path. */
function put(file, text = `var a = 1;\nSN_PASSWORD=${SECRET} !\n`) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

/** Makes a link; false where the OS does not allow it (symlinks need a privilege on Windows). */
function made(link) {
  try {
    link();
    return true;
  } catch {
    return false;
  }
}

/** The general hint of a refused file: what is never read, and the way out (FIX-025). */
const REFUSED_HINT =
  /never reads its own folders, hidden entries of a home folder .*; copy your own script or data file into the project \(for example \.ai4snow\/\)/;

async function refused(argv, env, reason, hint = REFUSED_HINT, cwd = undefined) {
  const instance = fakeFetch({});
  const out = await runCli(argv, { env, fetchImpl: instance.fetchImpl, ...(cwd ? { cwd: () => cwd } : {}) });
  assert.equal(out.exit, 64, `${argv.join(" ")}: ${out.stdout}`);
  assert.equal(out.json.failure, "input");
  assert.match(out.json.message, reason, argv.join(" "));
  assert.match(out.json.hint, hint);
  assert.ok(!`${out.stdout}${out.stderr}`.includes(SECRET), `${argv.join(" ")}: nothing of the file is printed`);
  assert.deepEqual(instance.calls, []);
}

test("check, run and --file refuse ai-4-snow's folders, ~/.ssh, ~/.aws, AI4SNOW_* paths and secret file names", async () => {
  const home = tempDir("ai4snow-home-");
  const env = { ...devEnv(), HOME: home, USERPROFILE: home, AI4SNOW_DATA: tempDir("ai4snow-data-"), AI4SNOW_RECORD_DIR: tempDir("ai4snow-rec-") };
  const work = tempDir("ai4snow-work-");
  const script = put(path.join(work, "q.js"), "return 1;");
  const cases = [
    [path.join(env.AI4SNOW_HOME, "instances", "dev.env"), /name marks a secret file \(dev\.env\)/],
    [put(path.join(env.AI4SNOW_HOME, "notes.txt")), /in ai-4-snow's config folder/],
    [put(path.join(env.AI4SNOW_DATA, "history", "dev.jsonl")), /in ai-4-snow's data folder/],
    // The default folders stay protected while AI4SNOW_HOME points elsewhere.
    [put(path.join(home, ".config", "ai-4-snow", "instances", "old.txt")), /in ai-4-snow's (old )?config folder/],
    [put(path.join(home, ".ssh", "id_ed25519")), /in ~\/\.ssh/],
    [put(path.join(home, ".aws", "credentials")), /in ~\/\.aws/],
    [put(path.join(env.AI4SNOW_RECORD_DIR, "x.js")), /in the path set in AI4SNOW_RECORD_DIR/],
    ...[".env", ".env.local", ".envrc", "prod.env", "Server.PEM", "id.key", ".netrc", "_netrc", ".git-credentials", ".npmrc"].map((name) => [
      put(path.join(work, name)),
      /name marks a secret file/,
    ]),
  ];
  for (const [file, reason] of cases) {
    await refused(["check", file], env, reason);
    await refused(["run", script, "-i", "dev", "--file", `p=${file}`], env, reason);
  }
  await refused(["run", path.join(env.AI4SNOW_HOME, "instances", "dev.env"), "-i", "dev", "--dry-run"], env, /secret file/);
});

// ---------------------------------------------------------------------------------------
// FIX-025: every hidden entry directly below a home, the credential stores and files wherever
// their variables put them, and where the stores' links lead; while a store cannot be walked
// whole, only the working folder's .ai4snow folder.

test("check, run and --file refuse every hidden entry directly below each home and all below it, but .ai4snow; a project's files still pass (FIX-025)", async () => {
  const home = tempDir("ai4snow-home-");
  // USERPROFILE need not be HOME (MSYS2 or Cygwin on Windows): the entries below both are refused.
  const profile = tempDir("ai4snow-profile-");
  const env = { ...devEnv(), HOME: home, USERPROFILE: profile };
  const work = path.join(home, "src", "app");
  const script = put(path.join(work, ".ai4snow", "q.js"), "return 1;");
  const cases = [
    [put(path.join(home, ".bash_history")), /it is ~\/\.bash_history \(a hidden entry of the home folder\)$/],
    [put(path.join(home, ".terraform.d", "credentials.tfrc.json")), /it is in ~\/\.terraform\.d \(a hidden entry of the home folder\)$/],
    [put(path.join(home, ".local", "share", "app", "token.txt")), /it is in ~\/\.local \(a hidden entry of the home folder\)$/],
    [put(path.join(home, ".config", "app", "settings.json")), /it is in ~\/\.config \(a hidden entry of the home folder\)$/],
    // A name that only starts like a store's is a hidden entry of its own.
    [put(path.join(home, ".kube2", "config")), /it is in ~\/\.kube2 \(a hidden entry of the home folder\)$/],
    [put(path.join(profile, ".vault-token")), /it is ~\/\.vault-token \(a hidden entry of the home folder\)$/],
  ];
  for (const [file, reason] of cases) {
    await refused(["check", file], env, reason);
    await refused(["run", file, "-i", "dev", "--dry-run"], env, reason);
    await refused(["run", script, "-i", "dev", "--file", `p=${file}`], env, reason);
  }
  // ~/.ai4snow is the one hidden entry read: the scratch folder of an agent that works in the home.
  put(path.join(home, ".ai4snow", "q.js"), "return 1;");
  assert.equal((await runCli(["check", ".ai4snow/q.js"], { env, cwd: () => home })).exit, 0, "~/.ai4snow/q.js");
  // A project below the home is read as before, its own hidden folders included.
  for (const file of [put(path.join(work, "src", "q.js"), "return 1;"), put(path.join(work, ".github", "q.js"), "return 1;")]) {
    assert.equal((await runCli(["check", file], { env })).exit, 0, file);
  }
  put(path.join(work, ".ai4snow", "data.txt"), "a,b\n");
  assert.equal((await runCli(["check", ".ai4snow/q.js"], { env, cwd: () => work })).exit, 0, "check of a script in .ai4snow/");
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const ran = await runCli(["run", ".ai4snow/q.js", ...RUN.slice(1), "--file", "p=.ai4snow/data.txt"], { env, cwd: () => work, fetchImpl: instance.fetchImpl });
  assert.equal(ran.exit, 0, ran.stdout);
  assert.equal(ran.json.result, 1);
});

test("check, run and --file refuse the credential stores below each home and below %APPDATA%, named as stores (FIX-025)", async () => {
  const home = tempDir("ai4snow-home-");
  const profile = tempDir("ai4snow-profile-");
  const roaming = tempDir("ai4snow-appdata-");
  const env = { ...devEnv(), HOME: home, USERPROFILE: profile, APPDATA: roaming };
  const script = put(path.join(tempDir("ai4snow-work-"), "q.js"), "return 1;");
  const cases = [
    [put(path.join(home, ".config", "gcloud", "application_default_credentials.json")), /it is in ~\/\.config\/gcloud \(a credential store\)$/],
    [put(path.join(home, ".azure", "msal_token_cache.json")), /it is in ~\/\.azure \(a credential store\)$/],
    [put(path.join(home, ".kube", "config")), /it is in ~\/\.kube \(a credential store\)$/],
    [put(path.join(home, ".docker", "config.json")), /it is in ~\/\.docker \(a credential store\)$/],
    [put(path.join(home, ".gnupg", "trustdb.gpg")), /it is in ~\/\.gnupg \(a credential store\)$/],
    [put(path.join(home, ".config", "gh", "hosts.yml")), /it is in ~\/\.config\/gh \(a credential store\)$/],
    [put(path.join(profile, ".docker", "config.json")), /it is in ~\/\.docker \(a credential store\)$/],
    [put(path.join(roaming, "gcloud", "credentials.db")), /it is in %APPDATA%\\gcloud \(a credential store\)$/],
    [put(path.join(roaming, "gnupg", "pubring.kbx")), /it is in %APPDATA%\\gnupg \(a credential store\)$/],
    [put(path.join(roaming, "GitHub CLI", "hosts.yml")), /it is in %APPDATA%\\GitHub CLI \(a credential store\)$/],
    // The default below each home stays refused while APPDATA points elsewhere.
    [put(path.join(home, "AppData", "Roaming", "GitHub CLI", "hosts.yml")), /it is in %APPDATA%\\GitHub CLI \(a credential store\)$/],
    [put(path.join(profile, "AppData", "Roaming", "gcloud", "credentials.db")), /it is in %APPDATA%\\gcloud \(a credential store\)$/],
  ];
  for (const [file, reason] of cases) {
    await refused(["check", file], env, reason);
    await refused(["run", file, "-i", "dev", "--dry-run"], env, reason);
    await refused(["run", script, "-i", "dev", "--file", `p=${file}`], env, reason);
  }
  // Only the store itself: a folder beside it whose name starts like it is read.
  assert.equal((await runCli(["check", put(path.join(roaming, "GitHub CLI2", "q.js"), "return 1;")], { env })).exit, 0);
});

test("check, run and --file refuse what each credential variable names, wherever it is: the files of KUBECONFIG and of eight more, the folders of five, and gh's below XDG_CONFIG_HOME (FIX-025)", async () => {
  const stores = tempDir("ai4snow-stores-");
  const work = tempDir("ai4snow-work-");
  const files = {
    AWS_SHARED_CREDENTIALS_FILE: path.join(stores, "aws", "credentials"),
    AWS_CONFIG_FILE: path.join(stores, "aws", "config"),
    AWS_WEB_IDENTITY_TOKEN_FILE: path.join(stores, "eks", "token"),
    GOOGLE_APPLICATION_CREDENTIALS: path.join(stores, "gcp", "service-account.json"),
    REGISTRY_AUTH_FILE: path.join(stores, "containers", "auth.json"),
    PGPASSFILE: path.join(stores, "pg", "pass.conf"),
    TF_CLI_CONFIG_FILE: path.join(stores, "terraform", "cli.tfrc"),
    // npm reads its variables in any letter case, and sets them in lower case for what it runs.
    npm_config_userconfig: path.join(stores, "npm", "user.cfg"),
  };
  const env = {
    ...devEnv(),
    ...files,
    // A relative entry of the list starts at the working folder.
    KUBECONFIG: [path.join(stores, "kube", "prod.yaml"), path.join("conf", "kubeconfig")].join(path.delimiter),
    DOCKER_CONFIG: path.join(stores, "docker"),
    GNUPGHOME: path.join(stores, "gnupg"),
    GH_CONFIG_DIR: path.join(stores, "gh"),
    CLOUDSDK_CONFIG: path.join(stores, "gcloud"),
    AZURE_CONFIG_DIR: path.join(stores, "azure"),
    XDG_CONFIG_HOME: path.join(stores, "xdg"),
    // Only the variables the guard lists count: a project's own *_FILE names its data.
    DATA_FILE: path.join(work, "data.csv"),
  };
  const script = put(path.join(work, "q.js"), "return 1;");
  const relative = put(path.join(work, "conf", "kubeconfig"), "return 1;");
  const cases = [
    [put(path.join(stores, "kube", "prod.yaml")), /it is a file KUBECONFIG names \(a credential file\)$/],
    [relative, /it is a file KUBECONFIG names \(a credential file\)$/],
    ...Object.entries(files).map(([name, file]) => [put(file), new RegExp(`it is a file ${name.toUpperCase()} names \\(a credential file\\)$`)]),
    [put(path.join(stores, "docker", "config.json")), /it is in the folder DOCKER_CONFIG names \(a credential store\)$/],
    [put(path.join(stores, "gnupg", "pubring.kbx")), /it is in the folder GNUPGHOME names \(a credential store\)$/],
    [put(path.join(stores, "gh", "hosts.yml")), /it is in the folder GH_CONFIG_DIR names \(a credential store\)$/],
    [put(path.join(stores, "gcloud", "credentials.db")), /it is in the folder CLOUDSDK_CONFIG names \(a credential store\)$/],
    [put(path.join(stores, "azure", "msal_token_cache.json")), /it is in the folder AZURE_CONFIG_DIR names \(a credential store\)$/],
    [put(path.join(stores, "xdg", "gh", "hosts.yml")), /it is in \$XDG_CONFIG_HOME\/gh \(a credential store\)$/],
  ];
  for (const [file, reason] of cases) {
    await refused(["check", file], env, reason, undefined, work);
    await refused(["run", file, "-i", "dev", "--dry-run"], env, reason, undefined, work);
    await refused(["run", script, "-i", "dev", "--file", `p=${file}`], env, reason, undefined, work);
  }
  // From another working folder the relative entry names another file, and this one is read.
  assert.equal((await runCli(["check", relative], { env, cwd: () => stores })).exit, 0);
  // A file a variable outside the list names is read, beside one the list names in its folder.
  put(env.DATA_FILE, "a,b\n");
  const instance = fakeFetch(scriptsBackground(scriptResult(1)));
  const ran = await runCli(["run", script, ...RUN.slice(1), "--file", `p=${env.DATA_FILE}`, "--file", `q=${put(path.join(stores, "aws", "notes.txt"), "x")}`], {
    env,
    fetchImpl: instance.fetchImpl,
  });
  assert.equal(ran.exit, 0, ran.stdout);
});

test("check, run and --file refuse ~/.config/git/credentials, $XDG_CONFIG_HOME/git/credentials and a .pypirc anywhere, as credential files (FIX-025)", async () => {
  const home = tempDir("ai4snow-home-");
  const xdg = tempDir("ai4snow-xdg-");
  const work = tempDir("ai4snow-work-");
  const env = { ...devEnv(), HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: xdg };
  const script = put(path.join(work, "q.js"), "return 1;");
  const cases = [
    [put(path.join(home, ".config", "git", "credentials")), /it is ~\/\.config\/git\/credentials \(a credential file\)$/],
    [put(path.join(xdg, "git", "credentials")), /it is \$XDG_CONFIG_HOME\/git\/credentials \(a credential file\)$/],
    [put(path.join(home, ".pypirc")), /its name marks a secret file \(\.pypirc\)$/],
    [put(path.join(work, "pkg", ".pypirc")), /its name marks a secret file \(\.pypirc\)$/],
  ];
  for (const [file, reason] of cases) {
    await refused(["check", file], env, reason);
    await refused(["run", file, "-i", "dev", "--dry-run"], env, reason);
    await refused(["run", script, "-i", "dev", "--file", `p=${file}`], env, reason);
  }
  // Only git's credential file: another file beside it is read.
  assert.equal((await runCli(["check", put(path.join(xdg, "git", "config"), "return 1;")], { env })).exit, 0);
});

test("a link out of a credential store is refused where it leads: a file, a folder, and a link in the folder it leads to (FIX-025)", async () => {
  const home = tempDir("ai4snow-home-");
  const elsewhere = tempDir("ai4snow-elsewhere-");
  const env = { ...devEnv(), HOME: home, USERPROFILE: home };
  const script = put(path.join(tempDir("ai4snow-work-"), "q.js"), "return 1;");
  for (const store of [".kube", ".aws", path.join(".config", "gcloud")]) mkdirSync(path.join(home, store), { recursive: true });
  const kubeconfig = put(path.join(elsewhere, "kubeconfig"));
  if (made(() => symlinkSync(kubeconfig, path.join(home, ".kube", "config")))) {
    await refused(["check", kubeconfig], env, /it is the target of a link in ~\/\.kube \(a credential store\)$/);
    await refused(["run", script, "-i", "dev", "--file", `p=${kubeconfig}`], env, /it is the target of a link in ~\/\.kube \(a credential store\)$/);
  }
  const credentials = put(path.join(elsewhere, "aws-credentials"));
  if (made(() => symlinkSync(credentials, path.join(home, ".aws", "credentials")))) {
    await refused(["run", credentials, "-i", "dev", "--dry-run"], env, /it is the target of a link in ~\/\.aws \(a credential store\)$/);
  }
  // gcloud's legacy_credentials linked to a folder: everything in it, and where a link in it leads.
  const adc = put(path.join(elsewhere, "creds", "account", "adc.json"));
  if (made(() => symlinkSync(path.join(elsewhere, "creds"), path.join(home, ".config", "gcloud", "legacy_credentials"), "junction"))) {
    await refused(["check", adc], env, /it is in the target of a link in ~\/\.config\/gcloud \(a credential store\)$/);
    const token = put(path.join(elsewhere, "token.json"));
    if (made(() => symlinkSync(token, path.join(elsewhere, "creds", "account", "token.json")))) {
      await refused(["check", token], env, /it is the target of a link in ~\/\.config\/gcloud \(a credential store\)$/);
    }
  }
  // Beside those targets a file is read.
  assert.equal((await runCli(["check", put(path.join(elsewhere, "notes.js"), "return 1;")], { env })).exit, 0);
});

test("a link to a store's file, a store that is a link, another letter case and a .. path are refused too (FIX-025)", async () => {
  const home = tempDir("ai4snow-home-");
  const roaming = tempDir("ai4snow-appdata-");
  // A .. in APPDATA is resolved like any other spelling of the folder.
  const env = { ...devEnv(), HOME: home, USERPROFILE: home, APPDATA: [roaming, "Local", ".."].join(path.sep) };
  const work = tempDir("ai4snow-work-");
  const kube = put(path.join(home, ".kube", "config"));
  const hosts = put(path.join(roaming, "GitHub CLI", "hosts.yml"));
  await refused(["check", hosts], env, /it is in %APPDATA%\\GitHub CLI \(a credential store\)$/);
  if (made(() => symlinkSync(kube, path.join(work, "kube.js")))) {
    await refused(["check", path.join(work, "kube.js")], env, /it is in ~\/\.kube \(a credential store\)$/);
    await refused(
      ["run", put(path.join(work, "q.js"), "return 1;"), "-i", "dev", "--file", `p=${path.join(work, "kube.js")}`],
      env,
      /it is in ~\/\.kube \(a credential store\)$/,
    );
  }
  if (made(() => symlinkSync(path.join(roaming, "GitHub CLI"), path.join(work, "gh"), "junction"))) {
    await refused(["check", path.join(work, "gh", "hosts.yml")], env, /it is in %APPDATA%\\GitHub CLI \(a credential store\)$/);
  }
  // A store kept elsewhere and linked into the home (a dotfiles manager): where it points is the store.
  const dotfiles = tempDir("ai4snow-dotfiles-");
  const docker = put(path.join(dotfiles, "docker", "config.json"));
  if (made(() => symlinkSync(path.join(dotfiles, "docker"), path.join(home, ".docker"), "junction"))) {
    await refused(["check", docker], env, /it is in ~\/\.docker \(a credential store\)$/);
    await refused(["check", path.join(home, ".docker", "config.json")], env, /it is in ~\/\.docker \(a credential store\)$/);
  }
  const pypirc = put(path.join(dotfiles, "pypirc"));
  if (made(() => symlinkSync(pypirc, path.join(home, ".pypirc")))) await refused(["check", pypirc], env, /it is ~\/\.pypirc \(a credential file\)$/);
  // A case-insensitive file system (macOS, Windows) opens a store under another spelling.
  for (const [file, reason] of [
    [path.join(home, ".KUBE", "config"), /it is in ~\/\.kube \(a credential store\)$/],
    [path.join(roaming, "github cli", "HOSTS.yml"), /it is in %APPDATA%\\GitHub CLI \(a credential store\)$/],
  ]) {
    if (existsSync(file)) await refused(["check", file], env, reason);
  }
  // A .. segment is refused as given, before it is resolved, also on its way into a store.
  for (const file of [[home, "src", "..", ".kube", "config"].join(path.sep), [work, "..", path.basename(home), ".kube", "config"].join(path.sep)]) {
    await refused(["check", file], env, /its path has a \.\. segment/, /name the file without \.\./);
  }
});

test("a store or home the guard cannot check whole leaves only the working folder's .ai4snow readable: a folder it cannot list, past a bound, or moved away during the walk (FIX-025)", () => {
  const home = tempDir("ai4snow-home-");
  const work = tempDir("ai4snow-work-");
  const env = { ...devEnv(), HOME: home, USERPROFILE: home };
  const plain = put(path.join(work, "plain.js"), "return 1;");
  const own = put(path.join(work, ".ai4snow", "q.js"), "return 2;");
  mkdirSync(path.join(home, ".kube"));
  const store = realpathSync.native(path.join(home, ".kube"));
  const below = (dir) => dir === store || dir.startsWith(`${store}${path.sep}`);
  const entry = (name, folder) => ({ name, isDirectory: () => folder, isSymbolicLink: () => false });
  const entries =
    (count, prefix = "f") =>
    () =>
      Array.from({ length: count }, (_, i) => entry(`${prefix}${i}`, false));
  const denied = () => {
    throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  };
  // `kube` lists the folders of ~/.kube, `homeList` the home; `more` replaces other calls of the file system.
  const read = (file, { kube = entries(0), homeList, ...more } = {}) =>
    readLocalFile(file, {
      env,
      platform: process.platform,
      cwd: work,
      fs: {
        ...NODE_GUARD_FS,
        list: (dir, limit) => (below(dir) ? kube(dir, limit) : dir === home && homeList ? homeList() : NODE_GUARD_FS.list(dir, limit)),
        ...more,
      },
    }).bytes.toString();
  const failsClosed =
    (reason, hint = /^copy the script or file into the working folder's \.ai4snow folder/) =>
    (error) =>
      error instanceof RefusedFileError && reason.test(error.reason) && hint.test(error.hint);
  // A folder it cannot list fails closed, unless this user cannot enter it either.
  assert.throws(
    () => read(plain, { kube: denied }),
    failsClosed(/^it may be the target of a link in ~\/\.kube \(a credential store\), which has a folder that cannot be listed$/),
  );
  assert.equal(read(own, { kube: denied }), "return 2;");
  assert.equal(read(plain, { kube: denied, stat: (file) => (file === `${store}${path.sep}.` ? denied() : NODE_GUARD_FS.stat(file)) }), "return 1;");
  // A folder that goes away while the store is walked is a change: the walk fails closed, and the
  // hint says to run the command again.
  const cache = put(path.join(store, "cache", "config"), "x");
  const moveAway = (dir, limit) => {
    const found = NODE_GUARD_FS.list(dir, limit);
    if (dir === store) renameSync(path.dirname(cache), path.join(work, "moved"));
    return found;
  };
  const restore = () => renameSync(path.join(work, "moved"), path.dirname(cache));
  assert.throws(
    () => read(plain, { kube: moveAway }),
    failsClosed(/^it may be the target of a link in ~\/\.kube \(a credential store\), which changed while it was checked$/, /^run the command again/),
  );
  restore();
  assert.equal(read(own, { kube: moveAway }), "return 2;");
  restore();
  assert.equal(read(plain, { kube: (dir, limit) => NODE_GUARD_FS.list(dir, limit) }), "return 1;");
  // A home that can be entered but not listed fails closed too, with a reason and a hint that name it.
  assert.throws(
    () => read(plain, { homeList: denied }),
    failsClosed(
      /^it may be the target of a link among the hidden entries of the home folder in HOME, which cannot be listed \(a hidden entry of the home folder\)$/,
      /\.ai4snow folder: while the home folder in HOME cannot be listed, ai-4-snow reads no other file$/,
    ),
  );
  assert.equal(read(own, { homeList: denied }), "return 2;");
  // At its entry bound a store is walked whole; one entry more, and only .ai4snow is read.
  const { STORE_WALK } = localFile;
  assert.equal(read(plain, { kube: entries(STORE_WALK.entries) }), "return 1;");
  const tooMany = new RegExp(`in ~/\\.kube \\(a credential store\\), which holds more than ${STORE_WALK.entries} entries to check$`);
  assert.throws(() => read(plain, { kube: entries(STORE_WALK.entries + 1) }), failsClosed(tooMany));
  assert.equal(read(own, { kube: entries(STORE_WALK.entries + 1) }), "return 2;");
  // The stores after a cut one are still walked: a link in ~/.docker into .ai4snow/ is refused there.
  mkdirSync(path.join(home, ".docker"));
  const linked = put(path.join(work, ".ai4snow", "docker.json"), `${SECRET}\n`);
  if (made(() => symlinkSync(linked, path.join(home, ".docker", "config.json")))) {
    assert.throws(
      () => read(linked, { kube: entries(STORE_WALK.entries + 1) }),
      (error) => error instanceof RefusedFileError && /^it is the target of a link in ~\/\.docker \(a credential store\)$/.test(error.reason),
    );
  }
  // Folders down to its depth bound are walked; a folder one level deeper fails closed.
  const nested = (levels) => (dir) => (path.relative(store, dir).split(path.sep).filter(Boolean).length < levels ? [entry("d", true)] : []);
  assert.equal(read(plain, { kube: nested(STORE_WALK.depth) }), "return 1;");
  assert.throws(
    () => read(plain, { kube: nested(STORE_WALK.depth + 1) }),
    failsClosed(new RegExp(`, which has folders more than ${STORE_WALK.depth} levels deep to check$`)),
  );
  assert.equal(read(own, { kube: nested(STORE_WALK.depth + 1) }), "return 2;");
  // A home is listed under the same entry bound.
  assert.equal(read(plain, { homeList: entries(STORE_WALK.entries, ".h") }), "return 1;");
  assert.throws(
    () => read(plain, { homeList: entries(STORE_WALK.entries + 1, ".h") }),
    failsClosed(
      new RegExp(
        `^it may be the target of a link among the hidden entries of the home folder in HOME, which holds more than ${STORE_WALK.entries} entries to check`,
      ),
      new RegExp(`while the home folder in HOME holds more than ${STORE_WALK.entries} entries, ai-4-snow reads no other file$`),
    ),
  );
});

test("on Windows HOMEDRIVE+HOMEPATH names a home too: its hidden entries and stores are refused (FIX-025)", () => {
  const home = tempDir("ai4snow-drive-");
  // Split as Windows sets the two (C: and \Users\…); elsewhere at the first folder, for the stand-in.
  const at = process.platform === "win32" ? 2 : home.indexOf(path.sep, 1);
  const options = {
    env: { AI4SNOW_HOME: tempDir("ai4snow-cli-"), HOMEDRIVE: home.slice(0, at), HOMEPATH: home.slice(at) },
    platform: "win32",
    cwd: tempDir("ai4snow-work-"),
  };
  for (const [file, reason] of [
    [put(path.join(home, ".kube", "config")), /^it is in ~\/\.kube \(a credential store\)$/],
    [put(path.join(home, ".vault-token")), /^it is ~\/\.vault-token \(a hidden entry of the home folder\)$/],
  ]) {
    assert.throws(
      () => readLocalFile(file, options),
      (error) => error instanceof RefusedFileError && reason.test(error.reason),
      file,
    );
    // Elsewhere than on Windows the two variables name no home.
    if (process.platform !== "win32") assert.ok(readLocalFile(file, { ...options, platform: "linux" }).bytes.length > 0, file);
  }
});

test("a project kept in a hidden folder of the home keeps its own .ai4snow folder; the rest of it, a store and a link's target stay refused (FIX-025)", async () => {
  const home = tempDir("ai4snow-home-");
  const env = { ...devEnv(), HOME: home, USERPROFILE: home };
  const project = path.join(home, ".local", "src", "app");
  const own = put(path.join(project, ".ai4snow", "q.js"), "return 1;");
  assert.equal((await runCli(["check", ".ai4snow/q.js"], { env, cwd: () => project })).exit, 0, "by its path from the project");
  assert.equal((await runCli(["check", own], { env, cwd: () => project })).exit, 0, "by its full path");
  const hidden = /it is in ~\/\.local \(a hidden entry of the home folder\)$/;
  await refused(["check", put(path.join(project, "src", "q.js"))], env, hidden, undefined, project);
  // From another working folder it is no scratch folder of that one.
  await refused(["check", own], env, hidden, undefined, home);
  // A project kept in a store gets nothing back, nor does the target of a store's link.
  const inStore = path.join(home, ".kube", "app");
  put(path.join(inStore, ".ai4snow", "q.js"), "return 1;");
  await refused(["check", ".ai4snow/q.js"], env, /it is in ~\/\.kube \(a credential store\)$/, undefined, inStore);
  mkdirSync(path.join(home, ".aws"));
  const linked = put(path.join(project, ".ai4snow", "aws-credentials"));
  if (made(() => symlinkSync(linked, path.join(home, ".aws", "credentials")))) {
    await refused(["check", ".ai4snow/aws-credentials"], env, /it is the target of a link in ~\/\.aws \(a credential store\)$/, undefined, project);
  }
});

test("a hidden entry of the home that links into the working folder's .ai4snow folder, or to it, is refused there; one above it is not (FIX-184)", async () => {
  const home = tempDir("ai4snow-home-");
  const env = { ...devEnv(), HOME: home, USERPROFILE: home };
  const work = tempDir("ai4snow-work-");
  const scratch = path.join(work, ".ai4snow");
  const own = put(path.join(scratch, "q.js"), "return 1;");
  const token = put(path.join(scratch, "token.txt"), `return 1; // ${SECRET}\n`);
  const inFolder = put(path.join(scratch, "sub", "deep", "data.txt"));
  const link = (target, name, type) => made(() => symlinkSync(target, path.join(home, name), type));
  const readable = async (file, cwd = work) => assert.equal((await runCli(["check", file], { env, cwd: () => cwd })).exit, 0, `${file} is read`);
  const every = async (file, reason, cwd = work) => {
    await refused(["check", file], env, reason, undefined, cwd);
    await refused(["run", file, "-i", "dev", "--dry-run"], env, reason, undefined, cwd);
    await refused(["run", ".ai4snow/q.js", "-i", "dev", "--file", `p=${file}`], env, reason, undefined, cwd);
  };
  await readable(".ai4snow/q.js");
  await readable(".ai4snow/token.txt");

  // An entry that links to a file of the folder: that file, by each of its paths, and no other.
  if (link(token, ".tool-token")) {
    const reason = /it is ~\/\.tool-token \(a hidden entry of the home folder\)$/;
    for (const file of [".ai4snow/token.txt", token, path.join(home, ".tool-token")]) await every(file, reason);
    const shouting = path.join(work, ".AI4SNOW", "TOKEN.txt");
    if (existsSync(shouting)) await refused(["check", shouting], env, reason, undefined, work);
    await readable(".ai4snow/q.js");
    await readable(own);
  }
  // An entry that links to a folder in it: everything below that folder.
  if (link(path.join(scratch, "sub"), ".tool-data", "junction")) {
    const reason = /it is in ~\/\.tool-data \(a hidden entry of the home folder\)$/;
    for (const file of [".ai4snow/sub/deep/data.txt", inFolder, path.join(home, ".tool-data", "deep", "data.txt")]) await every(file, reason);
    await readable(".ai4snow/q.js");
  }
  // An entry that links to the project, or to a folder above it, holds the scratch folder: it is read,
  // also by a path through that entry.
  const parent = tempDir("ai4snow-parent-");
  const project = path.join(parent, "app");
  const mine = put(path.join(project, ".ai4snow", "q.js"), "return 1;");
  if (link(project, ".app", "junction") && link(parent, ".projects", "junction")) {
    for (const file of [".ai4snow/q.js", mine, path.join(home, ".app", ".ai4snow", "q.js"), path.join(home, ".projects", "app", ".ai4snow", "q.js")]) {
      await readable(file, project);
    }
    await refused(["check", put(path.join(project, "q.js"))], env, /\(a hidden entry of the home folder\)$/, undefined, project);
  }
  // A project in a hidden folder of the home keeps its folder, but for what another entry links to.
  const kept = path.join(home, ".local", "app");
  put(path.join(kept, ".ai4snow", "q.js"), "return 1;");
  await readable(".ai4snow/q.js", kept);
  const session = put(path.join(kept, ".ai4snow", "session.txt"));
  if (link(session, ".session")) {
    await refused(["check", ".ai4snow/session.txt"], env, /it is ~\/\.session \(a hidden entry of the home folder\)$/, undefined, kept);
    await readable(".ai4snow/q.js", kept);
  }
  // An entry that links to the scratch folder itself: all of it.
  if (link(scratch, ".notes", "junction")) await every(".ai4snow/q.js", /it is in ~\/\.notes \(a hidden entry of the home folder\)$/);
});

test("a hidden entry of the home mounted at or in the working folder's .ai4snow folder is refused there; one mounted above it is not (FIX-184)", () => {
  const home = tempDir("ai4snow-home-");
  const env = { AI4SNOW_HOME: tempDir("ai4snow-cli-"), HOME: home, USERPROFILE: home };
  const work = tempDir("ai4snow-work-");
  const scratch = path.join(work, ".ai4snow");
  const own = put(path.join(scratch, "q.js"), "return 1;");
  const inFolder = put(path.join(scratch, "sub", "data.txt"));
  put(path.join(home, ".notes", "x.txt"), "x");
  const token = put(path.join(home, ".token"), "x");
  const real = (file) => realpathSync.native(file);
  // Stands in for a bind mount: the entry's resolved path stays its own, and its device and inode are
  // those of the folder or file it is mounted at.
  const read = (file, mounts = [], list = NODE_GUARD_FS.list, more = {}) => {
    const at = new Map(mounts.map(([entry, target]) => [real(entry), real(target)]));
    return readLocalFile(file, {
      env,
      platform: process.platform,
      cwd: work,
      fs: { ...NODE_GUARD_FS, list, stat: (name) => NODE_GUARD_FS.stat(at.get(name) ?? name), ...more },
    }).bytes.toString();
  };
  const refuses = (reason) => (error) => error instanceof RefusedFileError && reason.test(error.reason);
  const notes = path.join(home, ".notes");
  const inNotes = refuses(/^it is in ~\/\.notes \(a hidden entry of the home folder\)$/);
  assert.equal(read(own), "return 1;");
  assert.throws(() => read(own, [[notes, scratch]]), inNotes, "at the folder");
  assert.throws(() => read(inFolder, [[notes, path.join(scratch, "sub")]]), inNotes, "at a folder in it");
  assert.equal(read(own, [[notes, path.join(scratch, "sub")]]), "return 1;", "beside that folder");
  assert.throws(() => read(own, [[token, own]]), refuses(/^it is ~\/\.token \(a hidden entry of the home folder\)$/), "at a file in it");
  // Above the scratch folder the entry holds the project, which keeps that folder.
  assert.equal(read(own, [[notes, work]]), "return 1;", "at the working folder");
  assert.equal(read(own, [[notes, path.dirname(work)]]), "return 1;", "above the working folder");
  assert.throws(() => read(put(path.join(work, "q.js")), [[notes, work]]), inNotes, "outside the scratch folder");
  // A store's link to the same folder above it is still found behind the entry that is passed over.
  mkdirSync(path.join(home, ".kube"));
  const vault = tempDir("ai4snow-vault-");
  if (made(() => symlinkSync(vault, path.join(home, ".kube", "cache"), "junction"))) {
    assert.throws(
      () =>
        read(own, [
          [notes, work],
          [vault, work],
        ]),
      refuses(/^it is in the target of a link in ~\/\.kube \(a credential store\)$/),
    );
  }
  // An entry the listing did not return is still known by a path that goes through it.
  const bare = (dir, limit) => (dir === home ? [] : NODE_GUARD_FS.list(dir, limit));
  if (made(() => symlinkSync(path.join(scratch, "sub"), path.join(home, ".data"), "junction"))) {
    const inData = refuses(/^it is in ~\/\.data \(a hidden entry of the home folder\)$/);
    const through = path.join(home, ".data", "data.txt");
    assert.throws(() => read(through, [], bare), inData);
    // Nor is it passed over when where it leads cannot be found out.
    const unresolved = (name) => {
      if (name === path.join(home, ".data")) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
      return NODE_GUARD_FS.realpath(name);
    };
    assert.throws(() => read(through, [], bare, { realpath: unresolved }), inData, "an entry that cannot be resolved");
    // Where the file system gives no inode number, the resolved path alone refuses the link's target.
    const noInode = (stat) => Object.create(stat, { ino: { value: 0n } });
    const without = {
      stat: (name) => noInode(NODE_GUARD_FS.stat(name)),
      lstat: (name) => noInode(NODE_GUARD_FS.lstat(name)),
      fstat: (fd) => noInode(NODE_GUARD_FS.fstat(fd)),
    };
    assert.throws(() => read(inFolder, [], NODE_GUARD_FS.list, without), inData, "without inode numbers");
    assert.equal(read(own, [], NODE_GUARD_FS.list, without), "return 1;", "another file without inode numbers");
  }
});

test("the hint, SECURITY.md, README, docs/agents.md and the threat model name every variable whose place the guard refuses (FIX-025)", async () => {
  const { CREDENTIAL_VARIABLES } = localFile;
  const env = devEnv();
  const { json } = await runCli(["check", put(path.join(env.AI4SNOW_HOME, "notes.txt"))], { env });
  const read = (...parts) => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", ...parts), "utf8");
  const security = read("SECURITY.md");
  const places = {
    "the hint": json.hint,
    "SECURITY.md's summary": security.slice(security.indexOf("- **No local secret file"), security.indexOf("- **Supply chain.**")),
    "SECURITY.md's local files": security.slice(security.indexOf("### Local files the CLI reads"), security.indexOf("### Rollback")),
    README: read("README.md"),
    "docs/agents.md": read("docs", "agents.md"),
    "docs/threat-model.md": read("docs", "threat-model.md"),
  };
  for (const [place, text] of Object.entries(places)) {
    for (const name of CREDENTIAL_VARIABLES) assert.ok(text.includes(name), `${place} names ${name}`);
  }
});

test("a path with a .. segment is refused as given, before it is resolved: the script of check and run, and --file (OD-37)", async () => {
  const env = devEnv();
  const work = tempDir("ai4snow-work-");
  const script = put(path.join(work, "q.js"), "return 1;");
  put(path.join(work, "sub", "x.js"), "return 2;");
  const parent = /its path has a \.\. segment/;
  const without = /name the file without \.\.: a path from the working folder down, or an absolute one/;
  for (const file of ["../q.js", "sub/../q.js", ".ai4snow/../q.js", [work, "sub", "..", "q.js"].join(path.sep), [work, "sub", ".."].join(path.sep)]) {
    await refused(["check", file], env, parent, without);
    await refused(["run", file, "-i", "dev", "--dry-run"], env, parent, without);
    await refused(["run", script, "-i", "dev", "--file", `p=${file}`], env, parent, without);
    assert.throws(
      () => readLocalFile(file, { env, platform: process.platform, cwd: path.join(work, "sub") }),
      (error) => error instanceof RefusedFileError && parent.test(error.reason),
      file,
    );
  }
  // Only a whole segment counts: dots inside a name are fine.
  const dotted = put(path.join(work, "v1..2", "..q.js"), "return 3;");
  assert.equal(readLocalFile(path.relative(work, dotted), { env, platform: process.platform, cwd: work }).bytes.toString(), "return 3;");
});

test("a file read says whether it is in the working folder's .ai4snow folder, whose lines findings may show (OD-37)", () => {
  const env = devEnv();
  const work = tempDir("ai4snow-work-");
  const read = (file, cwd = work) => readLocalFile(file, { env, platform: process.platform, cwd }).scratch;
  const own = put(path.join(work, ".ai4snow", "deep", "q.js"), "return 1;");
  assert.equal(read(".ai4snow/deep/q.js"), true, "relative to the working folder");
  assert.equal(read(own), true, "absolute");
  assert.equal(read(put(path.join(work, "q.js"), "return 1;")), false, "the working folder itself");
  assert.equal(read(own, path.join(work, ".ai4snow")), false, "another working folder's .ai4snow is not this one's");
  const other = tempDir("ai4snow-other-");
  assert.equal(read(put(path.join(other, ".ai4snow", "q.js"), "return 1;")), false, "another project's .ai4snow");
  // A case-insensitive file system (macOS, Windows) names the folder under another spelling too.
  const shouting = path.join(work, ".AI4SNOW", "deep", "q.js");
  if (existsSync(shouting)) assert.equal(read(shouting), true, "other letter case");
  // A .ai4snow folder that is a link shows nothing, even for a file reached by its own path.
  const linked = tempDir("ai4snow-linked-");
  if (made(() => symlinkSync(path.join(other, ".ai4snow"), path.join(linked, ".ai4snow"), "junction"))) {
    assert.equal(read(path.join(other, ".ai4snow", "q.js"), linked), false, "the working folder's .ai4snow is a link");
  }
});

test("links, hard links, other spellings, devices and a .ai4snow path that leaves the folder are refused too", async () => {
  const env = devEnv();
  const profile = path.join(env.AI4SNOW_HOME, "instances", "dev.env");
  const notes = put(path.join(env.AI4SNOW_HOME, "notes.txt"));
  const work = tempDir("ai4snow-work-");
  const scratch = path.join(work, ".ai4snow");
  const own = put(path.join(scratch, "q.js"), "return 1;");
  const plain = put(path.join(work, "plain.js"), "return 2;");
  for (const file of [own, plain]) assert.equal((await runCli(["check", file], { env })).exit, 0, `${file} is read`);

  const inside = /inside the \.ai4snow folder, with no links in its path/;
  // Any file with other hard links: one of its names may be a secret file's, wherever it is.
  const copy = /pass a plain copy of your own file instead/;
  if (made(() => linkSync(profile, path.join(work, "hard.js")))) {
    await refused(["check", path.join(work, "hard.js")], env, /other hard links \(2 names in all\)/, copy);
    await refused(["run", own, "-i", "dev", "--file", `p=${path.join(work, "hard.js")}`], env, /other hard links/, copy);
  }
  if (made(() => linkSync(put(path.join(work, ".env"), `KEY=${SECRET}\n`), path.join(work, "notes.js")))) {
    await refused(["check", path.join(work, "notes.js")], env, /other hard links/, copy);
  }
  if (made(() => linkSync(plain, path.join(scratch, "twin.js")))) await refused(["check", path.join(scratch, "twin.js")], env, /other hard links/, copy);
  if (made(() => symlinkSync(notes, path.join(work, "link.js")))) await refused(["check", path.join(work, "link.js")], env, /in ai-4-snow's config folder/);
  if (made(() => symlinkSync(profile, path.join(scratch, "p.js")))) await refused(["check", path.join(scratch, "p.js")], env, /secret file \(dev\.env\)/);
  if (made(() => symlinkSync(plain, path.join(scratch, "out.js"))))
    await refused(["check", path.join(scratch, "out.js")], env, /leaves the \.ai4snow folder/, inside);
  const other = tempDir("ai4snow-other-");
  if (made(() => symlinkSync(scratch, path.join(other, ".ai4snow"), "junction"))) {
    await refused(["check", path.join(other, ".ai4snow", "q.js")], env, /the \.ai4snow folder is a link/, inside);
  }
  // A case-insensitive file system (macOS, Windows) opens the folder under another spelling.
  const shouting = path.join(path.dirname(env.AI4SNOW_HOME), path.basename(env.AI4SNOW_HOME).toUpperCase(), "notes.txt");
  if (existsSync(shouting)) await refused(["check", shouting], env, /in ai-4-snow's config folder/);
  if (process.platform !== "win32") await refused(["check", "/dev/null"], env, /not a regular file/, /or - to read the script from stdin/);
  // A pipe is refused without waiting for a writer.
  const fifo = path.join(work, "pipe.js");
  if (process.platform !== "win32" && made(() => execFileSync("mkfifo", [fifo]))) await refused(["check", fifo], env, /not a regular file/, /stdin/);
});

test(
  "a file swapped for a link, a hard link or a pipe after its path was resolved is never read",
  { skip: process.platform === "win32" ? "symlinks and pipes" : false },
  () => {
    const env = devEnv();
    const profile = path.join(env.AI4SNOW_HOME, "instances", "dev.env");
    const target = put(path.join(tempDir("ai4snow-race-"), "q.js"), "return 1;");
    const real = realpathSync.native(target);
    const swaps = {
      link: () => symlinkSync(profile, target),
      "hard link": () => linkSync(profile, target),
      pipe: () => execFileSync("mkfifo", [target]),
    };
    for (const [name, swap] of Object.entries(swaps)) {
      put(target, "return 1;");
      let swapped = false;
      // The swap lands between the guard's realpath and its open, as a racing process would.
      const racing = {
        ...NODE_GUARD_FS,
        realpath: (file) => {
          const resolved = NODE_GUARD_FS.realpath(file);
          if (!swapped && resolved === real) {
            swapped = true;
            rmSync(target);
            swap();
          }
          return resolved;
        },
      };
      try {
        assert.throws(() => readLocalFile(target, { env, platform: process.platform, fs: racing }), RefusedFileError, name);
        assert.ok(swapped, name);
      } finally {
        rmSync(target, { force: true });
      }
    }
  },
);

test(
  "a link made to the opened file after the open is counted: a folder swapped back with a hard link in place is refused",
  { skip: process.platform === "win32" ? "symlinks" : false },
  () => {
    const home = tempDir("ai4snow-home-");
    const env = { ...devEnv(), HOME: home, USERPROFILE: home };
    const key = put(path.join(home, ".ssh", "id_test"), `${SECRET}\n`);
    const target = put(path.join(tempDir("ai4snow-race-"), "sub", "id_test"), "return 1;");
    const real = realpathSync.native(target);
    const sub = path.dirname(target);
    let step = 0;
    // A racer swaps the folder for a link to ~/.ssh before the open, then puts it back with a hard
    // link to the key in place before the path is checked again.
    const racing = {
      ...NODE_GUARD_FS,
      realpath: (file) => {
        const resolved = NODE_GUARD_FS.realpath(file);
        if (step === 0 && resolved === real) {
          step = 1;
          renameSync(sub, `${sub}.away`);
          symlinkSync(path.join(home, ".ssh"), sub);
        }
        return resolved;
      },
      fstat: (fd) => {
        const stat = NODE_GUARD_FS.fstat(fd);
        if (step === 1) {
          step = 2;
          rmSync(sub);
          mkdirSync(sub);
          linkSync(key, path.join(sub, "id_test"));
        }
        return stat;
      },
    };
    assert.throws(() => readLocalFile(target, { env, platform: process.platform, fs: racing }), /other hard links/);
    assert.equal(step, 2, "both swaps happened");
  },
);

test(
  "a file replaced by another after the open is never read: the path must still name the opened file",
  { skip: process.platform === "win32" ? "an open file cannot be replaced" : false },
  () => {
    const dir = tempDir("ai4snow-race-");
    const target = put(path.join(dir, "q.js"), "return 1;");
    const other = put(path.join(dir, "other.js"), "return 2;");
    let swapped = false;
    const racing = {
      ...NODE_GUARD_FS,
      fstat: (fd) => {
        const stat = NODE_GUARD_FS.fstat(fd);
        if (!swapped) {
          swapped = true;
          renameSync(other, target);
        }
        return stat;
      },
    };
    assert.throws(() => readLocalFile(target, { env: devEnv(), platform: process.platform, fs: racing }), /changed while it was checked/);
    assert.ok(swapped);
  },
);

test("a path whose last name is a link at both opens and a plain file at the re-check is refused: the path's own stat must be the opened file", () => {
  // As on Windows, where the open follows a link in the last name: a racer points it at a key for
  // both opens and puts a plain file there for the path's own stat and its realpath.
  const home = tempDir("ai4snow-home-");
  const env = { ...devEnv(), HOME: home, USERPROFILE: home };
  const key = put(path.join(home, ".ssh", "id_test"), `${SECRET}\n`);
  const target = put(path.join(tempDir("ai4snow-race-"), "q.js"), "return 1;");
  const real = realpathSync.native(target);
  const toggling = { ...NODE_GUARD_FS, open: (file, flags) => NODE_GUARD_FS.open(file === real ? key : file, flags) };
  assert.throws(() => readLocalFile(target, { env, platform: process.platform, fs: toggling }), /changed while it was checked/);
});

/** A copy of `stat` that reports `dev` as its device. */
const withDevice = (stat, dev) => Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { dev });

test("the path's own stat must show the opened file's device where a stat by path reports it, and its inode always", () => {
  const env = devEnv();
  const target = put(path.join(tempDir("ai4snow-device-"), "q.js"), "return 1;");
  const real = realpathSync.native(target);
  const fd = NODE_GUARD_FS.open(real, 0);
  const volume = NODE_GUARD_FS.fstat(fd).dev;
  NODE_GUARD_FS.close(fd);
  const read = (dev, pathDevice) =>
    readLocalFile(target, {
      env,
      platform: process.platform,
      fs: { ...NODE_GUARD_FS, pathDevice, lstat: (file) => (file === real ? withDevice(NODE_GUARD_FS.lstat(file), dev) : NODE_GUARD_FS.lstat(file)) },
    }).bytes.toString();
  assert.equal(read(volume | (0x5a5an << 32n), true), "return 1;", "a 64-bit volume serial whose low half is the descriptor's");
  assert.throws(() => read(volume ^ 1n, true), /changed while it was checked/, "a file with the same inode on another volume");
  // Windows before libuv 1.51: a stat by path has no usable device, and the inode decides.
  assert.equal(read(0n, false), "return 1;");
});

test("a short name the native resolver lengthens is the same folder, and a path's stat need not report the descriptor's device", () => {
  // As on a Windows runner with Node 22.13: TEMP and the home are reached through 8.3 names
  // (C:\Users\RUNNER~1) that GetFinalPathNameByHandle lengthens, and libuv before 1.51 reports the
  // upper half of a file's 128-bit id (0 on NTFS) as the device of a stat by path. Short names
  // cannot be made on macOS or Linux, so a stand-in for the file system plays them.
  const base = tempDir("ai4snow-8dot3-");
  const long = path.join(base, "runneradmin");
  const short = path.join(base, "RUNNER~1");
  const lengthen = (file) => (file === short || file.startsWith(`${short}${path.sep}`) ? `${long}${file.slice(short.length)}` : file);
  const byPath = (stat) => withDevice(stat, 0n);
  const windowsLike = {
    ...NODE_GUARD_FS,
    pathDevice: false,
    realpath: (file) => NODE_GUARD_FS.realpath(lengthen(file)),
    stat: (file) => byPath(NODE_GUARD_FS.stat(lengthen(file))),
    lstat: (file) => byPath(NODE_GUARD_FS.lstat(lengthen(file))),
    open: (file, flags) => NODE_GUARD_FS.open(lengthen(file), flags),
    readdir: (dir) => NODE_GUARD_FS.readdir(lengthen(dir)),
    list: (dir, limit) => NODE_GUARD_FS.list(lengthen(dir), limit),
  };
  const options = { env: { AI4SNOW_HOME: path.join(short, "a4s"), HOME: short, USERPROFILE: short }, platform: process.platform, fs: windowsLike };
  const script = put(path.join(long, "AppData", "Local", "Temp", "work", "q.js"), "return 1;");
  for (const file of [script, path.join(short, "AppData", "Local", "Temp", "work", "q.js")]) {
    assert.equal(readLocalFile(file, options).bytes.toString(), "return 1;", file);
  }
  const key = put(path.join(long, ".ssh", "id_test"), `${SECRET}\n`);
  const notes = put(path.join(long, "a4s", "notes.txt"));
  put(path.join(long, ".kube", "config"));
  put(path.join(long, "AppData", "Roaming", "GitHub CLI", "hosts.yml"));
  for (const [file, reason] of [
    [key, /in ~\/\.ssh/],
    [path.join(short, ".ssh", "id_test"), /in ~\/\.ssh/],
    [notes, /in ai-4-snow's config folder/],
    [path.join(short, "a4s", "notes.txt"), /in ai-4-snow's config folder/],
    [path.join(short, ".kube", "config"), /in ~\/\.kube/],
    [path.join(short, "AppData", "Roaming", "GitHub CLI", "hosts.yml"), /in %APPDATA%\\GitHub CLI/],
  ]) {
    assert.throws(
      () => readLocalFile(file, options),
      (error) => error instanceof RefusedFileError && reason.test(error.reason),
      file,
    );
  }
});
