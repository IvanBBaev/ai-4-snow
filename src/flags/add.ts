// `add`'s flags (B-919's flag file, Variant B) and the data class and role of a profile (B-271;
// OD-31 C6 and C13): what `add` records, `class --lower`, and the class and role every output shows.
//
// `add` at a terminal asks for the class and proposes one from the host (policy.ts's proposeClass);
// without a terminal it takes `--data-class`, else the class is `confidential` with a warning, never
// lower. Over a class record that cannot be read, `add` at a terminal shows it first and the person
// types the profile's name too (FIX-270). `--env` declares the environment's role. `class -i <name> --lower` lowers a class, changes
// the role or confirms both after a suspected clone: only for a person at a terminal, who types the
// profile's name. Both write the profile and the confirmed record (src/class-record.ts).

import { lstatSync, rmSync } from "node:fs";
import path from "node:path";
import {
  addInstance,
  instancesDir,
  listInstanceNames,
  loadProfileFlags,
  normalizeBaseUrl,
  profileHost,
  resolveInstanceName,
  setProfileClass,
  type Env,
} from "../config.js";
import {
  classRank,
  classState,
  higherClass,
  lowerClass,
  observeInstance,
  raiseStores,
  readClassRecord,
  withClassLock,
  writeClassRecord,
  type ClassRecord,
  type ClassState,
  type DeclaredClass,
  type Observed,
  type RaiseRecord,
  type RaiseResult,
  type ReadRecord,
  suspectedClone,
  unusableRecord,
} from "../class-record.js";
import { CliError, ConfigError, EXIT, UsageError } from "../errors.js";
import { HISTORY_VERSION, HistoryLockedError, newRunId, type ClassEntry } from "../history.js";
import { errnoCode, LocalIoError } from "../fs/errors.js";
import { stagedMode } from "../knowledge/staging.js";
import { heldFor, holderNoun, knowledgeDir, lockFile, type KnowledgeLockPurpose } from "../knowledge/store.js";
import { acquireLock, LockBusyError, LockLostError, namedHolder, takenOverText, type Lock, type LockInfo } from "../lock.js";
import type { AddOutput, ClassOutput } from "../output.js";
import {
  CLASS_DEFINITIONS,
  DATA_CLASSES,
  ENVIRONMENT_ROLES,
  isDataClass,
  isPdiHost,
  proposeClass,
  type DataClass,
  type EnvironmentRole,
  type Refusal,
} from "../policy.js";
import { notBuiltFlag } from "./not-built.js";

/** What a person's command reads of the CLI's streams. */
interface PersonIo {
  stdin: AsyncIterable<string | Uint8Array>;
  stdinIsTTY: boolean;
  stderr: { write(chunk: string): unknown };
}

interface ClassValues {
  "data-class"?: string | undefined;
  env?: string | undefined;
}

/** What `add` reads of the CLI's Context: a structural subset, so this file never imports cli.ts. */
export interface AddContext {
  /** The positional arguments: the instance name. */
  args: string[];
  values: ClassValues & { host?: string; user?: string; protected?: boolean; unprotected?: boolean; "custom-domain"?: boolean; writes?: string };
  deps: { env: Env; now: () => number };
  io: PersonIo;
  /** The data folder. */
  home: string;
}

/** Switched on by the item that builds what the flag asks for; no flag, variable or profile key does. */
export interface AddGates {
  /** `--writes story-only` (B-948, which also refuses `run --write` on such a profile). */
  writes: boolean;
}
export const ADD_GATES: Readonly<AddGates> = Object.freeze({ writes: false });

const CLASS_LIST = DATA_CLASSES.join("|");
const ROLE_LIST = ENVIRONMENT_ROLES.join("|");
export const ADD_USAGE = `add <name> --host <host> --user <user> [--data-class ${CLASS_LIST}] [--env ${ROLE_LIST}] [--unprotected] [--custom-domain]`;
export const CLASS_USAGE = `class -i <name> --lower [--data-class ${CLASS_LIST}] [--env ${ROLE_LIST}]`;

/** The roles that hold production data before a release (OD-31 C13): protected and `confidential`. */
const PRE_PRODUCTION: ReadonlySet<EnvironmentRole> = new Set(["uat", "staging"]);

function classFlag(values: ClassValues): DataClass | undefined {
  const given = values["data-class"];
  if (given === undefined) return undefined;
  const value = given.trim().toLowerCase();
  if (!isDataClass(value)) throw new UsageError(`--data-class takes ${DATA_CLASSES.join(", ")}, not "${given}"`);
  return value;
}

