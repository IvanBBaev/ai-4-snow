// The stricter reading of text whose structure is broken (FIX-118; FIX-002's journal-broken-text-strict).
// Pure: no I/O.
//
// src/mask/text.ts finds a value by the structure around it: a name, its operator, the quotes. Where pieces
// are glued with no separator, or a quote pairs wrongly, that structure is not there, and a value next to
// its neighbours can show. Text that names a secret anywhere (namesSecret) is therefore read once more,
// after src/mask/text.ts:
//
// - A script the journal keeps that does not parse (maskCode): every run of characters goes but the words
//   of a closed list (KEPT_WORDS: the language's and the platform's own), so what is left is the
//   statements' outline. Punctuation and white space stay.
// - A condition, an encoded query or a log line that does not parse (maskLoose, maskPieces): each value
//   next to a secret's name, whatever stands around them (namedValues), and then by shape alone every
//   value-shaped run (valueShaped) where its pieces are glued (glued), and every run no program's names
//   are like (randomWord) where they are not.
// - Text that parses: its comments and regular expressions that name a secret as the line above, and its
//   bare values, which the parser takes for names. The rest keeps the reading of src/mask/text.ts.
//
// Over-masking broken text is accepted, a value that shows is not. A limit stays: a value of letters only
// has no shape to be found by, so it can show where a name or a call is glued to it. Every pattern's
// repeats are bounded and the parser gets no long text (MAX_PARSED), so the time grows with the length.

import { parse as acornParse, tokTypes, type Token } from "../../vendor/acorn/acorn.mjs";
import { MARKER } from "./marker.js";

/** A secret's name anywhere in a run: what secretName (src/mask/masking.json) and the analyzer's fieldNames accept, with no edge asked for. */
const SECRET_WORD =
  /pass(?:word|wd|phrase)|pwd|secret|token|credential|(?:api|private|access|client|signing|encryption|account)[_.-]?key|(?:^|[^A-Za-z0-9])pass(?:(?![a-z])|[0-9_.-]*(?:value|hash|encrypted|clear|plain))|setBasicAuth/i;
/** `pass` as a part of a camel-case name (`userPass`, `smtpPassHash`). */
const CAMEL_PASS = /[a-z0-9]Pass(?:[^a-z]|$)/;

const MARKERS = /\[REDACTED:[a-z]+\]/g;

/** True when the text names a secret anywhere, also glued into another word; a marker names none. */
export function namesSecret(text: string): boolean {
  const own = text.replace(MARKERS, " ");
  return SECRET_WORD.test(own) || CAMEL_PASS.test(own);
}

/** The words a broken script keeps: the language's, the platform's own names, and the names of secrets themselves. */
const KEPT_WORDS = new Set(
  (
    "break case catch const continue debugger default delete do each else false finally for function if in instanceof let new null of return switch this throw true try typeof undefined var void while with " +
    "Array Boolean Date Error JSON Math Number Object RegExp String length push join split indexOf toString parse stringify concat replace " +
    "GlideRecord GlideRecordSecure GlideAggregate GlideDateTime GlideDate GlideElement GlideSystem GlideUser GlideQuery gr gs current previous g_form g_user A4S params " +
    "addQuery addOrCondition addEncodedQuery addNullQuery addNotNullQuery addActiveQuery addAggregate getAggregate groupBy orderBy orderByDesc setLimit query next hasNext get getValue getDisplayValue setValue getUniqueValue getRowCount getTableName insert update updateMultiple deleteRecord deleteMultiple initialize newRecord setWorkflow autoSysFields isValid isValidRecord isValidField getElement changes nil " +
    "getProperty setProperty info warn error debug log print getUserID getUserName getUser hasRole getSession setBasicAuth setRequestHeader setEndpoint execute getBody " +
    "sys_id active state number name value password passwd passphrase pass pwd secret token u_password u_secret u_token api_key apiKey u_api_key client_secret clientSecret access_token private_key credentials"
  ).split(" "),
);

