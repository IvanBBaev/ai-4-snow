// target: es5 global
// expect-none
var p = new GlideRecord('sys_auth_profile_basic');
if (p.get('kgfix1')) p.deleteRecord();
var c = new GlideRecord('sys_certificate');
c.addQuery('active', true);
c.setLimit(5);
c.query();
while (c.next()) gs.info(c.getValue('name'));
var o = new GlideRecord('oauth_entity_profile');
o.initialize();
o.setValue('name', 'kgfix');
o.insert();
var u = new GlideRecord('sys_user');
u.get('kgfix1');
u.setValue('email', 'kgfix@example.com');
u.update();
