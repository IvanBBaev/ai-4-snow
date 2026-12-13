// The fixture guard: scans fixture files for anything that must not be
// committed (real hosts, live cookies and tokens, real emails, passwords,
// deny-listed entries). Deliberately independent of the sanitizer's patterns, so
// a sanitizer bug is not hidden by the same bug here. Used by
// test/fixtures-guard.test.js on test/fixtures/** and on planted bad fixtures.
// Deny-listed entries come from the identifier gate's hashed list and matcher
// (scripts/identifier-gate.mjs, B-504); a finding names the entry number, never the text.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { displayPath, loadDenyList, readPatterns } from "../../scripts/identifier-gate.mjs";
import { PLACEHOLDER } from "../../scripts/sanitize-fixture.mjs";

/** The plain deny-list this guard read before B-504: retired, reported when present, never read. */
export const RETIRED_DENY_LIST = ".deny-list";
export const MAX_FIXTURE_BYTES = 2 * 1024 * 1024;

/** Hosts a fixture may name besides the instance placeholder (e.g. XHTML namespaces). */
const ALLOWED_URL_HOSTS = new Set([PLACEHOLDER.host, "example.com", "www.w3.org"]);
const COOKIES =
  /\b(JSESSIONID|glide_session_store|glide_user_route|glide_user_session|glide_user_activity|glide_user|glide_sso_id|BIGipServer[\w.-]*)\b["']?\s*[=:]\s*["']?([^;\s"',&<>\\]*)/gi;
