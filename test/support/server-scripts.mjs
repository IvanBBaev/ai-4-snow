// Every server-side script the CLI generates, as posted, and the ES5 parse the
// global scope's Rhino accepts (B-110). Shared by the ES5, golden and dataset
// allow-list guards.
import { parse } from "../../vendor/acorn/acorn.mjs";
import { attributionTrailer, withTrailer, wrapScript } from "../../build/protocol.js";
import { DATASETS, datasetsFor, infoTrailer, INSTANCE_SCRIPT, pageScript, pageTrailer } from "../../build/knowledge/extract.js";
import { TABLE_ACCESS_CHECK, TABLE_ACCESS_HELPERS } from "../../build/story/table-access.js";

export const GOLDEN_NONCE = "00112233445566778899aabbccddeeff";
/** The keyset cursor of the golden next-page scripts: the sys_id of the previous page's last row. */
const NEXT_CURSOR = "0123456789abcdef0123456789abcdef";
/**
 * The attribution of the golden scripts (B-257): placeholders for the version and the history id, so
 * a release or a new run changes no golden file. The CLI tests check the real values.
 */
const GOLDEN_ATTRIBUTION = { version: "<version>", command: "discover", id: "<id>" };
const RUN_TRAILER = attributionTrailer({ ...GOLDEN_ATTRIBUTION, command: "run" });

/** A small ES5 body that exercises the wrapper: a query, a branch, a return. */
export const SAMPLE_BODY = ["var gr = new GlideRecord('incident');", "gr.setLimit(1);", "gr.query();", "return gr.next() ? gr.getValue('number') : null;"].join(
  "\n",
);

/** The bodies the wrapper must stay valid around: empty, a trailing line comment, no return. */
const WRAPPER_BODIES = { sample: SAMPLE_BODY, empty: "", "trailing comment": "return 1; // done", "no return": "gs.print('x');" };

/**
 * Unwrapped discovery scripts by name, each ending with the attribution trailer a discover adds
 * (B-257): the instance info and each dataset's first and next page, then (as `page-<file>-ds`)
 * the pages that differ on a domain-separated instance (B-611, FIX-259), read in the session's domains,
 * and (as `page-<file>-ds-all`) the same pages of `discover --all-domains`, with `domains=all` in
 * their trailer (B-340), and (as `page-fields-since`) a first page of an incremental refresh (B-802). With `trailer: false`, the scripts as a discover
 * writes them, before the trailer is added: what the analyzer would judge, since a line like the
 * trailer in a script is refused (META-TRAILER-FORGED, B-020).
 */
export function discoveryScripts(datasets = DATASETS, { trailer = true } = {}) {
  const attributed = (script, line) => (trailer ? withTrailer(script, line) : script);
  const page = (spec, cursor, number, attribution = GOLDEN_ATTRIBUTION) => attributed(pageScript(spec, cursor), pageTrailer(attribution, spec, number));
  const scripts = { instance: attributed(INSTANCE_SCRIPT, infoTrailer(GOLDEN_ATTRIBUTION)) };
  for (const spec of datasets) {
    scripts[`page-${spec.file}`] = page(spec, "", 1);
    scripts[`page-${spec.file}-next`] = page(spec, NEXT_CURSOR, 2);
  }
  for (const [suffix, scope, attribution] of [
    ["ds", "session", GOLDEN_ATTRIBUTION],
    ["ds-all", "all", { ...GOLDEN_ATTRIBUTION, domains: "all" }],
  ]) {
    for (const spec of datasetsFor({ domainSeparated: true }, datasets, { scope, names: true })) {
      // A dataset only tied to the session's domain (SESSION_ONLY, B-636) posts the same script, save the UI and data
      // policies, which read the domain columns too (FIX-259); of --all-domains, only the pages that read every domain.
      const plain = datasets.find((other) => other.file === spec.file);
      if (scope === "all" ? spec.domains !== "all" : plain !== undefined && pageScript(plain, "") === pageScript(spec, "")) continue;
      scripts[`page-${spec.file}-${suffix}`] = page(spec, "", 1, attribution);
      scripts[`page-${spec.file}-${suffix}-next`] = page(spec, NEXT_CURSOR, 2, attribution);
    }
  }
  const fields = datasets.find((spec) => spec.file === "fields");
  if (fields) scripts["page-fields-since"] = page({ ...fields, since: "2026-12-01 10:00:00" }, "", 1);
  return scripts;
}

/**
 * Every generated script exactly as it is posted to sys.scripts.do (the runner wraps them; a run adds its trailer),
 * with the wrapper of a protected instance (read-only: no A4S write helpers, B-227) as well.
 */
