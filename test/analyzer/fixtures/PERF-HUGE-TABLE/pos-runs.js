// target: es5 global
// FIX-006: a query in a function runs where the function is called, not where it is written.
// A write after the function, before its call, reaches the query.
var a = new GlideRecord('syslog');
a.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
function readA() {
  // expect: PERF-HUGE-TABLE@+1
  a.query();
}
a = new GlideRecord('syslog');
readA();
// So does a function that writes the variable and runs before that call.
var b = new GlideRecord('syslog');
b.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
function readB() {
  // expect: PERF-HUGE-TABLE@+1
  b.query();
}
function resetB() {
  b = new GlideRecord('syslog');
}
resetB();
readB();
// A window after the call does not limit the query, even when it is written before the function.
var c = new GlideRecord('sysevent');
readC();
c = new GlideRecord('sysevent');
c.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
function readC() {
  // expect: PERF-HUGE-TABLE@+1
  c.query();
}
// A function that queries and then writes the variable runs more than once: called twice, in a
// loop, or as a callback; the write reaches its next query.
var d = new GlideRecord('syslog');
d.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
function readD() {
  // expect: PERF-HUGE-TABLE@+1
  d.query();
  d = new GlideRecord('syslog');
}
readD();
readD();
var e = new GlideRecord('ecc_queue');
e.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
function readE() {
  // expect: PERF-HUGE-TABLE@+1
  e.query();
  e = new GlideRecord('ecc_queue');
}
for (var i = 0; i < 2; i++) readE();
var f = new GlideRecord('sys_email');
f.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
function readF() {
  // expect: PERF-HUGE-TABLE@+1
  f.query();
  f = new GlideRecord('sys_email');
}
[1, 2].forEach(function () {
  readF();
});
// The same with the write in a helper called after the query.
var g = new GlideRecord('syslog');
g.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
function resetG() {
  g = new GlideRecord('syslog');
}
function readG() {
  // expect: PERF-HUGE-TABLE@+1
  g.query();
  resetG();
}
readG();
readG();
// A write between two calls of the function reaches the second.
var h = new GlideRecord('sysevent');
h.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
function readH() {
  // expect: PERF-HUGE-TABLE@+1
  h.query();
}
readH();
h = new GlideRecord('sysevent');
readH();
// In nested loops, a write in the inner one makes a fresh record on its next turn: a window
// added in the outer loop, before the inner one, does not limit that query.
var n = new GlideRecord('syslog');
for (var j = 0; j < 2; j++) {
  n.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  for (var k = 0; k < 2; k++) {
    // expect: PERF-HUGE-TABLE@+1
    n.query();
    n = new GlideRecord('syslog');
  }
}
// A window in an `if` the call is not in does not limit the query.
var m = new GlideRecord('syslog');
if (A4S.params.recent) m.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
function readM() {
  // expect: PERF-HUGE-TABLE@+1
  m.query();
}
readM();
// A function that calls itself runs more than once, through its own name, `.call` on it or
// `arguments` (`arguments.callee`, or `arguments` kept in a variable).
var p = new GlideRecord('syslog');
p.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
(function page(n) {
  // expect: PERF-HUGE-TABLE@+1
  p.query();
  if (n < 3) {
    p = new GlideRecord('syslog');
    page(n + 1);
  }
})(0);
var q = new GlideRecord('syslog');
q.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
(function more(n) {
  // expect: PERF-HUGE-TABLE@+1
  q.query();
  q = new GlideRecord('syslog');
  if (n) more.call(null, n - 1);
}).call(null, 3);
var r = new GlideRecord('sysevent');
r.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
(function (n) {
  // expect: PERF-HUGE-TABLE@+1
  r.query();
  r = new GlideRecord('sysevent');
  if (n) arguments.callee(n - 1);
})(3);
var t = new GlideRecord('syslog');
t.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
(function (n) {
  var self = arguments;
  // expect: PERF-HUGE-TABLE@+1
  t.query();
  t = new GlideRecord('syslog');
  if (n) self.callee(n - 1);
})(3);
// A window in the `for` update of a loop that may run no time may not run.
var u = new GlideRecord('sysevent');
for (var w = 0; w < A4S.params.n; w++, u.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1))) {}
// expect: PERF-HUGE-TABLE@+1
u.query();
// `^OR` split over three pieces is still an alternative.
var split = new GlideRecord('syslog');
split.addEncodedQuery('level=2^' + 'OR' + 'sys_created_on>' + A4S.params.since);
// expect: PERF-HUGE-TABLE@+1
split.query();
// A window field inside a value, or after an operand the analyzer does not know, is no condition.
var inValue = new GlideRecord('syslog');
inValue.addEncodedQuery('messageLIKEsys_created_on>=' + A4S.params.since);
// expect: PERF-HUGE-TABLE@+1
inValue.query();
var afterUnknown = new GlideRecord('syslog');
afterUnknown.addEncodedQuery('messageLIKE' + A4S.params.text + 'sys_created_on>=1');
// expect: PERF-HUGE-TABLE@+1
afterUnknown.query();
// A known `^OR` after the window, past an unknown value, makes the window an alternative; an
// escaped caret (`^^`) is part of a value; an unknown operand where a term starts may hold `^NQ`;
// so may one after a trailing `^`.
var orAfter = new GlideRecord('syslog');
orAfter.addEncodedQuery('sys_created_on>=' + A4S.params.since + '^ORlevel=2');
// expect: PERF-HUGE-TABLE@+1
orAfter.query();
// expect: PERF-HUGE-TABLE@+1
var orCount = A4S.count('syslog', 'sys_created_on>=' + A4S.params.since + '^ORlevel=2');
var escaped = new GlideRecord('syslog');
escaped.addEncodedQuery('messageLIKEa^^sys_created_on>=' + A4S.params.since);
// expect: PERF-HUGE-TABLE@+1
escaped.query();
var base = new GlideRecord('syslog');
base.addEncodedQuery(A4S.params.base + '^sys_created_on>=' + A4S.params.since);
// expect: PERF-HUGE-TABLE@+1
base.query();
var extra = new GlideRecord('syslog');
extra.addEncodedQuery('sys_created_on>=' + A4S.params.since + '^' + A4S.params.extra);
// expect: PERF-HUGE-TABLE@+1
extra.query();
// An OR term after an ORDERBY term is still an alternative of the window.
var sortedOr = new GlideRecord('syslog');
sortedOr.addEncodedQuery('sys_created_on>=' + A4S.params.since + '^ORDERBYDESCsys_created_on^ORlevel=2');
// expect: PERF-HUGE-TABLE@+1
sortedOr.query();
// An OR added to an encoded condition's value may make the window one alternative.
var orCondition = new GlideRecord('syslog');
orCondition.addQuery('sys_created_on>=javascript:gs.hoursAgoStart(1)').addOrCondition('level', 2);
// expect: PERF-HUGE-TABLE@+1
orCondition.query();
// A condition whose value is kept or passed on may get an OR the analyzer does not see.
var kept = new GlideRecord('syslog');
var keptCondition = kept.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1)).addOrCondition('level', 2);
// expect: PERF-HUGE-TABLE@+1
kept.query();
var mail = new GlideRecord('sys_email');
var recentMail = mail.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));
recentMail.addOrCondition('sys_created_on', '>=', gs.daysAgoStart(7)).addOrCondition('type', 'send-failed');
// expect: PERF-HUGE-TABLE@+1
mail.query();
// An operator the analyzer cannot read, or one that compares two fields of a row, bounds nothing.
var anyOp = new GlideRecord('syslog');
anyOp.addQuery('sys_created_on', A4S.params.op || '>=', gs.hoursAgoStart(1));
// expect: PERF-HUGE-TABLE@+1
anyOp.query();
var fieldOp = new GlideRecord('syslog');
fieldOp.addQuery('sys_created_on', 'LT_OR_EQUALS_FIELD', 'sys_updated_on');
// expect: PERF-HUGE-TABLE@+1
fieldOp.query();
var sameAs = new GlideRecord('syslog');
sameAs.addEncodedQuery('sys_created_onSAMEASsys_updated_on');
// expect: PERF-HUGE-TABLE@+1
sameAs.query();
var unknownOp = new GlideRecord('syslog');
unknownOp.addQuery('sys_created_on', 'AFTER', gs.hoursAgoStart(1));
// expect: PERF-HUGE-TABLE@+1
unknownOp.query();
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', A4S.params.op, gs.hoursAgoStart(1)).select('message').toArray(10);
// A pattern, a part of a date, a change, DYNAMIC or INSTANCEOF is no comparison with a value.
var byOp0 = new GlideRecord('syslog');
byOp0.addQuery('sys_created_on', 'LIKE', '2026');
// expect: PERF-HUGE-TABLE@+1
byOp0.query();
var byOp1 = new GlideRecord('syslog');
byOp1.addQuery('sys_created_on', 'STARTSWITH', '2026');
// expect: PERF-HUGE-TABLE@+1
byOp1.query();
var byOp2 = new GlideRecord('syslog');
byOp2.addQuery('sys_created_on', 'ENDSWITH', '2026');
// expect: PERF-HUGE-TABLE@+1
byOp2.query();
var byOp3 = new GlideRecord('syslog');
byOp3.addQuery('sys_created_on', 'CHANGESFROM', '2026');
// expect: PERF-HUGE-TABLE@+1
byOp3.query();
var byOp4 = new GlideRecord('syslog');
byOp4.addQuery('sys_created_on', 'INSTANCEOF', '2026');
// expect: PERF-HUGE-TABLE@+1
byOp4.query();
var byOp5 = new GlideRecord('syslog');
byOp5.addQuery('sys_created_on', 'DATEPART', '2026');
// expect: PERF-HUGE-TABLE@+1
byOp5.query();
var byEncoded0 = new GlideRecord('syslog');
byEncoded0.addEncodedQuery('sys_created_onLIKE2026');
// expect: PERF-HUGE-TABLE@+1
byEncoded0.query();
var byEncoded1 = new GlideRecord('syslog');
byEncoded1.addEncodedQuery('sys_created_onDYNAMIC1234');
// expect: PERF-HUGE-TABLE@+1
byEncoded1.query();
var byEncoded2 = new GlideRecord('syslog');
byEncoded2.addEncodedQuery('sys_created_onCHANGESTO2026');
// expect: PERF-HUGE-TABLE@+1
byEncoded2.query();
var byEncoded3 = new GlideRecord('syslog');
byEncoded3.addEncodedQuery('sys_created_onDATEPARTMonday@dayofweek');
// expect: PERF-HUGE-TABLE@+1
byEncoded3.query();
var byEncoded4 = new GlideRecord('syslog');
byEncoded4.addEncodedQuery('sys_created_onINSTANCEOFx');
// expect: PERF-HUGE-TABLE@+1
byEncoded4.query();
// A key set holds only with every key of it, each by `=` or `IN` with a value.
var oneKey = new GlideRecord('sys_audit');
oneKey.addEncodedQuery('documentkey=' + A4S.params.id + '^ORDERBYDESCsys_created_on');
// expect: PERF-HUGE-TABLE@+1
oneKey.query();
var rangeKeys = new GlideRecord('sys_audit');
rangeKeys.addQuery('tablename', '>', 'a');
rangeKeys.addQuery('documentkey', '>', 'a');
// expect: PERF-HUGE-TABLE@+1
rangeKeys.query();
var rangeKeysEncoded = new GlideRecord('sys_audit');
rangeKeysEncoded.addEncodedQuery('tablename>' + A4S.params.t + '^documentkey>' + A4S.params.id);
// expect: PERF-HUGE-TABLE@+1
rangeKeysEncoded.query();
// A window with no value, and an operator in lower case (whether the platform reads it is not known).
var noValue = new GlideRecord('syslog');
noValue.addQuery('sys_created_on', '>=', '');
// expect: PERF-HUGE-TABLE@+1
noValue.query();
var nullValue = new GlideRecord('syslog');
nullValue.addQuery('sys_created_on', '>=', null);
// expect: PERF-HUGE-TABLE@+1
nullValue.query();
var undefinedValue = new GlideRecord('syslog');
undefinedValue.addQuery('sys_created_on', undefined);
// expect: PERF-HUGE-TABLE@+1
undefinedValue.query();
var emptyEncoded = new GlideRecord('syslog');
emptyEncoded.addEncodedQuery('sys_created_on>=');
// expect: PERF-HUGE-TABLE@+1
emptyEncoded.query();
var emptyBuilt = new GlideRecord('syslog');
emptyBuilt.addEncodedQuery('sys_created_on>=^level=' + A4S.params.level);
// expect: PERF-HUGE-TABLE@+1
emptyBuilt.query();
var doubleEquals = new GlideRecord('syslog');
doubleEquals.addEncodedQuery('sys_created_on==2026-01-01');
// expect: PERF-HUGE-TABLE@+1
doubleEquals.query();
var lowerCase = new GlideRecord('syslog');
lowerCase.addQuery('sys_created_on', 'between', A4S.params.range);
// expect: PERF-HUGE-TABLE@+1
lowerCase.query();
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', '>=', '').select('message').toArray(10);
// A field argument holds a field name, never a condition.
var fieldText = new GlideRecord('syslog');
fieldText.addQuery('sys_created_on>=' + A4S.params.since, 'y');
// expect: PERF-HUGE-TABLE@+1
fieldText.query();
var fieldTextAudit = new GlideRecord('sys_audit');
fieldTextAudit.addQuery('tablename=' + A4S.params.t + '^documentkey=' + A4S.params.id, '=', 'y');
// expect: PERF-HUGE-TABLE@+1
fieldTextAudit.query();
var voidValue = new GlideRecord('syslog');
voidValue.addQuery('sys_created_on', '>=', void 0);
// expect: PERF-HUGE-TABLE@+1
voidValue.query();
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').getBy({ sys_created_on: '' }, ['message']);
var getEmpty = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
getEmpty.get('sys_created_on', null);
var builtOp = new GlideRecord('syslog');
builtOp.addEncodedQuery('sys_created_onINSTANCEOF' + A4S.params.since);
// expect: PERF-HUGE-TABLE@+1
builtOp.query();
// expect: PERF-HUGE-TABLE@+1
new GlideQuery('syslog').where('sys_created_on', 'LIKE', '2026').select('message').toArray(10);
// A write after the call, in the loop around it, reaches the query on the loop's next turn.
var late = new GlideRecord('incident');
function readLate() {
  // expect: PERF-HUGE-TABLE@+1
  late.query();
}
for (var turn = 0; turn < 3; turn++) {
  readLate();
  late = new GlideRecord('syslog');
}
return [byOp0.next(), byOp1.next(), byOp2.next(), byOp3.next(), byOp4.next(), byOp5.next(), byEncoded0.next(), byEncoded1.next(), byEncoded2.next(), byEncoded3.next(), byEncoded4.next(), builtOp.next(), anyOp.next(), fieldOp.next(), sameAs.next(), unknownOp.next(), mail.next(), keptCondition, kept.next(), sortedOr.next(), orCondition.next(), orCount, orAfter.next(), escaped.next(), base.next(), extra.next(), p.next(), q.next(), r.next(), t.next(), u.next(), inValue.next(), afterUnknown.next(), a.next(), b.next(), c.next(), d.next(), e.next(), f.next(), g.next(), h.next(), n.next(), m.next(), split.next()];
