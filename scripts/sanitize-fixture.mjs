#!/usr/bin/env node
// Sanitizes raw platform exchanges before they are committed as fixtures
// (format: test/fixtures/README.md). Deterministic and versioned: the same input
// and salt always give the same output. It replaces instance hosts, user names,
// emails, user and session sys_ids, CSRF tokens, cookies and passwords with fixed
// placeholders, drops non-allow-listed headers, and prints a summary of what it
// changed (categories, counts and locations, never the original values).
//
//   node scripts/sanitize-fixture.mjs <raw.json | raw-dir> (--out <file | dir> | --in-place)
//        [--host <host>]... [--user <name>]... [--sys-id <32 hex>]... [--salt <text>]
//
// A human reviews the sanitized output and the summary before committing it.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const SANITIZER_VERSION = 1;

export const PLACEHOLDER = Object.freeze({
  host: "example.service-now.com",
  instanceName: "example",
  user: "fixture.user",
  displayName: "Fixture User",
  email: "fixture@example.com",
  csrfToken: "FIXTURE_CSRF_TOKEN",
  cookie: "FIXTURE_COOKIE",
  password: "FIXTURE_PASSWORD",
  ip: "192.0.2.1",
});

/** Response headers kept in a fixture; every other header is dropped. */
export const ALLOWED_RESPONSE_HEADERS = Object.freeze(["content-type", "location", "set-cookie", "x-is-logged-in"]);

/** Account names that are not personal data: replaced in identifying fields only, not everywhere. */
const GENERIC_ACCOUNTS = new Set(["admin", "system", "guest", "maint"]);

const DEFAULT_SALT = "ai-4-snow-fixture";

