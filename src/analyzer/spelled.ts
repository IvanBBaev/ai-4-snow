// Names a script spells in parts, for the never list (FIX-065). Pure: no I/O.
//
// A table argument is a grammar over known texts and parts no check can read: `'sys_' + kind` is a
// join, the branches of `?:` are a choice, and a variable is the choice of everything assigned to
// it. A variable that grows (`t += s`, `t = s + t`, a template that holds `t`) is a choice with
// itself inside, so each form of growth is the same case, any number of times over.
//
// The question is whether some name the grammar spells may match a pattern of the never list. It is
// answered per pattern: for every position of the pattern a part may start at, the positions where
// the part may end. A known text ends at one position, an unknown part at any, and the relation
// of a variable grows until nothing changes. A name counts only when the script spells some of it:
// a match made of unknown parts alone is no match. A variable whose every value holds a variable of
// the same kind (`t = t + s` alone) got its first value where no check looked, so it is unknown too.
//
// A property's name (FIX-048) is read the other way round: the write is refused unless its name
// cannot be a listed one, so a name made of unknown parts alone counts as well, and its known parts
// may hold any character.

/** A name, or a part of one, as a script spells it. */
export type SpelledName =
  | { readonly kind: "text"; readonly text: string }
  /** Text no check can read: any text, also none. */
  | { readonly kind: "unknown" }
  /** Text a check gave up reading: any text, and some of it may be known, so it counts as listed (fail closed). */
  | { readonly kind: "unread" }
  /** The parts one after the other. */
  | { readonly kind: "join"; readonly parts: SpelledName[] }
  /** Any one of the names: the branches of an expression, or the values of a variable, which may hold itself. */
  | { readonly kind: "choice"; readonly of: SpelledName[] };

export const UNKNOWN_NAME: SpelledName = Object.freeze({ kind: "unknown" });
export const UNREAD_NAME: SpelledName = Object.freeze({ kind: "unread" });
export const textName = (text: string): SpelledName => ({ kind: "text", text });

/** The characters of a table name: a name with a known part of any other is no table's. */
const NAME_TEXT = /^[a-z0-9_]*$/;
/** Pattern characters followed at most (positions are bits of an integer); a longer pattern counts as a prefix of this length (fail closed). */
const MAX_PATTERN = 30;
/** Parts read at most over all patterns; past it every pattern may match (fail closed). */
const MAX_WORK = 8_000_000;

/** A join or a choice with its operands resolved: the index of another composite, `UNKNOWN` or the code of a text. */
interface Composite {
  join: boolean;
  /** A branch of it, or a part, is a text no table name holds: such a join spells none, such a choice goes without it. */
  foreign: boolean;
  operands: number[];
  /** The composites that hold this one. */
  usedBy: number[];
}

const UNKNOWN = -1;
const UNREAD = -2;
const codeOfText = (index: number): number => -3 - index;
const textOfCode = (code: number): number => -3 - code;

/**
 * A test of the patterns of the never list (lower case, a trailing `*` matches by prefix) against
 * the names of `roots`: true when one of them may spell a name the pattern matches.
 */
export function spelledNameTest(roots: readonly SpelledName[], maxWork = MAX_WORK, strictPrefix = false): (pattern: string) => boolean {
  const test = compileNames(roots, false, maxWork, strictPrefix);
  return (pattern) => test(pattern).some(Boolean);
}

/**
 * The same test for each name of a property on its own (FIX-048): which of `roots` the pattern may
 * match. A name no part of which is known may be any, so it matches every pattern.
 */
export function propertyNameTest(roots: readonly SpelledName[], maxWork = MAX_WORK): (pattern: string) => readonly boolean[] {
  return compileNames(roots, true, maxWork);
}

/**
 * Both tests: `property` gives an answer for each of `roots`, and counts a name made of unknown
 * parts alone; without it there is one answer, for all of them together. With `strictPrefix` (FIX-152's container
 * form) a name counts only where a known part lies inside a prefix pattern's fixed text: one that stands after it
 * (`x + '_done'` against `setcurrentapplication*`) spells none of the name the pattern matches.
 */
