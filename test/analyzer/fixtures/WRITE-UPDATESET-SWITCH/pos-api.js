// target: es5 global
var us = new GlideUpdateSet();
// expect: WRITE-UPDATESET-SWITCH@+1
us.set(updateSetId);
// expect: WRITE-UPDATESET-SWITCH@+1
new global.GlideUpdateSet().set(updateSetId);
var G = GlideUpdateSet;
// expect: WRITE-UPDATESET-SWITCH@+1
new G()['se' + 't'](updateSetId);
// expect: WRITE-UPDATESET-SWITCH@+1
var switchSet = us.set;
// expect: WRITE-UPDATESET-SWITCH@+1
gs.setCurrentApplicationId(appId);
// expect: WRITE-UPDATESET-SWITCH@+1
gs.getSession().setCurrentApplicationId(appId);
