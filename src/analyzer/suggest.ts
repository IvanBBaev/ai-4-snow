// Did-you-mean for the knowledge-backed rules (reviews/07 §5.3). Pure: no I/O.
//
// Ranks known names near an unknown one: a name that differs from it only by letter case first
// (FIX-012), then Damerau-Levenshtein distance within max(2, 30 % of the length), a `u_` /
// `x_<scope>_` prefix added or dropped, the words of the name found in a candidate's name or
// label, and a bonus for the names the script already uses. The name itself is never suggested.

export interface Candidate {
  name: string;
  label?: string;
}

export interface SuggestOptions {
  /** Names the script already uses; they rank first among equals. */
  prefer?: ReadonlySet<string>;
  /** At most this many suggestions (default 3). */
  limit?: number;
  /**
   * No guess by spelling (edit distance, prefix) where the name or the candidate is shorter than
   * this many characters (default 0: none is). Such a candidate is offered only when it differs
   * from the name only by letter case, which is no guess, or when the words of the name are in
   * its name or label; a name under 3 characters has no words. One or two characters are within
   * two edits of every short code, so choice values pass 3 (FIX-012).
   */
  spellingFrom?: number;
}

/** Optimal-string-alignment distance; returns `max + 1` as soon as it is known to exceed `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous2: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      let d = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
      if (i > 1 && j > 1 && a.charCodeAt(i - 1) === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) {
        d = Math.min(d, previous2[j - 2]! + 1);
      }
      current.push(d);
      if (d < best) best = d;
    }
    if (best > max) return max + 1;
    previous2 = previous;
    previous = current;
  }
  return previous[b.length]!;
}

/** `u_foo` ↔ `foo`, `x_acme_app_foo` ↔ `foo`. */
function prefixVariant(a: string, b: string): boolean {
  const covers = (long: string, short: string): boolean =>
    long === `u_${short}` || (long.startsWith("x_") && long.length > short.length + 3 && long.endsWith(`_${short}`));
  return covers(a, b) || covers(b, a);
}

/** The words of a name without its `u_` / `x_` prefix, 3 characters or longer. */
function words(name: string): string[] {
  return name
    .replace(/^(?:u|x)_/, "")
    .split(/[_.\s]+/)
    .filter((word) => word.length >= 3);
}

/** The closest known names to `name`, best first. */
export function suggest(name: string, candidates: Iterable<Candidate>, options: SuggestOptions = {}): string[] {
  const query = name.toLowerCase();
  const max = Math.max(2, Math.floor(query.length * 0.3));
  const tokens = words(query);
  const spellingFrom = options.spellingFrom ?? 0;
  const scored: Array<{ name: string; score: number }> = [];
  for (const candidate of candidates) {
    if (candidate.name === name) continue;
    const lower = candidate.name.toLowerCase();
    const spelling = query.length >= spellingFrom && lower.length >= spellingFrom;
    // A name that differs only by letter case is no guess, at any length: distance 0, the first suggestion.
    let score = lower === query ? 0 : spelling ? editDistance(query, lower, max) : max + 1;
    if (score > max) {
      const text = `${lower} ${(candidate.label ?? "").toLowerCase()}`;
      if (spelling && prefixVariant(query, lower)) score = 1;
      else if (tokens.length > 0 && tokens.every((token) => text.includes(token))) score = max + 1;
      else continue;
    }
    if (options.prefer?.has(candidate.name)) score -= 0.5;
    scored.push({ name: candidate.name, score });
  }
  scored.sort((a, b) => a.score - b.score || a.name.length - b.name.length || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return [...new Set(scored.map((s) => s.name))].slice(0, options.limit ?? 3);
}