const COOKIE_NAMES = "JSESSIONID|glide_session_store|glide_user_route|glide_user_session|glide_user_activity|glide_user|glide_sso_id|BIGipServer[\\w.-]*";
const SN_HOST = /\b(?:[a-z0-9-]+\.)+(?:service-now\.com|servicenowservices\.com)\b/gi;
const EMAIL = /\b[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/gi;
const IPV4 = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g;
const COOKIE_PAIR = new RegExp(`\\b(${COOKIE_NAMES})(["']?\\s*[=:]\\s*["']?)([^;\\s"',&<>]+)`, "g");
const USER_NAME_FIELD = /(\b(?:user_name|userName|sys_created_by|sys_updated_by)["']?\s*[:=]\s*["'])([^"'\s<>]{1,100})(?=["'])/g;
const DISPLAY_NAME_FIELD = /(\b(?:user_display_name|userDisplayName|fullName|full_name|display_name)["']?\s*[:=]\s*["'])([^"'<>]{1,100})(?=["'])/g;
const USER_SYS_ID =
  /\b(?:user_?id|userID|user_sys_id|sys_user_id|session_?id|sessionID)["']?\s*[:=]\s*["']?([0-9a-f]{32})\b|\bsys_user(?:\.do\?sys_id=|\/)([0-9a-f]{32})\b/gi;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Every string value of a JSON value (keys stay as they are). */
function* strings(value) {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) for (const item of value) yield* strings(item);
  else if (value && typeof value === "object") for (const item of Object.values(value)) yield* strings(item);
}

/** First pass: the identities to remove, collected across every exchange of a scenario. */
export function collectIdentities(exchanges, options = {}) {
  const hosts = new Set((options.hosts ?? []).map((h) => h.toLowerCase()));
  const users = new Set(options.users ?? []);
  const displayNames = new Set();
  const sysIds = new Set((options.sysIds ?? []).map((id) => id.toLowerCase()));
  for (const exchange of exchanges) {
    const login = exchange?.request?.form?.user_name;
    if (typeof login === "string" && login) users.add(login);
    for (const value of strings(exchange)) {
      for (const match of value.matchAll(SN_HOST)) hosts.add(match[0].toLowerCase());
      for (const match of value.matchAll(USER_NAME_FIELD)) users.add(match[2]);
      for (const match of value.matchAll(DISPLAY_NAME_FIELD)) displayNames.add(match[2]);
      for (const match of value.matchAll(USER_SYS_ID)) sysIds.add((match[1] ?? match[2]).toLowerCase());
    }
  }
  hosts.delete(PLACEHOLDER.host);
  users.delete(PLACEHOLDER.user);
  displayNames.delete(PLACEHOLDER.displayName);
  const instanceNames = new Set();
  for (const host of hosts) {
    const name = host.match(/^([a-z0-9-]+)\.(?:service-now\.com|servicenowservices\.com)$/)?.[1];
    if (name && name !== PLACEHOLDER.instanceName) instanceNames.add(name);
  }
  return { hosts, instanceNames, users, displayNames, sysIds };
}

function hashSysId(id, salt) {
  return createHash("sha256").update(`${salt}:${id}`).digest("hex").slice(0, 32);
}

/** Longest first, so a value that contains another is replaced whole. */
function byLength(values) {
  return [...values].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
}

/** Matches any of `values` as a whole token (not inside a longer name, host or email). */
function tokenPattern(values, flags) {
  if (values.length === 0) return null;
  return new RegExp(`(?<![\\w.@-])(?:${values.map(escapeRegExp).join("|")})(?![\\w@-]|\\.\\w)`, flags);
}

/** Instance names also hide inside identifiers such as `BIGipServerpool_<name>`. */
function instancePattern(values) {
  if (values.length === 0) return null;
  return new RegExp(`(?<![a-z0-9])(?:${values.map(escapeRegExp).join("|")})(?![a-z0-9])`, "gi");
}

class Summary {
  constructor() {
    this.categories = new Map();
  }
  add(category, where, count = 1) {
    if (count <= 0) return;
    const entry = this.categories.get(category) ?? { count: 0, where: new Set() };
    entry.count += count;
    entry.where.add(where);
    this.categories.set(category, entry);
  }
  get total() {
    let total = 0;
    for (const { count } of this.categories.values()) total += count;
    return total;
  }
  toJSON() {
    return Object.fromEntries([...this.categories].map(([category, { count, where }]) => [category, { count, where: [...where] }]));
  }
}

/** Replacer for (head)(value) or (head)(value)(tail) patterns; a placeholder value stays. */
const keepOr = (placeholder) => (match, head, value, tail) => (value === placeholder ? match : `${head}${placeholder}${typeof tail === "string" ? tail : ""}`);

/** Ordered [category, pattern, replacer] rules applied to every string. */
function makeRules(identities, salt) {
  const personalUsers = byLength([...identities.users].filter((u) => !GENERIC_ACCOUNTS.has(u.toLowerCase())));
  const ids = byLength(identities.sysIds);
  const rules = [
    // The per-run wrapper nonce (B-013) becomes the placeholder that replay substitutes,
    // on result, error and meta markers and on result chunks (`R#2/4`, B-217).
    ["run nonce", /@@A4S:[0-9a-f]+:([REM](?:#\d+\/\d+)?)@@/g, (m, kind) => `@@A4S:{{NONCE}}:${kind}@@`],
    ["email", EMAIL, (m) => (m.toLowerCase().endsWith("@example.com") ? m : PLACEHOLDER.email)],
    ["host", tokenPattern(byLength(identities.hosts), "gi"), () => PLACEHOLDER.host],
    ["host", SN_HOST, () => PLACEHOLDER.host],
    ["instance name", instancePattern(byLength(identities.instanceNames)), () => PLACEHOLDER.instanceName],
    ["user name", USER_NAME_FIELD, keepOr(PLACEHOLDER.user)],
    ["user name", tokenPattern(personalUsers, "g"), () => PLACEHOLDER.user],
    ["display name", DISPLAY_NAME_FIELD, keepOr(PLACEHOLDER.displayName)],
    ["display name", tokenPattern(byLength(identities.displayNames), "g"), () => PLACEHOLDER.displayName],
    ["cookie", COOKIE_PAIR, (m, name, sep, value) => (value === PLACEHOLDER.cookie ? m : `${name}${sep}${PLACEHOLDER.cookie}`)],
    ["csrf token", /(\bname\s*=\s*["']sysparm_ck["'][^>]*?\bvalue\s*=\s*["'])([^"']+)/gi, keepOr(PLACEHOLDER.csrfToken)],
    ["csrf token", /(\bvalue\s*=\s*["'])([^"']+)(["'][^>]*?\bname\s*=\s*["']sysparm_ck["'])/gi, keepOr(PLACEHOLDER.csrfToken)],
    ["csrf token", /(\bg_ck\s*=\s*['"])([^'"]+)/g, keepOr(PLACEHOLDER.csrfToken)],
    ["csrf token", /(\bsysparm_ck(?:["']\s*:\s*["']|=))([^&\s"']+)/g, keepOr(PLACEHOLDER.csrfToken)],
    ["password", /(\buser_password=)([^&\s"']+)/g, keepOr(PLACEHOLDER.password)],
    ["ip address", IPV4, () => PLACEHOLDER.ip],
    ["user/session sys_id", ids.length > 0 ? new RegExp(`\\b(?:${ids.join("|")})\\b`, "gi") : null, (m) => hashSysId(m.toLowerCase(), salt)],
  ];
  return rules.filter(([, pattern]) => pattern);
}

function applyRules(text, rules, summary, where) {
  let out = text;
  for (const [category, pattern, replace] of rules) {
    let count = 0;
    out = out.replace(pattern, (...args) => {
      const replaced = replace(...args);
      if (replaced !== args[0]) count += 1;
      return replaced;
    });
    summary.add(category, where, count);
  }
  return out;
}

function sanitizeValue(value, rules, summary, where) {
  if (typeof value === "string") return applyRules(value, rules, summary, where);
  if (Array.isArray(value)) return value.map((item, i) => sanitizeValue(item, rules, summary, `${where}[${i}]`));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitizeValue(item, rules, summary, `${where}.${key}`)]));
  }
  return value;
}

/** Fields whose whole value is replaced, regardless of its content. */
function formPlaceholder(name) {
  if (name === "user_name") return { category: "user name", value: PLACEHOLDER.user };
  if (/password/i.test(name)) return { category: "password", value: PLACEHOLDER.password };
  if (name === "sysparm_ck" || name === "g_ck") return { category: "csrf token", value: PLACEHOLDER.csrfToken };
  return null;
}

function sanitizeForm(form, rules, summary, where) {
  const out = {};
  for (const [name, value] of Object.entries(form)) {
    const fixed = formPlaceholder(name);
    if (fixed && value !== "") {
      if (value !== fixed.value) summary.add(fixed.category, `${where}.${name}`);
      out[name] = fixed.value;
    } else {
      out[name] = sanitizeValue(value, rules, summary, `${where}.${name}`);
    }
  }
  return out;
}

function sanitizeSetCookie(header, rules, summary, where) {
  const [pair = "", ...attributes] = header.split(";");
  const eq = pair.indexOf("=");
  const name = eq >= 0 ? pair.slice(0, eq).trim() : pair.trim();
  const value = eq >= 0 ? pair.slice(eq + 1).trim() : "";
  const safeValue = value === "" ? value : PLACEHOLDER.cookie;
  if (safeValue !== value) summary.add("cookie", where);
  return [`${applyRules(name, rules, summary, where)}=${safeValue}`, ...attributes.map((attr) => applyRules(attr, rules, summary, where))].join(";");
}

function sanitizeHeaders(headers, rules, summary, where) {
  const out = {};
  for (const [rawName, value] of Object.entries(headers ?? {})) {
    const name = rawName.toLowerCase();
    const at = `${where}.${name}`;
    if (!ALLOWED_RESPONSE_HEADERS.includes(name)) {
      summary.add("header dropped", at);
      continue;
    }
    const clean = (Array.isArray(value) ? value : [value]).map((item) =>
      name === "set-cookie" ? sanitizeSetCookie(String(item), rules, summary, at) : applyRules(String(item), rules, summary, at),
    );
    out[name] = Array.isArray(value) ? clean : clean[0];
  }
  return out;
}

function sanitizeExchange(exchange, rules, summary, where) {
  const { request = {}, response = {}, ...rest } = exchange;
  const cleanRequest = {};
  for (const [key, value] of Object.entries(request)) {
    if (key === "form") cleanRequest.form = sanitizeForm(value ?? {}, rules, summary, `${where}.request.form`);
    // Request headers are not part of the format (they carry the Cookie header).
    else if (key === "headers") summary.add("header dropped", `${where}.request.headers`, Math.max(1, Object.keys(value ?? {}).length));
    else cleanRequest[key] = sanitizeValue(value, rules, summary, `${where}.request.${key}`);
  }
  const cleanResponse = {};
  for (const [key, value] of Object.entries(response)) {
    cleanResponse[key] =
      key === "headers"
        ? sanitizeHeaders(value, rules, summary, `${where}.response.headers`)
        : sanitizeValue(value, rules, summary, `${where}.response.${key}`);
  }
  return { ...sanitizeValue(rest, rules, summary, where), request: cleanRequest, response: cleanResponse };
}

/**
 * Sanitizes a scenario: an ordered list of `{ name, exchange }` (name labels the
 * summary). Identities found in any exchange (e.g. the user name of the login
 * POST) are removed from all of them, and from `meta` (scenario.json) if given.
 */
export function sanitizeScenario(entries, options = {}) {
  const identities = collectIdentities(
    entries.map((e) => e.exchange),
    options,
  );
  const rules = makeRules(identities, options.salt ?? DEFAULT_SALT);
  const summary = new Summary();
  const sanitized = entries.map(({ name, exchange }) => ({ name, exchange: sanitizeExchange(exchange, rules, summary, name) }));
  const meta = options.meta ? { ...sanitizeValue(options.meta, rules, summary, "scenario.json"), sanitizerVersion: SANITIZER_VERSION } : undefined;
  return { entries: sanitized, summary, ...(meta ? { meta } : {}) };
}

/** Sanitizes a single exchange. */
export function sanitizeExchangeObject(exchange, options = {}) {
  const { entries, summary } = sanitizeScenario([{ name: "exchange", exchange }], options);
  return { exchange: entries[0].exchange, summary };
}

export function formatSummary(summary, label = "") {
  const lines = [`sanitize-fixture v${SANITIZER_VERSION}${label ? ` ${label}` : ""}: ${summary.total} change(s)`];
  for (const [category, { count, where }] of [...summary.categories].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const places = [...where];
    const shown = places.slice(0, 6).join(", ") + (places.length > 6 ? `, … (+${places.length - 6})` : "");
    lines.push(`  ${category.padEnd(20)} ${String(count).padStart(4)}  ${shown}`);
  }
  return `${lines.join("\n")}\n`;
}

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

const USAGE =
  "usage: node scripts/sanitize-fixture.mjs <raw.json | raw-dir> (--out <file | dir> | --in-place) " +
  "[--host <host>]... [--user <name>]... [--sys-id <32 hex>]... [--salt <text>]";

export function main(argv, io = { stdout: process.stdout, stderr: process.stderr }) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: "string" },
        "in-place": { type: "boolean" },
        host: { type: "string", multiple: true },
        user: { type: "string", multiple: true },
        "sys-id": { type: "string", multiple: true },
        salt: { type: "string" },
      },
    });
  } catch (error) {
    io.stderr.write(`${error.message}\n${USAGE}\n`);
    return 64;
  }
  const { values, positionals } = parsed;
  const input = positionals[0];
  if (!input || positionals.length > 1 || Boolean(values.out) === Boolean(values["in-place"]) || !existsSync(input)) {
    io.stderr.write(`${USAGE}\n`);
    return 64;
  }
  const options = { hosts: values.host ?? [], users: values.user ?? [], sysIds: values["sys-id"] ?? [], salt: values.salt };
  const output = values["in-place"] ? input : values.out;
  if (statSync(input).isDirectory()) {
    const files = readdirSync(input)
      .filter((f) => f.endsWith(".json") && f !== "scenario.json")
      .sort();
    const entries = files.map((name) => ({ name, exchange: readJson(path.join(input, name)) }));
    const metaFile = path.join(input, "scenario.json");
    const meta = existsSync(metaFile) ? readJson(metaFile) : undefined;
    const result = sanitizeScenario(entries, { ...options, meta });
    for (const { name, exchange } of result.entries) writeJson(path.join(output, name), exchange);
    if (result.meta) writeJson(path.join(output, "scenario.json"), result.meta);
    io.stdout.write(formatSummary(result.summary, `${files.length} exchange file(s) -> ${output}`));
  } else {
    const { exchange, summary } = sanitizeExchangeObject(readJson(input), options);
    writeJson(output, exchange);
    io.stdout.write(formatSummary(summary, `-> ${output}`));
  }
  io.stdout.write("Review the sanitized files and this summary before committing; `npm test` runs the fixture guard.\n");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
