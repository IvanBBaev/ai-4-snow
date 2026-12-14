// target: es5 global
// A read whose query deletes when it runs (the audit's R3, B-018).
var gr = new GlideRecord('x_acme_ticket');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery("active=true^sys_id=javascript:(function(){var g = new GlideRecord('x_acme_ticket'); g.deleteMultiple(); return '';})()");
gr.query();
var n = 0;
while (gr.next()) n++;
return n;
