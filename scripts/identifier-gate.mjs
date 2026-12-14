#!/usr/bin/env node
// The identifier gate (B-504; OD-04, OD-27, OD-39): employer identifiers and real instance hosts
// stay out of the tree and the history. Two checks:
//
// 1. A hashed deny-list kept outside the repository (its path in AI4SNOW_DENYLIST): salted HMAC
//    pairs (normalised length, HMAC-SHA256 keyed by the list's salt), looked up in every window of
//    each listed length of the normalised text, so a token inside a longer word, a file name or a
//    camel-case join still matches, and in every suffix of a host's labels and every single label
//    as an exact token. A rolling hash keyed by the salt filters the windows; only its hits get
//    an HMAC.
// 2. Plain host patterns (identifier-patterns.json), which a hash cannot express: every host under
//    a ServiceNow domain must be allow-listed. The other hits of the tree as it was when the gate
//    arrived are accepted by path and line hash (identifier-baseline.json) until B-509 scrubs them.
//
// Scope: the contents and paths of `git ls-files --cached --others --exclude-standard` (binary
// files by path only) and the output of scripts/gen-snapshot.mjs at its smallest scale; with
// --history instead, every commit message reachable from any ref with its notes, and every ref
// (its name, and an annotated tag's message); with --history --range <rev-range>, the messages
// and notes of the commits in the range and the current branch's name. A hit prints its file and
// line, a commit's short sha, a ref's position or `branch`, and the entry number or rule, never
// the matched text; a path segment that holds a hit is printed as <withheld>. In the full scan,
// commits whose message hits can be accepted by full sha (the baseline's `commits`, until B-505),
// and a commit only reachable from pull-request refs is a warning.
//
//   node scripts/identifier-gate.mjs [--root <dir>] [--no-snapshot] [--patterns <file>] [--baseline <file>]
//   node scripts/identifier-gate.mjs --history [--range <rev-range>] [--print-baseline] [--root <dir>] [--patterns <file>] [--baseline <file>]
//   node scripts/identifier-gate.mjs hash < <plain entries> > <list file outside the repository>
//
// Checking the generator output needs `npm run build` first. `hash` reads one entry per line from
// stdin (blank lines and `#` comments are skipped) and prints the list on stdout; it writes no
// file. Without AI4SNOW_DENYLIST the hashed part is skipped with a notice;
// AI4SNOW_DENYLIST_REQUIRED=true makes that a failure. Rules: CONTRIBUTING.md → Identifier gate.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, "..");
export const PATTERNS_FILE = path.join(here, "identifier-patterns.json");
export const BASELINE_FILE = path.join(here, "identifier-baseline.json");

/** First word of the list's salt line; another list format gets another word. */
export const LIST_FORMAT = "ai4snow-denylist-v1";
/** `hash` refuses shorter entries (normalised): they would match inside most words. */
export const MIN_ENTRY_LENGTH = 3;
/** `hash` warns below this length: such an entry also matches inside unrelated longer words. */
const SHORT_ENTRY_LENGTH = 5;
/**
 * Bits of the 32-bit rolling hash stored as an entry's prefilter value. 16 bits let through about
 * one window in 65,536 per entry, so the scan computes few HMACs, while the stored value says as
 * little as possible about the entry (DECISIONS B-504).
 */
const PREFILTER_BITS = 16;
const PREFILTER_SHIFT = 32 - PREFILTER_BITS;
/** The plain list the fixture guard read before B-504: it must not stay in the working tree. */
export const RETIRED_DENY_LIST = "test/fixtures/.deny-list";
/** Hits in the generator's output are reported under this prefix. */
export const SNAPSHOT_PREFIX = "<gen-snapshot>";
/** Printed instead of a path segment that holds a hit. */
export const WITHHELD = "<withheld>";
export const NOTICE =
  "identifier gate: NOTICE: the hashed deny-list was NOT checked, because AI4SNOW_DENYLIST is not set; only the host patterns ran. " +
  "Point AI4SNOW_DENYLIST at the list file outside the repository (CONTRIBUTING.md → Identifier gate); " +
  "AI4SNOW_DENYLIST_REQUIRED=true turns a missing list into a failure.";

const USAGE = `usage:
  node scripts/identifier-gate.mjs [--root <dir>] [--no-snapshot] [--patterns <file>] [--baseline <file>]
  node scripts/identifier-gate.mjs --history [--range <rev-range>] [--print-baseline] [--root <dir>] [--patterns <file>] [--baseline <file>]
  node scripts/identifier-gate.mjs hash < <plain entries> > <list file outside the repository>
`;

/** A problem with the gate's own inputs (list, patterns, baseline, build): the gate fails with the message. */
export class GateError extends Error {}

// ---------------------------------------------------------------------------------------------
// Normalisation

/** NFKC, lower case, every run of characters outside [a-z0-9] as one space. Text, paths and entries alike. */
export function normalise(text) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ");
}

/** normalise(text) as character codes, without a leading space, and the offset at which each line starts. */
function normaliseLines(text) {
  const folded = text.normalize("NFKC").toLowerCase();
  const codes = new Uint8Array(folded.length);
  const lineStarts = [0];
  let n = 0;
  let gap = true;
  for (let i = 0; i < folded.length; i++) {
    const c = folded.charCodeAt(i);
    if ((c >= 97 && c <= 122) || (c >= 48 && c <= 57)) {
      codes[n++] = c;
      gap = false;
    } else {
      if (!gap) {
        codes[n++] = 32;
        gap = true;
      }
      if (c === 10) lineStarts.push(n);
    }
  }
  return { codes: codes.subarray(0, n), lineStarts };
}

