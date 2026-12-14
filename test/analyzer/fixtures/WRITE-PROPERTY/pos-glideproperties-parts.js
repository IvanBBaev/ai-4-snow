// target: es2021 global
// FIX-063 review round 1: the class named only in parts the analyzer reads (a `+`, a template),
// reached through an alias of the global object.
var root = global;
var parts = root['Glide' + 'Properties'];
// expect: WRITE-PROPERTY@+1
parts.set('x_acme.mode', 'on');
var head = 'Glide';
var again = root[`${head}Properties`];
// expect: WRITE-PROPERTY@+1
again.set('x_acme.mode', 'off');
