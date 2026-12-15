// target: es2021 global
// FIX-006: a function that may run more than once repeats its parameters too: a write in a
// later default value reaches the query of an earlier one on the next call.
var gr = new GlideRecord('syslog');
gr.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
// expect: PERF-HUGE-TABLE@+1
function run(a = gr.query(), b = (gr = new GlideRecord('syslog'))) {
  return [a, b];
}
run();
run();
// A window in a default value, a destructuring default or an optional call may not run.
var logs = new GlideRecord('syslog');
function readLogs(a = logs.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1))) {
  // expect: PERF-HUGE-TABLE@+1
  logs.query();
  return a;
}
readLogs(1);
var events = new GlideRecord('sysevent');
var { since = events.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1)) } = A4S.params;
// expect: PERF-HUGE-TABLE@+1
events.query();
var queue = new GlideRecord('ecc_queue');
A4S.params.x?.toString(queue.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1)));
// expect: PERF-HUGE-TABLE@+1
queue.query();
// An OR alternative added through an optional chain makes the window one alternative.
var either = new GlideRecord('syslog');
either.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1))?.addOrCondition('level', 2);
// expect: PERF-HUGE-TABLE@+1
either.query();
var maybe = new GlideRecord('syslog');
maybe?.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1)).addOrCondition('level', 2);
// expect: PERF-HUGE-TABLE@+1
maybe.query();
// A generator's body runs at next(), not at its call.
var mail = new GlideRecord('sys_email');
function* readMail() {
  // expect: PERF-HUGE-TABLE@+1
  mail.query();
}
mail.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
var it = readMail();
mail = new GlideRecord('sys_email');
it.next();
return [either.next(), maybe.next(), gr.next(), logs.next(), events.next(), queue.next(), since, mail.next()];
