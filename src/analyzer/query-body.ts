// The never list over the script of a literal `javascript:` value in a query (FIX-113). Pure: no I/O.
//
// B-018 (rules/query-script.ts, and the text scan in fallback.ts) refuses a `javascript:` value
// of a query unless it is one call of an allow-listed read-only helper: EXEC-QUERY-SCRIPT, tier X,
// which `--allow` unlocks off a protected profile. The instance runs the value's script when the
// query runs, so a never-list write in it is the script's own. Wherever B-018 refuses a string,
// every script of a `javascript:` in it whose text the analyzer knows (encoded-query.ts
// `queryBodies`) is judged here as code of the script:
//   - parsed as the analyzer parses a script (ES2022, a top-level `return` allowed), the never rule
//     judges it as a script with no wrapper around it (its top-level names the global object's, as
//     with `--raw`), with the rest of the script's text (`aroundText`) and the `--file` texts as its
//     own strings for the names it checks script-wide, and by WRITE-UNRESOLVED-TABLE (FIX-159): a
//     write or a drop on a table the script computes, refused whatever the flags outside a story frame
//     (`A4S.params` holds no run's parameters there), the frame's row inside one (FIX-154, the lead's
//     call of 06:49, 2026-12-17); its literal write targets join the script's, which `before()` checks (B-034);
//     EXEC-UNMODELED's never-list half judges it so too (FIX-152): a value's script with a form of the class
//     whose text, the script's around it and the `--file` texts can name a never-list target is refused under
//     that row (its X is B-018's, EXEC-QUERY-SCRIPT, here);
//   - a script that does not parse, where the instance may run it (encoded-query.ts `runs`: a
//     value's start, a part after `@` or `,` where the operator has such parts or is not known, a
//     place in no value B-018's parser reads) and no text built at run time goes on with it, is
//     code the never list cannot exclude: an ANALYZER-INTERNAL that no flag lowers (`resolve:
//     "none"`, the form of B-259's scan failure), on every profile; so are, wherever they stand, a
//     string with more `javascript:` values than B-018 judges, the scripts past this module's
//     bounds, a string whose parts B-018 stopped following in order and a value it stopped
//     following past its depth (review rounds 1 and 2; their own fix and `next`, round 3), a
//     failure of the parser other than a syntax error, or of the walk, on one (review round 1),
//     and, on the text scan, a `javascript:` outside a string literal it reads (rounds 2 and 3).
// One allow-listed helper call is not read. Each finding stands at the string in the script, with
// the value's script shown. FIX-208: META-HIDDEN-CHAR reads every such script, a blank one too, its
// string's escapes decoded, with the script's own rules (rules/hidden.ts `valueScriptFinding`): a
// character of the set anywhere in it, and a code point above U+FFFF the engine reads otherwise by
// where it stands, are refused at the string, also where the string spells them as escapes. One that
// holds a hidden character is no allow-listed call (encoded-query.ts). An HTML-like comment the
// engine reads otherwise is refused there too, and, in a script whose string literal holds a line
// continuation, every value's script the never list reads (the lead's call of 01:10, 2026-12-17).

import { parse as acornParse, type AnyNode, type Comment, type Options } from "../../vendor/acorn/acorn.mjs";
import { countAround, lookupGlobal, methodsNamed } from "./api.js";
import { childrenOf } from "./ast.js";
import { keywordMatches, queryScriptVerdict, MAX_QUERY_SCRIPTS, type QueryBody } from "./encoded-query.js";
import { PARSE_ECMA_VERSION } from "./parse.js";
import { lineContinuationFinding, valueScriptFinding } from "./rules/hidden.js";
import type { AnalyzerKnowledge } from "./rules/kb.js";
import { NEVER_FIX, NO_DATA_TRUST, neverRule, type DataTrust } from "./rules/never.js";
import { runsCode } from "./params-trust.js";
import { mergeTargets, targetsRule, type TargetsSink } from "./rules/targets.js";
import { UNRESOLVED_TABLE_RULE, unresolvedTableRules } from "./rules/unresolved-table.js";
import { unmodeledRule } from "./rules/unmodeled.js";
import { createSource } from "./source.js";
import type { Confidence, Finding, Position, WriteTargets } from "./types.js";
import { walk } from "./walk.js";

/** The rule of a script the never list cannot read (fallback.ts's ANALYZER_INTERNAL; that module imports this one). */
const ANALYZER_INTERNAL = "ANALYZER-INTERNAL";

