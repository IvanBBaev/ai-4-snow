// target: es5 global
var u = gs.getUser();
// expect: WRITE-UPDATESET-SWITCH@+1
u.setPreference('sys_update_set', setId);
// expect: WRITE-UPDATESET-SWITCH@+1
gs.getUser().savePreference('updateSetForScope0123456789abcdef0123456789abcdef', setId);
// expect: WRITE-UPDATESET-SWITCH@+1
u.savePreference('APPS.' + 'current_app', appId);
// expect: WRITE-UPDATESET-SWITCH@+1
u.setPreference(preferenceName, setId);