function roleFlag(values: ClassValues): EnvironmentRole | undefined {
  const given = values.env;
  if (given === undefined) return undefined;
  const role = ENVIRONMENT_ROLES.find((known) => known === given.trim().toLowerCase());
  if (!role) throw new UsageError(`--env takes ${ENVIRONMENT_ROLES.join(", ")}, not "${given}"`);
  return role;
}

/** Reads lines a person types, across several prompts. */
function lineReader(io: PersonIo): { ask: (prompt: string) => Promise<string>; close: () => Promise<void> } {
  const chunks = io.stdin[Symbol.asyncIterator]();
  const decoder = new TextDecoder();
  let held = "";
  return {
    ask: async (prompt) => {
      io.stderr.write(`${prompt}\n`);
      for (;;) {
        const end = held.indexOf("\n");
        if (end !== -1) {
          const line = held.slice(0, end).replace(/\r$/, "");
          held = held.slice(end + 1);
          return line.trim();
        }
        const next = await chunks.next();
        if (next.done) throw new UsageError("the input ended before an answer: nothing was changed");
        held += typeof next.value === "string" ? next.value : decoder.decode(next.value, { stream: true });
        if (held.length > 4096) throw new UsageError("the answer is too long: nothing was changed");
      }
    },
    close: async () => void (await chunks.return?.()),
  };
}

/** Asks for a class until one is typed (three times at most); an empty answer takes the proposal. */
async function askClass(
  ask: (prompt: string) => Promise<string>,
  offered: readonly DataClass[],
  proposal: DataClass | undefined,
  why: string,
): Promise<DataClass> {
  const choices = offered.map((dataClass) => `${dataClass}: ${CLASS_DEFINITIONS[dataClass]}`).join("; ");
  for (let attempt = 0; attempt < 3; attempt++) {
    const answer = (await ask(`The data class says what data the instance holds. ${choices}. Class${proposal ? ` [${proposal}${why}]` : ""}:`)).toLowerCase();
    if (answer === "" && proposal) return proposal;
    if (isDataClass(answer) && offered.includes(answer)) return answer;
  }
  throw new UsageError(`no class was chosen (${offered.join(", ")}): nothing was changed`);
}

/**
 * The class and role `add` records. At a terminal it asks, proposing what the role or the host suggests;
 * without one it takes `--data-class`, else `confidential` with a warning, never lower. At a terminal, `seen` is the
 * record an earlier profile of the name left, as the person was shown it: `add` changes nothing once it changed.
 */
export async function dataClass(
  ctx: AddContext,
  name: string,
  host: string,
): Promise<{ dataClass: DataClass; role: EnvironmentRole; warnings: string[]; seen?: string }> {
  const role = roleFlag(ctx.values) ?? "undeclared";
  const given = classFlag(ctx.values);
  if (!ctx.io.stdinIsTTY) {
    if (given) return { dataClass: given, role, warnings: [] };
    return {
      dataClass: "confidential",
      role,
      warnings: [`no --data-class was given, so "${name}" is confidential; a person lowers it with ai-4-snow class -i ${name} --lower`],
    };
  }
  const left = readClassRecord(ctx.home, name);
  const seen = JSON.stringify(left);
  // FIX-263: the production flag an earlier profile of this name met stays (OD-46): a person sees it before choosing.
  if (left.state === "ok" && (left.record.production !== undefined || left.record.confirmedProduction))
    ctx.io.stderr.write(
      `${name}: an earlier profile of this name met an instance that says it is production; while it says so, the class in force stays at least confidential\n`,
    );
  // FIX-270: a record that cannot be read counts as confidential until a person confirms a class knowing it, as at
  // `class --lower`: shown before the question, and confirmed by typing the profile's name.
  const unusable = left.state === "bad" ? left.why : undefined;
  if (unusable !== undefined)
    ctx.io.stderr.write(
      `${unusableRecord(name, unusable, "the class you confirm replaces it, with anything it held, such as a production flag or a suspected clone")}\n`,
    );
  // FIX-270 (folds FIX-NEW-add-terminal-clone-unshown): so does a suspected clone the record holds, which the confirmation
  // ends as `class --lower` does.
  const cloned = left.state === "ok" && left.record.clone !== undefined;
  if (cloned)
    ctx.io.stderr.write(
      `${suspectedClone(name, "the class you confirm is for the instance whose answer raised the suspicion, and until then the class in force stays confidential")}\n`,
    );
  const confirm = unusable !== undefined || cloned;
  if (given && !confirm) return { dataClass: given, role, warnings: [], seen };
  const reader = lineReader(ctx.io);
  try {
    let chosen = given;
    if (!chosen) {
      const copied = role === "uat" || role === "staging" || role === "clone";
      const proposal = copied ? "confidential" : proposeClass({ host })?.dataClass;
      const why = copied ? `, as its role is ${role}` : isPdiHost(host) ? ", a personal developer instance" : "";
      chosen = await askClass(reader.ask, DATA_CLASSES, proposal, why);
    }
    if (confirm) {
      const change = chosen === "confidential" ? "stays confidential" : `goes from confidential down to ${chosen} (${CLASS_DEFINITIONS[chosen]})`;
      const typed = await reader.ask(`${name} (${host}): the class ${change}, the role is ${role}. Type the profile's name to confirm:`);
      if (typed.toLowerCase() !== name.toLowerCase()) throw new UsageError("the name does not match: nothing was changed");
    }
    return { dataClass: chosen, role, warnings: [], seen };
  } finally {
    await reader.close();
  }
}

