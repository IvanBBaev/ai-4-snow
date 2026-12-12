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

/** ES5 on purpose: the global scope may evaluate in ES5 compatibility mode. */
export function wrapScript(script: string): string {
  return (
    "(function () { try { var __ai4snowResult = (function () {" +
    script +
    "\n})(); if (typeof __ai4snowResult !== 'undefined') { gs.print('" +
    RESULT_MARKER +
    "' + JSON.stringify(__ai4snowResult)); } } catch (e) { gs.print('" +
    ERROR_MARKER +
    "' + JSON.stringify({ message: String((e && e.message) || e), line: e && e.lineNumber, stack: e && e.stack ? String(e.stack) : '' })); } })();"
  );
}

/** Strips the platform's "*** Script: " style prefix from a printed line. */
function stripPrefix(line: string): string {
  return line.replace(/^\*\*\* Script: /, "");
}

function parseMarked(line: string, marker: string): { found: boolean; value?: unknown; bad?: string } {
  const at = line.indexOf(marker);
  if (at < 0) return { found: false };
  const json = line.slice(at + marker.length);
  try {
    return { found: true, value: JSON.parse(json) };
  } catch {
    return { found: true, bad: json };
  }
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
      parsed.error = {
        message: typeof value?.message === "string" ? value.message : String(err.bad ?? "unknown error"),
        ...(typeof value?.line === "number" ? { line: value.line } : {}),
        ...(value?.stack ? { stack: value.stack } : {}),
      };
      continue;
    }
    if (raw.trim().length > 0) parsed.logs.push(stripPrefix(raw));
  }
  return parsed;
}
