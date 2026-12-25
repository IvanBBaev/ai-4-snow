// FIX-156 step 6 (the lead's call of 23:50, 2026-12-17; the review's round 9 blocker, a never-cut control): a
// `javascript:` value's script runs to the end of its text, and the script goes on with that text into more of it:
// a variable it appends to (`+=`, a write of the variable with itself and more, a template that holds it), a member it
// appends to, a list it joins into text (its elements, and those `push` and the like put in). The never list reads the
// script as it goes on there, wherever the value then goes, on both paths. Pure: no I/O.
//
// Each path reads what the script builds with its own reader of the script's own literals, as names in parts
// (spelled.ts): the walk with FIX-152's one reader (rules/unmodeled.ts `readOf`), the text scan with its name reader
// (scan-names.ts). A value whose reading holds such a value's open text, or a text that may spell the keyword with
// the part next to it (a seed, `opensKeyword`), is read here as B-018's ordered strings: a known text as itself, a
// join in order, a choice as its alternatives; a value that holds itself first and more after it (a variable appended
// to) as its other values followed by one of its appends and then by any number of them, as B-018 reads `q += x`
// (`withAppends`), one that holds itself last as one prepend before its other values and any number before that, and
// one whose appends are its own other values (a list a filling method fills, a sum by `reduce`) as each of them, and
// each that may start a value's script followed by every one and then by any number of them (`anyOrder`, review
// round 10's findings 1 and 3), one after itself only where the list may hold it twice; a part read at run time,
// given by code the analyzer does not see, or the script's own text the reader cannot spell, as text built at run
// time, a decoding's mark too. Each alternative is judged as B-018 judges a string, and where it does not pass, B-018's
// refusal (`flag`) and the never list judges its values' scripts as code, also the known text after text built at run
// time (point 4); a script that runs into another value's text and does not parse is refused unread, as FIX-113
// refuses any value's script that does not parse (finding 2). Every known text of these values, of a seed's text the
// part before its own value's script, and the texts the caller adds are read by name once; the texts the caller gives
// as parts (the walk: the literals of the values' expressions and writes, a call's arguments and a list's fills; the
// scan, and the walk past a route its reader does not follow: every literal of the script) are judged as known parts
// after text built at run time, as code where they parse and by name.
//
// Linear, and failing closed: each part of a reading is read once, a value that holds itself read while it is read
// (its own reading, a graph), equal alternatives are one, and every bound refuses the script unread (`unfollowed`, an
// ANALYZER-INTERNAL that names no flag), its texts still read by name: past MAX_GROWTH_ALTERNATIVES different
// alternatives or MAX_GROWTH_PIECES parts in order (B-018's), a value that holds itself between other parts
// (`q = x + q + y`), a part the reader left unread (past its own bound), and past MAX_GROWTH_DEPTH values inside one
// another, MAX_GROWTH_NODES parts of the readings, or MAX_GROWTH_TEXT characters judged in all.

import { MARKS, NUMBER_TEXT } from "./never-text.js";
import {
  afterKeywordEnd,
  endsWithKeywordStart,
  hasKeyword,
  joinPieces,
  keywordMatches,
  keywordState,
  opensValueScript,
  queryBodies,
  sequenceProblem,
  startsWithKeywordEnd,
  type KeywordChains,
  type QueryPiece,
  type QueryScript,
} from "./encoded-query.js";
import type { QueryBodyJudge, QuerySite } from "./query-body.js";
import type { SpelledName } from "./spelled.js";
import type { Finding } from "./types.js";

/** B-018's bounds of a string's alternatives and of its parts in order (rules/query-script.ts). */
export const MAX_GROWTH_ALTERNATIVES = 128;
export const MAX_GROWTH_PIECES = 32;
/** Values read inside one another, at most. */
export const MAX_GROWTH_DEPTH = 64;
/** Parts of the readings read in all, at most (each once). */
export const MAX_GROWTH_NODES = 65_536;
/** Characters of the alternatives judged in all, at most. */
export const MAX_GROWTH_TEXT = 1 << 20;

/** A part in order: B-018's (known text, text built at run time), or, while a value is read, that value where it holds itself. */
type Piece = QueryPiece | { readonly self: SpelledName };

/** A value read as B-018's ordered strings; `unfollowed`: past a bound, its order was not followed. */
interface Read {
  readonly seqs: ReadonlyArray<readonly Piece[]>;
  readonly unfollowed?: true;
}

