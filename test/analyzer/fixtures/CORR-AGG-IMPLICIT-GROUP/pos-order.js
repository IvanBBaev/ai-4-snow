// target: es5 global
// B-031: orderBy() adds its field to the groups, a COUNT's too, so one next() reads the first group
// only: ordering is no choice of groups.
var out = {};
var count = new GlideAggregate('incident');
count.addQuery('active', true);
count.addAggregate('COUNT');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
count.orderBy('state');
count.query();
out.count = count.next() ? Number(count.getAggregate('COUNT')) : 0;

// One finding per record, at its first ordering; setGroup(true) leaves the grouping on.
var twice = new GlideAggregate('incident');
twice.addAggregate('COUNT');
twice.setGroup(true);
// expect: CORR-AGG-IMPLICIT-GROUP@+1
twice.orderByDesc('priority');
twice.orderBy('state');
twice.query();
if (twice.next()) out.twice = twice.getAggregate('COUNT');

// A computed method name the analyzer can read, a field it cannot, an aliased class.
var how = 'order' + 'By';
var named = new GlideAggregate('incident');
named.addAggregate('COUNT');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
named[how]('state');
named.query();
out.named = named.next() ? named.getAggregate('COUNT') : '0';
var field = new GlideAggregate('incident');
field.addAggregate('COUNT(DISTINCT)', 'caller_id');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
field.orderBy(A4S.params.sort);
field.query();
out.field = field.next() ? field.getAggregate('COUNT(DISTINCT)', 'caller_id') : '0';
var Aggregate = GlideAggregate;
var aliased = new Aggregate('incident');
aliased.addAggregate(A4S.params.kind, 'reassignment_count');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
aliased.orderBy('state');
aliased.query();
out.aliased = aliased.next() ? aliased.getAggregate(A4S.params.kind, 'reassignment_count') : null;

// The whole read in a helper, called for each table.
function total(table) {
  var ga = new GlideAggregate(table);
  ga.addAggregate('COUNT');
  // expect: CORR-AGG-IMPLICIT-GROUP@+1
  ga.orderBy('sys_created_on');
  ga.query();
  return ga.next() ? Number(ga.getAggregate('COUNT')) : 0;
}
out.incidents = total('incident');
out.problems = total('problem');

// setGroup(false) after query() is too late.
var late = new GlideAggregate('incident');
late.addAggregate('COUNT');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
late.orderBy('state');
late.query();
// expect: CORR-QUERY-ORDER@+1
late.setGroup(false);
out.late = late.next() ? late.getAggregate('COUNT') : '0';

// An encoded query beside orderBy(), empty or ordered, excuses nothing.
var empty = new GlideAggregate('incident');
empty.addEncodedQuery('');
empty.addAggregate('COUNT');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
empty.orderBy('state');
empty.query();
out.empty = empty.next() ? empty.getAggregate('COUNT') : '0';
var both = new GlideAggregate('incident');
both.addEncodedQuery('active=true^ORDERBYnumber');
both.addAggregate('COUNT');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
both.orderBy('state');
both.query();
out.both = both.next() ? both.getAggregate('COUNT') : '0';

// An aggregate on a field is reported where it is added, whatever orders its groups.
var newest = new GlideAggregate('incident');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
newest.addAggregate('MAX', 'opened_at');
newest.orderByDesc('opened_at');
newest.query();
out.newest = newest.next() ? newest.getAggregate('MAX', 'opened_at') : null;
var sum = new GlideAggregate('incident');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
sum.addAggregate('SUM', 'reassignment_count');
sum.orderBy('');
sum.query();
out.sum = sum.next() ? Number(sum.getAggregate('SUM', 'reassignment_count')) : 0;

// ORDERBY in an encoded query leaves the aggregate's own field grouping the rows: another field's
// order, or the wrong end of its own, does not put the total first.
var encoded = new GlideAggregate('incident');
encoded.addEncodedQuery('active=true^ORDERBYpriority');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
encoded.addAggregate('MAX', 'opened_at');
encoded.query();
out.encoded = encoded.next() ? encoded.getAggregate('MAX', 'opened_at') : null;
var oldest = new GlideAggregate('incident');
oldest.addEncodedQuery('active=true^ORDERBYopened_at');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
oldest.addAggregate('MAX', 'opened_at');
oldest.query();
out.oldest = oldest.next() ? oldest.getAggregate('MAX', 'opened_at') : null;

