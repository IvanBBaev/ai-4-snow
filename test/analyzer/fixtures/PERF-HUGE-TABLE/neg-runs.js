// target: es5 global
// expect-none
// FIX-006: a query in a function keeps the window added before its call.
var a = new GlideRecord('syslog');
a.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
function readA() {
  a.query();
}
readA();
readA();
// A function that writes the variable and runs only after the query's call has not run yet.
var b = new GlideRecord('syslog');
b.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
function readB() {
  b.query();
}
function resetB() {
  b = new GlideRecord('incident');
}
readB();
resetB();
// A window added after the function is written, before its call.
var c = new GlideRecord('sysevent');
function readC() {
  c.query();
}
c.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
readC();
// A window and a call in the same `if`.
var d = new GlideRecord('syslog');
function readD() {
  d.query();
}
if (A4S.params.recent) {
  d.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  readD();
}
// Through an immediately called function, `.call`, an array callback and a nested helper.
var e = new GlideRecord('ecc_queue');
e.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
(function () {
  e.query();
})();
(function () {
  e.query();
}).call(this);
[1, 2].forEach(function () {
  e.query();
});
function outer() {
  function inner() {
    e.query();
  }
  inner();
}
outer();
// A function that writes the variable again before each query.
function scan() {
  var f = new GlideRecord('syslog');
  f.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
  f.query();
  return f.next();
}
scan();
scan();
// A named function expression held in a variable, called once through the variable.
var g = new GlideRecord('syslog');
g.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
var readG = function named() {
  g.query();
};
readG();
// A window after an OR-ed pair of conditions, and before an escaped caret in a value.
var after = new GlideRecord('syslog');
after.addEncodedQuery('priority=1^ORpriority=2^sys_created_on>=' + A4S.params.since + '^^x');
after.query();
// A window with an ORDERBY after it, also past an unknown value; an escaped caret before an
// unknown value.
var latest = new GlideRecord('syslog');
latest.addEncodedQuery('sys_created_on>=' + gs.daysAgoStart(7) + '^ORDERBYDESCsys_created_on');
latest.query();
var audit = new GlideRecord('sys_audit');
audit.addEncodedQuery('tablename=incident^documentkey=' + A4S.params.id + '^ORDERBYDESCsys_created_on');
audit.query();
var caret = new GlideRecord('syslog');
caret.addEncodedQuery('sys_created_on>=' + A4S.params.since + '^messageLIKEa^^' + A4S.params.x);
caret.query();
// A condition's value thrown away is not used.
var discarded = new GlideRecord('syslog');
void discarded.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
discarded.addQuery('sys_created_on', '>=', gs.hoursAgoStart(2)), discarded.addQuery('level', 2);
discarded.query();
// Each comparison with a value bounds the rows.
var bounded0 = new GlideRecord('syslog');
bounded0.addQuery('sys_created_on', '=', gs.hoursAgoStart(1));
bounded0.query();
var bounded1 = new GlideRecord('syslog');
bounded1.addQuery('sys_created_on', '<', gs.hoursAgoStart(1));
bounded1.query();
var bounded2 = new GlideRecord('syslog');
bounded2.addQuery('sys_created_on', '<=', gs.hoursAgoStart(1));
bounded2.query();
var bounded3 = new GlideRecord('syslog');
bounded3.addQuery('sys_created_on', '>', gs.hoursAgoStart(1));
bounded3.query();
var bounded4 = new GlideRecord('syslog');
bounded4.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
bounded4.query();
var bounded5 = new GlideRecord('syslog');
bounded5.addQuery('sys_created_on', 'IN', gs.hoursAgoStart(1));
bounded5.query();
var bounded6 = new GlideRecord('syslog');
bounded6.addQuery('sys_created_on', 'BETWEEN', gs.hoursAgoStart(1));
bounded6.query();
var bounded7 = new GlideRecord('syslog');
bounded7.addQuery('sys_created_on', 'ON', gs.hoursAgoStart(1));
bounded7.query();
var bounded8 = new GlideRecord('syslog');
bounded8.addQuery('sys_created_on', 'RELATIVEGE', gs.hoursAgoStart(1));
bounded8.query();
var builtIn = new GlideRecord('syslog');
builtIn.addEncodedQuery('sys_created_onIN' + A4S.params.since);
builtIn.query();
// The last item of a sequence statement, and a `for` init, are thrown away too.
var lastItem = new GlideRecord('syslog');
lastItem.addQuery('level', 2), lastItem.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
lastItem.query();
var forInit = new GlideRecord('syslog');
for (forInit.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1)); false; ) {
  break;
}
forInit.query();
// A top-level function reached through `this` in an object's method is that object's.
var h = new GlideRecord('syslog');
h.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
function process() {
  h.query();
}
process();
var handler = {
  process: function () {},
  go: function () {
    this.process();
  },
};
handler.go();
// A field name held in a variable, joined with its operator.
var field = 'sys_created_on';
var joined = new GlideRecord('syslog');
joined.addEncodedQuery(field + '>=' + A4S.params.since);
joined.query();
return [bounded0.next(), bounded1.next(), bounded2.next(), bounded3.next(), bounded4.next(), bounded5.next(), bounded6.next(), bounded7.next(), bounded8.next(), builtIn.next(), lastItem.next(), forInit.next(), discarded.next(), latest.next(), audit.next(), caret.next(), h.next(), g.next(), after.next(), a.next(), b.next(), c.next(), d.next(), e.next(), joined.next()];
