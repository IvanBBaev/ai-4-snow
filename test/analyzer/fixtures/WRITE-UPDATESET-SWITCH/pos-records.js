// target: es5 global
var p = new GlideRecord('sys_user_preference');
p.addQuery('user', gs.getUserID());
p.addQuery('name', 'sys_update_set');
p.query();
if (p.next()) {
  p.value = setId;
  // expect: WRITE-UPDATESET-SWITCH@+1
  p.update();
}
var fresh = new GlideRecord('sys_user_preference');
fresh.initialize();
fresh.name = 'apps.current_app';
fresh.value = appId;
// expect: WRITE-UPDATESET-SWITCH@+1
fresh.insert();
