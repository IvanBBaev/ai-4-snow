// Pulls an instance's metadata through background scripts. Each dataset is a
// spec (table, query, fields); a generic ES5 page script returns one page of
// rows as compact arrays. Paging uses a keyset on sys_id (ORDERBYsys_id^sys_id>last),
// so rows added or removed during the scan never shift a page: no row is repeated.
// Each page goes to a PageTarget as soon as it is checked (discover streams it to the
// staging files, see staging.ts), so memory stays bounded by one page. Every answer is
// shape-checked, and paging is bounded by the table's row count and a check that each
// page starts after the previous one. Only metadata is read: no business records.
// Provisional (verify: PF-c-37): the platform's keyset behaviour (sys_id order and ">" on it).
// Script bodies are not read (which code is fetched awaits the iteration-1
// decision panel, OD-17): code datasets hold metadata. Conditions, qualifiers and endpoints are
// stored whole, with secret-like values masked before storage (OD-17; the rules of src/mask/,
// B-250); no dataset reads a password2 or other encrypted field.
// The first page also reports the query's row count and latest sys_updated_on, the watermark
// an incremental refresh reads the changed rows from (`since`, B-802; incremental.ts).

import { gunzipSync } from "node:zlib";
import { maskColumn, maskLogLine, type MaskContext, type MaskRule } from "../mask/index.js";
import type { ExecResult, FailureDetail, FailureKind, ScriptExecutor } from "../runner.js";
import { attributionTrailer, freshAttribution, type Attribution, type LiveIdentity, type Precondition } from "../protocol.js";

export interface DatasetSpec {
  /** Output file name (without extension). */
  file: string;
  table: string;
  query: string;
  fields: string[];
  pageSize: number;
  /** A missing table or failing dataset only warns instead of failing the run. */
  optional?: boolean;
  /**
   * What each field holds, which says how it is masked as its row arrives, before anything is stored
   * (OD-17, B-240): see ColumnRule. Every field declares one; one that does not is masked as free text.
   */
  kinds: Readonly<Record<string, ColumnRule>>;
  /**
   * Domain separation (B-611, B-340): the dataset's records exist per domain, so a field is read
   * only where the table has it (isValidField). `session`, the default: a plain query(), which
   * sees the session's domains and global, with the row count and watermark on the first page.
   * `all` (`discover --all-domains --reason`, a recorded opt-in): queryNoDomain() where the
   * platform has it, every domain, and no row count, since a count would see the session's
   * domains only.
   */
  domains?: DomainScope;
  /**
   * `domains: "session"` and the SESSION_ONLY datasets: the discovering session's domain (B-340). Not posted; it is in the spec
   * hash, so rows a session of another domain read are never merged into or resumed with this
   * one's: an incremental refresh re-reads the dataset in full, and a resume starts over.
   */
  sessionDomain?: string;
  /**
   * Incremental refresh (B-802): read only the rows with sys_updated_on at or after this UTC
   * value (`YYYY-MM-DD HH:MM:SS`); the first page still counts the rows of the whole query.
   */
  since?: string;
}

/** Which domains a discover reads on a domain-separated instance (OD-31 Q4, B-340). */
export type DomainScope = "session" | "all";

/** A UTC date-time as the platform stores it (`YYYY-MM-DD HH:MM:SS`). */
export const GLIDE_DATE_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/**
 * What a column holds, and so how it is stored: whole, with secret-like values masked (OD-17, src/mask/, B-250).
 * "id", "name", "flag", "number", "date": no free text; only a credential by its own shape is masked (B-240);
 * "text": free text (a UI action condition, a join clause), the literal after a secret-named
 * identifier and credentials masked; "query": an encoded query (a condition or qualifier), each
 * masked value ending at its term's `^`; "url": an endpoint, keeping scheme, host, port and path,
 * without user info, query values and fragment, its secret path segments masked (OD-21 P9);
 * "trigger": a flow trigger's inputs reduced to their table and masked condition
 * (triggerTarget), as compact JSON; "omit": never stored (a domain's name off `synthetic` and
 * `internal`, B-340).
 */
export type ColumnRule = MaskRule | "trigger" | "omit";

// Rows per page: one page is the unit of memory (it is parsed, checked and streamed out whole).
const PAGE = 10_000;
/** Rows a table may grow by during paging before the page guard stops it. */
const GROWTH_ALLOWANCE = 1.1;
/** Page guard when the first page carries no row count. */
export const MAX_PAGES_UNCOUNTED = 400;