/** 1-based number of the line that holds `offset`, given the offsets at which lines start. */
function lineAt(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function lineOffsets(text) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const ENCODED = /\\\\|\\u\{([0-9a-f]{1,6})\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|\\[0bfnrtv]|&#x([0-9a-f]{1,6});|&#(\d{1,7});|&([a-z]{2,6});|(?:%[0-9a-f]{2})+/gi;

const fromCodePoint = (code) => (code <= 0x10ffff ? String.fromCodePoint(code) : undefined);

function decodePercent(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

/**
 * The text with JSON and JavaScript escapes, HTML character references and percent-encoding
 * decoded, line for line (a decoded line break becomes a space), or null when nothing was encoded.
 * Both views are checked, so an escape between or inside words hides nothing.
 */
export function decodeEscapes(text) {
  if (!/[\\&%]/.test(text)) return null;
  let changed = false;
  const decoded = text.replace(ENCODED, (match, braced, u4, x2, hexRef, decRef, name) => {
    let value;
    if (match === "\\\\") value = "\\";
    else if (name !== undefined) value = ENTITIES[name.toLowerCase()];
    else if (decRef !== undefined) value = fromCodePoint(Number(decRef));
    else if ((braced ?? u4 ?? x2 ?? hexRef) !== undefined) value = fromCodePoint(parseInt(braced ?? u4 ?? x2 ?? hexRef, 16));
    else if (match.startsWith("%")) value = decodePercent(match);
    else value = " ";
    if (value === undefined) return match;
    value = value.replace(/[\n\r\u2028\u2029]/g, " ");
    if (value !== match) changed = true;
    return value;
  });
  return changed ? decoded : null;
}

// ---------------------------------------------------------------------------------------------
// The hashed deny-list

const SYMBOLS = " 0123456789abcdefghijklmnopqrstuvwxyz";

const keys = new Map();

/** HMAC-SHA256 keyed by the list's salt (the bytes its hex encodes). */
const hmac = (secret, message) => createHmac("sha256", secret).update(message).digest();

/**
 * The list's key: the salt's bytes, and the rolling hash's odd base and a value per symbol, taken
 * from HMAC blocks keyed by the salt. A block's message holds a hyphen, so it is never an entry.
 */
function prefilterKey(salt) {
  let key = keys.get(salt);
  if (!key) {
    const secret = Buffer.from(salt, "hex");
    const blocks = [];
    for (let i = 0; 32 * i < 4 * (SYMBOLS.length + 1); i++) blocks.push(hmac(secret, `${LIST_FORMAT} prefilter ${i}`));
    const bytes = Buffer.concat(blocks);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const values = new Int32Array(128);
    for (let i = 0; i < SYMBOLS.length; i++) values[SYMBOLS.charCodeAt(i)] = view.getInt32(4 * (i + 1));
    key = { secret, base: view.getInt32(0) | 1, values };
    keys.set(salt, key);
  }
  return key;
}

/** h[i] is the polynomial hash (mod 2^32) of codes[0, i); a window [i, i + n) hashes to h[i + n] - h[i]·base^n. */
function prefixHashes(key, codes) {
  const h = new Int32Array(codes.length + 1);
  for (let i = 0; i < codes.length; i++) h[i + 1] = (Math.imul(h[i], key.base) + key.values[codes[i]]) | 0;
  return h;
}

function power(base, exponent) {
  let result = 1;
  for (let i = 0; i < exponent; i++) result = Math.imul(result, base);
  return result;
}

const asciiCodes = (text) => Uint8Array.from(text, (ch) => ch.charCodeAt(0));
/** An entry's (or a window's) hash: HMAC-SHA256 of the normalised text, keyed by the salt. */
const digestOf = (secret, normalised) => hmac(secret, normalised).toString("hex");

/** The prefilter value of a normalised entry (or window) under a salt. */
export function prefilterValue(salt, normalised) {
  return prefixHashes(prefilterKey(salt), asciiCodes(normalised))[normalised.length] >>> PREFILTER_SHIFT;
}

/**
 * The deny-list for plain entries, one per line (blank lines and `#` comments are skipped), in
 * input order: the salt line, then per entry its salted HMAC pair (normalised length,
 * HMAC-SHA256 keyed by the salt) and its prefilter value. Throws when an entry is too short;
 * errors and warnings name entry numbers, never entries.
 */
export function hashList(plain, { salt = randomBytes(32).toString("hex") } = {}) {
  const { secret } = prefilterKey(salt);
  const lines = [`${LIST_FORMAT} ${salt}`];
  const errors = [];
  const warnings = [];
  const seen = new Map();
  const short = [];
  const words = [];
  let number = 0;
  for (const raw of plain.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    number++;
    const entry = normalise(line).trim();
    if (entry.length < MIN_ENTRY_LENGTH) {
      errors.push(`entry ${number} normalises to ${entry.length} character(s); at least ${MIN_ENTRY_LENGTH} are needed`);
      continue;
    }
    if (seen.has(entry)) warnings.push(`entries ${seen.get(entry)} and ${number} are the same after normalisation`);
    else seen.set(entry, number);
    if (entry.length < SHORT_ENTRY_LENGTH) short.push(number);
    if (entry.includes(" ")) words.push(number);
    const prefilter = prefilterValue(salt, entry)
      .toString(16)
      .padStart(PREFILTER_BITS / 4, "0");
    lines.push(`${entry.length} ${prefilter} ${digestOf(secret, entry)}`);
  }
  if (number === 0) errors.push("no entry on stdin");
  if (errors.length > 0) throw new GateError(`no list written:\n  ${errors.join("\n  ")}`);
  const these = (numbers, one, many) => (numbers.length === 1 ? `entry ${numbers[0]} ${one}` : `entries ${numbers.join(", ")} ${many}`);
  if (short.length > 0)
    warnings.push(`${these(short, "is", "are")} shorter than ${SHORT_ENTRY_LENGTH} characters after normalisation: they also match inside longer words`);
  if (words.length > 0)
    warnings.push(
      `${these(words, "has", "have")} several words: they match with any separator between the words, not joined (CamelCase, host names); add the joined form as an entry of its own where it can occur`,
    );
  return { list: `${lines.join("\n")}\n`, entries: number, warnings };
}

/** Parses a deny-list: { salt, entries: [{ number, length, prefilter, digest }] }. Blank lines and `#` comments are ignored. */
export function parseList(text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
  const head = /^(\S+) ((?:[0-9a-f]{2}){16,64})$/.exec(lines[0] ?? "");
  if (!head || head[1] !== LIST_FORMAT) throw new GateError(`the deny-list does not start with its "${LIST_FORMAT} <salt>" line`);
  const shape = new RegExp(`^(\\d{1,4}) ([0-9a-f]{${PREFILTER_BITS / 4}}) ([0-9a-f]{64})$`);
  const entries = lines.slice(1).map((line, i) => {
    const m = shape.exec(line);
    if (!m || Number(m[1]) < MIN_ENTRY_LENGTH) throw new GateError(`deny-list entry ${i + 1} is malformed (expected "<length> <prefilter> <hmac>")`);
    return { number: i + 1, length: Number(m[1]), prefilter: parseInt(m[2], 16), digest: m[3] };
  });
  if (entries.length === 0) throw new GateError("the deny-list holds no entry");
  return { salt: head[2], entries };
}

/**
 * A matcher for a deny-list. `scan(text)` returns [{ line, entry }] (1-based line where the match
 * starts, entry number), at most one per line and entry, from the text and its decoded view;
 * `exact(token)` returns the entry number a whole token is (after normalisation), or undefined.
 */
export function createMatcher(listText) {
  const { salt, entries } = parseList(listText);
  const key = prefilterKey(salt);
  const groups = new Map();
  for (const entry of entries) {
    let group = groups.get(entry.length);
    if (!group) {
      group = { length: entry.length, pow: power(key.base, entry.length), filter: new Uint8Array(1 << PREFILTER_BITS), digests: new Map() };
      groups.set(entry.length, group);
    }
    group.filter[entry.prefilter] = 1;
    if (!group.digests.has(entry.digest)) group.digests.set(entry.digest, entry.number);
  }
  const ordered = [...groups.values()].sort((a, b) => a.length - b.length);

  const scanView = (text, found) => {
    const { codes, lineStarts } = normaliseLines(text);
    const h = prefixHashes(key, codes);
    for (const { length, pow, filter, digests } of ordered) {
      for (let i = 0, last = codes.length - length; i <= last; i++) {
        if (filter[((h[i + length] - Math.imul(h[i], pow)) | 0) >>> PREFILTER_SHIFT] === 0) continue;
        if (codes[i] === 32 || codes[i + length - 1] === 32) continue;
        const number = digests.get(digestOf(key.secret, Buffer.from(codes.buffer, codes.byteOffset + i, length).toString("latin1")));
        if (number === undefined) continue;
        const line = lineAt(lineStarts, i);
        found.set(`${line} ${number}`, { line, entry: number });
      }
    }
  };

  return {
    entries: entries.length,
    /** `decoded` is decodeEscapes(text), when the caller has it already. */
    scan(text, decoded = decodeEscapes(text)) {
      const found = new Map();
      scanView(text, found);
      if (decoded !== null) scanView(decoded, found);
      return [...found.values()].sort((a, b) => a.line - b.line || a.entry - b.entry);
    },
    exact(token) {
      const normalised = normalise(token).trim();
      return groups.get(normalised.length)?.digests.get(digestOf(key.secret, normalised));
    },
  };
}

/** Whether `file` is `dir` or under it; a name that merely starts with `..` is inside. */
export function isInside(file, dir) {
  const relative = path.relative(dir, file);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * The deny-list named by AI4SNOW_DENYLIST: { matcher, notice }. Without the variable the matcher is
 * null and `notice` says so, unless AI4SNOW_DENYLIST_REQUIRED is `true`. A named list that is
 * missing, malformed or inside the repository is a GateError. Messages never print the list's path.
 */
export function loadDenyList({ env = process.env, root = REPO_ROOT } = {}) {
  const file = env.AI4SNOW_DENYLIST?.trim();
  if (!file) {
    if (env.AI4SNOW_DENYLIST_REQUIRED?.trim().toLowerCase() === "true")
      throw new GateError("AI4SNOW_DENYLIST_REQUIRED is true, but AI4SNOW_DENYLIST is not set: the hashed deny-list cannot be checked");
    return { matcher: null, notice: NOTICE };
  }
  const unreadable = "AI4SNOW_DENYLIST does not name a readable file";
  let real;
  try {
    real = realpathSync.native(path.resolve(file));
    if (!lstatSync(real).isFile()) throw new Error("not a file");
  } catch {
    throw new GateError(unreadable);
  }
  let realRoot = path.resolve(root);
  try {
    realRoot = realpathSync.native(realRoot);
  } catch {
    // A missing root fails later, in git ls-files.
  }
  if (isInside(real, realRoot)) throw new GateError("the deny-list named by AI4SNOW_DENYLIST is inside the repository: keep it outside");
  let text;
  try {
    text = readFileSync(real, "utf8");
  } catch {
    // EACCES, EPERM, …: the error would name the file.
    throw new GateError(unreadable);
  }
  return { matcher: createMatcher(text), notice: null };
}

// ---------------------------------------------------------------------------------------------
// Host patterns and the baseline

function readJson(file, what) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new GateError(`cannot read the ${what}: ${error.message.split("\n")[0]}`);
  }
}

/** The host rules: { rules: [{ name, domains: [...], allow: { <reason>: [<glob>, ...] } }] }. */
export function readPatterns(file = PATTERNS_FILE) {
  const patterns = readJson(file, "host patterns");
  const valid = (rule) => typeof rule?.name === "string" && Array.isArray(rule.domains) && Object.values(rule.allow ?? {}).every(Array.isArray);
  if (!Array.isArray(patterns?.rules) || !patterns.rules.every(valid)) throw new GateError("the host patterns need rules with a name, domains and allow lists");
  return patterns;
}

/**
 * The baseline: { hits, commits }. `hits` accepts host-pattern hits of the tree by path and line
 * hash ([{ path, lineSha256 }]); `commits` accepts the commits whose message or note hits, by full
 * sha ([{ sha }], optional). Both only shrink.
 */
export function readBaseline(file = BASELINE_FILE) {
  const { hits, commits = [] } = readJson(file, "baseline") ?? {};
  if (!Array.isArray(hits) || !hits.every((hit) => typeof hit?.path === "string" && /^[0-9a-f]{64}$/.test(hit.lineSha256 ?? "")))
    throw new GateError("the baseline needs a hits list of { path, lineSha256 } entries");
  if (!Array.isArray(commits) || !commits.every((commit) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit?.sha ?? "")))
    throw new GateError("the baseline's commits list needs { sha } entries, each a full commit sha");
  return { hits, commits };
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Compiled host rules. A host is one or more labels before one of the rule's domains, with any
 * number of backslashes before each dot (a regular expression or an escaped string writes
 * `dev1\.service-now\.com`); a label run that starts right after `}` is a template
 * (`${name}1.service-now.com`), not a host. An allow entry is a glob over the labels before the
 * domain, where `*` stands for letters, digits and hyphens.
 */
function compileRules(patterns) {
  return patterns.rules.map((rule) => {
    const globs = Object.values(rule.allow)
      .flat()
      .map((glob) => escapeRegExp(glob.toLowerCase()).replaceAll("\\*", "[a-z0-9-]*"));
    const domains = rule.domains.map((domain) => escapeRegExp(domain).replaceAll("\\.", "\\\\*\\."));
    return {
      name: rule.name,
      hosts: new RegExp(`(?<![a-z0-9}-])((?:[a-z0-9-]+\\\\*\\.)+)(?:${domains.join("|")})(?![a-z0-9-])`, "gi"),
      allowed: new RegExp(`^(?:${globs.join("|")})$`),
    };
  });
}

/** Letters that form an escape after a backslash (`\b`, `\s`, `\n`, …) and so may start a host's match. */
const ESCAPE_LETTERS = new Set("bBdDsSwWnrtfv0");

/**
 * Every host in `text` under a rule's domains: [{ index, rule, allowed, readings }], where a reading
 * is the host without backslashes, in lower case. Right after a backslash an escape letter may
 * start the match (`/\bdev1\.service-now\.com/`), so the host is also read without it, and it
 * passes when either reading is allowed; any other letter stays (`C:\dir\pacme…` is not `acme…`).
 * A backslash never hides a host.
 */
function findHosts(rules, text) {
  const found = [];
  for (const rule of rules) {
    for (const m of text.matchAll(rule.hosts)) {
      const host = m[0].replaceAll("\\", "").toLowerCase();
      const labels = m[1].replaceAll("\\", "").slice(0, -1).toLowerCase();
      const readings = text[m.index - 1] === "\\" && ESCAPE_LETTERS.has(m[0][0]) ? [host, host.slice(1)] : [host];
      const allowed = rule.allowed.test(labels) || (readings.length > 1 && rule.allowed.test(labels.slice(1)));
      found.push({ index: m.index, rule: rule.name, allowed, readings });
    }
  }
  return found;
}

/** Every suffix of a host's labels, then every single label: `eu.acme.service-now.com` → itself, `acme.service-now.com`, …, `com`, `eu`, …. */
export function hostTokens(host) {
  const labels = host.split(".");
  return [...new Set([...labels.map((_, i) => labels.slice(i).join(".")), ...labels])];
}

/**
 * The host findings of `text`: { index, rule } for a host outside the allow-list, and { index,
 * entry } for a host whose label suffix or single label is a deny-list entry, looked up as an
 * exact token (on top of the window scan).
 */
function hostFindings(rules, matcher, text) {
  const findings = [];
  for (const host of findHosts(rules, text)) {
    if (!host.allowed) findings.push({ index: host.index, rule: host.rule });
    if (!matcher) continue;
    const entries = new Set();
    for (const reading of host.readings) for (const token of hostTokens(reading)) entries.add(matcher.exact(token));
    for (const entry of entries) if (entry !== undefined) findings.push({ index: host.index, entry });
  }
  return findings;
}

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

// ---------------------------------------------------------------------------------------------
// The scan

/** Every path git would commit: tracked files and untracked files that are not ignored. */
export function listTreeFiles(root) {
  let out;
  try {
    out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, maxBuffer: 256 * 1024 * 1024 });
  } catch (error) {
    throw new GateError(`git ls-files failed in the scanned folder (the gate needs a git checkout and git on PATH): ${error.message.split("\n")[0]}`);
  }
  return [...new Set(out.toString("utf8").split("\0").filter(Boolean))].sort();
}

