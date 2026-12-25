// target: es5 global
// Known parts read in order across text built at run time, which may be empty or hold a known
// text, fail where they supply 6 characters of one keyword. A GlideQuery chain's result, the
// arguments of a function joined in a loop and a call through call are followed like the rest.
var x_kg = new GlideRecord('x_kg_table');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=javas' + String() + 'c' + String() + 'ript:kgfix()');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=jav' + String() + 'as' + String() + 'cr' + String() + 'ipt:kgfix()');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=javas' + 'c'.trim() + 'ript:kgfix()');
var x_kg_q = 'x_kg_field=';
x_kg_q += 'jav';
x_kg_q += 'asc';
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery(x_kg_q + 'ript:kgfix()');
var x_kg_v = new GlideQuery('x_kg_table').where('x_kg_a', 'x').selectOne('x_kg_b').orElse('avascript:kgfix()');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=j' + x_kg_v);
function x_kg_all() {
  var x_kg_s = '';
  for (var i = 0; i < arguments.length; i++) x_kg_s += arguments[i];
  // expect: EXEC-QUERY-SCRIPT@+1
  x_kg.addEncodedQuery(x_kg_s);
}
x_kg_all('x_kg_field=jav', 'ascr', 'ipt:kgfix()');
function x_kg_find(x_kg_p) {
  // expect: EXEC-QUERY-SCRIPT@+1
  x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p);
}
// A finding without a table too: not every use of the value is known to be a reported query (B-260).
// expect: EXEC-QUERY-SCRIPT@+1
x_kg_find.call(null, 'avascript:kgfix()');
x_kg.query();
