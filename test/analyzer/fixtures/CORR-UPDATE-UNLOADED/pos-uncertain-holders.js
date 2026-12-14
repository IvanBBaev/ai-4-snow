// target: es2021 global
// Other variables that may hold the record: written with it through ||, ?: or an assignment in an
// expression, more than once, or both at once; their unloads count, and loads through them prove
// nothing. A tagged template hands the record to its tag function and calls a member it names.
var kgfixA = new GlideRecord('x_kg_item');
if (kgfixA.get('x_kg_1')) {
  var kgfixA2 = kgfixA || null;
  kgfixA2.initialize();
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixA.update();
}
var kgfixB = new GlideRecord('x_kg_item');
if (kgfixB.get('x_kg_2')) {
  var kgfixB2 = A4S.params.kgfixPick ? kgfixB : null;
  var kgfixB3 = kgfixB2;
  kgfixB3.initialize();
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixB.update();
}
var kgfixC = new GlideRecord('x_kg_item');
var kgfixC2;
if (kgfixC.get('x_kg_3')) {
  (kgfixC2 = kgfixC).initialize();
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixC.update();
}
var kgfixD = new GlideRecord('x_kg_item');
var kgfixD2 = null;
if (kgfixD.get('x_kg_4')) {
  kgfixD2 = kgfixD;
  kgfixD2.initialize();
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixD.update();
}
var kgfixE2;
var kgfixE = null;
kgfixE = kgfixE2 = new GlideRecord('x_kg_item');
if (kgfixE.get('x_kg_5')) {
  kgfixE2.initialize();
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixE.update();
}
var kgfixF2;
var kgfixF = null;
kgfixF = kgfixF2 = new GlideRecord('x_kg_item');
if (kgfixF2.get('x_kg_6')) {
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixF.update();
}
var kgfixHolder = {};
var kgfixG = (kgfixHolder.kgfixRecord = new GlideRecord('x_kg_item'));
kgfixHolder.kgfixRecord.get('x_kg_7');
// expect: CORR-UPDATE-UNLOADED@+1
kgfixG.update();
function kgfixLoad(kgfixParts, kgfixRecord) {
  kgfixRecord.get('x_kg_8');
  return kgfixParts;
}
var kgfixH = new GlideRecord('x_kg_item');
kgfixLoad`${kgfixH}`;
// expect: CORR-UPDATE-UNLOADED@+1
kgfixH.update();
var kgfixJ = new GlideRecord('x_kg_item');
var kgfixMethod = A4S.params.kgfixMethod;
if (kgfixJ.get('x_kg_9')) {
  kgfixJ[kgfixMethod]`x_kg_arg`;
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixJ.update();
}
var kgfixK = new GlideRecord('x_kg_item');
if (kgfixK.get('x_kg_10')) {
  (0, kgfixK).initialize`x_kg_arg`;
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixK.update();
}
return 1;
