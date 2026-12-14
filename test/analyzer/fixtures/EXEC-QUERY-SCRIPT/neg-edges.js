// target: es5 global
// expect-none
// Next to text built at run time a known part passes when it carries fewer than 6 characters of
// javascript: at that edge: a time suffix, keys joined by a colon, a number prefix, a name or a
// field that ends in j; a record's method gives field data, whatever its argument (`'script'`).
var x_kg = new GlideRecord('x_kg_table');
x_kg.addQuery('x_kg_opened', '>=', A4S.params.x_kg_day + ' ' + A4S.params.x_kg_hour + ':00:00');
x_kg.addQuery('x_kg_key', A4S.params.x_kg_a + ':' + A4S.params.x_kg_b);
x_kg.addQuery('number', 'PRJ' + A4S.params.x_kg_n);
x_kg.addQuery('x_kg_owner', 'Raj' + A4S.params.x_kg_rest);
x_kg.addEncodedQuery('x_kg_proj' + A4S.params.x_kg_condition);
x_kg.addQuery('x_kg_time', [A4S.params.x_kg_h, A4S.params.x_kg_m].join(':'));
x_kg.addQuery('x_kg_closed', '<', A4S.params.x_kg_day + ' ' + A4S.params.x_kg_hour + ':' + A4S.params.x_kg_minute + ':00');
x_kg.addEncodedQuery('active=true^x_kg_owner=' + A4S.params.x_kg_u + '^x_kg_state=' + A4S.params.x_kg_s + '^x_kg_titleLIKE' + A4S.params.x_kg_t);
var x_kg_other = new GlideRecord('x_kg_table');
x_kg_other.get(A4S.params.x_kg_id);
x_kg.addQuery('script', 'CONTAINS', x_kg_other.getValue('script'));
x_kg.query();
return x_kg.getRowCount();
