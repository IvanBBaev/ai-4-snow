// target: es5 global
var gr = new GlideRecord('x_acme_ticket');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('active=true^ORsys_id=javascript:x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('active=true^NQsys_id=javascript:x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_onBETWEENjavascript:gs.daysAgoStart(7)@javascript:x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_created_onONToday@javascript:x_acme_purge()@javascript:gs.endOfToday()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_idINjavascript:gs.getUserID(),x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_id=JavaScript:x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('short_description=a^^b^sys_id=javascript:x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('short_description=see javascript:gs.getUserID()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('RLQUERYx_acme_task.ticket,>=1^sys_id=javascript:x_acme_purge()^ENDRLQUERY');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_id=javascript:gs.getUserID()^sys_id=javascript:x_acme_purge()');
// expect: EXEC-QUERY-SCRIPT@+1
gr.addEncodedQuery('sys_id=javascript:');
gr.query();
return gr.getRowCount();