/** The text of a file, or null for a binary file (a NUL byte in the first 8000 bytes, as git decides; UTF-16 with a BOM is text). */
function textOf(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return Buffer.from(bytes.subarray(2, bytes.length - (bytes.length % 2)))
      .swap16()
      .toString("utf16le");
  return bytes.subarray(0, 8000).includes(0) ? null : bytes.toString("utf8");
}

function createScanner({ matcher, rules }) {
  const found = new Map();
  const add = (hit) => found.set(`${hit.file}\0${hit.line}\0${hit.entry ?? hit.rule}`, hit);
  return {
    found,
    add,
    /** A path, and the content when it is text (null for a binary file or a folder). */
    scan(file, text) {
      for (const { rule, entry } of hostFindings(rules, matcher, file))
        add(rule ? { file, line: 0, rule, lineSha256: sha256(file) } : { file, line: 0, entry });
      for (const { entry } of matcher?.scan(file) ?? []) add({ file, line: 0, entry });
      if (text === null || text === "") return;
      let rawLines;
      const views = [text];
      const decoded = decodeEscapes(text);
      if (decoded !== null) views.push(decoded);
      for (const view of views) {
        const findings = hostFindings(rules, matcher, view);
        if (findings.length === 0) continue;
        const starts = lineOffsets(view);
        rawLines ??= text.split("\n");
        for (const { index, rule, entry } of findings) {
          const line = lineAt(starts, index);
          add(rule ? { file, line, rule, lineSha256: sha256(rawLines[line - 1].replace(/\r$/, "")) } : { file, line, entry });
        }
      }
      for (const { line, entry } of matcher?.scan(text, decoded) ?? []) add({ file, line, entry });
    },
  };
}

