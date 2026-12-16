// Encoded queries and addQuery conditions over the fake tables. A query is a list
// of ^NQ groups; a group is a list of AND clauses; a clause is a list of OR terms.
// Like the platform (glide.invalid_query.returns_no_rows=false), a condition on an
// unknown field is dropped, which widens the query; the drop is recorded in `invalid`.

// Longest first, so "NOT IN" wins over "IN" and ">=" over ">".
const OPERATORS = [
  "ISNOTEMPTY",
  "ISEMPTY",
  "ANYTHING",
  "NOT IN",
  "NOT LIKE",
  "NOTLIKE",
  "STARTSWITH",
  "ENDSWITH",
  "BETWEEN",
  "LIKE",
  "IN",
  "!=",
  ">=",
  "<=",
  "=",
  ">",
  "<",
];
const NO_VALUE = new Set(["ISNOTEMPTY", "ISEMPTY", "ANYTHING"]);
const ALIASES = { "==": "=", "<>": "!=", CONTAINS: "LIKE", "DOES NOT CONTAIN": "NOT LIKE", NOTLIKE: "NOT LIKE" };
const NUMERIC = /^-?\d+(\.\d+)?$/;

export function normaliseOperator(op) {
  const upper = String(op).trim().toUpperCase();
  const name = ALIASES[upper] ?? upper;
  return OPERATORS.includes(name) ? name : undefined;
}

/** One encoded term ("priority=1", "nameSTARTSWITHsvc"), or undefined when it does not parse. */
export function parseTerm(text) {
  const head = /^([a-z0-9_][a-z0-9_.]*)/.exec(text);
  if (!head) return undefined;
  const rest = text.slice(head[1].length);
  const op = OPERATORS.find((candidate) => rest.startsWith(candidate));
  if (!op) return undefined;
  return { field: head[1], op: normaliseOperator(op), value: NO_VALUE.has(op) ? "" : rest.slice(op.length) };
}

export class Query {
  constructor() {
    this.groups = [[]];
    this.order = [];
    this.invalid = [];
    this.parts = [];
  }

  get clauses() {
    return this.groups[this.groups.length - 1];
  }

  /** Adds an AND clause; returns it so addOrCondition can extend it. */
  and(term) {
    const clause = [term];
    this.clauses.push(clause);
    this.parts.push(encodeTerm(term));
    return clause;
  }

  or(clause, term) {
    clause.push(term);
    this.parts.push(`OR${encodeTerm(term)}`);
  }

  addEncoded(encoded) {
    const text = String(encoded ?? "");
    if (!text) return;
    const groups = text.split("^NQ");
    groups.forEach((group, g) => {
      if (g > 0) this.groups.push([]);
      // "^^" is an escaped "^" inside a value.
      let last;
      for (const raw of group.replace(/\^\^/g, "\u0000").split("^")) {
        const part = raw.replace(/\u0000/g, "^");
        if (part === "" || part === "EQ") continue;
        if (part.startsWith("ORDERBYDESC")) this.orderBy(part.slice(11), true);
        else if (part.startsWith("ORDERBY")) this.orderBy(part.slice(7), false);
        else if (part.startsWith("OR") && last) {
          const term = parseTerm(part.slice(2));
          if (term) last.push(term);
          else this.invalid.push(part);
        } else {
          const term = parseTerm(part);
          if (term) {
            last = [term];
            this.clauses.push(last);
          } else this.invalid.push(part);
        }
      }
    });
    this.parts.push(text);
  }

  orderBy(field, desc) {
    if (field) this.order.push({ field, desc });
  }

  encoded() {
    return [...this.parts, ...this.order.map((o) => `${o.desc ? "ORDERBYDESC" : "ORDERBY"}${o.field}`)].join("^");
  }

  /** Rows of `table` that match, sorted. Terms on unknown fields are dropped (and recorded). */
  run(db, table) {
    const groups = this.groups.map((clauses) =>
      clauses.map((clause) => clause.filter((term) => this.known(db, table, term))).filter((clause) => clause.length > 0),
    );
    const rows = db.rows(table).filter((row) => groups.some((clauses) => clauses.every((clause) => clause.some((term) => matches(db, table, row, term)))));
    return sortRows(
      db,
      table,
      rows,
      this.order.filter((o) => db.walk(table, undefined, o.field)),
    );
  }

  known(db, table, term) {
    if (db.walk(table, undefined, term.field)) return true;
    const reason = `Unknown field ${term.field} in table ${table}`;
    if (!this.invalid.includes(reason)) this.invalid.push(reason);
    return false;
  }
}

function encodeTerm(term) {
  return `${term.field}${term.op}${term.value}`;
}

/** Numbers compare as numbers, everything else by code unit (dates in the stored format sort correctly). */
export function compare(a, b) {
  if (NUMERIC.test(a) && NUMERIC.test(b)) return Number(a) - Number(b);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Booleans may be queried as 1/0 as well as true/false. */
function boolValue(value) {
  return value === "1" ? "true" : value === "0" ? "false" : value;
}

/** B-323: how a sys_id sorts and compares; without regard to case on an instance whose database does so. */
const sortKey = (db, field, value) => (db.caselessIds && field === "sys_id" ? value.toLowerCase() : value);

export function matches(db, table, row, term) {
  const at = db.walk(table, row, term.field);
  const value = sortKey(db, term.field, at?.row?.[at.field] ?? "");
  let wanted = sortKey(db, term.field, String(term.value));
  if (at?.def.type === "boolean") wanted = boolValue(wanted);
  const lower = value.toLowerCase();
  const needle = wanted.toLowerCase();
  switch (term.op) {
    case "=":
      return value === wanted;
    case "!=":
      return value !== wanted;
    case ">":
      return value !== "" && compare(value, wanted) > 0;
    case ">=":
      return value !== "" && compare(value, wanted) >= 0;
    case "<":
      return value !== "" && compare(value, wanted) < 0;
    case "<=":
      return value !== "" && compare(value, wanted) <= 0;
    case "IN":
      return wanted.split(",").includes(value);
    case "NOT IN":
      return !wanted.split(",").includes(value);
    case "LIKE":
      return lower.includes(needle);
    case "NOT LIKE":
      return !lower.includes(needle);
    case "STARTSWITH":
      return lower.startsWith(needle);
    case "ENDSWITH":
      return lower.endsWith(needle);
    case "ISEMPTY":
      return value === "";
    case "ISNOTEMPTY":
      return value !== "";
    case "ANYTHING":
      return true;
    case "BETWEEN": {
      const [low, high] = wanted.split("@");
      return value !== "" && compare(value, low) >= 0 && compare(value, high) <= 0;
    }
    default:
      return false;
  }
}

export function sortRows(db, table, rows, order) {
  if (order.length === 0) return rows;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      for (const { field, desc } of order) {
        const c = compare(sortKey(db, field, db.value(table, a.row, field)), sortKey(db, field, db.value(table, b.row, field)));
        if (c !== 0) return desc ? -c : c;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.row);
}
