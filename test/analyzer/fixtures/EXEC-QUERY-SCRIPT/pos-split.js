// target: es5 global
// A javascript: split across parts runs as one script once the parts are joined: the parts are
// judged joined in order, and a literal next to text built at run time must not carry 6 or more
// characters of the keyword at that edge.
var x_kg = new GlideRecord('x_kg_table');
var q1 = 'x_kg_field=java';
q1 += 'script:kgfix()';
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery(q1);
var q2 = 'x_kg_field=java';
q2 = q2 + 'script:kgfix()';
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery(q2);
var q3 = 'x_kg_field=java';
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery(q3 += 'script:kgfix()');
function x_kg_find(p) {
  // expect: EXEC-QUERY-SCRIPT@+1
  x_kg.addEncodedQuery(p + 'script:kgfix()');
}
x_kg_find('x_kg_field=java');
function x_kg_part() {
  return 'x_kg_field=java';
}
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery(x_kg_part() + 'script:kgfix()');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=javasc' + A4S.params.x_kg);
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery(A4S.params.x_kg + 'script:kgfix()');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery(A4S.params.x_kg_a + 'avascr' + A4S.params.x_kg_b);
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery(['x_kg_field=jav', 'ascr', 'ipt:kgfix()'].join(''));
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_field=jav'.concat('ascr', 'ipt:kgfix()'));
x_kg.query();