/** The most scripts of `javascript:` values the never list reads in one script; past it the script is refused. */
export const MAX_QUERY_BODIES = 64;

/** The most characters of such scripts it reads in one script, each counted once; past it the script is refused. */
export const MAX_QUERY_BODY_TEXT = 65_536;

/** The fix of a script the never list cannot read; `next` (verdict.ts) knows the finding by it. */
export const QUERY_BODY_FIX =
  "Write the javascript: value as one call of an allow-listed read-only helper with literal arguments, or compute the value in the script.";

/** The fix of such a script in no value the query parser reads, as prose or markup (review round 2); `next` knows it too. */
export const QUERY_TEXT_FIX =
  "If the string is not a query (a message, markup), reword it so that it does not hold javascript:; in a query, start a term's value with the javascript: of one allow-listed helper call.";

/** The fix of a `javascript:` the text scan cannot read, as in a comment or an E4X literal (review rounds 2 and 3); `next` knows it too. */
export const QUERY_SCAN_FIX =
  "Remove javascript: from comments, regular expressions, templates and other text the scan cannot read as a string literal (an E4X literal), or write the script so that it parses.";

/** The fix of a value B-018 stopped following, past its depth or its alternatives (review round 3); `next` knows it too. */
export const QUERY_UNFOLLOWED_FIX = "Build the query's value with fewer nested calls, variables, parts or alternatives, so the analyzer can follow it.";

/** How the fix of a write in a `javascript:` value's script after the global object may have changed starts (FIX-265). */
const VALUE_GLOBALS_FIX_START = "Leave the global object and the platform's globals as they are";

/**
 * The fix of a write in a `javascript:` value's script after the script, or another value's script
 * of it, may have changed the global object (FIX-265), with where it changes it first; `next`
 * knows the finding by {@link isValueGlobalsFix} and repeats it.
 */
export const valueGlobalsFix = (where: string): string =>
  `${VALUE_GLOBALS_FIX_START} (${where}): write no member of them, assign no name the script does not declare and hand none on, or make the write in the script itself rather than in a javascript: value's script.`;

/** True for the fix of such a write (FIX-265). */
export const isValueGlobalsFix = (fix: string | undefined): boolean => fix?.startsWith(VALUE_GLOBALS_FIX_START) === true;

/** The effects of a write a value's script may make (FIX-265): a record's, a query's, a drop's, a property's, a preference's, an update set's, an attachment's, a job run's, a flow's. */
const WRITE_EFFECTS: ReadonlySet<string> = new Set([
  "WRITE-DML",
  "WRITE-BULK",
  "WRITE-SCHEMA",
  "WRITE-PROPERTY",
  "WRITE-PREFERENCE",
  "WRITE-UPDATESET",
  "WRITE-UPDATESET-ADD",
  "EXEC-ASYNC-JOB",
  "SIDE-ATTACHMENT",
  "SIDE-FLOW",
]);

const writeNames = new Map<string, boolean>();
/** A name of a write method or a writing global, or one that runs code from a string, which may write anything (FIX-265). */
const isWriteName = (name: string): boolean => {
  let known = writeNames.get(name);
  if (known === undefined) {
    known =
      methodsNamed(name).some((entry) => entry.dml || WRITE_EFFECTS.has(entry.rule ?? "")) ||
      lookupGlobal(name).some((entry) => WRITE_EFFECTS.has(entry.rule ?? "")) ||
      runsCode(name);
    writeNames.set(name, known);
  }
  return known;
};

/**
 * True when a value's script may write (FIX-265), as the analyzer reads its names whatever they
 * stand for: it names a write method or a writing global anywhere (as a variable, a member or a
 * key, by a string too), or calls a member by a name computed at run time.
 */
function mayWrite(program: AnyNode): boolean {
  const stack: AnyNode[] = [program];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === "Identifier" && isWriteName(node.name)) return true;
    if (node.type === "MemberExpression" && node.computed) {
      const key = node.property;
      if (key.type === "Literal" && typeof key.value === "string" && isWriteName(key.value)) return true;
    }
    if (node.type === "Property" && node.key.type === "Literal" && typeof node.key.value === "string" && isWriteName(node.key.value)) return true;
    const callee = node.type === "CallExpression" ? node.callee : node.type === "TaggedTemplateExpression" ? node.tag : undefined;
    let at = callee;
    while (at && (at.type === "ChainExpression" || at.type === "ParenthesizedExpression")) at = at.expression;
    if (at?.type === "MemberExpression" && at.computed && at.property.type !== "Literal") return true;
    for (const child of childrenOf(node)) stack.push(child.node);
  }
  return false;
}

