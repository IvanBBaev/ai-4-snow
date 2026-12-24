// target: es5 global
// A record handed to the script's own function: its table is known from the calls (B-947).
function add(r) {
  r.initialize();
  // expect: WRITE-LOG-INSERT@+1
  r.insert();
}
add(new GlideRecord('syslog'));
(function (r) {
  // expect: WRITE-LOG-INSERT@+1
  r.insert();
})(new GlideRecord('syslog_app_scope'));
function must(r) {
  // expect: WRITE-LOG-INSERT@+1
  A4S.mustInsert(r);
}
must(new GlideRecord('syslog'));
function query(q) {
  // expect: WRITE-LOG-INSERT@+1
  q.insert({ message: 'x' });
}
query(new GlideQuery('syslog_app_scope'));
function upsert(q) {
  // expect: WRITE-LOG-INSERT@+1
  q.insertOrUpdate({ message: 'x' });
}
upsert(new GlideQuery('syslog'));
function linked(r) {
  // expect: WRITE-LOG-INSERT@+1
  r.insertWithReferences({});
}
linked(new GlideRecord('syslog'));
// One call of several hands over the log, and a second function passes it on.
function either(r) {
  // expect: WRITE-LOG-INSERT@+1
  r['ins' + 'ert']();
}
function pass(r) {
  either(r);
}
either(new GlideRecord('x_acme_request'));
pass(new GlideRecord('syslog'));
function taken(r) {
  // expect: WRITE-LOG-INSERT@+1
  r.insert.call(r);
}
taken(new GlideRecord('syslog'));