/** UAT and staging with real data are protected (OD-31 C13): refused for a profile that is not. */
function refuseUnprotected(dataClass: DataClass, role: EnvironmentRole, isProtected: boolean, fix: string): void {
  if (isProtected || dataClass !== "confidential" || !PRE_PRODUCTION.has(role)) return;
  throw new UsageError(`a ${role} instance with real data is protected: ${fix}`, "without real data its class is lower: --data-class internal, or synthetic");
}

/** The system call and the file of a failure that Node reports; undefined for any other error, such as a bug's. */
function systemFailure(error: unknown): string | undefined {
  const { syscall, path: file } = (error ?? {}) as { syscall?: unknown; path?: unknown };
  if (typeof syscall !== "string") return undefined;
  return `${syscall}${typeof file === "string" ? ` ${path.basename(file)}` : ""}: ${errnoCode(error)}`;
}

/**
 * Why `add` or `class` changed nothing, as a person can act on it: a lock that another command holds or took over (exit
 * 3), or a failure of the data or config folder (exit 64), never a bug's 70. Any other error stays what it is.
 */
function changeFailure(error: unknown, name: string, what: string): unknown {
  if (error instanceof LockBusyError || error instanceof HistoryLockedError || error instanceof LockLostError) {
    const { startedAt } = namedHolder(error.holder);
    const why = `another command is working on "${name}"${startedAt ? ` (since ${startedAt})` : ""}`;
    return new CliError(`${why}: ${what}`, EXIT.notSent, "busy", "run it again when that command is done");
  }
  const why = error instanceof LocalIoError ? error.message : error instanceof CliError ? undefined : systemFailure(error);
  if (why === undefined) return error;
  return new ConfigError(`${what}: ${why}`, "the data folder and the config folder must be writable, and the file named here not a link");
}

/** `--writes story-only`: refused until B-948 switches it on. */
function writesFlag(given: string | undefined, gates: Readonly<AddGates>): "story-only" | undefined {
  if (given === undefined) return undefined;
  if (!gates.writes) return notBuiltFlag("B-948", "add --writes");
  if (given !== "story-only") throw new UsageError(`--writes takes story-only, not "${given}"`);
  return given;
}

/**
 * Checks `add`'s flags, writes the instance file (protected unless --unprotected) and the record of
 * the confirmed class, and returns the document to print.
 */
