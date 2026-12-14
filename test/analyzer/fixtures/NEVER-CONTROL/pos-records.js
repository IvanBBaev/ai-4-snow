// target: es5 global
var p = new GlideRecord('sys_properties');
p.addQuery('name', 'glide.rollback.expiration_days_scripts_bg');
p.query();
if (p.next()) {
  p.value = '0';
  // expect: NEVER-CONTROL@+1
  p.update();
}
var ip = new GlideRecord('ip_access');
ip.initialize();
ip.setValue('type', 'allow');
// expect: NEVER-CONTROL@+1
ip.insert();
var rules = new GlideRecord('IP_ACCESS');
rules.addQuery('active', true);
// expect: NEVER-CONTROL@+1
rules.deleteMultiple();
