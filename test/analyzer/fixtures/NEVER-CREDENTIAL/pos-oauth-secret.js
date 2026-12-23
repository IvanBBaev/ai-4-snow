// target: es5 global
var o = new GlideRecord('oauth_entity_profile');
o.get('kgfix1');
o.setValue('client_secret', 'kgfix');
// expect: NEVER-CREDENTIAL@+1
o.update();
