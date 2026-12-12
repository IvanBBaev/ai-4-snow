// Page ids and names of the script include, flow and integration pages (reviews/08 §2.4 N3,
// §3.6–§3.8, KNW-16), and the text helpers their templates share. Free-text-named objects get
// `<slug>--<first 12 hex of the sys_id>`, the full sys_id when two stems in one folder clash;
// the slug is capped so that the whole path stays within the N7 budget.

import { urlHost } from "../extract.js";
import { identifierName, PAGE_PATH_MAX, pagePath, SEGMENT_MAX, slug, SLUG_MAX } from "../paths.js";
import { redactLogs } from "../../redact.js";
import { estimateTokens, sanitize } from "./core.js";

export type ObjectKind = "script-include" | "flow" | "inbound" | "outbound" | "integrations";

/** A script include, flow or integration page asked for by id. */
export interface ObjectPageRef {
  /** The id as asked for (may name the object by its sys_id only). */
  id: string;
  kind: ObjectKind;
  /** The scope folder of a script include or flow, else "". */
  folder: string;
  /** The last segment's stem (`orderutils--0123456789ab`, or a full sys_id); "" for the index. */
  stem: string;
  /** The sys_id (12 or 32 hex) the stem ends with; "" for the index. */
  key: string;
}

export const OBJECT_PAGE_ID_FORMS =
  "script-includes/<scope>/<name>--<sys_id12>, flows/<scope>/<name>--<sys_id12>, integrations/index or integrations/{inbound|outbound}--<name>--<sys_id12> (a full sys_id may replace <name>--<sys_id12>)";

export const INTEGRATIONS_INDEX = "integrations/index";

const SYS_ID = /^[0-9a-f]{32}$/;
const KEY_SUFFIX = /--([0-9a-f]{32}|[0-9a-f]{12})$/;
const HASH12 = 12;
/** Longest scope folder; longer scope names are slugged with a hash (N6). */
const SCOPE_FOLDER_MAX = 40;
const EXT = ".md";

/** The folder of a scope below script-includes/ or flows/: the scope name (N2), "global" when empty. */
export function scopeFolder(scope: string | undefined): string {
  const name = scope || "global";
  return /^[a-z0-9_]+$/.test(name) && name.length <= SCOPE_FOLDER_MAX ? identifierName(name) : slug(name, SCOPE_FOLDER_MAX);
}

/** A sys_id in its canonical form, or undefined when it is not one. */
export function sysIdOf(value: string | undefined): string | undefined {
  const id = (value ?? "").toLowerCase();
  return SYS_ID.test(id) ? id : undefined;
}

/** Where the pages of a kind live: the path up to the stem, and the file-name prefix of the stem. */
function placement(kind: Exclude<ObjectKind, "integrations">, folder: string): { dir: string; prefix: string } {
  if (kind === "script-include") return { dir: `script-includes/${folder}/`, prefix: "" };
  if (kind === "flow") return { dir: `flows/${folder}/`, prefix: "" };
  return { dir: "integrations/", prefix: `${kind}--` };
}

/** The page id of an object, from its kind, folder and stem. */
export function objectPageId(kind: Exclude<ObjectKind, "integrations">, folder: string, stem: string): string {
  const { dir, prefix } = placement(kind, folder);
  return `${dir}${prefix}${stem}`;
}

/**
 * N3 stems of the objects of one folder, by sys_id: `<slug>--<sys_id12>`, or the full sys_id
 * for every object in a clash. Objects without a valid sys_id get no page. The slug is capped so
 * the segment fits N6 and the path N7.
 */