/** A marker, or a run: the characters between white space, quotes, brackets, separators and operators. */
const RUN = /\[REDACTED:[a-z]+\]|[^\s"'`()[\]{};,<>=!&|:?^\\]+/g;
const WORD = /[A-Za-z0-9_$]+/g;
const isMarker = (run: string): boolean => run.startsWith("[REDACTED:");

/** True when a run is only kept words and the punctuation between them (`gr.addQuery`, `//`, `+`). */
function keptRun(run: string): boolean {
  let rest = 0;
  for (const word of run.match(WORD) ?? []) {
    if (!KEPT_WORDS.has(word)) return false;
    rest += word.length;
  }
  // What is between them is plain punctuation, one or two characters at a time: never a value of signs.
  return rest > 0 ? run.length - rest <= 2 * (run.match(WORD) ?? []).length : run.length <= 3;
}

/** Words of six letters or seven with one vowel. */
const ONE_VOWEL = /^(?:strings?|scripts?|lengths?|strict|branch|switch|sprints?|splits|starts|months|strong)$/i;
/** Letters with no vowel, or six or more with one in over five (`Zqqnvi`, `ASMXYHGS`): no word reads so. */
function fewVowels(piece: string): boolean {
  const vowels = piece.match(piece.length < 8 ? /[aeiouy]/gi : /[aeiou]/gi)?.length ?? 0;
  return vowels === 0 || (vowels * 5 < piece.length && !ONE_VOWEL.test(piece));
}

/** The pieces of a word, cut at its upper-case letters and digits, that are no words: one or two letters, or letters with few vowels. */
const noWords = (word: string): number => (word.match(/[A-Z]+[a-z]*|[a-z]+/g) ?? []).filter((piece) => piece.length <= 2 || fewVowels(piece)).length;

/** How many pieces of a word of both cases are no words (`Zq|Kw|VQGfb|U` in `ZqKwVQGfbU7`). 0 without both cases, or under 8 characters. */
function oddPieces(word: string): number {
  if (word.length < 8 || !/[a-z]/.test(word) || !/[A-Z]/.test(word)) return 0;
  return noWords(word);
}

/** What an encoded query puts before a value with no separator: the field and the operator (`sys_idIN960f…`), or a term's `OR`. */
const QUERY_TERM = /^(?:[a-z]*(?:NOT ?)?(?:IN|LIKE|STARTSWITH|ENDSWITH|CONTAINS)|OR|NQ)/;

/** Names of encodings, digests and standards, whose digits say nothing (`sha256ToBase64`, `getOAuth2Token`). */
const ALGORITHM = /(?:sha|md|base|utf|aes|rsa|hmac|oauth|x50)[0-9]+|2fa/gi;

/** A word no program's names are like, in any text that names a secret: 3 odd pieces and groups of digits or more, or 4 odd pieces with no digit (`RESTMessageV2` has 2). */
const randomWord = (word: string): boolean =>
  word.split("_").some((part) => {
    const value = part.replace(QUERY_TERM, "").replace(ALGORITHM, "");
    const digits = value.match(/[0-9]+/g)?.length ?? 0;
    const odd = oddPieces(value);
    return odd > 0 && odd + digits >= (digits > 0 ? 3 : 4);
  });
const randomRun = (run: string): boolean => (run.match(WORD) ?? []).some(randomWord);

/**
 * A run shaped like a value, in broken text: a digit and a letter in it, a word of 20 characters or more
 * with no `_`, or one with 2 odd pieces or more. In a run with a `/` (a URL, a path) each word is judged, so that `/v1/` is none.
 */
function valueShaped(run: string): boolean {
  const words = run.match(WORD) ?? [];
  const least = run.includes("/") ? 4 : 2;
  const parts = run.includes("/") ? words : [run];
  if (parts.some((part) => !KEPT_WORDS.has(part) && part.length >= least && /[0-9]/.test(part) && /[A-Za-z]/.test(part))) return true;
  return words.some(
    (word) => !KEPT_WORDS.has(word) && ((word.length >= 20 && !word.includes("_")) || word.split("_").some((part) => oddPieces(part) >= 2) || gluedName(word)),
  );
}

function maskRuns(text: string, keep: (run: string) => boolean, count: { n: number }): string {
  return text.replace(RUN, (run) => {
    if (isMarker(run) || keep(run)) return run;
    count.n++;
    return MARKER;
  });
}

/** Text with every run masked that no program's names are like (randomWord); also every run of a person's free text (person.ts). */
export const maskRandom = (text: string, count: { n: number }): string => maskRuns(text, (run) => !randomRun(run), count);

/** Text with every run masked but the closed list's words. */
const maskAllButKnown = (text: string, count: { n: number }): string => maskRuns(text, keptRun, count);

/** A name that starts where a value ends (`Zq2p5MSzTP7u_password`). */
const GLUED_NAME =
  /[A-Za-z0-9](?=(?:u_)?(?:current|password|passwd|passphrase|pwd|secret|token|credential|(?:api|private|access|client|signing|encryption)_?(?:key|secret|token)))/gi;

/**
 * True when a name starts inside a word, after 6 characters or more shaped like a value: digits in two
 * places, six digits or more, a digit and a piece that is no word, two such pieces, or a digit and letters
 * of both cases before a name in lower case. `getUser2Password` and `getOAuth2Token` are names.
 */
function gluedName(word: string): boolean {
  for (const { index } of word.matchAll(GLUED_NAME)) {
    if (index < 5) continue;
    // What stands right before the name says enough, so a long word costs no more than its length.
    const before = word.slice(Math.max(0, index - 39), index + 1);
    // An operator before the name: the name is a term's value (`short_descriptionLIKEpassword`).
    if (/(?:IN|LIKE|WITH|CONTAINS)(?:u_)?$/.test(before)) continue;
    const value = (before.split("_").at(-1) === "u" ? before.slice(0, -2) : before).split("_").at(-1)?.replace(ALGORITHM, "") ?? "";
    const digits = value.match(/[0-9]+/g)?.length ?? 0;
    const mixed = digits > 0 && /[a-z]/.test(value) && /[A-Z]/.test(value) && /[a-z]/.test(word.charAt(index + 1));
    if (mixed || digits > 1 || digits + noWords(value) > 1 || /^[0-9]{6,}$/.test(value)) return true;
  }
  return false;
}

/** An encoded query's term as one word, its name a secret's (`u_tokenLIKEabc123`). */
const GLUED_TERM = /(?:password|passwd|passphrase|pwd|secret|token|[kK]ey)(?:NOT)?(?:IN|LIKE|STARTSWITH|ENDSWITH|CONTAINS)[A-Za-z0-9]{6}/;

/** A marker where code reads as a name of the same length, so that a script masked before still parses and its offsets hold. */
const asName = (text: string): string => text.replace(/\[REDACTED:[a-z]+\]/g, (marker) => "$".repeat(marker.length));

interface Range {
  start: number;
  end: number;
}

/** A long name with digits in three places or more (`c67e805cc31bgs`), as a value with a call glued to it has. */
const manyDigits = (name: string): boolean => name.length >= 12 && (name.replace(ALGORITHM, "").match(/[0-9]+/g)?.length ?? 0) > 2;

interface Parsed {
  prose: Range[];
  names: Range[];
}

/** Longer text is not parsed: the parser's time grows with the square of some texts (one `let` after another). */
export const MAX_PARSED = { script: 262_144, line: 16_384 };

/** The last text parsed: a masking pass that changes nothing asks for the same text again. */
let lastParsed: { text: string; parsed: Parsed | undefined } | undefined;

/**
 * What text that parses as a function's body holds that its structure does not cover: its comments and
 * regular expressions (`prose`), and the bare values among its names (`token==Zq7… && …`, also with the
 * next name glued to it). Undefined when it does not parse or is longer than `limit`.
 */
function parsedCode(text: string, limit: number): Parsed | undefined {
  if (text.length > limit) return undefined;
  if (lastParsed?.text !== text) lastParsed = { text, parsed: parse(text) };
  return lastParsed.parsed;
}

/** True when text parses as a function's body, and is short enough to be parsed as a line (parsedCode): a condition that is code. */
export const parsesAsCode = (text: string): boolean => parsedCode(text, MAX_PARSED.line) !== undefined;

function parse(text: string): Parsed | undefined {
  const prose: Range[] = [];
  const names: Range[] = [];
  let gluedLiterals = false;
  let last: Token["type"] | undefined;
  const onToken = ({ type, start, end }: Token): void => {
    // A string, a call or an element tagging a template ('…'`…`, `f(x)`…``) parses, but no one writes it: two pieces glued.
    if (type === tokTypes.backQuote && (last === tokTypes.string || last === tokTypes.parenR || last === tokTypes.bracketR)) gluedLiterals = true;
    last = type;
    if (type === tokTypes.regexp) prose.push({ start, end });
    const name = type === tokTypes.name ? text.slice(start, end) : "";
    if ((/[0-9]/.test(name) && (randomWord(name) || manyDigits(name))) || gluedName(name) || GLUED_TERM.test(name)) names.push({ start, end });
  };
  const onComment = (_block: boolean, _text: string, start: number, end: number): void => {
    prose.push({ start, end });
  };
  try {
    acornParse(asName(text), { ecmaVersion: 2022, sourceType: "script", allowReturnOutsideFunction: true, allowHashBang: false, onComment, onToken });
    if (gluedLiterals) return undefined;
    return { prose: prose.sort((a, b) => a.start - b.start), names };
  } catch {
    // A syntax error, or nesting past the parser's stack: read as broken.
    return undefined;
  }
}

/** True when the script does not parse as a function's body, as the wrapper runs it; one too long to parse is not said to be broken. */
export const brokenScript = (script: string): boolean => script.length <= MAX_PARSED.script && parsedCode(script, MAX_PARSED.script) === undefined;

/** Text with each range (in order, none overlapping) replaced by what `mask` makes of it. */
function maskRanges(text: string, ranges: Range[], mask: (part: string) => string): string {
  let out = "";
  let from = 0;
  for (const { start, end } of ranges) {
    out += text.slice(from, start) + mask(text.slice(start, end));
    from = end;
  }
  return out + text.slice(from);
}

/** A quote between two word characters, but an apostrophe (`it's`); two quotes of different kinds side by side. */
const GLUED_QUOTE = /[\w$](?:["`]|'(?!(?:s|t|d|m|re|ve|ll)\b))[\w$]|"['`]|'["`]|`["']/;
/** A marker right before a quote that opens (`[REDACTED:secret]`Zq7…`), where the value took the name before it along. */
const GLUED_MARKER = /\[REDACTED:[a-z]+\]["'`][\w$]/;
/** A word or a quote right after a closing bracket. */
const GLUED_BRACKET = /[)\]][\w$"'`]/;
/** True when pieces stand with no separator between them, before src/mask/text.ts masked the text or after (a masked value is a word to its neighbours). */
function glued(text: string, masked: string): boolean {
  const after = masked.replace(/\[REDACTED:[a-z]+\]/g, "x");
  return GLUED_QUOTE.test(text) || GLUED_QUOTE.test(after) || GLUED_BRACKET.test(after) || (text.match(WORD) ?? []).some(gluedName);
}

const VALUE = "[^\\s\"'`()[\\]{};,&|^<>=]{3,256}";
// In lower case, capitals and camel case, spelled out: the operators are read in capitals only (`inc_u_key` holds no `IN`).
const spellings = (name: string): string[] => [name, name.toUpperCase(), name.charAt(0).toUpperCase() + name.slice(1)];
const KEY_OF = ["api", "private", "access", "secret", "client", "signing", "encryption", "account"].flatMap(spellings).join("|");
/** `pass` at a word's start, or with what makes it a secret's name after it: `compass` and `bypass` are none. */
const PASS = "(?<![A-Za-z])[Pp]ass|(?<![A-Z])PASS|Pass|pass(?=word|wd|phrase|value|hash|clear|plain|encrypted)|PASS(?=WORD|WD|PHRASE)";
const NAME = `(?:${PASS}|${["pwd", "secret", "token", "credential", "credentials"].flatMap(spellings).join("|")}|(?:${KEY_OF})[_.-]?(?:key|Key|KEY))`;
const suffix = (digits: number): string =>
  `(?:[Ww]ord|WORD|[Ww]d|WD|[Pp]hrase|PHRASE)?[0-9]{0,${digits}}(?:[_.-]?(?:[Vv]alue|[Hh]ash|[Cc]lear|[Pp]lain|[Ee]ncrypted))?`;
const SUFFIX = suffix(4);
/** FIX-248: more digits in a name, and white space between a name and the brackets and signs that close it; bounded, so the time stays linear. */
const SUFFIX_WIDE = suffix(16);
const CLOSERS = "[\"'`)\\]]{0,3}";
const CLOSERS_WIDE = "(?:[ \\t]{0,3}[\"'`)\\]]){0,16}";
let wideNames = true;
/** For the tests: version 18 reads names as `wide` says not (FIX-248). */
export function setWideNames(on: boolean): void {
  wideNames = on;
}
/**
 * A secret's name, its operator and the value after it, maybe a call's argument, read with no regard to what
 * stands around them: the other reading of broken text. The value is only looked at, so a name glued to its
 * end is read too.
 */
const namedValue = (suffix: string, closers: string): RegExp =>
  new RegExp(
    `${NAME}${suffix}${closers}(?:\\s{0,3}(?:\\+?[=!<>]=?=?|LIKE|IN)\\s{0,3}|[ \\t]{0,3}:[ \\t]{0,3})["'\`(^]{0,3}(?:[A-Za-z_.]{1,40}\\(["'\`]?)?(?=(${VALUE}))`,
    "g",
  );
const NAMED_VALUE = namedValue(SUFFIX, CLOSERS);
const NAMED_VALUE_WIDE = namedValue(SUFFIX_WIDE, CLOSERS_WIDE);
/** A count after a bare `pass` (`pass: 120`), as src/mask/text.ts reads it. */
const PASS_COUNT = /^pass\W+\d{1,3}$/i;
/** A secret's name that ends where the word or its next part does. */
const NAME_ENDS = new RegExp(`${NAME}${SUFFIX}(?![a-z_]|[A-Z][a-z])`, "g");
const NAME_ENDS_WIDE = new RegExp(`${NAME}${SUFFIX_WIDE}(?![a-z_]|[A-Z][a-z])`, "g");
const VALUES = new RegExp(VALUE, "g");
const VALUE_HERE = new RegExp(`^${VALUE}`);
const VALUE_CHARACTER = /[^\s"'`()[\]{};,&|^<>=]/;

/** A value with the next secret's name glued to its end, or with `current` (`4141client_secret`): 7 characters or more before a name in lower case, so that `accessToken` is a name. */
const VALUE_THEN_NAME =
  /^[^.]{6,}[^._](?:u_)?(?:pass|pwd|secret|token|credential|current|(?:api|private|access|client|signing|encryption)[_.-]?(?:[kK]ey|secret|token))/;

/** A word of letters only, as prose and names have (`bearer`, `getUser`). */
const plainWord = (value: string): boolean => /^[A-Za-z_.]+$/.test(value) && oddPieces(value) < 2;

/** A word the outline keeps, or an encoded query's or SQL's own. */
const knownWord = (value: string): boolean => keptRun(value) || /^(?:AND|NOT|LIKE|BETWEEN)$/.test(value);

/** A field of a table, or a path to one (`u_string_1`, `caller_id.u_code2`), maybe after a term's `OR`: what an encoded query or a condition compares, never a value. */
export const fieldName = (word: string): boolean =>
  word
    .replace(/^(?:OR|NQ)/, "")
    .split(".")
    .every((part) => /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(part) && (part.includes("_") || (part.match(/[0-9]+/g)?.length ?? 0) < 2));

/** Where the characters that `kind` matches start, `most` of them at most, before `end`. */
function back(text: string, end: number, kind: RegExp, most: number): number {
  let at = end;
  while (at > 0 && end - at < most && kind.test(text.charAt(at - 1))) at--;
  return at;
}

/**
 * Where the value before a secret's name at `name` ends, when only an operator stands between them
 * (`Zq7…+=apiKey`, `"Zq7…": u_token`, `88438813INcurrent.u_token`). Read back from the name a few characters
 * at a time, so a text of many operators costs no more than its length. Before a `:` only a quoted value
 * and a bare name count: `INC0010042: token expired` and `{"INC0010042": "token"}` compare nothing.
 */
function valueEnd(text: string, name: number): number | undefined {
  const start = back(text, name, /[A-Za-z_.]/, 40);
  const glued = /(?:NOT)?(?:LIKE|IN)(?=[a-z_]|$)/.exec(text.slice(start, name));
  if (glued) return start + glued.index;
  const opened = back(text, start, /["'`(]/, 3);
  const operatorEnd = back(text, opened, /[ \t]/, 3);
  const operator = /(?:\+?[=!<>]{1,3}|LIKE|IN|:)$/.exec(text.slice(Math.max(0, operatorEnd - 4), operatorEnd))?.[0];
  if (operator === undefined) return undefined;
  const closed = back(text, operatorEnd - operator.length, /[ \t]/, 3);
  const end = back(text, closed, /["'`)]/, 3);
  if (operator === ":" && (opened < start || !/["'`]/.test(text.slice(end, closed)))) return undefined;
  return end;
}

/** A value with no `!` at its end: the sign may be the operator's (`a!=b`). */
const bare = (value: string): string => value.replace(/!{1,9}$/, "");

/**
 * The values next to a secret's name and an operator in text; one that is itself a secret's name is left
 * out, and before a name a field. A value that a word operator and a name are glued to
 * (`88438813INcurrent.u_token`) counts as the whole word too, as it stands in the text.
 */
function namedValues(text: string): Set<string> {
  const values = new Set<string>();
  for (const { 0: before, 1: value = "" } of text.matchAll(wideNames ? NAMED_VALUE_WIDE : NAMED_VALUE)) {
    if (knownWord(value) || (SECRET_WORD.test(value) && !VALUE_THEN_NAME.test(value)) || PASS_COUNT.test(before + value)) continue;
    values.add(value).add(bare(value));
  }
  for (const { index } of text.matchAll(wideNames ? NAME_ENDS_WIDE : NAME_ENDS)) {
    const end = valueEnd(text, index);
    if (end === undefined) continue;
    const start = back(text, end, VALUE_CHARACTER, 256);
    const value = bare(text.slice(start, end));
    if (value.length < 3 || knownWord(value) || SECRET_WORD.test(value) || fieldName(value)) continue;
    values.add(value);
    const whole = VALUE_HERE.exec(text.slice(start, start + 256))?.[0];
    if (whole !== undefined && !plainWord(value)) values.add(bare(whole));
  }
  return values;
}

/** A marker, what may stand between it and a value, and that value. */
const AFTER_MARKER = new RegExp(`(\\[REDACTED:[a-z]+\\][\\s"'\`]{0,4})(${VALUE})`, "g");

const FIELD = "[a-z][a-z0-9_]*(?:\\.[a-z][a-z0-9_]*){0,8}";
/** A term of an encoded query: a field, an operator and a value with no quote and no further operator in it. */
const QUERY_TERM_WHOLE = new RegExp(
  `^(?:OR|NQ)?(?:(${FIELD})(?:[!<>]?=|[<>]|(?:NOT ?)?(?:LIKE|IN)|STARTSWITH|ENDSWITH|DOES NOT CONTAIN|CONTAINS|SAMEAS|NSAMEAS|BETWEEN|DYNAMIC|ON|ISEMPTY|ISNOTEMPTY|ANYTHING|EMPTYSTRING)([^"'\`=<>]*)|(?:ORDERBY|ORDERBYDESC|GROUPBY)${FIELD}|EQ)$`,
);
/** A secret's name and an operator inside a value (`1,2,3password: x`, `3password): x`): two terms run together. */
const nameInValue = (suffix: string, closers: string): RegExp => new RegExp(`${NAME}${suffix}${closers}\\s{0,3}(?::|LIKE|IN|STARTSWITH|ENDSWITH|CONTAINS)`);
const NAME_IN_VALUE = nameInValue(SUFFIX, CLOSERS);
const NAME_IN_VALUE_WIDE = nameInValue(SUFFIX_WIDE, CLOSERS_WIDE);
/** A comparison of a condition in SQL's form: a field, an operator and a quoted literal, a number or a field. */
const SQL_TERM = new RegExp(`^\\(?(${FIELD}) ?(?:[!<>]?=|<>|[<>]|(?:NOT )?LIKE|IS(?: NOT)?) ?(?:'([^'"\`=<>]*)'|[0-9.]{1,40}|${FIELD}|NULL)\\)?$`);

/**
 * True when text that is no code is whole in a form of its own: an encoded query, a condition in SQL's form,
 * or JSON (with no glued pieces in a string of it). Its structure holds, so src/mask/text.ts read it as it is meant: nothing in it is broken.
 */
function wellFormed(text: string): boolean {
  const whole = (terms: string[], term: RegExp): boolean =>
    terms.every((part) => {
      const match = term.exec(part);
      return (
        match !== null && !gluedName(match[1] ?? "") && !(wideNames ? NAME_IN_VALUE_WIDE : NAME_IN_VALUE).test(match[2] ?? "") && !gluedName(match[2] ?? "")
      );
    });
  if (/^\s*[[{]/.test(text)) {
    try {
      let whole = true;
      JSON.parse(text, (_key, value: unknown) => {
        if (typeof value === "string" && namesSecret(value) && glued(value, value)) whole = false;
        return undefined;
      });
      return whole;
    } catch {
      return false;
    }
  }
  return whole(text.split("^"), QUERY_TERM_WHOLE) || whole(text.split(/ (?:AND|OR) /), SQL_TERM);
}

/**
 * Broken text that names a secret, masked by src/mask/text.ts from `text`: first each value the other reading
 * finds next to a secret's name (namedValues) and that still shows, a plain word of them only where pieces
 * are glued or right after a marker, which took its name along (`token=a,3password: x` masked as
 * `token=[REDACTED:secret] x`); then every value-shaped run where pieces are glued, every random one where
 * not. `values`: those of the larger text that this one is a part of.
 */
function maskPieces(text: string, masked: string, count: { n: number }, values = namedValues(text)): string {
  const pieces = glued(text, masked);
  masked = maskCompared(masked, count);
  const marker = (): string => {
    count.n++;
    return MARKER;
  };
  const named = masked
    .replace(AFTER_MARKER, (whole, before: string, value: string) => (values.has(value) ? before + marker() : whole))
    .replace(VALUES, (word) => {
      const value = values.has(word) ? word : bare(word);
      return values.has(value) && (pieces || !plainWord(value) || SECRET_WORD.test(value)) ? marker() + word.slice(value.length) : word;
    });
  return maskRuns(named, (run) => !(pieces ? valueShaped(run) : randomRun(run)), count);
}

/**
 * A literal compared with a marker in quotes. No code compares two literals: the marker stands where a
 * secret's name in quotes was masked as the value before it (`token=1||"client_secret" == '…'`).
 */
const AFTER_MASKED_NAME = /(["'`]\[REDACTED:[a-z]+\]["'`]\s{0,3}[=!]==?\s{0,3}(["'`]))(?!\[REDACTED:)([^"'`\n]{1,256})(?=\2)/g;
const maskCompared = (masked: string, count: { n: number }): string =>
  masked.replace(AFTER_MASKED_NAME, (whole, before: string, _quote: string, value: string) => {
    // The literal is the name itself, and the marker its value (`'…' == "client_secret"`).
    if (/^[\w.-]{1,64}$/.test(value) && SECRET_WORD.test(value)) return whole;
    count.n++;
    return before + MARKER;
  });

/** Masked text's bare values that the parser takes for names; every random run where a marker is glued to a quote, and all of it as broken text where the masking left no code that parses. */
function maskNames(masked: string, limit: number, count: { n: number }): string {
  const compared = maskCompared(masked, count);
  const parsed = parsedCode(compared, limit);
  if (!parsed) return maskPieces(compared, compared, count);
  if (GLUED_MARKER.test(compared)) return maskRandom(compared, count);
  return maskRanges(compared, parsed.names, () => {
    count.n++;
    return MARKER;
  });
}

/**
 * A condition, an encoded query or a log line, read by `mask` (src/mask/text.ts), and then the stricter way
 * where it names a secret: its comments, regular expressions and bare values in text that parses, and
 * all of it in text that does not.
 */
export function maskLoose(text: string, count: { n: number }, mask: (text: string) => string): string {
  const masked = mask(text);
  if (!namesSecret(text)) return masked;
  if (wellFormed(text)) return maskCompared(masked, count);
  if (!parsedCode(text, MAX_PARSED.line)) return maskPieces(text, masked, count);
  const prose = parsedCode(masked, MAX_PARSED.line)?.prose ?? [];
  // Of the whole text: the masking may have taken a name in a comment along with the value before it.
  const values = prose.length > 0 ? namedValues(text) : new Set<string>();
  return maskNames(
    maskRanges(masked, prose, (part) => (namesSecret(part) ? maskPieces(part, part, count, values) : part)),
    MAX_PARSED.line,
    count,
  );
}

/** How src/mask/text.ts reads text: as code, or as a log line. */
type Read = (text: string, reading: "code" | "data") => string;

/**
 * A script of the journal, read as code, and then the stricter way where it names a secret. One that does
 * not parse (`broken`): every run but known words, whatever another reading would find. In one that parses: each
 * comment that names a secret as a log line, then, as each such regular expression, as broken text; and its
 * bare values. One too long to parse: as broken text.
 */
export function maskCode(script: string, broken: boolean, count: { n: number }, read: Read): string {
  if (!namesSecret(script)) return read(script, "code");
  if (broken) return maskAllButKnown(read(script, "code"), count);
  const prose = parsedCode(script, MAX_PARSED.script)?.prose ?? [];
  const strict = maskRanges(script, prose, (part) => (namesSecret(part) ? maskPieces(part, /^\/[/*]/.test(part) ? read(part, "data") : part, count) : part));
  return maskNames(read(strict, "code"), MAX_PARSED.script, count);
}

/** A comment of code (code.ts): what `read` makes of it, and then the stricter way where it names a secret. */
export function maskProse(text: string, count: { n: number }, read: (text: string) => string): string {
  const masked = read(text);
  return namesSecret(text) ? maskPieces(text, masked, count) : masked;
}
