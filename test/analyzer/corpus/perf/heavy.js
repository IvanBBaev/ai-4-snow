// Reads that scan a large table (B-272; test/analyzer/perf-corpus.test.js).
// Each `// === <rule> | <name>` line starts one script; the rule is the finding it must get.
// === PERF-HOT-TABLE-SCAN | a limit above the bound
var gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.setLimit(500000);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | a limit in a variable
var n = 100;
var gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.setLimit(n);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | a limit from the parameters
var gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.setLimit(A4S.params.max);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | a limit of zero
var gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.setLimit(0);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | a limit set after the query
var gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.query();
gr.setLimit(10);
return gr.next() ? gr.getUniqueValue() : null;
// === PERF-HOT-TABLE-SCAN | a window of a million rows
var gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.chooseWindow(0, 1000000);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | a window that counts every row
var gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.chooseWindow(0, 5000);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | a window with the count forced
var gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.setNoCount();
gr.chooseWindow(0, 5000, true);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | a window whose count comes back
var gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.setNoCount(false);
gr.chooseWindow(0, 5000);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | setNoCount after the window
var gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.chooseWindow(0, 5000);
gr.setNoCount();
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | a far page
var gr = new GlideRecord('task');
gr.addQuery('state', 3);
gr.setNoCount();
gr.chooseWindow(900000, 900100);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | ten of an ordered table
var gr = new GlideRecord('sys_attachment');
gr.addQuery('table_name', 'incident');
gr.orderByDesc('size_bytes');
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | LIKE on a hot table
var gr = new GlideRecord('task');
gr.addQuery('short_description', 'LIKE', 'vpn');
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | CONTAINS on a hot table
var gr = new GlideRecord('task');
gr.addQuery('short_description', 'CONTAINS', 'vpn');
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | ENDSWITH on a hot table
var gr = new GlideRecord('task');
gr.addQuery('short_description', 'ENDSWITH', 'vpn');
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | DOES NOT CONTAIN on a hot table
var gr = new GlideRecord('task');
gr.addQuery('short_description', 'DOES NOT CONTAIN', 'vpn');
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | NOT LIKE on a hot table
var gr = new GlideRecord('task');
gr.addQuery('short_description', 'NOT LIKE', 'vpn');
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | MATCH_RGX on a hot table
var gr = new GlideRecord('task');
gr.addQuery('short_description', 'MATCH_RGX', 'vpn');
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | LIKE in an encoded query
var gr = new GlideRecord('sys_attachment');
gr.addEncodedQuery('file_nameLIKEreport');
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | a wildcard on a selective field
var gr = new GlideRecord('cmdb_ci');
gr.addQuery('name', 'CONTAINS', 'web');
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | comments that hold a word
var gr = new GlideRecord('sys_journal_field');
gr.addQuery('value', 'CONTAINS', 'vpn');
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HOT-TABLE-SCAN | all journal entries by element
var ga = new GlideAggregate('sys_journal_field');
ga.addAggregate('COUNT');
ga.groupBy('element');
ga.query();
var out = [];
while (ga.next()) out.push(ga.getAggregate('COUNT'));
return out;
// === PERF-HOT-TABLE-SCAN | a count with a limit
var ga = new GlideAggregate('sys_journal_field');
ga.addQuery('element', 'comments');
ga.setLimit(10);
ga.addAggregate('COUNT');
ga.query();
var out = [];
while (ga.next()) out.push(ga.getAggregate('COUNT'));
return out;
// === PERF-HOT-TABLE-SCAN | A4S.count of a hot table
return A4S.count('sys_attachment', 'content_type=application/pdf');
// === PERF-HOT-TABLE-SCAN | GlideQuery: a limit above the bound
return new GlideQuery('task').where('state', 3).limit(500000).select('number').toArray(100);
// === PERF-HOT-TABLE-SCAN | GlideQuery: a count with a limit
return new GlideQuery('sys_attachment').where('content_type', 'application/pdf').limit(10).count();
// === PERF-HUGE-TABLE | ten of the log
var gr = new GlideRecord('syslog');
gr.addQuery('level', 2);
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HUGE-TABLE | a word in the log
var gr = new GlideRecord('syslog');
gr.addQuery('message', 'CONTAINS', 'timeout');
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HUGE-TABLE | the audit of a field
var gr = new GlideRecord('sys_audit');
gr.addQuery('fieldname', 'state');
gr.setLimit(10);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-HUGE-TABLE | events by name, counted
var ga = new GlideAggregate('sysevent');
ga.addAggregate('COUNT');
ga.groupBy('name');
ga.query();
var out = [];
while (ga.next()) out.push(ga.getAggregate('COUNT'));
return out;
// === PERF-HUGE-TABLE | the ECC queue, counted
return A4S.count('ecc_queue', 'state=error');
// === PERF-HUGE-TABLE | GlideQuery: all mail, counted
return new GlideQuery('sys_email').where('type', 'sent').count();
// === PERF-UNBOUNDED-QUERY | every active incident
var gr = new GlideRecord('incident');
gr.addQuery('active', true);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
// === PERF-UNBOUNDED-QUERY | active tasks with a limit in a variable
var n = 100;
var gr = new GlideRecord('task');
gr.addQuery('active', true);
gr.setLimit(n);
gr.query();
var out = [];
while (gr.next()) out.push(gr.getUniqueValue());
return out;
