// Source model of a script: the normalised text plus a line table. Pure: no I/O.
//
// The text is normalised the way the script reader (B-008) decodes a file: a leading
// U+FEFF is dropped and CRLF becomes LF, so the analyzer's positions match the user's file
// whichever way the text arrived. Dropping the mark is not idempotent: the reader already
// removed the file's own byte-order mark, so a U+FEFF still at the start of the text the
// analyzer gets is a second one, and it is sent. `leadingMark` keeps it for META-HIDDEN-CHAR
// (B-021).
// Line breaks are the ones acorn counts (LF, lone CR, U+2028, U+2029), so a position
// computed here always agrees with an acorn `loc`.

import { maskSlice, secretSpans, type SecretSpans } from "../redact.js";
import type { Position } from "./types.js";

export interface Source {
  /** The normalised text that is parsed. */
  readonly text: string;
  /** The input began with U+FEFF, which `text` drops (see the module comment). */
  readonly leadingMark: boolean;
  readonly lineCount: number;
  /** 1-based line and column of a 0-based offset; the end of the text is a valid offset. */
  positionAt(offset: number): Position;
  /** 0-based offset of a 1-based line and column, clamped to the line. */
  offsetAt(position: Position): number;
  /** The text of a 1-based line, without its line break. */
  lineText(line: number): string;
  /** A one-line excerpt of `line` for a finding: secrets masked (B-251), trimmed, and windowed around `column` when long. */
  snippet(line: number, column?: number): string;
}

const SNIPPET_MAX = 120;
const LINE_BREAK = /\r\n?|[\n\u2028\u2029]/g;

export function normalizeText(text: string): string {
  return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n/g, "\n");
}

export function createSource(input: string): Source {
  const text = normalizeText(input);
  const starts = [0];
  // End of each line's content, before its break.
  const ends: number[] = [];
  for (const match of text.matchAll(LINE_BREAK)) {
    ends.push(match.index);
    starts.push(match.index + match[0].length);
  }
  ends.push(text.length);

  const lineIndex = (offset: number): number => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return low;
  };

  const lineText = (line: number): string => {
    const i = line - 1;
    return i >= 0 && i < starts.length ? text.slice(starts[i], ends[i]) : "";
  };

  // Each line's credentials, found once over the whole line (B-251): a snippet's window could
  // otherwise cut a value off from the name that marks it as a secret.
  const secrets = new Map<number, SecretSpans>();
  const secretsOf = (line: number): SecretSpans => {
    let spans = secrets.get(line);
    if (!spans) secrets.set(line, (spans = secretSpans(lineText(line))));
    return spans;
  };

  return {
    text,
    leadingMark: input.charCodeAt(0) === 0xfeff,
    lineCount: starts.length,
    positionAt(offset) {
      const clamped = Math.min(Math.max(0, offset), text.length);
      const i = lineIndex(clamped);
      return { line: i + 1, column: clamped - starts[i]! + 1 };
    },
    offsetAt({ line, column }) {
      const i = Math.min(Math.max(0, line - 1), starts.length - 1);
      return Math.min(starts[i]! + Math.max(0, column - 1), ends[i]!);
    },
    lineText,
    snippet(line, column = 1) {
      const full = lineText(line);
      const spans = secretsOf(line);
      const indent = full.length - full.trimStart().length;
      const trimmed = full.trim();
      if (trimmed.length <= SNIPPET_MAX) return maskSlice(full, spans, indent, indent + trimmed.length);
      const at = Math.max(0, column - 1 - indent);
      const from = Math.min(Math.max(0, at - SNIPPET_MAX / 2), trimmed.length - SNIPPET_MAX);
      const shown = maskSlice(full, spans, indent + from, indent + from + SNIPPET_MAX);
      return (from > 0 ? "…" : "") + shown + (from + SNIPPET_MAX < trimmed.length ? "…" : "");
    },
  };
}