// Any number of backslashes may stand before a dot: a regular expression or an escaped string
// writes `dev1\.service-now\.com`.
const SN_HOSTS = /\b(?:[a-z0-9-]+\\*\.)*(?:service-now|servicenow|servicenowservices)\\*\.com\b/gi;
const SN_HOST_SUFFIX = /(?:^|\.)(?:service-now|servicenow|servicenowservices)\.com$/i;
const URL_HOSTS = /\bhttps?:\/\/([^/\s"'<>?#:\\]+)/gi;
const EMAILS = /\b[a-z0-9._%+-]+@((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi;
const FILE_EXTENSIONS = /\.(?:png|jpe?g|gif|svg|webp|ico|css|js|map|woff2?)$/i;
const CSRF_VALUES = [
  /<input\b[^>]*\bname\s*=\s*["']sysparm_ck["'][^>]*\bvalue\s*=\s*["']([^"']*)/gi,
  /<input\b[^>]*\bvalue\s*=\s*["']([^"']*)["'][^>]*\bname\s*=\s*["']sysparm_ck["']/gi,
  /\bg_ck\s*=\s*['"]([^'"]*)/g,
  /\bsysparm_ck=([^&\s"']*)/g,
  /["']sysparm_ck["']\s*:\s*["']([^"']*)/g,
];
const PASSWORD_VALUES = [/\buser_password=([^&\s"']*)/g, /["'](?:user_)?password["']\s*:\s*["']([^"']*)/gi];
const SECRET_KEYS = { sysparm_ck: PLACEHOLDER.csrfToken, g_ck: PLACEHOLDER.csrfToken, user_password: PLACEHOLDER.password, password: PLACEHOLDER.password };

/**
 * The identifier gate's matcher on the hashed deny-list named by AI4SNOW_DENYLIST, or null without
 * one. AI4SNOW_DENYLIST_REQUIRED is the identifier gate's test to enforce, once.
 */
export function denyListMatcher(env = process.env) {
  return loadDenyList({ env: { AI4SNOW_DENYLIST: env.AI4SNOW_DENYLIST } }).matcher;
}

/** Replaces every excerpt of a text, or JSON path of a file, that holds a deny-list entry. */
export const WITHHELD_EXCERPT = "(withheld: the text holds a deny-list entry)";

/** Findings for one piece of text: [{ rule, excerpt }]. `matcher`: the identifier gate's deny-list matcher, if any. */
export function scanText(text, { matcher = null } = {}) {
  const findings = [];
  // A deny-listed entry is never printed, not even in part: when the text holds one, none of its
  // excerpts is shown (its raw form can be longer than any window: line breaks, `&nbsp;`, `\n`).
  const entries = matcher?.scan(text) ?? [];
  const excerpt = (index) => (entries.length > 0 ? WITHHELD_EXCERPT : text.slice(Math.max(0, index - 20), index + 40).replace(/\s+/g, " "));
  const add = (rule, index) => findings.push({ rule, excerpt: excerpt(index) });
  for (const m of text.matchAll(SN_HOSTS)) if (m[0].replaceAll("\\", "").toLowerCase() !== PLACEHOLDER.host) add("instance host", m.index);
  for (const m of text.matchAll(URL_HOSTS)) {
    const host = m[1].toLowerCase();
    // Instance hosts are reported by the rule above.
    if (!ALLOWED_URL_HOSTS.has(host) && !host.endsWith(".example.com") && !SN_HOST_SUFFIX.test(host)) add("host", m.index);
  }
  for (const m of text.matchAll(COOKIES)) if (m[2] !== "" && m[2] !== PLACEHOLDER.cookie) add(`cookie ${m[1]}`, m.index);
  for (const pattern of CSRF_VALUES) for (const m of text.matchAll(pattern)) if (m[1] !== "" && m[1] !== PLACEHOLDER.csrfToken) add("csrf token", m.index);
  for (const pattern of PASSWORD_VALUES) for (const m of text.matchAll(pattern)) if (m[1] !== "" && m[1] !== PLACEHOLDER.password) add("password", m.index);
  for (const m of text.matchAll(EMAILS)) {
    const domain = m[1].toLowerCase();
    if (domain !== "example.com" && !FILE_EXTENSIONS.test(m[0])) add("email", m.index);
  }
  for (const hit of entries) findings.push({ rule: "deny-list", excerpt: `(entry ${hit.entry})` });
  return findings;
}

/** Structured check of a parsed JSON fixture: secret-bearing keys hold placeholders. */
function scanJson(value, findings, where = "") {
  if (Array.isArray(value)) value.forEach((item, i) => scanJson(item, findings, `${where}[${i}]`));
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      const placeholder = SECRET_KEYS[key];
      if (placeholder && typeof item === "string" && item !== "" && item !== placeholder)
        findings.push({ rule: key === "sysparm_ck" || key === "g_ck" ? "csrf token" : "password", excerpt: `${where}.${key}` });
      scanJson(item, findings, `${where}.${key}`);
    }
  }
}

function* jsonStrings(value) {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) for (const item of value) yield* jsonStrings(item);
  else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) yield* [key, ...jsonStrings(item)];
}

/** Findings for one file: JSON is scanned structurally and on its decoded strings. */
export function scanFile(file, { matcher = denyListMatcher() } = {}) {
  const bytes = readFileSync(file);
  const findings = [];
  if (bytes.length > MAX_FIXTURE_BYTES) findings.push({ rule: "size", excerpt: `${bytes.length} bytes > ${MAX_FIXTURE_BYTES}` });
  const text = bytes.toString("utf8");
  const texts = [text];
  if (file.endsWith(".json")) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      findings.push({ rule: "invalid json", excerpt: "" });
    }
    if (parsed !== undefined) {
      const structural = [];
      scanJson(parsed, structural);
      // Their excerpts are JSON paths made of the file's keys: withheld when the file holds an entry.
      const holdsEntry = (matcher?.scan(text).length ?? 0) > 0;
      findings.push(...structural.map((finding) => (holdsEntry ? { ...finding, excerpt: WITHHELD_EXCERPT } : finding)));
      texts.push(...jsonStrings(parsed));
    }
  }
  for (const piece of texts) findings.push(...scanText(piece, { matcher }));
  return findings;
}

/**
 * Findings for every file under `root`; a retired plain deny-list at the root is reported, never
 * read. File names are shown as the identifier gate prints paths: a segment that holds a deny-list
 * entry or a host outside the allow-list is <withheld>.
 */
export function scanFixtureTree(root, { matcher = denyListMatcher() } = {}) {
  const findings = [];
  const patterns = readPatterns();
  const shown = (full) => displayPath(path.relative(root, full).split(path.sep).join("/"), { matcher, patterns });
  const walk = (dir) => {
    for (const entry of readdirSync(dir).sort()) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (dir === root && entry === RETIRED_DENY_LIST)
        findings.push({
          file: entry,
          rule: "retired deny-list",
          excerpt: "(not read: hash it into the identifier gate's list outside the repository, then delete it)",
        });
      else for (const finding of scanFile(full, { matcher })) findings.push({ file: shown(full), ...finding });
    }
  };
  if (existsSync(root)) walk(root);
  return findings;
}
