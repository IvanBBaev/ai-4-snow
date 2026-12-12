// target: es5 global
// expect-none
var rows = [];
var limited = new GlideRecord('incident');
limited.addQuery('active', true);
limited.setLimit(100);
limited.query();
while (limited.next()) rows.push(limited.getValue('number'));
var byIds = new GlideRecord('incident');
byIds.addQuery('sys_id', 'IN', A4S.params.ids);
byIds.query();
while (byIds.next()) rows.push(byIds.getValue('number'));
var one = new GlideRecord('incident');
one.addQuery('active', true);
one.query();
if (one.next()) rows.push(one.getValue('number'));
var ga = new GlideAggregate('incident');
ga.addAggregate('COUNT');
ga.groupBy('priority');
ga.query();
while (ga.next()) rows.push(ga.getAggregate('COUNT'));
var dynamic = new GlideRecord('incident');
dynamic.addEncodedQuery(A4S.params.query);
dynamic.query();
while (dynamic.next()) rows.push(dynamic.getValue('number'));
return rows;
