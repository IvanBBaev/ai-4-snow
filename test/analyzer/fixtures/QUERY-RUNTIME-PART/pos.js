// target: es5 global
// A read's condition with a part built at run time that spells no javascript: (FIX-156, ruling
// A; OD-47 Q5): a run's parameter without its --file, a property, a field of a record, a list the
// script hands on, a call's result, a catalogued condition's. Info, and a warning on a protected or
// confidential profile, as such a part may be a javascript: value the instance runs.
var x_kg = new GlideRecord('x_kg_table');
// expect: QUERY-RUNTIME-PART@+1
x_kg.addQuery('sys_created_on', '>=', A4S.params.x_kg_day + ' 00:00:00');
// expect: QUERY-RUNTIME-PART@+1
x_kg.addEncodedQuery(gs.getProperty('x_kg.filter', 'active=true'));
var x_kg_other = new GlideRecord('x_kg_table');
// expect: QUERY-RUNTIME-PART@+1
x_kg_other.get(A4S.params.x_kg_id);
// expect: QUERY-RUNTIME-PART@+1
x_kg.addQuery('script', 'CONTAINS', x_kg_other.getValue('script'));
// expect: QUERY-RUNTIME-PART@+1
x_kg.addQuery('x_kg_ref', x_kg_other.x_kg_ref);
var x_kg_ids = [];
x_kg_fill(x_kg_ids);
// expect: QUERY-RUNTIME-PART@+1
x_kg.addQuery('sys_id', 'IN', x_kg_ids.join(','));
// expect: QUERY-RUNTIME-PART@+1
x_kg.addEncodedQuery(GlideStringUtil.escapeQueryTermSeparator(A4S.params.x_kg_term));
// expect: QUERY-RUNTIME-PART@+1
var x_kg_match = GlideFilter.checkRecord(x_kg_other, A4S.params.x_kg_condition);
x_kg.query();
return [x_kg.getRowCount(), x_kg_match];
