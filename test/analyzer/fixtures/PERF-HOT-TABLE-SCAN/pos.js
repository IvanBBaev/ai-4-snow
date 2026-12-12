// target: es5 global
var ga = new GlideAggregate('sys_journal_field');
ga.addQuery('element', 'comments');
ga.addAggregate('COUNT');
// expect: PERF-HOT-TABLE-SCAN@+1
ga.query();
var att = new GlideRecord('sys_attachment');
att.addQuery('file_name', 'ENDSWITH', '.pdf');
att.orderByDesc('size_bytes');
att.setLimit(10);
// expect: PERF-HOT-TABLE-SCAN@+1
att.query();
// expect: PERF-HOT-TABLE-SCAN@+1
var comments = A4S.count('sys_journal_field', 'element=comments');
// expect: PERF-HOT-TABLE-SCAN@+1
var tasks = A4S.count('task');
return [ga.next() && ga.getAggregate('COUNT'), att.next(), comments, tasks];
