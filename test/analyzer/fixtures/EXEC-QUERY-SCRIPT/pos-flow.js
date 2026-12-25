// target: es5 global
// The query reaches the call through a variable, joined literals, a helper or an object.
var gr = new GlideRecord('x_acme_ticket');
var query = 'sys_id=javascript:x_acme_purge()';
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery(query);
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_id=java' + 'script:x_acme_' + 'purge()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_id=javascript:gs.getUserID()' + A4S.params.rest);
var built = 'sys_id=javascript:gs.getUserID()';
built += A4S.params.rest;
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery(built);
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery.call(gr, 'sys_id=javascript:x_acme_purge()');
gr.query();
function find(q) {
  var rec = new GlideRecord('x_acme_ticket');
  // expect: EXEC-QUERY-SCRIPT@+1
  rec.addEncodedQuery(q);
  rec.query();
  return rec.getRowCount();
}
find('active=true');
// A finding without a table too: not every use of the value is known to be a reported query (B-260).
// expect: EXEC-QUERY-SCRIPT@+1
find('sys_id=javascript:x_acme_purge()');
var saved = { q: 'sys_id=javascript:x_acme_purge()' };
var other = new GlideRecord('x_acme_ticket');
// An unchanged object's member is its literal's, read at the query (FIX-156).
// expect: EXEC-QUERY-SCRIPT@+1
other.addEncodedQuery(saved.q);
other.query();
return other.getRowCount();
