// target: es5 global
// FIX-006: each query is judged on its own filter (RETRO-7ba8d03, finding 1).
// A reused variable: the window of the earlier query does not limit the later one.
var logs = new GlideRecord('syslog');
logs.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
logs.query();
logs = new GlideRecord('syslog');
logs.addQuery('level', 2);
// expect: PERF-HUGE-TABLE@+1
logs.query();
// A window added after query() does not limit it.
var events = new GlideRecord('sysevent');
events.addQuery('state', 'ready');
// expect: PERF-HUGE-TABLE@+1
events.query();
events.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
// A window inside an `if` the query is outside of does not limit it.
var queue = new GlideRecord('ecc_queue');
if (A4S.params.recent) queue.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
// expect: PERF-HUGE-TABLE@+1
queue.query();
// Nor one in a function the query does not run in.
var mail = new GlideRecord('sys_email');
function recent() {
  mail.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
}
// expect: PERF-HUGE-TABLE@+1
mail.query();
// An ORDERBY on the window field in a concatenated encoded query is no condition.
var sorted = new GlideRecord('syslog');
sorted.addEncodedQuery('level=2^ORDERBYsys_created_on' + A4S.params.more);
// expect: PERF-HUGE-TABLE@+1
sorted.query();
var grouped = new GlideAggregate('syslog');
grouped.addEncodedQuery('GROUPBYsys_created_on^level=' + A4S.params.level);
// expect: PERF-HUGE-TABLE@+1
grouped.query();
// A window field named with no operator after it is no condition either.
var named = new GlideRecord('sysevent');
named.addEncodedQuery('sys_created_on' + A4S.params.rest);
// expect: PERF-HUGE-TABLE@+1
named.query();
// `^OR` makes the window an alternative; `^NQ` adds a query with no window.
var either = new GlideRecord('syslog');
either.addEncodedQuery('level=2^ORsys_created_on>' + A4S.params.since);
// expect: PERF-HUGE-TABLE@+1
either.query();
var another = new GlideRecord('syslog');
another.addEncodedQuery('sys_created_on>' + A4S.params.since + '^NQlevel=2');
// expect: PERF-HUGE-TABLE@+1
another.query();
// A conditional write makes a fresh record: the window before it may not hold.
var fresh = new GlideRecord('sysevent');
fresh.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
if (A4S.params.reset) fresh = new GlideRecord('sysevent');
// expect: PERF-HUGE-TABLE@+1
fresh.query();
// A write in a function may run at any time before the query.
var shared = new GlideRecord('syslog');
shared.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
reset();
// expect: PERF-HUGE-TABLE@+1
shared.query();
function reset() {
  shared = new GlideRecord('syslog');
}
// A write later in a loop reaches the query on the loop's next turn.
var turn = new GlideRecord('ecc_queue');
turn.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
for (var i = 0; i < 3; i++) {
  // expect: PERF-HUGE-TABLE@+1
  turn.query();
  turn = new GlideRecord('ecc_queue');
}
// An array callback is a loop too: the write reaches the query in the next callback.
var each = new GlideRecord('syslog');
each.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
[1, 2, 3].forEach(function () {
  // expect: PERF-HUGE-TABLE@+1
  each.query();
  each = new GlideRecord('syslog');
});
// `^OR` split over two pieces, or held in a variable, is still an alternative.
var split = new GlideRecord('syslog');
split.addEncodedQuery('level=2^OR' + 'sys_created_on>' + A4S.params.since);
// expect: PERF-HUGE-TABLE@+1
split.query();
var or = '^OR';
var joined = new GlideRecord('syslog');
joined.addEncodedQuery('level=2' + or + 'sys_created_on>' + A4S.params.since);
// expect: PERF-HUGE-TABLE@+1
joined.query();
// Two queries on one record: the first has no window yet.
var twice = new GlideRecord('syslog');
// expect: PERF-HUGE-TABLE@+1
twice.query();
twice.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
twice.query();
return [logs.next(), events.next(), queue.next(), mail.next(), sorted.next(), grouped.next(), named.next(), twice.next(), recent, either.next(), another.next(), fresh.next(), shared.next(), turn.next(), each.next(), split.next(), joined.next()];
