// target: es5 global
// B-272 (OD-61): only a literal limit or window of at most 10 000 rows bounds a read, and a
// condition that matches inside a value reads the table whatever the limit.
var most = new GlideRecord('task');
most.addQuery('state', 3);
most.setLimit(500000);
// expect: PERF-HOT-TABLE-SCAN@+1
most.query();
var some = new GlideRecord('task');
some.addQuery('state', 3);
some.setLimit(A4S.params.max);
// expect: PERF-HOT-TABLE-SCAN@+1
some.query();
var page = new GlideRecord('task');
page.addQuery('state', 3);
page.chooseWindow(0, 5000);
// expect: PERF-HOT-TABLE-SCAN@+1
page.query();
var word = new GlideRecord('task');
word.addQuery('short_description', 'CONTAINS', 'vpn');
word.setLimit(10);
// expect: PERF-HOT-TABLE-SCAN@+1
word.query();
// expect: PERF-HOT-TABLE-SCAN@+1
var total = new GlideQuery('sys_attachment').where('content_type', 'application/pdf').limit(10).count();
return [most.next(), some.next(), page.next(), word.next(), total];
