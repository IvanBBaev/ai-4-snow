// What `check` and `run` share: the analyzer's knowledge, the judgement and how its findings are shown.
import { NOT_CHECKED, rebuildAdvice, sameHost, type ResolvedBuild } from "../flags/build.js";
import { UsageError } from "../errors.js";
import { instanceKey } from "../knowledge/identity.js";
import { knowledgeDir, readIdentity } from "../knowledge/store.js";
import {
  createSource,
  isGlobalScope,
  resolveTarget,
  SCHEMA_NAME,
  suggest,
  type AnalyzerKnowledge,
  type ScopeLookup,
  type Target,
  type Verdict,
} from "../analyzer.js";
import { NEVER_LIST } from "../never/index.js";
import type { Edit, Finding } from "../analyzer/types.js";
import { openSchema, type Schema } from "../knowledge/schema.js";
import { viewsUnread } from "../knowledge/extract.js";
import { maskLine, maskRuleText, secretSpans, secretWordsAt, type SecretSpans } from "../redact.js";
import type { PolicyFlags } from "../analyzer/policy/prerun.js";
import { DEFAULT_MAX_RESULT_KB } from "../protocol.js";
import { globalCapability } from "../knowledge/capabilities.js";
import type { Script } from "../script-input.js";
import type { FileGuardOptions } from "../local-file.js";
import { MAX_RESULT_KB } from "./options.js";
import type { Context } from "./context.js";
import { staleness } from "./knowledge.js";

/**
 * B-315: the knowledge build the analyzer's KB rules check a script against: the `--kb` build
 * or the current one of the selected instance, and only while it describes the host the profile
 * points to (B-302), so a rule never reads another instance's schema. A build the instance no
 * longer matches (clone or reset) or that cannot be read is not used: the KB rules are skipped,
 * and `warnings` gets the reason (FIX-033).
 */
export function analyzerKnowledge(
  ctx: Context,
  name: string,
  host: string,
  known: ResolvedBuild["known"],
  warnings: string[],
  access: KnowledgeAccess = {},
): SchemaKnowledge | undefined {
  // Without a usable meta.json the build is not read; resolveOnce warned of it.
  if (!known?.meta) return undefined;
  const { build } = known;
  let schema: Schema | undefined;
  let reason = "cannot be read";
  try {
    schema = openSchema(name, ctx.home, build, access);
    if (schema) {
      const identity = readIdentity(name, ctx.home, build);
      const stale = staleness(ctx, name, build, schema.meta);
      const otherHost = sameHost(schema.meta.host) !== host.toLowerCase() || (identity && identity.key !== instanceKey(host));
      if (!otherHost && !(stale && stale.reason === "identity")) {
        const unread = viewsUnread(schema.meta) ? { viewsUnread: true as const } : {};
        return { schema, build: schema.meta.buildId || build.id, ...(stale ? { stale: stale.detail } : {}), ...unread };
      }
      reason = otherHost ? "describes another host than the profile points at" : "no longer matches the instance (a clone or a reset)";
    }
  } catch {
    /* unreadable knowledge: the KB rules are skipped */
  }
  schema?.close();
  warnings.push(`knowledge build ${build.id} of instance "${name}" ${reason}: ${NOT_CHECKED}. ${rebuildAdvice(name)}`);
  return undefined;
}

/** The analyzer's knowledge with the Schema itself, to close (B-602: it may hold index.db open). */
type SchemaKnowledge = AnalyzerKnowledge & { schema: Schema };

/**
 * judgeScript with the instance's knowledge, released as soon as the verdict is in. Of a build
 * without tables.tsv (`gone`, FIX-033) every table reads as unknown. A script that reads is judged
 * without that claim. One that writes, or is sent with --write, is judged with it, so the damage
 * never lets through a write that the knowledge refuses. Of a build whose fields cannot be read
 * (`fieldsUnread`, FIX-255) no table is known to have no script field, so each write is WRITE-CODE.
 */
export function judgeWith(
  usable: SchemaKnowledge | undefined,
  { gone, fieldsUnread, write }: Pick<ResolvedBuild, "gone" | "fieldsUnread"> & { write: boolean },
  judge: (knowledge: AnalyzerKnowledge | undefined) => Verdict,
): Verdict {
  const knowledge = usable && fieldsUnread ? { ...usable, fieldsUnread } : usable;
  try {
    if (knowledge && !write && gone.includes("tables")) {
      // Assigned, not defined: judgeScript reads the schema through a Proxy, which must be free to answer its own function.
      const schema = Object.assign(Object.create(knowledge.schema) as Schema, { hasTable: (name: string) => SCHEMA_NAME.test(name) });
      const verdict = judge({ ...knowledge, schema });
      if (verdict.mode === "read") return verdict;
    }
    return judge(knowledge);
  } finally {
    knowledge?.schema.close();
  }
}

