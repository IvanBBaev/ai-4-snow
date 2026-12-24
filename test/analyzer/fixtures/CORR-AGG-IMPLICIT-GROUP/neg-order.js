// target: es5 global
// expect-none
var out = {};
// B-031: every group the ordering makes is read.
var each = new GlideAggregate('incident');
each.addAggregate('COUNT');
each.orderBy('state');
each.query();
while (each.next()) out[each.getValue('state')] = Number(each.getAggregate('COUNT'));

// setGroup(false), before or after the ordering: one row over every match.
var single = new GlideAggregate('incident');
single.addAggregate('COUNT');
single.orderBy('state');
single.setGroup(false);
single.query();
out.single = single.next() ? Number(single.getAggregate('COUNT')) : 0;
var before = new GlideAggregate('incident');
before.setGroup(false);
before.addAggregate('COUNT');
before.orderByDesc('state');
before.query();
out.before = before.next() ? Number(before.getAggregate('COUNT')) : 0;

// groupBy(): the script's own groups, and the first of them is what it asks for.
var grouped = new GlideAggregate('incident');
grouped.addAggregate('COUNT');
grouped.groupBy('category');
grouped.orderBy('category');
grouped.query();
if (grouped.next()) out.grouped = grouped.getAggregate('COUNT');
// The largest group: orderByAggregate() orders by a total.
var largest = new GlideAggregate('incident');
largest.addAggregate('COUNT');
largest.orderBy('assignment_group');
largest.orderByAggregate('COUNT');
largest.query();
if (largest.next()) out.largest = largest.getAggregate('COUNT');
// A script that reads the group's value names its group: no total.
var top = new GlideAggregate('incident');
top.addAggregate('COUNT');
top.orderBy('priority');
top.query();
if (top.next()) out.top = { priority: top.getValue('priority'), count: Number(top.getAggregate('COUNT')) };
var latest = new GlideAggregate('incident');
latest.addAggregate('MAX', 'opened_at');
latest.orderByDesc('opened_at');
latest.query();
if (latest.next()) out.latest = [String(latest.opened_at), latest.getAggregate('MAX', 'opened_at')];

// Two orderings, both read; ORDERBY in an encoded query is not known to group.
var both = new GlideAggregate('incident');
both.addAggregate('COUNT');
both.orderBy('state');
both.orderByDesc('priority');
both.orderBy('state');
both.query();
if (both.next()) out.both = [both.getValue('state'), both.getDisplayValue('priority'), both.getAggregate('COUNT')];
var sorted = new GlideAggregate('incident');
sorted.addEncodedQuery('active=true^ORDERBYpriority');
sorted.addAggregate('COUNT');
sorted.orderBy('state');
sorted.query();
if (sorted.next()) out.sorted = [sorted.getValue('state'), sorted.getAggregate('COUNT')];

// A dot-walked field read as the group: by its members, a literal key, or a key that may be it.
var walked = new GlideAggregate('incident');
walked.addAggregate('COUNT');
walked.orderBy('caller_id.user_name');
walked.query();
if (walked.next()) out.walked = [walked.caller_id.user_name.toString(), walked.getAggregate('COUNT')];
var keyed = new GlideAggregate('incident');
keyed.addAggregate('COUNT');
keyed.orderBy('caller_id.user_name');
keyed.query();
if (keyed.next()) out.keyed = [String(keyed['caller_id']['user_' + 'name']), keyed.getAggregate('COUNT')];
var element = new GlideAggregate('incident');
element.addAggregate('COUNT');
element.orderBy('caller_id.user_name');
element.query();
if (element.next()) out.element = [String(element.getElement('caller_id').user_name), element.getAggregate('COUNT')];
var maybe = new GlideAggregate('incident');
maybe.addAggregate('COUNT');
maybe.orderBy('caller_id.user_name');
maybe.query();
if (maybe.next()) out.maybe = [String(maybe.caller_id[A4S.params.key]), maybe.getAggregate('COUNT')];
// The group of a reference, read through it.
var through = new GlideAggregate('incident');
through.addAggregate('COUNT');
through.orderBy('caller_id');
through.query();
if (through.next()) out.through = [String(through.caller_id.user_name), through.getAggregate('COUNT')];

// An aggregate on a field: groupBy() gives the group's value, setGroup(false) the whole result's,
// and a script that reads both fields names the group it reads.
var perState = new GlideAggregate('incident');
perState.addAggregate('MAX', 'opened_at');
perState.groupBy('state');
perState.orderBy('state');
perState.query();
if (perState.next()) out.perState = [perState.getValue('state'), perState.getAggregate('MAX', 'opened_at')];
var whole = new GlideAggregate('incident');
whole.addAggregate('MAX', 'opened_at');
whole.orderBy('state');
whole.setGroup(false);
whole.query();
if (whole.next()) out.whole = [whole.getValue('state'), whole.getAggregate('MAX', 'opened_at')];
var pair = new GlideAggregate('incident');
pair.addEncodedQuery('active=true^ORDERBYstate');
pair.addAggregate('SUM', 'reassignment_count');
pair.query();
if (pair.next()) out.pair = [pair.getValue('state'), pair.getValue('reassignment_count'), pair.getAggregate('SUM', 'reassignment_count')];

// The MIN of the field the encoded query orders by (FIX-320): the whole result's, a group's, or every group read.
var least = new GlideAggregate('incident');
least.addEncodedQuery('active=true^ORDERBYopened_at');
least.addAggregate('MIN', 'opened_at');
least.setGroup(false);
least.query();
out.least = least.next() ? least.getAggregate('MIN', 'opened_at') : null;
var leastOf = new GlideAggregate('incident');
leastOf.addEncodedQuery('active=true^ORDERBYopened_at');
leastOf.addAggregate('MIN', 'opened_at');
leastOf.groupBy('category');
leastOf.query();
if (leastOf.next()) out.leastOf = [leastOf.getValue('category'), leastOf.getAggregate('MIN', 'opened_at')];
var leastEach = new GlideAggregate('incident');
leastEach.addEncodedQuery('active=true^ORDERBYopened_at');
leastEach.addAggregate('MIN', 'opened_at');
leastEach.query();
out.leastEach = [];
while (leastEach.next()) out.leastEach.push(leastEach.getAggregate('MIN', 'opened_at'));
// The MAX of the field the encoded query orders by, descending, may still be read so, also by a name built at run time.
var most = new GlideAggregate('incident');
most.addEncodedQuery('active=true^ORDERBYDESCopened_at');
most.addAggregate('MAX', A4S.params.field);
most.query();
out.most = most.next() ? most.getAggregate('MAX', A4S.params.field) : null;

// No field orders the rows, and a GlideRecord has no groups.
var none = new GlideAggregate('incident');
none.addAggregate('COUNT');
none.orderBy();
none.orderBy(null);
none.orderByDesc('');
none.query();
out.none = none.next() ? Number(none.getAggregate('COUNT')) : 0;
var gr = new GlideRecord('incident');
gr.orderBy('opened_at');
gr.setLimit(1);
gr.query();
if (gr.next()) out.number = gr.getValue('number');
return out;
