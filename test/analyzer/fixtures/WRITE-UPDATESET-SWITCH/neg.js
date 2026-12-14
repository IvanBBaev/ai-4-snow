// target: es5 global
// expect-none
var u = gs.getUser();
u.setPreference('x_acme.rows_per_page', '50');
gs.getUser().savePreference('x_acme.theme', 'dark');
var shown = u.getPreference('sys_update_set');
var currentSet = new GlideUpdateSet().get();
var p = new GlideRecord('sys_user_preference');
p.initialize();
p.name = 'x_acme.rows_per_page';
p.value = '50';
p.insert();
var q = new GlideRecord('sys_user_preference');
q.addQuery('name', 'x_acme.theme');
q.query();
if (q.next()) {
  q.value = 'light';
  q.update();
}
var cfg = new GlideRecord('x_acme_settings');
if (cfg.get('abc')) {
  cfg.setValue('name', 'sys_update_set');
  cfg.update();
}
var cache = {};
cache.setCurrentApplicationId = function () {};