export const DATASETS: DatasetSpec[] = [
  {
    file: "scopes",
    table: "sys_scope",
    query: "",
    fields: ["sys_id", "scope", "name", "version", "vendor", "sys_class_name", "js_level", "active"],
    pageSize: PAGE,
    kinds: { sys_id: "id", scope: "name", name: "name", version: "name", vendor: "name", sys_class_name: "name", js_level: "name", active: "flag" },
  },
  {
    file: "tables",
    table: "sys_db_object",
    query: "",
    fields: ["sys_id", "name", "label", "super_class", "sys_scope", "is_extendable"],
    pageSize: PAGE,
    kinds: { sys_id: "id", name: "name", label: "name", super_class: "id", sys_scope: "id", is_extendable: "flag" },
  },
  {
    file: "fields",
    table: "sys_dictionary",
    query: "internal_type!=collection^nameISNOTEMPTY^elementISNOTEMPTY",
    fields: [
      "name",
      "element",
      "column_label",
      "internal_type",
      "reference",
      "max_length",
      "mandatory",
      "read_only",
      "active",
      "display",
      "sys_scope",
      "dependent_on_field",
      "use_reference_qualifier",
      "reference_qual",
      "reference_qual_condition",
      "dynamic_ref_qual",
      "sys_id",
    ],
    pageSize: PAGE,
    kinds: {
      name: "name",
      element: "name",
      column_label: "name",
      internal_type: "name",
      reference: "name",
      max_length: "number",
      mandatory: "flag",
      read_only: "flag",
      active: "flag",
      display: "flag",
      sys_scope: "id",
      dependent_on_field: "name",
      use_reference_qualifier: "name",
      reference_qual: "query",
      reference_qual_condition: "query",
      dynamic_ref_qual: "name",
      sys_id: "id",
    },
  },
  {
    // Dictionary overrides (DESIGN-REVIEW C6): `name` is the table the override applies on,
    // `base_table` the table that defines the field. Each attribute is a *_override flag and
    // its value. Provisional field names (verify: PF-c-3).
    file: "overrides",
    table: "sys_dictionary_override",
    query: "",
    fields: [
      "name",
      "element",
      "base_table",
      "default_value_override",
      "default_value",
      "mandatory_override",
      "mandatory",
      "read_only_override",
      "read_only",
      "reference_qual_override",
      "reference_qual",
      "sys_id",
    ],
    pageSize: PAGE,
    optional: true,
    kinds: {
      name: "name",
      element: "name",
      base_table: "name",
      default_value_override: "flag",
      default_value: "text",
      mandatory_override: "flag",
      mandatory: "flag",
      read_only_override: "flag",
      read_only: "flag",
      reference_qual_override: "flag",
      reference_qual: "query",
      sys_id: "id",
    },
  },
  {
    file: "choices",
    table: "sys_choice",
    query: "inactive=false^language=en",
    fields: ["name", "element", "value", "label", "sequence", "sys_id"],
    pageSize: PAGE,
    kinds: { name: "name", element: "name", value: "name", label: "name", sequence: "number", sys_id: "id" },
  },
  {
    file: "script_includes",
    table: "sys_script_include",
    query: "",
    fields: ["sys_id", "api_name", "active", "client_callable", "access", "sys_scope", "name", "sys_updated_on"],
    pageSize: PAGE,
    kinds: { sys_id: "id", api_name: "name", active: "flag", client_callable: "flag", access: "name", sys_scope: "id", name: "name", sys_updated_on: "date" },
  },
  {
    file: "business_rules",
    table: "sys_script",
    query: "",
    fields: [
      "sys_id",
      "collection",
      "name",
      "when",
      "order",
      "active",
      "action_insert",
      "action_update",
      "action_delete",
      "action_query",
      "sys_scope",
      "advanced",
      "filter_condition",
      "sys_updated_on",
    ],
    pageSize: PAGE,
    kinds: {
      sys_id: "id",
      collection: "name",
      name: "name",
      when: "name",
      order: "number",
      active: "flag",
      action_insert: "flag",
      action_update: "flag",
      action_delete: "flag",
      action_query: "flag",
      sys_scope: "id",
      advanced: "flag",
      filter_condition: "query",
      sys_updated_on: "date",
    },
  },
  {
    file: "client_scripts",
    table: "sys_script_client",
    query: "",
    fields: ["sys_id", "table", "name", "type", "field_name", "ui_type", "active", "sys_scope", "isolate_script", "sys_updated_on"],
    pageSize: PAGE,
    kinds: {
      sys_id: "id",
      table: "name",
      name: "name",
      type: "name",
      field_name: "name",
      ui_type: "name",
      active: "flag",
      sys_scope: "id",
      isolate_script: "flag",
      sys_updated_on: "date",
    },
  },
  {
    file: "ui_actions",
    table: "sys_ui_action",
    query: "",
    fields: [
      "sys_id",
      "table",
      "name",
      "action_name",
      "active",
      "client",
      "form_button",
      "list_button",
      "sys_scope",
      "form_link",
      "condition",
      "sys_updated_on",
    ],
    pageSize: PAGE,
    kinds: {
      sys_id: "id",
      table: "name",
      name: "name",
      action_name: "name",
      active: "flag",
      client: "flag",
      form_button: "flag",
      list_button: "flag",
      sys_scope: "id",
      form_link: "flag",
      condition: "text",
      sys_updated_on: "date",
    },
  },
  {
    file: "rest_apis",
    table: "sys_ws_definition",
    query: "",
    fields: ["sys_id", "name", "base_uri", "active", "sys_scope"],
    pageSize: PAGE,
    optional: true,
    kinds: { sys_id: "id", name: "name", base_uri: "name", active: "flag", sys_scope: "id" },
  },
  {
    file: "flows",
    table: "sys_hub_flow",
    query: "",
    fields: ["sys_id", "name", "type", "status", "active", "sys_scope", "run_as", "sys_updated_on"],
    pageSize: PAGE,
    optional: true,
    kinds: { sys_id: "id", name: "name", type: "name", status: "name", active: "flag", sys_scope: "id", run_as: "name", sys_updated_on: "date" },
  },
  {
    file: "relationships",
    table: "sys_relationship",
    query: "",
    fields: ["sys_id", "name", "basic_apply_to", "basic_query_from", "advanced", "sys_scope"],
    pageSize: PAGE,
    optional: true,
    kinds: { sys_id: "id", name: "name", basic_apply_to: "name", basic_query_from: "name", advanced: "flag", sys_scope: "id" },
  },
  {
    file: "plugins",
    table: "v_plugin",
    query: "active=active",
    fields: ["id", "name", "version"],
    pageSize: PAGE,
    optional: true,
    kinds: { id: "id", name: "name", version: "name" },
  },
  // B-606 (snapshot datasets v2, analysis/01 §3). Table and condition of a flow trigger are
  // parsed from trigger_inputs as it arrives (analysis/07 §1); nothing else of it is stored.
  {
    file: "flow_triggers",
    table: "sys_hub_trigger_instance",
    query: "",
    fields: ["sys_id", "flow", "trigger_type", "trigger_definition", "trigger_inputs"],
    pageSize: PAGE,
    optional: true,
    kinds: { sys_id: "id", flow: "id", trigger_type: "name", trigger_definition: "name", trigger_inputs: "trigger" },
  },
  {
    file: "rest_resources",
    table: "sys_ws_operation",
    query: "",
    fields: [
      "sys_id",
      "web_service_definition",
      "name",
      "http_method",
      "relative_path",
      "operation_uri",
      "requires_authentication",
      "requires_acl_authorization",
      "active",
      "sys_scope",
      "sys_updated_on",
    ],
    pageSize: PAGE,
    optional: true,
    kinds: {
      sys_id: "id",
      web_service_definition: "id",
      name: "name",
      http_method: "name",
      relative_path: "name",
      operation_uri: "name",
      requires_authentication: "flag",
      requires_acl_authorization: "flag",
      active: "flag",
      sys_scope: "id",
      sys_updated_on: "date",
    },
  },
  {
    file: "rest_messages",
    table: "sys_rest_message",
    query: "",
    fields: ["sys_id", "name", "rest_endpoint", "authentication_type", "sys_scope", "sys_updated_on"],
    pageSize: PAGE,
    optional: true,
    kinds: { sys_id: "id", name: "name", rest_endpoint: "url", authentication_type: "name", sys_scope: "id", sys_updated_on: "date" },
  },
  {
    file: "rest_functions",
    table: "sys_rest_message_fn",
    query: "",
    fields: ["sys_id", "rest_message", "function_name", "http_method", "rest_endpoint"],
    pageSize: PAGE,
    optional: true,
    kinds: { sys_id: "id", rest_message: "id", function_name: "name", http_method: "name", rest_endpoint: "url" },
  },
  {
    file: "db_views",
    table: "sys_db_view",
    query: "",
    fields: ["sys_id", "name", "label", "sys_scope"],
    pageSize: PAGE,
    optional: true,
    kinds: { sys_id: "id", name: "name", label: "name", sys_scope: "id" },
  },
  {
    file: "db_view_tables",
    table: "sys_db_view_table",
    query: "",
    fields: ["sys_id", "view", "table", "variable_prefix", "order", "where_clause", "left_join"],
    pageSize: PAGE,
    optional: true,
    kinds: { sys_id: "id", view: "id", table: "name", variable_prefix: "name", order: "number", where_clause: "text", left_join: "flag" },
  },
  // Remote table definitions (ARCH-23). The table and its `table` field are unobserved: B-139.
  // A missing table only warns.
  {
    file: "remote_tables",
    table: "sys_script_vtable",
    query: "",
    fields: ["sys_id", "table", "active", "sys_scope"],
    pageSize: PAGE,
    optional: true,
    kinds: { sys_id: "id", table: "name", active: "flag", sys_scope: "id" },
  },
  // B-636 (KNOW-S1): UI policies and their actions, data policies and their rules, and ACLs:
  // names, targets and flags only, never a condition, a script or a message (the conditions are
  // B-627's). The tables and field names are unobserved: B-140. A missing table only warns, and a
  // field the table lacks is read as empty.
  {
    file: "ui_policies",
    table: "sys_ui_policy",
    query: "",
    fields: ["sys_id", "table", "short_description", "active", "global", "on_load", "reverse_if_false", "run_scripts", "order", "sys_scope"],
    pageSize: PAGE,
    optional: true,
    kinds: {
      sys_id: "id",
      table: "name",
      short_description: "text",
      active: "flag",
      global: "flag",
      on_load: "flag",
      reverse_if_false: "flag",
      run_scripts: "flag",
      order: "number",
      sys_scope: "id",
    },
  },
  {
    // visible, mandatory and disabled are "true", "false" or "ignore" (left as they are).
    file: "ui_policy_actions",
    table: "sys_ui_policy_action",
    query: "",
    fields: ["sys_id", "ui_policy", "table", "field", "visible", "mandatory", "disabled"],
    pageSize: PAGE,
    optional: true,
    kinds: { sys_id: "id", ui_policy: "id", table: "name", field: "name", visible: "flag", mandatory: "flag", disabled: "flag" },
  },
  {
    file: "data_policies",
    table: "sys_data_policy2",
    query: "",
    fields: ["sys_id", "model_table", "short_description", "active", "enforce_ui", "sys_scope"],
    pageSize: PAGE,
    optional: true,
    kinds: { sys_id: "id", model_table: "name", short_description: "text", active: "flag", enforce_ui: "flag", sys_scope: "id" },
  },
  {
    file: "data_policy_rules",
    table: "sys_data_policy_rule",
    query: "",
    fields: ["sys_id", "sys_data_policy", "table", "field", "mandatory", "disabled"],
    pageSize: PAGE,
    optional: true,
    kinds: { sys_id: "id", sys_data_policy: "id", table: "name", field: "name", mandatory: "flag", disabled: "flag" },
  },
  {
    // `type` is a reference to sys_security_type (PF-c-29), so it may hold a sys_id.
    file: "acls",
    table: "sys_security_acl",
    query: "",
    fields: ["sys_id", "name", "operation", "type", "active", "admin_overrides", "sys_scope"],
    pageSize: PAGE,
    optional: true,
    kinds: { sys_id: "id", name: "name", operation: "name", type: "name", active: "flag", admin_overrides: "flag", sys_scope: "id" },
  },
];