const RUN_TIME: Read = { seqs: [[{ hole: "any", unknown: true }]] };
/** A number's digits: text built at run time that holds no script. */
const DIGITS: Read = { seqs: [[{ hole: "any" }]] };
const UNFOLLOWED: Read = { seqs: [[{ hole: "any", unknown: true }]], unfollowed: true };

const isSelf = (piece: Piece): piece is { readonly self: SpelledName } => "self" in piece;
const isText = (piece: Piece): piece is { readonly text: string } => "text" in piece;

/** The parts with neighbouring known texts joined and empty texts dropped, as encoded-query.ts `joinPieces`. */
function joined(pieces: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const piece of pieces) {
    if (isText(piece) && piece.text === "") continue;
    const previous = out[out.length - 1];
    if (isText(piece) && previous && isText(previous)) out[out.length - 1] = { text: previous.text + piece.text };
    else out.push(piece);
  }
  return out;
}

/** The sequences, each once: equal ones (the same append written many times) are one alternative. */
function distinct<T extends readonly Piece[]>(seqs: readonly T[]): T[] {
  const seen = new Set<string>();
  return seqs.filter((seq) => {
    const key = keyOf(seq);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function alt(list: readonly Read[]): Read {
  if (list.length === 0) return RUN_TIME;
  if (list.some((read) => read.unfollowed)) return UNFOLLOWED;
  const seqs = distinct(list.flatMap((read) => read.seqs));
  return seqs.length > MAX_GROWTH_ALTERNATIVES ? UNFOLLOWED : { seqs };
}

function cat(list: readonly Read[]): Read {
  let seqs: Piece[][] = [[]];
  for (const read of list) {
    if (read.unfollowed || seqs.length * read.seqs.length > MAX_GROWTH_ALTERNATIVES) return UNFOLLOWED;
    seqs = distinct(seqs.flatMap((left) => read.seqs.map((right) => joined([...left, ...right]))));
    if (seqs.some((seq) => seq.length > MAX_GROWTH_PIECES)) return UNFOLLOWED;
  }
  return { seqs };
}

/** Text built at run time that may hold the known texts of `reads`, in an order the reader does not know. */
function moreOf(reads: readonly Read[]): QueryPiece {
  const texts = new Set<string>();
  let unknown = false;
  for (const read of reads) {
    for (const seq of read.seqs) {
      for (const piece of seq) {
        if (isText(piece)) texts.add(piece.text);
        else if (!isSelf(piece)) {
          for (const text of piece.texts ?? []) texts.add(text);
          if (piece.unknown) unknown = true;
        }
      }
    }
  }
  return { hole: "any", texts: [...texts], ...(unknown ? { unknown: true as const } : {}) };
}

/**
 * A value of `base` followed by any number of `appends` (B-018's `withAppends`): one append in order, and more after it
 * as text built at run time that may hold the appends' known texts, in an order the reader does not know; and where
 * the script's texts may spell `javascript:` across parts (`chains`), the appends that spell it in order after the base
 * or after one append, each followed by one append and more (review round 13's finding 2).
 */
function withAppends(base: Read, appends: Read, chains?: KeywordChains): Read {
  const more: Read = { seqs: [[moreOf([appends])]] };
  const list = [base, cat([base, appends]), cat([base, appends, more])];
  if (chains) {
    const starts = alt([base, cat([base, appends])]);
    const done = starts.unfollowed
      ? undefined
      : spelledAcross(
          starts.seqs.map((seq) => ({ seq: [...seq], used: new Set(), state: endState(seq) })),
          appends,
          NO_TEXT,
          chains,
        );
    if (done === undefined) return UNFOLLOWED;
    const spelled: Read = { seqs: done.map((chain) => chain.seq) };
    if (done.length > 0) list.push(spelled, cat([spelled, appends, more]));
  }
  return alt(list);
}

/** The count of `javascript:`'s characters matched at a sequence's end: its last known text's; none after text built at run time. */
function endState(seq: readonly Piece[]): number {
  const last = seq[seq.length - 1];
  return last !== undefined && isText(last) ? keywordState(0, last.text) : 0;
}

/**
 * A chain of parts that spells `javascript:`: its alternative, the steps' alternatives it took (a list's elements), and
 * how many of the keyword's characters its end matches.
 */
interface Chain {
  readonly seq: Piece[];
  readonly used: ReadonlySet<readonly Piece[]>;
  readonly state: number;
}

/**
 * `javascript:` spelled across parts in order, however few of its characters each holds (FIX-156 review round 13's
 * finding 2): each of `starts` that ends with a start of the keyword the script's texts may complete (`chains`),
 * followed by `between` and an alternative of `steps` that spells more of it, as many times as the keyword has
 * characters; the chains that spell it whole. A step is taken twice only where it may stand twice (`repeats`); text built
 * at run time between ends a chain (B-018 reads it there). Past MAX_GROWTH_ALTERNATIVES, undefined: the order is not
 * followed (fail closed).
 */
function spelledAcross(
  starts: readonly Chain[],
  steps: Read,
  between: Read,
  chains: KeywordChains,
  repeats: (seq: readonly Piece[]) => boolean = () => true,
): Chain[] | undefined {
  if (steps.unfollowed || between.unfollowed) return undefined;
  let frontier = starts.filter((chain) => chains.completing.has(chain.state));
  if (frontier.length === 0) return [];
  // Where each separator and step takes the keyword from each count matched, worked out once a call.
  const glues = between.seqs.filter((gap) => gap.every(isText)).map((gap) => ({ gap, glue: gap.map((piece) => (piece as { text: string }).text).join("") }));
  const memo = new Map<string, number>();
  const step = (state: number, g: number, s: number, text: string): number => {
    const key = `${state} ${g} ${s}`;
    let after = memo.get(key);
    if (after === undefined) memo.set(key, (after = keywordState(state, glues[g]!.glue + text)));
    return after;
  };
  const done: Chain[] = [];
  let made = 0;
  for (let round = 0; frontier.length > 0 && round < MAX_KEYWORD_PARTS; round++) {
    const next: Chain[] = [];
    for (const chain of frontier) {
      for (let g = 0; g < glues.length; g++) {
        for (let s = 0; s < steps.seqs.length; s++) {
          const taken = steps.seqs[s]!;
          const first = taken[0];
          if (first === undefined || !isText(first) || (chain.used.has(taken) && !repeats(taken))) continue;
          // Each step spells more of the keyword: a step that starts it again starts a chain of its own.
          const after = step(chain.state, g, s, first.text);
          if (after !== KEYWORD_LENGTH && (taken.length > 1 || after <= chain.state || !chains.completing.has(after))) continue;
          if (++made > MAX_GROWTH_ALTERNATIVES) return undefined;
          const seq = joined([...chain.seq, ...glues[g]!.gap, ...taken]);
          (after === KEYWORD_LENGTH ? done : next).push({ seq, used: new Set([...chain.used, taken]), state: after });
        }
      }
    }
    frontier = next;
  }
  return done;
}

/** A text whose first character but white space and format characters is the keyword's colon. */
const COLON_FIRST = /^[\s\p{Cc}\p{Cf}]*:/u;

/** No text: the separator of a sum. */
const NO_TEXT: Read = { seqs: [[]] };
/** `javascript:`'s characters, and so the most parts that spell it, each with one at least. */
const KEYWORD_LENGTH = "javascript:".length;
const MAX_KEYWORD_PARTS = KEYWORD_LENGTH;

/** Whether an alternative may start a value's script that the next part goes on with: it holds the keyword, or its last text ends with B-018's start of one. */
function mayGoOn(seq: readonly Piece[]): boolean {
  const texts = seq.filter(isText);
  return texts.some((piece) => hasKeyword(piece.text)) || (texts.length > 0 && endsWithKeywordStart(texts[texts.length - 1]!.text));
}

/** Whether an alternative may finish a keyword the part before it starts: its first text starts with B-018's end of one. */
function mayFinish(seq: readonly Piece[]): boolean {
  const first = seq[0];
  return first !== undefined && isText(first) && startsWithKeywordEnd(first.text);
}

/**
 * Any number of `elements` in any order, `between` each two (a list the script fills, a sum of its own values): each
 * element alone, and followed by text built at run time that may hold any of them; each one that may start a value's
 * script followed by every element in order, and then by any number of them, as `withAppends` reads appends; and every
 * element followed by each one that may finish a keyword. So each element stands at least once as known text right
 * after such a script, or completes the keyword (review round 10's findings 1 and 3). An element stands next to itself
 * where it may stand in the list twice (`repeats`): not a text the script adds to the list once.
 */
function anyOrder(elements: Read, between: Read, repeats: (seq: readonly Piece[]) => boolean = () => true, chains?: KeywordChains): Read {
  if (elements.unfollowed || between.unfollowed) return UNFOLLOWED;
  const more: Read = { seqs: [[moreOf([elements, between])]] };
  const list: Read[] = [elements, cat([elements, more])];
  for (const seq of elements.seqs) {
    const others: Read = { seqs: elements.seqs.filter((other) => other !== seq || repeats(seq)) };
    if (others.seqs.length === 0) continue;
    const one: Read = { seqs: [seq] };
    if (mayGoOn(seq)) list.push(cat([one, between, others]), cat([one, between, others, more]));
    if (mayFinish(seq)) list.push(cat([others, between, one]));
  }
  // The elements that spell `javascript:` in order, however few of its characters each holds (review round 13's
  // finding 2), each such chain followed by more, and by every element it did not take (or that may stand twice) and
  // more, as one that holds it is.
  if (chains) {
    const done = spelledAcross(
      elements.seqs.map((seq) => ({ seq: [...seq], used: new Set([seq]), state: endState(seq) })),
      elements,
      between,
      chains,
      repeats,
    );
    if (done === undefined) return UNFOLLOWED;
    for (const chain of done) {
      const one: Read = { seqs: [chain.seq] };
      const others: Read = { seqs: elements.seqs.filter((other) => !chain.used.has(other) || repeats(other)) };
      list.push(one, cat([one, more]));
      if (others.seqs.length > 0) list.push(cat([one, between, others]), cat([one, between, others, more]));
    }
  }
  return alt(list);
}

/**
 * The element and the separator of never-text.ts's `repeated`: a choice of the element and of itself, the separator and
 * the element joined (`more` there).
 */
function repeatedElement(name: SpelledName): { element: SpelledName; separator: SpelledName } | undefined {
  if (name.kind !== "choice" || name.of.length !== 2) return undefined;
  const [element, grows] = name.of as [SpelledName, SpelledName];
  if (grows.kind !== "join" || grows.parts.length !== 3 || grows.parts[0] !== name || grows.parts[2] !== element) return undefined;
  return { element, separator: grows.parts[1]! };
}

/** The element of a list's reading as text (never-text.ts `repeated`: the empty text, or its `more`), if it is one. */
export function listElement(name: SpelledName): SpelledName | undefined {
  if (name.kind !== "choice" || name.of.length !== 2) return undefined;
  return repeatedElement(name.of[1]!)?.element;
}

/**
 * One reading of the values of a script: each part once, the texts it holds collected (`texts`). With `runTime`, text
 * built at run time is also each of those texts (FIX-156's fold: the run's `--file` texts a parameter's read may give).
 */
class Reader {
  readonly texts = new Set<string>();
  cut = false;
  private readonly runTime: Read;

  constructor(
    runTime: readonly string[] = [],
    private readonly once: ReadonlyMap<SpelledName, ReadonlySet<SpelledName>> = new Map(),
    private readonly chains?: KeywordChains,
  ) {
    this.runTime = runTime.length > 0 ? alt([RUN_TIME, ...runTime.map((text): Read => ({ seqs: [[{ text }]] }))]) : RUN_TIME;
  }

  private nodes = 0;
  private readonly memo = new Map<SpelledName, Read>();
  /** The values being read, innermost last, and what was read while each was, which holds it (valid until it is read). */
  private readonly stack: SpelledName[] = [];
  private readonly onStack = new Map<SpelledName, number>();
  private readonly frames: Array<Map<SpelledName, Read>> = [];

  read(name: SpelledName): Read {
    const known = this.memo.get(name);
    if (known) return known;
    if (this.onStack.has(name)) return { seqs: [[{ self: name }]] };
    for (let k = this.frames.length - 1; k >= 0; k--) {
      const held = this.frames[k]!.get(name);
      if (held) return held;
    }
    if (++this.nodes > MAX_GROWTH_NODES || this.stack.length >= MAX_GROWTH_DEPTH) {
      this.cut = true;
      return UNFOLLOWED;
    }
    switch (name.kind) {
      case "text":
        if (name.text !== "") this.texts.add(name.text);
        return this.save(name, { seqs: [[{ text: name.text }]] });
      case "unknown":
        return this.runTime;
      case "unread":
        // A decoding the reader cannot fold is text built at run time; any other part it left unread is past its bound.
        return MARKS.has(name) ? RUN_TIME : UNFOLLOWED;
    }
    if (name === NUMBER_TEXT) return DIGITS;
    // Any number of one choice of elements in any order (never-text.ts `repeated`, a list the script fills).
    const element = repeatedElement(name);
    if (element) {
      const elements = this.read(element.element);
      return this.save(name, anyOrder(elements, this.read(element.separator), this.repeats(element.element), this.chains));
    }
    this.stack.push(name);
    this.onStack.set(name, this.stack.length - 1);
    this.frames.push(new Map());
    let read: Read;
    try {
      read = name.kind === "join" ? cat(name.parts.map((part) => this.read(part))) : alt(name.of.map((option) => this.read(option)));
    } finally {
      this.stack.pop();
      this.onStack.delete(name);
      this.frames.pop();
    }
    return this.save(name, grown(name, read, this.chains));
  }

  /**
   * Which alternatives of a list's element may stand in the list twice: each but one that only a text the script adds
   * to that list once gives (`once`), reached once among the element's parts. A choice reached twice (a list that takes
   * its own elements, a value put in twice), a part read while it held a value being read, and past
   * MAX_GROWTH_ALTERNATIVES parts, every one may (fail closed).
   */
  private repeats(element: SpelledName): (seq: readonly Piece[]) => boolean {
    const every = (): boolean => true;
    const once = this.once.get(element);
    if (once === undefined) return every;
    const counts = new Map<string, number>();
    const choices = new Set<SpelledName>();
    const left = [element];
    for (let steps = 0; left.length > 0; steps++) {
      if (steps >= MAX_GROWTH_ALTERNATIVES) return every;
      const at = left.pop()!;
      if (at.kind === "choice" && at !== NUMBER_TEXT && !repeatedElement(at)) {
        if (choices.has(at)) return every;
        choices.add(at);
        left.push(...at.of);
        continue;
      }
      // Text built at run time gives no text of the script's own twice (but a run's --file text, as each read may).
      const read = at.kind === "unknown" ? this.runTime : MARKS.has(at) || at === NUMBER_TEXT ? RUN_TIME : this.memo.get(at);
      if (read === undefined || read.unfollowed) return every;
      const weight = once.has(at) ? 1 : 2;
      for (const seq of read.seqs) counts.set(keyOf(seq), (counts.get(keyOf(seq)) ?? 0) + weight);
    }
    return (seq) => (counts.get(keyOf(seq)) ?? 2) > 1;
  }

  /** Kept for good, or, while it holds a value being read, until that value is read. */
  private save(name: SpelledName, read: Read): Read {
    let innermost = -1;
    for (const seq of read.seqs) for (const piece of seq) if (isSelf(piece)) innermost = Math.max(innermost, this.onStack.get(piece.self) ?? -1);
    if (innermost < 0) this.memo.set(name, read);
    else this.frames[innermost]!.set(name, read);
    return read;
  }
}

/**
 * A value read while it holds itself: where it holds itself first, what follows is an append (`q += x`, `q = q + x`,
 * a template that starts with `q`), and where it holds itself last, what comes before is a prepend (`q = x + q`); a
 * value whose appends are its own other values is any number of them (a list's sum, `reduce`), read as one of them
 * followed by text built at run time that may hold any of them; one both appended and prepended to is read with one
 * of each in order, and with any number of them around it. Anywhere else, or more than once, the order is not followed.
 */
function grown(name: SpelledName, read: Read, chains?: KeywordChains): Read {
  if (read.unfollowed) return read;
  const base: Piece[][] = [];
  const appends: Piece[][] = [];
  const prepends: Piece[][] = [];
  const self = (piece: Piece): boolean => isSelf(piece) && piece.self === name;
  for (const seq of read.seqs) {
    const at = seq.findIndex(self);
    if (at < 0) base.push([...seq]);
    else if (seq.slice(at + 1).some(self) || (at > 0 && at < seq.length - 1)) return UNFOLLOWED;
    else if (at === 0) appends.push(seq.slice(1));
    else prepends.push(seq.slice(0, -1));
  }
  if (appends.length === 0 && prepends.length === 0) return read;
  const start: Read = base.length > 0 ? { seqs: distinct(base) } : RUN_TIME;
  const before: Read = { seqs: distinct(prepends) };
  const after: Read = { seqs: distinct(appends) };
  if (appends.length > 0 && prepends.length > 0) {
    const more: Read = { seqs: [[moreOf([before, after])]] };
    return alt([start, cat([before, start]), cat([start, after]), cat([more, start, more])]);
  }
  if (prepends.length > 0) return alt([start, cat([before, start]), cat([{ seqs: [[moreOf([before])]] }, before, start])]);
  const own = new Set(base.map(keyOf));
  if (appends.every((seq) => own.has(keyOf(seq)))) return anyOrder(start, NO_TEXT, undefined, chains);
  return withAppends(start, after, chains);
}

/** Which value a part that holds itself stands for, in a sequence's key. */
const selfIds = new WeakMap<SpelledName, number>();
let selfCount = 0;
/**
 * A part sequence as text, for telling equal ones: its texts, each hole's kind and texts, and which value each part
 * that holds itself is. JSON keeps it one to one, whatever characters the texts hold.
 */
function keyOf(seq: readonly Piece[]): string {
  return JSON.stringify(
    seq.map((piece) => {
      if (isText(piece)) return piece.text;
      if (isSelf(piece)) {
        let id = selfIds.get(piece.self);
        if (id === undefined) selfIds.set(piece.self, (id = selfCount++));
        return id;
      }
      return [piece.hole, piece.unknown === true, piece.texts ?? []];
    }),
  );
}

/**
 * A value the script builds: its reading, and the texts of its expression the never list reads by name besides. Not
 * `whole`: the script uses no value of it whole (its result is dropped, or only its members are read, each a value of
 * its own), so its alternatives are not judged: only its texts are read.
 */
export interface GrowthValue {
  readonly name: SpelledName;
  readonly texts?: () => readonly string[];
  readonly whole?: boolean;
}

export interface GrowthOptions {
  readonly judge: QueryBodyJudge;
  /** The values the script builds, each once. */
  readonly values: readonly GrowthValue[];
  /** The seeds' readings, in the script's order, each with where it stands: what a value of theirs reports at. */
  readonly seeds: ReadonlyArray<{ readonly name: SpelledName; readonly site: QuerySite }>;
  /** Where a value no seed of those reaches reports: the first open value's string. */
  readonly site: QuerySite;
  /** Texts read by name besides (the text scan: every literal of the script). */
  readonly texts?: readonly string[];
  /**
   * FIX-156's fold of FIX-NEW-file-value-continued (OD-77 E17-Q1): the run's `--file` texts that hold a `javascript:`
   * value whose script runs to the text's end. Text built at run time is read as each of them too, as a parameter's read
   * may give one; with `seeds`, each part built at run time is a seed (the text scan, which cannot tell a parameter's read
   * from another read at run time).
   */
  readonly runTime?: { readonly texts: readonly string[]; readonly seeds: boolean };
  /**
   * Texts judged as known parts after text built at run time, as code where they parse and by name, each once (point
   * 4; review round 10's findings 1 and 4): the walk's texts of the values' expressions where a seed reaches them (a
   * call's arguments, a list's fills), or every literal of the script (the text scan, and the walk where a route the
   * reader does not follow may add to a seed's value).
   */
  readonly parts?: readonly string[];
  /** The texts of the values a seed reaches judged as such parts too (the walk: their expressions' literals, a call's arguments among them). */
  readonly valueParts?: boolean;
  /**
   * By a list's element (listElement), the seeds' readings the script adds to that list once (the walk: an element of
   * the list literal a declaration or an assignment gives its variable, and a literal its fill outside any loop or
   * function puts in it): one is no text after itself there, where nothing else the list takes gives it.
   */
  readonly once?: ReadonlyMap<SpelledName, ReadonlySet<SpelledName>>;
  /**
   * Where the script's texts (the `--file` texts too) may spell `javascript:` across parts, however few of its characters
   * each holds (review round 13's finding 2, encoded-query.ts `keywordChains`): a text that may start or complete it so is
   * a seed too, the readings spell it in order across appends and a list's elements, and a part that may complete it is
   * judged from the script it starts as well.
   */
  readonly chains?: KeywordChains;
  /** B-018's refusal where an alternative of a value does not pass (`EXEC-QUERY-SCRIPT`), at the site of the seed that reaches it (finding 5): asked for each such value (B-260). */
  readonly flag?: (site: QuerySite, problem: QueryScript, value: SpelledName) => void;
  readonly report: (finding: Finding) => void;
}

/** The refusal's words where a bound stopped the reading. */
const UNFOLLOWED_WHAT =
  "The analyzer stopped reading what the script goes on with after a javascript: value's script that runs to the end of its string " +
  `(more than ${MAX_GROWTH_ALTERNATIVES} alternatives or ${MAX_GROWTH_PIECES} parts, a value that holds itself between other parts, ` +
  "or a part past the reader's bounds)";

/**
 * The never list over the values a seed's script goes on in (see the module's header): a seed is a reading of the
 * text of a `javascript:` value whose script runs to its text's end, or a known text that holds one.
 */
export function judgeGrowth(options: GrowthOptions): void {
  const { judge, report } = options;
  const opens = new Map<string, boolean>();
  const { chains } = options;
  const seedText = (name: SpelledName): boolean => {
    if (name.kind === "unknown") return options.runTime?.seeds === true;
    if (name.kind !== "text") return false;
    let open = opens.get(name.text);
    if (open === undefined) opens.set(name.text, (open = opensKeyword(name.text) || (chains !== undefined && chainsAt(chains, name.text))));
    return open;
  };

  // The parts of the readings, each once, with the values that hold each.
  const holders = new Map<SpelledName, SpelledName[]>();
  const seen = new Set<SpelledName>();
  const leaves: SpelledName[] = [];
  const stack: SpelledName[] = [];
  let cut = false;
  for (const value of options.values) {
    if (seen.has(value.name)) continue;
    seen.add(value.name);
    stack.push(value.name);
  }
  while (stack.length > 0 && !cut) {
    const name = stack.pop()!;
    if (seen.size > MAX_GROWTH_NODES) cut = true;
    if (seedText(name)) leaves.push(name);
    const parts = name.kind === "join" ? name.parts : name.kind === "choice" ? name.of : [];
    for (const part of parts) {
      const list = holders.get(part);
      if (list) list.push(name);
      else holders.set(part, [name]);
      if (!seen.has(part)) {
        seen.add(part);
        stack.push(part);
      }
    }
  }

  // The values each seed's text goes on in: what holds it, through every holder, each given to the first seed that
  // reaches it in the script's order.
  const owner = new Map<SpelledName, QuerySite>();
  const reach = (from: SpelledName, site: QuerySite): void => {
    const left = [from];
    while (left.length > 0) {
      const name = left.pop()!;
      if (owner.has(name)) continue;
      owner.set(name, site);
      for (const holder of holders.get(name) ?? []) if (!owner.has(holder)) left.push(holder);
    }
  };
  for (const seed of options.seeds) if (seen.has(seed.name)) reach(seed.name, seed.site);
  for (const leaf of leaves) reach(leaf, options.site);

  const reader = new Reader(options.runTime?.texts, options.once, chains);
  /** Each alternative judged, with what does not pass in it: equal ones are judged once, and flagged for each value. */
  const judged = new Map<string, QueryScript | undefined>();
  let text = 0;
  let refused = false;
  const refuse = (site: QuerySite): void => {
    if (refused) return;
    refused = true;
    report(judge.unfollowed(site, UNFOLLOWED_WHAT));
  };
  if (cut) refuse(options.site);
  const named: string[] = [...(options.texts ?? [])];
  const partTexts: string[] = [...(options.parts ?? [])];
  for (const value of options.values) {
    const site = owner.get(value.name);
    if (site === undefined) continue;
    if (value.texts) {
      const texts = value.texts();
      named.push(...texts);
      if (options.valueParts) partTexts.push(...texts);
    }
    const read = reader.read(value.name);
    if (read.unfollowed || reader.cut) refuse(site);
    if (value.whole === false) continue;
    for (const seq of read.seqs as ReadonlyArray<readonly QueryPiece[]>) {
      const key = keyOf(seq);
      if (judged.has(key)) {
        const known = judged.get(key);
        if (known) options.flag?.(site, known, value.name);
        continue;
      }
      const problem = sequenceProblem(seq, "either", { blank: true, boundaries: true });
      judged.set(key, problem);
      text += key.length;
      if (text > MAX_GROWTH_TEXT) {
        refuse(site);
        break;
      }
      if (!problem) continue;
      options.flag?.(site, problem, value.name);
      judgeSequence(judge, seq, problem, site, report);
    }
    if (text > MAX_GROWTH_TEXT) break;
  }
  // Every known text of these values, and the texts added, by name; of a seed's, the text before its own value's script,
  // which a script before it goes on into (review round 10's finding 2): its own scripts B-018 judges where it stands.
  const texts = [...new Set([...reader.texts, ...named].map(outsideScripts))];
  if (texts.length > 0) for (const finding of judge.names([texts], options.site, true)) report(finding);
  // An unresolved append can split a protected name across two individually parseable texts.
  // Include open file values on the left. Only the adjoining word edges can form a new name.
  if (options.parts) {
    const edges = joinedEdges(options.parts, options.runTime?.texts ?? []);
    if (!edges) refuse(options.site);
    else if (edges.length) for (const finding of judge.names([edges], options.site, true)) report(finding);
  }
  // The texts added as known parts after text built at run time: as code where they parse, and by name (not as spelling
  // a name with the text built at run time around them: a short text such as `x` may be in any name). One that may
  // complete `javascript:` the script's texts start with its colon alone, which does not parse there, is read from the
  // script it starts too (review round 13's finding 2; a longer end of the keyword parses as a label).
  const completed = chains ? partTexts.flatMap((part) => (chains.ends.has(part) && COLON_FIRST.test(part) ? [afterKeywordEnd(part) ?? ""] : [])) : [];
  const parts = [...new Set([...partTexts, ...completed.filter((part) => part.trim() !== "")].map(outsideScripts))];
  if (parts.length > 0) {
    const pieces: QueryPiece[] = parts.flatMap((part): QueryPiece[] => [{ hole: "any", unknown: true }, { text: part }]);
    for (const finding of judge.runtime(pieces, options.site, false)) report(finding);
  }
}

/** Charge both the number and total size of candidate joins before constructing them. */
function joinedEdges(parts: readonly string[], files: readonly string[]): string[] | undefined {
  const left = new Set<string>();
  const right = new Set<string>();
  let work = 0;
  for (const group of [parts, files]) {
    for (const text of group) {
      work += 1 + text.length;
      if (work > MAX_GROWTH_TEXT) return undefined;
      let end = text.length;
      while (end && /[\w$.]/.test(text[end - 1]!)) end--;
      if (end < text.length) left.add(text.slice(end));
      if (group === parts) {
        const head = /^[\w$.]+/.exec(text);
        if (head) right.add(head[0]);
      }
    }
  }
  if (!right.size) return [];
  if (left.size * right.size > MAX_GROWTH_NODES) return undefined;
  const out: string[] = [];
  for (const prefix of left) {
    for (const suffix of right) {
      work += prefix.length + suffix.length;
      if (work > MAX_GROWTH_TEXT) return undefined;
      out.push(prefix + suffix);
    }
  }
  return out;
}

/**
 * Of a seed's text, the text before its first `javascript:`, where it holds one: the rest is its values' scripts, which
 * B-018 and the never list judge where the text stands (FIX-113), and which read by name would take a read of a listed
 * table there for a write. Any other text whole.
 */
export function outsideScripts(text: string): string {
  if (!opensKeyword(text)) return text;
  const first = keywordMatches(text)[0];
  return first === undefined ? text : text.slice(0, first.start);
}

/** A text that opens a value's script, or that may spell the keyword with the part next to it (B-018's edges, finding 3). */
export function opensKeyword(text: string): boolean {
  return opensValueScript(text) || endsWithKeywordStart(text) || startsWithKeywordEnd(text);
}

/**
 * A text that may start `javascript:` the script's other texts complete, or complete one they start, however few of its
 * characters each holds (review round 13's finding 2): a seed where `chains` is the script's.
 */
export function chainsAt(chains: KeywordChains, text: string): boolean {
  return chains.completing.has(keywordState(0, text)) || chains.ends.has(text);
}

/** One alternative that does not pass as B-018 judges a string: the never list judges its values' scripts (judgeBodies). */
function judgeSequence(judge: QueryBodyJudge, seq: readonly QueryPiece[], problem: QueryScript, site: QuerySite, report: (finding: Finding) => void): void {
  const runs = joinPieces(seq);
  if (runs.every((run) => "text" in run)) {
    // The instance runs the joined text as one script: one that does not parse is refused, also where it runs into
    // another value's text, as FIX-113 refuses any value's script that does not parse (review round 10's finding 2).
    const bodies = queryBodies(runs.map((run) => (run as { text: string }).text).join(""), "either");
    for (const finding of judge.judge(bodies, site)) report(finding);
    return;
  }
  // The keyword spelled across text built at run time (finding 3): the value's script starts in it, so from there on
  // the known parts are read as code and by name, as a script that text built at run time is part of (point 4).
  const from = runs.findIndex((run) => !("text" in run));
  if (problem.kind === "split" && from >= 0) for (const finding of judge.runtime(runs.slice(from), site, true)) report(finding);
  runs.forEach((run, i) => {
    if (!("text" in run)) return;
    const after = runs[i + 1];
    const follower = after && "hole" in after ? after.hole : undefined;
    const bodies = queryBodies(run.text, "either", undefined, follower);
    for (const finding of judge.judge(bodies, site)) report(finding);
    // A script that text built at run time goes on with is read whole, its known text after it too (point 4).
    if (follower === undefined) return;
    for (const body of bodies ?? []) {
      if (!body.open) continue;
      for (const finding of judge.runtime([{ text: body.body }, ...runs.slice(i + 1)], site, true)) report(finding);
    }
  });
}
