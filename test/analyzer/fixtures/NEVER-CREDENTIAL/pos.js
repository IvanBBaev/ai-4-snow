// target: es5 global
var u = new GlideRecord('sys_user');
u.get('kgfix1');
u.setValue('user_password', 'kgfix');
// expect: NEVER-CREDENTIAL@+1
u.update();
var p = new GlideRecord('sys_auth_profile_basic');
p.initialize();
// expect: NEVER-CREDENTIAL@+1
p.insert();
var t = 'oauth_entity';
var o = new global.GlideRecord(t);
o.initialize();
// expect: NEVER-CREDENTIAL@+1
o.insert();
// expect: NEVER-CREDENTIAL@+1
new GlideQuery('discovery_credentials').where('active', true).updateMultiple({ active: false });
var c = new GlideRecord('SYS_Certificate');
c.get('kgfix1');
// expect: NEVER-CREDENTIAL@+1
c.update();