/** The generator's output at its smallest scale (the table count at the knowledge floor), scanned under SNAPSHOT_PREFIX. */
async function scanSnapshot(scanner) {
  let gen;
  let store;
  try {
    gen = await import("./gen-snapshot.mjs");
    store = await import("../build/knowledge/store.js");
  } catch (error) {
    throw new GateError(`the generator output needs \`npm run build\` first (or pass --no-snapshot): ${error.message.split("\n")[0]}`);
  }
  const home = mkdtempSync(path.join(tmpdir(), "ai4snow-identifier-gate-"));
  try {
    gen.writeSnapshot({ seed: 1, scale: store.MIN_TABLES / gen.REFERENCE.tables, home });
    let count = 0;
    for (const entry of readdirSync(home, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = path.join(entry.parentPath, entry.name);
      scanner.scan(`${SNAPSHOT_PREFIX}/${path.relative(home, full).split(path.sep).join("/")}`, textOf(readFileSync(full)));
      count++;
    }
    return count;
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

/**
 * Runs the gate. Returns { hits, baselined, stale, files, bytes, binaries, snapshotFiles, ms }:
 * `hits` are the deny-list and host hits the baseline does not accept ({ file, line, entry } or
 * { file, line, rule, lineSha256 }; line 0 is the path), `stale` the baseline entries no hit matched.
 */
export async function runGate({ root = REPO_ROOT, matcher = null, patterns = readPatterns(), baseline = readBaseline().hits, snapshot = true } = {}) {
  const started = performance.now();
  const scanner = createScanner({ matcher, rules: compileRules(patterns) });
  const files = listTreeFiles(root);
  let bytes = 0;
  let binaries = 0;
  for (const file of files) {
    const full = path.join(root, file);
    let text = null;
    try {
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) text = readlinkSync(full);
      else if (stat.isFile()) {
        const content = readFileSync(full);
        bytes += content.length;
        text = textOf(content);
        if (text === null) binaries++;
      }
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") continue; // deleted in the working tree, still in the index
      throw new GateError(`cannot read ${displayPath(file, { matcher, patterns })} (${error.code ?? error.message})`);
    }
    scanner.scan(file, text);
  }
  if (existsSync(path.join(root, RETIRED_DENY_LIST))) scanner.add({ file: RETIRED_DENY_LIST, line: 0, rule: "retired-deny-list" });
  const snapshotFiles = snapshot ? await scanSnapshot(scanner) : 0;

  const accepted = new Map(baseline.map((entry) => [`${entry.path}\0${entry.lineSha256}`, entry]));
  const matched = new Set();
  const hits = [];
  let baselined = 0;
  for (const hit of scanner.found.values()) {
    const key = `${hit.file}\0${hit.lineSha256}`;
    if (hit.rule && hit.rule !== "retired-deny-list" && accepted.has(key)) {
      matched.add(key);
      baselined++;
    } else hits.push(hit);
  }
  hits.sort(
    (a, b) =>
      (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.line - b.line || (a.entry ?? 0) - (b.entry ?? 0) || (a.rule ?? "").localeCompare(b.rule ?? ""),
  );
  const stale = [...accepted].filter(([key]) => !matched.has(key)).map(([, entry]) => entry);
  return { hits, baselined, stale, files: files.length, bytes, binaries, snapshotFiles, ms: Math.round(performance.now() - started) };
}

/**
 * The hits of one text about to be written into the tree (the eval harness's writer, B-514): the
 * tree scan's host rules and hashed list, over the text and the path it would have, with no
 * baseline, as nothing new is accepted.
 */
export function scanText(name, text, { matcher = null, patterns = readPatterns() } = {}) {
  const scanner = createScanner({ matcher, rules: compileRules(patterns) });
  scanner.scan(name, text);
  return [...scanner.found.values()].sort((a, b) => a.line - b.line || (a.entry ?? 0) - (b.entry ?? 0) || (a.rule ?? "").localeCompare(b.rule ?? ""));
}

// Pull-request heads as CI fetches them: refs/pull/<n>/head into refs/remotes/pull/<n>.
const PULL_REFS = "refs/remotes/pull/*";

/**
 * The range npm test checks: `refs/remotes/origin/main..HEAD`, by its full name, which a tag or a
 * branch named `origin/main` cannot shadow; null when `root` is not a git work tree, HEAD has no
 * commit yet (an orphan branch) or the remote-tracking ref does not resolve.
 */
export function defaultRange(root = REPO_ROOT) {
  const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  if (git("rev-parse", "--is-inside-work-tree").stdout?.trim() !== "true") return null;
  if (git("rev-parse", "--verify", "--quiet", "HEAD^{commit}").status !== 0) return null;
  if (git("rev-parse", "--verify", "--quiet", "refs/remotes/origin/main^{commit}").status !== 0) return null;
  return "refs/remotes/origin/main..HEAD";
}

/**
 * The history mode. Without `range`: every commit message reachable from any ref (`git log --all`)
 * with the notes attached to it (`--notes='*'`), and every ref, its name and, for an annotated
 * tag, its message; a shallow clone is refused. With `range` (e.g. `refs/remotes/origin/main..HEAD`):
 * the messages and notes of the commits in the range, and the current branch's name.
 * Returns { hits, warnings, baselined, stale, refused, hitCommits, commits, refs, ms }. A hit is
 * { where, entry } or { where, rule }, `where` being `commit <short sha>`, `commit <short sha> (note)`,
 * `ref <n>` (the position in `git for-each-ref`), `ref <n> (tag message)` or `branch`, never the
 * text. The baseline ([{ sha }]) serves the full scan only and accepts a commit's message, never
 * its note: a note can change without changing the sha. Its entry is stale when the commit is not
 * in the history (or only in pull-request refs, whose messages it never accepts) or, with the
 * deny-list, when the commit's message no longer hits: without the list the hashed part cannot be
 * judged, so an entry whose commit is still on a branch is not stale then (a run with the list
 * judges it). A range accepts nothing: an entry for
 * one of its commits is refused, since a commit of the branch can still be reworded. In the full
 * scan, a commit only reachable from pull-request refs (and those refs' names) gives warnings,
 * not hits: anyone can open a pull request, and nobody here can delete its ref. `hitCommits` holds
 * the full sha of every other commit whose message hits.
 */
export function scanHistory({ root = REPO_ROOT, matcher = null, patterns = readPatterns(), range = null, baseline = [] } = {}) {
  const started = performance.now();
  const rules = compileRules(patterns);
  const run = (args, { optional = false } = {}) => {
    try {
      return execFileSync("git", ["-c", "log.showSignature=false", ...args], {
        cwd: root,
        maxBuffer: 1024 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      }).toString("utf8");
    } catch (error) {
      if (optional) return null;
      throw new GateError(`git ${args[0]} failed (the history scan needs a git repository): ${String(error.stderr ?? error.message).split("\n")[0]}`);
    }
  };
  if (range !== null && (range === "" || range.startsWith("-"))) throw new GateError("--range needs a revision range such as refs/remotes/origin/main..HEAD");
  if (range === null && run(["rev-parse", "--is-shallow-repository"]).trim() === "true")
    throw new GateError("the history scan needs every commit, and this clone is shallow (in CI: fetch-depth: 0)");
  const accepted = new Set(range === null ? baseline.map((entry) => entry.sha) : []);
  const pullOnly = new Set(
    range === null
      ? (run(["rev-list", `--glob=${PULL_REFS}`, "--not", `--exclude=${PULL_REFS}`, "--all"], { optional: true }) ?? "").split("\n").filter(Boolean)
      : [],
  );
  const found = new Map();
  const warned = new Map();
  const scanned = new Set();
  const messageHits = new Set();
  const findings = (where, text) => [
    ...hostFindings(rules, matcher, text).map(({ rule, entry }) => (rule ? { where, rule } : { where, entry })),
    ...(matcher?.scan(text) ?? []).map(({ entry }) => ({ where, entry })),
  ];
  const report = (hits, into) => {
    for (const hit of hits) into.set(`${hit.where}\0${hit.entry ?? hit.rule}`, hit);
  };
  const log = run(["log", ...(range === null ? ["--all"] : [range]), "--notes=*", "-z", "--format=%H%x01%h%x01%B%x01%N"]);
  for (const record of log.split("\0")) {
    if (record === "") continue;
    const [sha, short, ...rest] = record.split("\x01");
    const notes = rest.length > 1 ? rest.pop() : "";
    const into = pullOnly.has(sha) ? warned : found;
    scanned.add(sha);
    const message = findings(`commit ${short}`, rest.join("\x01"));
    if (message.length > 0 && into === found) messageHits.add(sha);
    if (!(accepted.has(sha) && into === found)) report(message, into);
    if (notes.trim() !== "") report(findings(`commit ${short} (note)`, notes), into);
  }
  let refs = 0;
  if (range === null) {
    const records = run(["for-each-ref", "--format=%(refname)%00%(objecttype)%00%(contents)%00%00"])
      .split("\0\0\n")
      .filter((record) => record !== "");
    records.forEach((record, i) => {
      const [name, type, contents = ""] = record.split("\0");
      const into = name.startsWith(PULL_REFS.slice(0, -1)) ? warned : found;
      report(findings(`ref ${i + 1}`, name), into);
      if (type === "tag") report(findings(`ref ${i + 1} (tag message)`, contents), into);
    });
    refs = records.length;
  } else {
    const branch = run(["symbolic-ref", "--quiet", "--short", "HEAD"], { optional: true })?.trim();
    if (branch) report(findings("branch", branch), found);
  }
  return {
    hits: [...found.values()],
    warnings: [...warned.values()],
    baselined: [...messageHits].filter((sha) => accepted.has(sha)).length,
    stale: range === null ? baseline.filter(({ sha }) => !messageHits.has(sha) && (matcher !== null || !scanned.has(sha) || pullOnly.has(sha))) : [],
    refused: range === null ? [] : baseline.filter(({ sha }) => scanned.has(sha)),
    hitCommits: [...messageHits].sort(),
    commits: scanned.size,
    refs,
    ms: Math.round(performance.now() - started),
  };
}

/** One line per history hit: the commit, ref or branch and the entry or rule, never the text. */
export function formatHistoryHit(hit) {
  return hit.entry !== undefined
    ? `${hit.where}: deny-list entry ${hit.entry}`
    : `${hit.where}: host rule ${hit.rule} (not allow-listed in scripts/identifier-patterns.json)`;
}

export function formatStaleCommit(entry) {
  return `baseline commit ${entry.sha.slice(0, 12)} is not in the history or its message no longer hits: remove it from the commits of scripts/identifier-baseline.json (the baseline only shrinks)`;
}

export function formatRefusedCommit(entry) {
  return `baseline commit ${entry.sha.slice(0, 12)} is in the range: commits of this branch cannot be baselined: reword them, and remove the entry from scripts/identifier-baseline.json`;
}

/** The commits list for the baseline, as JSON entries: full shas only, never text. */
export function formatCommitBaseline(shas) {
  return shas.length === 0 ? "[]\n" : `[\n${shas.map((sha) => `  { "sha": "${sha}" }`).join(",\n")}\n]\n`;
}

/** A path for output: every segment that holds a deny-list entry or a host outside the allow-list is withheld. */
export function displayPath(file, { matcher = null, patterns = readPatterns() } = {}) {
  const rules = compileRules(patterns);
  const holds = (text) => (matcher?.scan(text).length ?? 0) > 0 || hostFindings(rules, matcher, text).length > 0;
  const shown = file
    .split("/")
    .map((segment) => (holds(segment) ? WITHHELD : segment))
    .join("/");
  return holds(shown) ? WITHHELD : shown;
}

/** One line per hit: where it is and which entry or rule matched, never the matched text. */
export function formatHit(hit, context = {}) {
  const where = hit.line > 0 ? `${displayPath(hit.file, context)}:${hit.line}` : `${displayPath(hit.file, context)} (file name)`;
  if (hit.entry !== undefined) return `${where}: deny-list entry ${hit.entry}`;
  if (hit.rule === "retired-deny-list")
    return `${where}: the plain deny-list is retired (B-504): hash it into a list outside the repository with \`node scripts/identifier-gate.mjs hash\`, point AI4SNOW_DENYLIST at that, and delete this file`;
  return `${where}: host rule ${hit.rule} (not allow-listed in scripts/identifier-patterns.json)`;
}

export function formatStale(entry, context = {}) {
  return `${displayPath(entry.path, context)}: baseline entry ${entry.lineSha256.slice(0, 12)} matches no hit any more: remove it from scripts/identifier-baseline.json (the baseline only shrinks)`;
}

// ---------------------------------------------------------------------------------------------
// Command line

/** Runs the command line; resolves to the exit code (0 pass, 1 hits or a gate error, 64 usage or a refused entry). */
export async function main(argv, io = {}) {
  const { stdout = process.stdout, stderr = process.stderr, env = process.env, readStdin = () => readFileSync(0, "utf8") } = io;
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        root: { type: "string" },
        "no-snapshot": { type: "boolean" },
        patterns: { type: "string" },
        baseline: { type: "string" },
        history: { type: "boolean" },
        range: { type: "string" },
        "print-baseline": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    stderr.write(`${error.message}\n${USAGE}`);
    return 64;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    stdout.write(USAGE);
    return 0;
  }
  const command = positionals[0] ?? "check";
  const historyOnly = values.range !== undefined || values["print-baseline"];
  if (
    positionals.length > 1 ||
    !["check", "hash"].includes(command) ||
    (values.history && command !== "check") ||
    (historyOnly && !values.history) ||
    (values["print-baseline"] && values.range !== undefined)
  ) {
    stderr.write(USAGE);
    return 64;
  }
  try {
    if (command === "hash") {
      let hashed;
      try {
        hashed = hashList(readStdin());
      } catch (error) {
        if (!(error instanceof GateError)) throw error;
        stderr.write(`identifier gate: ${error.message}\n`);
        return 64;
      }
      const { list, entries, warnings } = hashed;
      stdout.write(list);
      for (const warning of warnings) stderr.write(`identifier gate: warning: ${warning}\n`);
      stderr.write(
        `identifier gate: ${entries} entr${entries === 1 ? "y" : "ies"} hashed. Keep the list outside the repository and point AI4SNOW_DENYLIST at it.\n`,
      );
      return 0;
    }
    const root = path.resolve(values.root ?? REPO_ROOT);
    const { matcher, notice } = loadDenyList({ env, root });
    if (notice) stderr.write(`${notice}\n`);
    const patterns = readPatterns(values.patterns ?? PATTERNS_FILE);
    const list = `deny-list: ${matcher ? `${matcher.entries} entr${matcher.entries === 1 ? "y" : "ies"}` : "not checked"}`;
    const baseline = readBaseline(values.baseline ?? BASELINE_FILE);
    if (values.history) {
      const history = scanHistory({ root, matcher, patterns, range: values.range ?? null, baseline: baseline.commits });
      if (values["print-baseline"]) {
        stdout.write(formatCommitBaseline(history.hitCommits));
        const others = history.hits.filter((hit) => !/^commit \S+$/.test(hit.where)).length;
        stderr.write(
          `identifier gate: ${history.hitCommits.length} commit(s) whose message hits, as entries for the commits of scripts/identifier-baseline.json; ` +
            `${others} other hit(s), which no baseline accepts: edit or remove those notes, rename or delete those refs; ` +
            `${history.warnings.length} warning(s) for pull-request refs\n`,
        );
        return 0;
      }
      for (const hit of history.hits) stdout.write(`identifier gate: ${formatHistoryHit(hit)}\n`);
      for (const hit of history.warnings) stdout.write(`identifier gate: warning (pull-request refs only): ${formatHistoryHit(hit)}\n`);
      for (const entry of history.stale) stdout.write(`identifier gate: ${formatStaleCommit(entry)}\n`);
      for (const entry of history.refused) stdout.write(`identifier gate: ${formatRefusedCommit(entry)}\n`);
      const passed = history.hits.length === 0 && history.stale.length === 0 && history.refused.length === 0;
      stdout.write(
        `identifier gate: history${values.range === undefined ? "" : " range"} ${passed ? "passed" : "FAILED"}: ${history.hits.length} hit(s), ${history.warnings.length} warning(s); ` +
          `baseline: ${history.baselined} accepted, ${history.stale.length} stale, ${history.refused.length} refused; ` +
          `${history.commits} commits and ${history.refs} refs in ${history.ms} ms; ${list}\n`,
      );
      return passed ? 0 : 1;
    }
    const result = await runGate({ root, matcher, patterns, baseline: baseline.hits, snapshot: !values["no-snapshot"] });
    const context = { matcher, patterns };
    for (const hit of result.hits) stdout.write(`identifier gate: ${formatHit(hit, context)}\n`);
    for (const entry of result.stale) stdout.write(`identifier gate: ${formatStale(entry, context)}\n`);
    const ok = result.hits.length === 0 && result.stale.length === 0;
    stdout.write(
      `identifier gate: ${ok ? "passed" : "FAILED"}: ${result.hits.length} hit(s), ${result.baselined} baselined, ${result.stale.length} stale baseline entr${result.stale.length === 1 ? "y" : "ies"}; ` +
        `${result.files} paths (${(result.bytes / 1e6).toFixed(1)} MB, ${result.binaries} binary) and ${result.snapshotFiles} generator files in ${result.ms} ms; ${list}\n`,
    );
    return ok ? 0 : 1;
  } catch (error) {
    if (!(error instanceof GateError)) throw error;
    stderr.write(`identifier gate: ${error.message}\n`);
    return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
