// The fixture guard: scans fixture files for anything that must not be
// committed (real hosts, live cookies and tokens, real emails, passwords,
// deny-listed strings). Deliberately independent of the sanitizer's patterns, so
// a sanitizer bug is not hidden by the same bug here. Used by
// test/fixtures-guard.test.js on test/fixtures/** and on planted bad fixtures.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { PLACEHOLDER } from "../../scripts/sanitize-fixture.mjs";

/** Optional, git-ignored: one string per line (`#` starts a comment), matched case-insensitively. */
export const DENY_LIST_FILE = ".deny-list";
export const MAX_FIXTURE_BYTES = 2 * 1024 * 1024;

/** Hosts a fixture may name besides the instance placeholder (e.g. XHTML namespaces). */
const ALLOWED_URL_HOSTS = new Set([PLACEHOLDER.host, "example.com", "www.w3.org"]);
const COOKIES =
  /\b(JSESSIONID|glide_session_store|glide_user_route|glide_user_session|glide_user_activity|glide_user|glide_sso_id|BIGipServer[\w.-]*)\b["']?\s*[=:]\s*["']?([^;\s"',&<>\\]*)/gi;
const SN_HOSTS = /\b(?:[a-z0-9-]+\.)*(?:service-now|servicenow|servicenowservices)\.com\b/gi;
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

export function readDenyList(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

function excerpt(text, index) {
  return text.slice(Math.max(0, index - 20), index + 40).replace(/\s+/g, " ");
}

/** Findings for one piece of text: [{ rule, excerpt }]. */
export function scanText(text, { denyList = [] } = {}) {
  const findings = [];
  const add = (rule, index) => findings.push({ rule, excerpt: excerpt(text, index) });
  for (const m of text.matchAll(SN_HOSTS)) if (m[0].toLowerCase() !== PLACEHOLDER.host) add("instance host", m.index);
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
  const lower = text.toLowerCase();
  for (const entry of denyList) {
    if (lower.includes(entry.toLowerCase())) findings.push({ rule: "deny-list", excerpt: "(deny-listed string)" });
  }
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
export function scanFile(file, { denyList = [] } = {}) {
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
      scanJson(parsed, findings);
      texts.push(...jsonStrings(parsed));
    }
  }
  for (const piece of texts) findings.push(...scanText(piece, { denyList }));
  return findings;
}

/** Findings for every file under `root` (the deny-list file itself excepted). */
export function scanFixtureTree(root, { denyList = readDenyList(path.join(root, DENY_LIST_FILE)) } = {}) {
  const findings = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir).sort()) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (!(dir === root && entry === DENY_LIST_FILE)) {
        for (const finding of scanFile(full, { denyList })) findings.push({ file: path.relative(root, full).split(path.sep).join("/"), ...finding });
      }
    }
  };
  if (existsSync(root)) walk(root);
  return findings;
}