// Nor does the MIN's own order: where a row has the field empty, its group comes first (FIX-320).
var least = new GlideAggregate('incident');
least.addEncodedQuery('active=true^ORDERBYopened_at');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
least.addAggregate('MIN', 'opened_at');
least.query();
out.least = least.next() ? least.getAggregate('MIN', 'opened_at') : null;
var leastOnly = new GlideAggregate('incident');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
leastOnly.addAggregate('min', 'opened_at');
leastOnly.addEncodedQuery('ORDERBYopened_at');
leastOnly.setGroup(true);
leastOnly.query();
if (leastOnly.next()) out.leastOnly = leastOnly.getAggregate('MIN', 'opened_at');
// A field the analyzer cannot read: no order puts a MIN or a SUM first, and an ascending one no MAX.
var leastAny = new GlideAggregate('incident');
leastAny.addEncodedQuery('active=true^ORDERBYopened_at');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
leastAny.addAggregate('MIN', A4S.params.field);
leastAny.query();
out.leastAny = leastAny.next() ? leastAny.getAggregate('MIN', A4S.params.field) : null;
var sumAny = new GlideAggregate('incident');
sumAny.addEncodedQuery('active=true^ORDERBYDESCreassignment_count');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
sumAny.addAggregate('SUM', A4S.params.field);
sumAny.query();
out.sumAny = sumAny.next() ? sumAny.getAggregate('SUM', A4S.params.field) : null;
var mostAny = new GlideAggregate('incident');
mostAny.addEncodedQuery('active=true^ORDERBYopened_at');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
mostAny.addAggregate('MAX', A4S.params.field);
mostAny.query();
out.mostAny = mostAny.next() ? mostAny.getAggregate('MAX', A4S.params.field) : null;
// Nor does a descending order by another field put a MAX first.
var mostOther = new GlideAggregate('incident');
mostOther.addEncodedQuery('active=true^ORDERBYDESCpriority');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
mostOther.addAggregate('MAX', 'opened_at');
mostOther.query();
out.mostOther = mostOther.next() ? mostOther.getAggregate('MAX', 'opened_at') : null;

// Another path that shares the first segment, or only its start, is not the group's field.
var email = new GlideAggregate('incident');
email.addAggregate('COUNT');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
email.orderBy('caller_id.user_name');
email.query();
if (email.next()) out.email = [String(email.caller_id.email), email.getAggregate('COUNT')];
var caller = new GlideAggregate('incident');
caller.addAggregate('COUNT');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
caller.orderBy('caller_id.user_name');
caller.query();
if (caller.next()) out.caller = [String(caller.caller_id), caller.getAggregate('COUNT')];

// The order's group is read, but the aggregated field groups the rows too: not that group's MAX.
var perState = new GlideAggregate('incident');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
perState.addAggregate('MAX', 'opened_at');
perState.orderBy('state');
perState.query();
if (perState.next()) out.perState = [perState.getValue('state'), perState.getAggregate('MAX', 'opened_at')];
var perStateEncoded = new GlideAggregate('incident');
perStateEncoded.addEncodedQuery('active=true^ORDERBYstate');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
perStateEncoded.addAggregate('AVG', 'reassignment_count');
perStateEncoded.query();
if (perStateEncoded.next()) out.perStateEncoded = [String(perStateEncoded.state), perStateEncoded.getAggregate('AVG', 'reassignment_count')];
var perStateAny = new GlideAggregate('incident');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
perStateAny.addAggregate('SUM', A4S.params.field);
perStateAny.orderBy('state');
perStateAny.query();
if (perStateAny.next()) out.perStateAny = [perStateAny.getValue('state'), perStateAny.getAggregate('SUM', A4S.params.field)];
// Two orderings make a group of both fields: a read of one names no whole group. The finding is at
// the first ordering the script does not read.
var partly = new GlideAggregate('incident');
partly.addAggregate('COUNT');
partly.orderBy('state');
// expect: CORR-AGG-IMPLICIT-GROUP@+1
partly.orderBy('priority');
partly.query();
if (partly.next()) out.partly = [partly.getValue('state'), partly.getAggregate('COUNT')];
return out;