/** `persist: false`: a command that writes nothing keeps a rebuilt row index in memory. */
export type KnowledgeAccess = { persist?: boolean };

/** The environment the local-file guard resolves ai-4-snow's folders from, and the working folder (B-251). */
export function fileGuard(ctx: Context): FileGuardOptions {
  return { env: ctx.deps.env, platform: ctx.deps.platform, cwd: ctx.deps.cwd?.() ?? process.cwd() };
}

/** The policy flags from the command line (--write, --allow, --force, the protected confirmation, --reason). */
export function policyFlagsOf(ctx: Context): PolicyFlags {
  const allow = (ctx.values.allow ?? "")
    .split(",")
    .map((rule) => rule.trim())
    .filter(Boolean);
  return {
    write: Boolean(ctx.values.write),
    allow,
    force: Boolean(ctx.values.force),
    allowProtected: Boolean(ctx.values["allow-protected"]),
    ...(ctx.values["allow-heavy"] ? { allowHeavy: true } : {}),
    ...(ctx.values.reason !== undefined ? { reason: ctx.values.reason } : {}),
  };
}

/** A finding as printed: without its snippet when the script's text may not be shown. */
type ShownFinding = Omit<Finding, "snippet"> & { snippet?: string };

/**
 * Masks findings about `script` before they are printed (B-251). The snippet is script text
 * (the analyzer masks it before it cuts the window, and it is masked again here); the message,
 * fix and suggestions are the rule's own text, where only credential forms, quoted secret values
 * of the script and the words of the secret value the finding sits in are masked. An edit that
 * would copy or rewrite a secret value is dropped with the finding's other edits: masking its
 * text would leave a broken fix that still says it is safe. Unless `quoted` (a script in the
 * working folder's `.ai4snow` folder, OD-37), the finding comes without the script's text: no
 * snippet, no edits (made from it) and no suggestions (which can name its identifiers).
 */
