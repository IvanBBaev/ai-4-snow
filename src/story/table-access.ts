// The table's access from other application scopes (B-968, TABLE-ACCESS-CHECK; OD-51 I4-Q2). Every
// story POST runs in the global scope (R-03), so a table of a scoped application takes its writes
// only when the person granted them. Two parts, both reads:
//
// - the fragment, ES5 text for the preview (B-911), `before()` (B-917) and the frame's opening read
//   (B-915): per table, booleans and ids, never a value of the record;
// - the decision: the permissions a step's operations need, and the refusal `precondition:
//   table-access` when one is missing. `before()` applies it on the instance, in the check below; a
//   caller that holds the fragment's result applies it here. test/story/table-access.test.js holds
//   the two to the same answers.
//
// It fails closed: a field that is missing, unreadable or not the expected string is no access, and
// so is a table with no record, with two, or in no scope the read could tell. The CLI never sets
// these fields: the never list refuses them (NEVER-TABLE-ACCESS).
import type { ChangeOp } from "./changeset.js";
import type { Identifier } from "./types.js";

/** What a write from another scope needs of a table. `reach`: other scopes may open and read it at all. */
export const TABLE_PERMISSIONS = ["reach", "create", "update", "delete"] as const;
export type TablePermission = (typeof TABLE_PERMISSIONS)[number];

/**
 * Where the platform keeps them. The names, the values and their effect on a global run come from
 * the product's settings, not from an observation: `verified: false` until B-140's PDI-7/W4.
 */
export const TABLE_ACCESS_FIELDS = {
  verified: false,
  table: "sys_db_object",
  scope: "sys_scope",
  /** `sys_scope`'s value on a table of the global scope. */
  global: "global",
  /** "Accessible from" and the value of "All application scopes"; reading takes "Can read" as well. */
  from: "access",
  fromAll: "public",
  read: "read_access",
  create: "create_access",
  update: "update_access",
  delete: "delete_access",
} as const;

/** The most tables one read takes, as many as a frame names for one kind (B-908). */
export const TABLE_ACCESS_MAX = 64;

const TABLE_NAME = /^[a-z][a-z0-9_]{0,79}$/;

/** The permissions one table needs, `reach` always among them: an entry of the check's parameter, and the decision's input. */
export interface TableNeed {
  table: Identifier;
  needs: TablePermission[];
}

/** One table as the fragment returns it. A global table has no access fields read, so it carries none. */
export type TableAccess =
  | { table: Identifier; global: true }
  | ({ table: Identifier; global: false; /** The application's sys_id; empty when it could not be read. */ scope: string } & Record<TablePermission, boolean>);

/** A permission the person has to grant. */
export interface TableGrant {
  table: Identifier;
  permission: TablePermission;
}

/** The refusal of `precondition: table-access` (exit 3, `ran: "no"`). */
export interface TableAccessRefusal {
  kind: "table-access";
  message: string;
  grants: TableGrant[];
  next: string;
}

const NEEDED: Readonly<Record<ChangeOp["op"], TablePermission>> = { insert: "create", update: "update", remove: "delete" };

/**
 * The permissions a step's operations need, one entry per table. A step without operations needs
 * no table and does not ask: both sides refuse the empty list this gives for it. Throws on an operation or a table name that is none, and past the most tables.
 */
export function tableNeeds(ops: readonly Pick<ChangeOp, "op" | "table">[]): TableNeed[] {
  const needs = new Map<Identifier, Set<TablePermission>>();
  for (const { op, table } of ops) {
    if (!Object.hasOwn(NEEDED, op)) throw new TypeError("table access: not an operation of a change set");
    if (typeof table !== "string" || !TABLE_NAME.test(table)) throw new TypeError("table access: not a table name");
    needs.set(table, (needs.get(table) ?? new Set<TablePermission>(["reach"])).add(NEEDED[op]));
  }
  if (needs.size > TABLE_ACCESS_MAX) throw new RangeError(`table access: more than ${TABLE_ACCESS_MAX} tables`);
  return [...needs].map(([table, set]) => ({ table, needs: TABLE_PERMISSIONS.filter((permission) => set.has(permission)) }));
}

