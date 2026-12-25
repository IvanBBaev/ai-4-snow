// target: es2021 global
// A parameter is followed into the query: with its default, destructured from an object or list
// literal, through arguments[k] and new, and call by call.
var x_kg = new GlideRecord('x_kg_table');
function x_kg_byIndex() {
  // expect: EXEC-QUERY-SCRIPT@+1
  x_kg.addEncodedQuery('x_kg_field=j' + arguments[0]);
}
x_kg_byIndex('avascript:kgfix()');
function x_kg_written(x_kg_p) {
  arguments[0] = 'avascript:kgfix()';
  // expect: EXEC-QUERY-SCRIPT@+1
  x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p);
}
x_kg_written('x');
function x_kg_default(x_kg_p = 'avascript:kgfix()') {
  // expect: EXEC-QUERY-SCRIPT@+1
  x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p);
}
x_kg_default();
function x_kg_object({ x_kg_q }) {
  // expect: EXEC-QUERY-SCRIPT@+1
  x_kg.addEncodedQuery('x_kg_field=j' + x_kg_q);
}
x_kg_object({ x_kg_q: 'avascript:kgfix()' });
function x_kg_list([x_kg_a, x_kg_b]) {
  // expect: EXEC-QUERY-SCRIPT@+1
  x_kg.addEncodedQuery('x_kg_field=j' + x_kg_b);
}
x_kg_list(['x', 'avascript:kgfix()']);
// A finding without a table too: not every use of the value is known to be a reported query (B-260).
// expect: EXEC-QUERY-SCRIPT@+1
var { x_kg_d } = { x_kg_d: 'avascript:kgfix()' };
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=j' + x_kg_d);
function x_kg_some(x_kg_p) {
  // expect: EXEC-QUERY-SCRIPT@+1
  x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p);
}
x_kg_some('avascript:kgfix()');
x_kg_some();
x_kg_some(...['x']);
function X_kg_made(x_kg_p) {
  // expect: EXEC-QUERY-SCRIPT@+1
  x_kg.addEncodedQuery('x_kg_field=j' + x_kg_p);
}
new X_kg_made('avascript:kgfix()');
x_kg.query();
