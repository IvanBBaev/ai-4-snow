# Glide reference for ai-4-snow scripts (ES5)

Printed by `ai-4-snow guide glide`. Every example is read-only ES5 that passes `check`; the
table and field names are examples: look the real ones up with `kb` first.

## GlideRecord: rows

```js
var rows = [];
var gr = new GlideRecord('incident');
if (!gr.isValidField('priority')) return { error: 'no field incident.priority' };
gr.addQuery('active', true);
gr.addQuery('priority', 'IN', '1,2');
gr.orderByDesc('sys_updated_on');
gr.setLimit(50);
gr.query();
while (gr.next()) {
  rows.push({
    sys_id: gr.getUniqueValue(),
    number: gr.getValue('number'),
    priority: gr.getDisplayValue('priority'),
    caller: gr.getDisplayValue('caller_id')
  });
}
return rows;
```

- `gr.get(sysId)` / `gr.get('number', 'INC0010001')` return `false` when nothing matches: check it
  (`update()` on a record nothing loaded inserts one). `isValidField(f)` / `new GlideRecord(t).isValid()` confirm a field / table live.
- `addQuery(field, value)` means `=`; `addQuery(field, op, value)` takes `=`, `!=`, `>`, `>=`, `<`, `<=`, `IN`, `NOT IN`,
  `STARTSWITH`, `ENDSWITH`, `CONTAINS`, `LIKE`, `SAMEAS`. `addNullQuery(f)` / `addNotNullQuery(f)` test for empty.
  `addOrCondition` binds to the condition it is called on: an encoded query is clearer.
- Always `setLimit`; on a large table (`task` and its children, `cmdb_ci*`, `sys_attachment`, …) a literal of at most 10000, never a
  variable. To page there: `setNoCount()`, then `chooseWindow(0, 1000)`. `CONTAINS`, `LIKE` and `ENDSWITH` scan it whatever the limit: add
  a selective field or time range the question names. `getRowCount()` reads every matching row: count with GlideAggregate.
- `updateMultiple()`: `setValue('f', v)`, never `gr.f = v` (can hit the whole table); `'NULL'` clears, `''` does not; `setLimit`/`chooseWindow` do not cap it.
- `gr.next()` reuses one object: push values (`getValue`, `getUniqueValue`), never `gr` or an element (`gr.sys_id`, `gr.caller_id`): all would be the last row.

## GlideAggregate: counts and groups

```js
var byState = {};
var ga = new GlideAggregate('incident');
ga.addEncodedQuery('active=true');
ga.addAggregate('COUNT');
ga.groupBy('state');
ga.query();
while (ga.next()) {
  byState[ga.getDisplayValue('state')] = Number(ga.getAggregate('COUNT'));
}
var last = new GlideAggregate('incident');
last.addAggregate('MAX', 'sys_updated_on');
last.setGroup(false);
last.query();
var updated = last.next() ? last.getAggregate('MAX', 'sys_updated_on') : null;
return { lastUpdated: updated, activeByState: byState };
```

- `getAggregate(...)` returns a **string**: `Number(...)` for `COUNT`, `SUM` and `AVG`; a `MAX` or
  `MIN` of a date is UTC `yyyy-MM-dd HH:mm:ss` text. A `COUNT` without a field is one row (`'0'` when nothing matches).
  An aggregate on a field (`MAX`, `MIN`, `SUM`, `AVG`, `COUNT(DISTINCT)`) **groups by that field** unless you call `setGroup(false)`, and
  `orderBy(f)` groups by `f`, a `COUNT` too: one `next()` reads the first group. For a total, use no `orderBy`, or call `setGroup(false)`.
- Read an aggregate with the arguments that added it. In a group loop, `getValue('f')` is the
  group's stored value, `getDisplayValue('f')` its label; `orderByAggregate('COUNT')` sorts groups.

## Encoded queries

`gr.addEncodedQuery(q)` and `A4S.count(table, q)` take the string the list view builds (filter,
then right-click the breadcrumb, "Copy query").

| Part | Meaning |
|---|---|
| `a=1^b=2` | AND |
| `a=1^ORa=2` | OR, binding to the condition before it |
| `a=1^NQb=2` | a new query: (a=1) OR (b=2) |
| `f!=x`, `f>x`, `f<=x` | comparison (dates compare as `yyyy-MM-dd HH:mm:ss` UTC) |
| `fINa,b,c`, `fNOT INa,b` | one of a list |
| `fSTARTSWITHx`, `fLIKEx`, `fNOT LIKEx` | text match (`LIKE` is "contains") |
| `fISEMPTY`, `fISNOTEMPTY` | empty or not |
| `ref.field=x` | dot-walk through a reference (`caller_id.user_name=abel.tuter`) |
| `ORDERBYf`, `ORDERBYDESCf` | sort |