// The refusal's texts, for both sides. Each goes into a single-quoted ES5 literal: no quote, no backslash.
const MESSAGE_START = "The step needs access from other application scopes that its tables do not grant, or that could not be read: ";
const MESSAGE_END = ". The step wrote nothing, and no flag unlocks this.";
const MESSAGE_UNREADABLE =
  "The step came without a readable list of the tables and permissions it needs, so their access was not checked. The step wrote nothing, and no flag unlocks this.";
export const TABLE_ACCESS_NEXT =
  "Tell the user: the table must exist and its record be readable, and the person grants the access in the instance UI, in the Application Access settings of the table record. reach is Accessible from: All application scopes, with Can read; create, update and delete are Can create, Can update and Can delete. The CLI never sets these fields. Then run the command again.";
export const TABLE_ACCESS_UNREADABLE_NEXT =
  "Tell the user: this is a fault in how the CLI called its own check, not a setting of the instance. There is nothing to grant, and running the command again does not help.";

/** Whether a list of needs is one the decision may judge; tableAccessNeeds below is the same rule on the instance. */
function readableNeeds(list: unknown): list is TableNeed[] {
  if (!Array.isArray(list) || !list.length || list.length > TABLE_ACCESS_MAX) return false;
  return list.every((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return false;
    const { table, needs } = entry as { table?: unknown; needs?: unknown };
    return (
      typeof table === "string" && Array.isArray(needs) && needs.includes("reach") && needs.every((need) => TABLE_PERMISSIONS.includes(need as TablePermission))
    );
  });
}

/** The rows of a fragment's result for one table: any other shape is no row. */
function factFor(facts: unknown, table: Identifier): Record<string, unknown> | undefined {
  if (!Array.isArray(facts)) return undefined;
  const rows = facts.filter(
    (row): row is Record<string, unknown> => typeof row === "object" && row !== null && Object.hasOwn(row, "table") && row.table === table,
  );
  return rows.length === 1 ? rows[0] : undefined;
}

/**
 * The decision: null when every table grants what the step needs, else the refusal, naming each
 * table and permission. `facts` is the fragment's result as it came back, not trusted: only an
 * explicit `true` grants, and a table it has no row for, or two, grants nothing. A list of needs
 * that is empty or malformed, or an entry without `reach`, is refused with no grant to name.
 */
export function tableAccessRefusal(needs: readonly TableNeed[], facts: unknown): TableAccessRefusal | null {
  if (!readableNeeds(needs)) return { kind: "table-access", message: MESSAGE_UNREADABLE, grants: [], next: TABLE_ACCESS_UNREADABLE_NEXT };
  const grants: TableGrant[] = [];
  for (const { table, needs: permissions } of needs) {
    const fact = factFor(facts, table);
    if (fact && Object.hasOwn(fact, "global") && fact.global === true) continue;
    for (const permission of permissions) if (!fact || !Object.hasOwn(fact, permission) || fact[permission] !== true) grants.push({ table, permission });
  }
  if (!grants.length) return null;
  const named = grants.map(({ table, permission }) => `${permission} on ${table}`).join(", ");
  return { kind: "table-access", message: `${MESSAGE_START}${named}${MESSAGE_END}`, grants, next: TABLE_ACCESS_NEXT };
}

const F = TABLE_ACCESS_FIELDS;

/**
 * The read: `tableAccess(names)` gives one TableAccess per name, in order. It needs nothing of the
 * wrapper, so a generated script may hold it in its body. The table's name in a row is the
 * caller's own; past TABLE_ACCESS_MAX names it reads nothing and returns no row. The record's name
 * is compared again after the query, since the platform ignores a condition it cannot apply.
 */
