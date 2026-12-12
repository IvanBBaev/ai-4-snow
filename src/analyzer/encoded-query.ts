// Parser for ServiceNow encoded queries (`active=true^priority<=2^ORstate=1^NQ…`).
// Pure: no I/O. Every position is a UTF-16 offset into the query string, [start, end),
// so a caller can add the offset of the string literal that holds the query.

export type FieldRole = "condition" | "value" | "orderBy" | "groupBy";

export interface FieldRef {
  /** The field as written, including any dot-walk (`caller_id.name`). */
  name: string;
  /** `name` split on dots: the first element is on the queried table. */
  path: string[];
  role: FieldRole;
  start: number;
  end: number;
}

export type TermKind = "condition" | "text" | "related";

export interface QueryTerm {
  kind: TermKind;
  /** True when joined to the previous term with `^OR`. */
  or: boolean;
  start: number;
  end: number;
  field?: FieldRef;
  operator?: string;
  /** The value with `^^` unescaped. */
  value?: string;
  valueStart?: number;
  valueEnd?: number;
  /** The value contains `javascript:`: it is evaluated on the instance and not analyzed. */
  script: boolean;
  /** For field-comparison operators (`SAMEAS`, `GT_FIELD`, `MORETHAN`, …): the other field. */
  valueField?: FieldRef;
}

export interface QueryGroup {
  start: number;
  end: number;
  terms: QueryTerm[];
}

export interface OrderTerm {
  field: FieldRef;
  descending: boolean;
  start: number;
  end: number;
}

export type QueryErrorCode =
  "dangling-or" | "empty-query" | "missing-field" | "invalid-field" | "unknown-operator" | "double-equals" | "logical-operator" | "unclosed-related";

export interface QueryError {
  code: QueryErrorCode;
  message: string;
  start: number;
  end: number;
}

export interface EncodedQuery {
  /** Groups joined by `^NQ` (an OR of whole queries). */
  groups: QueryGroup[];
  orderBy: OrderTerm[];
  groupBy: FieldRef[];
  /** Every field reference in source order: conditions, compared fields, ORDERBY, GROUPBY. */
  fields: FieldRef[];
  errors: QueryError[];
}

/** Operators of the ServiceNow condition builder, as they appear in encoded queries. */
export const ENCODED_QUERY_OPERATORS: readonly string[] = [
  "=",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "IN",
  "NOT IN",
  "STARTSWITH",
  "ENDSWITH",
  "LIKE",
  "NOT LIKE",
  "NOTLIKE",
  "ISEMPTY",
  "ISNOTEMPTY",
  "EMPTYSTRING",
  "ANYTHING",
  "BETWEEN",
  "ON",
  "NOTON",
  "DATEPART",
  "RELATIVEGT",
  "RELATIVELT",
  "RELATIVEGE",
  "RELATIVELE",
  "RELATIVEEE",
  "SAMEAS",
  "NSAMEAS",
  "GT_FIELD",
  "LT_FIELD",
  "GT_OR_EQUALS_FIELD",
  "LT_OR_EQUALS_FIELD",
  "MORETHAN",
  "LESSTHAN",
  "VALCHANGES",
  "CHANGESFROM",
  "CHANGESTO",
  "DYNAMIC",
  "INSTANCEOF",
];

const OPERATORS_LONGEST_FIRST = [...ENCODED_QUERY_OPERATORS].sort((a, b) => b.length - a.length);

// Operators whose value (up to the first `@`) names another field of the same record.
export const FIELD_VALUE_OPERATORS: ReadonlySet<string> = new Set([
  "SAMEAS",
  "NSAMEAS",
  "GT_FIELD",
  "LT_FIELD",
  "GT_OR_EQUALS_FIELD",
  "LT_OR_EQUALS_FIELD",
  "MORETHAN",
  "LESSTHAN",
]);

const FIELD = /^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/;
const FIELD_RUN = /^[a-z0-9_.]*/;
const TEXT_QUERY = /^(?:123TEXTQUERY321|IR_AND_OR_QUERY|IR_OR_QUERY)/;

type Separator = "start" | "and" | "or" | "nq";
type Report = (code: QueryErrorCode, message: string, start: number, end: number) => void;

interface Segment {
  sep: Separator;
  /** Raw span in the query, without the separator. */
  start: number;
  end: number;
  /** Text with `^^` unescaped. */
  text: string;
}

function split(query: string): Segment[] {
  const segments: Segment[] = [];
  let sep: Separator = "start";
  let start = 0;
  let text = "";
  let i = 0;
  while (i < query.length) {
    const ch = query.charAt(i);
    if (ch !== "^") {
      text += ch;
      i += 1;
      continue;
    }
    if (query.charAt(i + 1) === "^") {
      text += "^";
      i += 2;
      continue;
    }
    segments.push({ sep, start, end: i, text });
    if (query.startsWith("^NQ", i)) {
      sep = "nq";
      i += 3;
    } else if (query.startsWith("^OR", i) && !query.startsWith("^ORDERBY", i)) {
      sep = "or";
      i += 3;
    } else {
      sep = "and";
      i += 1;
    }
    start = i;
    text = "";
  }
  segments.push({ sep, start, end: query.length, text });
  return segments;
}

function fieldRef(name: string, start: number, role: FieldRole): FieldRef {
  return { name, path: name.split("."), role, start, end: start + name.length };
}