function compileNames(roots: readonly SpelledName[], property: boolean, maxWork: number, strictPrefix = false): (pattern: string) => readonly boolean[] {
  const composites: Composite[] = [];
  const texts: string[] = [];
  const indexOf = new Map<SpelledName, number>();
  const textIndex = new Map<string, number>();
  const pending: Array<[SpelledName, Composite]> = [];
  let unread = false;
  /** The operand code of a name; undefined for a text no table name holds. */
  const codeOf = (name: SpelledName): number | undefined => {
    if (name.kind === "unknown") return UNKNOWN;
    if (name.kind === "unread") {
      unread = true;
      return UNREAD;
    }
    if (name.kind === "text") {
      // The list compares a property's name trimmed: white space in a part of one does not set it apart.
      const text = property ? name.text.toLowerCase().replace(/\s+/g, "") : name.text.toLowerCase();
      if (!property && !NAME_TEXT.test(text)) return undefined;
      let index = textIndex.get(text);
      if (index === undefined) textIndex.set(text, (index = texts.push(text) - 1));
      return codeOfText(index);
    }
    let index = indexOf.get(name);
    if (index === undefined) {
      const composite: Composite = { join: name.kind === "join", foreign: false, operands: [], usedBy: [] };
      index = composites.push(composite) - 1;
      indexOf.set(name, index);
      pending.push([name, composite]);
    }
    return index;
  };
  const rootCodes = (property ? roots.map((root) => [root]) : [[...roots]]).map((of) => codeOf({ kind: "choice", of })!);
  const all = (answer: boolean): readonly boolean[] => rootCodes.map(() => answer);
  while (pending.length > 0) {
    const [name, composite] = pending.pop()!;
    const codes = (name.kind === "join" ? name.parts : name.kind === "choice" ? name.of : []).map(codeOf);
    const usable = codes.filter((code) => code !== undefined);
    composite.foreign = usable.length < codes.length;
    composite.operands = composite.join ? usable : [...new Set(usable)];
  }
  composites.forEach((composite, i) => {
    for (const code of new Set(composite.operands)) if (code >= 0) composites[code]!.usedBy.push(i);
  });
  // The composites with a value of finite length. A choice without one is a variable that only grows
  // from itself: what it starts with was given elsewhere, so it is unknown besides.
  const finite = new Uint8Array(composites.length);
  const missing = composites.map(({ join, operands }) => (join ? new Set(operands.filter((code) => code >= 0)).size : 1));
  const settled: number[] = [];
  const settle = (index: number): void => {
    if (finite[index]) return;
    finite[index] = 1;
    settled.push(index);
  };
  composites.forEach(({ join, foreign, operands }, i) => {
    if (join ? missing[i] === 0 : foreign || operands.length === 0 || operands.some((code) => code < 0)) settle(i);
  });
  while (settled.length > 0) {
    const index = settled.pop()!;
    for (const user of composites[index]!.usedBy) {
      if (!composites[user]!.join || --missing[user]! === 0) settle(user);
    }
  }
  composites.forEach((composite, i) => {
    if (!finite[i] && !composite.join) composite.operands.push(UNKNOWN);
  });
  if (!property && !unread && !texts.some((text) => text !== "")) return () => all(false);

  let work = 0;
  return (pattern) => {
    if (work > maxWork) return all(true);
    const whole = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
    const target = whole.slice(0, MAX_PATTERN);
    const prefix = pattern.endsWith("*") || whole.length > MAX_PATTERN;
    const end = target.length;
    const states = end + 1;
    const everyEnd = 2 ** states - 1;
    // Per text: the positions it fits at inside the pattern, and those from which it completes a prefix.
    const fits = texts.map((text) => {
      let inside = 0;
      let completes = 0;
      for (let at = 0; at <= end; at++) {
        if (at + text.length <= end) {
          if (target.startsWith(text, at)) inside |= 1 << at;
        } else if (prefix && (!strictPrefix || at < end) && text.startsWith(target.slice(at))) completes |= 1 << at;
      }
      return { inside, completes, length: text.length };
    });
    // For composite c and start s, at c * states + s: the ends reached without any known text, and with some.
    const plainEnds = new Int32Array(composites.length * states);
    const knownEnds = new Int32Array(composites.length * states);
    const textEnds = (ends: number, fit: (typeof fits)[number]): number => ((ends & fit.inside) << fit.length) | ((ends & fit.completes) !== 0 ? 1 << end : 0);
    const unknownEnds = (ends: number): number => (ends === 0 ? 0 : everyEnd & -(ends & -ends));
    const through = (ends: number, relation: Int32Array, composite: number): number => {
      let out = 0;
      for (let rest = ends; rest !== 0; rest &= rest - 1) out |= relation[composite * states + (31 - Math.clz32(rest & -rest))]!;
      return out;
    };

    const queue = composites.map((_, i) => composites.length - 1 - i);
    const queued = new Uint8Array(composites.length).fill(1);
    for (let next = 0; next < queue.length; next++) {
      const index = queue[next]!;
      queued[index] = 0;
      const { join, foreign, operands, usedBy } = composites[index]!;
      if (join && foreign) continue;
      work += operands.length + 1;
      if (work > maxWork) return all(true);
      let changed = false;
      for (let start = 0; start < states; start++) {
        let plain = 0;
        let known = 0;
        if (join) {
          plain = 1 << start;
          for (const code of operands) {
            if (code === UNKNOWN) {
              plain = unknownEnds(plain);
              known = unknownEnds(known);
            } else if (code === UNREAD) {
              known = unknownEnds(plain | known);
              plain = 0;
            } else if (code < 0) {
              const fit = fits[textOfCode(code)]!;
              if (fit.length === 0) continue;
              if (strictPrefix && prefix) {
                // A part after the pattern's whole fixed text leaves the name as it was: matched, but not by it.
                const done = 1 << end;
                const keptKnown = known & done;
                known = textEnds((plain | known) & ~done, fit) | keptKnown;
                plain &= done;
              } else {
                known = textEnds(plain | known, fit);
                plain = 0;
              }
            } else {
              known = through(known, plainEnds, code) | through(plain | known, knownEnds, code);
              plain = through(plain, plainEnds, code);
            }
            if ((plain | known) === 0) break;
          }
        } else {
          for (const code of operands) {
            if (code === UNKNOWN) plain |= unknownEnds(1 << start);
            else if (code === UNREAD) known |= unknownEnds(1 << start);
            else if (code < 0) {
              const fit = fits[textOfCode(code)]!;
              if (fit.length === 0 || (strictPrefix && prefix && start === end)) plain |= 1 << start;
              else known |= textEnds(1 << start, fit);
            } else {
              plain |= plainEnds[code * states + start]!;
              known |= knownEnds[code * states + start]!;
            }
          }
        }
        const slot = index * states + start;
        if (plain === plainEnds[slot] && known === knownEnds[slot]) continue;
        plainEnds[slot] = plain;
        knownEnds[slot] = known;
        changed = true;
      }
      if (!changed) continue;
      if (!property && index === rootCodes[0] && (knownEnds[index * states]! & (1 << end)) !== 0) return all(true);
      for (const user of usedBy) {
        if (queued[user]) continue;
        queued[user] = 1;
        queue.push(user);
      }
    }
    return property ? rootCodes.map((root) => ((plainEnds[root * states]! | knownEnds[root * states]!) & (1 << end)) !== 0) : all(false);
  };
}