export const TABLE_ACCESS_FRAGMENT: readonly string[] = [
  "function tableAccessYes(v) { return typeof v === 'string' && (v === 'true' || v === '1'); }",
  "function tableAccessNone(name) { return { table: name, global: false, scope: '', reach: false, create: false, update: false, 'delete': false }; }",
  [
    "function tableAccessOf(name) {",
    "var gr, scope, fact;",
    `if (typeof name !== 'string' || !/${TABLE_NAME.source}/.test(name)) { return tableAccessNone(''); }`,
    "try {",
    `gr = new GlideRecord('${F.table}');`,
    "if (!gr.isValid()) { return tableAccessNone(name); }",
    "gr.setWorkflow(false); gr.addQuery('name', name); gr.setLimit(2); gr.query();",
    "if (!gr.next() || gr.getValue('name') !== name) { return tableAccessNone(name); }",
    `scope = gr.getValue('${F.scope}');`,
    `if (scope === '${F.global}') { fact = { table: name, global: true }; }`,
    "else if (typeof scope !== 'string' || !/^[0-9a-f]{32}$/.test(scope)) { return tableAccessNone(name); }",
    "else { fact = tableAccessNone(name); fact.scope = scope;",
    `fact.reach = gr.getValue('${F.from}') === '${F.fromAll}' && tableAccessYes(gr.getValue('${F.read}'));`,
    `fact.create = tableAccessYes(gr.getValue('${F.create}'));`,
    `fact.update = tableAccessYes(gr.getValue('${F.update}'));`,
    `fact['delete'] = tableAccessYes(gr.getValue('${F.delete}')); }`,
    "return gr.next() ? tableAccessNone(name) : fact;",
    "} catch (e) { return tableAccessNone(name); }",
    "}",
  ].join(" "),
  `function tableAccess(names) { var facts = [], i; if (!names || typeof names.length !== 'number' || names.length > ${TABLE_ACCESS_MAX}) { return facts; } for (i = 0; i < names.length; i++) { facts.push(tableAccessOf(names[i])); } return facts; }`,
];

/** The parameter the check reads, `A4S.params.tableAccess`: what tableNeeds returned. No part of it is spliced into the text. */
export const TABLE_ACCESS_PARAM = "tableAccess";

/**
 * The decision on the instance, for the prelude's `table-access` slot (B-917): these helpers after
 * the fragment's, and TABLE_ACCESS_CHECK in `before`. It uses the wrapper's isArray, q and refuse.
 * A parameter that is missing, empty or malformed, or an entry without `reach`, is refused before
 * any read, so the slot is filled only for a step with operations.
 */
export const TABLE_ACCESS_HELPERS: readonly string[] = [
  ...TABLE_ACCESS_FRAGMENT,
  `function tableAccessRefuse(message, grants, next) { refuse('table-access', '{"message":' + q(message) + ',"grants":[' + grants + '],"next":' + q(next) + '}'); }`,
  [
    "function tableAccessNeeds(list) {",
    "var i, k, p, reach;",
    `if (!isArray(list) || !list.length || list.length > ${TABLE_ACCESS_MAX}) { return false; }`,
    "for (i = 0; i < list.length; i++) {",
    "if (!list[i] || typeof list[i].table !== 'string' || !isArray(list[i].needs)) { return false; }",
    "reach = false;",
    `for (k = 0; k < list[i].needs.length; k++) { p = list[i].needs[k]; if (${TABLE_PERMISSIONS.map((p) => `p !== '${p}'`).join(" && ")}) { return false; } if (p === 'reach') { reach = true; } }`,
    "if (!reach) { return false; }",
    "}",
    "return true;",
    "}",
  ].join(" "),
  [
    "function tableAccessCheck(list) {",
    "var named = '', grants = '', i, k, p, fact;",
    `if (!tableAccessNeeds(list)) { tableAccessRefuse('${MESSAGE_UNREADABLE}', '', '${TABLE_ACCESS_UNREADABLE_NEXT}'); }`,
    "for (i = 0; i < list.length; i++) {",
    "fact = tableAccessOf(list[i].table);",
    "if (fact.global === true) { continue; }",
    "for (k = 0; k < list[i].needs.length; k++) { p = list[i].needs[k]; if (fact[p] !== true) {",
    "named = named + (named ? ', ' : '') + p + ' on ' + list[i].table;",
    `grants = grants + (grants ? ',' : '') + '{"table":' + q(list[i].table) + ',"permission":' + q(p) + '}';`,
    "} }",
    "}",
    `if (grants) { tableAccessRefuse('${MESSAGE_START}' + named + '${MESSAGE_END}', grants, '${TABLE_ACCESS_NEXT}'); }`,
    "}",
  ].join(" "),
];
export const TABLE_ACCESS_CHECK = `tableAccessCheck(P.params.${TABLE_ACCESS_PARAM});`;