function findingMasker(script: string, quoted: boolean): (finding: Finding) => ShownFinding {
  const source = createSource(script);
  const lines = new Map<number, { spans: SecretSpans; words: Map<number, ReadonlySet<string>> }>();
  const lineOf = (line: number): { spans: SecretSpans; words: Map<number, ReadonlySet<string>> } => {
    let known = lines.get(line);
    if (!known) lines.set(line, (known = { spans: secretSpans(source.lineText(line)), words: new Map() }));
    return known;
  };
  let values: Set<string> | undefined;
  const secretValues = (): ReadonlySet<string> => {
    if (!values) {
      values = new Set();
      for (let line = 1; line <= source.lineCount; line++) {
        const text = source.lineText(line);
        for (const [from, to] of lineOf(line).spans) values.add(text.slice(from, to));
      }
    }
    return values;
  };
  // The source an edit replaces, on every line it covers and as a whole (a value on the line
  // after its key); an edit's text is made from that source.
  const touchesSecret = (edit: Edit): boolean => {
    const start = source.offsetAt({ line: edit.line, column: edit.column });
    const end = start + edit.length;
    const last = edit.length === 0 ? edit.line : source.positionAt(end).line;
    for (let line = edit.line; line <= last; line++) {
      const lineStart = source.offsetAt({ line, column: 1 });
      const from = start - lineStart;
      const to = end - lineStart;
      if (lineOf(line).spans.some(([s, e]) => (edit.length === 0 ? s < from && from < e : s < to && from < e))) return true;
    }
    return edit.length > 0 && secretSpans(source.text.slice(start, end)).length > 0;
  };
  return (finding) => {
    const line = lineOf(finding.line);
    const words = secretWordsAt(source.lineText(finding.line), finding.column, line.spans, line.words);
    const mask = (text: string): string => maskRuleText(text, /["'`]/.test(text) ? secretValues() : NO_VALUES, words);
    const shown: ShownFinding = {
      ...finding,
      message: mask(finding.message),
      ...(finding.fix !== undefined ? { fix: mask(finding.fix) } : {}),
      ...(finding.suggestions ? { suggestions: finding.suggestions.map(mask) } : {}),
      // A table the script names (B-259), masked like the message that names it too.
      ...(finding.table !== undefined ? { table: mask(finding.table) } : {}),
    };
    if (quoted) {
      shown.snippet = maskLine(finding.snippet);
    } else {
      delete shown.snippet;
      delete shown.suggestions;
    }
    if (!quoted || finding.edits?.some(touchesSecret)) delete shown.edits;
    return shown;
  };
}

const NO_VALUES: ReadonlySet<string> = new Set();

/**
 * The `analysis` object of the output: decision, the shown findings, counts (reviews/07 §2.2),
 * and the version of the never list the script was judged against (B-019).
 * The script's own text (snippets, edits, suppression reasons) only for a script in the working
 * folder's `.ai4snow` folder (OD-37).
 */
export function analysisOutput(verdict: Verdict, target: Target, script: Script): Record<string, unknown> {
  return {
    decision: verdict.decision === "protected" ? "block" : verdict.decision,
    engine: verdict.engine,
    neverList: { version: NEVER_LIST.version },
    target: { scope: target.scope, ...verdict.target, ...(target.source !== "default" ? { source: target.source } : {}) },
    findings: verdict.findings.map(findingMasker(script.text, script.scratch)),
    omitted: verdict.omitted,
    ...(verdict.forced.length ? { forced: verdict.forced } : {}),
    ...(verdict.allowed.length ? { allowed: verdict.allowed } : {}),
    ...(verdict.refused.length ? { refused: verdict.refused } : {}),
    ...(verdict.suppressed.length
      ? { suppressed: verdict.suppressed.map(({ reason, ...s }) => ({ ...s, ...(script.scratch ? { reason: maskLine(reason) } : {}) })) }
      : {}),
    ...(verdict.knowledge ? { knowledge: verdict.knowledge } : {}),
    ...(verdict.schemaAssertions
      ? {
          asserted: Object.entries(verdict.schemaAssertions).flatMap(([table, fields]) =>
            fields.length ? fields.map((field) => `${table}.${field}`) : [table],
          ),
        }
      : {}),
  };
}

/** The scope names a refusal may suggest: letters, digits and `_`, at most 40 characters, so no free text. The name is still the instance's. */
const PLAIN_SCOPE = /^[a-z][a-z0-9_]{0,39}$/i;

/**
 * SAN-18: the scope and ES level a script is judged for (target.ts). The instance's knowledge
 * answers a scope's js_level, its capability record the global ES level; both only for the
 * host the profile points to. Refusals are usage errors (exit 64).
 */
export function judgeTarget(
  ctx: Context,
  name: string | undefined,
  host: string | undefined,
  { known, gone }: ResolvedBuild,
  access: KnowledgeAccess = {},
): Target {
  const scope = ctx.values.scope;
  const build = known?.build;
  let lookup: ScopeLookup;
  // Without scopes.tsv every scope reads as unknown, so none is looked up (FIX-033).
  if (!isGlobalScope(scope) && name && host && build && !gone.includes("scopes")) {
    let schema: Schema | undefined;
    try {
      schema = openSchema(name, ctx.home, build, access);
      if (schema && sameHost(schema.meta.host) === host.toLowerCase()) {
        const found = schema.scope(scope!);
        const stale = Boolean(staleness(ctx, name, build, schema.meta));
        // No refusal lists its message in `untrusted`, so this one holds no free text of the instance
        // (FIX-098): no build tag, and only plain names as suggestions.
        const suggestions = found
          ? []
          : suggest(
              scope!,
              schema
                .scopes()
                .filter((s) => PLAIN_SCOPE.test(s.scope))
                .map((s) => ({ name: s.scope, label: s.name })),
            );
        lookup = found
          ? { known: true, jsLevel: found.jsLevel }
          : { known: false, stale, suggestions, built: `knowledge built ${schema.meta.discoveredAt.slice(0, 10)}` };
      }
    } catch {
      lookup = undefined;
    } finally {
      schema?.close();
    }
  }
  const capability = name && host ? globalCapability(knowledgeDir(name, ctx.home), host) : undefined;
  const resolved = resolveTarget({
    ...(ctx.values.es !== undefined ? { es: ctx.values.es } : {}),
    ...(scope !== undefined ? { scope } : {}),
    lookup,
    ...(capability ? { capability } : {}),
  });
  if (!resolved.ok) throw new UsageError(resolved.message, resolved.hint?.replace("<name>", name ?? "<name>"));
  return resolved.target;
}

/** `--max-result <KB>`: the result cap in characters of JSON. */
export function maxResult(ctx: Context): number {
  const raw = ctx.values["max-result"];
  if (raw === undefined) return DEFAULT_MAX_RESULT_KB * 1024;
  const kb = Number(raw);
  if (!Number.isInteger(kb) || kb < 1 || kb > MAX_RESULT_KB) throw new UsageError(`--max-result must be a whole number of KB between 1 and ${MAX_RESULT_KB}`);
  return kb * 1024;
}
