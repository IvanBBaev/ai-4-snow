// The sink register (B-241): every place a command can leave instance data, the planted secrets that must
// reach none of them, and what finds one there. test/data-canary.test.js runs the scenarios and reads it.
//
// - PLANTS: one secret per masking family (each credential format of src/mask/masking.json, the names of
//   secrets, the sinks of Glide, connection strings, URLs), generated at run time: no committed file holds a
//   real-looking token. `formats()` of the masking data without a plant here fail the test.
// - COMMANDS, STORES and OUT_FILE: the register. A command (`kb table`, `history show`, each kb view), a store
//   of src/stores.ts or a written file without an entry fails the test. An entry with `proof` holds instance
//   data, so its scenario must show a masked value there: zero hits in an empty output prove nothing.
import { Buffer } from "node:buffer";
import { createRuntime, hashId } from "../../eval/fake-glide/index.mjs";

// --- the planted secrets ---------------------------------------------------------------------------------

function generator(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = generator(241);
const chars = (alphabet, n) => Array.from({ length: n }, () => alphabet[Math.floor(random() * alphabet.length)]).join("");
const ALNUM = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ234567";
/** A key: letters and digits, more than one of each. */
const key = (n) => `Zq7${chars(ALNUM, n - 3)}`;
const hex = (n) => chars("0123456789abcdef", n);
const digits = (n) => chars("123456789", n);
/** A vendor's prefix from its parts, so that no line here looks like a token. */
const prefix = (...parts) => parts.join("");
const plant = (family, secret, text = secret) => ({ family, secret, text });
/** A plant whose secret stands between `before` and `after`. */
const within = (family, before, secret, after = "") => plant(family, secret, `${before}${secret}${after}`);

/**
 * Credentials known by their own shape, masked in every text: by the id of their format in masking.json. `secret` is the
 * part that must not show, `text` how an instance would hold it.
 */
export const FORMATS = [
  plant("aws-access-key", prefix("AK", "IA") + chars(UPPER, 16)),
  plant("stripe-key", prefix("sk", "_live_") + key(24)),
  plant("openai-key", prefix("s", "k-") + key(40)),
  plant("slack-token", prefix("xo", "xb-") + `${digits(12)}-${key(24)}`),
  plant("github-token", prefix("gh", "p_") + key(36)),
  plant("gitlab-token", prefix("gl", "pat-") + key(20)),
  plant("google-api-key", prefix("AI", "za") + key(35)),
  plant("npm-token", prefix("np", "m_") + key(36)),
  plant("sendgrid-key", `SG.${key(22)}.${key(43)}`),
  plant("mailgun-key", `key-${key(32)}`),
  plant("twilio-key", `SK${hex(32)}`),
  plant("telegram-bot-token", `${digits(10)}:AA${key(33)}`),
  within("aws-sigv4", `AWS4-HMAC-SHA256 Credential=${key(20)}/20260101/eu-west-1/s3/aws4_request, SignedHeaders=host, Signature=`, hex(64)),
  plant("stripe-webhook-secret", prefix("wh", "sec_") + key(32)),
  plant("google-oauth-token", prefix("ya", "29.") + key(60)),
  plant("google-client-secret", prefix("GOC", "SPX-") + key(28)),
  plant("google-refresh-token", prefix("1/", "/0") + key(40)),
  plant("azure-account-key", `${key(76)}${prefix("+A", "St")}${chars(ALNUM, 6)}==`),
  plant("azure-service-key", `${key(33)}${prefix("+A", "Sb")}${chars(ALNUM, 5)}=`),
  plant("azure-function-key", `${key(42)}${prefix("Az", "Fu")}${chars(ALNUM, 6)}==`),
  plant("azure-search-key", `${key(42)}${prefix("Az", "Se")}A${chars(ALNUM, 5)}`),
  plant("azure-registry-key", `${key(42)}${prefix("+A", "CR")}A${chars(ALNUM, 5)}`),
  plant("azure-client-secret", `${chars(ALNUM, 3)}8Q~${key(34)}`),
  within("azure-sas-token", "SharedAccessSignature sr=h.example.com&sig=", key(40), "&se=1790000000&skn=app"),
  within("sas-signature", "https://a.blob.core.windows.net/c/b?sv=2020-01-01&sig=", `${key(43)}%3D`, "&se=2026-01-01"),
  within("presigned-url", "https://b.s3.amazonaws.com/k?X-Amz-Expires=60&X-Amz-Signature=", hex(64)),
  within("ifttt-key", "https://maker.ifttt.com/trigger/door_open/with/key/", key(22)),
  within("oracle-jdbc", "jdbc:oracle:thin:svc/", key(14), "@//h:1521/x"),
  within("session-id", "JSESSIONID=", hex(32).toUpperCase()),
  within("cookie-header", "Cookie: sid=", key(24), "; lang=en"),
  within("authorization-digest", 'Authorization: Digest username="svc", response="', hex(32), '"'),
  within("authorization-scheme", "Authorization: Token ", key(24)),
  within("authorization-value", "Authorization: ", key(32)),
  within("credential-header", "X-Api-Key: ", key(24)),
  plant("pem-block", `${prefix("-----BEGIN RSA PRIV", "ATE KEY-----")} ${key(64)} ${prefix("-----END RSA PRIV", "ATE KEY-----")}`),
  within("bearer", "Bearer ", key(24)),
  within("basic", "Basic ", `${Buffer.from(`svc:${key(12)}`).toString("base64")}`),
  plant("jwt", `${prefix("ey", "J")}${key(20)}.${key(40)}.${key(30)}`),
  within("aws-credential-scope", `Credential=${key(20)}/20260101/eu-west-1/s3/aws4_request,`, key(24)),
  within("basic-concatenation", 'var h = "Basic " + base64Encode("svc:', key(12), '");'),
  within("cookie-pair-comma", 'sysparm_query=nameLIKEx^"Cookie":"a=b", ', key(16)),
  within("cookie-list", `Cookie: sid=${key(24)}, lang=`, key(16)),
];

/** What else goes in every text: the credential of a connection string, of a call and of a URL. */
export const PLACED = [
  within("connection string", "Server=db1;Database=x;User Id=svc;Password=", key(14), ";Encrypt=true"),
  within("setBasicAuth", 'r.setBasicAuth("svc", "', key(12), '");'),
  within("setRequestHeader", 'r.setRequestHeader("X-API-Key", "', key(12), '");'),
  within("gs.setProperty", 'gs.setProperty("x_acme.api_key", "', key(12), '");'),
  within("encrypt", 'new GlideEncrypter().encrypt("', key(12), '");'),
  within("user info", "https://svc:", key(12), "@api.example.com/v2/orders"),
  within("webhook", `https://hooks.slack.com/services/T${chars(UPPER, 10)}/B${chars(UPPER, 10)}/`, key(24)),
  within("the segment after /token/", "https://api.example.com/v1/token/", key(12), "/items"),
  within("a 32-hex segment of another host", "https://api.example.com/v1/", hex(32), "/items"),
  within("a secret parameter of a URL", "https://api.example.com/v1/items?access_token=", key(16), "&page=2"),
];

/** A value next to the name of a secret: masked in conditions, queries, log lines and a person's own text, not in a result's string (B-245). */
export const NAMED = [
  within("name=value", "password=", key(12)),
  within("a comparison", 'current.u_api_key == "', key(14), '"'),
  within("a value after a getter", "gs.getProperty('x_acme.api_key', '') == '", key(14), "'"),
  within("a query's term", "active=true^u_tokenLIKE", key(14), "^state=1"),
  within("a term of a list", "u_tokenIN", `${key(10)},${key(10)}`),
  within("a JSON line", '{"client_secret": "', key(14), '"}'),
];

/** Values under the keys of a result, with the signs that a JSON string and a URL escape. */
export const KEYED = [
  { family: "a secret's key", key: "password", secret: `Zq7"\\/+é ${key(12)}` },
  { family: "a secret's key, nested", key: "u_client_secret", secret: key(16) },
  { family: "a credential header's key", key: "Authorization", secret: `Custom ${key(16)}` },
];

export const PLANTS = [...FORMATS, ...PLACED, ...NAMED, ...KEYED];

// --- finding one -------------------------------------------------------------------------------------------

/** The text a base64 of something that holds `bytes` shows of it, whatever stands before and after: the characters no neighbour changes. */
function base64Within(bytes) {
  return [0, 1, 2].map((shift) => {
    const encoded = Buffer.concat([Buffer.alloc(shift), bytes])
      .toString("base64")
      .replace(/=+$/, "");
    const from = Math.ceil((shift * 8) / 6);
    return encoded.slice(from, Math.floor(((shift + bytes.length) * 8) / 6));
  });
}

/** Every form a secret may show in: raw, JSON-, URL- and HTML-escaped, base64 and hex, and any 19 characters or either end of a run of it. */
export function formsOf(secret) {
  const bytes = Buffer.from(secret, "utf8");
  const json = JSON.stringify(secret).slice(1, -1);
  // A part of a token, such as a JWT's signature by itself: every tenth piece of ten, and the last.
  const pieces = secret
    .split(/[^A-Za-z0-9]+/)
    .filter((run) => run.length >= 10)
    .flatMap((run) => [...Array.from({ length: Math.floor(run.length / 10) }, (_, i) => run.slice(i * 10, i * 10 + 10)), run.slice(-10)]);
  const base64 = base64Within(bytes);
  const forms = [
    secret,
    json,
    JSON.stringify(json).slice(1, -1),
    encodeURIComponent(secret),
    encodeURIComponent(secret).replace(/%[0-9A-F]{2}/g, (code) => code.toLowerCase()),
    new URLSearchParams([["", secret]]).toString().slice(1),
    secret.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;"),
    ...base64,
    ...base64.map((text) => text.replaceAll("+", "-").replaceAll("/", "_")),
    bytes.toString("hex"),
    ...pieces,
  ];
  return [...new Set(forms.flatMap((form) => [form, form.toLowerCase()]))];
}

const NEEDLES = PLANTS.map(({ family, secret }) => ({ family, forms: formsOf(secret) }));

/** The families whose secret shows in `text` in any form; a Buffer is read as UTF-8 and byte by byte. */
export function hits(text) {
  const texts = typeof text === "string" ? [text] : [text.toString("utf8"), text.toString("latin1"), text.toString("utf16le")];
  return NEEDLES.filter(({ forms }) => forms.some((form) => texts.some((one) => one.includes(form)))).map(({ family }) => family);
}

/** The words of the planted secrets as a full-text index keeps them: lower case, split at every sign. */
export const WORDS = [...new Set(PLANTS.flatMap(({ secret }) => secret.toLowerCase().split(/[^a-z0-9]+/)))].filter(
  (word) => word.length >= 8 && /\d/.test(word),
);

// --- an instance that holds them -----------------------------------------------------------------------------

/** The table the planted records belong to, so a page of it shows them. */
export const VAULT = "x_acme_vault";
const FLOW = hashId("planted flow");
const VIEW = hashId("planted view");
const MESSAGE = hashId("planted message");
const API = hashId("planted api");
const UI_POLICY = hashId("planted ui policy");
const DATA_POLICY = hashId("planted data policy");

/** The columns of a dataset that tie its rows to VAULT or to a record of another dataset; these are planted in rows of their own. */
const ANCHORS = {
  tables: { name: (i, n) => `x_acme_planted_${n}`, super_class: "", sys_scope: "global" },
  fields: { name: VAULT, element: (i, n) => `u_planted_${n}`, internal_type: "string" },
  overrides: { name: VAULT, element: "u_note", base_table: "task" },
  choices: { name: VAULT, element: "u_state" },
  business_rules: { collection: VAULT },
  client_scripts: { table: VAULT },
  ui_actions: { table: VAULT },
  flows: { sys_id: (i) => (i ? undefined : FLOW) },
  flow_triggers: { flow: FLOW },
  rest_apis: { sys_id: (i) => (i ? undefined : API) },
  rest_resources: { web_service_definition: API },
  rest_messages: { sys_id: (i) => (i ? undefined : MESSAGE) },
  rest_functions: { rest_message: MESSAGE },
  db_views: { sys_id: (i) => (i ? undefined : VIEW), name: (i, n) => `x_acme_view_${n}` },
  db_view_tables: { view: VIEW, table: VAULT },
  remote_tables: { table: VAULT },
  ui_policies: { sys_id: (i) => (i ? undefined : UI_POLICY), table: VAULT },
  ui_policy_actions: { ui_policy: UI_POLICY, table: VAULT, field: "u_note" },
  data_policies: { sys_id: (i) => (i ? undefined : DATA_POLICY), model_table: VAULT },
  data_policy_rules: { sys_data_policy: DATA_POLICY, table: VAULT, field: "u_note" },
  acls: { name: (i, n) => `${VAULT}.u_planted_${n}` },
  plugins: { active: "active" },
};
const NEUTRAL = {
  id: "global",
  name: "Neutral",
  flag: "true",
  number: "1",
  date: "2026-01-02 03:04:05",
  text: "active",
  query: "active=true",
  url: "https://api.example.com/v1/items",
};

/** The plants that are a credential and nothing else. */
export const whole = (plants) => plants.filter(({ secret, text }) => text === secret);

/** What a column of this kind holds in an instance that keeps secrets where none belongs. */
function textsFor(kind) {
  const everywhere = [...FORMATS, ...PLACED];
  if (kind === "text" || kind === "query") return [...everywhere, ...NAMED];
  if (kind === "trigger")
    return [
      ...[...everywhere, ...NAMED].map(({ family, secret, text }) => ({ family, secret, text: JSON.stringify({ table: VAULT, condition: text }) })),
      ...whole(everywhere).map(({ family, secret }) => ({ family, secret, text: JSON.stringify({ table: secret, condition: "active=true" }) })),
    ];
  return everywhere;
}

/** The kinds of a column that a view reads to choose what it shows (an active flag, an order). */
const SWITCHES = new Set(["id", "flag", "number", "date"]);

/**
 * Rows for the table a dataset reads, with every family in each of its columns but the record's own sys_id: records of VAULT
 * as an instance has them, with secrets in their texts; the same with every other column planted too; and records whose
 * anchors are. `planted` gets `dataset.column`.
 */
export function plantedRows(spec, planted) {
  const anchors = ANCHORS[spec.file] ?? {};
  const columns = spec.fields.filter((field) => field !== "sys_id");
  const families = Math.max(...columns.map((field) => textsFor(spec.kinds[field]).length));
  const rows = [];
  const anchored = (field) => field in anchors;
  const add = (plantsColumn) => {
    for (let i = 0; i < families; i++) {
      const row = {};
      columns.forEach((field, at) => {
        const kind = spec.kinds[field];
        // An anchor is a name or a sys_id, which no instance lets hold a sentence or a URL: only a credential by itself goes there.
        const texts = plantsColumn === anchored ? whole(textsFor(kind)) : textsFor(kind);
        if (plantsColumn(field)) {
          planted.add(`${spec.file}.${field}`);
          row[field] = texts[(i + at) % texts.length].text;
        } else {
          const anchor = anchors[field];
          row[field] = (typeof anchor === "function" ? anchor(i, rows.length) : anchor) ?? NEUTRAL[kind] ?? "";
        }
      });
      const id = rows.length < families ? anchors.sys_id?.(i) : undefined;
      rows.push({ sys_id: id ?? hashId("planted", spec.file, rows.length), ...(spec.file === "choices" ? { inactive: "false", language: "en" } : {}), ...row });
    }
  };
  add((field) => !anchored(field) && !SWITCHES.has(spec.kinds[field]));
  add((field) => !anchored(field));
  if (columns.some(anchored)) add(anchored);
  return rows;
}

// --- the register --------------------------------------------------------------------------------------------

/**
 * Every command of the CLI. `proof`: its stdout holds instance data, so a masked value must stand there; `none`: why it holds
 * none. Both are run and scanned, stdout and stderr, also where a command fails.
 */
export const COMMANDS = {
  check: { proof: true },
  run: { proof: true },
  probe: { proof: true },
  doctor: { none: "it names checks, files and why a sign-in failed, never what the instance answered" },
  discover: { proof: true },
  "kb status": { proof: true },
  "kb path": { none: "paths of this machine" },
  "kb table": { proof: true },
  "kb page": { proof: true },
  "kb pages": { none: "counts and ids of pages" },
  "kb search": { proof: true },
  "kb grep": { proof: true },
  "kb find": { proof: true },
  "kb field": { proof: true },
  "kb erd": { none: "names of tables and columns, which hold no text" },
  "kb process": { proof: true },
  "kb logic": { proof: true },
  "history list": { none: "ids, times, outcomes and the fingerprints of scripts" },
  "history show": { proof: true },
  "history purge": { none: "counts of lines" },
  "history resolve": { none: "not built: it refuses (B-921)" },
  instances: { none: "profiles of this machine" },
  add: { none: "a profile of this machine" },
  class: { none: "a profile of this machine, its class and role" },
  use: { none: "a profile of this machine" },
  migrate: { none: "paths of this machine" },
  scratch: { none: "a folder of this machine" },
  guide: { none: "a file of the package" },
  "agent install": { none: "files of the package" },
  "agent uninstall": { none: "files of the package" },
  "agent recipe": { none: "text of the package" },
  story: { none: "each verb refuses until its item builds it (B-906 and on)" },
  "approval-key": { none: "the person's key: its fingerprint, creation time and file; no instance data (B-913)" },
};

/** Every store of src/stores.ts: `proof` and `none` as for a command. Every store is written, then each of its files is read. */
export const STORES = {
  journal: { proof: true },
  spill: { proof: true },
  pages: { proof: true },
  raw: { proof: true },
  "index-db": { proof: true },
  builds: { proof: true },
  "deleted-builds": { none: "build ids, masking versions and times" },
  lineage: { none: "build ids, times, hashes, the instance's identity, and names of datasets and tables in the form of an identifier" },
  live: { none: "the instance's identity" },
  capabilities: { none: "an ES level" },
  "data-class": { none: "the class and role a person confirmed, the instance's identity, times and counts" },
  attempts: { none: "hashes and counts" },
  "auth-backoff": { none: "times and a reason's name" },
  "history-key": { none: "a key" },
  "instance-salt": { none: "a key's salt" },
  "store-identity": { none: "the instance's identity" },
  "story-key": { none: "a key" },
  profile: { none: "the person's own configuration" },
  locks: { none: "a process id, a host name and times" },
};

/** The file a person names with `--out`: no store of ours, and as masked as stdout. */
export const OUT_FILE = { proof: true };

/**
 * What the register lacks: the commands and stores without an entry, entries of neither, and the files no store owns.
 * `register` is { commands, stores }; `files` are { file, store } as the scenario left them.
 */
export function unregistered({ commands, stores, files }, register = { commands: COMMANDS, stores: STORES }) {
  const complete = (entry) => entry?.proof === true || (typeof entry?.none === "string" && entry.none !== "");
  const compare = (what, names, entries) => [
    ...names.filter((name) => !complete(entries[name])).map((name) => `${what} ${name} has no entry in the sink register`),
    ...Object.keys(entries)
      .filter((name) => !names.includes(name))
      .map((name) => `the sink register names ${what} ${name}, which does not exist`),
  ];
  return [
    ...compare("the command", commands, register.commands),
    ...compare("the store", stores, register.stores),
    ...files.filter(({ store }) => store === undefined).map(({ file }) => `no registered store owns the file ${file}`),
  ];
}

/**
 * The seed of a fake instance whose metadata and records hold every planted secret: a row set per dataset of `specs` beside
 * what `seed` has, and VAULT's own records. Returns the seed and the planted `dataset.column`s.
 */
export function plantedSeed(seed, specs) {
  const planted = new Set();
  const everywhere = [...FORMATS, ...PLACED];
  const label = (text) => `Vault ${text}`;
  const vault = {
    label: label(FORMATS[0].text),
    fields: {
      u_family: {},
      u_note: { label: label(FORMATS[1].text) },
      u_named: {},
      u_under: {},
      u_held: {},
      u_state: { label: "State", choices: { new: label(FORMATS[2].text), done: "Done" } },
      u_task: { type: "reference", reference: "task", label: label(FORMATS[3].text) },
    },
    rows: [
      ...everywhere.map(({ family, text }) => ({ u_family: family, u_note: text })),
      ...NAMED.map(({ family, text }) => ({ u_family: family, u_named: text })),
      ...KEYED.map(({ family, key: name, secret }) => ({ u_family: family, u_under: name, u_held: secret })),
    ],
  };
  const tables = { ...seed.tables, [VAULT]: vault };
  tables.sys_update_set = { ...tables.sys_update_set, rows: tables.sys_update_set.rows.map((row) => ({ ...row, name: `${row.name} ${NAMED[0].text}` })) };
  // The current application, for `capture`: a whole credential, since the knowledge keeps `name=value` in a name.
  tables.sys_scope = {
    ...tables.sys_scope,
    rows: tables.sys_scope.rows.map((row) => (row.scope === "global" ? { ...row, name: `${row.name} ${FORMATS[0].text}` } : row)),
  };
  // sys_db_object, sys_dictionary and sys_choice come from the tables above unless the seed has rows: it keeps those and adds the planted ones.
  const derived = createRuntime({ seed: { ...seed, tables } });
  for (const spec of specs) {
    const own = tables[spec.table] ?? { label: spec.table };
    const fields = Object.fromEntries(spec.fields.filter((field) => field !== "sys_id").map((field) => [field, {}]));
    const rows = [...(derived.db.tables.has(spec.table) ? derived.rows(spec.table) : []), ...plantedRows(spec, planted)];
    tables[spec.table] = { ...own, fields: { ...fields, ...own.fields }, rows };
  }
  return { seed: { ...seed, tables }, planted };
}
