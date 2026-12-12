// Find a user by e-mail and list their roles.
var email = 'abel.tuter@example.com';
var user = new GlideRecord('sys_user');
user.addQuery('email', email);
user.setLimit(1);
user.query();
if (!user.next()) {
  return { found: false, email: email };
}
var roles = [];
var hasRole = new GlideRecord('sys_user_has_role');
hasRole.addQuery('user', user.getUniqueValue());
hasRole.setLimit(200);
hasRole.query();
while (hasRole.next()) {
  roles.push(hasRole.role.name.toString());
}
return {
  found: true,
  userName: user.getValue('user_name'),
  active: user.getValue('active') === '1',
  roles: roles
};
