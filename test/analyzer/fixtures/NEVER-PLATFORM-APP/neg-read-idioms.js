// target: es5 global
// expect-none
// Reads of the platform's application tables beside a function run with null as this and a
// container's method run through apply: no write of those tables.
function call(fn, a) {
  return fn.apply(null, a);
}
function add(out, list) {
  out.push.apply(out, list);
  return out;
}
var scope = new GlideRecord('sys_scope');
scope.addQuery('scope', 'x_acme_app');
scope.setLimit(1);
scope.query();
var apps = new GlideRecord('sys_app');
apps.setLimit(10);
apps.query();
var names = [];
while (apps.next()) add(names, [apps.getValue('name')]);
var found = call(function () {
  return scope.next();
}, []);