export function postedScripts() {
  const posted = {};
  for (const [name, body] of Object.entries(WRAPPER_BODIES)) {
    posted[`wrapper (${name})`] = wrapScript(body, GOLDEN_NONCE, {}, RUN_TRAILER);
    posted[`read-only wrapper (${name})`] = wrapScript(body, GOLDEN_NONCE, {}, RUN_TRAILER, { readOnly: true });
    posted[`write-mode wrapper (${name})`] = wrapScript(body, GOLDEN_NONCE, {}, RUN_TRAILER, { write: true, targets: WRITE_TARGETS });
    posted[`frame wrapper (${name})`] = wrapScript(body, GOLDEN_NONCE, {}, RUN_TRAILER, { inFrame: true, write: true, targets: WRITE_TARGETS });
  }
  posted["wrapper (table access)"] = wrapScript(
    SAMPLE_BODY,
    GOLDEN_NONCE,
    { tableAccess: [{ table: "x_acme_story_item", needs: ["reach", "create"] }] },
    RUN_TRAILER,
    { slots: { "table-access": tableAccessSlot } },
  );
  for (const [name, body] of Object.entries(discoveryScripts())) {
    posted[name] = wrapScript(body, GOLDEN_NONCE);
    posted[`${name} (read-only)`] = wrapScript(body, GOLDEN_NONCE, {}, undefined, { readOnly: true });
  }
  return posted;
}

/** The table-access slot filled with B-968's fragment and check, as B-917 fills it. */
export const tableAccessSlot = () => ({ helpers: [...TABLE_ACCESS_HELPERS], before: [TABLE_ACCESS_CHECK] });

/** The write targets of the write-mode golden wrapper (B-034): a table with a field, and a property. */
const WRITE_TARGETS = { tables: [{ table: "incident", ops: ["update"], fields: ["short_description"] }], properties: ["x_acme.flag"] };

/**
 * The committed golden files (test/golden/*.js) by file name: the wrapper around a run, the wrapper a protected
 * instance gets (B-227), the wrapper of a write-mode run with the never list's copy and its targets (B-034) and the
 * discovery scripts; and `fragment-table-access.js`, B-968's part of a story POST's prelude, posted only inside a wrapper.
 */
export function goldenFiles() {
  const files = {
    "wrapper-v2.js": `${wrapScript(SAMPLE_BODY, GOLDEN_NONCE, {}, RUN_TRAILER)}\n`,
    "wrapper-v2-read-only.js": `${wrapScript(SAMPLE_BODY, GOLDEN_NONCE, {}, RUN_TRAILER, { readOnly: true })}\n`,
    "wrapper-v2-write.js": `${wrapScript(SAMPLE_BODY, GOLDEN_NONCE, {}, RUN_TRAILER, { write: true, targets: WRITE_TARGETS })}\n`,
    "fragment-table-access.js": `${[...TABLE_ACCESS_HELPERS, TABLE_ACCESS_CHECK].join("\n")}\n`,
  };
  for (const [name, body] of Object.entries(discoveryScripts())) files[`${name}.js`] = `${body}\n`;
  return files;
}

const ES5 = { ecmaVersion: 5, allowReserved: "never", sourceType: "script" };

/** The script's own text inside a posted page (B-279: it travels as a string of the run's literal); undefined for text that is no page. */
export function bodyOfPage(posted) {
  const literal = /,"body":("(?:[^"\\]|\\.)*")\}/.exec(posted);
  return literal ? JSON.parse(literal[1]) : undefined;
}

/** The programs of a posted page: the wrapper and, when it carries one, the script it compiles in before() as a function body. */
export function programsOf(script) {
  const body = bodyOfPage(script);
  return [parse(script, ES5), ...(body === undefined ? [] : [parse(`(function (A4S) {${body}\n})`, ES5)])];
}

/** Parses as Rhino's ES5 mode does: no ES2015+ syntax, no reserved words even as property names; a page's own script too. */
export function parseEs5(script) {
  return programsOf(script)[0];
}

/**
 * The prelude's A4S helpers (B-614) that open a table by a parameter. They run only when the
 * script itself calls A4S.table / A4S.count / A4S.assertSchema, or (missingSchema, B-613) when
 * `run` puts a schema assertion into the parameter literal: only for names the knowledge of the
 * instance does not list (B-253), never in discovery or the golden wrapper (their literals carry
 * no "schema"; the guards check it).
 */
export const TABLE_HELPERS = new Set(["table", "count", "missingSchema"]);

/** `walk` that skips the bodies of the A4S table helpers. */
export function walkOwn(node, visit) {
  walk(node, (child) => {
    if (child.type === "FunctionDeclaration" && TABLE_HELPERS.has(child.id?.name)) {
      child.__skip = true;
    }
  });
  const skipping = (n) => n && typeof n === "object" && n.__skip;
  (function go(n) {
    if (Array.isArray(n)) return n.forEach(go);
    if (!n || typeof n !== "object" || typeof n.type !== "string" || skipping(n)) return;
    visit(n);
    for (const [key, value] of Object.entries(n)) if (key !== "loc" && value && typeof value === "object") go(value);
  })(node);
}

/** Calls `visit` on every AST node below `node`. */
export function walk(node, visit) {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  if (!node || typeof node !== "object" || typeof node.type !== "string") return;
  visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (key !== "loc" && value && typeof value === "object") walk(value, visit);
  }
}
