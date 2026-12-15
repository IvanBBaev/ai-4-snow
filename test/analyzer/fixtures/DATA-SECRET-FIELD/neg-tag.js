// target: es2021 global
// expect-none
var user = new GlideRecord('sys_user');
user.addQuery('active', true);
user.setLimit(10);
user.query();
var out = [];
while (user.next()) {
  out.push({
    name: user.getValue`user_name`,
    reset: user.getDisplayValue`password_needs_reset`,
    hasPassword: !user.getElement`user_password`.nil(),
    email: user.getElement`email`.toString(),
  });
}