/**
 * Columns the process datasets gain on a domain-separated instance (ARCH-09): the record's
 * domain, the record it overrides in a parent domain, and its domain path. The columns and
 * queryNoDomain() are unobserved: B-139.
 */
export const DOMAIN_FIELDS = ["sys_domain", "sys_overrides", "sys_domain_path"];
/** What DOMAIN_FIELDS hold (DatasetSpec.kinds). */
export const DOMAIN_KINDS: Readonly<Record<string, ColumnRule>> = { sys_domain: "id", sys_overrides: "id", sys_domain_path: "name" };
/** The datasets whose records exist per domain and carry DOMAIN_FIELDS when domain separated. */
export const DOMAIN_SCOPED = ["business_rules", "client_scripts", "ui_actions", "flows"];
/**
 * The datasets whose records may exist per domain but carry no domain columns here (B-636): read
 * with a plain query() in every reading, so only the session's domains are seen, also with
 * `--all-domains`. Their spec still names the session's domain, so an incremental refresh or a
 * resume by a session of another domain reads them in full instead of merging into the rows
 * another domain's session read.
 */
export const SESSION_ONLY = ["ui_policies", "ui_policy_actions", "data_policies", "data_policy_rules", "acls"];
/**
 * The SESSION_ONLY datasets that read DOMAIN_FIELDS too on a domain-separated instance (FIX-259): still with a plain
 * query(), so among the session's domains a UI or data policy shows its domain, and one overridden in a child domain
 * the policy it overrides, as a business rule does.
 */
export const DOMAIN_POLICIES = ["ui_policies", "data_policies"];
/**
 * The domains themselves (sys_domain), read only on a domain-separated instance, in the
 * discover's domain scope: by default only the domains the session sees. Field names
 * unobserved: B-139.
 */
export const DOMAINS_DATASET: DatasetSpec = {
  file: "domains",
  table: "sys_domain",
  query: "",
  fields: ["sys_id", "name", "parent", "type", "active"],
  kinds: { sys_id: "id", name: "name", parent: "id", type: "name", active: "flag" },
  pageSize: PAGE,
  optional: true,
  domains: "session",
};

