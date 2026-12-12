// The contract between a generated script and the runner. The runner wraps the
// script in a function, so the script can simply `return` a JSON-serialisable
// value; the wrapper prints it behind a marker, and catches any thrown error the
// same way. The wrapper prefix sits on the script's first line, so the line
// numbers the platform reports match the script as written.

export const RESULT_MARKER = "@@AI4SNOW_RESULT@@";
export const ERROR_MARKER = "@@AI4SNOW_ERROR@@";

export interface ScriptError {
  message: string;
  line?: number;
  stack?: string;
}

export interface ParsedOutput {
  /** Value the script returned, when it returned one. */
  result?: unknown;
  /** Error the script threw, caught by the wrapper. */
  error?: ScriptError;
  /** Every other printed line (gs.print / gs.info / gs.log echo). */
  logs: string[];
}

const WRAPPER_PREFIX = "(function () { try { var __ai4snowResult = (function () {";
const WRAPPER_SUFFIX_START = "})(); if (typeof __ai4snowResult !== 'undefined')";

/** ES5 on purpose: the global scope evaluates in ES5 mode ("Script ES Level: 0"). */
export function wrapScript(script: string): string {
  return (
    WRAPPER_PREFIX +
    script +
    "\n" +
    WRAPPER_SUFFIX_START +
    " { gs.print('" +
    RESULT_MARKER +
    "' + JSON.stringify(__ai4snowResult)); } } catch (e) { gs.print('" +
    ERROR_MARKER +
    "' + JSON.stringify({ message: String((e && e.message) || e), line: e && e.lineNumber, stack: e && e.stack ? String(e.stack) : '' })); } })();"
  );
}

const PRINT_PREFIX = "*** Script: ";

/**
 * Strips the platform's "*** Script: " prefix from a printed line, and the
 * wrapper prefix from the source the platform echoes on a compilation error.
 */
function cleanLine(line: string): string {
  const printed = line.startsWith(PRINT_PREFIX) ? line.slice(PRINT_PREFIX.length) : line;
  return printed.startsWith(WRAPPER_PREFIX) ? printed.slice(WRAPPER_PREFIX.length) : printed;
}

/**
 * Only a line printed by gs.print carries a marker. The platform echoes the
 * wrapped source on a compilation error, and that echo contains the marker text.
 */
function parseMarked(line: string, marker: string): { found: boolean; value?: unknown; bad?: string } {
  if (!line.startsWith(PRINT_PREFIX + marker)) return { found: false };
  const json = line.slice(PRINT_PREFIX.length + marker.length);
  try {
    return { found: true, value: JSON.parse(json) };
  } catch {
    return { found: true, bad: json };
  }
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

export function parseOutput(output: string): ParsedOutput {
  const parsed: ParsedOutput = { logs: [] };
  for (const raw of output.split("\n")) {
    const res = parseMarked(raw, RESULT_MARKER);
    if (res.found) {
      if (res.bad !== undefined) {
        parsed.error = { message: `Result marker carried invalid JSON: ${res.bad.slice(0, 200)}` };
      } else {
        parsed.result = res.value;
      }
      continue;
    }
    const err = parseMarked(raw, ERROR_MARKER);
    if (err.found) {
      const value = err.value as Partial<ScriptError> | undefined;
      const line = errorLine(value);
      parsed.error = {
        message: typeof value?.message === "string" ? value.message : String(err.bad ?? "unknown error"),
        ...(line ? { line } : {}),
        ...(value?.stack ? { stack: value.stack } : {}),
      };
      continue;
    }
    // The echoed wrapper (the platform may truncate it) is not the script's output.
    if (raw.startsWith(WRAPPER_SUFFIX_START.slice(0, 30))) continue;
    if (raw.trim().length > 0) parsed.logs.push(cleanLine(raw));
  }
  return parsed;
}
