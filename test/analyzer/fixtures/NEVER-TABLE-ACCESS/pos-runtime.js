// target: es5 global
var settings = { label: 'Request', access: 'public' };
var t = new GlideRecord('SYS_DB_OBJECT');
t.initialize();
for (var key in settings) {
  t.setValue(key, settings[key]);
}
// expect: NEVER-TABLE-ACCESS@+1
t.insert();