export async function addCommand(ctx: AddContext, gates: Readonly<AddGates> = ADD_GATES): Promise<AddOutput> {
  const name = ctx.args[0]?.toLowerCase();
  const { host, user } = ctx.values;
  if (!name || !host || !user) throw new UsageError(`usage: ${ADD_USAGE}`);
  if (ctx.values.protected && ctx.values.unprotected) throw new UsageError("--protected and --unprotected exclude each other");
  const writes = writesFlag(ctx.values.writes, gates);
  const customDomain = Boolean(ctx.values["custom-domain"]);
  // Everything that can be refused is, before a person is asked anything.
  addInstance(name, host, user, true, ctx.deps.env, { customDomain, check: true });
  classFlag(ctx.values);
  // The host as every loader reads the profile back (FIX-245): the class proposal judges that one.
  const chosen = await dataClass(ctx, name, new URL(normalizeBaseUrl(host, { customDomain, label: "--host" })).host);
  const decide = (locked: boolean): { left: ReadRecord; confirmed: DataClass; warnings: string[] } => {
    // A record an earlier profile of this name left: without a person at a terminal its higher class stays.
    const left = readClassRecord(ctx.home, name);
    // FIX-270: at a terminal the person confirmed a class over the record they were shown. Under the lock, one that changed
    // since, while they answered or while this waited for the lock, is not it.
    if (locked && chosen.seen !== undefined && JSON.stringify(left) !== chosen.seen)
      throw new CliError(`the class record of "${name}" changed meanwhile: nothing was changed`, EXIT.usage, "config", "run the add again");
    const warnings = [...chosen.warnings];
    let confirmed = chosen.dataClass;
    if (!ctx.io.stdinIsTTY && left.state !== "absent") {
      // With a suspected clone or the production flag in that record, what was in force is confidential.
      const { dataClass: inForce } = classState({ name, dataClass: "synthetic", role: "undeclared", protected: true }, ctx.home);
      confirmed = higherClass(chosen.dataClass, inForce);
      // FIX-270: the warning names what keeps the class, never a confirmed class the record does not hold.
      const why =
        left.state === "bad"
          ? "left a class record that is not usable, so the class is"
          : left.record.clone
            ? "met a suspected clone, so the class is"
            : left.record.production !== undefined || left.record.confirmedProduction
              ? "met an instance that says it is production, so the class is"
              : "was confirmed as";
      if (confirmed !== chosen.dataClass)
        warnings.push(`an earlier profile "${name}" ${why} ${confirmed}, which stays: a person lowers it with ai-4-snow class -i ${name} --lower`);
    }
    refuseUnprotected(confirmed, chosen.role, !ctx.values.unprotected, "drop --unprotected");
    return { left, confirmed, warnings };
  };
  const added = (): AddOutput => {
    const { left, confirmed, warnings } = decide(true);
    // Protected unless the user explicitly opts out (R-08).
    const file = addInstance(name, host, user, !ctx.values.unprotected, ctx.deps.env, {
      customDomain,
      dataClass: confirmed,
      role: chosen.role,
      ...(writes ? { writes } : {}),
    });
    const earlier = left.state === "ok" ? left.record : undefined;
    // FIX-263: the production flag an earlier profile of this name met stays (OD-46): at a terminal the person saw it, so
    // it is confirmed with the class, as `class --lower` does; without one it stays as it was.
    const production: Pick<ClassRecord, "production" | "confirmedProduction"> = {};
    if (earlier && (earlier.production !== undefined || earlier.confirmedProduction)) {
      if (ctx.io.stdinIsTTY) production.confirmedProduction = true;
      else {
        if (earlier.production !== undefined) production.production = earlier.production;
        if (earlier.confirmedProduction) production.confirmedProduction = true;
      }
    }
    if (production.confirmedProduction && classRank(confirmed) < classRank("confidential"))
      warnings.push(
        `${name}: the confirmed class is ${confirmed}, but the instance an earlier profile of this name met says it is production, so the class in force stays confidential while it says so (OD-46)`,
      );
    // FIX-270: a suspected clone the person confirmed a class over at a terminal ends as at `class --lower`: the marks the
    // clone reported, those of the answer that raised the suspicion, are the confirmed ones, so any other instance is a
    // suspected clone again. Without a terminal it stays as it was, with its marks, as the production flags do, so the
    // person who confirms a class later sees it.
    const identity: Pick<ClassRecord, "marks" | "clone"> = {};
    if (earlier?.clone) {
      const marks = ctx.io.stdinIsTTY ? (earlier.clone.marks ?? earlier.marks) : earlier.marks;
      if (marks) identity.marks = marks;
      if (!ctx.io.stdinIsTTY) identity.clone = earlier.clone;
    }
    const record: ClassRecord = {
      v: 1,
      dataClass: confirmed,
      role: chosen.role,
      confirmedAt: new Date(ctx.deps.now()).toISOString(),
      confirmedBy: "add",
      applied: appliedBefore(left, confirmed),
      ...identity,
      ...production,
      ...(left.state === "ok" && left.record.raise ? { raise: left.record.raise } : {}),
    };
    try {
      writeClassRecord(ctx.home, name, record);
    } catch (error) {
      // Without its record the profile is not added: the same command must work again.
      rmSync(file, { force: true });
      throw error;
    }
    return {
      v: 1,
      command: "add",
      ok: true,
      instance: name,
      file,
      dataClass: confirmed,
      role: chosen.role,
      ...(warnings.length ? { warnings } : {}),
      next: `The user sets the password in their own terminal; never ask for it in chat. Then: ai-4-snow probe -i ${name}`,
    };
  };
  // What is refused is refused before the lock leaves a folder for the name.
  decide(false);
  try {
    return withClassLock(ctx.home, name, added);
  } catch (error) {
    throw changeFailure(error, name, `"${name}" was not added`);
  }
}

