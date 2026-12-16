// target: es5 global
// A javascript: the script spells from literals, which B-018 did not read (FIX-156, ruling A):
// by char codes of literal numbers, through `apply` too, decoded by `unescape` or
// `decodeURIComponent`, built by a string method, beside a part built at run time too.
var x_kg = new GlideRecord('x_kg_table');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_a=' + String.fromCharCode(106, 97, 118, 97, 115, 99, 114, 105, 112, 116, 58) + 'x_kg_run()');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_a=' + String.fromCharCode.apply(null, [106, 97, 118, 97, 115, 99, 114, 105, 112, 116, 58]) + 'x_kg_run()');
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_a=' + unescape('%6Aavascript:x_kg_run()'));
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_a=' + decodeURIComponent('%6Aavascript%3Ax_kg_run()'));
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_a=jXvascript:x_kg_run()'.replace('X', 'a'));
// expect: EXEC-QUERY-SCRIPT@+1
x_kg.addEncodedQuery('x_kg_a=' + String.fromCharCode(106, 97, 118, 97, 115, 99, 114, 105, 112, 116, 58) + A4S.params.x_kg_code);
x_kg.query();
return x_kg.getRowCount();
