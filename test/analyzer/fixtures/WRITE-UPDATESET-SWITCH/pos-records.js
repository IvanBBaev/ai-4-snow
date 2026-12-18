// target: es5 global
var p = new GlideRecord('sys_user_preference');
p.addQuery('user', gs.getUserID());
p.addQuery('name', 'sys_update_set');
p.query();
if (p.next()) {
  // FIX-285 review round 3: a field set to a name the script does not declare (CORR-UNDEFINED-VAR) may put code the analyzer does not see on the record.
  // expect: WRITE-UPDATESET-SWITCH@+1
  p.value = setId;
  // expect: WRITE-UPDATESET-SWITCH@+1
  p.update();
}
var fresh = new GlideRecord('sys_user_preference');
fresh.initialize();
fresh.name = 'apps.current_app';
// FIX-285 review round 3: a field set to a name the script does not declare (CORR-UNDEFINED-VAR) may put code the analyzer does not see on the record.
// expect: WRITE-UPDATESET-SWITCH@+1
fresh.value = appId;
// expect: WRITE-UPDATESET-SWITCH@+1
fresh.insert();
