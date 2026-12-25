// doctor's knowledge check, one per profile.

import { readdirSync } from "node:fs";
import path from "node:path";
import { normalizeBaseUrl } from "../config.js";
import { assessStaleness, readLive, staleAdvice } from "../knowledge/identity.js";
import { readRegular } from "../knowledge/regular.js";
import { BUILD_ID, BUILDS_DIR, CURRENT_FILE, knowledgeDir, readCurrent, readIdentity, replacedBuilds } from "../knowledge/store.js";
import { ok, warn, message, fileErrorCode, entryAt, unreadableFolder, ACCESS_HINT, type DoctorCheck } from "./check.js";

/** The first part of the knowledge in `root` that cannot be read, with its code: a build the reader cannot open is no build to it. */
function unreadableKnowledge(root: string): string | undefined {
  const builds = path.join(root, BUILDS_DIR);
  for (const dir of [root, builds]) {
    const code = unreadableFolder(dir);
    if (code) return `${dir} (${code})`;
  }
  const ids = entryAt(builds) ? readdirSync(builds).filter((id) => BUILD_ID.test(id)) : [];
  const all = ids.map((id) => path.join(builds, id));
  for (const dir of all) {
    const code = unreadableFolder(dir);
    if (code) return `${dir} (${code})`;
  }
  for (const file of [path.join(root, CURRENT_FILE), ...all.map((dir) => path.join(dir, "meta.json"))]) {
    try {
      if (entryAt(file)) readRegular(file);
    } catch (error) {
      return `${file} (${fileErrorCode(error) ?? "error"})`;
    }
  }
  return undefined;
}

/** What there is to say about the knowledge in use, with any part of the folder that cannot be read. */
export function knowledgeCheck(name: string, host: string | undefined, home: string, now: () => number): DoctorCheck {
  const closed = unreadableKnowledge(knowledgeDir(name, home));
  const check = currentKnowledgeCheck(name, host, home, now);
  if (!closed) return check ?? ok("knowledge", "no knowledge yet (discover builds it, with the user's consent)", { instance: name });
  if (!check) return warn("knowledge", `the knowledge could not be read: ${closed}`, ACCESS_HINT, { instance: name });
  const hint = [...(check.hint ? [check.hint] : []), ACCESS_HINT].join("; ");
  return warn("knowledge", `${check.detail}; a part of the knowledge could not be read: ${closed}`, hint, { instance: name });
}

/** The check of the build in use; undefined when there is none. */
function currentKnowledgeCheck(name: string, host: string | undefined, home: string, now: () => number): DoctorCheck | undefined {
  const at = { instance: name };
  try {
    // Read where it is, never converted (R-09, FIX-023): an old flat layout, also one a failed
    // conversion left without a complete build (an empty builds/), resolves to "legacy".
    const current = readCurrent(name, home, { migrate: false });
    if (current?.build.id === "legacy") return warn("knowledge", "knowledge in the old flat layout", `ai-4-snow kb status -i ${name} converts it`, at);
    const root = knowledgeDir(name, home);
    const build = current?.build;
    const meta = current?.meta;
    if (!build || !meta) return undefined;
    const waiting = replacedNote(name, home, now());
    let stored = meta.host;
    try {
      stored = new URL(normalizeBaseUrl(meta.host, { customDomain: true })).host;
    } catch {
      /* keep the stored value */
    }
    if (host && stored !== host)
      return warn(
        "knowledge",
        `the knowledge describes ${meta.host}, the profile points at ${host}${waiting}`,
        `ask the user whether to rebuild it: ai-4-snow discover -i ${name}`,
        at,
      );
    const stale = assessStaleness({ meta, identity: readIdentity(name, home, build), live: readLive(root), now: now() });
    const id = meta.buildId || build.id;
    if (stale) return warn("knowledge", `build ${id} is stale (${stale.reason}): ${stale.detail}${waiting}`, staleAdvice(stale.reason, name), at);
    return ok("knowledge", `build ${id}, discovered ${meta.discoveredAt}${waiting}`, at);
  } catch (error) {
    return warn("knowledge", `the knowledge could not be read: ${message(error)}`, `ai-4-snow kb status -i ${name}`, at);
  }
}

/**
 * FIX-032 (OD-62): the replaced builds of an older masking version that wait for the first
 * command that asks to delete them, counted for the knowledge check; doctor deletes nothing (R-09).
 */
function replacedNote(name: string, home: string, now: number): string {
  const { ids, due, dueAt } = replacedBuilds(name, home, now);
  if (!ids.length) return "";
  const builds = `${ids.length} replaced build${ids.length === 1 ? "" : "s"} of an older masking version`;
  if (due) return `; ${builds} ${ids.length === 1 ? "is" : "are"} due for deletion by the next command that asks (run, probe, discover)`;
  const after = dueAt === undefined ? "" : ` after ${new Date(dueAt).toISOString()}`;
  return `; ${builds} ${ids.length === 1 ? "waits" : "wait"} for deletion by the first command that asks (run, probe, discover)${after}`;
}
