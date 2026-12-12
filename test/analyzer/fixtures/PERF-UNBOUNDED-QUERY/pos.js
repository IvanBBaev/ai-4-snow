// target: es5 global
var rows = [];
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
// expect: PERF-UNBOUNDED-QUERY@+1
gr.query();
while (gr.next()) rows.push(gr.getValue('number'));
var users = new GlideRecord('sys_user');
users.addEncodedQuery('active=true^nameSTARTSWITHa');
// expect: PERF-UNBOUNDED-QUERY@+1
users.query();
while (users.next()) rows.push(users.getValue('name'));
return rows;
