// The secrets of connection strings (B-240): `Server=db;User Id=svc;Password=…`, `AccountName=x;AccountKey=…`,
// `Endpoint=sb://…;SharedAccessKey=…`, `host=db user=svc password=…`. Pure: no I/O.
//
// A key names a secret only among the other keys of such a string: code and prose write `password=` too, and
// the tokenizer (text.ts) reads those, and first: what is left of a value that it ended at a space goes here.
// The keys are in masking.json (connection).

import maskingData from "./masking.json" with { type: "json" };
import { MARKER } from "./marker.js";

const { secretKeys, contextKeys } = maskingData.connection;

/** A list of keys as a pattern; the white space in a key may be any, and more than one. */
const anyOf = (keys: readonly string[]): string => keys.map((key) => key.replace(/ /g, "\\s{1,4}")).join("|");

/** What stands right before a key: the string's start, a quote, a separator, or a URL's parameters. */
const BEFORE = "(?:^|[;\"'`?&\\s])";
const SECRET = new RegExp(`(${BEFORE}(?:${anyOf(secretKeys)})=)(?![=\\s;&])`, "gi");
const CONTEXT = new RegExp(`(?:${BEFORE}(?:${anyOf(contextKeys)})=(?!=)|\\bjdbc:)`, "i");
/** Characters at most read on each side of a secret key for the string it stands in. */
const AROUND = 1024;
/** What ends the string a key stands in. */
const STRING_END = /["'`\r\n]/;
/** A value that is code (`password=getPassword();`), a placeholder or masked already, whole. */
const KEPT = /^(?:[A-Za-z_$][\w$.]*\(|(?:\$\{[^{}]*\}|\[REDACTED:[a-z]+\])$)/;
/** The next term of an encoded query, where the value ends. */
const NEXT_TERM = /\^(?:OR|NQ|EQ)?[a-z][\w.]{0,80}(?:[!<>=]|[A-Z]{2})/;

/** The string around [from, to), between quotes or line breaks and within AROUND characters of each side. */
function stringAround(text: string, from: number, to: number): string {
  let start = from;
  while (start > 0 && from - start < AROUND && !STRING_END.test(text.charAt(start - 1))) start--;
  let end = to;
  while (end < text.length && end - to < AROUND && !STRING_END.test(text.charAt(end))) end++;
  return text.slice(start, end);
}

/** False while the tests read as version 22 did: a braced value that never closes then ends where an unbraced one does. */
let unclosedBraceRead = true;
export function setUnclosedBraceRead(on: boolean): void {
  unclosedBraceRead = on;
}

/** Where the value in braces that starts at `from` ends (after its `}` and the text glued to it); -1 when it does not close, within AROUND characters. */
function braceEnd(text: string, from: number): number {
  const stop = Math.min(text.length, from + AROUND);
  for (let p = from + 1; p < stop; p++) {
    if (text.charAt(p) !== "}") continue;
    if (text.charAt(p + 1) === "}") p++;
    else {
      // Text glued after the brace (`{a;b}cd`) goes with the value (FIX-283).
      let q = p + 1;
      while (q < text.length && !/[;"'`\s\\]/.test(text.charAt(q))) q++;
      return q;
    }
  }
  return -1;
}

/** `text` with the secrets of the connection strings in it masked; `query`: it is an encoded query, whose terms end a value. */
export function maskConnections(text: string, count: { n: number }, query = false): string {
  let out = "";
  let copied = 0;
  SECRET.lastIndex = 0;
  for (let match = SECRET.exec(text); match; match = SECRET.exec(text)) {
    const from = match.index + match[0].length;
    const around = stringAround(text, match.index + 1, from);
    if (!CONTEXT.test(around)) continue;
    const quote = text.charAt(from);
    const quoted = quote === '"' || quote === "'";
    const close = quoted ? text.indexOf(quote, from + 1) : -1;
    let start = from;
    let end: number;
    if (quoted && close > from + 1 && close - from <= AROUND && /^(?:[;\s"'`]|$)/.test(text.charAt(close + 1))) {
      // A value in quotes of its own may hold a `;`.
      start = from + 1;
      end = close;
    } else if (quote === "{" && braceEnd(text, from) > 0) {
      // A value in braces (`Password={a;b}`) may hold a `;` too; `}}` is a `}` in it.
      end = braceEnd(text, from);
    } else if (quote === "{" && unclosedBraceRead) {
      // A braced value that never closes runs to the end of its string or line (FIX-305).
      end = from;
      while (end < text.length && end - from < AROUND && !STRING_END.test(text.charAt(end))) end++;
      if (/["'`]/.test(text.charAt(end))) while (end > from && text.charAt(end - 1) === "\\") end--;
    } else {
      // Keys split by `;`: the value runs to the next one, white space too. Split by white space or `&`: to that.
      const stop = around.includes(";") ? /[;"'`\r\n]/ : /[\s;&"'`]/;
      end = from;
      while (end < text.length && !stop.test(text.charAt(end))) end++;
      // The backslashes that escape the quote after it (JSON text in a string) are no part of it.
      if (/["'`]/.test(text.charAt(end))) while (end > from && text.charAt(end - 1) === "\\") end--;
      const term = query ? text.slice(from, end).search(NEXT_TERM) : -1;
      if (term > 0) end = from + term;
    }
    if (end <= start || KEPT.test(text.slice(start, end))) continue;
    out += text.slice(copied, start) + MARKER;
    copied = end;
    count.n++;
    SECRET.lastIndex = end;
  }
  return copied === 0 ? text : out + text.slice(copied);
}