/** The parser's error for a script nested deeper than the stack allows (acorn's `catchStackOverflow`): no syntax error. */
const STACK_SPACE = /^Not enough stack space to parse input\b/;

const SHOWN = 80;

/** A script as a message shows it: on one line, at most {@link SHOWN} characters. */
const shown = (body: string): string => {
  const flat = body.replace(/\s+/g, " ").trim();
  return `\`javascript:${flat.length > SHOWN ? `${flat.slice(0, SHOWN - 1)}…` : flat}\``;
};

/** A line's excerpt (a finding's snippet, secrets masked) in a message, cut as `shown` cuts a script (FIX-265). */
const excerpt = (snippet: string): string => {
  const flat = snippet.replace(/\s+/g, " ").trim();
  return `\`${flat.length > SHOWN ? `${flat.slice(0, SHOWN - 1)}…` : flat}\``;
};

const errorMessage = (error: unknown): string => {
  try {
    return error instanceof Error ? `${error.name}: ${error.message.replace(/ \(\d+:\d+\)$/, "")}` : String(error);
  } catch {
    return "unknown error";
  }
};

const PARSE: Options = {
  ecmaVersion: PARSE_ECMA_VERSION,
  sourceType: "script",
  locations: true,
  allowReturnOutsideFunction: true,
  allowHashBang: false,
  allowAwaitOutsideFunction: false,
  allowImportExportEverywhere: false,
  allowSuperOutsideMethod: false,
};

/**
 * The text of the script around its `javascript:` values, whose names count as each value's
 * script's own strings: the script's text with every string that holds a `javascript:` left out
 * (`spans`: such a string's place in the text, and the texts it may give), and the text such a
 * string gives before its first `javascript:`. A value's script is judged by its own positions,
 * not again as a string of the script.
 */
export function aroundText(text: string, spans: ReadonlyArray<{ start: number; end: number; texts: readonly string[] }>): string {
  const out: string[] = [];
  let at = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.start > at) out.push(text.slice(at, span.start), " ");
    at = Math.max(at, span.end);
    for (const value of span.texts) {
      const first = keywordMatches(value)[0];
      out.push(" ", first ? value.slice(0, first.start) : value, " ");
    }
  }
  out.push(text.slice(at));
  return out.join("");
}

export interface QueryBodyOptions {
  /** The text of the script around the strings (see {@link aroundText}): its names count as each value's script's own strings. */
  script?: string;
  /** The words the whole script spells (`api.ts` `textWords`, `programWords`): each value's script names them too (FIX-111's GlideUser, FIX-063's classes). */
  words?: ReadonlySet<string>;
  /** The `--file` texts by parameter (FIX-064). */
  files?: Readonly<Record<string, string>>;
  /** The script runs in a story frame: WRITE-UNRESOLVED-TABLE is a row of the never list there (B-036); outside one it holds. */
  frame?: boolean;
  /** The run is `--raw`'s: no wrapper's `before()` reads the sys_ids a value's script holds (FIX-273), which the never list then refuses. */
  raw?: boolean;
  /** The confidence of every finding: `medium` on the text scan, which cannot see the text around a string. */
  confidence?: Confidence;
  /** The run's knowledge: the instance's table hierarchy, for the MFA row's tables (FIX-287). */
  knowledge?: AnalyzerKnowledge;
  /**
   * What the script around the values lets the never rule trust (never.ts `NeverFieldsSink.dataTrust`,
   * the text scan's own): a value's script trusts a data function, `JSON.parse` or a record's type
   * only where that script does (FIX-110). Absent, nothing is trusted.
   */
  trust?: () => DataTrust;
  /**
   * FIX-208: the line of the script's first string literal that holds a line continuation ({@link holdsLineContinuation}):
   * every value's script the never list reads is then refused (rules/hidden.ts `lineContinuationFinding`).
   */
  continued?: number;
}

/**
 * FIX-208, the lead's call of 01:10, 2026-12-17: whether a string literal as written (`raw`) holds a line continuation, a
 * backslash before a line break, whose line break the instance's engine may keep in the value where the analyzer drops it.
 */
