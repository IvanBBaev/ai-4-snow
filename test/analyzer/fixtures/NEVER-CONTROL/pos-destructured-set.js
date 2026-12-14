// target: es2021 global
// FIX-063 review round 2: a property-write method taken by destructuring in a loop head or inside
// a rest element, or a method taken under a key the analyzer cannot resolve, then called by its
// own name, writes the property it is given.
for (var { set: kgfixSet } of [GlideProperties]) {
  // expect: NEVER-CONTROL@+1
  kgfixSet('glide.rollback.kgfix', 'x');
}
var kgfixHeld;
for ({ set: kgfixHeld } of [GlideProperties]) {
  // expect: NEVER-CONTROL@+1
  kgfixHeld('glide.installation.production', 'false');
}
var [...[{ setProperty: kgfixSp }]] = [gs];
// expect: NEVER-CONTROL@+1
kgfixSp('glide.rollback.kgfix', 'x');
function kgfixRun(...[{ set: kgfixRest }]) {
  // expect: NEVER-CONTROL@+1
  kgfixRest('glide.rollback.kgfix', 'x');
}
kgfixRun(GlideProperties);
// A key the analyzer cannot resolve may be either method.
var { [kgfixKey()]: kgfixAny } = GlideProperties;
// expect: NEVER-CONTROL@+1
kgfixAny('glide.rollback.kgfix', 'x');
