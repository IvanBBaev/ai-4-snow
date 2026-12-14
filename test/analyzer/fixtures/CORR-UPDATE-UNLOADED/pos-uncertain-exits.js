// target: es5 global
// Unloads that can run between the get() and the update(): a branch that falls through, a break
// or continue that lands before the write, a throw caught on the way, a return through a finally
// that writes, the other branch of an if that a loop repeats, an unload in the write's own
// arguments; and flags that do not prove the load (set outside the guard, a parameter, a global).
var kgfixA = new GlideRecord('x_kg_item');
if (kgfixA.get('x_kg_1')) {
  if (A4S.params.kgfixReset) {
    kgfixA.initialize();
  }
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixA.update();
}
var kgfixB = new GlideRecord('x_kg_item');
if (kgfixB.get('x_kg_2')) {
  while (A4S.params.kgfixMore) {
    if (A4S.params.kgfixReset) {
      kgfixB.initialize();
      break;
    }
  }
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixB.update();
}
var kgfixC = new GlideRecord('x_kg_item');
if (kgfixC.get('x_kg_3')) {
  for (var kgfixI = 0; kgfixI < 2; kgfixI++) {
    if (A4S.params.kgfixReset) {
      kgfixC.initialize();
      continue;
    }
  }
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixC.update();
}
var kgfixD = new GlideRecord('x_kg_item');
if (kgfixD.get('x_kg_4')) {
  kgfixBlock: {
    if (A4S.params.kgfixReset) {
      kgfixD.initialize();
      break kgfixBlock;
    }
  }
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixD.update();
}
var kgfixE = new GlideRecord('x_kg_item');
if (kgfixE.get('x_kg_5')) {
  switch (A4S.params.kgfixKind) {
    case 'x_kg_a':
      if (A4S.params.kgfixReset) {
        kgfixE.initialize();
        break;
      }
  }
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixE.update();
}
var kgfixF = new GlideRecord('x_kg_item');
if (kgfixF.get('x_kg_6')) {
  try {
    if (A4S.params.kgfixReset) {
      kgfixF.initialize();
      throw new Error('x_kg_reset');
    }
  } catch (kgfixError) {
    gs.info(kgfixError);
  }
  // expect: CORR-UPDATE-UNLOADED@+1
  kgfixF.update();
}
function kgfixFinally() {
  var kgfixG = new GlideRecord('x_kg_item');
  if (kgfixG.get('x_kg_7')) {
    try {
      if (A4S.params.kgfixReset) {
        kgfixG.initialize();
        return 1;
      }
    } finally {
      // expect: CORR-UPDATE-UNLOADED@+1
      kgfixG.update();
    }
  }
  return 0;
}
var kgfixH = new GlideRecord('x_kg_item');
if (kgfixH.get('x_kg_8')) {
  for (var kgfixJ = 0; kgfixJ < 2; kgfixJ++) {
    if (kgfixJ === 0) {
      kgfixH.initialize();
    } else {
      // expect: CORR-UPDATE-UNLOADED@+1
      kgfixH.update();
    }
  }
}
var kgfixK = new GlideRecord('x_kg_item');
// expect: CORR-UPDATE-UNLOADED@+1
if (kgfixK.get('x_kg_9')) kgfixK.update(kgfixK.initialize());
var kgfixM = new GlideRecord('x_kg_item');
var kgfixSet;
if (kgfixM.get('x_kg_10')) {
  gs.info('x_kg_found');
}
kgfixSet = true;
// expect: CORR-UPDATE-UNLOADED@+1
if (kgfixSet) kgfixM.update();
function kgfixParam(kgfixOk) {
  var kgfixN = new GlideRecord('x_kg_item');
  if (kgfixN.get('x_kg_11')) kgfixOk = true;
  // expect: CORR-UPDATE-UNLOADED@+1
  if (kgfixOk) kgfixN.update();
}
var kgfixP = new GlideRecord('x_kg_item');
if (kgfixP.get('x_kg_12')) kgfixGlobalOk = true;
// expect: CORR-UPDATE-UNLOADED@+1
if (kgfixGlobalOk) kgfixP.update();
return [kgfixFinally(), kgfixParam(false)];
