// target: es5 global
// expect-none
var cred = new GlideRecord('sys_auth_profile_basic');
cred.get(id);
var user = cred.getValue('username');
var label = cred.password.getDisplayValue();
