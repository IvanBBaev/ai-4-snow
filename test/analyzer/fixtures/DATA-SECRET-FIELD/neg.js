// target: es5 global
// expect-none
var user = new GlideRecord('sys_user');
user.addQuery('active', true);
user.setLimit(10);
user.query();
var out = [];
while (user.next()) {
  out.push({
    name: user.getValue('user_name'),
    reset: user.getValue('password_needs_reset'),
    hasPassword: !user.user_password.nil(),
    changed: user.user_password.changes(),
    label: user.user_password.getLabel(),
    tokenType: user.getValue('token_type'),
  });
}
user.user_password.setDisplayValue(newPassword);
var options = { password: 'x' };
var copied = options.password;
var text = 'abc'.getDecryptedValue;