export function holdsLineContinuation(raw: string): boolean {
  for (let i = raw.indexOf("\\"); i !== -1 && i < raw.length - 1; i = raw.indexOf("\\", i + 2)) {
    const next = raw.charCodeAt(i + 1);
    if (next === 0x0a || next === 0x0d || next === 0x2028 || next === 0x2029) return true;
  }
  return false;
}

/** Where a string stands in the script. */
export interface QuerySite extends Position {
  snippet: string;
}

/**
 * What the never list found in one script: its findings (positions in the script's own text) and
 * literal write targets, or why it could not read it (`failed`: not a syntax error, a failure of
 * the parser or of the walk, refused wherever the script stands).
 */
type Judged = (
  | {
      findings: Finding[];
      targets?: WriteTargets;
      /** FIX-265: the script may write; it may change the global object, first where `changesAt` says (its own line). */
      writes: boolean;
      changesGlobals: boolean;
      changesAt?: Position & { snippet: string };
    }
  | { unread: string; failed: boolean }
) & {
  /** FIX-208: META-HIDDEN-CHAR's finding for the script (`valueScriptFinding`), at its own line 1. */
  hidden?: Finding;
};

export interface QueryBodyJudge {
  /** The never list's findings for the scripts of one string at `site`; undefined bodies: more values than B-018 judges. */
  judge(bodies: readonly QueryBody[] | undefined, site: QuerySite): Finding[];
  /** The refusal of a `javascript:` whose script the text scan cannot read (`what`: the text it shows). */
  unread(site: QuerySite, what: string): Finding;
  /** The refusal of a string whose parts B-018 stopped following (`what`: where it stopped, a sentence's start). */
  unfollowed(site: QuerySite, what: string): Finding;
  /** The literal write targets of the scripts judged so far. */
  readonly targets: WriteTargets | undefined;
}

