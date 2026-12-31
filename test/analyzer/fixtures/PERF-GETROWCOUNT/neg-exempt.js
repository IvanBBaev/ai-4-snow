// target: es5 global
// What PERF-UNBOUNDED-QUERY exempts, a count of its rows is exempt from too (FIX-027).
// expect-none
var byId = new GlideRecord('incident');
byId.addQuery('sys_id', A4S.params.id);
byId.query();
var n = byId.getRowCount();
var byNumber = new GlideRecord('incident');
byNumber.addQuery('number', 'IN', A4S.params.numbers);
byNumber.query();
n += byNumber.getRowCount();
var page = new GlideRecord('incident');
page.addQuery('active', true);
page.setLimit(10);
page.query();
n += page.getRowCount();
var one = new GlideRecord('incident');
one.get(A4S.params.id);
return n + one.getRowCount();