/**
 * The class the local stores were last swept for, once `dataClass` is confirmed: what the record names, when that is
 * lower. A record that cannot be read does not say under which class they were kept: the lowest, so the next asking
 * command sweeps them for any other.
 */
function appliedBefore(read: ReadRecord, dataClass: DataClass): DataClass {
  if (read.state === "absent") return dataClass;
  const applied = read.state === "ok" ? read.record.applied : "synthetic";
  return classRank(applied) < classRank(dataClass) ? applied : dataClass;
}

/** What `class` reads of the CLI's Context. */
export interface ClassContext {
  args: string[];
  values: ClassValues & { instance?: string; lower?: boolean };
  deps: { env: Env };
  io: PersonIo;
  home: string;
}

/** What the class and its raise need of the CLI. */
export interface ClassSteps {
  dataDir: string;
  configDir: string;
  cwd: () => string;
  now: () => number;
  /** Appends the line to the instance's journal. */
  journal: (name: string, line: ClassEntry) => void;
}

/** The locks are renewed at most this often while a raise removes files. */
const RENEW_MS = 5000;

/**
 * Runs `step` under the instance's knowledge lock (no discover runs meanwhile) and its record's lock; `renew` keeps both.
 * A stale lock it took over is told to `tookOver` once the step has ended, also by a throw (FIX-282), as a discover and a
 * purge warn of one.
 */
function locked<T>(name: string, steps: ClassSteps, step: (renew: () => void) => T, tookOver: (warning: string) => void): T {
  const knowledge: Lock = acquireLock(lockFile(name, steps.dataDir), { root: steps.dataDir, purpose: "class" satisfies KnowledgeLockPurpose });
  const root = knowledgeDir(name, steps.dataDir);
  const staged = knowledge.tookOver && heldFor(knowledge.tookOver) === "discover" ? stagedMode(root) : undefined;
  try {
    return withClassLock(steps.dataDir, name, (record) => {
      let last = Date.now();
      return step(() => {
        if (Date.now() - last < RENEW_MS) return;
        knowledge.renew();
        record.renew();
        last = Date.now();
      });
    });
  } finally {
    try {
      // A lock lost meanwhile leaves the staging to its new holder: then no word on the pages.
      const held = knowledge.tookOver !== undefined && knowledge.held();
      if (knowledge.tookOver) tookOver(tookOverWarning(name, knowledge.tookOver, held ? staged : undefined, held ? stagedMode(root) : undefined));
    } finally {
      knowledge.release();
    }
  }
}

/**
 * What a change of the data class says of the stale knowledge lock it took over (FIX-282): whose it was, as FIX-054's
 * purpose names it, and of a dead discover's staged pages (its checkpoint `before` and `after` the change, while the lock
 * is still held) whether they went with the `builds` store, which a raise sweeps with discover's staging, or are kept for
 * `--resume`, which continues them if it can, else says why: an older masking version's rows, an `--all-domains` read or
 * a domain dataset whose spec the change altered (a lower that turns domain names on) start from the first page, a newer
 * version's rows are refused before anything is sent, the data policy can refuse the discover, and a raise still due (an
 * instance that says it is production, FIX-263) removes the pages first.
 */
function tookOverWarning(name: string, holder: LockInfo, before: string | undefined, after: string | undefined): string {
  const took = `changing the data class of "${name}" took over a stale knowledge lock of ${holderNoun(heldFor(holder))}${takenOverText(holder)}`;
  if (before === undefined) return took;
  if (after === undefined) return `${took}; the pages it staged were removed with the builds, so the next discover of "${name}" reads from the first page`;
  const resume = `ai-4-snow discover -i ${name} --resume${after === "incremental" ? " --incremental" : ""}`;
  return `${took}; the pages it staged are kept for ${resume}, which continues them if it can, else says why`;
}

