// target: es5 global
// Near misses of allow-listed helpers stay X.
var gr = new GlideRecord('x_acme_ticket');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStartX(7)');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_on>=javascript:GS.daysAgoStart(7)');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery("sys_created_on>=javascript:gs['daysAgoStart'](7)");
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_on>=javascript:gs.days\\u0041goStart(7)');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(days)');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery("sys_created_on>=javascript:gs.daysAgoStart('7')");
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7, 1)');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(x_acme_purge())');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7),x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7);x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7)/* x */');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_on>=javascript:new gs.daysAgoStart(7)');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart.call(gs, 7)');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_on>=javascript:gs.daysAgoStart(7)\n');
gr.query();
return gr.getRowCount();
