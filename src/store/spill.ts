// The spill object of a run document (B-242): what is kept of it masked, and how it is read back in parts. Pure: no I/O.

import { maskLogLine } from "../mask/index.js";
import type { RunOutput } from "../output.js";
import { redactRun } from "../redact.js";

/** The members of a run document that hold text from the instance and pass the masker before an object is written. */
const MASKED_FIELDS = ["result", "logs", "message", "error", "platformError", "platformMessages"] as const;

/**
 * The run document as a spill object keeps it: `result`, `logs`, `message`, `error`, `platformError` and `platformMessages`
 * masked, also after `--allow DATA-SECRET-FIELD`. Masking a masked text again changes nothing, so a document that was
 * masked on its way here is the same.
 */
export function maskedRun(output: RunOutput, host: string): RunOutput {
  const context = { host };
  const masked = redactRun(
    {
      returned: output.returned,
      result: output.result,
      logs: output.logs ?? [],
      ...(output.platformLog ? { platformLog: output.platformLog } : {}),
      ...(output.platformError !== undefined ? { platformError: output.platformError } : {}),
      ...(output.error ? { error: output.error } : {}),
      ...(output.platformMessages ? { platformMessages: output.platformMessages } : {}),
    },
    context,
  );
  const copy: Record<string, unknown> = { ...output };
  for (const field of MASKED_FIELDS) if (field in masked) copy[field] = (masked as unknown as Record<string, unknown>)[field];
  if (masked.platformLog) copy.platformLog = masked.platformLog;
  if (output.message !== undefined) copy.message = maskLogLine(output.message, context).value;
  return copy as unknown as RunOutput;
}

/** One part: whole items of `result` or of `logs`, or a piece of the JSON text of a `result` that is no array (or an item too large for a part). */
export interface Part {
  section: "result" | "logs";
  items?: unknown[];
  text?: string;
  /** The item or text is cut: the text of the part is a piece of it, which the parts after it continue. */
  cut?: true;
}

/** What a part's own members take of the budget: the envelope with its object name, counts and the marks. */
export const PART_OVERHEAD = 1024;

const sizeOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

/** The longest prefix of `text` (by whole code points) whose JSON string fits `bytes`. */
function fitText(text: string, bytes: number): string {
  let low = 1;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (sizeOf(text.slice(0, mid)) <= bytes) low = mid;
    else high = mid - 1;
  }
  const code = text.charCodeAt(low - 1);
  if (low < text.length && low > 1 && code >= 0xd800 && code <= 0xdbff) low--;
  return text.slice(0, low);
}

function textParts(section: Part["section"], text: string, chunk: number): Part[] {
  const parts: Part[] = [];
  let rest = text;
  while (rest.length) {
    const piece = fitText(rest, chunk);
    parts.push({ section, text: piece, ...(piece.length < rest.length || parts.length ? { cut: true as const } : {}) });
    rest = rest.slice(piece.length);
  }
  return parts;
}

/** `items` packed into parts of whole items that fit `chunk` bytes; one item above it is cut as text. */
function itemParts(section: Part["section"], items: readonly unknown[], chunk: number): Part[] {
  const parts: Part[] = [];
  let current: unknown[] = [];
  let used = 2;
  const flush = (): void => {
    if (current.length) parts.push({ section, items: current });
    current = [];
    used = 2;
  };
  for (const item of items) {
    const size = sizeOf(item) + 1;
    if (size + 2 > chunk) {
      flush();
      parts.push(...textParts(section, JSON.stringify(item), chunk).map((part) => ({ ...part, cut: true as const })));
      continue;
    }
    if (used + size > chunk) flush();
    current.push(item);
    used += size;
  }
  flush();
  return parts;
}

/**
 * The parts of a document within `budget` bytes of stdout each: `result` (an array by whole items, anything else as JSON
 * text cut at code points), then `logs` by whole lines. Concatenating the items (or the texts of the cut pieces, which
 * parse as the one value) gives the masked document back.
 */
export function partsOf(content: { result?: unknown; returned?: boolean; logs?: unknown }, budget: number): Part[] {
  const chunk = Math.max(256, budget - PART_OVERHEAD);
  const parts: Part[] = [];
  if (content.returned) {
    if (Array.isArray(content.result)) parts.push(...itemParts("result", content.result, chunk));
    else parts.push(...textParts("result", JSON.stringify(content.result ?? null), chunk));
  }
  if (Array.isArray(content.logs)) parts.push(...itemParts("logs", content.logs, chunk));
  return parts.length ? parts : [{ section: "result", items: [] }];
}