export function objectStems(kind: Exclude<ObjectKind, "integrations">, folder: string, objects: ReadonlyArray<{ name: string; sysId: string }>): Map<string, string> {
  const { dir, prefix } = placement(kind, folder);
  const room = Math.min(PAGE_PATH_MAX - dir.length - prefix.length, SEGMENT_MAX - prefix.length) - EXT.length;
  const stem = (name: string, id: string, full: boolean): string => {
    const suffix = full ? id : id.slice(0, HASH12);
    return `${slug(name, Math.min(SLUG_MAX, room - 2 - suffix.length))}--${suffix}`;
  };
  const valid = objects.flatMap((o) => {
    const id = sysIdOf(o.sysId);
    return id ? [{ name: o.name, id }] : [];
  });
  const short = valid.map((o) => stem(o.name, o.id, false));
  const seen = new Map<string, number>();
  for (const s of short) seen.set(s, (seen.get(s) ?? 0) + 1);
  const out = new Map<string, string>();
  valid.forEach((o, i) => {
    const s = short[i] ?? "";
    out.set(o.id, (seen.get(s) ?? 0) > 1 ? stem(o.name, o.id, true) : s);
  });
  return out;
}

/**
 * The sys_id of the object `ref` names among `stems` (sys_id → stem): the stem when it is
 * one, else the only object whose sys_id starts with the key. Undefined when none or several.
 */
export function resolveStem(ref: ObjectPageRef, stems: ReadonlyMap<string, string>): string | undefined {
  const matches = [...stems.keys()].filter((id) => id.startsWith(ref.key));
  const exact = matches.filter((id) => stems.get(id) === ref.stem);
  if (exact.length === 1) return exact[0];
  return matches.length === 1 ? matches[0] : undefined;
}

/** A script include, flow or integration page id (a trailing `.md` is allowed); undefined for any other text. */
export function parseObjectPageId(text: string): ObjectPageRef | undefined {
  const id = text.replace(/\.md$/, "");
  let kind: ObjectKind;
  let folder = "";
  let stem: string;
  const scoped = /^(script-includes|flows)\/([^/]+)\/([^/]+)$/.exec(id);
  const integration = /^integrations\/(inbound|outbound)--([^/]+)$/.exec(id);
  if (id === INTEGRATIONS_INDEX) return { id, kind: "integrations", folder: "", stem: "", key: "" };
  if (scoped) {
    kind = scoped[1] === "flows" ? "flow" : "script-include";
    folder = scoped[2] ?? "";
    stem = scoped[3] ?? "";
  } else if (integration) {
    kind = integration[1] as "inbound" | "outbound";
    stem = integration[2] ?? "";
  } else {
    return undefined;
  }
  const key = SYS_ID.test(stem) ? stem : KEY_SUFFIX.exec(stem)?.[1];
  if (!key) return undefined;
  try {
    pagePath(`${id}${EXT}`);
  } catch {
    return undefined;
  }
  return { id, kind, folder, stem, key };
}

// --- text helpers shared by the templates ---

/** Tokens kept free for the front-matter, the instance tag and the banner of a page. */
export const FRAME_TOKENS = 250;
export const MASKED = "‹masked: possible secret›";

export const yesNo = (value: string | undefined): string => (value === "true" ? "yes" : value === "false" ? "no" : "unknown");

/** A platform identifier in a code span; anything else sanitised. */
export const ident = (value: string | undefined): string => (value && /^[a-z0-9_]+$/.test(value) ? `\`${value}\`` : sanitize(value || "unknown"));

/** A free-text condition: masked when it looks like it holds a secret (§8.2), else sanitised. */
export function freeText(value: string | undefined, max: number): string {
  if (!value) return "";
  return redactLogs([value]).redactions > 0 ? MASKED : sanitize(value, max);
}

/** A URL as scheme and host only (analysis/01 §4 rule 3), whatever the stored value holds. */
export const hostOnly = (value: string | undefined): string => sanitize(urlHost(value ?? "")) || "(none)";

/** The date of a `sys_updated_on` value. */
export const dateOf = (value: string | undefined): string => {
  const m = /^\d{4}-\d{2}-\d{2}/.exec(value ?? "");
  return m ? m[0] : value ? sanitize(value, 30) : "unknown";
};

/** The lines that fit `budget` tokens, and how many did not. */
export function fill(lines: readonly string[], budget: number): { shown: string[]; more: number } {
  const shown: string[] = [];
  let used = 0;
  for (const line of lines) {
    const cost = estimateTokens(`${line}\n`);
    if (used + cost > budget) break;
    shown.push(line);
    used += cost;
  }
  return { shown, more: lines.length - shown.length };
}