/** How a discover reads the domains (B-340): its scope, and whether domain names are kept. */
export interface DomainReading {
  /** `session` (the default) or `all` (`discover --all-domains --reason`). */
  scope: DomainScope;
  /** Domain names are kept only on `synthetic` and `internal` (OD-31 Q4); otherwise every view shows the sys_id. */
  names: boolean;
}

/** The default reading: the session's domains, no domain names. */
export const SESSION_DOMAINS: Readonly<DomainReading> = Object.freeze({ scope: "session", names: false });

/**
 * The datasets to read from an instance: `datasets` as they are, unless domain separation is
 * active; then the DOMAIN_SCOPED datasets read the reading's domains with DOMAIN_FIELDS, the
 * SESSION_ONLY ones are tied to the session's domain (B-636), and the domains are read too
 * (B-611), their names omitted unless `names` (B-340).
 */
export function datasetsFor(
  info: Pick<InstanceInfo, "domainSeparated"> & Partial<Pick<InstanceInfo, "sessionDomain">>,
  datasets: DatasetSpec[] = DATASETS,
  reading: DomainReading = SESSION_DOMAINS,
): DatasetSpec[] {
  if (info.domainSeparated !== true) return datasets;
  const { scope } = reading;
  const session = scope === "session" ? { sessionDomain: info.sessionDomain ?? "" } : {};
  const scoped = datasets.map((spec) =>
    DOMAIN_SCOPED.includes(spec.file)
      ? { ...spec, fields: [...spec.fields, ...DOMAIN_FIELDS], kinds: { ...spec.kinds, ...DOMAIN_KINDS }, domains: scope, ...session }
      : SESSION_ONLY.includes(spec.file)
        ? {
            ...spec,
            ...(DOMAIN_POLICIES.includes(spec.file) ? { fields: [...spec.fields, ...DOMAIN_FIELDS], kinds: { ...spec.kinds, ...DOMAIN_KINDS } } : {}),
            sessionDomain: info.sessionDomain ?? "",
          }
        : spec,
  );
  if (datasets.some((spec) => spec.file === DOMAINS_DATASET.file)) return scoped;
  const domains: DatasetSpec = {
    ...DOMAINS_DATASET,
    domains: scope,
    ...session,
    ...(reading.names ? {} : { kinds: { ...DOMAINS_DATASET.kinds, name: "omit" } }),
  };
  return [...scoped, domains];
}

/** Largest trigger_inputs decompressed for parsing. */
const TRIGGER_INPUTS_MAX = 1 << 20;

/**
 * The table and condition of a flow trigger from its trigger_inputs: JSON, possibly gzipped and
 * base64-encoded, either an object or a list of `{name, value}` inputs. The condition is whole,
 * its secrets masked as an encoded query (OD-17, B-250). The field is provisional (verify: PF-c-8),
 * its stored format unobserved: B-139; anything else gives empty values.
 */
export function triggerTarget(inputs: string, context: MaskContext = {}): { table: string; condition: string } {
  const none = { table: "", condition: "" };
  let text = inputs.trim();
  if (!text) return none;
  try {
    if (text.startsWith("H4sI")) text = gunzipSync(Buffer.from(text, "base64"), { maxOutputLength: TRIGGER_INPUTS_MAX }).toString("utf8");
    const parsed: unknown = JSON.parse(text);
    const valueOf = (value: unknown): string => {
      if (typeof value === "string") return value;
      if (typeof value === "object" && value !== null && "value" in value) return valueOf((value as { value: unknown }).value);
      return "";
    };
    const input = (name: string): string => {
      if (Array.isArray(parsed)) {
        const entry: unknown = parsed.find((item: unknown) => typeof item === "object" && item !== null && (item as { name?: unknown }).name === name);
        return entry === undefined ? "" : valueOf(entry);
      }
      return typeof parsed === "object" && parsed !== null ? valueOf((parsed as Record<string, unknown>)[name]) : "";
    };
    return { table: maskColumn("name", input("table"), context), condition: maskColumn("query", input("condition"), context) };
  } catch {
    return none;
  }
}

/** One stored value under its column's kind, masked until masking it again changes nothing (maskColumn, FIX-002). */
function storedValue(rule: ColumnRule, value: string, context: MaskContext): string {
  if (rule === "omit" || value === "") return "";
  if (rule !== "trigger") return maskColumn(rule, value, context);
  const { table, condition } = triggerTarget(value, context);
  return table || condition ? JSON.stringify({ table, condition }) : "";
}

/** One page of rows, each value masked by its column's kind (a copy). `context`: the instance's host, whose URLs keep their sys_ids. */
export function redactRows(spec: DatasetSpec, rows: string[][], context: MaskContext = {}): string[][] {
  const kinds = spec.fields.map((field) => spec.kinds?.[field] ?? "text");
  return rows.map((row) => row.map((value, index) => storedValue(kinds[index] ?? "text", value, context)));
}

/** A JSON string literal that is also valid ES5 (U+2028/2029 are line terminators there). */
const es5String = (value: string): string =>
  JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

/**
 * ES5 page script: up to `pageSize` rows after sys_id `after` (all rows from the start when
 * empty), in sys_id order, as arrays in `fields` order, with the sys_ids of the first and
 * last row. The first page also carries the table's row count and latest sys_updated_on
 * (GlideAggregate over the whole query, also with `since`), or -1 and "" when unavailable
 * (always for a dataset read in every domain): the page guard and the incremental refresh use
 * them. Only a dataset read in every domain (`domains: "all"`, the recorded opt-in of B-340)
 * calls queryNoDomain(); every other script uses a plain query().
 * With `since`, only rows updated at or after it are read. Provisional: MAX on sys_updated_on
 * is the newest value, in UTC (verify: PF-c-35, PF-c-36); the string comparison of addQuery in
 * UTC is unobserved: B-139 (fact-script page-since).
 */