/** Brings the local stores down to the class in force (the locks are held), and journals it. */
function raise(name: string, state: ClassState, steps: ClassSteps, renew: () => void): RaiseResult | undefined {
  return raiseStores(state, name, {
    dataDir: steps.dataDir,
    configDir: steps.configDir,
    cwd: steps.cwd(),
    now: steps.now,
    newId: newRunId,
    renew,
    journal: (receipt) => steps.journal(name, raiseLine(name, state.role, receipt, steps)),
  });
}

const raiseLine = (name: string, role: EnvironmentRole, receipt: RaiseRecord, steps: ClassSteps): ClassEntry => ({
  v: HISTORY_VERSION,
  kind: "class",
  id: receipt.id,
  at: new Date(steps.now()).toISOString(),
  instance: name,
  from: receipt.from,
  to: receipt.to,
  role,
  why: receipt.why,
  stores: receipt.stores.map(({ store, files, bytes }) => ({ store, files, bytes })),
});

/**
 * The start of every asking command but `migrate` and `class`, before its own arguments are read (so also when it then
 * refuses them, or only shows a dry run): for every profile whose class went up, the raise that is due or was
 * interrupted is carried out, and a class the profile raised is confirmed. Never in `kb`, `check`, `doctor` or another auto-approved command (R-09):
 * they show the class in force and warn. Never throws: what one profile could not finish is a line of the
 * returned warnings, and the next asking command tries again.
 */
export function syncClasses(env: Env, steps: ClassSteps): string[] {
  const warnings: string[] = [];
  let names: string[] = [];
  try {
    names = listInstanceNames(env);
  } catch {
    return warnings; // the command itself reports a folder it cannot read
  }
  for (const name of names) {
    let declared: DeclaredClass;
    try {
      declared = declaredClass(name, env);
    } catch {
      continue; // a profile that does not parse is the command's to refuse
    }
    try {
      const { due, raisedByHand } = classState(declared, steps.dataDir, steps.now);
      if (!due && !raisedByHand) continue;
      const done = locked(
        name,
        steps,
        (renew) => raise(name, classState(declared, steps.dataDir, steps.now), steps, renew),
        (warning) => warnings.push(warning),
      );
      if (!done) continue;
      const { receipt } = done;
      const files = receipt.stores.reduce((sum, store) => sum + store.files, 0);
      warnings.push(
        done.complete
          ? `the class of "${name}" went up from ${receipt.from} to ${receipt.to}: ${files} local file(s) it does not allow were removed (ai-4-snow history show ${receipt.id} -i ${name})`
          : unfinished(name, receipt),
      );
    } catch (error) {
      const why = error instanceof LockBusyError ? "another command holds its lock" : error instanceof Error ? error.message : String(error);
      warnings.push(`the data class of "${name}" is not brought up to date (${why}): the next run, probe or discover tries again`);
    }
  }
  return warnings;
}

/**
 * Before the first request of a run, a probe or a discover on a profile without a record (from before B-271, or written
 * by hand): its declared class is recorded, and from then on a hand edit cannot lower it. What the stores hold already
 * was kept under that class as far as anything tells, so nothing is removed.
 */
export function confirmDeclared(name: string, env: Env, steps: Pick<ClassSteps, "dataDir" | "now">): void {
  if (readClassRecord(steps.dataDir, name).state !== "absent") return;
  const { dataClass, role } = declaredClass(name, env);
  withClassLock(steps.dataDir, name, () => {
    if (readClassRecord(steps.dataDir, name).state !== "absent") return;
    const confirmedAt = new Date(steps.now()).toISOString();
    writeClassRecord(steps.dataDir, name, { v: 1, dataClass, role, confirmedAt, confirmedBy: "profile", applied: dataClass });
  });
}

/**
 * After a run or a discover that reached the instance: keeps the identity and the production flag it reported. Returns the
 * warnings of a class that went up by them, which the next asking command applies to the local stores. A profile that
 * no longer reads has none to give, and its record is kept all the same (B-959).
 */
export function observeRun(name: string, host: string, live: Observed, env: Env, steps: Pick<ClassSteps, "dataDir" | "now">): string[] {
  const warnings = (): string[] => {
    try {
      return classOf(name, env, steps.dataDir, steps.now).warnings;
    } catch {
      return [];
    }
  };
  const before = warnings();
  const next = observeInstance(steps.dataDir, name, host, live, steps.now(), true);
  if (!next) return [];
  withClassLock(steps.dataDir, name, () => observeInstance(steps.dataDir, name, host, live, steps.now()));
  return warnings().filter((warning) => !before.includes(warning));
}