/** The customer's own tables' prefixes: `u_` in global, `x_` in a scope (never/index.ts `isCustomerTable`). */
const CUSTOMER_PREFIX = /^(?:u|x)_/i;

/**
 * True when every name `roots` may spell starts with the customer's prefix (FIX-154 review round 3):
 * a known text of two characters or more begins each, through joins and choices. A name that may
 * start with a part no check can read, or that spells nothing known, is no such name.
 */
export function spellsCustomerOnly(roots: readonly SpelledName[]): boolean {
  /** The texts each name may start with, joined until two characters are known; undefined where a name may start otherwise. */
  const starts = (name: SpelledName, seen: ReadonlySet<SpelledName>): string[] | undefined => {
    switch (name.kind) {
      case "text":
        return [name.text];
      case "unknown":
      case "unread":
        return undefined;
      case "choice": {
        // A variable that holds itself adds no start of its own.
        if (seen.has(name)) return [];
        const inner = new Set(seen).add(name);
        const out: string[] = [];
        for (const branch of name.of) {
          const found = starts(branch, inner);
          if (!found) return undefined;
          out.push(...found);
        }
        return out;
      }
      case "join": {
        let heads = [""];
        for (const part of name.parts) {
          if (heads.every((head) => head.length >= 2)) break;
          const found = starts(part, seen);
          if (!found) return heads.every((head) => head.length >= 2) ? heads : undefined;
          heads = heads.flatMap((head) => (head.length >= 2 ? [head] : found.map((text) => head + text)));
        }
        return heads;
      }
    }
  };
  if (roots.length === 0) return false;
  for (const root of roots) {
    const found = starts(root, new Set());
    if (!found || found.length === 0 || !found.every((text) => CUSTOMER_PREFIX.test(text))) return false;
  }
  return true;
}