export function pageScript(spec: DatasetSpec, after: string): string {
  const first = after === "";
  const scoped = spec.domains !== undefined;
  const all = spec.domains === "all";
  const since = spec.since !== undefined && GLIDE_DATE_TIME.test(spec.since) ? spec.since : "";
  const count =
    first && !all
      ? [
          "var count = -1, updated = '';",
          "try {",
          "  var ga = new GlideAggregate(T);",
          "  if (Q) ga.addEncodedQuery(Q);",
          "  ga.addAggregate('COUNT');",
          "  ga.query();",
          "  if (ga.next()) count = parseInt(ga.getAggregate('COUNT'), 10);",
          "} catch (e) { count = -1; }",
          "try {",
          "  var gm = new GlideAggregate(T);",
          "  if (Q) gm.addEncodedQuery(Q);",
          "  gm.addAggregate('MAX', 'sys_updated_on');",
          "  gm.setGroup(false);",
          "  gm.query();",
          "  if (gm.next()) updated = String(gm.getAggregate('MAX', 'sys_updated_on') || '');",
          "} catch (e) { updated = ''; }",
        ]
      : first
        ? ["var count = -1, updated = '';"]
        : [];
  return [
    `var T = ${es5String(spec.table)}, Q = ${es5String(spec.query)}, A = ${es5String(after)}, N = ${spec.pageSize};`,
    ...(since ? [`var S = ${es5String(since)};`] : []),
    `var F = ${JSON.stringify(spec.fields)};`,
    "var gr = new GlideRecord(T);",
    "if (!gr.isValid()) return { missing: true, rows: [] };",
    ...(scoped ? ["var V = [];", "for (var k = 0; k < F.length; k++) V.push(gr.isValidField(F[k]));"] : []),
    ...count,
    "if (Q) gr.addEncodedQuery(Q);",
    ...(since ? ["gr.addQuery('sys_updated_on', '>=', S);"] : []),
    "if (A) gr.addQuery('sys_id', '>', A);",
    "gr.orderBy('sys_id');",
    "gr.setLimit(N);",
    all ? "if (typeof gr.queryNoDomain === 'function') gr.queryNoDomain(); else gr.query();" : "gr.query();",
    "var rows = [], first = '', last = '';",
    "while (gr.next()) {",
    "  var r = [];",
    scoped
      ? "  for (var j = 0; j < F.length; j++) { var v = V[j] ? gr.getValue(F[j]) : null; r.push(v === null ? '' : String(v)); }"
      : "  for (var j = 0; j < F.length; j++) { var v = gr.getValue(F[j]); r.push(v === null ? '' : String(v)); }",
    "  rows.push(r);",
    "  last = String(gr.getUniqueValue());",
    "  if (!first) first = last;",
    "}",
    first ? "return { rows: rows, first: first, last: last, count: count, updated: updated };" : "return { rows: rows, first: first, last: last };",
  ].join("\n");
}

/**
 * ES5 instance info, read once per discover (R-11: the dictionary fingerprint is not read per
 * run). Provisional: the `instance_id` property (verify: PF-a-10). Unobserved: B-139 observes the
 * domain separation check (plugin `com.glide.domain.msp_extensions` or `com.glide.domain`
 * active, then the session's domain).
 */
export const INSTANCE_SCRIPT = [
  "var p = function (n) { return String(gs.getProperty(n, '') || ''); };",
  "var prodText = p('glide.installation.production').replace(/^\\s+|\\s+$/g, '').toLowerCase();",
  "var production = prodText === 'true' ? 'true' : prodText === 'false' ? 'false' : 'unknown';",
  "var dictCount = -1, dictUpdated = '';",
  "try {",
  "  var ga = new GlideAggregate('sys_dictionary');",
  "  ga.addAggregate('COUNT');",
  "  ga.addAggregate('MAX', 'sys_updated_on');",
  "  ga.setGroup(false);",
  "  ga.query();",
  "  if (ga.next()) {",
  "    dictCount = parseInt(ga.getAggregate('COUNT'), 10);",
  "    dictUpdated = String(ga.getAggregate('MAX', 'sys_updated_on') || '');",
  "  }",
  "} catch (e) { dictCount = -1; dictUpdated = ''; }",
  "if (isNaN(dictCount)) dictCount = -1;",
  "var ds = null, domain = '';",
  "try {",
  "  var plugins = typeof pm !== 'undefined' && pm ? pm : new GlidePluginManager();",
  "  ds = String(plugins.isActive('com.glide.domain.msp_extensions')) === 'true' || String(plugins.isActive('com.glide.domain')) === 'true';",
  "} catch (e) { ds = null; }",
  "if (ds) { try { domain = String(gs.getSession().getCurrentDomainID() || ''); } catch (e) { domain = ''; } }",
  "var clock = '';",
  "try { clock = String(new GlideDateTime().getValue() || ''); } catch (e) { clock = ''; }",
  "return {",
  "  production: production,",
  "  instanceName: p('instance_name'),",
  "  instanceId: p('instance_id'),",
  "  build: p('glide.buildtag'),",
  "  war: p('glide.war'),",
  "  timeZone: p('glide.sys.default.tz'),",
  "  dateFormat: p('glide.sys.date_format'),",
  "  timeFormat: p('glide.sys.time_format'),",
  "  dictCount: dictCount,",
  "  dictUpdated: dictUpdated,",
  "  domainSeparated: ds,",
  "  sessionDomain: domain,",
  "  clock: clock",
  "};",
].join("\n");

export interface InstanceInfo {
  instanceName: string;
  /** The instance's sys_id (property instance_id; provisional, verify: PF-a-10); "" when unset. */
  instanceId: string;
  build: string;
  war: string;
  timeZone: string;
  dateFormat: string;
  timeFormat: string;
  /** sys_dictionary rows at discover time; -1 when they could not be counted. */
  dictCount: number;
  /** Latest sys_updated_on in sys_dictionary; "" when unknown. */
  dictUpdated: string;
  /** Domain separation is active; null when the check failed (detection unobserved: B-139). */
  domainSeparated: boolean | null;
  /** The discovering session's domain sys_id when domain separated, else "". */
  sessionDomain: string;
  /** The instance's clock when the discover began, `YYYY-MM-DD HH:MM:SS` UTC; "" when it could not be read (B-330). */
  clock: string;
}

export interface Extracted {
  info: InstanceInfo;
  datasets: Record<string, string[][]>;
  warnings: string[];
  /** The domain names were read and kept (B-340): the reading's `names`. */
  domainNames?: boolean;
}

export class ExtractError extends Error {}