- Values are stored values: choice **values** (`state=2`, not `In Progress`), reference
  **sys_ids** (or dot-walk to a readable field), booleans `true`/`false`.
- An unknown field is dropped silently and the query matches **every** record. Check names
  with `kb` and test the filter with a count before using it for anything else.
- `javascript:` runs on the instance: one allow-listed read-only date or user helper call with literal arguments
  passes (`javascript:gs.daysAgoStart(7)`, `gs.getUserID()`); else `EXEC-QUERY-SCRIPT` (X), refused on protected; its writes need their flags too.

## GlideDateTime

```js
var since = new GlideDateTime();
since.addDaysUTC(-30);
var ga = new GlideAggregate('incident');
ga.addQuery('sys_created_on', '>=', since.getValue());
ga.addAggregate('COUNT');
ga.query();
var created = ga.next() ? Number(ga.getAggregate('COUNT')) : 0;
return { since: since.getValue(), now: new GlideDateTime().getDisplayValue(), created: created };
```

- `new GlideDateTime()` is now. `getValue()` is UTC `yyyy-MM-dd HH:mm:ss`: use it in queries
  and comparisons. `getDisplayValue()` is the user's time zone and date format: use it only to
  show a value, never to query or parse.
- `new GlideDateTime('2026-01-31 23:00:00')` and `setValue(...)` read UTC;
  `setDisplayValue(...)` reads the user's zone and format.
- Compare with `before`, `after`, `compareTo`, or `getNumericValue()` (ms since 1970), not
  with the display text. `GlideDateTime.subtract(a, b)` is a GlideDuration.
- `addDaysUTC` / `addSeconds` move by UTC time; `addDaysLocalTime` keeps local clock time
  across a DST change. `gs.nowDateTime()` is a display value (user zone): avoid it.
- A date-only field (`glide_date`) holds `yyyy-MM-dd` with no time zone: compare dates as text there, or with `GlideDate`.

## Values: getValue, getDisplayValue, elements

```js
var gr = new GlideRecord('incident');
if (!gr.get('number', 'INC0010001')) return null;
return {
  state: gr.getValue('state'),
  stateLabel: gr.getDisplayValue('state'),
  callerId: gr.getValue('caller_id'),
  caller: gr.getDisplayValue('caller_id'),
  callerName: gr.getElement('caller_id').getDisplayValue(),
  hasCategory: !gr.getElement('category').nil(),
  isNew: gr.getValue('state') === '1'
};
```

- `gr.f` is a **GlideElement**, not a value: `gr.state === '2'` is always false, `==` only
  works by accident. Read `gr.getValue('f')` (a string, `null` when empty) and compare strings.
- `getValue`: stored value (choice value, sys_id, UTC date, `'1'`/`'0'` for a boolean).
  `getDisplayValue`: label, referenced record's display value, user-zone date.
- `gr.getDisplayValue()` with no argument is the record's display field (e.g. the number).
- Test empty with `gr.getElement('f').nil()` or `gr.getValue('f') === null`.

## ES5 traps

- Missing at run time (`TypeError: Cannot find function`): `includes`, `startsWith`,
  `endsWith`, `find`, `findIndex`, `Array.from`, `Object.assign`, `Object.values`,
  `Object.entries`, `padStart`, `repeat`, `Map`, `Set`, `Promise`, `Symbol`. Use `indexOf`,
  loops, `for (var k in o)` with `o.hasOwnProperty(k)`, `Object.keys`.
- Syntax refused: `let`, `const`, arrow functions, template literals, classes, destructuring,
  default parameters, spread, `for…of`, `?.`, `??`.
- Reserved words as keys must be quoted: `{ 'class': x, 'default': y }`, `o['delete']`.
- `var` is function-scoped: a closure in a loop sees the last value. Use a helper function.
- Platform strings may be Java strings: `String(x)` before `===`, `switch` or a JSON key.
- `parseInt(x, 10)` (always the radix); `Number(x)` for counts. No `console`: return data
  (or `gs.info(...)`).
