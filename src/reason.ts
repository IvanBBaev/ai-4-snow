/**
 * A reason, a ticket or a ticket waiver as the attribution trailer and the history keep it. A
 * module of its own, so that a ticket waiver is checked without loading the wire protocol.
 */

import { maskPersonText } from "./mask/index.js";
import { stripHidden } from "./untrusted.js";

const REASON_MAX = 120;

/**
 * One line, no comment terminator, at most 120 characters (PRD-07, SEC-R-06). NFKC first, then
 * no character of the hidden set (`stripHidden`: B-021's and FIX-067's, the whole tag block,
 * U+E0000–U+E007F, assigned or not, the Hangul fillers, U+034F and the variation selectors among
 * them) and no other invisible format character (Unicode Cf: zero-width spaces and joiners, the
 * soft hyphen, the BOM, bidi controls), so neither the trailer nor the history holds text that
 * reads otherwise than it compares, and a reason of such characters only is empty (B-227,
 * FIX-066, FIX-067). Its secrets are masked (B-250) before the cut, which keeps whole code points
 * (B-276): by name and shape, and by the shape of every run whatever names stand around it, as a
 * person's free text is read (FIX-157, src/mask/person.ts).
 */
export function sanitiseReason(reason: string): string {
  const flat = maskPersonText(
    stripHidden(reason.normalize("NFKC"))
      .replace(/\p{Cf}+/gu, "")
      .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
      .replace(/\*\//g, "* /")
      .replace(/\s+/g, " ")
      .trim(),
  ).value;
  const points = Array.from(flat);
  return points.length > REASON_MAX ? `${points.slice(0, REASON_MAX - 1).join("")}…` : flat;
}

/** A reason meets a requirement only when, cleaned, it holds a letter or a digit: blank glyphs, marks and symbols alone do not (FIX-104). */
export function hasReasonText(reason: string | undefined): boolean {
  return /[\p{L}\p{N}]/u.test(sanitiseReason(reason ?? ""));
}
