// target: es2021 global
// A tagged template is judged by its raw text as well as its cooked text: String.raw returns the
// raw text, which an invalid escape leaves out of the cooked one.
var x_kg = new GlideRecord('x_kg_table');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery(String.raw`x_kg_field=javascript:kgfix()\xZZ`);
// expect: EXEC-QUERY-SCRIPT@+1
var x_kg_q = String.raw`x_kg_field=javascript:kgfix()\xZZ`;
var x_kg_p = 'java';
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery(`x_kg_field=${x_kg_p}script:kgfix()`);
x_kg.addEncodedQuery(String.raw`x_kg_field=javascript:gs.getUserID()`);
x_kg.query();
