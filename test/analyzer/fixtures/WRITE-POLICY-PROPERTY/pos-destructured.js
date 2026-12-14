// target: es2021 global
// FIX-063 review round 2: setProperty taken by destructuring in a loop head or inside a rest
// element, then called by its own name, writes the property it is given.
for (var [{ setProperty: kgfixSp }] of [[gs]]) {
  // expect: WRITE-POLICY-PROPERTY@+1
  kgfixSp('ai4snow.policy', 'x');
}
var [...[{ setProperty: kgfixRest }]] = [gs];
// expect: WRITE-POLICY-PROPERTY@+1
kgfixRest('ai4snow.policy', 'x');
function kgfixRun(...{ 0: { setProperty: kgfixParam } }) {
  // expect: WRITE-POLICY-PROPERTY@+1
  kgfixParam('ai4snow.policy', 'x');
}
kgfixRun(gs);
