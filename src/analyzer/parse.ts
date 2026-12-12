// Parses a script with the vendored acorn (reviews/07 §3). Pure: no I/O.
//
// The script is parsed once at ES2022, whatever the target level: the ES rules report
// every construct above the target in one pass, so a parse failure here is a real
// syntax error (ES-SYNTAX). Unless the script is sent raw, it is parsed as the body of
// the wrapper's function (`allowReturnOutsideFunction`). A script that parses on its
// own therefore cannot close the wrapper early (`}})(); evil(); (function(){{` fails),
// which also guarantees that the wrapper's result/error markers are printed.

import { parse as acornParse, type Comment, type Options, type Program } from "../../vendor/acorn/acorn.mjs";
import type { Source } from "./source.js";
import type { Finding } from "./types.js";

export const PARSE_ECMA_VERSION = 2022;

export interface ParseOptions {
  /** The script is sent unwrapped: a top-level `return` is a syntax error. */
  raw?: boolean;
}

export interface SyntaxProblem {
  /** acorn's message without its `(line:column)` suffix. */
  message: string;
  /** 0-based offset into `source.text`. */
  offset: number;
  line: number;
  column: number;
}

export type ParseResult =
  | { ok: true; program: Program; comments: Comment[] }
  | { ok: false; error: SyntaxProblem };

export function parseSource(source: Source, options: ParseOptions = {}): ParseResult {
  const comments: Comment[] = [];
  const acornOptions: Options = {
    ecmaVersion: PARSE_ECMA_VERSION,
    sourceType: "script",
    locations: true,
    allowReturnOutsideFunction: !options.raw,
    allowHashBang: false,
    allowAwaitOutsideFunction: false,
    allowImportExportEverywhere: false,
    allowSuperOutsideMethod: false,
    onComment: comments,
  };
  try {
    return { ok: true, program: acornParse(source.text, acornOptions), comments };
  } catch (error) {
    if (!(error instanceof SyntaxError) || typeof (error as { pos?: unknown }).pos !== "number") throw error;
    const offset = (error as SyntaxError & { pos: number }).pos;
    const message = error.message.replace(/ \(\d+:\d+\)$/, "");
    return { ok: false, error: { message, offset, ...source.positionAt(offset) } };
  }
}

/** The ES-SYNTAX finding for a parse failure: block, fixed by the agent. */
export function syntaxFinding(source: Source, error: SyntaxProblem, options: ParseOptions = {}): Finding {
  const { line, column } = error;
  const rawReturn = options.raw && /^'return' outside of function$/.test(error.message);
  return {
    rule: "ES-SYNTAX",
    action: "block",
    resolve: "fix",
    line,
    column,
    snippet: source.snippet(line, column),
    message: `Syntax error at line ${line}, column ${column}: ${error.message}.`,
    fix: rawReturn
      ? "With --raw the script is not wrapped in a function: remove the top-level return, or drop --raw."
      : "Fix the syntax at this position; the script must parse as a complete function body.",
  };
}
