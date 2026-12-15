// target: es2021 global
// FIX-048: a property-write method the analyzer does not follow to the name it is given.
var { setProperty: kgfixSet } = gs;
// expect: WRITE-POLICY-PROPERTY@+1
var kgfixAlias = kgfixSet;
kgfixAlias('x_acme.flag', 'x');
