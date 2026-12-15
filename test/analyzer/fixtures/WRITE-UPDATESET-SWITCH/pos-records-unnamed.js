// target: es5 global
// Every preference of the user, the switching ones included: no literal name selects them.
var all = new GlideRecord('sys_user_preference');
all.addQuery('user', gs.getUserID());
all.query();
while (all.next()) {
  all.value = '';
  // expect: WRITE-UPDATESET-SWITCH@+1
  all.update();
}
// expect: WRITE-UPDATESET-SWITCH@+1
new GlideQuery('sys_user_preference').where('user', gs.getUserID()).deleteMultiple();