/** The class, role and policy in force for a profile at `now` (its file and its confirmed record). */
export function classOf(name: string, env: Env, dataDir: string, now: () => number): ClassState {
  return classState(declaredClass(name, env), dataDir, now);
}

/** A profile's declared class, role, protection and authorisation record. */
export function declaredClass(name: string, env: Env): DeclaredClass {
  const flags = loadProfileFlags(name, env);
  const { dataClass, role, authorisation } = flags;
  return { name, dataClass, role, protected: flags.protected, ...(authorisation ? { authorisation } : {}) };
}

/**
 * `class -i <name> --lower`: a person lowers the class, changes the role, or confirms both again after a
 * suspected clone. Only at a terminal, after typing the profile's name; never from a script or an agent.
 */
export async function classCommand(ctx: ClassContext, steps: ClassSteps): Promise<ClassOutput> {
  if (!ctx.values.lower || ctx.args.length) throw new UsageError(`usage: ${CLASS_USAGE}`);
  if (!ctx.io.stdinIsTTY) throw new UsageError("class --lower is for a person at a terminal; it does not run from scripts or agents");
  const { env } = ctx.deps;
  const name = resolveInstanceName(ctx.values.instance, env);
  if (lstatSync(path.join(instancesDir(env), `${name}.env`)).isSymbolicLink())
    throw new ConfigError(`the profile of "${name}" is a link, which is never written through`, "replace it by the file it points to, then run it again");
  const given = classFlag(ctx.values);
  const now = (): { state: ClassState; declared: DeclaredClass; host: string } => {
    const declared = declaredClass(name, env);
    return { state: classState(declared, ctx.home, steps.now), declared, host: profileHost(name, env) };
  };
  const shown = now();
  const before = shown.state;
  const role = roleFlag(ctx.values) ?? before.role;
  const offered = DATA_CLASSES.filter((dataClass) => classRank(dataClass) <= classRank(before.dataClass));
  if (given && !offered.includes(given))
    throw new UsageError(
      `${given} is higher than the class in force (${before.dataClass}): class --lower never raises it`,
      `to raise it, set SN_DATA_CLASS=${given} in the profile (${instancesDir(env)})`,
    );
  const reader = lineReader(ctx.io);
  let to: DataClass;
  // OD-46 (FIX-263): below `confidential`, the class a person confirms for an instance that says it is production is
  // not the class in force while it says so; both are shown.
  let floor = false;
  try {
    for (const warning of [...before.warnings, ...before.signals]) ctx.io.stderr.write(`${warning}\n`);
    if (before.record?.clone && shown.declared.authorisation)
      ctx.io.stderr.write(
        `${name}: the profile's authorisation record counts again once you confirm: check first that the approval covers this instance and that the cleanup was done again after the clone\n`,
      );
    const proposal = before.record && classRank(before.record.dataClass) < classRank(before.dataClass) ? before.record.dataClass : undefined;
    to = given ?? (await askClass(reader.ask, offered, proposal, ", as confirmed before"));
    refuseUnprotected(to, role, shown.declared.protected, `set SN_PROTECTED=true in the profile (${instancesDir(env)}) first`);
    floor = classRank(to) < classRank("confidential") && (before.record?.production !== undefined || before.record?.confirmedProduction === true);
    const inForce = floor ? "; while the instance says it is production, the class in force stays confidential" : "";
    const what = `${name} (${shown.host}): the class ${before.dataClass === to ? `stays ${to}` : `goes from ${before.dataClass} down to ${to} (${CLASS_DEFINITIONS[to]})`}${inForce}, the role is ${role}`;
    const typed = await reader.ask(`${what}. Type the profile's name to confirm:`);
    if (typed.toLowerCase() !== name.toLowerCase()) throw new UsageError("the name does not match: nothing was changed");
  } finally {
    await reader.close();
  }
  const change = (renew: () => void): ClassOutput => {
    // Read again: the person confirmed what they were shown, and a run or an edit meanwhile may have changed any of it.
    const { state, ...rest } = now();
    if (JSON.stringify([state, rest]) !== JSON.stringify([before, { declared: shown.declared, host: shown.host }]))
      throw new CliError(
        `the class of "${name}" changed meanwhile: nothing was changed`,
        EXIT.usage,
        "config",
        `run it again: ai-4-snow class -i ${name} --lower`,
      );
    const warnings: string[] = [];
    if (floor)
      warnings.push(
        `${name}: the confirmed class is ${to}, but the instance says it is production, so the class in force stays confidential while it says so (OD-46): ${to} counts once a run of it reads that it is not`,
      );
    const journal = (line: ClassEntry): void => {
      try {
        steps.journal(name, line);
      } catch (error) {
        warnings.push(`history not written: ${errnoCode(error) === "UNKNOWN" && error instanceof Error ? error.message : errnoCode(error)}`);
      }
    };
    let record = state.record;
    let open: RaiseRecord | undefined;
    let ended: RaiseRecord | undefined;
    if (record?.raise) {
      // An interrupted raise is finished as it began, so its receipt has its line: not raised further, as the person confirms the class now.
      const finished = raise(name, { ...state, dataClass: lowerClass(state.dataClass, record.raise.to), declared: record.dataClass }, steps, renew);
      // What it could not cover stays its matter only while the class is above the one it was kept under.
      if (finished && !finished.complete) {
        // A class above the raise's own is the next command's to raise further: it sweeps every store again for it.
        if (classRank(to) > classRank(finished.receipt.from)) open = { ...finished.receipt, to: lowerClass(to, finished.receipt.to) };
        else ended = finished.receipt;
      }
      const read = readClassRecord(ctx.home, name);
      record = read.state === "ok" ? read.record : undefined;
    }
    const marks = record?.clone?.marks ?? record?.marks;
    const at = new Date(steps.now()).toISOString();
    const next: ClassRecord = {
      v: 1,
      dataClass: to,
      role,
      confirmedAt: at,
      confirmedBy: "class",
      applied: appliedBefore(readClassRecord(ctx.home, name), to),
      ...(marks ? { marks } : {}),
      ...(record?.production !== undefined || record?.confirmedProduction ? { confirmedProduction: true as const } : {}),
      ...(open ? { raise: open } : {}),
    };
    // The profile first: until the record follows it, the confirmed class still counts, with what the record knows, such as
    // a suspected clone. So a class of before that only the profile names is recorded first.
    const kept = readClassRecord(ctx.home, name);
    const { dataClass, role: declaredRole } = rest.declared;
    if (kept.state === "absent")
      writeClassRecord(ctx.home, name, { v: 1, dataClass, role: declaredRole, confirmedAt: at, confirmedBy: "profile", applied: dataClass });
    else if (kept.state === "ok" && classRank(dataClass) > classRank(kept.record.dataClass))
      writeClassRecord(ctx.home, name, { ...kept.record, dataClass, confirmedAt: at, confirmedBy: "profile" });
    setProfileClass(name, to, role, env);
    writeClassRecord(ctx.home, name, next);
    if (ended) journal(raiseLine(name, state.role, ended, steps));
    // Both files are written, so the class is changed: a line that cannot be written is a warning, as after a run.
    journal({ v: HISTORY_VERSION, kind: "class", id: newRunId(), at, instance: name, from: before.dataClass, to, role, why: ["confirmed"] });
    return {
      v: 1,
      command: "class",
      ok: true,
      instance: name,
      dataClass: to,
      role,
      previous: { dataClass: before.dataClass, role: before.role },
      ...(warnings.length ? { warnings } : {}),
    };
  };
  try {
    const tookOver: string[] = [];
    const value = locked(name, steps, change, (warning) => tookOver.push(warning));
    return tookOver.length ? { ...value, warnings: [...tookOver, ...(value.warnings ?? [])] } : value;
  } catch (error) {
    throw changeFailure(error, name, `the class of "${name}" was not changed`);
  }
}

/** What a raise that left something behind says. */
export function unfinished(name: string, receipt: RaiseRecord): string {
  const paths = (receipt.skipped ?? []).map(({ folder, path: file, why }) => `${folder === undefined ? "" : `${folder}/`}${file} (${why})`).join("; ");
  return `raising the class of "${name}" to ${receipt.to} is not finished: what it does not allow is still at ${paths}; the next run, probe or discover tries again`;
}

/** A switched-off cell's refusal as the CLI throws it (exit 3): no confirmation in chat unlocks it, and `next` says what to do. */
export function policyRefusal({ failure, exit, needsUserConfirmation, message }: Refusal, instance: string, next: string): CliError {
  return new CliError(message, exit, failure, undefined, { instance, needsUserConfirmation, ran: "no", next });
}

/** The class and role in force, as every output shows them (OD-31 C6). */
export function classFields(state: Pick<ClassState, "dataClass" | "role">): { dataClass: DataClass; role: EnvironmentRole } {
  return { dataClass: state.dataClass, role: state.role };
}
