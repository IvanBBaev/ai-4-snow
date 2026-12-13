// target: es5 global
// expect-none
var out = {};
// setGroup(false): one row over every match (the discovery watermark's form, B-802).
var ga = new GlideAggregate('incident');
ga.addAggregate('COUNT');
ga.addAggregate('MAX', 'sys_updated_on');
ga.setGroup(false);
ga.query();
if (ga.next()) out.updated = ga.getAggregate('MAX', 'sys_updated_on');

// groupBy(): one value per group, every group read.
var byCategory = new GlideAggregate('incident');
byCategory.addAggregate('MAX', 'opened_at');
byCategory.groupBy('category');
byCategory.query();
while (byCategory.next()) out[byCategory.getValue('category')] = byCategory.getAggregate('MAX', 'opened_at');

// Every implicit group, read in a loop.
var each = new GlideAggregate('incident');
each.addAggregate('SUM', 'reassignment_count');
each.query();
var sums = [];
while (each.next()) sums.push(each.getAggregate('SUM', 'reassignment_count'));
var first = new GlideAggregate('incident');
first.addAggregate('AVG', 'reassignment_count');
first.query();
for (var k = 0; k < 3 && first.next(); k++) sums.push(first.getAggregate('AVG', 'reassignment_count'));
// A next() in a helper or a callback that a loop calls reads every group too.
var paged = new GlideAggregate('incident');
paged.addAggregate('MAX', 'opened_at');
paged.query();
function more() {
  return paged.next();
}
while (more()) sums.push(paged.getAggregate('MAX', 'opened_at'));
var called = new GlideAggregate('incident');
called.addAggregate('SUM', 'reassignment_count');
called.query();
[1, 2, 3].forEach(function () {
  if (called.next()) sums.push(called.getAggregate('SUM', 'reassignment_count'));
});

// A COUNT without a field is one row; COUNT on a field is not this rule's (OD-34 names MAX, MIN,
// SUM and AVG).
var count = new GlideAggregate('incident');
count.addAggregate('COUNT');
count.query();
out.count = count.next() ? Number(count.getAggregate('COUNT')) : 0;
var callers = new GlideAggregate('incident');
callers.addAggregate('COUNT(DISTINCT)', 'caller_id');
callers.query();
out.callers = callers.next() ? callers.getAggregate('COUNT(DISTINCT)', 'caller_id') : '0';

// The script orders or chooses the groups itself, or the analyzer cannot tell.
var newest = new GlideAggregate('incident');
newest.addAggregate('MAX', 'opened_at');
newest.orderByDesc('opened_at');
newest.query();
out.newest = newest.next() ? newest.getAggregate('MAX', 'opened_at') : null;
var ordered = new GlideAggregate('incident');
ordered.addEncodedQuery('active=true^ORDERBYDESCopened_at');
ordered.addAggregate('MAX', 'opened_at');
ordered.query();
out.active = ordered.next() ? ordered.getAggregate('MAX', 'opened_at') : null;
var trend = new GlideAggregate('incident');
trend.addTrend('opened_at', 'Month');
trend.addAggregate('MAX', 'priority');
trend.query();
out.trend = trend.next() ? trend.getAggregate('MAX', 'priority') : null;
var chosen = new GlideAggregate('incident');
chosen.addAggregate('MAX', 'opened_at');
chosen.setGroup(A4S.params.grouped);
chosen.query();
out.chosen = chosen.next() ? chosen.getAggregate('MAX', 'opened_at') : null;
var dynamic = new GlideAggregate('incident');
dynamic.addAggregate(A4S.params.kind, 'opened_at');
dynamic.query();
out.dynamic = dynamic.next() ? dynamic.getAggregate(A4S.params.kind, 'opened_at') : null;
var nothing = new GlideAggregate('incident');
nothing.addAggregate('MAX', null);
nothing.query();
out.nothing = nothing.next() ? nothing.getAggregate('MAX') : null;
var unread = new GlideAggregate('incident');
unread.addAggregate('MAX', 'opened_at');
unread.query();
out.any = unread.next();

// Other code may set the grouping: the record is passed on.
function newestOf(agg) {
  agg.setGroup(false);
  agg.query();
  return agg.next() ? agg.getAggregate('MAX', 'opened_at') : null;
}
var passed = new GlideAggregate('incident');
passed.addAggregate('MAX', 'opened_at');
out.passed = newestOf(passed);
return out;
