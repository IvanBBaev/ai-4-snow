// target: es5 global
// expect-none
// Read-only idioms beside reads of listed tables: a function run with null, this or an untyped
// value as this, and a computed call on an untyped value, are no write of those tables.
function each(list, cb) {
  for (var i = 0; i < list.length; i++) cb.call(null, list[i]);
}
function wrap(fn) {
  return function () {
    return fn.apply(this, arguments);
  };
}
function run(fns) {
  for (var i = 0; i < fns.length; i++) fns[i]();
}
var tools = {
  go: function (m) {
    return this[m]();
  },
  size: function () {
    return 1;
  }
};
var audit = new GlideRecord('sys_audit');
audit.addQuery('sys_created_on', '>=', gs.daysAgoStart(1));
audit.setLimit(1);
audit.query();
var log = new GlideRecord('syslog');
log.addQuery('sys_created_on', '>=', gs.hoursAgoStart(1));
log.setLimit(1);
log.query();
var update = new GlideRecord('sys_update_xml');
update.setLimit(1);
update.query();
each([1], function (x) {
  gs.info(x);
});
run([wrap(function () {
  return log.hasNext();
})]);
gs.info('rows: ' + tools.go('size') + (audit.hasNext() ? 1 : 0) + (update.hasNext() ? 1 : 0));