/**
 * The wrapper's check refused a script of the discover before its first line (FIX-319): a decision about the whole
 * discover, never a dataset's own failure, so it ends every mode at that script.
 */
export class CheckRefused extends ExtractError {
  constructor(
    readonly precondition: Precondition,
    /** The identity the refused answer reported, which the class record keeps with the production flag (FIX-263). */
    readonly live?: LiveIdentity,
  ) {
    super(precondition.message);
  }
}

/** The instance says it is production (B-268): no discover mode or capabilities probe reads another page. `page`: the one it refused; none for the info script. */
export class ProductionRefused extends CheckRefused {
  constructor(live?: LiveIdentity, page?: string) {
    const read = page === undefined ? "Nothing was read beyond that property" : stoppedAt(page);
    const message =
      `The instance says it is production (glide.installation.production is true). No flag unlocks this. ${read}; ` +
      "the CLI never sets it: the person sets it to false in the instance UI.";
    super({ kind: "production", message }, live);
  }
}

const stoppedAt = (page: string): string => `The discover stopped at ${page}: nothing more was read and nothing was published`;

/**
 * The refusal of `run` by the wrapper's check, or undefined when it was not refused so. By the class of the refusal, so
 * a kind added later ends a discover too; `schema` alone is about the script's own names.
 */
function checkRefusal(run: ExecResult, page?: string): CheckRefused | undefined {
  const { precondition } = run;
  if (run.ok || precondition === undefined || precondition.kind === "schema") return undefined;
  if (precondition.kind === "production") return new ProductionRefused(run.live, page);
  const message = `${precondition.message} ${page === undefined ? "Nothing was read and nothing was published" : stoppedAt(page)}.`;
  return new CheckRefused({ ...precondition, message }, run.live);
}

/**
 * A script of the discover that was not answered as a script (FIX-323): the session is gone, or the instance or a gateway
 * answered in its place. That says nothing of the script's table, so it ends every mode at that script, resumable.
 */
export class ScriptUnanswered extends ExtractError {
  constructor(
    readonly failure: FailureKind,
    /** The answer, whose reason and hint the discover gives. */
    readonly detail: FailureDetail & Pick<ExecResult, "message">,
    page?: string,
  ) {
    super(`${detail.message ?? failure}. ${page === undefined ? "Nothing was read and nothing was published" : stoppedAt(page)}.`);
  }
}

/** The failures that are of the script itself, or of its table: a `precondition` is one only with `schema` (checkRefusal). */
const OWN_FAILURES: readonly (FailureKind | undefined)[] = ["script", "precondition", undefined];

/**
 * The failure of `run` when it was not answered as a script, or undefined: a CSRF rejection, a sign-in page, an answer
 * with no script page, and any kind added later. A complete script page that proves no outcome (a script that the
 * platform cut) is the script's own failure: the runner cancels, and so sets `cancel`, only where no such page came back.
 */
function unanswered(run: ExecResult): FailureKind | undefined {
  if (run.ok || OWN_FAILURES.includes(run.failure) || (run.failure === "unknown" && run.cancel === undefined)) return undefined;
  return run.failure;
}