export function parseEncodedQuery(query: string): EncodedQuery {
  const result: EncodedQuery = { groups: [], orderBy: [], groupBy: [], fields: [], errors: [] };
  const report: Report = (code, message, start, end) => {
    result.errors.push({ code, message, start, end });
  };
  if (query.length === 0) return result;

  let group: QueryGroup = { start: 0, end: query.length, terms: [] };
  result.groups.push(group);
  let related: QueryTerm | undefined;
  let groupHasContent = false;
  const closeGroup = (end: number): void => {
    group.end = end;
    if (!groupHasContent && result.groups.length > 1) {
      report("empty-query", "^NQ is followed by an empty query", group.start - 3, group.start);
    }
  };

  for (const seg of split(query)) {
    const text = seg.text;
    if (related) {
      related.end = seg.end;
      if (text === "ENDRLQUERY") related = undefined;
      continue;
    }
    if (seg.sep === "nq") {
      closeGroup(seg.start - 3);
      group = { start: seg.start, end: query.length, terms: [] };
      result.groups.push(group);
      groupHasContent = false;
    }
    if (text !== "") groupHasContent = true;
    if (text === "") {
      if (seg.sep === "or") report("dangling-or", "^OR is not followed by a condition", seg.start - 3, seg.start);
      continue;
    }
    if (text === "EQ") continue;

    if (text.startsWith("ORDERBY") || text.startsWith("GROUPBY")) {
      parseOrdering(seg, result, report);
      continue;
    }

    const isOr = seg.sep === "or";
    if (isOr && group.terms.length === 0) {
      report("dangling-or", "^OR has no condition before it to combine with", seg.start - 3, seg.start);
    }

    if (text.startsWith("RLQUERY")) {
      related = { kind: "related", or: isOr, start: seg.start, end: seg.end, script: false };
      group.terms.push(related);
      continue;
    }

    const textQuery = TEXT_QUERY.exec(text);
    if (textQuery) {
      group.terms.push(parseTextQuery(seg, isOr, textQuery[0].length));
      continue;
    }

    group.terms.push(parseCondition(query, seg, isOr, result, report));
  }

  closeGroup(query.length);
  if (related) {
    report("unclosed-related", "RLQUERY has no matching ^ENDRLQUERY", related.start, related.end);
  }
  return result;
}

function parseOrdering(seg: Segment, result: EncodedQuery, report: Report): void {
  const text = seg.text;
  const keyword = text.startsWith("ORDERBYDESC") ? "ORDERBYDESC" : text.slice(0, 7);
  const name = text.slice(keyword.length);
  if (!FIELD.test(name)) {
    report("invalid-field", `${keyword} needs a field name, got "${name}"`, seg.start, seg.end);
    return;
  }
  const isGroupBy = keyword === "GROUPBY";
  const ref = fieldRef(name, seg.start + keyword.length, isGroupBy ? "groupBy" : "orderBy");
  result.fields.push(ref);
  if (isGroupBy) result.groupBy.push(ref);
  else result.orderBy.push({ field: ref, descending: keyword === "ORDERBYDESC", start: seg.start, end: seg.end });
}

// Full-text search (`123TEXTQUERY321=email`): no field to check.
function parseTextQuery(seg: Segment, isOr: boolean, head: number): QueryTerm {
  const term: QueryTerm = { kind: "text", or: isOr, start: seg.start, end: seg.end, script: false };
  const op = OPERATORS_LONGEST_FIRST.find((o) => seg.text.startsWith(o, head));
  if (op) {
    term.operator = op;
    term.value = seg.text.slice(head + op.length);
    term.valueStart = seg.start + head + op.length;
    term.valueEnd = seg.end;
  }
  return term;
}

function parseCondition(query: string, seg: Segment, isOr: boolean, result: EncodedQuery, report: Report): QueryTerm {
  const text = seg.text;
  const term: QueryTerm = { kind: "condition", or: isOr, start: seg.start, end: seg.end, script: false };
  const name = FIELD_RUN.exec(text)?.[0] ?? "";
  if (name === "") {
    report("missing-field", `condition "${text}" does not start with a field name`, seg.start, seg.end);
    return term;
  }
  if (!FIELD.test(name)) {
    report("invalid-field", `"${name}" is not a valid field or dot-walk`, seg.start, seg.start + name.length);
    return term;
  }
  term.field = fieldRef(name, seg.start, "condition");
  result.fields.push(term.field);

  // The field and operator never contain `^`, so offsets in `text` equal raw offsets up to the value.
  const opStart = name.length;
  const op = OPERATORS_LONGEST_FIRST.find((o) => text.startsWith(o, opStart));
  if (!op) {
    const rest = text.slice(opStart);
    const word = /^(?:[A-Z_ ]+|[^A-Za-z0-9]+)/.exec(rest)?.[0] ?? rest.slice(0, 1);
    const shown = word === "" ? "nothing" : `"${word.trim()}"`;
    report("unknown-operator", `unknown operator ${shown} after field "${name}"`, seg.start + opStart, seg.start + opStart + Math.max(word.length, 1));
    return term;
  }
  const valueOffset = opStart + op.length;
  const value = text.slice(valueOffset);
  term.operator = op;
  term.value = value;
  term.valueStart = seg.start + valueOffset;
  term.valueEnd = seg.end;
  term.script = /javascript:/i.test(value);
  if (term.script) return term;

  if ((op === "=" || op === "!=") && value.startsWith("=")) {
    report("double-equals", `"${op}=" is not an operator; use "${op}"`, seg.start + opStart, seg.start + valueOffset + 1);
  }
  const raw = query.slice(seg.start, seg.end);
  for (const m of raw.matchAll(/&&|\|\|/g)) {
    const at = seg.start + m.index;
    report("logical-operator", `"${m[0]}" does not combine conditions; use "^" (AND) or "^OR"`, at, at + 2);
  }
  if (FIELD_VALUE_OPERATORS.has(op)) {
    const other = value.split("@")[0] ?? "";
    if (FIELD.test(other)) {
      term.valueField = fieldRef(other, seg.start + valueOffset, "value");
      result.fields.push(term.valueField);
    }
  }
  return term;
}
