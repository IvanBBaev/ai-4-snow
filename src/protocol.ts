// The contract between a generated script and the runner. The runner wraps the
// script in a function, so the script can simply `return` a JSON-serialisable
// value; the wrapper prints it behind a marker, and catches any thrown error the
// same way. The wrapper prefix sits on the script's first line, so the line
// numbers the platform reports match the script as written.
//
// The markers carry a fresh random nonce per run. Printed instance data (a
// record value, a business rule's gs.print) cannot know it, so it cannot forge
// a result or an error.

import { randomBytes } from "node:crypto";
import { PRINT_PREFIX } from "./page.js";

export interface ScriptError {
  /** "compile": the platform refused to compile the script (no line of it ran). */
  kind?: "compile";
  message: string;
  line?: number;
  stack?: string;
  /** Compile errors: the script lines around `line` (at most 5). */
  source?: string[];
}

export interface ParsedOutput {
  /** Value the script returned, when it returned one. */
  result?: unknown;
  /** Error the script threw, caught by the wrapper. */
  error?: ScriptError;
  /** Every other printed line (gs.print / gs.info / gs.log echo). */
  logs: string[];
  /** Anomalies in the output, e.g. more than one wrapper marker. */
  warnings?: string[];
}

export interface Markers {
  result: string;
  error: string;
}

/** A 128-bit random nonce, hex-encoded. One per run. */
export function newNonce(): string {
  return randomBytes(16).toString("hex");
}

export function markersFor(nonce: string): Markers {
  return { result: `@@A4S:${nonce}:R@@`, error: `@@A4S:${nonce}:E@@` };
}

const WRAPPER_PREFIX = "(function () { try { var __ai4snowResult = (function () {";
const WRAPPER_SUFFIX_START = "})(); if (typeof __ai4snowResult !== 'undefined')";

/** ES5 on purpose: the global scope evaluates in ES5 mode ("Script ES Level: 0"). */
export function wrapScript(script: string, nonce: string): string {
  const markers = markersFor(nonce);
  return (
    WRAPPER_PREFIX +
    script +
    "\n" +
    WRAPPER_SUFFIX_START +
    " { gs.print('" +
    markers.result +
    "' + JSON.stringify(__ai4snowResult)); } } catch (e) { gs.print('" +
    markers.error +
    "' + JSON.stringify({ message: String((e && e.message) || e), line: e && e.lineNumber, stack: e && e.stack ? String(e.stack) : '' })); } })();"
  );
}

/**
 * Strips the platform's "*** Script: " prefix from a printed line, and the
 * wrapper prefix from the source the platform echoes on a compilation error.
 */
function cleanLine(line: string): string {
  const printed = line.startsWith(PRINT_PREFIX) ? line.slice(PRINT_PREFIX.length) : line;
  return printed.startsWith(WRAPPER_PREFIX) ? printed.slice(WRAPPER_PREFIX.length) : printed;
}

type Marked = { kind: "result" | "error"; value?: unknown; bad?: string };

/**
 * Only a line printed by gs.print carries a marker. The platform echoes the
 * wrapped source on a compilation error, and that echo contains the marker text.
 */
function parseMarked(line: string, markers: Markers): Marked | null {
  for (const kind of ["result", "error"] as const) {
    const start = PRINT_PREFIX + markers[kind];
    if (!line.startsWith(start)) continue;
    const json = line.slice(start.length);
    try {
      return { kind, value: JSON.parse(json) };
    } catch {
      return { kind, bad: json };
    }
  }
  return null;
}

/**
 * Rhino reports lineNumber 0 for a thrown Error; the real line is the first
 * "script:<n>" frame of the stack.
 */
function errorLine(value: Partial<ScriptError> | undefined): number | undefined {
  if (typeof value?.line === "number" && value.line > 0) return value.line;
  const frame = typeof value?.stack === "string" ? value.stack.match(/\bscript:(\d+)/) : null;
  const line = frame?.[1] ? Number(frame[1]) : 0;
  return line > 0 ? line : undefined;
}

function applyMarked(parsed: ParsedOutput, marked: Marked): void {
  if (marked.kind === "result") {
    if (marked.bad !== undefined) {
      parsed.error = { message: `Result marker carried invalid JSON: ${marked.bad.slice(0, 200)}` };
    } else {
      parsed.result = marked.value;
    }
    return;
  }
  const value = marked.value as Partial<ScriptError> | undefined;
  const line = errorLine(value);
  parsed.error = {
    message: typeof value?.message === "string" ? value.message : String(marked.bad ?? "unknown error"),
    ...(line ? { line } : {}),
    ...(value?.stack ? { stack: value.stack } : {}),
  };
}

/**
 * Reads the output of a run wrapped with `nonce`. The wrapper epilogue prints
 * exactly one marker (result or error), and it prints it last, so the last
 * marked line is the one accepted; any other marked line is ignored with a warning.
 */
export function parseOutput(output: string, nonce: string, options: { printedOnly?: boolean } = {}): ParsedOutput {
  const markers = markersFor(nonce);
  const parsed: ParsedOutput = { logs: [] };
  const marked: Marked[] = [];
  for (const raw of output.split("\n")) {
    const found = parseMarked(raw, markers);
    if (found) {
      marked.push(found);
      continue;
    }
    // The echoed wrapper (the platform may truncate it) is not the script's output.
    if (raw.startsWith(WRAPPER_SUFFIX_START.slice(0, 30))) continue;
    // After a compile error everything not printed is the platform's echo of the script.
    if (options.printedOnly && !raw.startsWith(PRINT_PREFIX)) continue;
    if (raw.trim().length > 0) parsed.logs.push(cleanLine(raw));
  }
  const accepted = marked.at(-1);
  if (accepted) applyMarked(parsed, accepted);
  if (marked.length > 1) {
    parsed.warnings = [`${marked.length - 1} extra result/error marker(s) in the output were ignored`];
  }
  return parsed;
}
