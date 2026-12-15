// target: es5 global
// The helper writes a record every call creates on a sensitive table: reported at the write (B-036).
function grant(r) {
  // expect: WRITE-SECURITY-TABLE@+1
  r.insert();
}
var role = new GlideRecord('sys_user_has_role');
role.initialize();
role.setValue('user', A4S.params.user);
grant(role);
