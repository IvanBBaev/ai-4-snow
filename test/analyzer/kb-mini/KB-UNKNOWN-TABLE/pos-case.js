// FIX-012: a table named in other letter case is not in the knowledge; its did-you-mean names the
// table first (kb.test.js checks the suggestions).
// expect: KB-UNKNOWN-TABLE@+1
var gr = new GlideRecord('Incident');
gr.setLimit(1);
gr.query();
// expect: KB-UNKNOWN-TABLE@+1
var users = new GlideQuery('Sys_User').select('name').toArray(5);
// expect: KB-UNKNOWN-TABLE@+1
var open = A4S.count('INCIDENT', 'active=true');
return [gr.next(), users.length, open];
