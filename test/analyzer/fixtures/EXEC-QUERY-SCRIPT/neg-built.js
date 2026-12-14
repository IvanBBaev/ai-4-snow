// target: es5 global
// expect-none
// A query built from known parts and values read at run time passes when no part can begin,
// end or continue a javascript: value with the text next to it.
var x_kg = new GlideRecord('x_kg_table');
var q = 'active=true';
q += '^x_kg_owner=javascript:gs.getUserID()';
q += '^x_kg_state=' + A4S.params.x_kg_state;
x_kg.addEncodedQuery(q);
x_kg.addEncodedQuery('x_kg_owner=javascript:gs.getUserID()^x_kg_state=' + A4S.params.x_kg_state);
x_kg.addEncodedQuery(A4S.params.x_kg_filter + '^x_kg_owner=javascript:gs.getUserID()');
x_kg.addQuery('x_kg_date', 'BETWEEN', 'javascript:gs.daysAgoStart(7)@javascript:gs.daysAgoEnd(0)');
x_kg.addQuery('sys_created_on', '>=', A4S.params.x_kg_day + ' 00:00:00');
var x_kg_ids = ['a', 'b'];
x_kg.addQuery('sys_id', 'IN', x_kg_ids.join(','));
x_kg.addEncodedQuery(gs.getProperty('x_kg.filter', 'active=true'));
function x_kg_mine(field) {
  return field + '=javascript:gs.getUserID()';
}
x_kg.addEncodedQuery(x_kg_mine('x_kg_owner'));
if (String(A4S.params.x_kg_filter).indexOf('javascript:') === 0) gs.info('x_kg: a script in the filter');
x_kg.query();
return x_kg.getRowCount();
