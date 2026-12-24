// target: es5 global
// expect-none
function add(r) {
  r.initialize();
  r.insert();
}
add(new GlideRecord('x_acme_request'));
(function (r) {
  r.insert();
})(new GlideRecord('x_acme_syslog'));
function must(r) {
  A4S.mustInsert(r);
}
must(new GlideRecord('sys_email_log'));
function query(q) {
  q.insert({ message: 'x' });
}
query(new GlideQuery('x_acme_request'));
// On the log, but no insert: a read, and an update, which is the never list's.
function read(r) {
  r.setLimit(1);
  r.query();
  return r.next() ? r.getValue('message') : '';
}
gs.info(read(new GlideRecord('syslog')));
function edit(r) {
  if (r.get('abc')) r.update();
}
edit(new GlideRecord('syslog'));