export function queryBodyJudge(options: QueryBodyOptions = {}): QueryBodyJudge {
  const judged = new Map<string, Judged>();
  let text = 0;
  const sink: TargetsSink = {};
  /** What the script around the values lets the never rule trust: nothing where no walk read it. */
  const trust = (): DataTrust => (options.trust ?? (() => NO_DATA_TRUST))();
  /**
   * FIX-265: the values' scripts judged so far that may change the global object (the line of their
   * string, and their first change's excerpt), and those that may write (the line of their string),
   * by their text. Each holds another, whichever comes first, as the instance runs them when it runs
   * their queries, in an order the analyzer does not follow; a script judged again (another string,
   * another site) is no other script.
   */
  const changing = new Map<string, { line: number; excerpt: string }>();
  const writing = new Map<string, number>();
  const another = <T>(scripts: ReadonlyMap<string, T>, body: string): T | undefined => {
    for (const [text, value] of scripts) if (text !== body) return value;
    return undefined;
  };
  /**
   * The refusal of a write in a value's script where the script, or another value's script of it,
   * may have changed the global object (FIX-265): FIX-159's write on a table the analyzer cannot
   * resolve, held whatever the flags, and the frame's row in a story frame. `where` names the change.
   */
  const globalsHold = (message: string, where: string): Finding => ({
    rule: UNRESOLVED_TABLE_RULE,
    action: "block",
    resolve: options.frame ? "approve" : "none",
    line: 1,
    column: 0,
    snippet: "",
    message,
    fix: options.frame ? NEVER_FIX : valueGlobalsFix(where),
    ...(options.frame ? { unlock: `--allow ${UNRESOLVED_TABLE_RULE}` } : {}),
  });

  /** FIX-208: META-HIDDEN-CHAR over the script, parsed (from `createSource(body).text`) or, without `program`, as the text scan reads it. */
  const hiddenOf = (body: string, program?: ReturnType<typeof acornParse>, comments: Comment[] = []): Pick<Judged, "hidden"> => {
    const finding = valueScriptFinding(body, program ? { program, comments } : undefined);
    return finding ? { hidden: finding } : {};
  };

  const read = (body: string): Judged => {
    // The script as the analyzer reads a script's text (a leading U+FEFF and CRLF normalized), so that the positions
    // of its program are those META-HIDDEN-CHAR reads (FIX-208).
    const source = createSource(body);
    let program;
    const comments: Comment[] = [];
    try {
      program = acornParse(source.text, { ...PARSE, onComment: comments });
      if (options.words) countAround(program, options.words);
    } catch (error) {
      // A syntax error is text the instance's engine may still read (Rhino's syntax is not
      // ES2022's); any other error, as a stack overflow on deep nesting, which the parser reports
      // as a syntax error of its own, is the never list's failure (review round 1).
      if (error instanceof SyntaxError && !STACK_SPACE.test(error.message))
        return { unread: `it does not parse (${errorMessage(error)})`, failed: false, ...hiddenOf(body) };
      return { unread: `the parser failed on it (${errorMessage(error)})`, failed: true, ...hiddenOf(body) };
    }
    const hidden = hiddenOf(body, program, comments);
    try {
      const own: TargetsSink = {};
      const rules = [
        // No wrapper's function is around the value's script: its top-level names are the global object's, as with --raw.
        // The never rule leaves in `own` the fields it counts as set, which targetsRule, after it, reads (FIX-062).
        neverRule(
          {
            ...(options.files ? { files: options.files } : {}),
            ...(options.script !== undefined ? { around: options.script } : {}),
            ...(options.knowledge ? { knowledge: options.knowledge } : {}),
            raw: true,
            // It runs inside the run, after the wrapper's before() when there is one (FIX-273).
            before: options.raw !== true,
            trust,
          },
          own,
        ),
        targetsRule(own, options.knowledge),
        // A write or a drop on a table the value's script computes is FIX-159's, refused whatever the flags: `--allow
        // EXEC-QUERY-SCRIPT` lifts B-018's finding only (FIX-154). With no wrapper around it, no `A4S.params` names one.
        ...unresolvedTableRules({ raw: true, ...(options.frame ? { frame: true } : {}) }),
        // A form of the class in it, and its text, the script's around it and the --file texts, naming a target (FIX-152).
        unmodeledRule({
          raw: true,
          ...(options.files ? { files: options.files } : {}),
          ...(options.script !== undefined ? { around: options.script } : {}),
        }),
      ];
      const findings = walk(program, rules, { source, raw: true }).findings.filter((f) => f.never === true || f.rule === UNRESOLVED_TABLE_RULE);
      // FIX-265: what the script may write, and whether it may itself change the global object, which another such script reads.
      const valueTrust = own.dataTrust?.() ?? NO_DATA_TRUST;
      const changesGlobals = trust().globals && !valueTrust.globals;
      const facts = { writes: mayWrite(program), changesGlobals, ...(changesGlobals && valueTrust.globalsAt ? { changesAt: valueTrust.globalsAt } : {}) };
      return own.targets ? { findings, targets: own.targets, ...facts, ...hidden } : { findings, ...facts, ...hidden };
    } catch (error) {
      return { unread: `the never list failed on it (${errorMessage(error)}; a bug in ai-4-snow)`, failed: true, ...hidden };
    }
  };

  const refusal = (site: QuerySite, message: string, fix = QUERY_BODY_FIX): Finding => ({
    rule: ANALYZER_INTERNAL,
    action: "block",
    resolve: "none",
    line: site.line,
    column: site.column,
    snippet: site.snippet,
    message,
    fix,
    ...(options.confidence ? { confidence: options.confidence } : {}),
  });

  return {
    judge(bodies, site) {
      if (bodies === undefined) {
        return [
          refusal(
            site,
            `A string holds more than ${MAX_QUERY_SCRIPTS} javascript: values, so the never list does not read the scripts the instance runs when a query runs them, and no flag sends the script.`,
          ),
        ];
      }
      const out: Finding[] = [];
      // Certain, whatever the never list makes of the script: the string's place in the script.
      const atSite = (hidden: Finding): Finding => ({ ...hidden, line: site.line, column: site.column, snippet: site.snippet });
      for (const { body, runs, open, unparsed } of bodies) {
        if (body.trim() === "" || queryScriptVerdict(body).ok) {
          // The never list does not read it. FIX-208: a blank script may still hold a U+FEFF, which META-HIDDEN-CHAR
          // refuses as in any script; an allow-listed call holds no hidden character (encoded-query.ts), and a line
          // break kept inside one makes the same call, a call that fails, or a call by the tail of its name.
          const { hidden } = hiddenOf(body);
          if (hidden) out.push(atSite(hidden));
          continue;
        }
        // FIX-208: the engine may keep a string's line continuation as a line break the analyzer drops.
        if (options.continued !== undefined && runs) out.push(atSite(lineContinuationFinding(options.continued)));
        let result = judged.get(body);
        if (!result) {
          if (judged.size >= MAX_QUERY_BODIES || text + body.length > MAX_QUERY_BODY_TEXT) {
            out.push(
              refusal(
                site,
                `The script holds more javascript: values in strings than the never list reads (${MAX_QUERY_BODIES} scripts of ${MAX_QUERY_BODY_TEXT} characters in all), ` +
                  `so it cannot tell what ${shown(body)} writes when a query runs it, and no flag sends the script.`,
              ),
            );
            break;
          }
          text += body.length;
          result = read(body);
          judged.set(body, result);
          if ("targets" in result) sink.targets = mergeTargets(sink.targets, result.targets);
        }
        if (result.hidden) out.push(atSite(result.hidden));
        if ("unread" in result) {
          // Text that does not parse runs nothing where B-018's model runs no script (mid-value),
          // and text built at run time may complete an open one; a failure is refused anywhere.
          if (unparsed && (result.failed || (runs && !open))) {
            out.push(
              refusal(
                site,
                `The script of ${shown(body)}, where the query parser reads no value (a term it cannot read, a related query, ORDERBY, or text that is no query), ` +
                  `cannot be read by the never list: ${result.unread}. If the string reaches a query, the instance may run it, so no flag sends the script.`,
                QUERY_TEXT_FIX,
              ),
            );
          } else if (result.failed || (runs && !open)) {
            out.push(
              refusal(
                site,
                `The script of the javascript: value ${shown(body)} cannot be read by the never list: ${result.unread}. ` +
                  (runs ? "The instance runs it when the query runs, so no flag sends the script." : "No flag sends the script."),
              ),
            );
          }
          continue;
        }
        const held: Finding[] = [];
        // FIX-265: where the script, or another value's script of it, may have changed the global object first, named
        // by its line. What the value's own script does to it stays its own walk's, as a script's own does (FIX-154).
        const around = trust();
        const changer = around.globals ? another(changing, body) : undefined;
        const writer = another(writing, body);
        const ownChange = result.changesAt ? excerpt(result.changesAt.snippet) : shown(body);
        if (result.writes && (!around.globals || changer)) {
          // Who changes it first, and where: the script around it (its line and excerpt), or another value's script (its string's line).
          const [who, where] = changer
            ? [
                `the javascript: value's script at line ${changer.line} (${changer.excerpt})`,
                `the javascript: value's script at line ${changer.line} changes them: ${changer.excerpt}`,
              ]
            : around.globalsAt
              ? [
                  `the script around it, at line ${around.globalsAt.line} (${excerpt(around.globalsAt.snippet)}),`,
                  `the script changes them first at line ${around.globalsAt.line}: ${excerpt(around.globalsAt.snippet)}`,
                ]
              : ["the script around it, which the analyzer did not read,", "the analyzer did not read the script around it"];
          held.push(
            globalsHold(
              `it writes, and ${who} may change the global object or a platform global before the query runs, ` +
                "so a name it reads may stand for another, and the analyzer cannot tell which table its write changes.",
              where,
            ),
          );
        } else if (result.changesGlobals && writer !== undefined) {
          held.push(
            globalsHold(
              `it may change the global object or a platform global (${ownChange}), which the javascript: value's script at line ${writer} reads before it writes, ` +
                "so the analyzer cannot tell which table that write changes.",
              `this javascript: value's script changes them: ${ownChange}`,
            ),
          );
        }
        if (result.changesGlobals && !changing.has(body)) changing.set(body, { line: site.line, excerpt: ownChange });
        if (result.writes && !writing.has(body)) writing.set(body, site.line);
        for (const f of [...result.findings, ...held]) {
          const { binding: _binding, ...finding } = f as Finding & { binding?: unknown };
          out.push({
            ...finding,
            line: site.line,
            column: site.column,
            snippet: site.snippet,
            message: `In the script of the javascript: value ${shown(body)}, which the instance runs when the query runs: ${finding.message}`,
            ...(options.confidence ? { confidence: options.confidence } : {}),
          });
        }
      }
      return out;
    },
    unread(site, what) {
      return refusal(
        site,
        `${what} is outside a string literal the text scan reads (in a comment, a regular expression, a template, an E4X literal, a literal it misread), so the never list cannot read the script it may hold, and no flag sends the script.`,
        QUERY_SCAN_FIX,
      );
    },
    unfollowed(site, what) {
      return refusal(
        site,
        `${what}, so the never list cannot read the scripts of its javascript: values whole, and no flag sends the script.`,
        QUERY_UNFOLLOWED_FIX,
      );
    },
    get targets() {
      return sink.targets;
    },
  };
}