/** Why a script failed. The platform's error line and a script error are instance output: masked as log lines, since a skipped dataset keeps its reason (B-250). */
function describe(result: Awaited<ReturnType<ScriptExecutor["exec"]>>): string {
  const output = result.error?.message ?? result.platformError;
  return output !== undefined ? maskLogLine(output).value : (result.message ?? "unknown failure");
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const INFO_KEYS = ["instanceName", "build", "war", "timeZone", "dateFormat", "timeFormat"] as const;

/**
 * The B-305 fields: each is checked when present and defaults when absent, so a property the
 * platform does not answer fails no discover (`instance_id` provisional, verify: PF-a-10).
 */
const INFO_EXTRA: { [K in Exclude<keyof InstanceInfo, (typeof INFO_KEYS)[number]>]: [(value: unknown) => boolean, InstanceInfo[K]] } = {
  instanceId: [(v) => typeof v === "string", ""],
  dictCount: [(v) => typeof v === "number" && Number.isInteger(v) && v >= -1, -1],
  dictUpdated: [(v) => typeof v === "string", ""],
  domainSeparated: [(v) => typeof v === "boolean" || v === null, null],
  sessionDomain: [(v) => typeof v === "string", ""],
  clock: [(v) => typeof v === "string", ""],
};

/** The instance info, or why its shape is wrong. */
export function checkInfo(value: unknown): InstanceInfo | string {
  if (!isRecord(value)) return `expected an object, got ${value === undefined ? "no result" : Array.isArray(value) ? "an array" : typeof value}`;
  const wrong: string[] = INFO_KEYS.filter((key) => typeof value[key] !== "string");
  if (wrong.length) return `${wrong.join(", ")} missing or not a string`;
  if (!(value.build as string).trim()) return "build is empty";
  const info: Record<string, unknown> = Object.fromEntries(INFO_KEYS.map((key) => [key, value[key]]));
  for (const [key, [valid, fallback]] of Object.entries(INFO_EXTRA) as Array<[string, [(value: unknown) => boolean, unknown]]>) {
    if (value[key] === undefined) info[key] = fallback;
    else if (valid(value[key])) info[key] = value[key];
    else wrong.push(key);
  }
  if (wrong.length) return `${wrong.join(", ")} of the wrong type`;
  return info as unknown as InstanceInfo;
}

type Page = { missing: true } | { rows: string[][]; first: string; last: string; count?: number; updated?: string } | { malformed: string };

/**
 * Shape-checks one page answer: `rows` is an array of string arrays of the dataset's arity,
 * and a page with rows names the sys_ids of its first and last row.
 */
export function checkPage(value: unknown, spec: DatasetSpec): Page {
  if (!isRecord(value)) return { malformed: `expected an object, got ${value === undefined ? "no result" : Array.isArray(value) ? "an array" : typeof value}` };
  if (value.missing === true) return { missing: true };
  const rows = value.rows;
  if (!Array.isArray(rows)) return { malformed: "rows is not an array" };
  for (let i = 0; i < rows.length; i++) {
    const row: unknown = rows[i];
    if (!Array.isArray(row) || row.length !== spec.fields.length || !row.every((cell) => typeof cell === "string")) {
      return { malformed: `row ${i + 1} is not ${spec.fields.length} strings` };
    }
  }
  const { first, last } = value;
  if (rows.length > 0 && (typeof first !== "string" || typeof last !== "string" || !first || !last)) return { malformed: "first or last sys_id missing" };
  const page = { rows: rows as string[][], first: typeof first === "string" ? first : "", last: typeof last === "string" ? last : "" };
  const count = value.count;
  const updated = value.updated;
  return {
    ...page,
    ...(typeof count === "number" && Number.isInteger(count) && count >= 0 ? { count } : {}),
    ...(typeof updated === "string" && GLIDE_DATE_TIME.test(updated) ? { updated } : {}),
  };
}

/** Pages allowed for a table of `count` rows: the count plus growth, and the closing short page. */
export function pageLimit(count: number | undefined, pageSize: number): number {
  return count === undefined ? MAX_PAGES_UNCOUNTED : Math.floor((count * GROWTH_ALLOWANCE) / pageSize) + 1;
}

/** Where a dataset's paging stands; a checkpoint records it after every page (staging.ts). */
export interface DatasetState {
  /** Pages stored so far. */
  pages: number;
  /** Rows stored so far. */
  rows: number;
  /** sys_id of the last stored row: the next page starts after it ("" before the first page). */
  cursor: string;
  /** The table's row count from the first page, when it had one; bounds the paging. */
  count?: number;
  /** The latest sys_updated_on of the whole query from the first page, when it had one (B-802). */
  updated?: string;
  /** Every page is stored. */
  done?: true;
  /** An optional dataset that failed: why. Its rows are dropped. */
  skipped?: string;
  /** With `skipped`: the table does not exist, so its rows are gone rather than unread (B-329). */
  missing?: true;
  /**
   * The page after the stored ones that ended the discover because no script page answered it (FIX-323). It goes with the
   * next page stored or a skip, so a resumed discover sees it only at that same page.
   */
  unanswered?: number;
  /** How the instance orders this dataset's sys_ids, fixed by the first page that only one order fits (FIX-259); absent while every page fits both. */
  order?: SysIdOrder;
}

/** Receives every checked page as soon as it arrives. */
export interface PageTarget {
  /** Where a dataset stands (resume); undefined starts it at the first page. */
  state(file: string): DatasetState | undefined;
  /** Stores one page of `file` and records `state`, the dataset's state after it. */
  page(file: string, rows: string[][], state: DatasetState): void;
  /** An optional dataset failed: drop its stored rows and record why; `missing` when its table does not exist. */
  skip(file: string, reason: string, missing?: boolean): void;
  /** No script page answered page `page` of `file`, which ends the discover: records it beside the dataset's state (FIX-323). */
  unanswered(file: string, page: number): void;
}

/** The warning for an optional dataset that was skipped. */
export const skippedWarning = (file: string, reason: string): string => `${file} skipped: ${reason}`;

/** Why a dataset without its table is skipped. */
const missingTable = (table: string): string => `table ${table} does not exist`;

/**
 * Whether a build has no database views because their read failed (FIX-323), so that nothing tells which the instance has.
 * False where they are there, and where the instance has no table of them.
 */
export function viewsUnread({ warnings, counts }: { warnings: readonly string[]; counts: Record<string, number> }): boolean {
  const views = "db_views";
  if (counts[views] !== undefined) return false;
  const gone = skippedWarning(views, missingTable("sys_db_view"));
  // A stored meta.json may hold anything here, and one that cannot tell must not cost the other knowledge rules.
  return Array.isArray(warnings) && warnings.some((warning) => String(warning).startsWith(skippedWarning(views, "")) && warning !== gone);
}

/** Why a dataset could not be read; `missing` when its table does not exist. */
interface Failure {
  reason: string;
  missing?: true;
}

/**
 * How an instance orders sys_ids (FIX-259): by code point, or without regard to letter case. Which of the two is
 * unobserved: B-139. So both are taken, and the first page that only one fits fixes it for the
 * rest of the dataset. Lower-case hex sys_ids sort alike in both; only one with capitals tells them apart.
 */
export type SysIdOrder = "code" | "caseless";
export const SYS_ID_ORDERS: readonly SysIdOrder[] = ["code", "caseless"];

/** `a` sorts after `b` in `order`; without regard to case, two sys_ids equal but for case sort by code, so the order is total. */
export function sysIdAfter(order: SysIdOrder, a: string, b: string): boolean {
  if (order === "code") return a > b;
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  return x === y ? a > b : x > y;
}

/**
 * Whether a page fits `order` (FIX-259): its first sys_id after `cursor` (keyset paging), and each of `ids` (the page's
 * sys_ids in its order: its rows', or its first and last) not before the one before it.
 */
function fits(order: SysIdOrder, first: string, ids: string[], cursor: string): { keyset: boolean; sorted: boolean } {
  return { keyset: !cursor || sysIdAfter(order, first, cursor), sorted: ids.every((id, at) => at === 0 || !sysIdAfter(order, ids[at - 1] ?? "", id)) };
}

/**
 * The attribution trailer of page `page` of a dataset (B-257): `// ai-4-snow <version> discover <id> <dataset> p<n>`.
 * Id only: the reason and the ticket go once, in the info script's trailer, so the instance's
 * execution history keeps one copy and each page stays attributed through the id (B-276).
 */
export function pageTrailer(attribution: Attribution, spec: DatasetSpec, page: number): string {
  const { reason: _reason, ticket: _ticket, ...idOnly } = attribution;
  return attributionTrailer(idOnly, spec.file, `p${page}`);
}

/** The attribution trailer of the instance info script, the discover's first posted script (B-257): `// ai-4-snow <version> discover <id> info [reason: …] [ticket: …]`. */
export function infoTrailer(attribution: Attribution): string {
  return attributionTrailer(attribution, "info");
}

async function extractDataset(
  executor: ScriptExecutor,
  spec: DatasetSpec,
  target: PageTarget,
  progress: (line: string) => void,
  attribution: Attribution,
  context: MaskContext,
): Promise<Failure | undefined> {
  let state: DatasetState = target.state(spec.file) ?? { pages: 0, rows: 0, cursor: "" };
  if (state.done) return undefined;
  let limit = state.pages === 0 ? MAX_PAGES_UNCOUNTED : pageLimit(state.count, spec.pageSize);
  for (;;) {
    const number = state.pages + 1;
    const run = await executor.exec(pageScript(spec, state.cursor), { trailer: pageTrailer(attribution, spec, number) });
    const where = `${spec.file} page ${number}`;
    const refused = checkRefusal(run, where);
    if (refused) throw refused;
    const failure = unanswered(run);
    // FIX-323: a table that the instance cannot serve must not keep it without knowledge for good. So no script page at the
    // very page that ended the interrupted discover, and only there, is an optional dataset's own failure.
    const again = failure === "unknown" && spec.optional === true && state.unanswered === number;
    if (failure !== undefined && !again) {
      if (failure === "unknown") target.unanswered(spec.file, number);
      throw new ScriptUnanswered(failure, run, where);
    }
    if (!run.ok) return { reason: describe(run) };
    const page = checkPage(run.result, spec);
    if ("missing" in page) return { reason: missingTable(spec.table), missing: true };
    if ("malformed" in page) return { reason: `page ${number} is malformed: ${page.malformed}` };
    if (state.pages === 0) limit = pageLimit(page.count, spec.pageSize);
    let order = state.order;
    if (page.rows.length > 0) {
      // Keyset paging: a page must start after the previous page's last row, so no row repeats, and be in the order the
      // dataset's sys_ids sort in: the one fixed by an earlier page, or either while every page fitted both (FIX-259).
      // Every sys_id of the page where its rows run from its first to its last, as a page script gives them, so that a
      // page shows the order wherever two of them do; else its first and last only.
      const at = spec.fields.indexOf("sys_id");
      const rowIds = at < 0 ? [] : page.rows.map((row) => row[at] ?? "");
      const ids = rowIds[0] === page.first && rowIds.at(-1) === page.last ? rowIds : [page.first, page.last];
      const checked = (order ? [order] : SYS_ID_ORDERS).map((candidate) => ({ candidate, ...fits(candidate, page.first, ids, state.cursor) }));
      const fitting = checked.filter(({ keyset, sorted }) => keyset && sorted);
      if (!checked.some(({ keyset }) => keyset)) return { reason: `page ${number} does not start after sys_id ${state.cursor}; the table ignores the keyset` };
      if (!fitting.length) return { reason: `page ${number} is not in sys_id order` };
      if (fitting.length === 1) order = fitting[0]?.candidate;
    }
    const done = page.rows.length < spec.pageSize;
    const count = state.pages === 0 ? page.count : state.count;
    const updated = state.pages === 0 ? page.updated : state.updated;
    state = {
      pages: number,
      rows: state.rows + page.rows.length,
      cursor: page.rows.length > 0 ? page.last : state.cursor,
      ...(count !== undefined ? { count } : {}),
      ...(updated !== undefined ? { updated } : {}),
      ...(done ? { done: true as const } : {}),
      ...(order ? { order } : {}),
    };
    target.page(spec.file, redactRows(spec, page.rows, context), state);
    progress(`${spec.file}: ${state.rows}`);
    if (done) return undefined;
    if (number >= limit) return { reason: `more than ${limit} pages of ${spec.pageSize} rows; the table keeps growing or ignores paging` };
  }
}

/** Runs the instance info script and checks its answer. Throws CheckRefused when the wrapper's check refused it, ScriptUnanswered when it was not answered as a script. */
export async function instanceInfo(executor: ScriptExecutor, attribution: Attribution): Promise<InstanceInfo> {
  const infoRun = await executor.exec(INSTANCE_SCRIPT, { trailer: infoTrailer(attribution) });
  const refused = checkRefusal(infoRun);
  if (refused) throw refused;
  const failure = unanswered(infoRun);
  if (failure !== undefined) throw new ScriptUnanswered(failure, infoRun);
  if (!infoRun.ok) throw new ExtractError(`instance info: ${describe(infoRun)}`);
  if (isRecord(infoRun.result) && infoRun.result.production === "true") throw new ProductionRefused(infoRun.live);
  const info = checkInfo(infoRun.result);
  if (typeof info === "string") throw new ExtractError(`instance info is malformed: ${info}`);
  return info;
}

/**
 * Pages every dataset into `target`, continuing each from the state the target reports.
 * Returns the warnings (optional datasets skipped); throws ExtractError when a required
 * dataset fails, CheckRefused when the wrapper's check refused a page of any dataset (FIX-319), and
 * ScriptUnanswered when a page of any dataset was not answered as a script (FIX-323).
 * Session failures (network, timeout, interruption) propagate as thrown.
 * Every page carries the discover's attribution (B-257). `context`: the instance's host, for the masking.
 */
export async function extractInto(
  executor: ScriptExecutor,
  target: PageTarget,
  attribution: Attribution,
  progress: (line: string) => void = () => undefined,
  datasets: DatasetSpec[] = DATASETS,
  context: MaskContext = {},
): Promise<string[]> {
  const warnings: string[] = [];
  for (const spec of datasets) {
    const skipped = target.state(spec.file)?.skipped;
    const failed = skipped !== undefined ? { reason: skipped } : await extractDataset(executor, spec, target, progress, attribution, context);
    if (failed === undefined) continue;
    if (!spec.optional) throw new ExtractError(`${spec.file}: ${failed.reason}`);
    if (skipped === undefined) target.skip(spec.file, failed.reason, failed.missing);
    warnings.push(skippedWarning(spec.file, failed.reason));
  }
  return warnings;
}

/** Extracts into memory (tests and small tools; discover streams to staging files instead). */
export async function extract(
  executor: ScriptExecutor,
  progress: (line: string) => void = () => undefined,
  datasets: DatasetSpec[] = DATASETS,
  attribution: Attribution = freshAttribution("discover"),
  reading: DomainReading = SESSION_DOMAINS,
): Promise<Extracted> {
  const info = await instanceInfo(executor, attribution);
  const rows: Record<string, string[][]> = {};
  const target: PageTarget = {
    state: () => undefined,
    page: (file, got) => {
      const list = (rows[file] ??= []);
      for (const row of got) list.push(row);
    },
    skip: (file) => {
      delete rows[file];
    },
    unanswered: () => undefined,
  };
  const warnings = await extractInto(executor, target, attribution, progress, datasetsFor(info, datasets, reading));
  return { info, datasets: rows, warnings, domainNames: reading.names };
}
